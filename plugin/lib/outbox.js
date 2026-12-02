// SPDX-License-Identifier: GPL-2.0-only
// The outbox: every mivport write made on the boat, kept until mivport has
// it (`<dataDir>/outbox.sqlite`, photo files in `outbox-photos/`), and the
// local place entries those writes produce (see local.js).
// Port of mivnav backend/mivnav/features/poi/mivport/outbox.py on node:sqlite
// (synchronous, single-threaded: each public write is one transaction).
//
// Item kinds, in upload order (sync.js): edit, review, review_delete, photo,
// photo_delete, removal. States: pending → sending → done | failed (kept with
// its error until discarded) — back to pending when the upload didn't get through.
//
// Queueing rules (mivnav docs/architecture/mivport-editing.md):
// - one pending edit per place: a modify merges into the place's pending,
//   never-sent create/modify; a sent item is frozen, a later edit queues behind;
// - editing an OSM-only place (osm:n123) is a create with a new uuid and
//   set.osm; the OSM ref then lives behind the new place;
// - a never-sent delete and restore cancel out; delete of a never-sent create
//   cancels the create;
// - a second review of a place replaces a never-sent first one;
// - deleting a review or photo still in the outbox discards it.
'use strict'

const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const { DatabaseSync } = require('node:sqlite')
const local = require('./local')
const { OSM_REF_RE, osmOf } = require('./mapping')

const DONE_KEEP_MS = 7 * 86400 * 1000
const PHOTO_PARTS = ['view', 'thumb']

const SCHEMA = `
CREATE TABLE IF NOT EXISTS items (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, kind TEXT NOT NULL,
  place_id TEXT, payload TEXT NOT NULL, summary TEXT NOT NULL, state TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0, created_at REAL NOT NULL, done_at REAL,
  error TEXT, conflicts TEXT, result TEXT
);
CREATE INDEX IF NOT EXISTS items_place ON items (place_id);
CREATE TABLE IF NOT EXISTS places (ref TEXT PRIMARY KEY, json TEXT NOT NULL);
`

class OutboxError extends Error {
  constructor (status, message) { super(message); this.status = status }
}

const iso = (ms) => new Date(ms).toISOString()
const newId = () => crypto.randomUUID()
const dumps = (v) => JSON.stringify(v)

function rowToItem (r) {
  return {
    ...r,
    payload: JSON.parse(r.payload),
    conflicts: r.conflicts ? JSON.parse(r.conflicts) : null,
    result: r.result ? JSON.parse(r.result) : null,
    created_iso: iso(r.created_at)
  }
}

const withoutRecords = (f) => (f ? structuredClone(f) : null)

class Outbox {
  constructor (dir, { now = Date.now } = {}) {
    this.dir = dir
    this.photos = path.join(dir, 'outbox-photos')
    this.now = now
    fs.mkdirSync(dir, { recursive: true })
    this.db = new DatabaseSync(path.join(dir, 'outbox.sqlite'))
    this.db.exec(SCHEMA)
  }

  close () { try { this.db.close() } catch {} }

  tx (fn) {
    this.db.exec('BEGIN IMMEDIATE')
    try { const r = fn(); this.db.exec('COMMIT'); return r } catch (e) { this.db.exec('ROLLBACK'); throw e }
  }

  // -- reading ---------------------------------------------------------------

  items ({ kind, states, placeIds } = {}) {
    let sql = 'SELECT * FROM items WHERE 1=1'; const args = []
    if (kind) { sql += ' AND kind = ?'; args.push(kind) }
    if (states) { sql += ` AND state IN (${states.map(() => '?').join(',')})`; args.push(...states) }
    if (placeIds) { sql += ` AND place_id IN (${placeIds.map(() => '?').join(',')})`; args.push(...placeIds) }
    return this.db.prepare(sql + ' ORDER BY seq').all(...args).map(rowToItem)
  }

  get (id) {
    const r = this.db.prepare('SELECT * FROM items WHERE id = ?').get(id)
    return r ? rowToItem(r) : null
  }

  counts () {
    const c = {}
    for (const r of this.db.prepare('SELECT state, COUNT(*) AS n FROM items GROUP BY state').all()) c[r.state] = r.n
    return { pending: (c.pending || 0) + (c.sending || 0), failed: c.failed || 0 }
  }

  hasPending () { return this.counts().pending > 0 }

