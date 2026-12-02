// SPDX-License-Identifier: GPL-2.0-only
// Ported from ../poi-testclient/form.js. Changes: no MapLibre; the position is
// picked with the host's map.pick / map centre (app.pickPosition, app.mapCenter),
// and a save queues an outbox edit (app.submitEdit, app.afterEdit).
// The place form (create / edit) and the place's details in the panel.
//
// What can be entered comes from /v1/attrs: the keys, types, ranges and the
// kinds each one fits. The tables below only say how to present them:
// section, order, label, unit, how fields pair up, and when a field applies
// (payment only for a place with a fee, a currency only with a price). Attributes they don't list still show
// up, in "More details", with a control that fits their type.

import { icon, GROUP_LABELS } from './icons.js';

let app; // hooks into app.js (el, state, api, toast, …), set by initForms
export function initForms(hooks) { app = hooks; }
const el = (...a) => app.el(...a);

// ---------- presentation tables ----------

// Sections in order. `primary`: kind groups whose new places show it open;
// for the others it waits behind a "+ <title>" button until it has a value.
// Fields with section 'main' go in the top block, under Name.
const SECTIONS = [
  { id: 'water', title: k => ({ anchorage: 'Anchoring', mooring: 'Mooring' })[k] ?? (groupOf(k) === 'harbour' ? 'Berthing' : 'Depth & shelter'), primary: ['harbour', 'anchoring'] },
  { id: 'facilities', title: k => k === 'fuel' ? 'Fuel' : 'Facilities', primary: ['harbour', 'service'] },
  { id: 'fees', title: k => app.state.attrs.some(a => a.key === 'fee' && fits(a, k)) ? 'Fees & payment' : 'Payment', primary: '*' },
  { id: 'access', title: () => 'Access', primary: ['facility'] },
  { id: 'contact', title: () => 'Contact & hours', primary: ['service', 'shore'] },
  { id: 'more', title: () => 'More details', primary: '*' },
];

// Fields shown together on one line, with one label.
const ROWS = {
  depth: { label: 'Depth', range: true },
  fuelprice: { label: 'Price per litre' },
};

// `when` value meaning "has any value".
const SET = Symbol('set');

// Per attribute: section, label, and optionally
//   row   – shares a line with others (ROWS), `sub` labels it there
//   unit  – shown in the input
//   chip  – a bool shown as a toggle chip (yes / no / not known); `no` labels "no"
//   choice– a bool as a two-way switch, labels for [false, true]
//   when  – {key: value, …}: only applies while one of those attributes has
//           that value (SET: any value), or while none of them fits the kind
// Nothing has a default: a new place starts with every detail not known.
// Their order here is the order in the form.
const HINTS = {
  description: { section: 'main', label: 'Description', multiline: true, placeholder: 'What should a sailor know? Approach, shelter, services nearby…' },

  depth_min_m: { section: 'water', row: 'depth', sub: 'min', label: 'Least depth', unit: 'm' },
  depth_max_m: { section: 'water', row: 'depth', sub: 'max', label: 'Greatest depth', unit: 'm' },
  max_length_m: { section: 'water', label: 'Max boat length', unit: 'm', narrow: true },
  bottom: { section: 'water', label: 'Bottom' },
  holding: { section: 'water', label: 'Holding' },
  protection: { section: 'water', label: 'Shelter from wind' },

  diesel: { section: 'facilities', chip: true, label: 'Diesel', no: 'No diesel' },
  petrol: { section: 'facilities', chip: true, label: 'Petrol', no: 'No petrol' },
  water: { section: 'facilities', chip: true, label: 'Water', no: 'No water' },
  electricity: { section: 'facilities', chip: true, label: 'Shore power', no: 'No shore power' },
  wifi: { section: 'facilities', chip: true, label: 'Wi-Fi', no: 'No Wi-Fi' },
  diesel_price: { section: 'facilities', row: 'fuelprice', sub: 'Diesel', label: 'Diesel price', when: { diesel: true } },
  petrol_price: { section: 'facilities', row: 'fuelprice', sub: 'Petrol', label: 'Petrol price', when: { petrol: true } },
  currency: { section: 'facilities', row: 'fuelprice', sub: 'Currency', label: 'Currency', when: { diesel_price: SET, petrol_price: SET } },

  fee: { section: 'fees', label: 'Fee', choice: ['Free', 'Paid'] },
  payment: { section: 'fees', label: 'Pay by', when: { fee: true } },

  access: { section: 'access', label: 'Open to' },

  vhf: { section: 'contact', label: 'VHF channel', placeholder: 'e.g. 12', inputmode: 'numeric', narrow: true },
  phone: { section: 'contact', label: 'Phone', type: 'tel', placeholder: '+47 …' },
  website: { section: 'contact', label: 'Website', inputmode: 'url', placeholder: 'https://…' },
  opening_hours: { section: 'contact', label: 'Opening hours', placeholder: 'e.g. Mo-Fr 08:00-17:00 (OSM syntax)' },
};
const ORDER = Object.keys(HINTS);

const VALUE_LABELS = {
  payment: { harbour_office: 'At the office', honesty_box: 'Honesty box', app: 'App', machine: 'Machine' },
  access: { customers: 'Customers', members: 'Members' },
};

