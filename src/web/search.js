// SPDX-License-Identifier: GPL-2.0-only
// Place search, ported from ../poi-testclient/search.js. The plugin serves the
// whole index (GET api/search-index), so the IndexedDB cache, export download
// and change feed are gone; the matching (fold, tokens, ranking, kind and group
// queries, plurals, distance hints) is the testclient's.

const MAX_RESULTS = 20;

// ---------- text folding ----------

const SPECIAL = { 'æ': 'ae', 'ø': 'o', 'œ': 'oe', 'ß': 'ss', 'đ': 'd', 'ð': 'd', 'þ': 'th', 'ł': 'l', 'ı': 'i' };

/** Lower case, no diacritics, Nordic letters spelled out: "Ærø" -> "aero", "Århus"/"Aarhus" -> "arhus". */
export function fold(s) {
  return (s ?? '').toLowerCase()
    .replace(/[æøœßđðþłı]/g, c => SPECIAL[c])
    .normalize('NFD').replace(/\p{M}+/gu, '')
    .replace(/aa/g, 'a'); // Danish/Norwegian aa = å, so "Aarhus" and "Århus" meet
}
const tokens = s => fold(s).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
// " tok1 tok2": a token prefix test is then includes(' ' + q).
const keyOf = name => name ? ' ' + tokens(name).join(' ') : '';

// Harbours and anchorages first, shore (restaurants, shops) last.
const GROUP_RANK = { harbour: 0, anchoring: 0, service: 1, facility: 2, other: 2, shore: 3 };

/**
 * createIndex(records, kinds): records [{id, name, kind, lon, lat, source}],
 * kinds [{name, group, label}] from api/kinds.
 *   find(q, center)  up to 20 hits, nearest first within a tier; center {lat, lng}
 *   ofKinds(set, center, n)  the n nearest places of these kinds
 *   kindCounts()     Map kind -> count
 */
export function createIndex(records, kinds) {
  const byId = new Map();
  for (const r of records) byId.set(r.id, { ...r, name: r.name ?? null, key: keyOf(r.name) });
  const ki = new Map(kinds.map(k => [k.name, {
    rank: GROUP_RANK[k.group] ?? 2,
    key: ' ' + [...new Set([...tokens(k.label), ...tokens(k.name.replace(/_/g, ' '))])].join(' '),
  }]));

  function find(q, center, { onlyKinds } = {}) {
    const qt = tokens(q);
    if (!qt.length) return [];
    const qs = qt.join(' ');
    // Kinds whose label has a word starting with each query token.
    const kindHit = qt.map(t => {
      const set = new Set();
      for (const [name, k] of ki) if (k.key.includes(' ' + t)) set.add(name);
      return set;
    });
    const cosLat = Math.cos((center?.lat ?? 0) * Math.PI / 180);
    const hits = [];
    for (const e of byId.values()) {
      const key = e.key;
      let worst = 0;
      for (let i = 0; i < qt.length; i++) {
        const t = qt[i];
        let m;
        if (key && key.includes(' ' + t)) m = 0;                  // a word of the name starts with it
        else if (key && t.length >= 3 && key.includes(t)) m = 1;  // inside a word ("havn" in "lystbadehavn")
        else if (kindHit[i].has(e.kind)) m = 2;                   // the kind label ("fuel", "marina")
        else { worst = -1; break; }
        if (m > worst) worst = m;
      }
      if (worst < 0) continue;
      // 0 exact name, 1 name starts with the query, 2 word prefixes, 3 inside words, 4 via the kind
      const tier = key === ' ' + qs ? 0 : key.startsWith(' ' + qs) ? 1 : 2 + worst;
      if (onlyKinds && tier === 4 && !onlyKinds.has(e.kind)) continue;
      let dist = 0;
      if (center) {
        const dx = (e.lon - center.lng) * cosLat, dy = e.lat - center.lat;
        dist = Math.sqrt(dx * dx + dy * dy) * 111_195;
      }
      hits.push({ s: tier * 1e10 + (ki.get(e.kind)?.rank ?? 2) * 1e9 + Math.min(dist, 9e8), e, dist, tier });
    }
    hits.sort((a, b) => a.s - b.s);
    const out = hits.slice(0, MAX_RESULTS).map(h => ({ ...h.e, dist: center ? h.dist : null, bearing: center ? bearing(center, h.e) : null,
      viaKind: h.tier === 4 }));
    return out;
  }

  function ofKinds(set, center, n = 20) {
    const cos = Math.cos((center?.lat ?? 0) * Math.PI / 180);
    const out = [];
    for (const e of byId.values()) {
      if (!set.has(e.kind)) continue;
      const dx = center ? (e.lon - center.lng) * cos : 0, dy = center ? e.lat - center.lat : 0;
      out.push({ ...e, dist: center ? Math.sqrt(dx * dx + dy * dy) * 111_195 : null, bearing: center ? bearing(center, e) : null });
    }
    return out.sort((a, b) => (a.dist ?? 0) - (b.dist ?? 0)).slice(0, n);
  }

  function kindCounts() {
    const m = new Map();
    for (const e of byId.values()) m.set(e.kind, (m.get(e.kind) ?? 0) + 1);
    return m;
  }

  return { find, ofKinds, kindCounts, size: () => byId.size };
}

