// SPDX-License-Identifier: GPL-2.0-only
// The downloaded places on the boat: `<dataDir>/places.sqlite` (one row per
// place: tile columns + the API feature, its reviews and photo records as
// JSON) and `<dataDir>/photos/<uuid>.<view|thumb>.jpg`.
// Port of mivnav backend/mivnav/features/poi/mivport/store.py, on node:sqlite;
// a download replaces every row in one transaction, so a reader never sees
// half of one.
'use strict'

const fs = require('node:fs')
const path = require('node:path')
const { DatabaseSync } = require('node:sqlite')

const PHOTO_NAME_RE = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.(view|thumb)\.jpg$/
const PHOTO_PARTS = ['view', 'thumb']
const photoName = (id, part) => `${id}.${part}.jpg`

const SCHEMA = `
CREATE TABLE IF NOT EXISTS places (
  id TEXT PRIMARY KEY, kind TEXT NOT NULL, grp TEXT NOT NULL, minzoom INTEGER NOT NULL,
  name TEXT, source TEXT NOT NULL, lon REAL NOT NULL, lat REAL NOT NULL, rev INTEGER,
  deleted INTEGER NOT NULL DEFAULT 0, osm TEXT, feature TEXT NOT NULL, reviews TEXT, photos TEXT
);
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS place_area (place_id TEXT NOT NULL, area_id TEXT NOT NULL, PRIMARY KEY (place_id, area_id)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS place_area_area ON place_area (area_id);
`

