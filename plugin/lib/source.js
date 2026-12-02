// SPDX-License-Identifier: GPL-2.0-only
// Downloading mivport for offline use and following /v1/changes after.
// Port of mivnav backend/mivnav/features/poi/mivport/source.py (the bake):
//
// 1. the export manifest, then per area (a country or a box, areas.js) the
//    grid cells touching it, a region file covering it, or `all` — culled
//    to the area (a country with a 15 km sea margin);
// 2. /v1/changes since the export's core_seq: every place changed since is
//    fetched fresh, so a download shows edits made minutes ago;
// 3. reviews from the dump and photo records per place of our own;
// 4. the area's places written to the store in one transaction (place_area
//    says which areas hold a place, so areas are deleted independently);
// 5. the photos (view + thumb) downloaded for offline use.
// `follow()` repeats step 2 (and the records of what changed) against the
// store every `syncMinutes` while online.
'use strict'

const { MivportError, MivportUnreachable, manifestFile } = require('./client')
const { normalize, rowOf, groupLookup, osmRef } = require('./mapping')
const { makeArea, areaCuller, pickExports } = require('./areas')

/** More changed places than this: skip the catch-up, wait for the next export. */
const MAX_CATCHUP_PLACES = 2000
const MAX_CONSECUTIVE_FAILURES = 20
const MAX_PHOTO_BYTES = 3 * 1024 * 1024
const DEFAULT_ATTRIBUTION = '© OpenStreetMap contributors (ODbL); © mivport contributors (ODbL)'

function review (row) {
  if (!row || !Number.isInteger(row.stars) || typeof row.id !== 'string') return null
  const out = { id: row.id, stars: row.stars, user: String(row.user || '') }
  for (const k of ['body', 'visited_on', 'created_at']) if (typeof row[k] === 'string' && row[k].trim()) out[k] = row[k]
  return out
}

function photo (row, client) {
  const urls = row?.urls || {}
  if (typeof row?.id !== 'string' || !/^[0-9a-f-]{36}$/.test(row.id)) return null
  if (typeof urls.view !== 'string' || typeof urls.thumb !== 'string') return null
  const out = {
    id: row.id,
    url: client.url(urls.view),
    thumb_url: client.url(urls.thumb),
    attribution: String(row.attribution || `© ${row.user || '?'}`)
  }
  for (const k of ['user', 'caption', 'license_url', 'taken_at', 'created_at']) if (typeof row[k] === 'string' && row[k].trim()) out[k] = row[k]
  return out
}

const sortReviews = (rs) => rs.sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')))

/** A culler for any of `areas` (an empty list holds nothing). */
const anyCuller = (areas) => {
  const cs = areas.map(areaCuller)
  return (f) => cs.some((c) => c(f))
}

class Source {
  /** settings(): {areas: [area], photos}; hooks: {onChange(), log} */
  constructor ({ client, store, outbox, registry, settings, hooks = {} }) {
    Object.assign(this, { client, store, outbox, registry, settings, hooks })
    this.state = { state: 'idle', step: null, progress: 0, error: null, area: null }
    this.chain = Promise.resolve()
    this.queued = 0
    this.following = null
    this._cullers = new Map()
  }

  _log (m) { (this.hooks.log || (() => {}))(m) }
  _step (step, progress = 0) { Object.assign(this.state, { step, progress }) }
  _changed () { if (this.hooks.onChange) this.hooks.onChange() }

  /** The downloaded areas: `[{id, kind, name, iso?, bbox, downloadedAt, lastSync}]`. */
  areas () { return this.store.meta('areas', []).filter((a) => a && typeof a === 'object') }

  _culler (area) {
    if (!this._cullers.has(area.id)) this._cullers.set(area.id, areaCuller(area))
    return this._cullers.get(area.id)
  }

  /** Ids of the downloaded areas `f` lies in. */
  _areasOf (f) { return this.areas().filter((a) => this._culler(a)(f)).map((a) => a.id) }

  status () {
    const areas = this.areas()
    return {
      ...this.state,
      areas,
      wantAreas: this.settings().areas,
      places: this.store.count(),
      photos: Math.floor(this.store.photoFiles().length / 2),
      seq: this.store.meta('seq'),
      lastSync: this.store.meta('lastSync'),
      downloadedAt: areas.reduce((m, a) => Math.max(m, a.downloadedAt || 0), 0) || this.store.meta('downloadedAt')
    }
  }

