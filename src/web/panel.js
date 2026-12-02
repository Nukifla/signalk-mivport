// SPDX-License-Identifier: GPL-2.0-only
// The mivport panel (keepAlive, in the host's drawer): Search · Kinds ·
// Offline · Account · Uploads. Search ports the dropdown of
// ../poi-testclient/app.js (renderResults, kindRows, nearestOf) over
// api/search-index; Kinds ports showKinds() but hides whole groups through the
// overlay's `hidden` runtime variable.

import {
  el, btn, iconBtn, empty, toast, guard, onSubmit, api, getJSON, state, loadKinds, loadStatus, kindLabel, kindIco,
  groupIco, groupOf, offlineNote, attribution, connect, bus, has, call, refreshOverlay, OVERLAY, PLACE_TOPIC, ask } from './common.js';
import { icon, GROUP_LABELS, GROUP_COLORS } from './icons.js';
import { createIndex, distanceHint, matchKinds, pluralLabel } from './search.js';

const GROUPS = Object.keys(GROUP_COLORS);
const TABS = [['search', 'Search'], ['kinds', 'Kinds'], ['offline', 'Offline'], ['account', 'Account'], ['uploads', 'Uploads']];

let tab = 'search';
let hidden = [];          // hidden groups (state.set, extension scope)
let index = null, indexSeq = null, indexLoading = null;
let center = null;        // {lat, lng} of the chart view
let statusTimer = null;

const root = document.getElementById('root');
const tabsBar = el('div', { class: 'tabs', role: 'tablist' });
const body = el('div', { class: 'page' });

// ---------- start ----------

(async () => {
  await connect();
  root.replaceChildren(tabsBar, body);
  const c = bus();
  if (c) {
    const v = await call('state.get', { keys: ['hidden', 'panelTab'], scope: 'extension' });
    hidden = Array.isArray(v?.values?.hidden) ? v.values.hidden : [];
    if (TABS.some(([id]) => id === v?.values?.panelTab)) tab = v.values.panelTab;
    if (has('map')) {
      await c.subscribe(['map.view'], (_n, view) => setCenter(view));
      setCenter(await call('map.getView'));
    }
  }
  await Promise.all([loadKinds(), loadStatus().catch(() => null)]);
  renderTabs();
  show(tab);
  pollStatus();
})();

function setCenter(view) {
  if (Array.isArray(view?.center)) center = { lng: view.center[0], lat: view.center[1] };
}

function renderTabs() {
  const out = state.status?.outbox;
  const n = (out?.pending ?? 0) + (out?.failed ?? 0);
  tabsBar.replaceChildren(...TABS.map(([id, label]) => el('button', {
    type: 'button', role: 'tab', 'aria-selected': String(id === tab), onclick: () => show(id),
  }, label, id === 'uploads' && n ? el('span', { class: 'count' }, n) : null)));
}

function show(id) {
  tab = id;
  call('state.set', { values: { panelTab: id }, scope: 'extension' });
  renderTabs();
  ({ search: showSearch, kinds: showKinds, offline: showOffline, account: showAccount, uploads: showUploads })[id]();
}

// Status every 15 s (3 s while something runs); re-render what depends on it.
function pollStatus() {
  clearTimeout(statusTimer);
  const busy = () => state.status?.download?.state === 'running' || state.status?.account?.pendingDevice;
  statusTimer = setTimeout(async () => {
    const before = JSON.stringify(state.status);
    await loadStatus().catch(() => null);
    if (JSON.stringify(state.status) !== before) {
      renderTabs();
      if (tab === 'offline' || tab === 'account') show(tab);
    }
    pollStatus();
  }, busy() ? 3000 : 15000);
}

function page(...content) {
  const s = state.status;
  body.replaceChildren(...[s && !s.online ? offlineNote() : null, ...content.flat(), attribution()].filter(Boolean));
}

// ---------- search ----------

const searchInput = el('input', { type: 'search', placeholder: 'Search places, kinds (fuel, anchorage…)', 'aria-label': 'Search places', autocomplete: 'off' });
const results = el('ul', { class: 'search-results', role: 'listbox' });
let searchTimer;
searchInput.addEventListener('input', () => { clearTimeout(searchTimer); searchTimer = setTimeout(renderResults, 120); });
searchInput.addEventListener('keydown', e => {
  if (e.key === 'Enter') { e.preventDefault(); clearTimeout(searchTimer); renderResults().then(() => results.querySelector('button')?.click()); }
});

