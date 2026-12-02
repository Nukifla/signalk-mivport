// SPDX-License-Identifier: GPL-2.0-only
// The plugin's running state: store, outbox, account, live layer, download
// and sync, wired together, plus what the routes compute from them (tiles,
// place details, search index, status). The tile/detail merging follows
// mivnav backend/mivnav/features/poi/mivport/routes.py and live.py.
'use strict'

const fs = require('node:fs')
const path = require('node:path')
const { Client, MivportUnreachable } = require('./client')
const { Store } = require('./store')
const { Outbox } = require('./outbox')
const { Account, Registry } = require('./account')
const { Live } = require('./live')
const { Source } = require('./source')
const { makeArea } = require('./areas')
const { Syncer } = require('./sync')
const local = require('./local')
const mvt = require('./mvt')
const { groupLookup, rowOf, KIND_ZOOMS, minzoomFor } = require('./mapping')

const DEFAULTS = {
  mivportUrl: 'https://mivport.nukifla.com',
  webUrl: '',
  live: true,
  photos: true,
  syncMinutes: 60
}
/** Tile buffer, in tile-local units: circles at an edge draw whole. */
const TILE_BUFFER = 64

class Runtime {
  constructor ({ dataDir, options = {}, base, log = () => {}, now = Date.now }) {
    this.options = { ...DEFAULTS, ...options }
    if (!this.options.webUrl) this.options.webUrl = this.options.mivportUrl
    this.base = base
    this.dataDir = dataDir
    this.log = log
    this.changeSeq = 1
    this._overlay = null
    this.client = new Client(() => this.options.mivportUrl, { now })
    this.store = new Store(dataDir)
    this.store.rezoom(minzoomFor) // places stored before the zoom table changed
    this.outbox = new Outbox(dataDir, { now })
    this.account = new Account(dataDir, this.client, { now, log })
    this.registry = new Registry(dataDir, this.client)
    this.live = new Live(this.client, { now })
    this.settingsFile = path.join(dataDir, 'download.json')
    this.source = new Source({
      client: this.client,
      store: this.store,
      outbox: this.outbox,
      registry: this.registry,
      settings: () => this.settings(),
      hooks: { onChange: () => this.bump(), log }
    })
    this.syncer = new Syncer({
      account: this.account,
      outbox: this.outbox,
      client: this.client,
      registry: this.registry,
      now,
      hooks: {
        log,
        onChange: () => this.bump(),
        onTouched: async (id) => {
          this.live.forget(id)
          try { await this.source.refreshRecords(id) } catch (e) { log(`records of ${id}: ${e.message}`) }
        },
        onEditDone: async (ref, feature, hides) => {
          this.live.forget(ref)
          const states = this.outbox.items({ kind: 'edit', placeIds: [ref] }).map((e) => e.state)
          if (await this.source.absorb(ref, feature, hides) && local.entryState(states) === 'synced') this.outbox.dropPlace(ref)
        }
      }
    })
    this.timers = []
  }

  start () {
    this.syncer.start()
    this.registry.ensure().then(() => this.bump(), () => {})
    this.source.migrate()
    const have = new Set(this.source.areas().map((a) => a.id))
    const missing = this.settings().areas.filter((a) => !have.has(a.id)).map((a) => a.id)
    if (missing.length) this.source.run(missing)
    const every = Math.max(1, Number(this.options.syncMinutes) || 60) * 60000
    this.timers.push(setInterval(() => { if (!this.client.inBackoff) this.source.follow() }, every))
  }

  stop () {
    this.timers.forEach(clearInterval)
    this.syncer.stop()
    this.store.close()
    this.outbox.close()
  }

  /** Something the map shows changed. */
  bump () { this.changeSeq++; this._overlay = null }

  get online () { return this.client.online !== false && !this.client.inBackoff }

  settings () {
    let s = {}
    try { s = JSON.parse(fs.readFileSync(this.settingsFile, 'utf8')) } catch {}
    // Areas are {id, kind, name, iso?, bbox}; region names from before
    // areas ('denmark') become the matching country.
    const areas = []
    for (const a of Array.isArray(s.areas) ? s.areas : []) {
      const area = makeArea(a)
      if (area && !areas.some((x) => x.id === area.id)) areas.push(area)
    }
    return { areas, photos: typeof s.photos === 'boolean' ? s.photos : !!this.options.photos }
  }

  /** Add (or re-download) an area and queue its download. */
  addArea (area) {
    const areas = this.settings().areas.filter((a) => a.id !== area.id)
    this.saveSettings({ areas: [...areas, area] })
    this.source.run([area.id])
  }

  /** Delete a downloaded area (null: all of them) and stop wanting it. */
  async removeArea (id) {
    this.saveSettings({ areas: id === null ? [] : this.settings().areas.filter((a) => a.id !== id) })
    return this.source.removeArea(id)
  }

