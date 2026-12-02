// SPDX-License-Identifier: GPL-2.0-only
// Uploading the outbox. Port of mivnav backend/mivnav/features/poi/mivport/
// sync.py (the Syncer) as an async timer loop.
//
// One pass, in this order: place edits (one POST /v1/edits batch of at most
// 500), reviews, review deletes, photo uploads, photo deletes, removal
// requests. Rules:
// - at most one edit per place in a batch, oldest first;
// - anything on a place created on the boat waits until that create is done;
// - 401: logged out, everything stays pending; no answer or a 5xx ends the
//   pass (still pending); 429 ends that kind of item for this pass;
// - any other refusal is `failed` with mivport's error;
// - photo/removal 409 (already there) is done.
// Passes run every 30 s while something is pending and the boat is logged in
// (backing off to 5 min while mivport is unreachable), every few seconds
// while a device login waits, and at once when kicked.
'use strict'

const local = require('./local')
const { MivportError, MivportUnreachable, errorText, placePath, CLIENT } = require('./client')
const { normalize, osmRef, UUID_RE } = require('./mapping')

const MAX_BATCH = 500
const INTERVAL_MS = 30000
const MAX_BACKOFF_MS = 300000
const ITEM_KINDS = ['review', 'review_delete', 'photo', 'photo_delete', 'removal']

class LoggedOut extends Error {}
class ServerTrouble extends Error {}

class Syncer {
  /** hooks: `{onEditDone(ref, feature|null, deleted), onTouched(placeId), onChange(), log}` */
  constructor ({ account, outbox, client, registry, hooks = {}, now = Date.now }) {
    Object.assign(this, { account, outbox, client, registry, hooks, now })
    this.failures = 0
    this.lastSync = null
    this.lastError = null
    this.timer = null
    this.running = false
    this.stopped = true
    this.again = false
  }

  start () {
    this.stopped = false
    try { this.outbox.resetSending() } catch (e) { this._log(`outbox: ${e.message}`) }
    this.kick()
  }

  stop () { this.stopped = true; clearTimeout(this.timer); this.timer = null }

  _log (m) { (this.hooks.log || (() => {}))(m) }

  /** Run a pass now (or right after the one in progress). */
  kick () {
    if (this.stopped) return
    clearTimeout(this.timer); this.timer = null
    if (this.running) { this.again = true; return }
    this._loop()
  }

  /** ms until the next pass, null = until kicked. */
  nextWait () {
    const d = this.account.pendingDevice()
    if (d) return d.interval
    if (!this.account.loggedIn() || !this.outbox.hasPending()) return null
    if (this.client.online === false) return Math.min(MAX_BACKOFF_MS, INTERVAL_MS * 2 ** Math.max(0, this.failures - 1))
    return INTERVAL_MS
  }

  async _loop () {
    this.running = true
    try { await this.syncOnce() } catch (e) { this._log(`sync pass failed: ${e.stack || e}`) }
    this.running = false
    if (this.stopped) return
    if (this.again) { this.again = false; return this._loop() }
    let wait
    try { wait = this.nextWait() } catch { wait = MAX_BACKOFF_MS }
    if (wait !== null) this.timer = setTimeout(() => { this.timer = null; this._loop() }, wait)
  }

  async syncOnce (force = false) {
    if (this.account.pendingDevice()) {
      try {
        if (await this.account.pollDevice()) this._changed()
        this._online()
      } catch (e) {
        if (e instanceof MivportUnreachable) return this._offline(e)
        throw e
      }
    }
    const token = this.account.token()
    if (!token) return
    try {
      await this.account.refreshMe(force)
      if (force || this.registry.age() > 3600 * 1000) {
        try { await this.registry.refresh() } catch (e) { if (e instanceof MivportUnreachable) throw e; this._log(`registry not refreshed: ${e.message}`) }
      }
      this.outbox.purgeDone()
      await this._edits(token)
      for (const kind of ITEM_KINDS) await this._items(kind, token)
    } catch (e) {
      if (e instanceof MivportUnreachable) return this._offline(e)
      if (e instanceof LoggedOut || (e.status === 401)) {
        this._log('the token was refused; logged out')
        this.account.forgetToken()
        this.lastError = 'mivport refused the login; log in again'
        return this._online()
      }
      if (e instanceof ServerTrouble || e.status) { this.lastError = e.message; return this._online() }
      throw e
    }
    this._online()
    this.lastSync = this.now()
    this.lastError = null
  }