async function ensureIndex() {
  const seq = state.status?.changeSeq ?? 0;
  if (index && indexSeq === seq) return index;
  indexLoading ??= getJSON('search-index').then(recs => {
    index = createIndex(Array.isArray(recs) ? recs : recs?.places ?? [], state.kinds);
    indexSeq = seq;
    return index;
  }).finally(() => { indexLoading = null; });
  return indexLoading;
}

function showSearch() {
  page(el('label', { class: 'search-box' }, searchInput), results);
  searchInput.focus({ preventScroll: true });
  if (searchInput.value.trim()) renderResults();
  else ensureIndex().then(ix => { if (!searchInput.value.trim()) results.replaceChildren(
    el('li', { class: 'note' }, ix.size() ? `${ix.size().toLocaleString()} places on board. Nearest first from the chart centre.`
      : 'No places downloaded yet: see Offline.')); }).catch(() => {});
}

async function renderResults(kindRow = null) {
  const q = searchInput.value;
  if (!q.trim() && !kindRow) { results.replaceChildren(); return; }
  let ix;
  try { ix = await ensureIndex(); } catch (e) {
    results.replaceChildren(el('li', { class: 'none' }, `The place index could not be loaded: ${e.message}`));
    return;
  }
  if (q !== searchInput.value) return; // typed on meanwhile
  const rows = [];
  if (kindRow) {
    rows.push(...ix.ofKinds(new Set(kindRow.kinds), center, 30).map(h => ({ type: 'place', ...h, nearest: true })));
  } else {
    const kinds = matchKinds(q, state.kinds, g => GROUP_LABELS[g]).map(r => {
      const all = ix.kindCounts();
      return { type: 'kind', kinds: r.kinds, group: r.type === 'group' ? r.id : null,
        label: r.type === 'group' ? r.label : pluralLabel(r.label), total: r.kinds.reduce((n, k) => n + (all.get(k) ?? 0), 0) };
    });
    let places = ix.find(q, center);
    if (kinds.length) {
      const near = ix.ofKinds(new Set(kinds[0].kinds), center, 3);
      const covered = new Set(kinds.flatMap(r => r.kinds));
      places = [...near.map(h => ({ ...h, nearest: true })), ...places.filter(h => !h.viaKind && !covered.has(h.kind)).slice(0, 8)];
    }
    rows.push(...kinds, ...places.map(h => ({ type: 'place', ...h })));
  }
  results.replaceChildren(...rows.map(h => {
    if (h.type === 'kind') {
      return el('li', { class: 'kind-row' }, el('button', { type: 'button', onclick: () => renderResults(h) },
        h.group ? groupIco(h.group, 'md') : kindIco(h.kinds[0], 'md'),
        el('span', { class: 'two' }, el('span', { class: 'name' }, h.label), el('span', { class: 'sub' }, `${h.total.toLocaleString()} on board`)),
        el('span', { class: 'go' }, 'Nearest', icon('chevron-right'))));
    }
    const isHidden = hidden.includes(groupOf(h.kind));
    return el('li', {}, el('button', { type: 'button', onclick: () => openPlace(h), 'data-id': h.id },
      kindIco(h.kind),
      h.name ? el('span', { class: 'name' }, h.name) : el('span', { class: 'name muted' }, h.nearest ? kindLabel(h.kind) : '(no name)'),
      el('span', { class: 'meta' }, [h.name || !h.nearest ? kindLabel(h.kind) : null, h.dist != null ? distanceHint(h.dist, h.bearing) : null]
        .filter(Boolean).join(' · '), isHidden && el('span', { class: 'filtered', title: 'Its group is hidden under Kinds' }, ' · hidden'))));
  }));
  if (kindRow) results.prepend(el('li', { class: 'kind-row' }, el('button', { type: 'button', onclick: () => renderResults() },
    icon('chevron-left'), el('span', { class: 'name' }, kindRow.label))));
  if (!rows.length) results.append(el('li', { class: 'none' }, `No places match “${q.trim()}”`));
}

/** Centre the chart on a hit and show it in the place window. */
async function openPlace(h) {
  const target = { id: h.id };
  // The place window opens on the right: on a wide screen put the place
  // ~260 px left of centre (at zoom 14) so it stays in sight.
  const shift = has('windows') && screen.width >= 900 ? 260 * 360 / (256 * 2 ** 14) : 0;
  await call('map.center', { position: [h.lon + shift, h.lat], zoom: 14 });
  await openPlaceWindow(target, h.name ?? kindLabel(h.kind));
}