const cap = s => s.charAt(0).toUpperCase() + s.slice(1);
const humanize = key => cap(key.replace(/_m$/, '').replaceAll('_', ' '));
const hint = key => HINTS[key] ?? {};
const labelOf = key => hint(key).label ?? (hint(key).row ? `${ROWS[hint(key).row].label} ${hint(key).sub}` : humanize(key));
const valueLabel = (key, v) => VALUE_LABELS[key]?.[v] ?? cap(String(v).replaceAll('_', ' '));
const sectionOf = key => hint(key).section === 'main' || SECTIONS.some(s => s.id === hint(key).section) ? hint(key).section : 'more';
// Whether a value meets a `when` condition.
const meets = (v, want) => want === SET ? v != null : v === want;
const groupOf = kind => app.state.kindBy[kind]?.group ?? 'other';
const fits = (a, kind) => !a.kinds?.length || a.kinds.includes(kind);
const fold = s => (s ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

// Attributes the form edits: not photos, which are picked under Photos.
const formAttrsFor = kind => attrsFor(kind).filter(a => a.type !== 'photo');

export function attrsFor(kind) {
  const order = k => { const i = ORDER.indexOf(k); return i < 0 ? ORDER.length : i; };
  return app.state.attrs.filter(a => fits(a, kind)).sort((a, b) => order(a.key) - order(b.key));
}

// Values compare equal regardless of list or key order.
function norm(v) {
  if (Array.isArray(v)) return [...v].sort();
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).sort(([a], [b]) => a < b ? -1 : 1));
  return v ?? null;
}
const same = (a, b) => JSON.stringify(norm(a)) === JSON.stringify(norm(b));
const changed = el => el.dispatchEvent(new Event('input', { bubbles: true }));

// ---------- controls ----------
// Each control's root carries data-attr and data-type and a getValue().

let uid = 0;

function textControl(a, h, value) {
  const attrs = { id: `f${++uid}`, 'data-attr': a.key, 'data-type': a.type, maxlength: a.max_len || null,
    placeholder: h.placeholder, autocomplete: 'off', spellcheck: h.multiline ? null : 'false' };
  const input = h.multiline || a.max_len >= 1000
    ? el('textarea', { ...attrs, rows: 3 }, value ?? '')
    : el('input', { ...attrs, type: h.type ?? 'text', inputmode: h.inputmode, value: value ?? '' });
  if (input.tagName === 'TEXTAREA') {
    const grow = () => { input.style.height = 'auto'; input.style.height = `${input.scrollHeight + 2}px`; };
    input.addEventListener('input', grow);
    requestAnimationFrame(grow);
  }
  input.getValue = () => input.value.trim() || null;
  input.validate = () => a.max_len && input.value.length > a.max_len ? `At most ${a.max_len} characters` : '';
  return input;
}

function numberControl(a, h, value, aria) {
  const input = el('input', { id: `f${++uid}`, type: 'number', 'data-attr': a.key, 'data-type': a.type,
    inputmode: a.type === 'int' ? 'numeric' : 'decimal', min: a.min, max: a.max, step: a.type === 'int' ? 1 : 'any',
    value: value ?? '', 'aria-label': aria, placeholder: h.placeholder ?? (ROWS[h.row]?.range ? h.sub : null) });
  input.getValue = () => input.value.trim() === '' ? null : Number(input.value);
  input.validate = () => {
    if (input.validity.badInput) return 'Enter a number';
    const v = input.getValue();
    if (v == null) return '';
    if (a.type === 'int' && !Number.isInteger(v)) return 'Enter a whole number';
    if ((a.min != null && v < a.min) || (a.max != null && v > a.max)) return `${labelOf(a.key)}: ${a.min} to ${a.max}${h.unit ? ` ${h.unit}` : ''}`;
    return '';
  };
  return h.unit ? el('span', { class: 'unit-in' }, input, el('span', { class: 'unit', 'aria-hidden': 'true' }, h.unit)) : input;
}

// Segmented one-of control; tapping the chosen option again clears it ("not known").
function choiceControl(a, options, value, aria) {
  let cur = value ?? null;
  const root = el('div', { class: 'seg', role: 'radiogroup', 'aria-label': aria, 'data-attr': a.key, 'data-type': a.type });
  const btns = options.map(([v, label]) => el('button', { type: 'button', role: 'radio', 'data-v': String(v),
    onclick: () => { cur = cur === v ? null : v; sync(); changed(root); } }, label));
  const sync = () => btns.forEach((b, i) => b.setAttribute('aria-checked', String(options[i][0] === cur)));
  root.append(...btns);
  sync();
  root.getValue = () => cur;
  return root;
}

// One of many: a plain select, with an empty "not known" choice.
function selectControl(a, value, aria) {
  const s = el('select', { id: `f${++uid}`, 'data-attr': a.key, 'data-type': a.type, 'aria-label': aria },
    el('option', { value: '' }, '–'), a.values.map(v => el('option', { value: v, selected: value === v }, valueLabel(a.key, v))));
  s.getValue = () => s.value || null;
  return s;
}

