// SPDX-License-Identifier: GPL-2.0-only
// signalk-mivport — mivport places on Freeboard-SK through the Plotter
// Extensions API: offline downloads, reviews, photos and edits that queue on
// the boat and upload when online. See SPEC.md.
//
// Provider + asset mounting follow the reference extension signalk-poi-search
// (plugin/index.js): everything browser-facing is a top-level app.use() route
// under BASE (not /plugins/*, which is admin-only).
'use strict'

const path = require('node:path')
const pkg = require('../package.json')
const { Runtime, DEFAULTS } = require('./lib/runtime')

const PLUGIN_ID = 'signalk-mivport'
const BASE = `/plotterext/${PLUGIN_ID}`
const PUBLIC_DIR = path.join(__dirname, '..', 'public')

function buildManifest () {
  return {
    name: 'mivport',
    description: 'Harbours, anchorages and services from mivport, with reviews and photos; works offline.',
    version: pkg.version,
    apiVersion: '1',
    requires: ['overlays.data', 'panels.iframe'],
    optional: ['actions', 'actions.overlay', 'buttons', 'windows', 'map', 'map.pick',
      'background.iframe', 'overlays.image', 'state.storage', 'nightMode', 'display', 'events.publish'],
    overlays: [{
      id: 'places',
      type: 'data',
      title: 'mivport places',
      band: 'aboveCharts',
      style: `${BASE}/style.json`,
      interactive: true,
      interactiveLayers: ['places-circle'],
      titleProperty: 'title', // name, else the kind's label
      minZoom: 4
    }, {
      // Per-kind icons over the places, drawn by the runtime (data overlays
      // can't draw icon-image in Freeboard-SK); hosts without overlays.image
      // omit it and the circles stay.
      id: 'icons',
      type: 'image',
      title: 'mivport icons',
      runtime: 'runtime',
      band: 'aboveCharts',
      minZoom: 4,
      preferredPixelRatio: 2
    }],
    panels: [
      { id: 'mivport', title: 'mivport', type: 'iframe', url: `${BASE}/panel.html`, lifecycle: 'keepAlive' },
      { id: 'place', title: 'Place', type: 'iframe', url: `${BASE}/place.html` }
    ],
    buttons: [{
      id: 'open-mivport',
      title: 'mivport',
      slot: 'mapToolbar',
      icon: 'sailing',
      action: { type: 'togglePanel', panel: 'mivport' }
    }],
    actions: [
      {
        id: 'place-details',
        title: 'Place details',
        default: true,
        icon: 'info',
        targets: [{ kind: 'overlayFeature', overlays: ['places'] }],
        action: { type: 'openWindow', panel: 'place', userClose: 'close', single: true, restoreKey: 'place', geometry: { anchor: 'top-right', offset: { x: 72, y: 64 }, width: 460, height: 640, minWidth: 300, maxWidth: '95%', maxHeight: '92%' } }
      },
      {
        id: 'add-place',
        title: 'Add mivport place here',
        icon: 'add_location',
        targets: ['position'],
        action: { type: 'openWindow', panel: 'place', userClose: 'close', restoreKey: 'place', geometry: { anchor: 'top-right', offset: { x: 72, y: 64 }, width: 460, height: 640, minWidth: 300, maxWidth: '95%', maxHeight: '92%' } }
      }
    ],
    background: [{ id: 'runtime', title: 'mivport runtime', type: 'iframe', url: `${BASE}/runtime.html` }]
  }
}

module.exports = (app) => {
  let rt = null
  let mounted = false
  let providerRegistered = false
  const log = (m) => app.debug(`${PLUGIN_ID}: ${m}`)

  // Routes are mounted once (express can't unmount) and look up the current
  // runtime per request; while stopped they answer 503.
  const mount = () => {
    if (mounted || typeof app.use !== 'function') return
    let express
    try { express = require('express') } catch {
      app.error(`${PLUGIN_ID}: express unavailable; cannot serve ${BASE}`)
      return
    }
    const { routes } = require('./lib/routes')
    let router = null; let routerFor = null
    app.use(BASE, (req, res, next) => {
      if (!rt) return req.path.startsWith('/api/') || req.path.startsWith('/tiles/') ? res.status(503).json({ error: 'mivport plugin is stopped' }) : next()
      if (routerFor !== rt) { router = routes(app, rt, express); routerFor = rt }
      router(req, res, next)
    })
    app.use(BASE, express.static(PUBLIC_DIR))
    mounted = true
  }

  const registerProvider = () => {
    if (providerRegistered || typeof app.registerResourceProvider !== 'function') return
    app.registerResourceProvider({
      type: 'plotterExtensions',
      methods: {
        listResources: async () => (rt ? { [PLUGIN_ID]: buildManifest() } : {}),
        getResource: async (id) => {
          if (!rt || id !== PLUGIN_ID) throw new Error(`No such plotterExtensions resource: ${id}`)
          return buildManifest()
        },
        setResource: async () => { throw new Error(`${PLUGIN_ID} is a read-only provider`) },
        deleteResource: async () => { throw new Error(`${PLUGIN_ID} is a read-only provider`) }
      }
    })
    providerRegistered = true
  }

  return {
    id: PLUGIN_ID,
    name: 'mivport',
    description: 'mivport places on plotterExtensions chartplotters (Freeboard-SK): offline downloads, reviews, photos, edits.',
    schema: () => ({
      type: 'object',
      properties: {
        mivportUrl: { type: 'string', title: 'mivport server', default: DEFAULTS.mivportUrl },
        webUrl: { type: 'string', title: 'mivport web site ("open in mivport" links; empty = the server)', default: DEFAULTS.mivportUrl },
        live: { type: 'boolean', title: 'Show places worldwide while online (not stored)', default: true },
        photos: { type: 'boolean', title: 'Download photos with the offline data', default: true },
        syncMinutes: { type: 'number', title: 'Minutes between updates of the downloaded data while online', default: 60, minimum: 5 }
      }
    }),
    start (options) {
      const dataDir = typeof app.getDataDirPath === 'function' ? app.getDataDirPath() : path.join(process.cwd(), PLUGIN_ID)
      rt = new Runtime({ dataDir, options: options || {}, base: BASE, log })
      rt.start()
      mount()
      registerProvider()
      if (app.setPluginStatus) app.setPluginStatus(`serving ${BASE}`)
    },
    stop () {
      if (rt) rt.stop()
      rt = null
    }
  }
}

module.exports.buildManifest = buildManifest
module.exports.BASE = BASE