  /** What is downloaded and how much space it takes (SPEC "Storage"). */
  storage () {
    const u = this.store.usage()
    let free = null
    try { const st = fs.statfsSync(this.dataDir); free = Number(st.bavail) * Number(st.bsize) } catch {}
    return {
      total: u.total,
      free,
      areas: this.source.areas().map((a) => ({
        id: a.id,
        kind: a.kind,
        name: a.name,
        ...(a.iso ? { iso: a.iso } : {}),
        bbox: a.bbox,
        places: u.areas[a.id]?.places || 0,
        photos: u.areas[a.id]?.photos || 0,
        bytes: u.areas[a.id]?.bytes || 0,
        downloadedAt: a.downloadedAt || null,
        lastSync: a.lastSync || null
      }))
    }
  }

  saveSettings (s) {
    fs.writeFileSync(this.settingsFile, JSON.stringify({ ...this.settings(), ...s }))
  }

  groupOf () { return groupLookup(this.registry.body?.kinds) }

  /** kind → its label from /v1/kinds (else the kind with spaces). */
  kindLabel () {
    const labels = new Map(((this.registry.body?.kinds?.kinds) || []).map((k) => [k?.name, k?.label]))
    return (kind) => labels.get(kind) || String(kind ?? '').replace(/_/g, ' ')
  }

  overlay () {
    if (!this._overlay) this._overlay = this.outbox.overlay()
    return this._overlay
  }

  // -- tiles -------------------------------------------------------------------

  /**
   * The places the map shows in a lon/lat box at tile zoom z: downloaded,
   * plus live ones (from the live tiles `liveTiles` = [[x, y], ...] at z),
   * minus what the outbox deleted, plus the outbox's own creates/edits.
   */
  async rowsIn (w, s, e, n, z, liveTiles) {
    const inBox = (lon, lat) => lon >= w && lon <= e && lat >= s && lat <= n
    const rows = new Map()
    for (const r of this.store.inBbox(w, s, e, n, z)) rows.set(r.id, r)
    if (this.options.live) {
      try {
        for (const [x, y] of liveTiles) {
          for (const r of await this.live.tileRows(z, x, y, this.groupOf())) if (!rows.has(r.id) && inBox(r.lon, r.lat)) rows.set(r.id, r)
        }
      } catch (err) { if (!(err instanceof MivportUnreachable)) this.log(`live tiles z${z}: ${err.message}`) }
    }
    const { views, hidden } = this.overlay()
    for (const id of hidden) rows.delete(id)
    const groupOf = this.groupOf()
    for (const [ref, f] of views) {
      if (!local.drawable(f)) continue
      const row = rowOf(f, groupOf)
      if (row.minzoom <= z && inBox(row.lon, row.lat)) rows.set(ref, { ...row, local: 1 })
    }
    return [...rows.values()]
  }

  /** MVT for z/x/y, or null when empty. */
  async tile (z, x, y) {
    const [w, s, e, n] = mvt.tileBbox(z, x, y)
    const padX = ((e - w) * TILE_BUFFER) / mvt.EXTENT; const padY = ((n - s) * TILE_BUFFER) / mvt.EXTENT
    const rows = await this.rowsIn(w - padX, s - padY, e + padX, n + padY, z, [[x, y]])
    const label = this.kindLabel()
    const feats = rows.map((r) => {
      const [px, py] = mvt.tileXY(r.lon, r.lat, z, x, y)
      return {
        x: px,
        y: py,
        id: mvt.numericId(r.id),
        props: { id: r.id, kind: r.kind, group: r.grp, minzoom: r.minzoom, name: r.name || null, title: r.name || label(r.kind), source: r.source, local: r.local ? 1 : 0 }
      }
    })
    return feats.length ? mvt.encodePointLayer('places', feats) : null
  }

  /**
   * The places in a lon/lat box at a (fractional) map zoom, for the icon
   * overlay the background runtime draws: what the tiles at that zoom hold.
   * `[{id, kind, group, minzoom, lon, lat, source, local}]`; west > east crosses ±180.
   */
  async points (w, s, e, n, zoom) {
    const z = Math.max(0, Math.min(14, Math.floor(zoom)))
    if (w > e) return [...await this.points(w, s, 180, n, zoom), ...await this.points(-180, s, e, n, zoom)]
    const xy = (lon, lat) => mvt.tileXY(lon, lat, z, 0, 0).map((v) => Math.floor(v / mvt.EXTENT))
    const [x0, y0] = xy(w, n); const [x1, y1] = xy(e, s)
    const tiles = []
    const max = 2 ** z - 1
    for (let x = Math.max(0, x0); x <= Math.min(max, x1); x++) for (let y = Math.max(0, y0); y <= Math.min(max, y1); y++) tiles.push([x, y])
    const rows = await this.rowsIn(w, s, e, n, z, tiles.length <= 64 ? tiles : [])
    return rows.map((r) => ({ id: r.id, kind: r.kind, group: r.grp, minzoom: r.minzoom, lon: r.lon, lat: r.lat, source: r.source, local: r.local ? 1 : 0 }))
  }