// A currency: an ISO 4217 code, upper case (what the API's "currency" type
// takes). A select of the codes the browser knows, common ones first, with an
// empty "not known" choice; a stored code it doesn't know is kept as an option.
// Without Intl.supportedValuesOf, a three-letter text input.
const COMMON_CURRENCIES = ['EUR', 'DKK', 'NOK', 'SEK', 'GBP', 'USD', 'CHF', 'PLN', 'ISK', 'TRY'];
const isCurrency = v => /^[A-Z]{3}$/.test(v);
let currencyNames;
function currencyName(code) {
  try { currencyNames ??= new Intl.DisplayNames(undefined, { type: 'currency' }); return currencyNames.of(code); }
  catch { return null; }
}
function currencyControl(a, value, aria) {
  let all = [];
  try { all = Intl.supportedValuesOf('currency'); } catch { /* old browser */ }
  if (!all.length) {
    const input = el('input', { id: `f${++uid}`, 'data-attr': a.key, 'data-type': a.type, 'aria-label': aria, value: value ?? '',
      maxlength: 3, autocomplete: 'off', spellcheck: 'false', autocapitalize: 'characters', placeholder: 'e.g. NOK', class: 'cur-in' });
    input.addEventListener('input', () => { input.value = input.value.toUpperCase(); });
    input.getValue = () => input.value.trim() || null;
    input.validate = () => { const v = input.getValue(); return v && !isCurrency(v) ? 'A three-letter currency code, like NOK' : ''; };
    return input;
  }
  const opt = c => el('option', { value: c, selected: value === c }, `${c}${currencyName(c) && currencyName(c) !== c ? ` · ${currencyName(c)}` : ''}`);
  const common = COMMON_CURRENCIES.filter(c => all.includes(c));
  const rest = all.filter(c => !common.includes(c));
  if (value && !all.includes(value)) rest.unshift(value);
  const s = el('select', { id: `f${++uid}`, 'data-attr': a.key, 'data-type': a.type, 'aria-label': aria },
    el('option', { value: '' }, '–'),
    el('optgroup', { label: 'Common' }, common.map(opt)),
    el('optgroup', { label: 'All currencies' }, rest.map(opt)));
  s.getValue = () => s.value || null;
  s.validate = () => s.value && !isCurrency(s.value) ? 'A three-letter currency code, like NOK' : '';
  return s;
}

// A bool as a chip: not known → yes → no → not known.
function boolChip(a, h, value) {
  let cur = value ?? null;
  const label = h.label ?? humanize(a.key);
  const b = el('button', { type: 'button', class: 'tchip', 'data-attr': a.key, 'data-type': a.type,
    onclick: () => { cur = cur === null ? true : cur === true ? false : null; sync(); changed(b); } });
  const sync = () => {
    const st = cur === true ? 'yes' : cur === false ? 'no' : '';
    b.dataset.state = st;
    b.replaceChildren(icon(st === 'yes' ? 'check' : st === 'no' ? 'x' : 'plus'), st === 'no' ? (h.no ?? `No ${label.toLowerCase()}`) : label);
    b.setAttribute('aria-label', `${label}: ${st || 'not known'}`);
    b.title = st === 'yes' ? 'Tap for no' : st === 'no' ? 'Tap for not known' : 'Tap for yes';
  };
  sync();
  b.getValue = () => cur;
  return b;
}

function multiControl(a, value, aria) {
  const root = el('div', { class: 'checks', role: 'group', 'aria-label': aria, 'data-attr': a.key, 'data-type': a.type },
    a.values.map(v => el('label', {},
      el('input', { type: 'checkbox', value: v, checked: Array.isArray(value) && value.includes(v) }),
      icon('check', { size: 14 }), valueLabel(a.key, v))));
  root.getValue = () => {
    const vals = [...root.querySelectorAll('input:checked')].map(i => i.value);
    return vals.length ? vals : null;
  };
  return root;
}

function windControl(a, value) {
  let grades = { ...(value ?? {}) };
  const cycle = [...(a.values ?? []), undefined];
  const root = el('div', { class: 'wind-edit', 'data-attr': a.key, 'data-type': a.type });
  const draw = () => {
    const svg = roseSvg(a, grades, {
      size: 168,
      onSector: d => {
        const i = cycle.indexOf(grades[d]);
        const next = cycle[(i + 1) % cycle.length];
        if (next === undefined) delete grades[d]; else grades[d] = next;
        draw();
        root.querySelector(`[data-sector="${d}"]`)?.focus();
        changed(root);
      },
    });
    const clear = el('button', { type: 'button', class: 'ghost small', disabled: !Object.keys(grades).length,
      onclick: () => { grades = {}; draw(); changed(root); } }, 'Clear');
    root.replaceChildren(svg, el('div', { class: 'wind-side' }, roseLegend(a, null, true),
      el('p', { class: 'muted hint' }, 'Tap a direction (where the wind comes from) to grade it; tap again for the next grade.'), clear));
  };
  draw();
  root.getValue = () => Object.keys(grades).length ? { ...grades } : null;
  return root;
}

// ---------- wind rose (shared by the form and the details) ----------

const SVG = 'http://www.w3.org/2000/svg';
function svgEl(tag, attrs = {}, ...kids) {
  const n = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  n.append(...kids);
  return n;
}

// A hatch for themes that fill a grade with it (Night's "none"), defined once
// for the whole page: url(#rose-hatch) in CSS.
function ensureHatch() {
  if (document.getElementById('rose-hatch')) return;
  const rect = (w, cls) => svgEl('rect', { width: w, height: 3, class: cls });
  document.body.append(svgEl('svg', { width: 0, height: 0, 'aria-hidden': 'true', style: 'position:absolute' },
    svgEl('defs', {}, svgEl('pattern', { id: 'rose-hatch', width: 3, height: 3, patternUnits: 'userSpaceOnUse', patternTransform: 'rotate(45)' },
      rect(3, 'hatch-bg'), rect(1.1, 'hatch-fg')))));
}

