// SPDX-License-Identifier: GPL-2.0-only
// Download areas: a country (by ISO code, from the bundled Natural Earth
// borders in ../data/countries.json.gz — scripts/build-countries.mjs) or a
// lon/lat box. Ports mivnav backend/mivnav/features/poi/ingest.py
// (cull_to_country, cull_to_bboxes), features/poi/clip.py (point_in_country,
// near_country, COUNTRY_CLIP_BUFFER_KM) and mivport/source.py (pick_exports).
'use strict'

const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const zlib = require('node:zlib')

/** Places this close to a country's border or coast belong to it: harbours,
 * anchorages and buoys off the coast (clip.py COUNTRY_CLIP_BUFFER_KM). */
const COUNTRY_MARGIN_KM = 15
const KM_PER_DEG_LAT = 110.57
const KM_PER_DEG_LON = 111.32
const DATA = path.join(__dirname, '..', 'data', 'countries.json.gz')

let countries = null
/** iso → {iso, name, bbox, polys: [[ring [[lon, lat]...] ...] ...]} */
function load () {
  if (!countries) countries = new Map(JSON.parse(zlib.gunzipSync(fs.readFileSync(DATA))).map((c) => [c.iso, c]))
  return countries
}
const country = (iso) => load().get(String(iso || '').toUpperCase()) || null
const listCountries = () => [...load().values()].map(({ iso, name, bbox }) => ({ iso, name, bbox }))

const inBbox = (x, y, b) => b[0] <= x && x <= b[2] && b[1] <= y && y <= b[3]
// Strict: a box that only touches a cell edge does not fetch that cell.
const overlaps = (a, b) => a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1]
const covers = (o, i) => o[0] <= i[0] && o[1] <= i[1] && o[2] >= i[2] && o[3] >= i[3]

function ringBbox (ring) {
  const b = [Infinity, Infinity, -Infinity, -Infinity]
  for (const [x, y] of ring) { b[0] = Math.min(b[0], x); b[1] = Math.min(b[1], y); b[2] = Math.max(b[2], x); b[3] = Math.max(b[3], y) }
  return b
}

/** `b` grown by `km` (the lon margin at the box's highest |lat|) — ingest.py _expand_bbox. */
function expandBbox (b, km) {
  const dlat = km / KM_PER_DEG_LAT
  const cos = Math.max(Math.cos((Math.max(Math.abs(b[1]), Math.abs(b[3])) + dlat) * Math.PI / 180), 1e-6)
  const dlon = km / (KM_PER_DEG_LON * cos)
  return [Math.max(b[0] - dlon, -180), Math.max(b[1] - dlat, -90), Math.min(b[2] + dlon, 180), Math.min(b[3] + dlat, 90)]
}

function pointInRing (x, y, ring) {
  let inside = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i]; const [xj, yj] = ring[j]
    if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) inside = !inside
  }
  return inside
}

const pointInPolygon = (x, y, poly) => pointInRing(x, y, poly[0]) && !poly.slice(1).some((h) => pointInRing(x, y, h))

/** Approx. km from the point to segment a-b, equirectangular around the point (clip.py). */
function segKm (x, y, ax, ay, bx, by) {
  const c = Math.cos(y * Math.PI / 180)
  const axk = (ax - x) * KM_PER_DEG_LON * c; const ayk = (ay - y) * KM_PER_DEG_LAT
  const dx = (bx - x) * KM_PER_DEG_LON * c - axk; const dy = (by - y) * KM_PER_DEG_LAT - ayk
  const l2 = dx * dx + dy * dy
  const t = l2 ? Math.max(0, Math.min(1, -(axk * dx + ayk * dy) / l2)) : 0
  return Math.hypot(axk + t * dx, ayk + t * dy)
}

function nearRing (x, y, ring, km) {
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i]; const b = ring[(i + 1) % ring.length]
    if (segKm(x, y, a[0], a[1], b[0], b[1]) <= km) return true
  }
  return false
}

/** (lon, lat) → in the country or within `km` of any of its rings
 * (cull_to_country: whole-country prefilter, then per polygon/ring bbox). */
function countryTest (c, km = COUNTRY_MARGIN_KM) {
  const polys = c.polys.map((p) => [ringBbox(p[0]), p])
  const rings = c.polys.flatMap((p) => p.map((r) => [expandBbox(ringBbox(r), km), r]))
  const outer = expandBbox(c.bbox, km)
  return (x, y) => inBbox(x, y, outer) && (
    polys.some(([b, p]) => inBbox(x, y, b) && pointInPolygon(x, y, p)) ||
    rings.some(([b, r]) => inBbox(x, y, b) && nearRing(x, y, r, km)))
}

