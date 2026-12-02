// SPDX-License-Identifier: GPL-2.0-only
// The HTTP contract (SPEC.md "HTTP contract") as an express Router, mounted
// at BASE. Port of mivnav backend/mivnav/features/poi/mivport/routes.py.
//
// Auth: Signal K's global http_authorize middleware sets `req.skPrincipal`
// ({identifier, permissions: readonly|readwrite|admin}) when a token or
// cookie is present. Reads are public; writes need readwrite, account and
// download settings need admin. With security off, everything is allowed.
'use strict'

const zlib = require('node:zlib')
const { OutboxError } = require('./outbox')
const { AccountError } = require('./account')
const { MivportError, MivportUnreachable, placePath } = require('./client')
const { buildStyle } = require('./style')
const { isPlaceId, isObj } = require('./mapping')
const { publicItem: toPublic } = require('./runtime')
const { makeArea, listCountries, estimate } = require('./areas')

const LEVELS = { readonly: 1, readwrite: 2, admin: 3 }
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
const OUTBOX_PHOTO_RE = new RegExp(`^${UUID}\\.(view|thumb)\\.jpg$`)

/** The caller's level: 'admin' when security is off, else the principal's
 * permissions, or null for nobody. */
function levelOf (app, req) {
  const sec = app.securityStrategy
  if (!sec || (typeof sec.isDummy === 'function' && sec.isDummy())) return 'admin'
  const p = req.skPrincipal
  return p && LEVELS[p.permissions] ? p.permissions : null
}

function need (app, level) {
  return (req, res, next) => {
    const have = levelOf(app, req)
    if (!have) return res.status(401).json({ error: 'log in to Signal K first' })
    if (LEVELS[have] < LEVELS[level]) return res.status(403).json({ error: `needs ${level} permission` })
    next()
  }
}

/** Async handler with the error → status mapping. */
const h = (log, fn) => async (req, res) => {
  try {
    await fn(req, res)
  } catch (e) {
    if (res.headersSent) return
    if (e instanceof OutboxError || e instanceof AccountError) return res.status(e.status).json({ error: e.message })
    if (e instanceof MivportUnreachable) return res.status(503).json({ error: 'mivport is unreachable (offline?)' })
    if (e instanceof MivportError) return res.status(502).json({ error: e.message })
    if (e.status >= 400 && e.status < 500) return res.status(e.status).json({ error: e.message })
    log(`route ${req.method} ${req.path}: ${e.stack || e}`)
    res.status(500).json({ error: e.message || 'internal error' })
  }
}

const bad = (msg) => Object.assign(new Error(msg), { status: 400 })
const str = (v, max) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined)

function decodeJpeg (b64, what) {
  if (typeof b64 !== 'string') throw bad(`${what} is required (base64 JPEG)`)
  const buf = Buffer.from(b64.replace(/^data:image\/jpeg;base64,/, ''), 'base64')
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) throw bad(`${what} is not a JPEG`)
  return buf
}

function sendJson (req, res, body) {
  const raw = Buffer.from(JSON.stringify(body))
  res.set('Content-Type', 'application/json')
  if (raw.length > 1024 && /\bgzip\b/.test(req.get('accept-encoding') || '')) {
    res.set('Content-Encoding', 'gzip').set('Vary', 'Accept-Encoding')
    return res.send(zlib.gzipSync(raw))
  }
  res.send(raw)
}

