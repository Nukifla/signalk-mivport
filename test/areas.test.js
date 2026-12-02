// SPDX-License-Identifier: GPL-2.0-only
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { makeArea, areaCuller, countryTest, country, pickExports, listCountries } = require('../plugin/lib/areas')
const { Store } = require('../plugin/lib/store')
const { normalize, rowOf, groupLookup } = require('../plugin/lib/mapping')
const { Client } = require('../plugin/lib/client')
const { Account } = require('../plugin/lib/account')

const pt = (lon, lat) => ({ geometry: { type: 'Point', coordinates: [lon, lat] } })

test('areas: countries, legacy names, boxes', () => {
  assert.ok(listCountries().length > 200)
  const dk = makeArea({ kind: 'country', iso: 'dk' })
  assert.equal(dk.id, 'country-dk'); assert.equal(dk.name, 'Denmark'); assert.equal(dk.bbox.length, 4)
  assert.deepEqual(makeArea('denmark'), dk) // a region-name setting from before areas
  assert.equal(makeArea('all').kind, 'box')
  const b = makeArea({ bbox: [11, 57.5, 12, 58] })
  assert.match(b.id, /^box-[0-9a-f]{10}$/)
  assert.equal(makeArea({ kind: 'box', bbox: [11, 57.5, 12, 58], name: 'x' }).id, b.id)
  assert.equal(makeArea({ bbox: [12, 57, 11, 58] }), null)
  assert.equal(makeArea({ kind: 'country', iso: 'QQ' }), null)
  assert.equal(makeArea('atlantis'), null)
})

test('cull: a box by bbox; a country by its polygon with a sea margin', () => {
  const box = areaCuller(makeArea({ bbox: [11, 57.5, 12, 58] }))
  assert.equal(box(pt(11.5, 57.7)), true)
  assert.equal(box(pt(12.1, 57.7)), false)
  const dk = areaCuller(makeArea({ kind: 'country', iso: 'DK' }))
  assert.equal(dk(pt(12.57, 55.68)), true) // Copenhagen
  assert.equal(dk(pt(8.0, 56.0)), true) // ~8 km off Jutland's west coast: kept by the margin
  assert.equal(countryTest(country('DK'), 0)(8.0, 56.0), false) // ...not without it
  assert.equal(dk(pt(7.2, 56.0)), false) // ~55 km out in the North Sea
  assert.equal(dk(pt(14.5, 57.5)), false) // inland Sweden
})

test('pickExports: grid cells, else a covering region, else all', () => {
  const m = {
    files: [
      { path: 'all.geojsonl.gz', bytes: 1000 },
      { path: 'denmark.geojsonl.gz', bytes: 300, bbox: [7, 54, 16, 58] },
      { path: 'grid/0_0.geojsonl.gz', bytes: 50, bbox: [10, 55, 12, 57] },
      { path: 'grid/1_0.geojsonl.gz', bytes: 60, bbox: [12, 55, 14, 57] },
      { path: 'grid/9_9.geojsonl.gz', bytes: 70, bbox: [30, 60, 32, 62] }
    ]
  }
  assert.deepEqual(pickExports(m, [8, 55, 9, 56]).map((e) => e.path), ['denmark.geojsonl.gz'])
  assert.deepEqual(pickExports({ ...m, grid_deg: 2 }, [11, 55.5, 13, 56]).map((e) => e.path), ['grid/0_0.geojsonl.gz', 'grid/1_0.geojsonl.gz'])
  assert.deepEqual(pickExports(m, [-10, 40, 0, 50]).map((e) => e.path), ['all.geojsonl.gz'])
})

test('place_area: deleting an area keeps places another area holds', () => {
  const s = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 'mivport-area-')))
  const g = groupLookup({ kinds: [{ name: 'marina', group: 'harbour' }] })
  const p = (id, lon, lat) => { const f = normalize({ type: 'Feature', geometry: { type: 'Point', coordinates: [lon, lat] }, properties: { id, kind: 'marina' } }); return { row: rowOf(f, g), feature: f } }
  s.replaceArea('A', [p('a', 10, 55), p('ab', 11, 55)])
  s.replaceArea('B', [p('ab', 11, 55), p('b', 12, 55)])
  assert.equal(s.count(), 3)
  assert.deepEqual(s.areaIdsOf('ab').sort(), ['A', 'B'])
  let u = s.usage()
  assert.equal(u.total.places, 3); assert.equal(u.areas.A.places, 2); assert.ok(u.areas.A.bytes > 0)
  s.replaceArea('A', [p('a', 10, 55)]) // re-download: 'ab' left A, B still holds it
  assert.ok(s.has('ab'))
  assert.equal(s.removeArea('A'), 1)
  assert.deepEqual(s.searchRows().map((r) => r.id).sort(), ['ab', 'b'])
  s.remove('b')
  assert.deepEqual(s.areaIdsOf('b'), [])
  assert.equal(s.removeArea('B'), 1)
  assert.equal(s.count(), 0)
  u = s.usage(); assert.equal(u.total.places, 0)
  s.close()
})

test('token login: checked with /v1/me, stored like a password login', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mivport-tok-'))
  const seen = []
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    seen.push([url, init.headers.Authorization])
    const ok = init.headers.Authorization === 'Bearer good'
    return new Response(JSON.stringify(ok ? { username: 'skipper', role: 'contributor' } : { error: 'invalid token' }), { status: ok ? 200 : 401 })
  })
  const acc = new Account(dir, new Client(() => 'http://mivport.test'))
  await assert.rejects(acc.loginToken('bad'), (e) => e.status === 401 && e.message === 'token not valid')
  assert.equal(acc.loggedIn(), false)
  await acc.loginToken('good')
  assert.deepEqual(seen.at(-1), ['http://mivport.test/v1/me', 'Bearer good'])
  assert.deepEqual(acc.summary(), { loggedIn: true, username: 'skipper', role: 'contributor', pendingDevice: null })
  const file = path.join(dir, 'account.json')
  assert.equal(fs.statSync(file).mode & 0o777, 0o600)
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).server, 'http://mivport.test')
  assert.equal(new Account(dir, new Client(() => 'http://other.test')).loggedIn(), false) // bound to the server
})
