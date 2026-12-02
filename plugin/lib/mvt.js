// SPDX-License-Identifier: GPL-2.0-only
// A tiny MVT 2.1 encoder for ONE layer of POINT features, hand-rolled
// protobuf. Port of mivnav backend/mivnav/features/poi/mvt.py
// (encode_point_layer / decode_point_layer), plus numeric feature ids.
'use strict'

const EXTENT = 4096
const MAX_LAT = 85.0511287798066

function varint (out, v) {
  // Values here stay below 2^53; use arithmetic, not bit ops, past 2^31.
  while (v > 0x7f) {
    out.push((v % 128) | 0x80)
    v = Math.floor(v / 128)
  }
  out.push(v)
}
const zigzag = (v) => (v >= 0 ? v * 2 : -v * 2 - 1)
const key = (out, field, wire) => varint(out, (field << 3) | wire)
function lenField (out, field, bytes) {
  key(out, field, 2)
  varint(out, bytes.length)
  for (const b of bytes) out.push(b)
}
const utf8 = (s) => Buffer.from(String(s), 'utf8')

function encodeValue (v) {
  const out = []
  if (typeof v === 'boolean') { key(out, 7, 0); varint(out, v ? 1 : 0) } else if (Number.isInteger(v)) { key(out, 6, 0); varint(out, zigzag(v)) } else if (typeof v === 'number') {
    key(out, 3, 1) // double
    const b = Buffer.alloc(8); b.writeDoubleLE(v); out.push(...b)
  } else lenField(out, 1, utf8(v))
  return out
}

/** Encode points `{x, y, id?, props}` (tile-local 0..EXTENT, may lie a bit
 * outside as a buffer) as a one-layer tile. Null/undefined props are left
 * out. Returns an empty Buffer for no features. */
function encodePointLayer (layer, features) {
  const keys = new Map(); const values = new Map()
  const body = []
  let count = 0
  for (const { x, y, id, props } of features) {
    const tags = []
    for (const [k, v] of Object.entries(props || {})) {
      if (v === null || v === undefined) continue
      if (!keys.has(k)) keys.set(k, keys.size)
      const enc = encodeValue(v); const sig = enc.join(',')
      if (!values.has(sig)) values.set(sig, { i: values.size, enc })
      tags.push(keys.get(k), values.get(sig).i)
    }
    const fb = []
    if (Number.isInteger(id) && id >= 0) { key(fb, 1, 0); varint(fb, id) }
    const packed = []; tags.forEach((t) => varint(packed, t))
    lenField(fb, 2, packed)
    key(fb, 3, 0); varint(fb, 1) // POINT
    const geom = []; varint(geom, 9) // MoveTo, count 1
    varint(geom, zigzag(Math.round(x))); varint(geom, zigzag(Math.round(y)))
    lenField(fb, 4, geom)
    lenField(body, 2, fb)
    count++
  }
  if (!count) return Buffer.alloc(0)
  const lay = []
  key(lay, 15, 0); varint(lay, 2)
  lenField(lay, 1, utf8(layer))
  for (const b of body) lay.push(b)
  for (const k of keys.keys()) lenField(lay, 3, utf8(k))
  for (const { enc } of values.values()) lenField(lay, 4, enc)
  key(lay, 5, 0); varint(lay, EXTENT)
  const out = []
  lenField(out, 3, lay)
  return Buffer.from(out)
}

// -- decoding (tests, debugging) ---------------------------------------------

function readVarint (buf, i) {
  let r = 0; let mul = 1; let b
  do { b = buf[i++]; r += (b & 0x7f) * mul; mul *= 128 } while (b >= 0x80)
  return [r, i]
}
function * fields (buf) {
  let i = 0
  while (i < buf.length) {
    let k; [k, i] = readVarint(buf, i)
    const field = Math.floor(k / 8); const wire = k & 7; let v
    if (wire === 0) [v, i] = readVarint(buf, i)
    else if (wire === 2) { let n; [n, i] = readVarint(buf, i); v = buf.subarray(i, i + n); i += n } else if (wire === 1) { v = buf.subarray(i, i + 8); i += 8 } else if (wire === 5) { v = buf.subarray(i, i + 4); i += 4 } else throw new Error(`wire type ${wire}`)
    yield [field, wire, v]
  }
}
const unzig = (v) => (v % 2 ? -(v + 1) / 2 : v / 2)
function packedOf (buf) { const out = []; let i = 0; while (i < buf.length) { let v; [v, i] = readVarint(buf, i); out.push(v) } return out }
function decodeValue (buf) {
  for (const [f, , v] of fields(buf)) {
    if (f === 1) return Buffer.from(v).toString('utf8')
    if (f === 2) return Buffer.from(v).readFloatLE()
    if (f === 3) return Buffer.from(v).readDoubleLE()
    if (f === 4 || f === 5) return v
    if (f === 6) return unzig(v)
    if (f === 7) return !!v
  }
  return null
}

/** `{name, extent, features: [{id, x, y, props}]}` of every layer. */
function decodeTile (tile) {
  const layers = []
  for (const [f, , raw] of fields(tile)) {
    if (f !== 3) continue
    const L = { name: null, extent: 4096, features: [] }; const keys = []; const vals = []; const feats = []
    for (const [g, , v] of fields(raw)) {
      if (g === 1) L.name = Buffer.from(v).toString()
      else if (g === 2) feats.push(v)
      else if (g === 3) keys.push(Buffer.from(v).toString())
      else if (g === 4) vals.push(decodeValue(v))
      else if (g === 5) L.extent = v
    }
    for (const fb of feats) {
      const feat = { id: undefined, x: 0, y: 0, type: 0, props: {} }; let tags = []; let geom = []
      for (const [g, , v] of fields(fb)) {
        if (g === 1) feat.id = v
        else if (g === 2) tags = packedOf(v)
        else if (g === 3) feat.type = v
        else if (g === 4) geom = packedOf(v)
      }
      feat.x = unzig(geom[1]); feat.y = unzig(geom[2])
      for (let i = 0; i + 1 < tags.length; i += 2) feat.props[keys[tags[i]]] = vals[tags[i + 1]]
      L.features.push(feat)
    }
    layers.push(L)
  }
  return layers
}

// -- tile maths (port of live.py tile_bbox / _tile_xy) -----------------------

/** [minlon, minlat, maxlon, maxlat] of a slippy tile. */
function tileBbox (z, x, y) {
  const n = 2 ** z
  const lat = (ty) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * ty) / n))) * 180) / Math.PI
  return [(x / n) * 360 - 180, lat(y + 1), ((x + 1) / n) * 360 - 180, lat(y)]
}

/** lon/lat → tile-local coords (not clamped: the caller picks a buffer). */
function tileXY (lon, lat, z, x, y) {
  const n = 2 ** z
  lat = Math.min(Math.max(lat, -MAX_LAT), MAX_LAT)
  const fx = ((lon + 180) / 360) * n - x
  const fy = ((1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2) * n - y
  return [Math.round(fx * EXTENT), Math.round(fy * EXTENT)]
}

/** A stable numeric feature id for a string id (FNV-1a, 32 bit). */
function numericId (s) {
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) }
  return h >>> 0
}

module.exports = { EXTENT, encodePointLayer, decodeTile, tileBbox, tileXY, numericId }
