// SPDX-License-Identifier: GPL-2.0-only
// mivport place shapes and the map's groups — the pure, network-free half.
// Ports mivnav backend/mivnav/features/poi/mivport/mapping.py (normalize) and
// local.py (OSM refs); group colours/zooms from poi-testclient icons.js and
// map.js (GROUP_COLORS, GROUP_ZOOMS).
//
// A place is kept in the API's shape (`/v1/places/{id}` → `feature`): a
// GeoJSON Feature with OSM parts nested under `properties.osm`. Export lines
// (`<region>.geojsonl.gz`) carry them flat (`osm_type`, `osm_id`, ...) and are
// turned into that shape by `normalize`.
'use strict'

const GROUP_COLORS = {
  harbour: '#1d6fe0',
  anchoring: '#7c3aed',
  service: '#c2410c',
  facility: '#0f8a4f',
  shore: '#c0266d',
  other: '#5b6470'
}
/** The zoom from which places of a group show (testclient GROUP_ZOOMS). */
const GROUP_ZOOMS = { harbour: 0, anchoring: 8, service: 10, facility: 12, shore: 13, other: 13 }

const OSM_REF_RE = /^osm:([nwr])([1-9][0-9]{0,18})$/
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const OSM_TYPES = { n: 'node', w: 'way', r: 'relation' }

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
const nonEmpty = (v) => (isObj(v) && Object.keys(v).length ? v : undefined)

/** `osm:w5` → `{type: 'way', id: 5}`. */
function osmOf (ref) {
  const m = OSM_REF_RE.exec(ref || '')
  return m ? { type: OSM_TYPES[m[1]], id: Number(m[2]) } : null
}
function osmRef (osm) {
  return isObj(osm) && ['node', 'way', 'relation'].includes(osm.type) && Number.isInteger(osm.id)
    ? `osm:${osm.type[0]}${osm.id}`
    : null
}
const isPlaceId = (ref) => UUID_RE.test(ref) || OSM_REF_RE.test(ref)

function lonlat (geometry) {
  if (!isObj(geometry) || geometry.type !== 'Point' || !Array.isArray(geometry.coordinates)) return null
  const [lon, lat] = geometry.coordinates.map(Number)
  if (!(lon >= -180 && lon <= 180 && lat >= -90 && lat <= 90)) return null
  return [lon, lat]
}

/** A place in either shape → the API Feature, or null when malformed
 * (no id, no kind, no point). */
function normalize (feature) {
  if (!isObj(feature) || !isObj(feature.properties)) return null
  const ll = lonlat(feature.geometry)
  const p = feature.properties
  if (!ll || typeof p.id !== 'string' || !p.id || typeof p.kind !== 'string' || !p.kind) return null
  const props = { ...p }
  const nested = isObj(p.osm) ? { ...p.osm } : {}
  for (const [flat, k] of [['osm_type', 'type'], ['osm_id', 'id'], ['osm_tags', 'tags'], ['osm_attrs', 'attrs']]) {
    if (p[flat] !== undefined && p[flat] !== null && nested[k] === undefined) nested[k] = p[flat]
    delete props[flat]
  }
  if (osmRef(nested)) props.osm = nested
  else delete props.osm
  props.source = p.source === 'core' ? 'core' : 'osm'
  if (typeof props.name === 'string') props.name = props.name.trim() || undefined
  return { type: 'Feature', id: p.id, geometry: { type: 'Point', coordinates: ll }, properties: props }
}

/** Flat row fields of a feature (for the store and the tiles). */
function rowOf (feature, groupOf) {
  const p = feature.properties
  const [lon, lat] = feature.geometry.coordinates
  const group = groupOf(p.kind)
  return {
    id: p.id,
    kind: p.kind,
    grp: group,
    minzoom: GROUP_ZOOMS[group] ?? GROUP_ZOOMS.other,
    name: p.name || null,
    source: p.source === 'core' ? 'core' : 'osm',
    lon,
    lat,
    rev: Number.isInteger(p.rev) ? p.rev : null,
    deleted: p.status === 'deleted' ? 1 : 0,
    osm: osmRef(p.osm)
  }
}

/** `kind -> group` from mivport's `/v1/kinds` body (`{kinds: [{name, group}]}`). */
function groupLookup (kindsBody) {
  const map = new Map()
  for (const k of (kindsBody && kindsBody.kinds) || []) {
    if (k && typeof k.name === 'string') map.set(k.name, GROUP_COLORS[k.group] ? k.group : 'other')
  }
  return (kind) => map.get(kind) || 'other'
}

module.exports = {
  GROUP_COLORS,
  GROUP_ZOOMS,
  OSM_REF_RE,
  UUID_RE,
  isObj,
  nonEmpty,
  osmOf,
  osmRef,
  isPlaceId,
  normalize,
  rowOf,
  groupLookup
}