  places () {
    const out = {}
    for (const r of this.db.prepare('SELECT ref, json FROM places').all()) out[r.ref] = JSON.parse(r.json)
    return out
  }

  place (ref) {
    const r = this.db.prepare('SELECT json FROM places WHERE ref = ?').get(ref)
    return r ? JSON.parse(r.json) : null
  }

  /** The place an OSM ref now lives behind on the boat, else `ref`. */
  alias (ref) {
    if (!OSM_REF_RE.test(ref)) return ref
    for (const [key, entry] of Object.entries(this.places())) if ((entry.hides || []).includes(ref)) return key
    return ref
  }

  /** Every ref that names the same place on the boat. */
  aliases (ref) {
    const key = this.alias(ref)
    return [...new Set([ref, key, ...((this.place(key) || {}).hides || [])])]
  }

  /** `ref -> view Feature` of every local entry, plus the refs to hide. */
  overlay () {
    const edits = new Map()
    for (const e of this.items({ kind: 'edit' })) {
      if (!edits.has(e.place_id)) edits.set(e.place_id, [])
      edits.get(e.place_id).push(e)
    }
    const views = new Map(); const hidden = new Set()
    for (const [ref, entry] of Object.entries(this.places())) {
      const f = local.view(entry, edits.get(ref) || [])
      for (const h of local.hideRefs(ref, entry, f)) hidden.add(h)
      if (f) views.set(ref, f)
    }
    return { views, hidden }
  }

  // -- photo files -----------------------------------------------------------

  photoPath (itemId, part) { return path.join(this.photos, `${itemId}.${part}.jpg`) }
  _removePhotoFiles (itemId) { for (const p of PHOTO_PARTS) fs.rmSync(this.photoPath(itemId, p), { force: true }) }

  // -- low-level writes (the sync pass) ---------------------------------------

  update (id, fields) {
    const f = { ...fields }
    for (const k of ['payload', 'conflicts', 'result']) if (f[k] !== undefined && f[k] !== null) f[k] = dumps(f[k])
    const cols = Object.keys(f).map((k) => `${k} = ?`).join(', ')
    this.db.prepare(`UPDATE items SET ${cols} WHERE id = ?`).run(...Object.values(f), id)
  }

  /** Before a request: frozen from now on (attempts > 0). */
  markSending (ids) {
    this.tx(() => { for (const id of ids) this.db.prepare("UPDATE items SET state = 'sending', attempts = attempts + 1 WHERE id = ?").run(id) })
  }

  /** The request did not get through: pending again. */
  unsend (ids) {
    this.tx(() => { for (const id of ids) this.db.prepare("UPDATE items SET state = 'pending' WHERE id = ? AND state = 'sending'").run(id) })
  }

  resetSending () { this.db.exec("UPDATE items SET state = 'pending' WHERE state = 'sending'") }

  putPlace (ref, entry) { this.db.prepare('INSERT OR REPLACE INTO places (ref, json) VALUES (?, ?)').run(ref, dumps(entry)) }
  dropPlace (ref) { this.db.prepare('DELETE FROM places WHERE ref = ?').run(ref) }

  purgeDone () {
    const cutoff = this.now() - DONE_KEEP_MS
    const ids = this.db.prepare("SELECT id FROM items WHERE state = 'done' AND done_at < ?").all(cutoff).map((r) => r.id)
    this.tx(() => { for (const id of ids) this.db.prepare('DELETE FROM items WHERE id = ?').run(id) })
    ids.forEach((id) => this._removePhotoFiles(id))
    return ids.length
  }

  /** Drop the entries whose edits are all uploaded since before `since` (ms):
   * the downloaded data (refreshed after `since`) has them now. */
  dropSynced (since) {
    for (const [ref, entry] of Object.entries(this.places())) {
      if (typeof entry.synced_at !== 'number' || entry.synced_at >= since) continue
      const states = this.items({ kind: 'edit', placeIds: [ref] }).map((e) => e.state)
      if (local.entryState(states) === 'synced') this.dropPlace(ref)
    }
  }

  // -- queueing --------------------------------------------------------------

  _insert (kind, placeId, payload, summary) {
    const id = newId()
    this.db.prepare(`INSERT INTO items (id, kind, place_id, payload, summary, state, created_at)
      VALUES (?, ?, ?, ?, ?, 'pending', ?)`).run(id, kind, placeId, dumps(payload), summary, this.now())
    return id
  }

