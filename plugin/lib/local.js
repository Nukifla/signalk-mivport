// SPDX-License-Identifier: GPL-2.0-only
// The local overlay: places changed on the boat, as the boat now sees them —
// pure functions over the outbox's rows, no I/O. Port of mivnav
// backend/mivnav/features/poi/mivport/local.py, on the API's Feature shape.
//
// A changed place has an *entry* `{base, hides, synced_at}`: `base` the place
// as last known from mivport (null for one created on the boat), `hides` the
// OSM refs now behind it. Its *view* is `base` with every edit still in the
// outbox applied, so discarding an edit undoes it by construction.
'use strict'

const { isObj } = require('./mapping')

/** Outbox states that still change the boat's view of a place. */
const ACTIVE = ['pending', 'sending', 'failed']
const PHOTO_LICENSE_URL = 'https://creativecommons.org/licenses/by-sa/4.0/'

const clone = (v) => (v == null ? v : structuredClone(v))

/** mivport's `set` applied to a Feature (`null` removes). */
function applySet (feature, set) {
  const out = clone(feature)
  const p = out.properties
  for (const [k, v] of Object.entries(set || {})) {
    if (k === 'geom') {
      out.geometry = isObj(v) ? { type: 'Point', coordinates: [Number(v.lon), Number(v.lat)] } : null
    } else if (k === 'attrs') {
      const attrs = { ...(p.attrs || {}) }
      for (const [ak, av] of Object.entries(v || {})) {
        if (av === null) delete attrs[ak]
        else attrs[ak] = av
      }
      if (Object.keys(attrs).length) p.attrs = attrs
      else delete p.attrs
    } else if (['kind', 'name', 'parent_id', 'osm'].includes(k)) {
      if (v === null) delete p[k]
      else p[k] = v
    }
  }
  return out
}

/** One outbox edit payload (`op`, `place_id`, `set`) applied. */
function applyEdit (feature, edit) {
  const op = edit.op
  if (op === 'create') {
    const start = clone(feature) || { type: 'Feature', geometry: null, properties: {} }
    start.id = edit.place_id
    start.properties = { ...start.properties, id: edit.place_id, source: 'core' }
    delete start.properties.status
    delete start.properties.rev
    return applySet(start, edit.set)
  }
  if (!feature) return null
  if (op === 'modify') {
    const out = applySet(feature, edit.set)
    delete out.properties.status // a newer modify brings a deleted place back
    return out
  }
  if (op === 'delete') { const out = clone(feature); out.properties.status = 'deleted'; return out }
  if (op === 'restore') { const out = clone(feature); delete out.properties.status; return out }
  return feature
}

/** Two `set`s as one: fields replaced, `attrs` merged key by key. In a
 * create a removed attribute is simply not sent. */
function mergeSet (old, next, create) {
  const out = { ...old }
  for (const [k, v] of Object.entries(next)) {
    if (k === 'attrs' && isObj(v)) {
      let attrs = { ...(out.attrs || {}), ...v }
      if (create) attrs = Object.fromEntries(Object.entries(attrs).filter(([, x]) => x !== null))
      out.attrs = attrs
    } else if (create && v === null) delete out[k]
    else out[k] = v
  }
  return out
}

function entryState (states) {
  if (states.some((s) => s === 'pending' || s === 'sending')) return 'pending'
  if (states.includes('failed')) return 'failed'
  return 'synced'
}

/** `entry.base` with `edits` (outbox rows) applied; null when nothing to show.
 * Sets `properties.local` to pending|failed|synced. */
function view (entry, edits) {
  let f = clone(entry.base)
  const active = edits.filter((e) => ACTIVE.includes(e.state))
  for (const e of active) f = applyEdit(f, e.payload)
  if (!f) return null
  f.properties.local = entryState(active.map((e) => e.state))
  return f
}

const isDeleted = (f) => f.properties.status === 'deleted'
const drawable = (f) => !!(f && !isDeleted(f) && f.geometry && Array.isArray(f.geometry.coordinates) && f.properties.kind)

/** What the downloaded/live layers must not draw for this entry: the place
 * and the OSM refs behind it — only when the overlay draws it instead (or
 * it is deleted); a place with no known position keeps its stored point. */
function hideRefs (ref, entry, f) {
  if (!f || !(isDeleted(f) || drawable(f))) return []
  return [...(entry.hides || []), ref]
}

/** Stored reviews/photos with this place's outbox items on top. */
function mergeRecords (stored, items, { username, photoUrl }) {
  let reviews = (stored.reviews || []).map((r) => ({ ...r }))
  let photos = (stored.photos || []).map((p) => ({ ...p }))
  for (const item of items) {
    const state = item.state === 'done' ? 'synced' : item.state === 'failed' ? 'failed' : 'pending'
    const payload = item.payload; const result = item.result || {}
    if (item.kind === 'review') {
      reviews = reviews.filter((r) => r.user !== username)
      const r = { id: result.id || item.id, stars: payload.stars, user: username, local: state, created_at: item.created_iso }
      for (const k of ['body', 'visited_on']) if (payload[k]) r[k] = payload[k]
      reviews.unshift(r)
    } else if (item.kind === 'review_delete') {
      reviews = reviews.filter((r) => r.id !== payload.review_id)
    } else if (item.kind === 'photo') {
      const pid = typeof result.id === 'string' ? result.id : item.id
      photos = photos.filter((p) => p.id !== pid)
      const p = {
        id: pid,
        item: item.id,
        url: photoUrl(item.id, 'view'),
        thumb_url: photoUrl(item.id, 'thumb'),
        user: username,
        attribution: result.attribution || `© ${username}, CC BY-SA 4.0`,
        license_url: result.license_url || PHOTO_LICENSE_URL,
        local: state
      }
      for (const k of ['caption', 'taken_at']) if (payload[k]) p[k] = payload[k]
      photos.push(p)
    } else if (item.kind === 'photo_delete') {
      photos = photos.filter((p) => p.id !== payload.photo_id)
    }
  }
  return { reviews, photos }
}

module.exports = { ACTIVE, PHOTO_LICENSE_URL, applySet, applyEdit, mergeSet, entryState, view, drawable, hideRefs, mergeRecords }