function roseSvg(a, grades, { size = 120, onSector } = {}) {
  ensureHatch();
  const sectors = a.sectors ?? ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  const step = 360 / sectors.length, R = 44, r = 13, gap = 1.6;
  const pt = (rad, deg) => { const t = (deg - 90) * Math.PI / 180; return `${(rad * Math.cos(t)).toFixed(2)} ${(rad * Math.sin(t)).toFixed(2)}`; };
  const desc = Object.entries(grades).map(([d, g]) => `${d} ${g}`).join(', ');
  const svg = svgEl('svg', { viewBox: '-60 -60 120 120', width: size, height: size, class: `rose${onSector ? ' editable' : ''}`,
    role: onSector ? 'group' : 'img', 'aria-label': `Shelter by wind direction: ${desc || 'not known'}` });
  sectors.forEach((d, i) => {
    const a0 = i * step - step / 2 + gap, a1 = i * step + step / 2 - gap;
    const g = grades[d];
    const gi = (a.values ?? []).indexOf(g);
    const path = svgEl('path', {
      d: `M${pt(r, a0)} L${pt(R, a0)} A${R} ${R} 0 0 1 ${pt(R, a1)} L${pt(r, a1)} A${r} ${r} 0 0 0 ${pt(r, a0)} Z`,
      class: `sector ${gi >= 0 ? `grade-${gi}` : 'unset'}`, 'data-sector': d },
    svgEl('title', {}, `${d}: ${g ?? 'not known'}`));
    if (onSector) {
      path.setAttribute('tabindex', '0');
      path.setAttribute('role', 'button');
      path.setAttribute('aria-label', `${d}: ${g ?? 'not known'}`);
      path.addEventListener('click', () => onSector(d));
      path.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSector(d); } });
    }
    svg.append(path);
    const [x, y] = pt(53, i * step).split(' ');
    svg.append(svgEl('text', { x, y: Number(y) + 3, 'text-anchor': 'middle', class: d.length === 1 ? 'cardinal' : '' }, d));
  });
  return svg;
}

// The grades (only those in `only`, if given), and "Not known" if `unset`.
function roseLegend(a, only, unset) {
  return el('ul', { class: 'rose-legend' }, (a.values ?? []).map((g, i) => (!only || only.has(g)) &&
    el('li', {}, el('span', { class: `sw grade-${i}` }), cap(g))),
  unset && el('li', {}, el('span', { class: 'sw unset' }), 'Not known'));
}

// ---------- form layout ----------

// The sections for a kind: [{sec, items}], items being
// {key} | {row, keys} | {chips: keys}, in display order.
function layout(kind) {
  const bySec = new Map(SECTIONS.map(s => [s.id, []]));
  for (const a of formAttrsFor(kind)) {
    if (sectionOf(a.key) === 'main') continue;
    const items = bySec.get(sectionOf(a.key));
    const h = HINTS[a.key];
    if (h?.row) {
      const it = items.find(i => i.row === h.row);
      it ? it.keys.push(a.key) : items.push({ row: h.row, keys: [a.key] });
    } else if (h?.chip && a.type === 'bool') {
      const it = items.find(i => i.chips);
      it ? it.chips.push(a.key) : items.push({ chips: [a.key] });
    } else items.push({ key: a.key });
  }
  for (const items of bySec.values())
    items.forEach((it, i) => { if (it.row && it.keys.length === 1) items[i] = { key: it.keys[0] }; });
  return SECTIONS.map(sec => ({ sec, items: bySec.get(sec.id) })).filter(s => s.items.length);
}

const itemKeys = it => it.key ? [it.key] : it.keys ?? it.chips;

