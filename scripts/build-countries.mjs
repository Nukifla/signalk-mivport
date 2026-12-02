// SPDX-License-Identifier: GPL-2.0-only
// Builds plugin/data/countries.json.gz (iso, name, bbox, simplified polygons)
// from Natural Earth 1:50m admin-0 countries (public domain), as bundled by
// mivnav (backend/mivnav/geo/data/ne_50m_admin_0_countries.geojson.gz).
//
//   node scripts/build-countries.mjs [path/to/ne_50m_admin_0_countries.geojson.gz]
//
// Polygons are Douglas-Peucker simplified (TOLERANCE degrees, ~3 km) and
// rounded to 2 decimals: the cull keeps a 15 km sea margin anyway.
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { fileURLToPath } from 'node:url'

const TOLERANCE = 0.03
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const src = process.argv[2] || path.join(root, '../mivnav/backend/mivnav/geo/data/ne_50m_admin_0_countries.geojson.gz')
const out = path.join(root, 'plugin/data/countries.json.gz')

function segDist2 (p, a, b) {
  let dx = b[0] - a[0]; let dy = b[1] - a[1]
  if (dx || dy) {
    const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy)))
    dx = a[0] + t * dx - p[0]; dy = a[1] + t * dy - p[1]
  } else { dx = a[0] - p[0]; dy = a[1] - p[1] }
  return dx * dx + dy * dy
}

function simplify (pts, tol) {
  const keep = new Uint8Array(pts.length); keep[0] = keep[pts.length - 1] = 1
  const stack = [[0, pts.length - 1]]
  while (stack.length) {
    const [i, j] = stack.pop()
    let best = 0; let at = -1
    for (let k = i + 1; k < j; k++) { const d = segDist2(pts[k], pts[i], pts[j]); if (d > best) { best = d; at = k } }
    if (best > tol * tol) { keep[at] = 1; stack.push([i, at], [at, j]) }
  }
  return pts.filter((_, k) => keep[k])
}

const r3 = (v) => Math.round(v * 100) / 100
const fc = JSON.parse(zlib.gunzipSync(fs.readFileSync(src)))
const byIso = new Map()
for (const f of fc.features) {
  const iso = String(f.properties.iso).toUpperCase()
  const g = f.geometry
  const polys = g.type === 'Polygon' ? [g.coordinates] : g.coordinates
  const c = byIso.get(iso) || { iso, name: String(f.properties.name), polys: [] }
  for (const poly of polys) {
    const rings = []
    for (const [i, ring] of poly.entries()) {
      let s = simplify(ring, TOLERANCE)
      if (s.length < 4) { if (i > 0) continue; s = ring } // keep small islands whole, drop tiny holes
      rings.push(s.map(([x, y]) => [r3(x), r3(y)]).filter((p, k, a) => !k || p[0] !== a[k - 1][0] || p[1] !== a[k - 1][1]))
    }
    if (rings.length) c.polys.push(rings)
  }
  byIso.set(iso, c)
}
const countries = [...byIso.values()].map((c) => {
  const b = [Infinity, Infinity, -Infinity, -Infinity]
  for (const p of c.polys) for (const [x, y] of p[0]) { b[0] = Math.min(b[0], x); b[1] = Math.min(b[1], y); b[2] = Math.max(b[2], x); b[3] = Math.max(b[3], y) }
  return { iso: c.iso, name: c.name, bbox: b, polys: c.polys }
}).sort((a, b) => a.name.localeCompare(b.name))
fs.mkdirSync(path.dirname(out), { recursive: true })
fs.writeFileSync(out, zlib.gzipSync(JSON.stringify(countries), { level: 9 }))
console.log(`${countries.length} countries, ${countries.reduce((n, c) => n + c.polys.reduce((m, p) => m + p.reduce((k, r) => k + r.length, 0), 0), 0)} points, ${fs.statSync(out).size} bytes → ${path.relative(root, out)}`)
