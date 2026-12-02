// SPDX-License-Identifier: GPL-2.0-only
// Background runtime: applies the hidden groups saved by the panel's Kinds tab
// to the places overlay, refreshes it whenever the plugin's changeSeq moves
// (download, sync, outbox write), and draws the per-kind icons.
//
// Icons: a data overlay can't draw icon-image (hosts treat sprites/images as
// optional; Freeboard-SK 3.5.0 skips such layers), so with `overlays.image`
// this runtime draws the testclient's glyphs (poi-testclient map.js
// glyphImage: the kind's Lucide glyph in its group colour over a white halo)
// into the `icons` image overlay, and sets the places overlay's `icons` state
// so its circles turn into near-invisible tap targets under them. Without
// `overlays.image` the coloured circles stay.

import { connectExtension } from 'signalk-plotterext-bus/extension';
import { glyphPath2D, GROUP_COLORS } from './icons.js';

const OVERLAY = 'places';
const ICONS = 'icons';
const SOURCE = 'mivport';
const POLL_MS = 15000;
const GROUP_ZOOMS = { harbour: 0, anchoring: 8, service: 10, facility: 12, shore: 13, other: 13 };

let client;
const call = (method, params) => client.call(method, params).catch(e => { console.warn(method, e); return null; });
const api = path => new URL(`api/${path}`, location.href);

let hidden = [];
let groupZooms = GROUP_ZOOMS;
let placesVisible = true;
let iconsOn = false;

async function applyHidden() {
  const v = await call('state.get', { keys: ['hidden'], scope: 'extension' });
  hidden = Array.isArray(v?.values?.hidden) ? v.values.hidden : [];
  await call('overlay.setState', { overlayId: OVERLAY, values: { hidden } });
  redraw();
}

async function main() {
  client = await connectExtension();
  iconsOn = client.hasCapability('overlays.image');
  await client.subscribe(['state.changed'], (_n, ev) => {
    if (!ev?.keys || ev.keys.includes('hidden')) applyHidden();
  });
  if (iconsOn) {
    await client.subscribe(['overlay.request', 'overlay.state'], (name, ev) => {
      if (name === 'overlay.request' && ev?.overlayId === ICONS) { last = ev; draw(ev); }
      if (name === 'overlay.state' && ev?.overlayId === OVERLAY) { placesVisible = ev.visible !== false; redraw(); }
    });
    await call('overlay.setState', { overlayId: OVERLAY, values: { icons: true } });
  }
  await applyHidden();
  poll();
}

let seq = null;
async function poll() {
  try {
    const res = await fetch(api('status'), { credentials: 'same-origin', cache: 'no-cache' });
    if (res.ok) {
      const s = await res.json();
      if (s.groupZooms) groupZooms = s.groupZooms;
      if (seq !== null && s.changeSeq !== seq) {
        await call('overlay.refresh', { overlayId: OVERLAY, source: SOURCE });
        redraw();
      }
      seq = s.changeSeq;
    }
  } catch { /* server away: try again */ }
  setTimeout(poll, POLL_MS);
}

// ---------- icons ----------

let last = null; // the latest overlay.request
let busy = false; let again = null;

/** A live frame for the last request's extent (data or filters changed). */
function redraw() { if (iconsOn && last) draw({ ...last, requestId: undefined }); }

async function draw(req) {
  if (busy) { again = req; return; }
  busy = true;
  try {
    const image = await render(req);
    if (!image) return;
    const params = { overlayId: ICONS, extent: req.extent, image };
    if (req.requestId !== undefined) params.requestId = req.requestId;
    await call('overlay.frame', params);
  } catch (e) {
    console.warn('icons', e);
  } finally {
    busy = false;
    if (again) { const r = again; again = null; draw(r); }
  }
}

const R = 6378137;
const mercX = lon => R * lon * Math.PI / 180;
const mercY = lat => R * Math.log(Math.tan(Math.PI / 4 + Math.max(-85.06, Math.min(85.06, lat)) * Math.PI / 360));

/** Icon box in CSS px at a map zoom, like the testclient's iconSize(). */
function iconPx(zoom) {
  const stops = [[5, 13], [10, 18], [13, 22], [16, 25]];
  if (zoom <= stops[0][0]) return stops[0][1];
  for (let i = 1; i < stops.length; i++) {
    const [z1, s1] = stops[i];
    if (zoom <= z1) { const [z0, s0] = stops[i - 1]; return s0 + (s1 - s0) * (zoom - z0) / (z1 - z0); }
  }
  return stops.at(-1)[1];
}

async function render(req) {
  const { extent, width, height, zoom } = req;
  const ratio = req.pixelRatio || 1;
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext('2d');
  let points = [];
  if (placesVisible) {
    // Pad the box by an icon so icons on the edge draw whole.
    const [w, s, e, n] = req.bounds;
    const pad = iconPx(zoom) * ratio * (req.resolution || 1) / R * 180 / Math.PI;
    const bbox = [w - pad, Math.max(-85, s - pad), e + pad, Math.min(85, n + pad)].map(v => v.toFixed(6)).join(',');
    const res = await fetch(api(`points?bbox=${bbox}&zoom=${zoom}`), { credentials: 'same-origin', cache: 'no-cache' });
    if (!res.ok) throw new Error(`points: HTTP ${res.status}`);
    points = await res.json();
  }
  const sx = width / (extent[2] - extent[0]);
  const sy = height / (extent[3] - extent[1]);
  const span = 2 * Math.PI * R;
  const size = iconPx(zoom) * ratio;
  const k = size * (20 / 24) / 24; // the glyph fills 20 of 24, as the testclient's
  const lw = v => v * (size / 24) / k; // its stroke widths, scaled with the icon
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  // OSM-only places under ours.
  points.sort((a, b) => (a.source === 'core') - (b.source === 'core'));
  for (const p of points) {
    const group = p.group ?? 'other';
    if (hidden.includes(group) || zoom < (groupZooms[group] ?? 13)) continue;
    let x = mercX(p.lon);
    // The box may run past ±180 (antimeridian): use the copy inside it.
    while (x < extent[0]) x += span;
    while (x > extent[2]) x -= span;
    const px = (x - extent[0]) * sx;
    const py = (extent[3] - mercY(p.lat)) * sy;
    const core = p.source === 'core';
    const path = glyphPath2D(p.kind, group);
    ctx.save();
    ctx.translate(px, py);
    if (req.rotation) ctx.rotate(-req.rotation); // upright on screen
    ctx.scale(k, k);
    ctx.translate(-12, -12);
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = lw(core ? 4.4 : 3.6);
    ctx.stroke(path);
    ctx.strokeStyle = GROUP_COLORS[group] ?? GROUP_COLORS.other;
    ctx.lineWidth = lw(core ? 2.2 : 1.9);
    if (!core || p.local) ctx.globalAlpha = 0.8;
    ctx.stroke(path);
    ctx.restore();
  }
  return canvas.transferToImageBitmap();
}

main();