// One form for both creating (f = null) and editing.
export function placeForm({ f = null, latlng = null }) {
  const { state, btn, kindLabel } = app;
  const p = f?.properties;
  const isCore = p?.source === 'core';
  const isNew = !f;
  const orig = p?.attrs ?? {};
  const byKey = Object.fromEntries(state.attrs.map(a => [a.key, a]));
  let kind = p?.kind ?? (state.kindBy.anchorage ? 'anchorage' : state.kinds[0]?.name);
  // Don't pre-fill the OSM name into our data: only send a name the user typed.
  const ownName = isCore && p.sources?.name === 'core' ? p.name : '';
  const pos = latlng ?? (f && isCore && p.sources?.geometry === 'core'
    ? { lat: f.geometry.coordinates[1], lng: f.geometry.coordinates[0] } : null);

  // --- kind ---
  const kindInput = el('input', { type: 'hidden', name: 'kind', value: kind });
  const kindField = kindPicker(kind, k => { kind = k; kindInput.value = k; renderAttrs(); update(); });

  // --- name ---
  const name = el('input', { id: 'pf-name', name: 'name', maxlength: 200, value: ownName ?? '', autocomplete: 'off',
    placeholder: p?.sources?.name === 'osm' ? `${p.name} (from OSM)` : 'Name, if it has one' });

  // --- position ---
  const lat = el('input', { name: 'lat', type: 'number', step: 'any', min: -90, max: 90, inputmode: 'decimal',
    value: pos?.lat?.toFixed(6) ?? '', placeholder: p?.osm ? 'from OSM' : '' });
  const lon = el('input', { name: 'lon', type: 'number', step: 'any', min: -180, max: 180, inputmode: 'decimal',
    value: pos?.lng?.toFixed(6) ?? '', placeholder: p?.osm ? 'from OSM' : '' });
  const coordText = el('span', { class: 'pf-coords' });
  const showCoords = () => {
    const ok = lat.value !== '' && lon.value !== '';
    coordText.replaceChildren(ok ? `${Number(lat.value).toFixed(5)}, ${Number(lon.value).toFixed(5)}`
      : el('span', { class: 'muted' }, p?.osm ? 'From OSM' : 'Not set'));
  };
  const setPos = ll => { lat.value = ll.lat.toFixed(6); lon.value = ll.lng.toFixed(6); showCoords(); update(); };
  const syncPin = () => {
    showCoords(); update();
  };
  lat.addEventListener('change', syncPin);
  lon.addEventListener('change', syncPin);
  const latlon = el('div', { class: 'row pf-latlon', hidden: true },
    el('label', {}, el('span', {}, 'Latitude'), lat), el('label', {}, el('span', {}, 'Longitude'), lon));
  const coordBtn = btn('pencil', 'Edit', { class: 'ghost small', 'aria-expanded': 'false', onclick: () => {
    latlon.hidden = !latlon.hidden;
    coordBtn.setAttribute('aria-expanded', String(!latlon.hidden));
    if (!latlon.hidden) lat.focus();
  } });
  const position = el('div', { class: 'pf-pos' },
    el('div', { class: 'pf-pos-line' }, icon('map-pin'), coordText, coordBtn),
    el('div', { class: 'pf-pos-btns' },
      app.canPick && btn('map-pin-plus', 'Pick on map', { class: 'small', onclick: () =>
        app.pickPosition(setPos, 'Tap the chart to set the position') }),
      app.canMap && btn('crosshair', 'Map center', { class: 'small', title: 'Use the middle of the visible chart', onclick: () =>
        app.mapCenter().then(ll => ll && setPos(ll)) })),
    latlon);
  showCoords();

  // --- details ---
  const attrBox = el('div', { class: 'pf-sections' });
  const mainSlot = el('div', { class: 'pf-main-attrs' });
  const opened = new Set(); // sections the user opened with "+"
  let fields = new Map();   // attr key -> control root

  const valueOf = key => fields.has(key) ? fields.get(key).getValue() : null;
  // A field with a `when` applies while its controlling attribute has that
  // value (a controller that doesn't apply itself counts as empty). A stored
  // value stays visible as long as the controller is as it was, so nothing
  // already there is hidden (or removed) behind the user's back.
  const applies = key => {
    const ctls = Object.entries(hint(key).when ?? {}).filter(([ctl]) => fields.has(ctl));
    if (!ctls.length) return true;
    const val = ctl => applies(ctl) ? valueOf(ctl) : null;
    return ctls.some(([ctl, want]) => meets(val(ctl), want))
      || (orig[key] != null && ctls.every(([ctl]) => same(val(ctl), orig[ctl])));
  };

  const renderAttrs = () => {
    const entered = {};
    for (const [k, n] of fields) entered[k] = n.getValue();
    const current = { ...orig, ...entered };
    fields = new Map();
    // Fields of the top block (description), right under Name.
    mainSlot.replaceChildren(...formAttrsFor(kind).filter(a => sectionOf(a.key) === 'main').map(a => itemNode({ key: a.key }, current, false)));
    const secs = layout(kind);
    const hasValue = s => s.items.some(it => itemKeys(it).some(k => current[k] != null));
    const isPrimary = s => s.sec.primary === '*' || s.sec.primary.includes(groupOf(kind));
    const anyPrimary = secs.some(s => isPrimary(s) && s.sec.id !== 'more');
    const open = s => isPrimary(s) || opened.has(s.sec.id) || hasValue(s) || !anyPrimary;
    const nodes = [], adds = [];
    for (const s of secs) {
      const node = sectionNode(s, current);
      nodes.push(node);
      if (!open(s)) {
        node.hidden = true;
        adds.push(btn('plus', s.sec.title(kind), { class: 'pf-add', onclick: ev => {
          opened.add(s.sec.id);
          node.hidden = false;
          ev.currentTarget.remove();
          if (!addRow.querySelector('button')) addRow.remove();
          node.querySelector('input, textarea, button')?.focus({ preventScroll: true });
          node.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        } }));
      }
    }
    const addRow = el('div', { class: 'pf-adds' }, el('span', { class: 'muted' }, 'Add'), adds);
    attrBox.replaceChildren(...nodes, ...(adds.length ? [addRow] : []));
    applyWhen();
  };

  function sectionNode({ sec, items }, current) {
    return el('section', { class: 'pf-sec', 'data-section': sec.id },
      el('h3', {}, sec.title(kind)),
      items.map(it => itemNode(it, current, items.length === 1 && it.key && labelOf(it.key) === sec.title(kind))));
  }

  function itemNode(it, current, bare) {
    if (it.chips) {
      const chips = it.chips.map(k => { const c = boolChip(byKey[k], hint(k), current[k]); fields.set(k, c); return c; });
      return el('div', { class: 'f' }, el('div', { class: 'tchips' }, chips),
        el('p', { class: 'muted hint' }, 'Tap once for yes, twice for no.'));
    }
    if (it.row) {
      const row = ROWS[it.row];
      const parts = it.keys.map(k => {
        const h = hint(k);
        const c = control(byKey[k], h, current[k], labelOf(k));
        return el('label', { class: 'sub', 'data-for': k, 'data-when': h.when ? 'y' : null },
          !row.range && el('span', { class: 'sub-label' }, h.sub ?? humanize(k)), c);
      });
      const joined = row.range && parts.length === 2 ? [parts[0], el('span', { class: 'to', 'aria-hidden': 'true' }, '–'), parts[1]] : parts;
      return el('div', { class: 'f', 'data-row': it.row },
        el('span', { class: 'f-label' }, row.label),
        el('div', { class: `f-row${row.range ? ' range' : ''}` }, joined),
        el('p', { class: 'f-msg', hidden: true }));
    }
    const a = byKey[it.key], h = hint(it.key), label = labelOf(it.key);
    const c = control(a, h, current[it.key], label);
    const id = c.id || c.querySelector?.('input')?.id;
    return el('div', { class: `f${h.narrow ? ' narrow' : ''}`, 'data-for': it.key, 'data-when': h.when ? 'y' : null },
      el(c.matches?.('input, textarea, select, .unit-in') ? 'label' : 'span', { class: `f-label${bare ? ' sr-only' : ''}`, for: id }, label),
      c, el('p', { class: 'f-msg', hidden: true }));
  }

  function control(a, h, value, aria) {
    let c;
    switch (a.type) {
      case 'bool': c = h.chip ? boolChip(a, h, value)
        : choiceControl(a, [[false, h.choice?.[0] ?? 'No'], [true, h.choice?.[1] ?? 'Yes']], value, aria); break;
      case 'enum': c = a.values.length > 5 ? selectControl(a, value, aria)
        : choiceControl(a, a.values.map(v => [v, valueLabel(a.key, v)]), value, aria); break;
      case 'enum_list': c = multiControl(a, value, aria); break;
      case 'wind_grade': c = windControl(a, value); break;
      case 'currency': c = currencyControl(a, value, aria); break;
      case 'int': case 'number': c = numberControl(a, h, value, aria); break;
      default: c = textControl(a, h, value);
    }
    const root = c.dataset?.attr ? c : c.querySelector('[data-attr]');
    fields.set(a.key, root);
    return c;
  }

  function applyWhen() {
    for (const n of attrBox.querySelectorAll('[data-when]')) n.hidden = !applies(n.dataset.for);
    for (const r of attrBox.querySelectorAll('[data-row]')) r.hidden = !r.querySelector('.sub:not([hidden])');
  }

  // Inline messages: a field's own range and length, and min ≤ max in a range.
  // A price needs no currency: without one, readers assume the local one.
  function validate(show, final = false) {
    let first = null;
    for (const f of [...mainSlot.querySelectorAll('.f'), ...attrBox.querySelectorAll('.f')]) {
      const msgs = [...f.querySelectorAll('[data-attr]')].map(n => n.validate?.() ?? '').filter(Boolean);
      if (f.dataset.row === 'depth' && !msgs.length) {
        const lo = valueOf('depth_min_m'), hi = valueOf('depth_max_m');
        if (lo != null && hi != null && lo > hi) msgs.push('The least depth is more than the greatest');
      }
      const msg = f.querySelector(':scope > .f-msg');
      const bad = msgs.length > 0;
      if (show || !bad) {
        f.classList.toggle('invalid', bad);
        if (msg) { msg.hidden = !bad; msg.textContent = msgs[0] ?? ''; }
      }
      if (bad && !first) first = f;
    }
    return first;
  }

  kindField.addEventListener('input', e => e.stopPropagation());
  for (const box of [mainSlot, attrBox]) {
    box.addEventListener('input', () => { applyWhen(); validate(false); update(); });
    box.addEventListener('change', () => { validate(true); });
    box.addEventListener('focusout', () => validate(true));
  }
  name.addEventListener('input', () => update());

  // --- what would be sent ---
  function build() {
    const set = {}, attrs = {}, labels = [];
    for (const [k, n] of fields) {
      const v = applies(k) ? n.getValue() : null;
      if (!same(v, orig[k])) { attrs[k] = v; labels.push(labelOf(k)); }
    }
    // On a kind change the API checks every attribute against the new kind,
    // so the ones that don't fit it (or that it doesn't know) are removed.
    // Otherwise they are left alone: only changed attributes are checked.
    if (p && kind !== p.kind) {
      const allowed = new Set(attrsFor(kind).map(a => a.key));
      for (const k of Object.keys(orig)) if (!allowed.has(k)) { attrs[k] = null; labels.push(`${labelOf(k)} (removed)`); }
    }
    if (Object.keys(attrs).length) set.attrs = isCore || isNew ? attrs : Object.fromEntries(Object.entries(attrs).filter(([, v]) => v !== null));

    const nm = name.value.trim();
    if (!f || !isCore) { if (nm) set.name = nm; }
    else if (nm !== (ownName ?? '')) set.name = nm || null;
    if ('name' in set) labels.unshift('Name');

    const hasPos = lat.value !== '' && lon.value !== '';
    const newGeom = hasPos ? { lat: Number(lat.value), lon: Number(lon.value) } : null;
    if (!f || !isCore) { if (newGeom) set.geom = newGeom; }
    else if (JSON.stringify(newGeom) !== JSON.stringify(pos ? { lat: Number(pos.lat.toFixed(6)), lon: Number(pos.lng.toFixed(6)) } : null)) set.geom = newGeom;
    if (f && 'geom' in set) labels.unshift('Position');

    if (!f || !isCore || kind !== p.kind) set.kind = kind;
    if (p && kind !== p.kind) labels.unshift('Kind');
    return { set, labels };
  }

  // --- footer ---
  const submitLabel = el('span', {}, f ? 'Save' : 'Create');
  const submit = el('button', { class: 'primary', type: 'submit' }, icon('check'), submitLabel);
  const summary = el('span', { class: 'pf-summary' });
  function update() {
    if (!isCore) return;
    const { labels } = build();
    submit.disabled = !labels.length;
    summary.textContent = labels.length ? `${labels.length} change${labels.length > 1 ? 's' : ''}: ${labels.join(', ')}` : 'No changes yet';
    summary.title = summary.textContent;
  }

  const title = isNew ? 'New place' : isCore ? `Edit ${p.name ?? kindLabel(p.kind)}` : `Add info to OSM place ${p.name ?? ''}`;
  const note = f && !isCore
    ? el('p', { class: 'muted small-print' }, 'This creates a mivport place linked to the OSM element. Name and position keep coming from OSM unless you fill them in.')
    : null;

  const form = el('form', { class: 'pf', novalidate: true, onsubmit: app.onSubmit(() => submitPlace()),
    onkeydown: e => { if (e.key === 'Enter' && e.target.matches('input:not([type=submit])')) e.preventDefault(); } },
    kindInput,
    el('section', { class: 'pf-sec pf-main' },
      el('div', { class: 'f' }, el('span', { class: 'f-label' }, 'Kind'), kindField),
      el('div', { class: 'f' }, el('label', { class: 'f-label', for: 'pf-name' }, 'Name'), name),
      mainSlot,
      el('div', { class: 'f' }, el('span', { class: 'f-label' }, 'Position'), position)),
    attrBox,
    el('div', { class: 'pf-foot' }, summary,
      el('button', { type: 'button', onclick: () => f ? app.openPlace(p.id) : app.closePanel() }, 'Cancel'),
      submit));

  renderAttrs();
  app.showPanel(el('h2', {}, title), note, form);
  update();

  async function submitPlace() {
    const bad = validate(true, true);
    if (bad) {
      bad.closest('.pf-sec').hidden = false;
      bad.scrollIntoView({ block: 'center', behavior: 'smooth' });
      throw new Error('Check the marked field');
    }
    const { set, labels } = build();
    let res;
    submitLabel.textContent = f ? 'Saving…' : 'Creating…';
    try {
      if (!f) {
        if (!set.geom) throw new Error('Pick a position on the map');
        res = await app.submitEdit({ op: 'create', set });
      } else if (!isCore) {
        set.osm = { type: p.osm.type, id: p.osm.id };
        res = await app.submitEdit({ op: 'create', set });
      } else {
        if (!labels.length) { app.toast('Nothing changed'); return; }
        res = await app.submitEdit({ op: 'modify', place_id: p.id, base_rev: p.rev, set });
      }
    } finally { submitLabel.textContent = f ? 'Save' : 'Create'; }
    app.afterEdit(res, { summary: f && isCore ? labels.join(', ') : null, placeId: p?.id ?? null });
  }
}

