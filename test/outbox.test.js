// SPDX-License-Identifier: GPL-2.0-only
'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { Outbox, OutboxError } = require('../plugin/lib/outbox')
const local = require('../plugin/lib/local')

const fresh = () => new Outbox(fs.mkdtempSync(path.join(os.tmpdir(), 'mivport-outbox-')))
const place = (id, kind = 'marina', extra = {}) => ({ type: 'Feature', id, geometry: { type: 'Point', coordinates: [10, 55] }, properties: { id, kind, source: 'core', rev: 3, ...extra } })
const UUID = '11111111-2222-4333-8444-555555555555'

test('modify merges into a never-sent modify; sent items are frozen', () => {
  const o = fresh()
  const a = o.queueEdit('modify', UUID, 3, { name: 'A', attrs: { vhf: '12' } }, place(UUID))
  const b = o.queueEdit('modify', UUID, 3, { attrs: { fee: true } }, place(UUID))
  assert.equal(a.itemId, b.itemId)
  assert.deepEqual(o.get(a.itemId).payload.set, { name: 'A', attrs: { vhf: '12', fee: true } })
  o.markSending([a.itemId]); o.unsend([a.itemId])
  const c = o.queueEdit('modify', UUID, 3, { name: 'B' }, place(UUID))
  assert.notEqual(c.itemId, a.itemId)
  const { views } = o.overlay()
  assert.equal(views.get(UUID).properties.name, 'B')
  assert.equal(views.get(UUID).properties.local, 'pending')
})

test('editing an OSM-only place is a create linked to it, and hides it', () => {
  const o = fresh()
  const r = o.queueEdit('modify', 'osm:n42', null, { name: 'N' }, place('osm:n42', 'fuel', { source: 'osm' }))
  assert.notEqual(r.placeId, 'osm:n42')
  const item = o.get(r.itemId)
  assert.equal(item.payload.op, 'create')
  assert.deepEqual(item.payload.set, { name: 'N', kind: 'fuel', osm: { type: 'node', id: 42 } })
  assert.equal(o.alias('osm:n42'), r.placeId)
  const { hidden, views } = o.overlay()
  assert.ok(hidden.has('osm:n42'))
  assert.equal(views.get(r.placeId).properties.source, 'core')
  // later writes to the OSM ref go to the new place
  assert.equal(o.get(o.queueReview('osm:n42', { stars: 5 })).place_id, r.placeId)
  assert.throws(() => o.queueEdit('delete', 'osm:n43', null, null, null), OutboxError)
})

test('delete/restore cancel; delete of a never-sent create cancels it', () => {
  const o = fresh()
  o.queueEdit('delete', UUID, 3, null, place(UUID))
  assert.equal(o.queueEdit('restore', UUID, 3, null, place(UUID)).itemId, null)
  assert.equal(o.items().length, 0)
  const c = o.queueEdit('create', null, null, { kind: 'fuel', geom: { lat: 55, lon: 10 } }, null)
  o.queueReview(c.placeId, { stars: 3 })
  assert.equal(o.queueEdit('delete', c.placeId, null, null, null).itemId, null)
  assert.equal(o.items().length, 0)
  assert.equal(o.place(c.placeId), null)
})

test('second review replaces a never-sent first; deleting queued review/photo discards', () => {
  const o = fresh()
  o.queueReview(UUID, { stars: 2 })
  const r2 = o.queueReview(UUID, { stars: 4 })
  assert.deepEqual(o.items({ kind: 'review' }).map((i) => i.id), [r2])
  assert.equal(o.queueReviewDelete(r2), null)
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xd9])
  const p = o.queuePhoto(UUID, {}, jpeg, jpeg)
  assert.ok(fs.existsSync(o.photoPath(p, 'view')))
  assert.equal(o.queuePhotoDelete(p), null)
  assert.ok(!fs.existsSync(o.photoPath(p, 'view')))
  assert.equal(o.items().length, 0)
  assert.ok(o.queuePhotoDelete(UUID)) // mivport's photo: a delete item
})

test('discard undoes the local effect', () => {
  const o = fresh()
  const a = o.queueEdit('modify', UUID, 3, { name: 'X' }, place(UUID))
  o.discard(a.itemId)
  assert.equal(o.place(UUID), null)
  assert.deepEqual(o.counts(), { pending: 0, failed: 0 })
})

test('mergeRecords: own review replaces stored one, photo deletes apply', () => {
  const items = [
    { id: 'i1', kind: 'review', state: 'pending', payload: { stars: 5, body: 'nice' }, result: null, created_iso: 'x' },
    { id: 'i2', kind: 'photo_delete', state: 'pending', payload: { photo_id: 'p1' }, result: null }
  ]
  const out = local.mergeRecords({ reviews: [{ id: 'r', user: 'me', stars: 1 }, { id: 's', user: 'you', stars: 2 }], photos: [{ id: 'p1' }] }, items, { username: 'me', photoUrl: () => '' })
  assert.deepEqual(out.reviews.map((r) => [r.id, r.stars]), [['i1', 5], ['s', 2]])
  assert.deepEqual(out.photos, [])
})