  _online () { this.failures = 0 }
  _offline (e) { this.failures++; this.lastError = `mivport unreachable: ${e.message}` }
  _changed () { if (this.hooks.onChange) this.hooks.onChange() }

  _check (r) {
    if (r.status === 401) throw new LoggedOut()
    if (r.status >= 500) throw new ServerTrouble(`mivport: ${errorText(r)}`)
  }

  // -- place edits -------------------------------------------------------------

  /** Is `placeId` a place created on the boat and not yet uploaded? */
  _waitsForCreate (placeId) {
    if (!placeId || !UUID_RE.test(placeId)) return false
    return this.outbox.items({ kind: 'edit', placeIds: [placeId] }).some((e) => e.payload.op === 'create' && e.state !== 'done')
  }

  async _baseRev (item) {
    const entry = this.outbox.place(item.place_id) || {}
    const rev = entry.base?.properties?.rev
    if (Number.isInteger(rev)) return rev
    const { feature } = await this.client.place(item.place_id)
    return Number.isInteger(feature?.properties?.rev) ? feature.properties.rev : null
  }

  async _edits (token) {
    let batch = []; const busy = new Set()
    for (const item of this.outbox.items({ kind: 'edit', states: ['pending', 'sending'] })) {
      if (busy.has(item.place_id)) continue
      busy.add(item.place_id)
      if (item.state === 'pending') batch.push(item)
      if (batch.length >= MAX_BATCH) break
    }
    if (!batch.length) return
    this.outbox.markSending(batch.map((i) => i.id))
    batch = batch.map((b) => this.outbox.get(b.id)).filter((i) => i && i.state === 'sending')
    const ids = batch.map((i) => i.id)
    const edits = []
    let r
    try {
      for (const item of batch) {
        const payload = { ...item.payload }
        if (payload.op !== 'create' && !Number.isInteger(payload.base_rev)) {
          let rev = null
          try { rev = await this._baseRev(item) } catch (e) { if (e instanceof MivportUnreachable) throw e }
          if (rev !== null) { payload.base_rev = rev; this.outbox.update(item.id, { payload }) } // a resend sends the same body
        }
        edits.push(payload)
      }
      r = await this.client.send('POST', '/v1/edits', { token, json: { client: CLIENT, edits } })
      this._check(r)
    } catch (e) {
      this.outbox.unsend(ids)
      throw e
    }
    if (r.status === 429) { this.outbox.unsend(ids); this.lastError = `mivport: ${errorText(r)}`; return }
    if (r.status !== 200) {
      const error = errorText(r)
      ids.forEach((id) => this.outbox.update(id, { state: 'failed', error }))
      return this._changed()
    }
    let results = null
    try { results = r.json().results } catch {}
    const byId = new Map((results || []).filter((x) => x && typeof x === 'object').map((x) => [x.edit_id, x]))
    for (let i = 0; i < batch.length; i++) {
      const result = byId.get(edits[i].edit_id)
      if (!result) { this.outbox.unsend([batch[i].id]); continue }
      await this._editResult(batch[i], edits[i], result)
    }
    this._changed()
  }

