// SPDX-License-Identifier: GPL-2.0-only
// Shared by the extension pages: DOM helpers, toast and guards (ported from
// ../poi-testclient/app.js), the plugin API (api/...), the bus connection and
// the host's colour scheme / night mode.

import { connectExtension } from 'signalk-plotterext-bus/extension';
import { icon, kindIcon } from './icons.js';

export const OVERLAY = 'places';
export const SOURCE = 'mivport';
export const PLACE_TOPIC = 'mivport.place'; // events.publish: {id} | {lon, lat} for the place window

// ---------- tiny DOM helper (always textContent, never innerHTML) ----------

export function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else if (k === 'class') node.className = v;
    else if (v === true) node.setAttribute(k, '');
    else node.setAttribute(k, v);
  }
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return node;
}

export function btn(iconName, label, attrs = {}) {
  return el('button', { type: 'button', ...attrs }, icon(iconName), label);
}

export function iconBtn(iconName, label, attrs = {}) {
  const { class: cls = '', ...rest } = attrs;
  return el('button', { type: 'button', title: label, 'aria-label': label, ...rest, class: `icon-btn small ${cls}`.trim() }, icon(iconName));
}

export function empty(iconName, title, text) {
  return el('div', { class: 'empty' }, icon(iconName), el('p', { class: 'empty-title' }, title), text && el('p', {}, text));
}

// Freeboard's extension iframes withhold allow-modals, so confirm()/prompt()
// return at once without asking. ask() is the in-page replacement:
// resolves true/false, or the typed text (null when cancelled) with {input: true}.
export function ask(message, { ok = 'OK', danger = false, input = false } = {}) {
  return new Promise(resolve => {
    const field = input && el('textarea', { rows: 3, class: 'ask-input' });
    const done = v => { back.remove(); resolve(v); };
    const okBtn = el('button', { type: 'button', class: danger ? 'danger' : 'primary',
      onclick: () => done(input ? (field.value.trim() || null) : true) }, ok);
    const back = el('div', { class: 'ask-back', onclick: e => { if (e.target === back) done(input ? null : false); } },
      el('div', { class: 'ask', role: 'dialog', 'aria-modal': 'true' },
        el('p', {}, message), field,
        el('div', { class: 'actions' },
          el('button', { type: 'button', onclick: () => done(input ? null : false) }, 'Cancel'), okBtn)));
    back.addEventListener('keydown', e => { if (e.key === 'Escape') done(input ? null : false); });
    document.body.append(back);
    (field || okBtn).focus();
  });
}

let toastTimer;
export function toast(msg, type = 'info', ms) {
  let t = document.getElementById('toast');
  if (!t) {
    t = el('div', { id: 'toast', role: 'status', hidden: true, onclick: () => { t.hidden = true; } });
    document.body.append(t);
  }
  t.replaceChildren(icon({ error: 'alert-triangle', success: 'check' }[type] ?? 'info'), el('span', {}, msg));
  t.className = type === 'info' ? '' : type;
  t.hidden = false;
  clearTimeout(toastTimer);
  const dur = ms ?? (type === 'error' ? 7000 : 3500);
  if (dur) toastTimer = setTimeout(() => { t.hidden = true; }, dur);
}

export async function guard(fn) {
  try { return await fn(); } catch (err) {
    toast(err.message, 'error'); console.warn(err);
  }
}

export function onSubmit(fn) {
  return ev => {
    ev.preventDefault();
    const b = ev.submitter;
    if (b) b.disabled = true;
    guard(fn).finally(() => { if (b) b.disabled = false; });
  };
}

// ---------- plugin API ----------