  /** A store from before areas (meta `areas` = region names): turn the names
   * into areas and file every place under the area it lies in. */
  migrate () {
    const legacy = this.store.meta('areas', [])
    if (!legacy.some((a) => typeof a === 'string')) return
    const at = { downloadedAt: this.store.meta('downloadedAt'), lastSync: this.store.meta('lastSync') }
    const areas = legacy.map(makeArea).filter(Boolean).map((a) => ({ ...a, ...at }))
    this.store.tx(() => {
      this.store._setMeta('areas', areas)
      if (!areas.length) return
      for (const p of this.store.unassigned()) {
        const f = { geometry: { coordinates: [p.lon, p.lat] } }
        const ids = areas.filter((a) => this._culler(a)(f)).map((a) => a.id)
        this.store.addAreas(p.id, ids.length ? ids : [areas[0].id])
      }
    })
    this._log(`migrated region downloads to areas: ${areas.map((a) => a.name).join(', ')}`)
  }

  async _groupOf () {
    let body = null
    try { body = (await this.registry.ensure()).kinds } catch (e) { this._log(`kinds not available: ${e.message}`) }
    return groupLookup(body)
  }

  /** Run `fn` after everything queued before it. */
  _queue (fn) {
    const p = this.chain.then(fn)
    this.chain = p.catch(() => {})
    return p
  }

  /** Download the wanted areas (`ids`: only these; default all). */
  run (ids = null) {
    const areas = this.settings().areas.filter((a) => !ids || ids.includes(a.id))
    if (!areas.length) return Promise.resolve()
    this.queued++
    if (this.state.state !== 'running') this.state = { state: 'running', step: 'queued', progress: 0, error: null, area: null }
    return this._queue(async () => {
      this.state = { state: 'running', step: 'starting', progress: 0, error: null, area: null }
      let error = null
      try {
        const manifest = await this.client.manifest()
        const groupOf = await this._groupOf()
        for (const area of areas) {
          if (!this.settings().areas.some((a) => a.id === area.id)) continue // deleted meanwhile
          this.state.area = area.id
          await this._downloadArea(area, manifest, groupOf)
        }
        await this._photoPass(this.settings().photos)
      } catch (e) {
        this._log(`download failed: ${e.stack || e}`)
        error = e.message
      }
      this.queued--
      this.state = error
        ? { state: 'error', step: this.state.step, progress: this.state.progress, error, area: this.state.area }
        : { state: this.queued ? 'running' : 'idle', step: this.queued ? 'queued' : null, progress: 1, error: null, area: null }
      this._changed()
    })
  }

  follow () {
    if (!this.areas().length || this.following) return this.following || Promise.resolve()
    this.following = this._queue(async () => {
      try { await this._follow() } catch (e) { this._log(`sync with /v1/changes failed: ${e.message}`) }
    }).finally(() => { this.following = null })
    return this.following
  }

  get busy () { return this.state.state === 'running' }

  /** Delete downloaded area `id` (or every area for null): places no other
   * area holds go, with their photo files. → removed places. */
  removeArea (id) {
    return this._queue(async () => {
      const ids = id === null ? this.areas().map((a) => a.id) : [id]
      let removed = 0
      for (const a of ids) {
        removed += this.store.removeArea(a, { areas: this.areas().filter((x) => x.id !== a) })
        this._cullers.delete(a)
      }
      if (id === null) removed += this.store.removeArea('', { areas: [] }) // places of no area
      this._prunePhotos()
      this.store.vacuum()
      this._changed()
      return removed
    })
  }

