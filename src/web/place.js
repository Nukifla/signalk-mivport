// SPDX-License-Identifier: GPL-2.0-only
// One place, in a window (or panel): ported from the place panel of
// ../poi-testclient/app.js (renderPlace, reviews, photos and their viewer,
// banner, delete/restore, removal requests, history). The details and the
// edit form are form.js; photos are prepared in the browser by photo.js.
// Everything goes through the plugin (api/...), which queues writes in its
// outbox; after a write the overlay is refreshed.

import {
  el, btn, iconBtn, empty, toast, guard, onSubmit, api, getJSON, state, loadKinds, loadStatus, kindLabel, kindIco,
  offlineNote, attribution, connect, bus, has, call, refreshOverlay, targetOf, paramsTarget, PLACE_TOPIC, ask } from './common.js';
import { icon } from './icons.js';
import { initForms, placeForm, placeDetails } from './form.js';
import { preparePhoto, toBase64 } from './photo.js';

const TRUSTED = ['trusted', 'moderator', 'admin'];
const MODS = ['moderator', 'admin'];
const me = () => state.status?.account?.loggedIn ? state.status.account : null;
const hasRole = (...roles) => roles.includes(me()?.role);
const canWrite = () => !!state.status?.canWrite;

const root = document.getElementById('root');
const body = el('div', { class: 'page' });
let current = null;      // id of the place shown
let shownTarget = '';    // JSON of the target shown, to skip repeats
let picking = null;      // {pickId, cb}
const removable = new Set(['review', 'photo', 'place']);

// ---------- start ----------

(async () => {
  const c = await connect();
  root.replaceChildren(body);
  showPanel(placeSkeleton());
  await Promise.all([loadKinds(), loadStatus().catch(() => null)]);
  initForms({
    el, btn, state, toast, onSubmit, showPanel, closePanel, openPlace: id => openPlace(id), kindLabel, kindIco,
    canPick: has('map.pick'), canMap: has('map'), pickPosition, mapCenter, submitEdit, afterEdit,
  });
  let target = null;
  if (c) {
    const ctx = c.context ?? {};
    target = targetOf(ctx.invocation?.target) ?? paramsTarget(ctx.params);
    if (!target) target = paramsTarget((await call('state.get', { keys: ['lastPlace'], scope: 'extension' }))?.values?.lastPlace);
    await c.subscribe(['action.invoked'], (_n, inv) => { const t = targetOf(inv?.target); if (t) go(t, true); });
    await c.subscribe([PLACE_TOPIC], (_n, p) => { const t = paramsTarget(p); if (t) go(t); });
    if (has('map.pick')) await c.subscribe(['map.picked'], (_n, p) => {
      if (!picking || (picking.pickId && p?.pickId !== picking.pickId)) return;
      const cb = picking.cb;
      picking = null;
      const pos = p.target?.position;
      if (!p.cancelled && Array.isArray(pos)) cb({ lng: pos[0], lat: pos[1] });
    });
  } else {
    target = paramsTarget(Object.fromEntries(new URLSearchParams(location.search)));
  }
  if (target) go(target, true);
  else showPanel(empty('map-pin', 'No place chosen', 'Tap a mivport place on the chart, or search in the mivport panel.'));
})();

function go(t, force = false) {
  const key = JSON.stringify(t);
  if (!force && key === shownTarget) return;
  shownTarget = key;
  if (t.id) openPlace(t.id);
  else newPlace({ lat: t.lat, lng: t.lon });
}

function setTitle(title) {
  if (bus()?.context?.kind === 'window') call('ui.updateWindow', { title });
}

// ---------- page ----------

function showPanel(...content) {
  const s = state.status;
  body.replaceChildren(...[s && !s.online ? offlineNote() : null, ...content.flat(), attribution()].filter(c => c != null && c !== false));
  window.scrollTo(0, 0);
}