  async _editResult (item, payload, result) {
    const conflicts = (result.conflicts || []).filter((c) => c && typeof c === 'object')
    if (result.status !== 'applied' && result.status !== 'unchanged') {
      this.outbox.update(item.id, { state: 'failed', conflicts: conflicts.length ? conflicts : null, error: String(result.error || 'rejected'), result })
      return
    }
    const now = this.now()
    this.outbox.update(item.id, { state: 'done', done_at: now, conflicts: conflicts.length ? conflicts : null, result, error: null })
    const ref = item.place_id
    const entry = this.outbox.place(ref) || { base: null, hides: [], synced_at: null }
    let base = local.applyEdit(entry.base, payload)
    if (base && Number.isInteger(result.rev)) base.properties.rev = result.rev
    // mivport's own view of the place (conflicts may have gone the other way).
    let fresh = null; let deleted = false
    try { ({ feature: fresh, deleted } = await this.client.place(ref)) } catch (e) { if (!(e instanceof MivportError)) throw e }
    fresh = fresh ? normalize(fresh) : null
    if (fresh) { base = fresh; if (deleted) base.properties.status = 'deleted' }
    const hides = [...(entry.hides || [])]
    const osm = osmRef(base?.properties?.osm)
    if (osm && !hides.includes(osm)) hides.push(osm)
    this.outbox.putPlace(ref, { ...entry, base, hides, synced_at: now })
    if (this.hooks.onEditDone) await this.hooks.onEditDone(ref, base, hides)
  }

  // -- everything else -----------------------------------------------------------

  async _items (kind, token) {
    for (let item of this.outbox.items({ kind, states: ['pending'] })) {
      if (this._waitsForCreate(item.place_id)) continue
      this.outbox.markSending([item.id])
      item = this.outbox.get(item.id)
      if (!item || item.state !== 'sending') continue
      let r
      try {
        r = await this._sendItem(kind, item, token)
        this._check(r)
      } catch (e) {
        this.outbox.unsend([item.id])
        throw e
      }
      if (r.status === 429) { this.outbox.unsend([item.id]); this.lastError = `mivport: ${errorText(r)}`; return }
      this._itemResult(kind, item, r)
      if (item.place_id && this.hooks.onTouched) await this.hooks.onTouched(item.place_id)
      this._changed()
    }
  }

  _sendItem (kind, item, token) {
    const p = item.payload; const c = this.client
    if (kind === 'review') return c.send('PUT', placePath(item.place_id, '/review'), { token, json: p })
    if (kind === 'review_delete') return c.send('DELETE', `/v1/reviews/${encodeURIComponent(p.review_id)}`, { token })
    if (kind === 'photo') {
      const fs = require('node:fs')
      const form = new FormData()
      for (const part of ['view', 'thumb']) {
        form.append(part, new Blob([fs.readFileSync(this.outbox.photoPath(item.id, part))], { type: 'image/jpeg' }), `${part}.jpg`)
      }
      for (const [k, v] of Object.entries(p)) if (v !== null && v !== undefined) form.append(k, String(v))
      return c.send('POST', placePath(item.place_id, '/photos'), { token, form })
    }
    if (kind === 'photo_delete') return c.send('DELETE', `/v1/photos/${encodeURIComponent(p.photo_id)}`, { token })
    if (kind === 'removal') return c.send('POST', '/v1/removal-requests', { token, json: p })
    throw new Error(kind)
  }

  _itemResult (kind, item, r) {
    const s = r.status
    let ok = [200, 201, 204].includes(s)
    if ((kind === 'photo' || kind === 'removal') && s === 409) ok = true // already there
    // Sent before (attempts counts this send): an earlier send got through.
    if ((kind === 'review_delete' || kind === 'photo_delete') && s === 404 && item.attempts > 1) ok = true
    if (!ok) { this.outbox.update(item.id, { state: 'failed', error: errorText(r) }); return }
    let result = null
    if (s === 200 || s === 201) { try { result = r.json() } catch {} }
    this.outbox.update(item.id, { state: 'done', done_at: this.now(), error: null, result: result && typeof result === 'object' ? result : null })
  }
}

module.exports = { Syncer, INTERVAL_MS }
