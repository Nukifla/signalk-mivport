// SPDX-License-Identifier: GPL-2.0-only
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const express = require('express')
const { routes, levelOf } = require('../plugin/lib/routes')
const { Runtime } = require('../plugin/lib/runtime')

// A fake SK app: `principal` stands in for the global http_authorize.
function serve (security, principal) {
  const rt = new Runtime({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'mivport-rt-')), options: { mivportUrl: 'http://127.0.0.1:9', live: false }, base: '/b' })
  const app = express()
  const sk = { securityStrategy: security }
  app.use((req, res, next) => { if (principal) req.skPrincipal = principal; next() })
  app.use('/b', routes(sk, rt, express))
  return new Promise((resolve) => {
    const srv = app.listen(0, () => resolve({ url: `http://127.0.0.1:${srv.address().port}/b`, close: () => { srv.close(); rt.stop() } }))
  })
}
const real = { isDummy: () => false }
const UUID = '11111111-2222-4333-8444-555555555555'
const post = (url, body, method = 'POST') => fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })

test('levelOf', () => {
  assert.equal(levelOf({}, {}), 'admin')
  assert.equal(levelOf({ securityStrategy: { isDummy: () => true } }, {}), 'admin')
  assert.equal(levelOf({ securityStrategy: real }, {}), null)
  assert.equal(levelOf({ securityStrategy: real }, { skPrincipal: { permissions: 'readonly' } }), 'readonly')
})

test('reads are public, writes need readwrite, account needs admin', async () => {
  let s = await serve(real, null)
  try {
    assert.equal((await fetch(`${s.url}/api/status`)).status, 200)
    assert.equal((await fetch(`${s.url}/style.json`)).status, 200)
    assert.equal((await fetch(`${s.url}/tiles/10/542/330.pbf`)).status, 204)
    assert.equal((await post(`${s.url}/api/places/${UUID}/review`, { stars: 4 }, 'PUT')).status, 401)
  } finally { s.close() }
  s = await serve(real, { identifier: 'u', permissions: 'readonly' })
  try {
    const st = await (await fetch(`${s.url}/api/status`)).json()
    assert.equal(st.canWrite, false)
    assert.equal((await post(`${s.url}/api/places/${UUID}/review`, { stars: 4 }, 'PUT')).status, 403)
  } finally { s.close() }
  s = await serve(real, { identifier: 'u', permissions: 'readwrite' })
  try {
    const r = await post(`${s.url}/api/places/${UUID}/review`, { rating: 4, text: 'ok' }, 'PUT')
    assert.equal(r.status, 200)
    const { item } = await r.json()
    assert.deepEqual(item.payload, { stars: 4, body: 'ok' })
    assert.equal((await post(`${s.url}/api/places/${UUID}/review`, { stars: 9 }, 'PUT')).status, 400)
    assert.equal((await post(`${s.url}/api/account/login`, { username: 'a', password: 'b' })).status, 403)
    assert.equal((await (await fetch(`${s.url}/api/outbox`)).json()).length, 1)
  } finally { s.close() }
})

test('security off allows everything; offline login answers 503', async () => {
  const s = await serve({ isDummy: () => true }, null)
  try {
    const st = await (await fetch(`${s.url}/api/status`)).json()
    assert.equal(st.isAdmin, true)
    assert.equal((await post(`${s.url}/api/account/login`, { username: 'a', password: 'b' })).status, 503)
    const r = await post(`${s.url}/api/edits`, { op: 'create', set: { kind: 'fuel', name: 'F', geom: { lat: 55.05, lon: 10.6 } } })
    assert.equal(r.status, 200)
    const { place_id: id } = await r.json()
    const d = await (await fetch(`${s.url}/api/places/${id}`)).json()
    assert.equal(d.place.properties.name, 'F')
    assert.equal(d.offline, true)
    const idx = await (await fetch(`${s.url}/api/search-index`)).json()
    assert.deepEqual(idx.map((x) => x.id), [id])
    const n = 2 ** 14; const ty = Math.floor((1 - Math.asinh(Math.tan(55.05 * Math.PI / 180)) / Math.PI) / 2 * n)
    const tile = await fetch(`${s.url}/tiles/14/${Math.floor((10.6 + 180) / 360 * n)}/${ty}.pbf`)
    assert.equal(tile.status, 200)
  } finally { s.close() }
})

test('points: the places in a box, as the tiles hold them', async () => {
  // No /v1/kinds here: every kind is group "other", shown from z13.
  const s = await serve(undefined, null)
  try {
    const r = await post(`${s.url}/api/edits`, { op: 'create', set: { kind: 'anchorage', name: 'Cove', geom: { lat: 55.05, lon: 10.6 } } })
    assert.equal(r.status, 200)
    const { place_id: id } = await r.json()
    const pts = await (await fetch(`${s.url}/api/points?bbox=10.5,55,10.7,55.1&zoom=13.5`)).json()
    assert.equal(pts.length, 1)
    assert.equal(pts[0].id, id)
    assert.equal(pts[0].local, 1)
    assert.deepEqual(await (await fetch(`${s.url}/api/points?bbox=11,55,11.2,55.1&zoom=13.5`)).json(), [])
    assert.equal((await fetch(`${s.url}/api/points?bbox=10.5,55&zoom=12`)).status, 400)
  } finally { s.close() }
})

test('areas: countries/storage public, area changes need admin', async () => {
  const s = await serve(real, { identifier: 'u', permissions: 'readwrite' })
  try {
    const cs = await (await fetch(`${s.url}/api/countries`)).json()
    assert.ok(cs.some((c) => c.iso === 'DK' && c.bbox && !c.polys))
    const st = await (await fetch(`${s.url}/api/storage`)).json()
    assert.deepEqual(st.areas, []); assert.equal(st.total.places, 0); assert.ok(st.free > 0)
    assert.equal((await post(`${s.url}/api/areas`, { kind: 'country', iso: 'DK' })).status, 403)
    assert.equal((await fetch(`${s.url}/api/areas/country-dk`, { method: 'DELETE' })).status, 403)
    assert.equal((await post(`${s.url}/api/account/token`, { token: 'x' })).status, 403)
  } finally { s.close() }
  const a = await serve(real, { identifier: 'a', permissions: 'admin' })
  try {
    assert.equal((await post(`${a.url}/api/areas`, { kind: 'box', bbox: [1, 2, 0, 3] })).status, 400)
    assert.equal((await fetch(`${a.url}/api/areas/nope`, { method: 'DELETE' })).status, 404)
    assert.equal((await fetch(`${a.url}/api/estimate?iso=DK`)).status, 503) // offline: no manifest
  } finally { a.close() }
})
