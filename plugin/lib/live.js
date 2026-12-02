// SPDX-License-Identifier: GPL-2.0-only
// mivport LIVE: places worldwide while the boat is online, cut per map tile
// from mivport's own GET /v1/places?bbox= and held only in RAM. Port of
// mivnav backend/mivnav/features/poi/mivport/live.py. A failed request puts
// the client in its offline backoff, so tiles answer at once at sea.
'use strict'

const { tileBbox } = require('./mvt')
const { normalize, rowOf } = require('./mapping')
const { MivportError } = require('./client')
const { review, photo } = require('./source')

/** Below this a tile's bbox is too big to ask for. */
const MIN_ZOOM = 6
const TILE_LIMIT = 1000
const TILE_TTL_MS = 10 * 60 * 1000
const DETAIL_TTL_MS = 5 * 60 * 1000
const TIMEOUT_MS = 10000
const MAX_TILES = 256
const MAX_DETAILS = 64

/** A small TTL'd LRU on a Map (insertion order). */
class Lru {
  constructor (max, ttl, now) { Object.assign(this, { max, ttl, now, map: new Map() }) }
  get (k) {
    const hit = this.map.get(k)
    if (!hit || this.now() - hit.at >= this.ttl) return undefined
    this.map.delete(k); this.map.set(k, hit)
    return hit.v
  }

  set (k, v) {
    this.map.delete(k); this.map.set(k, { at: this.now(), v })
    while (this.map.size > this.max) this.map.delete(this.map.keys().next().value)
  }

  clear () { this.map.clear() }
  delete (k) { this.map.delete(k) }
}

class Live {
  constructor (client, { now = Date.now } = {}) {
    this.client = client
    this.tiles = new Lru(MAX_TILES, TILE_TTL_MS, now)
    this.details = new Lru(MAX_DETAILS, DETAIL_TTL_MS, now)
  }

  /** Rows (as store.inBbox) of tile z/x/y; throws when offline. */
  async tileRows (z, x, y, groupOf) {
    if (z < MIN_ZOOM) return []
    const key = `${this.client.baseUrl()}|${z}/${x}/${y}`
    const hit = this.tiles.get(key)
    if (hit) return hit
    const [w, s, e, n] = tileBbox(z, x, y)
    const body = await this.client.getJson(`/v1/places?bbox=${w.toFixed(6)},${s.toFixed(6)},${e.toFixed(6)},${n.toFixed(6)}&limit=${TILE_LIMIT}`,
      { backoff: true, timeout: TIMEOUT_MS })
    if (!Array.isArray(body?.features)) throw new MivportError('/v1/places: no feature list')
    const rows = []
    for (const raw of body.features) {
      const f = normalize(raw)
      if (!f) continue
      const row = rowOf(f, groupOf)
      if (!row.deleted && row.minzoom <= z) rows.push(row)
    }
    this.tiles.set(key, rows)
    return rows
  }

  /** `{feature, reviews, photos, attribution}` as mivport has it now, or
   * null when mivport doesn't know the place. */
  async detail (id) {
    const key = `${this.client.baseUrl()}|${id}`
    const hit = this.details.get(key)
    if (hit) return hit
    const got = await this.client.place(id, { backoff: true, timeout: TIMEOUT_MS })
    if (!got.feature) return null
    const feature = normalize(got.feature)
    if (!feature) throw new MivportError(`place ${id}: malformed`)
    if (got.deleted) feature.properties.status = 'deleted'
    let reviews = []; let photos = []
    if (feature.properties.source === 'core') { // a bare OSM element has none
      reviews = (await this.client.placeReviews(id, { backoff: true })).map(review).filter(Boolean)
      photos = (await this.client.placePhotos(id, { backoff: true })).map((r) => photo(r, this.client)).filter(Boolean)
    }
    const out = { feature, reviews, photos, attribution: got.attribution || null }
    this.details.set(key, out)
    return out
  }

  /** Forget a place's detail and the cached tiles (after the boat wrote). */
  forget (id) {
    this.details.delete(`${this.client.baseUrl()}|${id}`)
    this.tiles.clear()
  }
}

module.exports = { Live, MIN_ZOOM }