function routes (app, rt, express) {
  const log = (m) => rt.log(m)
  const r = express.Router()
  r.use(express.json({ limit: '8mb' }))
  const W = need(app, 'readwrite'); const A = need(app, 'admin')
  /** After a write: the map changed, upload soon. */
  const wrote = (placeId) => { if (placeId) rt.live.forget(placeId); rt.bump(); rt.syncer.kick() }
  const publicItem = (i) => toPublic(i, (id) => rt.nameOf(id))
  const name = (known) => known?.feature?.properties?.name || ''

  // -- map -------------------------------------------------------------------

  r.get('/style.json', (req, res) => res.set('Cache-Control', 'no-cache').json(buildStyle(rt.base, rt.attribution())))

  r.get('/tiles/:z/:x/:y.pbf', h(log, async (req, res) => {
    const [z, x, y] = [req.params.z, req.params.x, req.params.y].map(Number)
    if (![z, x, y].every(Number.isInteger) || z < 0 || z > 22 || x < 0 || y < 0 || x >= 2 ** z || y >= 2 ** z) throw bad('bad tile')
    const tile = await rt.tile(z, x, y)
    res.set('Cache-Control', 'no-cache')
    if (!tile) return res.status(204).end()
    res.set('Content-Type', 'application/x-protobuf').send(tile)
  }))

  // Places in view for the icon overlay: ?bbox=w,s,e,n&zoom=z
  r.get('/api/points', h(log, async (req, res) => {
    const b = String(req.query.bbox ?? '').split(',').map(Number)
    const zoom = Number(req.query.zoom)
    if (b.length !== 4 || !b.every(Number.isFinite) || !Number.isFinite(zoom) || b[1] > b[3]) throw bad('bbox=w,s,e,n and zoom are required')
    res.set('Cache-Control', 'no-cache').json(await rt.points(...b, zoom))
  }))

  // -- data ------------------------------------------------------------------

  r.get('/api/status', (req, res) => res.json(rt.status(levelOf(app, req))))

  for (const [route, key] of [['/api/kinds', 'kinds'], ['/api/attrs', 'attrs']]) {
    r.get(route, h(log, async (req, res) => {
      let body = rt.registry.body
      if (!body) body = await rt.registry.ensure()
      res.json(body[key])
    }))
  }

  r.get('/api/regions', h(log, async (req, res) => {
    const m = await rt.client.manifest()
    const out = []
    for (const f of m.files) {
      const mm = /^([^/]+)\.geojsonl\.gz$/.exec(f.path || '')
      if (mm) out.push({ name: mm[1], bytes: f.bytes ?? null, ...(Array.isArray(f.bbox) ? { bbox: f.bbox } : {}) })
    }
    out.sort((a, b) => (a.name === 'all') - (b.name === 'all') || a.name.localeCompare(b.name))
    res.json(out)
  }))

  r.get('/api/search-index', (req, res) => sendJson(req, res, rt.searchIndex()))

  r.get('/api/places/:id', h(log, async (req, res) => {
    if (!isPlaceId(req.params.id)) throw bad('bad place id')
    const d = await rt.placeDetail(req.params.id)
    if (!d) return res.status(404).json({ error: rt.online ? 'no such place' : 'not downloaded, and mivport is unreachable' })
    res.json(d)
  }))

  r.get('/api/places/:id/history', h(log, async (req, res) => {
    if (!isPlaceId(req.params.id)) throw bad('bad place id')
    res.json(await rt.client.getJson(placePath(rt.outbox.alias(req.params.id), '/history'), { ok: [200], backoff: true }))
  }))

  r.get('/photos/:name', (req, res) => {
    const file = rt.store.photoPath(req.params.name)
    if (!file) return res.status(404).json({ error: 'no such photo' })
    res.sendFile(file, { maxAge: '7d' }, (e) => { if (e && !res.headersSent) res.status(404).json({ error: 'no such photo' }) })
  })

  r.get('/outbox-photos/:name', (req, res) => {
    const m = OUTBOX_PHOTO_RE.exec(req.params.name)
    if (!m) return res.status(404).json({ error: 'no such photo' })
    const file = rt.outbox.photoPath(req.params.name.slice(0, 36), m[1])
    res.sendFile(file, (e) => { if (e && !res.headersSent) res.status(404).json({ error: 'no such photo' }) })
  })

  // -- writes ----------------------------------------------------------------

  r.post('/api/edits', W, h(log, async (req, res) => {
    const b = req.body || {}
    if (!['create', 'modify', 'delete', 'restore'].includes(b.op)) throw bad('op must be create, modify, delete or restore')
    if (b.op !== 'create' && !isPlaceId(String(b.place_id || ''))) throw bad('place_id is required')
    if (b.set !== undefined && !isObj(b.set)) throw bad('set must be an object')
    if (b.op === 'create' && !(b.set && typeof b.set.kind === 'string' && isObj(b.set.geom))) throw bad('a new place needs set.kind and set.geom')
    const known = b.op === 'create' ? null : await rt.known(rt.outbox.alias(b.place_id))
    const { placeId, itemId } = rt.outbox.queueEdit(b.op, b.op === 'create' ? null : b.place_id,
      Number.isInteger(b.base_rev) ? b.base_rev : known?.feature?.properties?.rev, b.set, known?.feature || null, name(known))
    wrote(placeId)
    const item = itemId ? rt.outbox.get(itemId) : null
    res.json({ item: item && publicItem(item), place_id: placeId })
  }))

  r.put('/api/places/:id/review', W, h(log, async (req, res) => {
    if (!isPlaceId(req.params.id)) throw bad('bad place id')
    const b = req.body || {}
    const stars = Number(b.stars ?? b.rating)
    if (!Number.isInteger(stars) || stars < 1 || stars > 5) throw bad('stars must be 1 to 5')
    const review = { stars }
    const body = str(b.body ?? b.text, 5000); if (body) review.body = body
    if (/^\d{4}-\d{2}-\d{2}$/.test(b.visited_on || '')) review.visited_on = b.visited_on
    const known = rt.store.get(rt.outbox.alias(req.params.id))
    const id = rt.outbox.queueReview(req.params.id, review, name(known))
    wrote(req.params.id)
    res.json({ item: publicItem(rt.outbox.get(id)) })
  }))

  r.delete('/api/reviews/:id', W, h(log, async (req, res) => {
    if (!new RegExp(`^${UUID}$`).test(req.params.id)) throw bad('bad review id')
    const id = rt.outbox.queueReviewDelete(req.params.id, str(req.query.place_id, 64) || null)
    wrote(null)
    res.json({ item: id ? publicItem(rt.outbox.get(id)) : null })
  }))

  r.post('/api/places/:id/photos', W, h(log, async (req, res) => {
    if (!isPlaceId(req.params.id)) throw bad('bad place id')
    const b = req.body || {}
    const view = decodeJpeg(b.view, 'view'); const thumb = decodeJpeg(b.thumb, 'thumb')
    if (view.length > 2 * 1024 * 1024 || thumb.length > 200 * 1024) throw bad('photo too large (view ≤ 2 MB, thumb ≤ 200 KB)')
    const fields = {}
    const caption = str(b.caption, 500); if (caption) fields.caption = caption
    if (typeof b.taken_at === 'string' && !isNaN(Date.parse(b.taken_at))) fields.taken_at = b.taken_at
    if (Number.isFinite(b.lat) && Number.isFinite(b.lon) && Math.abs(b.lat) <= 90 && Math.abs(b.lon) <= 180) { fields.lat = b.lat; fields.lon = b.lon }
    const known = rt.store.get(rt.outbox.alias(req.params.id))
    const id = rt.outbox.queuePhoto(req.params.id, fields, view, thumb, name(known))
    wrote(req.params.id)
    res.json({ item: publicItem(rt.outbox.get(id)) })
  }))

  r.delete('/api/photos/:id', W, h(log, async (req, res) => {
    if (!new RegExp(`^${UUID}$`).test(req.params.id)) throw bad('bad photo id')
    const id = rt.outbox.queuePhotoDelete(req.params.id)
    wrote(null)
    res.json({ item: id ? publicItem(rt.outbox.get(id)) : null })
  }))

  r.post('/api/removal-requests', W, h(log, async (req, res) => {
    const b = req.body || {}
    if (!['review', 'photo', 'place'].includes(b.target_type)) throw bad('target_type must be review, photo or place')
    const target = String(b.target_id || '')
    if (b.target_type === 'place' ? !isPlaceId(target) : !new RegExp(`^${UUID}$`).test(target)) throw bad('bad target_id')
    const reason = str(b.reason, 1000)
    if (!reason) throw bad('reason is required')
    const id = rt.outbox.queueRemoval(b.target_type, target, reason)
    wrote(null)
    res.json({ item: publicItem(rt.outbox.get(id)) })
  }))

  r.get('/api/outbox', (req, res) => res.json(rt.outbox.items().filter((i) => i.state !== 'done' || req.query.all).reverse().map(publicItem)))

  r.delete('/api/outbox/:id', W, h(log, async (req, res) => {
    const gone = rt.outbox.discard(req.params.id)
    rt.bump()
    res.json({ removed: gone })
  }))

  r.post('/api/sync', W, h(log, async (req, res) => {
    rt.syncer.kick()
    rt.source.follow()
    res.json({ ok: true })
  }))

  // -- account (admin) ---------------------------------------------------------

  r.post('/api/account/device', A, h(log, async (req, res) => {
    const d = await rt.account.startDevice()
    rt.syncer.kick() // polls every `interval` until approved
    res.json(d)
  }))

  r.post('/api/account/login', A, h(log, async (req, res) => {
    const { username, password } = req.body || {}
    if (typeof username !== 'string' || typeof password !== 'string' || !username || !password) throw bad('username and password are required')
    await rt.account.login(username.trim(), password)
    rt.syncer.kick()
    res.json(rt.account.summary())
  }))

  r.post('/api/account/token', A, h(log, async (req, res) => {
    const token = typeof req.body?.token === 'string' ? req.body.token.trim() : ''
    if (!token || token.length > 512 || /\s/.test(token)) throw bad('token is required')
    await rt.account.loginToken(token)
    rt.syncer.kick()
    res.json(rt.account.summary())
  }))

  r.post('/api/account/logout', A, h(log, async (req, res) => {
    await rt.account.logout()
    res.json(rt.account.summary())
  }))

  // -- downloads (admin) -------------------------------------------------------

  // Areas are {kind: 'country', iso} or {kind: 'box', bbox: [w, s, e, n], name?};
  // legacy region names ('denmark') are taken too.
  const areaOf = (spec) => {
    const a = makeArea(spec)
    if (!a) throw bad('an area is {kind: "country", iso} or {kind: "box", bbox: [w, s, e, n]}')
    return a
  }

  r.put('/api/download', A, h(log, async (req, res) => {
    const b = req.body || {}
    const s = {}
    if (b.areas !== undefined) {
      if (!Array.isArray(b.areas) || b.areas.length > 50) throw bad('areas must be a list of areas')
      s.areas = b.areas.map(areaOf)
    }
    if (b.photos !== undefined) s.photos = !!b.photos
    const gone = s.areas ? rt.settings().areas.filter((a) => !s.areas.some((x) => x.id === a.id)) : []
    rt.saveSettings(s)
    for (const a of gone) await rt.source.removeArea(a.id)
    res.json(rt.source.status())
  }))

  r.post('/api/download/run', A, h(log, async (req, res) => {
    if (!rt.settings().areas.length) throw bad('choose areas first (POST /api/areas)')
    rt.source.run()
    res.json(rt.source.status())
  }))

  r.get('/api/countries', (req, res) => sendJson(req, res, listCountries()))

  // ?iso=DK or ?bbox=w,s,e,n → {bytes, files} the download would fetch.
  r.get('/api/estimate', h(log, async (req, res) => {
    const area = areaOf(req.query.iso ? { kind: 'country', iso: String(req.query.iso) } : { kind: 'box', bbox: String(req.query.bbox ?? '').split(',').map(Number) })
    res.json({ area, ...estimate(await rt.client.manifest(), area) })
  }))

  r.get('/api/storage', (req, res) => res.json(rt.storage()))

  // Add an area and download it → status.download.
  r.post('/api/areas', A, h(log, async (req, res) => {
    const area = areaOf(req.body || {})
    if (req.body?.photos !== undefined) rt.saveSettings({ photos: !!req.body.photos })
    rt.addArea(area)
    res.json({ area, download: rt.source.status() })
  }))

  r.post('/api/areas/:id/update', A, h(log, async (req, res) => {
    const area = rt.settings().areas.find((a) => a.id === req.params.id) || rt.source.areas().find((a) => a.id === req.params.id)
    if (!area) return res.status(404).json({ error: 'no such area' })
    rt.addArea(makeArea(area))
    res.json({ area, download: rt.source.status() })
  }))

  // While a download runs, the delete queues behind it: answer at once.
  const del = async (id) => {
    const p = rt.removeArea(id)
    if (rt.source.busy) { p.catch((e) => log(`delete area: ${e.message}`)); return { removed: null, queued: true } }
    return { removed: await p, storage: rt.storage() }
  }

  r.delete('/api/areas/:id', A, h(log, async (req, res) => {
    const known = [...rt.settings().areas, ...rt.source.areas()].some((a) => a.id === req.params.id)
    if (!known) return res.status(404).json({ error: 'no such area' })
    res.json(await del(req.params.id))
  }))

  r.delete('/api/areas', A, h(log, async (req, res) => {
    res.json(await del(null))
  }))

  return r
}

module.exports = { routes, levelOf }
