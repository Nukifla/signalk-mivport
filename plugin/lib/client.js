// SPDX-License-Identifier: GPL-2.0-only
// mivport API client. Port of mivnav backend/mivnav/features/poi/mivport/
// client.py on global fetch; also keeps the "is mivport reachable" state the
// whole plugin shares (live.py's offline backoff).
'use strict'

const crypto = require('node:crypto')
const zlib = require('node:zlib')

const USER_AGENT = 'signalk-mivport'
const CLIENT = 'signalk-mivport'
const TIMEOUT_MS = 60000
/** After a failed request, answer "offline" at once for this long. */
const OFFLINE_BACKOFF_MS = 30000
const CHANGES_PAGE = 5000
const MAX_CHANGE_PAGES = 50

class MivportError extends Error {}
/** No answer at all (offline, DNS, refused, timed out, or in backoff). */
class MivportUnreachable extends MivportError {}

const placePath = (id, suffix = '') => '/v1/places/' + encodeURIComponent(id).replace(/%3A/gi, ':') + suffix

class Client {
  /** @param {() => string} baseUrl read per call, so a config change applies at once */
  constructor (baseUrl, { now = Date.now } = {}) {
    this.baseUrl = baseUrl
    this.now = now
    this.online = null // null = not tried yet
    this.offlineUntil = 0
    this.lastError = null
  }

  url (path) { return path.startsWith('http://') || path.startsWith('https://') ? path : this.baseUrl().replace(/\/+$/, '') + path }

  get inBackoff () { return this.now() < this.offlineUntil }

  /** One request; any answer is returned (`{status, headers, body: Buffer}`),
   * no answer throws MivportUnreachable. `backoff`: fail at once while a
   * recent request failed (the map's tile path; at sea that is the norm). */
  async send (method, path, { token, json, form, timeout = TIMEOUT_MS, backoff = false } = {}) {
    const url = this.url(path)
    if (backoff && this.inBackoff) throw new MivportUnreachable(this.lastError || 'offline')
    const headers = { 'User-Agent': USER_AGENT }
    if (token) headers.Authorization = `Bearer ${token}`
    let body
    if (json !== undefined) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(json) } else if (form) body = form
    let resp
    try {
      resp = await fetch(url, { method, headers, body, signal: AbortSignal.timeout(timeout) })
      body = Buffer.from(await resp.arrayBuffer())
    } catch (e) {
      this.online = false
      this.offlineUntil = this.now() + OFFLINE_BACKOFF_MS
      this.lastError = `${url}: ${e.cause?.code || e.message}`
      throw new MivportUnreachable(this.lastError)
    }
    this.online = resp.status < 500
    if (resp.status >= 500) { this.offlineUntil = this.now() + OFFLINE_BACKOFF_MS; this.lastError = `${url}: HTTP ${resp.status}` } else { this.offlineUntil = 0; this.lastError = null }
    return { status: resp.status, headers: resp.headers, body, json: () => parseJson(body, url) }
  }

  async getJson (path, { ok = [200], ...opts } = {}) {
    const r = await this.send('GET', path, opts)
    if (!ok.includes(r.status)) throw new MivportError(`${path}: HTTP ${r.status}`)
    return r.json()
  }

  async manifest () {
    const m = await this.getJson('/exports/manifest.json')
    if (!m || !Array.isArray(m.files)) throw new MivportError('exports manifest has no file list')
    return m
  }

  /** One gzipped JSON-lines export, sha256 checked against the manifest
   * entry → array of records. Held in RAM: the world file is ~1 MB gz. */
  async exportLines (entry) {
    const r = await this.send('GET', '/exports/' + entry.path.split('/').map(encodeURIComponent).join('/'), { timeout: 600000 })
    if (r.status !== 200) throw new MivportError(`${entry.path}: HTTP ${r.status}`)
    if (entry.sha256 && crypto.createHash('sha256').update(r.body).digest('hex') !== entry.sha256) {
      throw new MivportError(`${entry.path}: checksum mismatch (export rebuilt mid-download?)`)
    }
    let text
    try { text = zlib.gunzipSync(r.body).toString('utf8') } catch (e) { throw new MivportError(`${entry.path}: unreadable: ${e.message}`) }
    const out = []
    for (const line of text.split('\n')) if (line.trim()) out.push(JSON.parse(line))
    return out
  }

  /** Every revision after `since` (oldest first) and the next `since`. */
  async changes (since) {
    const out = []
    for (let i = 0; i < MAX_CHANGE_PAGES; i++) {
      const page = await this.getJson(`/v1/changes?since=${since}&limit=${CHANGES_PAGE}`)
      if (!page || !Array.isArray(page.revisions)) throw new MivportError('/v1/changes: no revisions list')
      out.push(...page.revisions.filter((r) => r && typeof r === 'object'))
      if (Number.isInteger(page.next_since)) since = page.next_since
      if (!page.more || !page.revisions.length) return { revisions: out, since }
    }
    throw new MivportError(`/v1/changes: more than ${MAX_CHANGE_PAGES} pages behind`)
  }

  /** `{feature, deleted, attribution}`; feature null when gone (404). */
  async place (id, opts = {}) {
    const r = await this.send('GET', placePath(id), opts)
    if (r.status === 404) return { feature: null, deleted: true }
    if (r.status !== 200 && r.status !== 410) throw new MivportError(`place ${id}: HTTP ${r.status}`)
    const body = r.json()
    if (!body || typeof body.feature !== 'object') throw new MivportError(`place ${id}: no feature`)
    return { feature: body.feature, deleted: r.status === 410, attribution: body.attribution }
  }

  async placeReviews (id, opts) {
    const b = await this.getJson(placePath(id, '/reviews'), { ok: [200, 404], ...opts })
    return ((b && b.reviews) || []).filter((x) => x && typeof x === 'object')
  }

  async placePhotos (id, opts) {
    const b = await this.getJson(placePath(id, '/photos'), { ok: [200, 404], ...opts })
    return ((b && b.photos) || []).filter((x) => x && typeof x === 'object')
  }
}

function parseJson (buf, url) {
  try { return JSON.parse(buf.toString('utf8')) } catch { throw new MivportError(`${url}: not JSON`) }
}

/** mivport's `{"error": ...}`, else the status. */
function errorText (r) {
  try { const b = r.json(); if (b && typeof b.error === 'string' && b.error) return b.error } catch {}
  return `HTTP ${r.status}`
}

function manifestFile (manifest, path) {
  return (manifest.files || []).find((e) => e && e.path === path) || null
}

module.exports = { Client, MivportError, MivportUnreachable, errorText, manifestFile, placePath, USER_AGENT, CLIENT }