  async _downloadArea (area, manifest, groupOf) {
    const started = Date.now()
    const cull = areaCuller(area)
    this._cullers.set(area.id, cull)
    const entries = pickExports(manifest, area.bbox)
    if (!entries.length) throw new MivportError('mivport has no export covering this area')
    const places = new Map()
    for (const [i, entry] of entries.entries()) {
      this._step(`downloading ${area.name}${entries.length > 1 ? ` (${i + 1}/${entries.length})` : ''}`, i / entries.length)
      for (const line of await this.client.exportLines(entry)) {
        const f = normalize(line)
        if (f && cull(f)) places.set(f.properties.id, f)
      }
    }
    this._log(`${area.name}: ${places.size} places from ${entries.map((e) => e.path).join(', ')}`)
    let seq = manifest.core_seq
    if (Number.isInteger(seq)) {
      this._step('catching up with changes')
      const sink = {
        has: (id) => places.has(id),
        remove: (id) => places.delete(id),
        put: (f) => places.set(f.properties.id, f)
      }
      seq = await this._catchUp(seq, sink, cull)
    }
    // Reviews from the dump.
    this._step('reviews')
    const reviews = new Map()
    const dump = manifestFile(manifest, 'dump/reviews.jsonl.gz')
    if (dump) {
      try {
        for (const row of await this.client.exportLines(dump)) {
          const r = places.has(row.place_id) ? review(row) : null
          if (r) { if (!reviews.has(row.place_id)) reviews.set(row.place_id, []); reviews.get(row.place_id).push(r) }
        }
      } catch (e) { if (e instanceof MivportUnreachable) throw e; this._log(`reviews not fetched: ${e.message}`) }
    }
    // Photo records, asked place by place for our own places (the dump is as
    // old as the export and an upload is not a revision).
    const photoRecs = await this._photoRecords([...places.values()].filter((f) => f.properties.source === 'core').map((f) => f.properties.id))
    this._step('saving')
    // The store follows /v1/changes from the oldest point any area needs.
    const had = this.store.meta('seq')
    const now = Date.now()
    this.store.replaceArea(area.id, [...places.values()].map((f) => ({
      row: rowOf(f, groupOf),
      feature: f,
      reviews: sortReviews(reviews.get(f.properties.id) || []),
      photos: photoRecs.get(f.properties.id) || []
    })), {
      areas: [...this.areas().filter((a) => a.id !== area.id), { ...area, downloadedAt: now, lastSync: now }],
      seq: Number.isInteger(had) && Number.isInteger(seq) ? Math.min(had, seq) : (Number.isInteger(seq) ? seq : had),
      attribution: manifest.attribution || DEFAULT_ATTRIBUTION,
      downloadedAt: now,
      lastSync: now
    })
    this.outbox.dropSynced(started)
    this._changed()
  }

  /** Apply what changed after `since` to `sink`; returns the next since. */
  async _catchUp (since, sink, cull) {
    let revisions, next
    try { ({ revisions, since: next } = await this.client.changes(since)) } catch (e) {
      if (e instanceof MivportUnreachable) throw e
      this._log(`changes not fetched (${e.message}); using the export as is`)
      return since
    }
    const refetch = new Set(); const hidden = new Set()
    for (const rev of revisions) {
      if (typeof rev.place_id === 'string') refetch.add(rev.place_id)
      if (typeof rev.search?.osm_id === 'string') hidden.add(rev.search.osm_id)
      if (typeof rev.released?.id === 'string') refetch.add(rev.released.id)
    }
    if (!refetch.size) return next
    if (refetch.size > MAX_CATCHUP_PLACES) {
      this._log(`${refetch.size} places changed — more than ${MAX_CATCHUP_PLACES}; wait for the next export`)
      return since
    }
    hidden.forEach((ref) => sink.remove(ref))
    let i = 0; let streak = 0; const changed = []
    for (const ref of refetch) {
      this._step('catching up with changes', i++ / refetch.size)
      let got
      try { got = await this.client.place(ref) } catch (e) {
        if (e instanceof MivportUnreachable || ++streak >= MAX_CONSECUTIVE_FAILURES) throw e
        this._log(`place ${ref}: ${e.message}`)
        continue
      }
      streak = 0
      const f = got.feature && !got.deleted ? normalize(got.feature) : null
      const had = sink.has(ref)
      sink.remove(ref)
      if (!f) continue
      if (f.properties.id !== ref) sink.remove(f.properties.id) // an OSM id answered by the place linking it
      const hides = osmRef(f.properties.osm)
      if (hides && f.properties.source === 'core') sink.remove(hides)
      if (had || cull(f)) { sink.put(f); changed.push(f.properties.id) }
    }
    this._log(`caught up: ${refetch.size} places refreshed`)
    sink.changed = changed
    return next
  }