class Store {
  constructor (dir) {
    this.dir = dir
    this.photosDir = path.join(dir, 'photos')
    fs.mkdirSync(dir, { recursive: true })
    this.db = new DatabaseSync(path.join(dir, 'places.sqlite'))
    this.db.exec('PRAGMA journal_mode = WAL;' + SCHEMA)
    // 0.1 pre-release files lack `osm`.
    if (!this.db.prepare('PRAGMA table_info(places)').all().some((c) => c.name === 'osm')) this.db.exec('ALTER TABLE places ADD COLUMN osm TEXT')
    this.db.exec('CREATE INDEX IF NOT EXISTS places_ll ON places (lon, lat); CREATE INDEX IF NOT EXISTS places_osm ON places (osm);')
    this._upsert = this.db.prepare(`INSERT OR REPLACE INTO places
      (id, kind, grp, minzoom, name, source, lon, lat, rev, deleted, osm, feature, reviews, photos)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
  }

  close () { try { this.db.close() } catch {} }

  tx (fn) {
    this.db.exec('BEGIN IMMEDIATE')
    try { const r = fn(); this.db.exec('COMMIT'); return r } catch (e) { this.db.exec('ROLLBACK'); throw e }
  }

  /** `row` from mapping.rowOf; `reviews`/`photos` arrays or undefined (kept as null). */
  _put (row, feature, reviews, photos) {
    this._upsert.run(row.id, row.kind, row.grp, row.minzoom, row.name, row.source, row.lon, row.lat,
      row.rev, row.deleted, row.source === 'core' ? row.osm : null, JSON.stringify(feature),
      reviews && reviews.length ? JSON.stringify(reviews) : null,
      photos && photos.length ? JSON.stringify(photos) : null)
  }

  /** Replace every place (`[{row, feature, reviews, photos}]`) and set `meta`. */
  replaceAll (places, meta = {}) {
    this.tx(() => {
      this.db.exec('DELETE FROM places; DELETE FROM place_area')
      for (const p of places) this._put(p.row, p.feature, p.reviews, p.photos)
      for (const [k, v] of Object.entries(meta)) this._setMeta(k, v)
    })
  }

  /** Insert or update one place; reviews/photos undefined keep the stored ones. */
  put (row, feature, reviews, photos) {
    const old = (reviews === undefined || photos === undefined) ? this.get(row.id) : null
    this._put(row, feature, reviews === undefined ? old?.reviews : reviews, photos === undefined ? old?.photos : photos)
  }

  remove (id) {
    this.db.prepare('DELETE FROM places WHERE id = ?').run(id)
    this.db.prepare('DELETE FROM place_area WHERE place_id = ?').run(id)
  }

  // -- areas (which download areas hold a place) ---------------------------

  /** Add `id` to these areas (a place may be in several). */
  addAreas (id, areaIds) {
    const st = this.db.prepare('INSERT OR IGNORE INTO place_area (place_id, area_id) VALUES (?, ?)')
    for (const a of areaIds) st.run(id, a)
  }

  /** Make area `areaId` hold exactly `places` (`[{row, feature, reviews,
   * photos}]`): upsert them, drop the area from the places it no longer
   * holds, and remove those no area holds any more. One transaction. */
  replaceArea (areaId, places, meta = {}) {
    this.tx(() => {
      this.db.prepare('DELETE FROM place_area WHERE area_id = ?').run(areaId)
      const link = this.db.prepare('INSERT OR IGNORE INTO place_area (place_id, area_id) VALUES (?, ?)')
      for (const p of places) { this._put(p.row, p.feature, p.reviews, p.photos); link.run(p.row.id, areaId) }
      this._dropOrphans()
      for (const [k, v] of Object.entries(meta)) this._setMeta(k, v)
    })
  }

  /** Remove area `areaId`; places no other area holds go with it. → places removed. */
  removeArea (areaId, meta = {}) {
    return this.tx(() => {
      this.db.prepare('DELETE FROM place_area WHERE area_id = ?').run(areaId)
      const n = this._dropOrphans()
      for (const [k, v] of Object.entries(meta)) this._setMeta(k, v)
      return n
    })
  }

  _dropOrphans () {
    return Number(this.db.prepare('DELETE FROM places WHERE id NOT IN (SELECT place_id FROM place_area)').run().changes)
  }

  areaIdsOf (id) { return this.db.prepare('SELECT area_id FROM place_area WHERE place_id = ?').all(id).map((r) => r.area_id) }

  /** Places with no area (a store from before areas). */
  unassigned () { return this.db.prepare('SELECT id, lon, lat FROM places WHERE id NOT IN (SELECT place_id FROM place_area)').all() }

  /** Per area: `{places, photos, bytes}` — photo files of its places, and its
   * share of the database (a place in n areas counts 1/n to each). Also
   * `total: {bytes, places, photos}`. */
  usage () {
    const sizes = new Map()
    for (const name of this.photoFiles()) { try { sizes.set(name, fs.statSync(path.join(this.photosDir, name)).size) } catch {} }
    let dbBytes = 0
    for (const ext of ['', '-wal', '-shm']) { try { dbBytes += fs.statSync(path.join(this.dir, 'places.sqlite' + ext)).size } catch {} }
    const rows = this.db.prepare(`SELECT id, length(feature) + ifnull(length(reviews), 0) + ifnull(length(photos), 0) AS len, photos
      FROM places`).all()
    const totalLen = rows.reduce((n, r) => n + r.len, 0) || 1
    const per = new Map() // place → {db, photoBytes, photos}
    for (const r of rows) {
      let photoBytes = 0; let photos = 0
      for (const p of r.photos ? JSON.parse(r.photos) : []) {
        const v = sizes.get(photoName(p.id, 'view')); const t = sizes.get(photoName(p.id, 'thumb'))
        if (v !== undefined) { photos++; photoBytes += v + (t || 0) }
      }
      per.set(r.id, { db: dbBytes * r.len / totalLen, photoBytes, photos })
    }
    const counts = new Map(this.db.prepare('SELECT place_id, COUNT(*) AS n FROM place_area GROUP BY place_id').all().map((r) => [r.place_id, r.n]))
    const areas = {}
    for (const { place_id: id, area_id: a } of this.db.prepare('SELECT place_id, area_id FROM place_area').all()) {
      const p = per.get(id); if (!p) continue
      const o = areas[a] || (areas[a] = { places: 0, photos: 0, bytes: 0 })
      o.places++; o.photos += p.photos
      o.bytes += (p.db + p.photoBytes) / counts.get(id)
    }
    for (const o of Object.values(areas)) o.bytes = Math.round(o.bytes)
    let photoBytes = 0; for (const v of sizes.values()) photoBytes += v
    return {
      total: { bytes: dbBytes + photoBytes, places: rows.length, photos: Math.floor(sizes.size / 2) },
      areas
    }
  }

  vacuum () { this.db.exec('VACUUM'); try { this.db.exec('PRAGMA wal_checkpoint(TRUNCATE)') } catch {} }

  setRecords (id, { reviews, photos }) {
    if (reviews !== undefined) this.db.prepare('UPDATE places SET reviews = ? WHERE id = ?').run(reviews.length ? JSON.stringify(reviews) : null, id)
    if (photos !== undefined) this.db.prepare('UPDATE places SET photos = ? WHERE id = ?').run(photos.length ? JSON.stringify(photos) : null, id)
  }

  /** `{feature, reviews, photos}` or null. */
  get (id) {
    const r = this.db.prepare('SELECT feature, reviews, photos FROM places WHERE id = ?').get(id)
    if (!r) return null
    return { feature: JSON.parse(r.feature), reviews: r.reviews ? JSON.parse(r.reviews) : [], photos: r.photos ? JSON.parse(r.photos) : [] }
  }

  /** The place of our own that links OSM element `ref` (osm:w5), if stored. */
  linkOf (ref) { return this.db.prepare('SELECT id FROM places WHERE osm = ?').get(ref)?.id || null }

  has (id) { return !!this.db.prepare('SELECT 1 FROM places WHERE id = ?').get(id) }

  /** Set every place's minzoom from its kind (cheap: one UPDATE per kind). */
  rezoom (minzoomFor) {
    const set = this.db.prepare('UPDATE places SET minzoom = ? WHERE kind = ? AND minzoom != ?')
    for (const { kind } of this.db.prepare('SELECT DISTINCT kind FROM places').all()) {
      const z = minzoomFor(kind); set.run(z, kind, z)
    }
  }

  /** Tile rows: not deleted, in the box, shown from zoom `z`. */
  inBbox (w, s, e, n, z) {
    return this.db.prepare(`SELECT id, kind, grp, name, source, lon, lat FROM places
      WHERE lon BETWEEN ? AND ? AND lat BETWEEN ? AND ? AND deleted = 0 AND minzoom <= ?`).all(w, e, s, n, z)
  }

  searchRows () {
    return this.db.prepare('SELECT id, name, kind, lon, lat, source FROM places WHERE deleted = 0').all()
  }

  count () { return this.db.prepare('SELECT COUNT(*) AS n FROM places').get().n }

  /** Ids of the places of our own (the ones that can have reviews/photos). */
  coreIds () { return this.db.prepare("SELECT id FROM places WHERE source = 'core' AND deleted = 0").all().map((r) => r.id) }

  /** `name -> remote url` of every photo file the records want. */
  wantedPhotos () {
    const out = new Map()
    for (const r of this.db.prepare('SELECT photos FROM places WHERE photos IS NOT NULL').all()) {
      for (const p of JSON.parse(r.photos)) {
        out.set(photoName(p.id, 'view'), p.url)
        out.set(photoName(p.id, 'thumb'), p.thumb_url)
      }
    }
    return out
  }

  _setMeta (k, v) { this.db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run(k, JSON.stringify(v)) }
  setMeta (obj) { this.tx(() => { for (const [k, v] of Object.entries(obj)) this._setMeta(k, v) }) }
  meta (k, dflt = null) {
    const r = this.db.prepare('SELECT value FROM meta WHERE key = ?').get(k)
    return r ? JSON.parse(r.value) : dflt
  }

  // -- photo files --------------------------------------------------------

  photoPath (name) { return PHOTO_NAME_RE.test(name) ? path.join(this.photosDir, name) : null }
  hasPhoto (id) { return PHOTO_PARTS.every((p) => fs.existsSync(path.join(this.photosDir, photoName(id, p)))) }
  storePhoto (name, body) {
    fs.mkdirSync(this.photosDir, { recursive: true })
    const part = path.join(this.photosDir, name + '.part')
    fs.writeFileSync(part, body)
    fs.renameSync(part, path.join(this.photosDir, name)) // never half a file
  }

  photoFiles () {
    try { return fs.readdirSync(this.photosDir).filter((n) => PHOTO_NAME_RE.test(n)) } catch { return [] }
  }

  removePhotoFile (name) { fs.rmSync(path.join(this.photosDir, name), { force: true }) }
}

module.exports = { Store, PHOTO_NAME_RE, PHOTO_PARTS, photoName }