export async function openPlaceWindow(target, title) {
  if (!bus()) { location.href = `place.html?${new URLSearchParams(target)}`; return; }
  // A window it reuses (single) keeps its first params: it also hears the topic,
  // and reads lastPlace when the host has no windows and opens it as a panel.
  await call('state.set', { values: { lastPlace: target }, scope: 'extension' });
  if (has('windows')) {
    await call('ui.openWindow', {
      panel: 'place', params: target, title, single: true, restoreKey: 'place', userClose: 'close',
      geometry: { anchor: 'top-right', offset: { x: 72, y: 64 }, width: 460, height: 640, minWidth: 300, maxWidth: '95%', maxHeight: '92%' },
    });
  } else {
    await call('ui.openPanel', { panel: 'place' });
  }
  await call('events.publish', { topic: PLACE_TOPIC, params: target, scope: 'extension' });
}

// ---------- kinds ----------

function showKinds() {
  const groups = {};
  for (const k of state.kinds) (groups[k.group] ??= []).push(k);
  const order = [...GROUPS.filter(g => groups[g]), ...Object.keys(groups).filter(g => !GROUPS.includes(g))];
  const setHidden = async list => {
    hidden = list;
    await call('state.set', { values: { hidden }, scope: 'extension' });
    await call('overlay.setState', { overlayId: OVERLAY, values: { hidden } });
    showKinds();
  };
  page(
    el('h3', {}, 'Groups on the chart'),
    el('p', { class: 'muted' }, 'Zoomed out only the main kinds show: marinas from zoom 7, harbours 8, anchorages 9, moorings and customs 10, fuel 11, boat services 12–13, shops and facilities 12–14, harbour offices, toilets and showers 14.'),
    el('div', { class: 'actions' },
      btn('eye', 'All', { class: 'small', onclick: () => setHidden([]) }),
      btn('eye-off', 'None', { class: 'small', onclick: () => setHidden(order) })),
    order.map(g => el('div', { class: 'kind-group' },
      el('label', { class: 'toggle-row' },
        el('input', { type: 'checkbox', checked: !hidden.includes(g), onchange: e =>
          setHidden(e.target.checked ? hidden.filter(x => x !== g) : [...new Set([...hidden, g])]) }),
        el('span', { class: `swatch g-${g}` }), el('strong', {}, GROUP_LABELS[g] ?? g)),
      el('p', { class: 'muted small-print' }, groups[g].map(k => k.label).join(', ')))),
    !bus() && el('p', { class: 'muted' }, 'No plotter host: the choice is not applied.'));
}

// ---------- offline ----------

// Download areas: a country, or a box (the map view, or two picked corners).
// Above them, what is on board with its size, Update and Delete.
let countries = null, countriesError = null;
let candidate = null;     // {area, estimate?, error?} the area about to be downloaded
let corners = null;       // positions picked so far for "Pick two corners"
const countryInput = el('input', { type: 'search', list: 'mivport-countries', placeholder: 'Search a country…', 'aria-label': 'Country', autocomplete: 'off' });
const countryList = el('datalist', { id: 'mivport-countries' });
countryInput.addEventListener('change', () => {
  const v = countryInput.value.trim().toLowerCase();
  const c = (countries ?? []).find(c => c.name.toLowerCase() === v || c.iso.toLowerCase() === v);
  if (c) choose({ kind: 'country', iso: c.iso }, { id: `country-${c.iso.toLowerCase()}`, kind: 'country', iso: c.iso, name: c.name, bbox: c.bbox });
});

const mb = b => b == null ? '?' : b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : `${(b / 1e6).toFixed(b < 1e7 ? 1 : 0)} MB`;
const fmtDate = t => t ? new Date(t).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : 'never';
const fmtBbox = b => b.map(v => Number(v).toFixed(2)).join(', ');

async function choose(spec, area) {
  candidate = { spec, area };
  showOffline();
  const q = spec.kind === 'country' ? `iso=${encodeURIComponent(spec.iso)}` : `bbox=${spec.bbox.join(',')}`;
  try {
    const e = await getJSON(`estimate?${q}`);
    if (candidate?.spec !== spec) return;
    candidate = { spec, area: e.area ?? area, estimate: e };
  } catch (e) {
    if (candidate?.spec !== spec) return;
    candidate.error = e.status === 503 ? 'The size is known once online.' : e.message;
  }
  if (tab === 'offline') showOffline();
}