  async _photoRecords (ids) {
    const out = new Map(); let streak = 0
    for (const [i, id] of ids.entries()) {
      this._step('photo records', i / Math.max(1, ids.length))
      try {
        const ps = (await this.client.placePhotos(id)).map((r) => photo(r, this.client)).filter(Boolean)
        if (ps.length) out.set(id, ps)
        streak = 0
      } catch (e) {
        if (e instanceof MivportUnreachable || ++streak >= MAX_CONSECUTIVE_FAILURES) throw e
        this._log(`photos of ${id}: ${e.message}`)
      }
    }
    return out
  }

  /** Remove photo files no stored place wants (all of them when `all`). */
  _prunePhotos (all = false) {
    const wanted = all ? new Map() : this.store.wantedPhotos()
    for (const name of this.store.photoFiles()) if (!wanted.has(name)) this.store.removePhotoFile(name)
    return wanted
  }

  /** Download missing photo files, remove stale ones (or all when off). */
  async _photoPass (download) {
    const wanted = this._prunePhotos(!download)
    if (!download) return
    const have = new Set(this.store.photoFiles())
    const todo = [...wanted].filter(([name]) => !have.has(name))
    let streak = 0
    for (const [i, [name, url]] of todo.entries()) {
      this._step('downloading photos', i / todo.length)
      try {
        const r = await this.client.send('GET', url)
        if (r.status !== 200 || !r.body.length || r.body.length > MAX_PHOTO_BYTES) throw new MivportError(`${url}: HTTP ${r.status}, ${r.body.length} bytes`)
        if (r.body[0] !== 0xff || r.body[1] !== 0xd8) throw new MivportError(`${url}: not a JPEG`)
        this.store.storePhoto(name, r.body)
        streak = 0
      } catch (e) {
        this._log(`photo ${name}: ${e.message}`)
        if (e instanceof MivportUnreachable || ++streak >= MAX_CONSECUTIVE_FAILURES) break // the next run resumes
      }
    }
  }

  async _follow () {
    const started = Date.now()
    const since = this.store.meta('seq')
    if (!Number.isInteger(since)) return
    const groupOf = await this._groupOf()
    const areas = this.areas()
    const was = new Map() // areas of a place removed before it is put back
    const sink = {
      has: (id) => this.store.has(id),
      remove: (id) => { const a = this.store.areaIdsOf(id); if (a.length) was.set(id, a); this.store.remove(id) },
      put: (f) => {
        const id = f.properties.id
        this.store.put(rowOf(f, groupOf), f)
        this.store.addAreas(id, new Set([...(was.get(id) || []), ...this._areasOf(f)]))
      }
    }
    const next = await this._catchUp(since, sink, anyCuller(areas))
    for (const id of sink.changed || []) await this.refreshRecords(id, false)
    const now = Date.now()
    this.store.setMeta({ seq: next, lastSync: now, areas: this.areas().map((a) => ({ ...a, lastSync: now })) })
    this.outbox.dropSynced(started)
    if ((sink.changed || []).length) this._changed()
    await this._photoPass(this.settings().photos)
  }

  /** Re-read one stored place's reviews and photo records (after an upload). */
  async refreshRecords (id, files = true) {
    if (!this.store.has(id)) return
    const reviews = sortReviews((await this.client.placeReviews(id)).map(review).filter(Boolean))
    const photos = (await this.client.placePhotos(id)).map((r) => photo(r, this.client)).filter(Boolean)
    this.store.setRecords(id, { reviews, photos })
    if (files && this.settings().photos) await this._photoPass(true)
  }

  /** An edit mivport applied: put mivport's view of the place into the
   * store when the store covers it; true when the local entry can go. */
  async absorb (ref, feature, hides) {
    if (!this.areas().length || !feature?.geometry) return false
    const ids = new Set([ref, ...hides].flatMap((id) => this.store.areaIdsOf(id)).concat(this._areasOf(feature)))
    if (!ids.size) return false
    const groupOf = await this._groupOf()
    hides.forEach((h) => this.store.remove(h))
    const f = structuredClone(feature)
    delete f.properties.local
    this.store.put(rowOf(f, groupOf), f)
    this.store.addAreas(f.properties.id, ids)
    return true
  }
}

module.exports = { Source, review, photo, anyCuller }
