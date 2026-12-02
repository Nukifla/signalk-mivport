// SPDX-License-Identifier: GPL-2.0-only
// The boat-wide mivport account (password, device or API token login) and the cached
// kinds/attrs registry. Port of mivnav backend/mivnav/features/poi/mivport/
// account.py. The token lives in `<dataDir>/account.json` (mode 0600), never
// in plugin config, and is only sent to the server that issued it.
'use strict'

const fs = require('node:fs')
const path = require('node:path')
const { MivportError, MivportUnreachable, errorText, CLIENT } = require('./client')

/** Re-read the role (`/v1/me`) at most this often while syncing. */
const ME_REFRESH_MS = 3600 * 1000

class AccountError extends Error {
  /** `status` is what the route answers (401 bad login, 4xx input, 502 else). */
  constructor (status, message) { super(message); this.status = status }
}

function writeJson (file, body, mode) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(body), { mode })
  fs.renameSync(tmp, file)
}
function readJson (file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return null }
}

class Account {
  constructor (dir, client, { now = Date.now, log = () => {} } = {}) {
    this.file = path.join(dir, 'account.json')
    this.client = client
    this.now = now
    this.log = log
    this.device = null // {device_code, user_code, verification_uri, expires_at (ms), interval (ms)}
    this.meAt = 0
    this.creds = readJson(this.file) || {}
  }

  _save (patch) {
    this.creds = { ...this.creds, ...patch }
    writeJson(this.file, this.creds, 0o600)
  }

  token () {
    const c = this.creds
    return c.token && c.server === this.client.baseUrl() ? c.token : null
  }

  loggedIn () { return this.token() !== null }

  pendingDevice () {
    if (this.device && this.device.expires_at <= this.now()) this.device = null
    return this.device
  }

  summary () {
    const d = this.pendingDevice()
    const loggedIn = this.loggedIn()
    return {
      loggedIn,
      username: this.creds.username || null,
      role: loggedIn ? this.creds.role || null : null,
      pendingDevice: d ? { user_code: d.user_code, verification_uri: d.verification_uri, expires_at: new Date(d.expires_at).toISOString() } : null
    }
  }

  forgetToken () { this._save({ token: '', role: '', server: '' }) }

  async _me (token) {
    const r = await this.client.send('GET', '/v1/me', { token, timeout: 15000 })
    if (r.status === 401) throw new AccountError(401, errorText(r))
    if (r.status !== 200) throw new AccountError(502, errorText(r))
    const me = r.json()
    if (!me || typeof me.username !== 'string') throw new AccountError(502, '/v1/me: no username')
    return me
  }

  async _adopt (token) {
    const me = await this._me(token)
    this._save({ username: me.username, token, role: String(me.role || ''), server: this.client.baseUrl() })
    this.meAt = this.now()
  }

  async login (username, password) {
    const r = await this.client.send('POST', '/v1/auth/token', { json: { username, password, client: CLIENT } })
    if (r.status === 401) throw new AccountError(401, errorText(r))
    if (r.status !== 200) throw new AccountError(r.status === 429 ? 429 : 502, errorText(r))
    const token = r.json()?.token
    if (typeof token !== 'string' || !token) throw new AccountError(502, 'mivport answered without a token')
    await this._adopt(token)
    this.device = null
  }

  /** Log in with an API token made on mivport (checked with /v1/me). */
  async loginToken (token) {
    try { await this._adopt(token) } catch (e) {
      if (e instanceof AccountError && e.status === 401) throw new AccountError(401, 'token not valid')
      throw e
    }
    this.device = null
  }

  async startDevice () {
    const r = await this.client.send('POST', '/v1/auth/device', { json: { client: CLIENT } })
    if (r.status !== 200) throw new AccountError(r.status === 429 ? 429 : 502, errorText(r))
    const b = r.json() || {}
    if (typeof b.device_code !== 'string' || typeof b.user_code !== 'string') throw new AccountError(502, '/v1/auth/device: unexpected answer')
    const uri = String(b.verification_uri || '/device')
    this.device = {
      device_code: b.device_code,
      user_code: b.user_code,
      verification_uri: /^https?:\/\//.test(uri) ? uri : this.client.url(uri),
      expires_at: this.now() + (Number(b.expires_in) || 600) * 1000,
      interval: Math.max(1, Number(b.interval) || 5) * 1000
    }
    return this.summary().pendingDevice
  }

  /** One poll of a device login in progress; true once logged in.
   * Throws MivportUnreachable. */
  async pollDevice () {
    const d = this.pendingDevice()
    if (!d) return false
    const r = await this.client.send('POST', '/v1/auth/device/token', { json: { device_code: d.device_code }, timeout: 15000 })
    if (r.status === 428) return false
    if (r.status === 200) {
      try { await this._adopt(r.json()?.token) } catch (e) { this.log(`device login: ${e.message}`); return false }
      this.device = null
      return true
    }
    this.log(`device login ended: ${errorText(r)}`) // 400 expired_token or else
    if (this.device === d) this.device = null
    return false
  }

  async logout () {
    const token = this.token()
    this.device = null
    if (token) {
      try { await this.client.send('DELETE', '/v1/auth/token', { token, timeout: 10000 }) } catch (e) { this.log(`logout: token not revoked (${e.message})`) }
    }
    this.forgetToken()
  }

  /** Re-read the role once an hour; AccountError 401 for a dead token. */
  async refreshMe (force = false) {
    const token = this.token()
    if (!token || (!force && this.now() - this.meAt < ME_REFRESH_MS)) return
    const me = await this._me(token)
    this.meAt = this.now()
    if (me.username !== this.creds.username || String(me.role || '') !== this.creds.role) {
      this._save({ username: me.username, role: String(me.role || '') })
    }
  }
}

/** mivport's /v1/kinds and /v1/attrs as-is in `<dataDir>/registry.json`,
 * so the editor and the map groups work offline. */
class Registry {
  constructor (dir, client) {
    this.file = path.join(dir, 'registry.json')
    this.client = client
    this.body = readJson(this.file)
  }

  age (now = Date.now()) { return this.body?.fetched_at ? now - this.body.fetched_at : Infinity }

  async refresh () {
    const kinds = await this.client.getJson('/v1/kinds')
    const attrs = await this.client.getJson('/v1/attrs')
    if (!Array.isArray(kinds?.kinds)) throw new MivportError('/v1/kinds: no kinds list')
    if (!Array.isArray(attrs?.attrs)) throw new MivportError('/v1/attrs: no attrs list')
    this.body = { kinds, attrs, fetched_at: Date.now() }
    writeJson(this.file, this.body, 0o644)
    return this.body
  }

  /** Refresh when online, else keep the cached copy (if any). */
  async ensure (maxAgeMs = 24 * 3600 * 1000) {
    if (this.body && this.age() < maxAgeMs) return this.body
    try { return await this.refresh() } catch (e) { if (this.body) return this.body; throw e }
  }
}

module.exports = { Account, AccountError, Registry, MivportUnreachable }