function closePanel() {
  if (bus()?.context?.kind === 'window') call('ui.closeWindow', {});
  else if (bus()) call('ui.closePanel');
  else showPanel(empty('map-pin', 'Closed'));
}

function placeSkeleton() {
  return el('div', { 'aria-busy': 'true', 'aria-label': 'Loading place' },
    el('div', { class: 'skeleton title' }),
    el('div', { class: 'badges' }, el('span', { class: 'skeleton pill' }), el('span', { class: 'skeleton pill' })),
    el('div', { class: 'skeleton line short' }), el('div', { class: 'skeleton block' }),
    el('div', { class: 'skeleton line' }), el('div', { class: 'skeleton line short' }));
}

// ---------- map (host) ----------

async function pickPosition(cb, prompt) {
  if (picking?.pickId) await call('map.cancelPick', { pickId: picking.pickId });
  const mine = picking = { pickId: null, cb }; // an answer may come before the call returns
  const r = await call('map.pick', { prompt, targets: ['position'] });
  if (r?.pickId) { mine.pickId = r.pickId; toast(prompt); }
  else { if (picking === mine) picking = null; toast('The chart cannot pick a position now', 'error'); }
}

async function mapCenter() {
  const v = await call('map.getView');
  return Array.isArray(v?.center) ? { lng: v.center[0], lat: v.center[1] } : null;
}

// ---------- writes ----------

async function submitEdit(body) {
  return api('POST', 'edits', body);
}

function queuedText(what) {
  return state.status?.online ? `${what}: uploading` : `${what}: saved on board, uploads when online`;
}

async function wrote(what, id = current) {
  toast(queuedText(what), 'success');
  await refreshOverlay();
  loadStatus().catch(() => null);
  if (id) openPlace(id, { keepScroll: true });
}

// After the form's save: show the place (a new one by the id the outbox gave it).
async function afterEdit(res, { summary, placeId }) {
  const id = placeId ?? res?.item?.place_id ?? null;
  toast(queuedText(summary ? `Saved ${summary}` : 'Saved'), 'success');
  await refreshOverlay();
  loadStatus().catch(() => null);
  if (id) { shownTarget = JSON.stringify({ id }); openPlace(id); }
  else showPanel(empty('check', 'Place saved', 'It shows on the chart now and uploads to mivport when online.'),
    btn('x', 'Close', { onclick: closePanel }));
}

// ---------- place view ----------