  // -- places ----------------------------------------------------------------

  /** The place Feature + records as the boat knows them (store, else live). */
  async known (ref) {
    const stored = this.store.get(ref)
    if (stored) return { ...stored, from: 'store' }
    if (this.client.inBackoff) return null
    try {
      const d = await this.live.detail(ref)
      return d ? { ...d, from: 'live' } : null
    } catch (e) {
      if (e instanceof MivportUnreachable) return null
      throw e
    }
  }

  photoView (p) {
    if (p.local) return { ...p, view_url: p.url } // outbox photo: already served locally
    if (this.store.hasPhoto(p.id)) {
      return { ...p, view_url: `${this.base}/photos/${p.id}.view.jpg`, thumb_url: `${this.base}/photos/${p.id}.thumb.jpg`, offline: true }
    }
    return { ...p, view_url: p.url, remote: true }
  }

  /** GET /api/places/:id, or null when nobody knows the place. */
  async placeDetail (id) {
    // An OSM element linked since (on the boat or in mivport) lives behind its place.
    let ref = this.outbox.alias(id)
    if (ref === id && !this.store.has(id)) ref = this.store.linkOf(id) || id
    const refs = [...new Set([...this.outbox.aliases(id), ref])]
    let known = await this.known(ref)
    if (!known && ref !== id) known = await this.known(id)
    let feature = known ? known.feature : null
    const entry = this.outbox.place(ref)
    if (entry) {
      const f = local.view(entry, this.outbox.items({ kind: 'edit', placeIds: [ref] }))
      if (f) feature = f
    }
    if (!feature) return null
    const items = this.outbox.items({ placeIds: refs })
    const recs = local.mergeRecords(known || {}, items.filter((i) => i.kind !== 'edit'), {
      username: this.account.creds.username || '',
      photoUrl: (itemId, part) => `${this.base}/outbox-photos/${itemId}.${part}.jpg`
    })
    return {
      place: feature,
      reviews: recs.reviews.map((r) => (r.local && r.local !== 'synced' ? { ...r, pending: true } : r)),
      photos: recs.photos.map((p) => this.photoView(p)).map((p) => (p.local && p.local !== 'synced' ? { ...p, pending: true } : p)),
      pending: items.filter((i) => i.state !== 'done').map((i) => publicItem(i, (pid) => this.nameOf(pid))),
      offline: !this.online,
      from: entry ? 'local' : known?.from || null,
      attribution: this.attribution()
    }
  }

  /** A place's name as the boat knows it (outbox view, else the store). */
  nameOf (id) {
    const v = this.overlay().views.get(id)
    return v?.properties?.name || this.store.get(id)?.feature?.properties?.name || null
  }

  searchIndex () {
    const { views, hidden } = this.overlay()
    const out = []
    for (const r of this.store.searchRows()) if (!hidden.has(r.id) && !views.has(r.id)) out.push(r)
    for (const [ref, f] of views) {
      if (!local.drawable(f)) continue
      const p = f.properties; const [lon, lat] = f.geometry.coordinates
      out.push({ id: ref, name: p.name || null, kind: p.kind, lon, lat, source: 'core', local: 1 })
    }
    return out
  }

  attribution () { return this.store.meta('attribution') || '© OpenStreetMap contributors (ODbL); © mivport contributors (ODbL)' }

  status (level) {
    return {
      version: require('../../package.json').version,
      mivportUrl: this.options.mivportUrl,
      webUrl: this.options.webUrl,
      online: this.client.online === null ? null : this.online,
      attribution: this.attribution(),
      download: { ...this.source.status(), withPhotos: this.settings().photos },
      account: this.account.summary(),
      outbox: { ...this.outbox.counts(), lastSync: this.syncer.lastSync, error: this.syncer.lastError },
      live: !!this.options.live,
      canWrite: level === 'readwrite' || level === 'admin',
      isAdmin: level === 'admin',
      changeSeq: this.changeSeq,
      kindZooms: KIND_ZOOMS
    }
  }
}

/** An outbox item as the pages see it (SPEC "Contract changes"). */
function publicItem (i, nameOf = () => null) {
  return {
    id: i.id,
    kind: i.kind,
    type: i.kind === 'removal' ? 'removal_request' : i.kind,
    op: i.payload?.op,
    place_id: i.place_id,
    place_name: (i.place_id && nameOf(i.place_id)) || i.payload?.set?.name || null,
    summary: i.summary,
    state: i.state === 'sending' ? 'pending' : i.state,
    attempts: i.attempts,
    created_at: i.created_iso,
    done_at: i.done_at ? new Date(i.done_at).toISOString() : null,
    error: i.error,
    conflicts: i.conflicts,
    payload: i.payload,
    result: i.result
  }
}

module.exports = { Runtime, publicItem, DEFAULTS }