/** JSON request to the plugin's api/; throws Error(message) with .status. */
export async function api(method, path, body) {
  let res;
  try {
    res = await fetch(new URL(`api/${path}`, location.href), {
      method, credentials: 'same-origin', cache: 'no-cache',
      headers: body !== undefined ? { 'Content-Type': 'application/json' } : {},
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw Object.assign(new Error('The Signal K server does not answer'), { status: 0 });
  }
  const data = res.status === 204 ? null : await res.json().catch(() => null);
  if (!res.ok) {
    const msg = data?.error ?? `${res.status} ${res.statusText}`;
    throw Object.assign(new Error(res.status === 401 || res.status === 403 ? `Not allowed: ${msg}` : msg), { status: res.status });
  }
  return data;
}
export const getJSON = path => api('GET', path);

// ---------- kinds and attrs (api/kinds, api/attrs) ----------

export const state = {
  kinds: [], kindBy: {}, attrs: [], status: null,
};

export async function loadKinds() {
  const [kinds, attrs] = await Promise.all([getJSON('kinds').catch(() => null), getJSON('attrs').catch(() => null)]);
  state.kinds = kinds?.kinds ?? (Array.isArray(kinds) ? kinds : []);
  state.kindBy = Object.fromEntries(state.kinds.map(k => [k.name, k]));
  state.attrs = attrs?.attrs ?? (Array.isArray(attrs) ? attrs : []);
}
export function groupOf(kind) { return state.kindBy[kind]?.group ?? 'other'; }
export function kindLabel(k) { return state.kindBy[k]?.label ?? k; }
export function kindIco(kind, cls = '') {
  const group = groupOf(kind);
  return el('span', { class: `kind-ico g-${group} ${cls}` }, kindIcon(kind, { group }));
}
export function groupIco(group, cls = '') {
  return el('span', { class: `kind-ico g-${group} ${cls}` }, kindIcon(null, { group }));
}

export async function loadStatus() {
  state.status = await getJSON('status');
  return state.status;
}

export function offlineNote() {
  return el('p', { class: 'offline-note' }, 'Offline — changes will upload when online');
}

export function attribution(status = state.status) {
  return el('p', { class: 'foot' }, status?.attribution ?? 'Places © mivport contributors and © OpenStreetMap contributors, ODbL.');
}

// ---------- bus ----------

let client = null;
export const bus = () => client;
export const has = cap => !!client?.hasCapability(cap);

/** Call a host method; null when the host lacks it or fails. */
export async function call(method, params) {
  if (!client) return null;
  try { return await client.call(method, params); } catch (e) { console.warn(method, e); return null; }
}

export function refreshOverlay() {
  return call('overlay.refresh', { overlayId: OVERLAY, source: SOURCE });
}

/**
 * Connect to the host (or run standalone, without a host, for testing: then
 * bus() is null). Follows display.get colorScheme and night mode.
 */
export async function connect() {
  const inFrame = window.parent !== window;
  if (inFrame) {
    try { client = await connectExtension({ timeoutMs: 8000 }); } catch (e) { console.warn('no plotter host', e); }
  }
  let scheme = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  let night = false;
  const apply = () => { document.documentElement.dataset.scheme = night ? 'night' : scheme; };
  if (has('display')) {
    const d = await call('display.get');
    if (d?.colorScheme) scheme = d.colorScheme;
    await client.subscribe(['display.changed'], (_n, s) => { if (s?.colorScheme) { scheme = s.colorScheme; apply(); } });
  }
  if (has('nightMode')) {
    night = !!(await call('nightMode.get'))?.enabled;
    await client.subscribe(['nightMode.changed'], (_n, s) => { night = !!s?.enabled; apply(); });
  }
  apply();
  return client;
}

/** The target a place window was opened for: {id} | {lon, lat} | null. */
export function targetOf(target) {
  if (!target) return null;
  if (target.kind === 'overlayFeature') {
    const id = target.properties?.id ?? target.featureId;
    return id != null ? { id: String(id) } : null;
  }
  const pos = target.featurePosition ?? target.position;
  if (Array.isArray(pos)) return { lon: pos[0], lat: pos[1] };
  return null;
}
export function paramsTarget(p) {
  if (p?.id != null) return { id: String(p.id) };
  if (p?.lon != null && p?.lat != null) return { lon: Number(p.lon), lat: Number(p.lat) };
  return null;
}