function chooseBox(b, how) {
  if (!Array.isArray(b) || b.length !== 4) return toast('The chart did not say what it shows', 'error');
  if (b[0] > b[2]) return toast('Areas across the 180° meridian are not supported: download each side', 'error');
  const bbox = [Math.max(-180, b[0]), Math.max(-90, b[1]), Math.min(180, b[2]), Math.min(90, b[3])];
  choose({ kind: 'box', bbox }, { kind: 'box', name: how, bbox });
}

async function useView() {
  const v = await call('map.getView');
  chooseBox(v?.bounds, 'Map view');
}

let pickSubscribed = false;
async function pickCorners() {
  const c = bus();
  if (!pickSubscribed) {
    pickSubscribed = true;
    await c.subscribe(['map.picked'], (_n, p) => {
      if (!corners) return;
      if (p?.cancelled) { corners = null; if (tab === 'offline') showOffline(); return; }
      const pos = p?.target?.position ?? p?.target?.featurePosition;
      if (!Array.isArray(pos)) return;
      corners.push(pos);
      if (corners.length < 2) { call('map.pick', { prompt: 'Tap the opposite corner of the area', targets: ['position'] }); showOffline(); return; }
      const [[x1, y1], [x2, y2]] = corners;
      corners = null;
      chooseBox([Math.min(x1, x2), Math.min(y1, y2), Math.max(x1, x2), Math.max(y1, y2)], 'Picked area');
    });
  }
  corners = [];
  showOffline();
  await call('map.pick', { prompt: 'Tap one corner of the area to download', targets: ['position'] });
}