// Kind: the current one as a button; it opens a searchable list of kinds by group.
function kindPicker(selected, onPick) {
  const { state, kindIco, kindLabel } = app;
  const cur = el('button', { type: 'button', class: 'kind-btn', 'aria-expanded': 'false', 'aria-haspopup': 'listbox' });
  const search = el('input', { type: 'search', class: 'kind-search', placeholder: 'Search kinds', 'aria-label': 'Search kinds', autocomplete: 'off' });
  const opts = [];
  const groups = {};
  for (const k of state.kinds) (groups[k.group] ??= []).push(k);
  const list = el('div', { class: 'kind-list', role: 'listbox', 'aria-label': 'Kinds' },
    Object.entries(groups).map(([g, ks]) => el('div', { class: 'kind-grp' },
      el('div', { class: 'kind-grp-h' }, GROUP_LABELS[g] ?? g),
      el('div', { class: 'kind-opts' }, ks.map(k => {
        const b = el('button', { type: 'button', role: 'option', class: 'kind-opt', 'data-kind': k.name, onclick: () => pick(k.name) },
          kindIco(k.name), k.label);
        opts.push([k, b]);
        return b;
      })))));
  const pop = el('div', { class: 'kind-pop', hidden: true }, search, list);
  const render = () => {
    cur.replaceChildren(kindIco(selected, 'md'),
      el('span', { class: 'kind-btn-txt' }, el('strong', {}, kindLabel(selected)), el('small', {}, GROUP_LABELS[groupOf(selected)] ?? '')),
      el('span', { class: 'kind-change' }, 'Change', icon('chevron-down')));
    for (const [k, b] of opts) b.setAttribute('aria-selected', String(k.name === selected));
  };
  const filter = () => {
    const q = fold(search.value.trim());
    for (const [k, b] of opts) b.hidden = q && !fold(`${k.label} ${k.name} ${GROUP_LABELS[k.group] ?? ''}`).includes(q);
    for (const g of list.children) g.hidden = !g.querySelector('.kind-opt:not([hidden])');
  };
  const toggle = open => {
    pop.hidden = !open;
    cur.setAttribute('aria-expanded', String(open));
    if (open) { search.value = ''; filter(); search.focus(); }
  };
  const pick = name => {
    const was = selected;
    selected = name;
    render();
    toggle(false);
    cur.focus();
    if (name !== was) onPick(name);
  };
  cur.addEventListener('click', () => toggle(pop.hidden));
  search.addEventListener('input', filter);
  search.addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); const b = opts.find(([, b]) => !b.hidden); if (b) pick(b[0].name); }
    if (e.key === 'Escape') { e.preventDefault(); toggle(false); cur.focus(); }
  });
  render();
  return el('div', { class: 'kind-field' }, cur, pop);
}