function photoUrl(ph, which) {
  const u = ph[`${which}_url`] ?? ph.urls?.[which];
  if (!u) return '';
  if (/^(https?:)?\/\//.test(u) || u.startsWith('/plotterext/')) return u;
  return u.startsWith('/') && state.status?.mivportUrl ? state.status.mivportUrl.replace(/\/$/, '') + u : u;
}

async function openPlace(id, { keepScroll = false } = {}) {
  current = id;
  const scroll = keepScroll ? window.scrollY : 0;
  if (!keepScroll) showPanel(placeSkeleton());
  let r;
  try {
    r = await getJSON(`places/${encodeURIComponent(id)}`);
  } catch (e) {
    if (current !== id) return;
    showPanel(e.status === 404 ? empty('map-pin', 'Place not found', 'It is not on board, and mivport cannot be reached to fetch it.')
      : empty('alert-triangle', 'Could not load the place', e.message));
    return;
  }
  if (current !== id) return;
  const f = r.place?.feature ?? r.place;
  current = f.properties?.id ?? id;
  renderPlace(f, r.reviews ?? [], r.photos ?? [], r.pending ?? [], r);
  window.scrollTo(0, scroll);
}

function renderPlace(f, reviews, photos, pending, r) {
  const p = f.properties;
  const [lon, lat] = f.geometry?.coordinates ?? [null, null];
  const deleted = p.status === 'deleted';
  const write = canWrite();
  setTitle(p.name ?? kindLabel(p.kind));
  const coords = lat != null ? `${lat.toFixed(5)}, ${lon.toFixed(5)}` : '';

  const header = [
    el('div', { class: 'place-head' }, kindIco(p.kind, 'lg'), el('h2', {}, p.name ?? el('span', { class: 'muted' }, '(no name)'))),
    el('div', { class: 'badges' },
      el('span', { class: 'badge' }, kindLabel(p.kind)),
      el('span', { class: `badge ${p.source}` }, p.source === 'core' ? 'mivport place' : 'OSM only'),
      deleted && el('span', { class: 'badge deleted' }, 'deleted'),
      pending.length > 0 && el('span', { class: 'badge pending' }, 'changes waiting to upload'),
      r.from === 'live' && el('span', { class: 'badge' }, 'not on board')),
    coords && el('div', { class: 'coords muted' }, el('span', {}, coords),
      iconBtn('copy', 'Copy coordinates', { onclick: () => navigator.clipboard?.writeText(coords).then(() => toast('Coordinates copied', 'success')) })),
  ];

  const actions = el('div', { class: 'actions place-actions' });
  if (write && !deleted) actions.append(btn('pencil', 'Edit', { onclick: () => placeForm({ f }) }));
  if (write && deleted) actions.append(btn('restore', 'Restore', { onclick: () => restorePlace(p) }));
  if (lat != null) actions.append(btn('crosshair', 'Zoom to', { onclick: () => call('map.center', { position: [lon, lat], zoom: 14 }) }));
  if (p.source === 'core') actions.append(iconBtn('history', 'History', { class: 'end', onclick: () => showHistory(p.id) }));
  if (write && p.source === 'core' && !deleted) {
    if (hasRole(...TRUSTED)) actions.append(iconBtn('trash', 'Delete this place', { class: 'danger end', onclick: () => deletePlace(p) }));
    else actions.append(iconBtn('flag', 'Report: ask a moderator to delete this place', { class: 'end', onclick: () => requestRemoval('place', p.id) }));
  }
  if (write && p.source === 'osm')
    actions.append(iconBtn('flag', 'Report: ask a moderator to hide this OpenStreetMap place', { class: 'end', onclick: () => requestRemoval('place', p.id) }));
  if (state.status?.webUrl && p.source === 'core')
    actions.append(el('a', { href: `${state.status.webUrl.replace(/\/$/, '')}/#place=${encodeURIComponent(p.id)}`, target: '_blank', rel: 'noopener', class: 'small' }, 'mivport ', icon('external-link', { size: 13 })));
  if (!write) actions.append(el('span', { class: 'muted' }, 'Log in to Signal K to edit or add info.'));

  const banner = bannerOf(p, photos);
  const top = banner ? [
    el('figure', { class: 'place-hero' },
      el('a', { href: photoUrl(banner, 'view'), target: '_blank', rel: 'noopener', tabindex: -1, onclick: e => viewPhotos(e, photos, photos.indexOf(banner)) },
        el('img', { src: photoUrl(banner, 'view'), alt: banner.caption ?? '' })),
      el('div', { class: 'hero-text' }, ...header)),
    el('p', { class: 'hero-credit' }, banner.caption ? `${banner.caption} · ` : '',
      banner.license_url ? el('a', { href: banner.license_url, target: '_blank', rel: 'noopener license' }, banner.attribution ?? banner.user) : banner.attribution ?? banner.user ?? ''),
  ] : header;
  showPanel(...top, actions, pendingSection(pending), placeDetails(p), reviewsSection(p, reviews), photosSection(p, photos), osmSection(p));
}

function pendingSection(pending) {
  if (!pending.length) return null;
  return el('details', {},
    el('summary', {}, icon('upload'), `Waiting to upload (${pending.length})`),
    el('ul', { class: 'pending-list' }, pending.map(it => el('li', {},
      `${it.type ?? 'change'}${it.op ? ` (${it.op})` : ''}${it.state === 'failed' ? ` — failed: ${it.error ?? ''}` : ''}`))));
}

function osmSection(p) {
  if (!p.osm) return null;
  const o = p.osm, tags = o.tags ?? {};
  return el('details', {},
    el('summary', {}, icon('map-pin'), `OpenStreetMap ${o.type} ${o.id}`, o.link_status === 'missing' ? ' (no longer in OSM data)' : ''),
    el('p', {}, el('a', { href: `https://www.openstreetmap.org/${o.type}/${o.id}`, target: '_blank', rel: 'noopener' },
      'Open on openstreetmap.org ', icon('external-link', { size: 13 }))),
    el('dl', { class: 'kv' }, Object.keys(tags).sort().flatMap(k => [el('dt', {}, k), el('dd', {}, tags[k])])));
}

// ---------- reviews ----------

function reviewsSection(p, reviews) {
  const avg = reviews.length ? (reviews.reduce((s, r) => s + (r.stars ?? 0), 0) / reviews.length).toFixed(1) : null;
  const mine = reviews.find(r => r.user === me()?.username);
  const canAdd = canWrite() && p.status !== 'deleted';
  return el('section', {},
    el('h3', {}, `Reviews (${reviews.length})`, avg ? ` · ${avg} ★` : ''),
    reviews.length ? reviews.map(r => el('div', { class: 'item' },
      el('div', {}, el('span', { class: 'stars', 'aria-label': `${r.stars} of 5 stars` }, '★'.repeat(r.stars) + '☆'.repeat(5 - r.stars)), ' ', el('strong', {}, r.user ?? 'you'),
        r.pending && el('span', { class: 'badge pending' }, ' waiting to upload')),
      r.body && el('div', {}, r.body),
      el('div', { class: 'meta' }, r.visited_on ? `visited ${r.visited_on} · ` : '', r.created_at ? new Date(r.created_at).toLocaleDateString() : '',
        ' ', ownOrReport('review', r, `reviews/${encodeURIComponent(r.id)}`))))
      : empty('star', 'No reviews yet', canAdd ? 'Be the first to write one.' : null),
    canAdd && reviewForm(p, mine));
}

function today() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function revealOnOpen(e) {
  const d = e.currentTarget;
  if (d.open) requestAnimationFrame(() => d.scrollIntoView({ block: 'nearest', behavior: 'smooth' }));
}

function reviewForm(p, mine) {
  const rating = el('div', { class: 'rating', role: 'radiogroup', 'aria-label': 'Stars' },
    [5, 4, 3, 2, 1].flatMap(n => [
      el('input', { type: 'radio', id: `star${n}`, name: 'stars', value: n, checked: mine?.stars === n }),
      el('label', { for: `star${n}`, title: `${n} star${n > 1 ? 's' : ''}` }, '★')]));
  const text = el('textarea', { name: 'body', maxlength: 5000 }, mine?.body ?? '');
  const visited = el('input', { type: 'date', name: 'visited_on', value: mine ? (mine.visited_on ?? '') : today() });
  return el('details', { ontoggle: revealOnOpen },
    el('summary', {}, icon('review'), mine ? 'Change your review' : 'Write a review'),
    el('form', { class: 'stack', onsubmit: onSubmit(async () => {
      const stars = rating.querySelector('input:checked');
      if (!stars) throw new Error('Choose 1 to 5 stars');
      await api('PUT', `places/${encodeURIComponent(p.id)}/review`, {
        stars: Number(stars.value), body: text.value || null, visited_on: visited.value || null,
      });
      wrote('Review', p.id);
    }) },
      el('div', { class: 'field' }, el('span', {}, 'Stars'), rating),
      el('label', {}, el('span', {}, 'Review'), text),
      el('label', {}, el('span', {}, 'Visited on'), visited),
      el('button', { class: 'primary', type: 'submit' }, icon('upload'), 'Save')));
}

// Remove for your own (or with the role mivport needs to remove any), report for others'.
function ownOrReport(type, item, deletePath) {
  if (!canWrite()) return null;
  const anyOf = type === 'photo' ? ['admin'] : ['moderator', 'admin'];
  if (item.pending || (me() && item.user === me().username) || hasRole(...anyOf)) {
    const gone = type === 'photo' ? ' for good' : '';
    return iconBtn('trash', `Remove this ${type}${gone}`, { class: 'danger', onclick: () => guard(async () => {
      if (!await ask(`Remove this ${type}${gone}?`, { ok: 'Delete', danger: true })) return;
      await api('DELETE', deletePath);
      wrote(`${type[0].toUpperCase()}${type.slice(1)} removed`);
    }) });
  }
  if (!me() || !removable.has(type)) return null;
  return iconBtn('flag', `Report: ask a moderator to remove this ${type}`, { onclick: () => requestRemoval(type, item.id) });
}

function requestRemoval(type, id) {
  return guard(async () => {
    const reason = await ask(`Why should this ${type} be removed? A moderator will decide.`, { ok: 'Send', input: true });
    if (!reason) return;
    await api('POST', 'removal-requests', { target_type: type, target_id: id, reason });
    toast(queuedText('Thanks, a moderator will look at it'), 'success');
  });
}

// ---------- photos ----------

const bannerKey = () => state.attrs.find(a => a.type === 'photo')?.key;

function bannerOf(p, photos) {
  if (!photos.length) return null;
  const chosen = photos.find(ph => ph.id === p.attrs?.[bannerKey()]);
  return chosen ?? photos.reduce((a, b) => ((b.created_at ?? '') < (a.created_at ?? '') ? b : a), photos[0]);
}

async function setBanner(p, ph) {
  await guard(async () => {
    await submitEdit({ op: 'modify', place_id: p.id, base_rev: p.rev, set: { attrs: { [bannerKey()]: ph.id } } });
    wrote('Banner photo', p.id);
  });
}

function photosSection(p, photos) {
  const canAdd = canWrite() && p.status !== 'deleted';
  const banner = bannerOf(p, photos);
  const canPick = canAdd && p.source === 'core' && photos.length > 1 && bannerKey();
  return el('section', {},
    el('h3', {}, `Photos (${photos.length})`),
    photos.length ? el('div', { class: 'photos' }, photos.map((ph, i) => el('figure', { class: ph === banner ? 'is-banner' : null },
      el('a', { href: photoUrl(ph, 'view'), target: '_blank', rel: 'noopener', onclick: e => viewPhotos(e, photos, i) },
        el('img', { src: photoUrl(ph, 'thumb'), alt: ph.caption ?? 'Photo', loading: 'lazy' })),
      ph === banner && photos.length > 1 ? el('span', { class: 'banner-tag' }, icon('image', { size: 12 }), 'Banner')
        : canPick && !ph.pending && el('button', { type: 'button', class: 'banner-pick', title: 'Show this photo at the top of the place',
          onclick: () => setBanner(p, ph) }, icon('image', { size: 12 }), 'Make banner'),
      el('figcaption', {}, el('span', { class: 'ph-caption', title: ph.caption ?? null }, ph.caption ?? (ph.pending ? 'waiting to upload' : '')),
        ownOrReport('photo', ph, `photos/${encodeURIComponent(ph.id)}`)))))
      : empty('camera', 'No photos yet', canAdd ? 'Add one below.' : null),
    canAdd && photoForm(p));
}

// Full-screen viewer, swipe or arrow keys between photos (app.js viewPhotos).
function viewPhotos(e, photos, start) {
  if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
  e.preventDefault();
  const track = el('div', { class: 'pv-track' }, photos.map(ph => el('figure', {},
    el('img', { src: photoUrl(ph, 'view'), alt: ph.caption ?? 'Photo', loading: 'lazy' }),
    el('figcaption', {}, ph.caption && el('span', {}, ph.caption),
      ph.license_url ? el('a', { class: 'pv-credit', href: ph.license_url, target: '_blank', rel: 'noopener license' }, ph.attribution ?? ph.user)
        : el('span', { class: 'pv-credit' }, ph.attribution ?? ph.user ?? '')))));
  const count = el('span', { class: 'pv-count', 'aria-live': 'polite' });
  const prev = el('button', { type: 'button', class: 'pv-nav pv-prev', 'aria-label': 'Previous photo', onclick: () => go(-1) }, icon('chevron-left'));
  const next = el('button', { type: 'button', class: 'pv-nav pv-next', 'aria-label': 'Next photo', onclick: () => go(1) }, icon('chevron-right'));
  const dlg = el('dialog', { class: 'photo-viewer', 'aria-label': 'Photos' },
    track, count,
    el('button', { type: 'button', class: 'pv-close', 'aria-label': 'Close (Esc)', onclick: () => dlg.close() }, icon('x')),
    photos.length > 1 && [prev, next]);
  const at = () => Math.round(track.scrollLeft / track.clientWidth);
  const show = (i, behavior = 'smooth') => track.scrollTo({ left: i * track.clientWidth, behavior });
  const go = d => show(Math.max(0, Math.min(photos.length - 1, at() + d)));
  const update = () => {
    const i = at();
    count.textContent = `${i + 1} / ${photos.length}`;
    prev.disabled = i === 0;
    next.disabled = i === photos.length - 1;
  };
  track.addEventListener('scroll', update, { passive: true });
  dlg.addEventListener('keydown', ev => {
    if (ev.key === 'ArrowLeft') { ev.preventDefault(); go(-1); }
    else if (ev.key === 'ArrowRight') { ev.preventDefault(); go(1); }
    else if (ev.key === 'Escape') { ev.preventDefault(); dlg.close(); }
    ev.stopPropagation();
  });
  dlg.addEventListener('click', ev => { if (ev.target === dlg || ev.target.tagName === 'FIGURE') dlg.close(); });
  dlg.addEventListener('close', () => dlg.remove());
  document.body.append(dlg);
  dlg.showModal();
  show(start, 'instant');
  update();
}

// Upload: the two JPEGs are made here (photo.js) and sent as base64 JSON.
function photoForm(p) {
  const file = el('input', { type: 'file', name: 'file', accept: 'image/*', required: true });
  const caption = el('input', { name: 'caption', maxlength: 500 });
  const info = el('p', { class: 'muted small-print', 'aria-live': 'polite' });
  const usePos = el('input', { type: 'checkbox', name: 'use-position', checked: true });
  const posRow = el('label', { class: 'toggle-row', hidden: true }, usePos, el('span', {}, 'Include where it was taken ', el('small', {})));
  const label = el('span', {}, 'Upload');
  let ready = null;

  file.addEventListener('change', () => {
    posRow.hidden = true;
    info.textContent = '';
    if (!file.files[0]) { ready = null; return; }
    info.textContent = 'Preparing…';
    const job = ready = preparePhoto(file.files[0]);
    job.then(ph => {
      if (ready !== job) return;
      const kb = b => `${Math.round(b.size / 1024)} KB`;
      info.textContent = [`${ph.width}×${ph.height} px, ${kb(ph.view)} (thumbnail ${kb(ph.thumb)})`,
        ph.takenAt && `taken ${new Date(ph.takenAt).toLocaleString()}`].filter(Boolean).join(' · ');
      if (ph.lat != null) {
        posRow.querySelector('small').textContent = `${ph.lat.toFixed(5)}, ${ph.lon.toFixed(5)}, from the photo`;
        posRow.hidden = false;
      }
    }, err => { if (ready === job) info.textContent = err.message; });
  });

  return el('details', { ontoggle: revealOnOpen },
    el('summary', {}, icon('camera'), 'Add a photo'),
    el('form', { class: 'stack', onsubmit: onSubmit(async () => {
      if (!ready) throw new Error('Pick a photo');
      const ph = await ready;
      const payload = { view: await toBase64(ph.view), thumb: await toBase64(ph.thumb) };
      if (caption.value.trim()) payload.caption = caption.value.trim();
      if (ph.takenAt) payload.taken_at = ph.takenAt;
      if (ph.lat != null && usePos.checked) { payload.lat = ph.lat; payload.lon = ph.lon; }
      label.textContent = 'Saving…';
      try { await api('POST', `places/${encodeURIComponent(p.id)}/photos`, payload); }
      finally { label.textContent = 'Upload'; }
      wrote('Photo', p.id);
    }) },
      el('label', {}, el('span', {}, 'Photo'), file),
      info, posRow,
      el('label', {}, el('span', {}, 'Caption'), caption),
      el('p', { class: 'muted small-print' }, 'The photo must be your own. It is published under ',
        el('a', { href: 'https://creativecommons.org/licenses/by-sa/4.0/', target: '_blank', rel: 'noopener license' }, 'CC BY-SA 4.0'),
        ` with your mivport username${me() ? ` (${me().username})` : ''} as credit.`),
      el('button', { class: 'primary', type: 'submit' }, icon('upload'), label)));
}

// ---------- delete / restore ----------

async function deletePlace(p) {
  if (!await ask(`Delete ${p.name ?? 'this place'}? It can be restored later.`, { ok: 'Delete', danger: true })) return;
  await guard(async () => {
    await submitEdit({ op: 'delete', place_id: p.id, base_rev: p.rev });
    wrote('Deleted', p.id);
  });
}

async function restorePlace(p) {
  await guard(async () => {
    await submitEdit({ op: 'restore', place_id: p.id, base_rev: p.rev });
    wrote('Restored', p.id);
  });
}

// ---------- new place ----------

function newPlace(ll) {
  current = null;
  if (!canWrite()) {
    showPanel(empty('map-pin-plus', 'Cannot add places', 'Log in to Signal K with write access to add a place.'));
    return;
  }
  setTitle('New mivport place');
  placeForm({ latlng: ll });
}

// ---------- history ----------

async function showHistory(id) {
  showPanel(placeSkeleton());
  let h;
  try { h = await getJSON(`places/${encodeURIComponent(id)}/history`); } catch (e) {
    showPanel(el('h2', {}, 'History'), el('div', { class: 'actions' }, btn('chevron-left', 'Back', { onclick: () => openPlace(id) })),
      empty('alert-triangle', 'History needs a connection', e.status === 503 ? 'It shows once the boat is online.' : e.message));
    return;
  }
  showPanel(
    el('h2', {}, 'History'),
    el('div', { class: 'actions' }, btn('chevron-left', 'Back', { onclick: () => openPlace(id) })),
    (h.revisions ?? []).map(r => el('div', { class: 'item' },
      el('div', {}, el('strong', {}, `rev ${r.rev}`), ' ', r.status === 'deleted' ? el('span', { class: 'badge deleted' }, 'deleted') : '',
        r.reverts_rev ? el('span', { class: 'badge' }, `reverts to rev ${r.reverts_rev}`) : ''),
      el('div', {}, 'changed: ', (r.changed ?? []).join(', ') || '–'),
      el('div', { class: 'meta' }, `${r.changeset?.user ?? ''} · made ${new Date(r.made_at).toLocaleString()}`,
        r.changeset?.client ? ` · ${r.changeset.client}` : '', r.changeset?.comment ? ` · “${r.changeset.comment}”` : ''),
      el('details', {}, el('summary', {}, 'state after this revision'),
        el('pre', {}, JSON.stringify({ kind: r.kind, name: r.name, geom: r.geom, attrs: r.attrs, osm: r.osm }, null, 2))))));
}