  /** The place's last edit if it is still pending and never sent. */
  _openEdit (ref) {
    const r = this.db.prepare("SELECT * FROM items WHERE kind = 'edit' AND place_id = ? ORDER BY seq DESC LIMIT 1").get(ref)
    if (!r || r.state !== 'pending' || r.attempts > 0) return null
    return rowToItem(r)
  }

  /** Remove `item`; a never-uploaded create takes the place's entry and
   * everything else queued for that place with it. Returns removed ids. */
  _discardIn (item) {
    const gone = [item.id]
    this.db.prepare('DELETE FROM items WHERE id = ?').run(item.id)
    const ref = item.place_id
    if (item.kind === 'edit' && ref) {
      const entry = this.place(ref)
      if (entry && item.payload.op === 'create' && entry.synced_at == null) {
        for (const r of this.db.prepare("SELECT id FROM items WHERE place_id = ? AND state != 'done'").all(ref)) gone.push(r.id)
        this.db.prepare("DELETE FROM items WHERE place_id = ? AND state != 'done'").run(ref)
        this.dropPlace(ref)
      } else if (entry && entry.synced_at == null) {
        const left = this.db.prepare("SELECT COUNT(*) AS n FROM items WHERE kind = 'edit' AND place_id = ?").get(ref).n
        if (!left) this.dropPlace(ref)
      }
    }
    return gone
  }

  /** Discard a pending or failed item and undo its local effect. */
  discard (id) {
    const gone = this.tx(() => {
      const item = this.get(id)
      if (!item) throw new OutboxError(404, 'no such outbox item')
      if (!['pending', 'failed'].includes(item.state)) throw new OutboxError(409, `the item is ${item.state}`)
      return this._discardIn(item)
    })
    gone.forEach((g) => this._removePhotoFiles(g))
    return gone
  }

  /** Queue one place edit → `{placeId, itemId}`; itemId null when the edit
   * cancelled a never-sent one. `stored` is the place Feature as the boat
   * knows it (base of a new local entry). */
  queueEdit (op, placeId, baseRev, set, stored, summaryName = '') {
    const now = this.now()
    set = { ...(set || {}) }
    const clean = (s) => {
      s = Object.fromEntries(Object.entries(s).filter(([, v]) => v !== null && v !== undefined))
      if (s.attrs) s.attrs = Object.fromEntries(Object.entries(s.attrs).filter(([, v]) => v !== null))
      return s
    }
    return this.tx(() => {
      if (op === 'create') {
        const ref = placeId || newId()
        if (this.place(ref)) throw new OutboxError(409, `place ${ref} is already queued`)
        const payload = { edit_id: newId(), op: 'create', place_id: ref, made_at: iso(now), set: clean(set) }
        const itemId = this._insert('edit', ref, payload, summary(payload, summaryName))
        this.putPlace(ref, { base: null, hides: [], synced_at: null, created_on_boat: true })
        return { placeId: ref, itemId }
      }
      if (!placeId) throw new OutboxError(400, 'place_id is required')
      const ref = this.alias(placeId)
      const osm = osmOf(ref)
      const storedName = stored?.properties?.name || ''
      if (osm) {
        if (op !== 'modify') throw new OutboxError(400, `${op} needs one of mivport's own places; an OSM-only place can only be edited or reported`)
        // Editing an OSM-only place: a create linked to it.
        const kind = set.kind || stored?.properties?.kind
        if (!kind) throw new OutboxError(400, 'set.kind is required to edit a place not stored on the boat')
        const newRef = newId()
        const payload = { edit_id: newId(), op: 'create', place_id: newRef, made_at: iso(now), set: clean({ ...set, kind, osm }) }
        const itemId = this._insert('edit', newRef, payload, summary(payload, summaryName || storedName, true))
        this.putPlace(newRef, { base: withoutRecords(stored), hides: [ref], synced_at: null })
        return { placeId: newRef, itemId }
      }
      let entry = this.place(ref)
      if (!entry) {
        entry = { base: withoutRecords(stored), hides: [], synced_at: null }
        this.putPlace(ref, entry)
      }
      const name = summaryName || entry.base?.properties?.name || storedName || entry.base?.properties?.kind || ''
      const open = this._openEdit(ref)
      if (open) {
        const prev = open.payload
        if (op === 'modify' && (prev.op === 'create' || prev.op === 'modify')) {
          const merged = { ...prev, made_at: iso(now), set: local.mergeSet(prev.set || {}, set, prev.op === 'create') }
          this.db.prepare('UPDATE items SET payload = ?, summary = ? WHERE id = ?').run(dumps(merged), summary(merged, name), open.id)
          return { placeId: ref, itemId: open.id }
        }
        if ((op === 'delete' && prev.op === 'restore') || (op === 'restore' && prev.op === 'delete') || (op === 'delete' && prev.op === 'create')) {
          this._discardIn(open).forEach((g) => this._removePhotoFiles(g))
          return { placeId: ref, itemId: null }
        }
      }
      const payload = { edit_id: newId(), op, place_id: ref, made_at: iso(now) }
      if (Number.isInteger(baseRev)) payload.base_rev = baseRev
      if (op === 'modify') payload.set = set
      return { placeId: ref, itemId: this._insert('edit', ref, payload, summary(payload, name)) }
    })
  }