async function showOffline() {
  const s = state.status ?? {};
  const d = s.download ?? {};
  const admin = !!s.isAdmin;
  const running = d.state === 'running';
  let st = null;
  try { st = await getJSON('storage'); } catch { /* shown as unknown */ }
  if (tab !== 'offline') return;
  const after = async () => { await loadStatus().catch(() => null); pollStatus(); await refreshOverlay(); showOffline(); };
  const areas = st?.areas ?? (d.areas ?? []).map(a => typeof a === 'string' ? { id: a, name: a } : a);
  const downloaded = [
    el('h3', {}, 'Downloaded'),
    areas.length ? el('div', { class: 'areas' }, areas.map(a => el('div', { class: 'item area' },
      el('div', {}, el('strong', {}, a.name), ' ', el('span', { class: 'badge' }, a.kind === 'country' ? 'country' : 'box'),
        el('span', { class: 'size' }, mb(a.bytes))),
      el('div', { class: 'meta' }, `${(a.places ?? 0).toLocaleString()} places · ${(a.photos ?? 0).toLocaleString()} photos`),
      el('div', { class: 'meta' }, `Downloaded ${fmtDate(a.downloadedAt)} · synced ${fmtDate(a.lastSync)}`),
      admin && el('div', { class: 'actions' },
        btn('refresh', 'Update', { class: 'small', disabled: running && d.area === a.id, onclick: () => guard(async () => {
          await api('POST', `areas/${encodeURIComponent(a.id)}/update`); toast(`Updating ${a.name}…`); after();
        }) }),
        btn('trash', 'Delete', { class: 'small danger', onclick: () => guard(async () => {
          if (!await ask(`Delete ${a.name} from the boat? Places also in another downloaded area stay.`, { ok: 'Delete', danger: true })) return;
          await api('DELETE', `areas/${encodeURIComponent(a.id)}`); toast(`${a.name} deleted`, 'success'); after();
        }) })))))
      : el('p', { class: 'muted' }, 'Nothing downloaded yet.'),
    st && el('p', { class: 'muted storage' }, `Total ${mb(st.total.bytes)} · ${st.total.places.toLocaleString()} places · ${st.total.photos.toLocaleString()} photos`,
      st.free != null ? ` · ${mb(st.free)} free on the server` : ''),
    admin && areas.length > 1 && el('div', { class: 'actions' }, btn('trash', 'Delete all', { class: 'small danger', onclick: () => guard(async () => {
      if (!await ask('Delete every downloaded area, with its places and photos?', { ok: 'Delete', danger: true })) return;
      await api('DELETE', 'areas'); toast('Deleted', 'success'); after();
    }) })),
    running && [el('p', {}, `Downloading: ${d.step ?? ''} ${Math.round((d.progress ?? 0) * 100)}%`),
      el('div', { class: 'progress' }, el('div', { style: `width:${Math.round((d.progress ?? 0) * 100)}%` }))],
    d.state === 'error' && el('p', { class: 'offline-note' }, `Download failed: ${d.error ?? 'unknown error'}`),
    el('p', { class: 'muted small-print' }, `Live places: ${s.live ? 'shown while online' : 'off'}`),
  ];
  if (!admin) { page(downloaded, el('p', { class: 'muted' }, 'Log in to Signal K as an admin to download areas.')); return; }

  if (!countries && !countriesError) {
    try {
      countries = await getJSON('countries');
      countryList.replaceChildren(...countries.map(c => el('option', { value: c.name })));
    } catch (e) { countriesError = e.message; }
    if (tab !== 'offline') return;
  }
  const photos = el('input', { type: 'checkbox', checked: d.withPhotos ?? true, onchange: () => guard(() => api('PUT', 'download', { photos: photos.checked })) });
  const c = candidate;
  page(
    el('h3', {}, 'Download an area'),
    el('p', { class: 'muted' }, 'A country (with 15 km of sea around it) or a box on the chart.'),
    el('label', { class: 'search-box' }, countryInput), countryList,
    countriesError && el('p', { class: 'muted' }, `Countries not available: ${countriesError}`),
    el('div', { class: 'actions' },
      has('map') && btn('layers', 'Use the current map view', { class: 'small', onclick: () => guard(useView) }),
      has('map.pick') && btn('crosshair', corners ? `Tap corner ${corners.length + 1} on the chart…` : 'Pick two corners',
        { class: 'small', onclick: () => guard(pickCorners) })),
    c && el('div', { class: 'item candidate' },
      el('div', {}, el('strong', {}, c.area.name), ' ', el('span', { class: 'badge' }, c.area.kind)),
      el('div', { class: 'meta' }, `Box ${fmtBbox(c.area.bbox)} (W, S, E, N)`),
      el('div', { class: 'meta' }, c.estimate ? `About ${mb(c.estimate.bytes)} to download${c.estimate.files?.length > 1 ? ` (${c.estimate.files.length} files)` : ''}, plus photos`
        : c.error ?? 'Estimating the size…'),
      el('div', { class: 'actions' },
        btn('check', running ? 'Download (queued after the current one)' : 'Download', { class: 'primary small', onclick: () => guard(async () => {
          await api('POST', 'areas', { ...c.spec, ...(c.spec.kind === 'box' ? { name: c.area.name } : {}), photos: photos.checked });
          candidate = null; countryInput.value = '';
          toast('Download started');
          after();
        }) }),
        btn('x', 'Cancel', { class: 'small', onclick: () => { candidate = null; showOffline(); } }))),
    el('label', { class: 'toggle-row' }, photos, el('span', {}, 'With photos')),
    downloaded);
}

// ---------- account ----------

