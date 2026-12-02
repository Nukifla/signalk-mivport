// SPDX-License-Identifier: GPL-2.0-only
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const mvt = require('../plugin/lib/mvt')

test('encode/decode round trip', () => {
  const feats = [
    { x: 10, y: 4000, id: mvt.numericId('osm:n1'), props: { id: 'osm:n1', kind: 'marina', group: 'harbour', name: 'Æblehavn', local: 0 } },
    { x: -20, y: 4100, id: 3000000000, props: { id: 'b', kind: 'fuel', group: 'service', name: null, local: 1, ok: true, f: 1.5 } }
  ]
  const [layer, ...rest] = mvt.decodeTile(mvt.encodePointLayer('places', feats))
  assert.equal(rest.length, 0)
  assert.equal(layer.name, 'places')
  assert.equal(layer.extent, 4096)
  assert.deepEqual(layer.features.map((f) => [f.id, f.x, f.y, f.type]), [[feats[0].id, 10, 4000, 1], [3000000000, -20, 4100, 1]])
  assert.deepEqual(layer.features[0].props, feats[0].props)
  assert.deepEqual(layer.features[1].props, { id: 'b', kind: 'fuel', group: 'service', local: 1, ok: true, f: 1.5 })
})

test('empty tile', () => assert.equal(mvt.encodePointLayer('places', []).length, 0))

test('tile maths', () => {
  const [w, s, e, n] = mvt.tileBbox(10, 542, 330)
  assert.ok(w < e && s < n)
  assert.deepEqual(mvt.tileXY(w, n, 10, 542, 330), [0, 0])
  assert.deepEqual(mvt.tileXY(e, s, 10, 542, 330), [4096, 4096])
})