function bearing(from, to) {
  const dx = (to.lon - from.lng) * Math.cos(from.lat * Math.PI / 180), dy = to.lat - from.lat;
  return ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round(((Math.atan2(dx, dy) * 180 / Math.PI) + 360) % 360 / 45) % 8];
}

// ---------- kinds by name ----------

// English plurals, as far as the kind labels need them: the query and the
// labels are compared in the singular, so "supermarkets", "toilet" and
// "chandleries" meet "Supermarket", "Toilets" and "Chandlery".
function singular(w) {
  if (w.length > 4 && w.endsWith('ies')) return w.slice(0, -3) + 'y';
  if (w.length > 4 && /(ch|sh|x|ss)es$/.test(w)) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss')) return w.slice(0, -1);
  return w;
}

/**
 * Kinds (and groups of kinds) a query names: "supermarket", "supermarkets",
 * "super", "fuel", "toilet", "shore". kinds: [{name, group, label}] from
 * /v1/kinds; groupLabel(g) the group's name ("Shore", "Services").
 * Every query word must start a word of the label (or the kind's name), in
 * the singular. Best first: all words whole, the whole label named, shorter
 * labels; a kind before its group on a tie. A group only counts with two or
 * more kinds. Returns [{type: 'kind'|'group', id, kinds: [names], label}].
 */
export function matchKinds(q, kinds, groupLabel, max = 4) {
  const qt = tokens(q);
  if (!qt.length) return [];
  const qs = qt.map(singular);
  const cands = [];
  for (const k of kinds) cands.push({ type: 'kind', id: k.name, kinds: [k.name], label: k.label,
    words: tokens(k.label), extra: tokens(k.name.replace(/_/g, ' ')) });
  const byGroup = new Map();
  for (const k of kinds) (byGroup.get(k.group) ?? byGroup.set(k.group, []).get(k.group)).push(k.name);
  for (const [g, ks] of byGroup) if (ks.length > 1) {
    const label = groupLabel(g) ?? g;
    cands.push({ type: 'group', id: g, kinds: ks, label, words: tokens(label), extra: tokens(g) });
  }
  const out = [];
  for (const c of cands) {
    const all = [...c.words, ...c.extra], sw = all.map(singular);
    let partial = 0;
    const used = new Set();
    let ok = true;
    for (let i = 0; i < qt.length && ok; i++) {
      let j = sw.findIndex(w => w === qs[i]);
      if (j >= 0) { used.add(all[j]); continue; }
      j = all.findIndex((w, n) => w.startsWith(qt[i]) || sw[n].startsWith(qs[i]));
      if (j >= 0) { used.add(all[j]); partial++; } else ok = false;
    }
    if (!ok) continue;
    // Two letters name too much ("ma": marina, mooring, …), unless whole ("wc").
    if (partial && qt.join('').length < 3) continue;
    const whole = c.words.every(w => used.has(w));
    out.push({ c, score: [partial ? 1 : 0, whole ? 0 : 1, c.words.length, c.type === 'kind' ? 0 : 1] });
  }
  out.sort((a, b) => { for (let i = 0; i < 4; i++) if (a.score[i] !== b.score[i]) return a.score[i] - b.score[i]; return 0; });
  return out.slice(0, max).map(({ c }) => ({ type: c.type, id: c.id, kinds: c.kinds, label: c.label }));
}

// Mass nouns stay as they are ("Fuel", "Drinking water", "Shore power").
const UNCOUNTED = new Set(['water', 'power', 'fuel', 'electricity', 'disposal', 'other', 'info', 'information']);

/** A kind label in the plural, for "Supermarkets" rows: the last word of
 * each " / " part ("Pubs / bars"); mass nouns and words in -s stay. */
export function pluralLabel(label) {
  return label.split(' / ').map(part => part.replace(/(\p{L}+)$/u, w => {
    const lw = w.toLowerCase();
    if (UNCOUNTED.has(lw) || /s$/.test(lw)) return w;
    if (/[^aeiou]y$/.test(lw)) return w.slice(0, -1) + (w === w.toUpperCase() ? 'IES' : 'ies');
    if (/(ch|sh|x)$/.test(lw)) return w + 'es';
    return w + 's';
  })).join(' / ');
}

/** "350 m", "4.2 km", "120 km NE": a rough hint of where a hit is from the map centre. */
export function distanceHint(dist, dir) {
  if (dist == null) return '';
  if (dist < 1000) return `${Math.round(dist / 50) * 50 || 50} m`;
  const km = dist / 1000;
  return `${km < 10 ? km.toFixed(1) : Math.round(km)} km${km >= 2 && dir ? ' ' + dir : ''}`;
}

