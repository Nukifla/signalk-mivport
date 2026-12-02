// SPDX-License-Identifier: GPL-2.0-only
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { Store } = require('../plugin/lib/store')
const { normalize, rowOf, groupLookup } = require('../plugin/lib/mapping')

const groupOf = groupLookup({ kinds: [{ name: 'marina', group: 'harbour' }, { name: 'fuel', group: 'service' }] })
const line = (id, kind, lon, lat, extra = {}) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [lon, lat] }, properties: { id, kind, ...extra } })

test('normalize: export line → API shape', () => {
  const f = normalize(line('osm:w5', 'marina', 10, 55, { osm_type: 'way', osm_id: 5, osm_tags: { a: 1 }, name: ' X ', source: 'osm' }))
  assert.deepEqual(f.properties.osm, { type: 'way', id: 5, tags: { a: 1 } })
  assert.equal(f.properties.name, 'X')
  assert.equal(f.properties.osm_type, undefined)
  assert.equal(normalize(line('', 'marina', 1, 1)), null)
  assert.equal(normalize(line('a', 'marina', 200, 1)), null)
})

test('store: replace, bbox query by zoom, records, meta', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mivport-store-'))
  const s = new Store(dir)
  const feats = [line('a', 'marina', 10.5, 55.0), line('b', 'fuel', 10.6, 55.1), line('c', 'marina', 12, 57, { status: 'deleted' })].map(normalize)
  s.replaceAll(feats.map((f) => ({ row: rowOf(f, groupOf), feature: f, reviews: f.properties.id === 'a' ? [{ id: 'r', stars: 4 }] : [], photos: [] })), { seq: 7 })
  assert.equal(s.count(), 3)
  assert.deepEqual(s.inBbox(10, 54, 11, 56, 8).map((r) => r.id), ['a']) // fuel shows from 10
  assert.deepEqual(s.inBbox(10, 54, 11, 56, 12).map((r) => r.id).sort(), ['a', 'b'])
  assert.deepEqual(s.inBbox(11, 56, 13, 58, 14), []) // deleted
  assert.equal(s.get('a').reviews[0].stars, 4)
  assert.equal(s.meta('seq'), 7)
  s.put(rowOf(feats[0], groupOf), feats[0]) // keeps records
  assert.equal(s.get('a').reviews.length, 1)
  s.setRecords('a', { reviews: [] })
  assert.deepEqual(s.get('a').reviews, [])
  assert.deepEqual(s.searchRows().map((r) => r.id).sort(), ['a', 'b'])
  assert.equal(s.photoPath('../x'), null)
  s.close()
})