// ---------- the details in the place panel ----------

function linkTo(href, text) {
  return el('a', { href, target: href.startsWith('http') ? '_blank' : null, rel: 'noopener' }, text);
}

// One value as text (or a node) for the details.
function fmt(a, key, v) {
  if (typeof v === 'boolean') return v ? 'Yes' : 'No';
  if (Array.isArray(v)) return v.map(x => valueLabel(key, x)).join(', ');
  if (v && typeof v === 'object') return JSON.stringify(v);
  if (a?.type === 'enum') return valueLabel(key, v);
  const u = hint(key).unit;
  return u && typeof v === 'number' ? `${v} ${u}` : String(v);
}

// The place's attributes, grouped like the form; empty and inapplicable ones left out.
export function placeDetails(p) {
  const byKey = Object.fromEntries(app.state.attrs.map(a => [a.key, a]));
  // Our own values win; OSM fills the gaps, but only with keys the API also
  // takes as edits (those in /v1/attrs).
  const own = p.attrs ?? {};
  const fromOsm = Object.keys(p.osm?.attrs ?? {}).filter(k => byKey[k] && own[k] == null);
  const attrs = { ...Object.fromEntries(fromOsm.map(k => [k, p.osm.attrs[k]])), ...own };
  const keys = Object.keys(attrs).filter(k => byKey[k]?.type !== 'photo'); // shown as the banner
  if (!keys.length) return el('p', { class: 'muted' }, 'No details yet.');
  const has = k => attrs[k] != null;
  // Hidden when its controller says it doesn't apply (no price for a free place).
  const applies = k => { const w = Object.entries(hint(k).when ?? {}).filter(([c]) => has(c)); return !w.length || w.some(([c, want]) => meets(attrs[c], want)); };
  const order = k => { const i = ORDER.indexOf(k); return i < 0 ? ORDER.length : i; };
  const sorted = keys.filter(k => has(k) && applies(k)).sort((a, b) => order(a) - order(b) || (a < b ? -1 : 1));

  const out = [];
  if (has('description')) out.push(el('p', { class: 'pd-desc' }, attrs.description));
  for (const sec of SECTIONS) {
    const mine = sorted.filter(k => sectionOf(k) === sec.id);
    if (!mine.length) continue;
    const rows = [], chips = [], extra = [];
    const done = new Set();
    for (const k of mine) {
      if (done.has(k)) continue;
      const h = hint(k), a = byKey[k];
      if (h.row) {
        const ks = mine.filter(x => hint(x).row === h.row);
        ks.forEach(x => done.add(x));
        rows.push(ks.length === 1 && h.row !== 'depth' && (h.row !== 'fuelprice' || k === 'currency')
          ? [labelOf(k), fmt(a, k, attrs[k])] : [ROWS[h.row].label, rowText(h.row, ks, attrs, p.attrs_set_at)]);
      } else if (h.chip && typeof attrs[k] === 'boolean') {
        chips.push(el('span', { class: `pd-chip${attrs[k] ? '' : ' no'}` }, icon(attrs[k] ? 'check' : 'x', { size: 13 }),
          attrs[k] ? h.label : h.no ?? `No ${h.label.toLowerCase()}`));
      } else if (k === 'fee') {
        rows.push(['Fee', attrs.fee ? 'Paid' : 'Free']);
      } else if (a?.type === 'wind_grade' && typeof attrs[k] === 'object') {
        const used = new Set(Object.values(attrs[k]));
        const unset = used.size && Object.keys(attrs[k]).length < (a.sectors?.length ?? 8);
        extra.push(el('div', { class: 'pd-rose' }, roseSvg(a, attrs[k], { size: 128 }),
          el('div', {}, el('div', { class: 'pd-rose-h' }, labelOf(k)), roseLegend(a, used, unset))));
      } else if (k === 'website') {
        const href = /^https?:\/\//i.test(attrs[k]) ? attrs[k] : `https://${attrs[k]}`;
        rows.push([labelOf(k), linkTo(href, String(attrs[k]).replace(/^https?:\/\//i, '').replace(/\/$/, ''))]);
      } else if (k === 'phone') rows.push([labelOf(k), linkTo(`tel:${String(attrs[k]).replace(/\s+/g, '')}`, attrs[k])]);
      else if (k === 'vhf') rows.push(['VHF', `Channel ${attrs[k]}`]);
      else rows.push([labelOf(k), fmt(a, k, attrs[k])]);
    }
    out.push(el('section', { class: 'pd-sec' },
      el('h4', {}, sec.title(p.kind)),
      chips.length > 0 && el('div', { class: 'pd-chips' }, chips),
      rows.length > 0 && el('dl', { class: 'kv' }, rows.flatMap(([dt, dd]) => [el('dt', {}, dt), el('dd', {}, dd)])),
      extra));
  }
  if (sorted.some(k => fromOsm.includes(k)))
    out.push(el('p', { class: 'muted pd-osm' }, 'Some details from OpenStreetMap (© OpenStreetMap contributors, ODbL).'));
  return el('div', { class: 'pd' }, out);
}

// Prices per litre with when each was set (attrs_set_at), e.g.
// "Diesel 14.20 DKK  12 Nov". Prices go stale, so the date matters.
const priceFmt = new Intl.NumberFormat(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 3 });
function setDate(iso) {
  const d = new Date(iso);
  if (isNaN(d)) return null;
  const sameYear = d.getFullYear() === new Date().getFullYear();
  return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: sameYear ? undefined : 'numeric' });
}

function rowText(row, ks, attrs, setAt) {
  const v = k => attrs[k];
  if (row === 'depth') {
    const lo = v('depth_min_m'), hi = v('depth_max_m');
    if (lo != null && hi != null) return lo === hi ? `${lo} m` : `${lo}–${hi} m`;
    return lo != null ? `at least ${lo} m` : `up to ${hi} m`;
  }
  if (row === 'fuelprice') {
    const cur = v('currency');
    return el('span', { class: 'pd-prices' }, ks.filter(k => k !== 'currency').map(k => {
      const date = setAt?.[k] && setDate(setAt[k]);
      const n = typeof v(k) === 'number' ? priceFmt.format(v(k)) : v(k);
      return el('span', {}, `${hint(k).sub ?? humanize(k)} ${n}${cur ? ` ${cur}` : ''}`,
        date && el('span', { class: 'muted', title: `Price set ${new Date(setAt[k]).toLocaleString()}` }, ` · ${date}`));
    }));
  }
  return ks.map(k => `${hint(k).sub ?? humanize(k)} ${fmt(null, k, v(k))}`).join(' · ');
}