/** A GeoJSON point feature → is it in `area`. */
function areaCuller (area) {
  let test
  if (area.kind === 'country') {
    const c = country(area.iso)
    test = c ? countryTest(c) : (x, y) => inBbox(x, y, area.bbox)
  } else test = (x, y) => inBbox(x, y, area.bbox)
  return (f) => { const [x, y] = f.geometry.coordinates; return test(x, y) }
}

const isBbox = (b) => Array.isArray(b) && b.length === 4 && b.every(Number.isFinite) &&
  b[0] >= -180 && b[2] <= 180 && b[1] >= -90 && b[3] <= 90 && b[0] < b[2] && b[1] < b[3]

const fmt = (v, pos, neg) => `${Math.abs(v).toFixed(2)}°${v >= 0 ? pos : neg}`

/**
 * An area from a request: `{kind: 'country', iso}` or `{kind: 'box', bbox,
 * name?}` (kind may be left out), or a legacy region name ('denmark' → DK,
 * 'all' → the world box). Null when it names nothing.
 */
function makeArea (spec) {
  if (typeof spec === 'string') {
    if (spec === 'all') return makeArea({ kind: 'box', bbox: [-180, -90, 180, 90], name: 'World' })
    const want = spec.toLowerCase().replace(/[_-]+/g, ' ')
    const c = [...load().values()].find((c) => c.name.toLowerCase() === want || c.iso.toLowerCase() === want)
    return c ? makeArea({ kind: 'country', iso: c.iso }) : null
  }
  if (!spec || typeof spec !== 'object') return null
  if (spec.kind === 'country' || (spec.kind === undefined && spec.iso)) {
    const c = country(spec.iso)
    return c && { id: `country-${c.iso.toLowerCase()}`, kind: 'country', name: c.name, iso: c.iso, bbox: c.bbox }
  }
  if (spec.kind !== undefined && spec.kind !== 'box') return null
  const b = Array.isArray(spec.bbox) ? spec.bbox.map(Number) : null
  if (!isBbox(b)) return null
  const bbox = b.map((v) => Math.round(v * 1e4) / 1e4)
  const name = typeof spec.name === 'string' && spec.name.trim()
    ? spec.name.trim().slice(0, 80)
    : `${fmt(bbox[1], 'N', 'S')} ${fmt(bbox[0], 'E', 'W')} – ${fmt(bbox[3], 'N', 'S')} ${fmt(bbox[2], 'E', 'W')}`
  const id = 'box-' + crypto.createHash('sha1').update(bbox.join(',')).digest('hex').slice(0, 10)
  return { id, kind: 'box', name, bbox }
}

const size = (entries) => entries.reduce((n, e) => n + (Number.isInteger(e.bytes) ? e.bytes : 0), 0)

/** The manifest entries to download for the box `target`, the fewest bytes
 * of: the grid/ cells touching it (complete when the manifest has
 * `grid_deg`), the smallest region file whose bbox covers it, or `all`
 * (source.py pick_exports). */
function pickExports (manifest, target) {
  const all = manifest.files.find((f) => f.path === 'all.geojsonl.gz')
  let best = all ? [all] : []
  const grid = []
  for (const e of manifest.files) {
    if (typeof e?.path !== 'string' || !e.path.endsWith('.geojsonl.gz') || !isBboxLoose(e.bbox)) continue
    if (e.path.startsWith('grid/')) { if (overlaps(e.bbox, target)) grid.push(e) } else if (covers(e.bbox, target) && (!best.length || size([e]) < size(best))) best = [e]
  }
  if ('grid_deg' in manifest && (!best.length || size(grid) < size(best))) best = grid.sort((a, b) => a.path.localeCompare(b.path))
  return best
}
const isBboxLoose = (b) => Array.isArray(b) && b.length === 4 && b.every(Number.isFinite)

/** {bytes, files} a download of `area` fetches. */
function estimate (manifest, area) {
  const files = pickExports(manifest, area.bbox)
  return { bytes: size(files), files: files.map((f) => f.path) }
}

module.exports = { COUNTRY_MARGIN_KM, listCountries, country, makeArea, areaCuller, countryTest, pickExports, estimate, isBbox, expandBbox }
