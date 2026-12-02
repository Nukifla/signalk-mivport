// SPDX-License-Identifier: GPL-2.0-only
// The overlay's MapLibre style (SPEC "Map"): circles coloured by group from
// poi-testclient icons.js GROUP_COLORS, each from its kind's zoom (mivnav's
// ranks, tile property `minzoom`), minus the groups in the `hidden` global
// state; names from z12. (Draw order is the icon overlay's job: a sort key
// here risks the host skipping the layer, and these circles are the tap targets.)
'use strict'

const { GROUP_COLORS } = require('./mapping')

function buildStyle (base, attribution) {
  const match = (table, fallback) => ['match', ['get', 'group'], ...Object.entries(table).flat(), fallback]
  // Kind min zoom (the tiles hold only what is due at their z; this keeps
  // overzoomed and older tiles right too).
  const zoomFilter = ['>=', ['zoom'], ['coalesce', ['get', 'minzoom'], 14]]
  const notHidden = ['!', ['in', ['get', 'group'], ['global-state', 'hidden']]]
  const filter = ['all', zoomFilter, notHidden]
  const icons = ['global-state', 'icons']
  return {
    version: 8,
    name: 'mivport places',
    // icons: the background runtime draws per-kind icons (image overlay) and
    // the circles become near-invisible tap targets under them.
    state: { hidden: { default: [] }, icons: { default: false } },
    glyphs: 'https://demotiles.maplibre.org/font/{fontstack}/{range}.pbf', // validators only; the host ignores it
    sources: {
      mivport: {
        type: 'vector',
        tiles: [`${base}/tiles/{z}/{x}/{y}.pbf`],
        minzoom: 4,
        maxzoom: 14,
        promoteId: 'id',
        attribution
      }
    },
    layers: [
      {
        id: 'places-circle',
        type: 'circle',
        source: 'mivport',
        'source-layer': 'places',
        filter,
        paint: {
          'circle-color': match(GROUP_COLORS, GROUP_COLORS.other),
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 4, ['case', icons, 6, 2.5], 10, ['case', icons, 9, 5], 14, ['case', icons, 11, 8]],
          'circle-stroke-color': '#ffffff',
          'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 4, 0.5, 12, 1.5],
          'circle-stroke-opacity': ['case', icons, 0, 1],
          // Under icons: as good as invisible, still hit. Not yet uploaded edits: a little see-through.
          'circle-opacity': ['case', icons, 0.01, ['==', ['get', 'local'], 1], 0.7, 1]
        }
      },
      {
        id: 'places-label',
        type: 'symbol',
        source: 'mivport',
        'source-layer': 'places',
        minzoom: 12,
        filter: ['all', filter, ['has', 'name']],
        layout: {
          'text-field': ['get', 'name'],
          'text-size': 12,
          'text-offset': [0, 1.1],
          'text-anchor': 'top',
          'text-optional': true
        },
        paint: { 'text-color': '#1f2933', 'text-halo-color': '#ffffff', 'text-halo-width': 1.5 }
      }
    ]
  }
}

module.exports = { buildStyle }