  queueReview (placeId, review, summaryName = '') {
    return this.tx(() => {
      const ref = this.alias(placeId)
      this.db.prepare("DELETE FROM items WHERE kind = 'review' AND place_id = ? AND state = 'pending' AND attempts = 0").run(ref)
      const s = `Review ${'★'.repeat(review.stars)}` + (summaryName ? ` of ${summaryName}` : '')
      return this._insert('review', ref, review, s)
    })
  }

  /** null: it was a review still in the outbox, now discarded. */
  queueReviewDelete (reviewId, placeId = null) {
    return this.tx(() => {
      const r = this.db.prepare("SELECT * FROM items WHERE id = ? AND kind = 'review'").get(reviewId)
      if (r && ['pending', 'failed'].includes(r.state)) { this._discardIn(rowToItem(r)); return null }
      // A review uploaded from the boat: delete it by mivport's id.
      const id = (r && JSON.parse(r.result || '{}').id) || reviewId
      return this._insert('review_delete', placeId || r?.place_id || null, { review_id: id }, 'Remove a review')
    })
  }

  queuePhoto (placeId, fields, view, thumb, summaryName = '') {
    return this.tx(() => {
      const ref = this.alias(placeId)
      const id = this._insert('photo', ref, fields, 'Photo' + (summaryName ? ` of ${summaryName}` : ''))
      fs.mkdirSync(this.photos, { recursive: true })
      for (const [part, body] of [['view', view], ['thumb', thumb]]) {
        const tmp = this.photoPath(id, part) + '.part'
        fs.writeFileSync(tmp, body)
        fs.renameSync(tmp, this.photoPath(id, part))
      }
      return id
    })
  }

  /** `photoId` is mivport's, or the item id of a photo queued on the boat.
   * null: it was still in the outbox, now discarded. */
  queuePhotoDelete (photoId) {
    let gone = null
    const out = this.tx(() => {
      const r = this.db.prepare("SELECT * FROM items WHERE id = ? AND kind = 'photo'").get(photoId)
      const item = r ? rowToItem(r) : null
      if (item && ['pending', 'failed'].includes(item.state)) { this._discardIn(item); gone = photoId; return null }
      let place = null
      if (item) { place = item.place_id; photoId = (item.result || {}).id || photoId }
      return this._insert('photo_delete', place, { photo_id: photoId }, 'Remove a photo')
    })
    if (gone) this._removePhotoFiles(gone)
    return out
  }

  queueRemoval (targetType, targetId, reason) {
    return this.tx(() => {
      const target = targetType === 'place' ? this.alias(targetId) : targetId
      return this._insert('removal', targetType === 'place' ? target : null,
        { target_type: targetType, target_id: target, reason }, `Ask to remove a ${targetType}`)
    })
  }
}

function summary (payload, name, editOfOsm = false) {
  const set = payload.set || {}
  name = String(set.name || name || set.kind || 'a place')
  if (payload.op === 'create' && !editOfOsm && !set.osm) return `New ${set.kind || 'place'}: ${name}`
  if (payload.op === 'create' || payload.op === 'modify') {
    const fields = [...Object.keys(set).filter((k) => k !== 'attrs' && k !== 'osm'), ...Object.keys(set.attrs || {}).map((k) => `attrs.${k}`)]
    return `Edit ${name}` + (fields.length ? `: ${fields.join(', ')}` : '')
  }
  return `${payload.op === 'delete' ? 'Delete' : 'Restore'} ${name}`
}

module.exports = { Outbox, OutboxError, iso }