function showAccount() {
  const a = state.status?.account ?? {};
  const s = state.status ?? {};
  if (!s.isAdmin) {
    page(el('h3', {}, 'mivport account'),
      el('p', {}, a.loggedIn ? `Uploads go to mivport as ${a.username}.` : 'Not logged in to mivport: changes wait on board.'),
      el('p', { class: 'muted' }, 'A Signal K admin logs the boat in to mivport.'));
    return;
  }
  if (a.loggedIn) {
    page(el('h3', {}, 'mivport account'),
      el('p', {}, 'Logged in as ', el('strong', {}, a.username), a.role ? ` (${a.role})` : ''),
      btn('log-out', 'Log out', { onclick: () => guard(async () => { await api('POST', 'account/logout'); await loadStatus(); showAccount(); }) }));
    return;
  }
  const pd = a.pendingDevice;
  const token = el('input', { name: 'token', type: 'password', autocomplete: 'off', required: true, spellcheck: 'false' });
  const user = el('input', { name: 'username', autocomplete: 'username', required: true });
  const pass = el('input', { name: 'password', type: 'password', autocomplete: 'current-password', required: true });
  page(el('h3', {}, 'Log in to mivport'),
    el('p', { class: 'muted' }, 'Reviews, photos and edits made on board upload with this account.'),
    pd ? [
      el('p', {}, 'Open ', el('a', { href: pd.verification_uri, target: '_blank', rel: 'noopener' }, pd.verification_uri),
        ' on any device that is online and enter:'),
      el('div', { class: 'code' }, pd.user_code),
      el('p', { class: 'muted' }, 'Waiting for approval…', pd.expires_at ? ` (until ${new Date(pd.expires_at).toLocaleTimeString()})` : ''),
    ] : btn('log-in', 'Log in with a code', { class: 'primary', onclick: () => guard(async () => {
      await api('POST', 'account/device');
      await loadStatus();
      pollStatus();
      showAccount();
    }) }),
    el('details', {}, el('summary', {}, icon('user'), 'Log in with a password'),
      el('form', { class: 'stack', onsubmit: onSubmit(async () => {
        await api('POST', 'account/login', { username: user.value.trim(), password: pass.value });
        pass.value = '';
        await loadStatus();
        toast('Logged in', 'success');
        showAccount();
      }) },
        el('label', {}, el('span', {}, 'Username'), user),
        el('label', {}, el('span', {}, 'Password'), pass),
        el('button', { class: 'primary', type: 'submit' }, icon('log-in'), 'Log in'))),
    el('details', {}, el('summary', {}, icon('shield'), 'Log in with an API token'),
      el('form', { class: 'stack', onsubmit: onSubmit(async () => {
        try { await api('POST', 'account/token', { token: token.value.trim() }); } catch (e) {
          if (e.status === 401) throw new Error('That token is not valid.');
          throw e;
        }
        token.value = '';
        await loadStatus();
        toast('Logged in', 'success');
        showAccount();
      }) },
        el('p', { class: 'muted' }, 'A token made on mivport (your account page), for a boat that never shows the login page.'),
        el('label', {}, el('span', {}, 'API token'), token),
        el('button', { class: 'primary', type: 'submit' }, icon('log-in'), 'Log in'))));
}

// ---------- uploads ----------

const ITEM_LABEL = { edit: 'Edit', review: 'Review', review_delete: 'Review removal', photo: 'Photo', photo_delete: 'Photo removal', removal_request: 'Removal request' };

async function showUploads() {
  page(el('p', { class: 'muted' }, 'Loading…'));
  let items;
  try { const r = await getJSON('outbox'); items = Array.isArray(r) ? r : r?.items ?? []; }
  catch (e) { page(empty('alert-triangle', 'Could not load the uploads', e.message)); return; }
  if (tab !== 'uploads') return;
  const s = state.status ?? {};
  const after = async () => { await loadStatus().catch(() => null); renderTabs(); await refreshOverlay(); showUploads(); };
  page(
    el('h3', {}, `Waiting to upload (${items.length})`),
    s.account && !s.account.loggedIn && el('p', { class: 'muted' }, 'Not logged in to mivport: see Account.'),
    s.canWrite && items.length > 0 && el('div', { class: 'actions' },
      btn('refresh', 'Upload now', { class: 'small', onclick: () => guard(async () => { await api('POST', 'sync'); toast('Uploading…'); setTimeout(after, 1500); }) })),
    items.length ? items.map(it => el('div', { class: 'item' },
      el('div', {}, el('strong', {}, ITEM_LABEL[it.type] ?? it.type ?? 'Change'), it.op ? ` · ${it.op}` : '',
        it.place_name ?? it.name ? ` · ${it.place_name ?? it.name}` : '',
        ' ', el('span', { class: `badge ${it.state === 'failed' ? 'deleted' : 'pending'}` }, it.state ?? 'pending')),
      it.error && el('div', { class: 'muted' }, it.error),
      el('div', { class: 'meta' }, it.created_at || it.made_at ? new Date(it.created_at ?? it.made_at).toLocaleString() : '',
        it.place_id && iconBtn('map-pin', 'Show the place', { onclick: () => openPlaceWindow({ id: it.place_id }) }),
        s.canWrite && iconBtn('trash', 'Discard this change', { class: 'danger', onclick: () => guard(async () => {
          if (!await ask('Discard this change? It will not be uploaded.', { ok: 'Discard', danger: true })) return;
          await api('DELETE', `outbox/${encodeURIComponent(it.id)}`);
          after();
        }) }))))
      : empty('check', 'Nothing waiting', 'Everything made on board has been uploaded.'));
}
