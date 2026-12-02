# signalk-mivport — build spec

A Signal K server plugin that puts mivport (`../mivport`, a database of places
for sailors) on Freeboard-SK through the **Plotter Extensions API**
(Freeboard 3.5.0+, spec: `docs/api/plotter-extensions-api.md` in freeboard-sk,
companion `docs/api/plotter_extension_provider_plugins.md`).
Works offline at sea: places, details, reviews and photos are downloaded to the
boat; edits, reviews, photos and removal requests queue on the boat and upload
when online.

Sources to port (GPLv2, same author — port freely, cite in comments):

- `../mivnav/backend/mivnav/features/poi/mivport/` — Python reference for the
  server side: `source.py` (bake from exports + `/v1/changes`), `store.py`,
  `outbox.py`, `sync.py`, `account.py` (device login), `live.py`,
  `mapping.py`, `client.py`, `local.py`, `routes.py`. Docs:
  `../mivnav/docs/architecture/mivport-editing.md`.
- `../poi-testclient/` — the UI to port (plain JS, no build): `app.js` (place
  panel), `form.js` (edit form), `photo.js` (client-side JPEG work), `search.js`,
  `icons.js` (`GROUP_COLORS`, `GROUP_LABELS`, kind→group), `style.css`.
- `../mivport/README.md` + `GET <mivport>/openapi.yaml` — the API.
  A local mivport runs at `http://localhost:8080` (exports at `/exports/`).
- Reference extension: github.com/joelkoz/signalk-poi-search; bus library +
  wire docs: github.com/joelkoz/signalk-plotterext-bus.

## Layout

```
package.json            name signalk-mivport, GPL-2.0-only, Node >= 22.13
plugin/index.js         SK plugin: schema, start/stop, plotterExtensions provider, mounts
plugin/lib/*.js         CommonJS, no runtime npm deps (node:sqlite, fetch, zlib, express from the server)
src/web/*               extension pages (ES modules), bundled by scripts/build.mjs (esbuild) into public/
public/                 built output (gitignored); also static files: style.json is generated at runtime
test/*.test.js          node --test
```

Plugin id = package name = `signalk-mivport`. Everything browser-facing is
mounted with `app.use()` under `BASE = /plotterext/signalk-mivport` (NOT
`/plugins/*`, which is admin-only).

## Plugin config (JSON schema in the admin UI)

- `mivportUrl` (default `https://mivport.nukifla.com`)
- `webUrl` (default same) — "open in mivport" links
- `live` (bool, default true) — places worldwide from `/v1/places?bbox=` while online, RAM only
- `photos` (bool, default true) — download photos with the offline data
- `syncMinutes` (default 60) — how often to follow `/v1/changes` while online

Secrets (the mivport token) never go in plugin config: `<dataDir>/account.json`
(0600). Data dir = `app.getDataDirPath()`.

## Auth for plugin routes

SK's global middleware sets `req.skPrincipal` (`{identifier, permissions}`;
permissions `readonly|readwrite|admin`) when a token/cookie is present. Reads
are public. Writes (outbox, review, photo, removal, edits) need `readwrite` or
`admin`; account login/logout and download settings need `admin`. When server
security is off (`app.securityStrategy.isDummy?.()` true, or no
securityStrategy), allow everything. Answer 401/403 JSON `{error}` otherwise.

## HTTP contract (`BASE` + ...)

All JSON. Errors: `{error: "text"}` with a 4xx/5xx status.

Map:
- `GET /style.json` — MapLibre v8 style. One `vector` source `mivport` with
  `tiles: ["/plotterext/signalk-mivport/tiles/{z}/{x}/{y}.pbf"]`, minzoom 4,
  maxzoom 14, `promoteId: "id"`. Layers: `places-circle` (circle, colour by
  `group` from `GROUP_COLORS`, white stroke, radius grows with zoom, filtered
  by group min zoom like the testclient's `GROUP_ZOOMS`, and by
  `["global-state","hidden"]` — an array of hidden group names, default `[]`),
  `places-label` (symbol, `text-field` name, from z12). `state`:
  `{hidden: {default: []}}`. Deleted places are not in tiles.
- `GET /tiles/{z}/{x}/{y}.pbf` — MVT, layer `places`, point features with
  numeric feature id + properties `id` (string, mivport id), `kind`, `group`,
  `name`, `source` (`core|osm`), `local` (1 if from a not-yet-uploaded edit).
  Sources merged: downloaded places, plus `live` places for the tile when
  online and enabled (cached in RAM ~10 min, offline backoff like live.py),
  plus the outbox's local creates/edits (hide places the outbox deleted).
  Empty tile → 204. `Cache-Control: no-cache`.

Data:
- `GET /api/status` → `{version, mivportUrl, webUrl, online, attribution,
   download: {state: idle|running|error, step, progress (0..1), error, areas:
   [...], places, photos, seq, lastSync}, account: {loggedIn, username, role,
   pendingDevice: {user_code, verification_uri, expires_at}|null},
   outbox: {pending, failed}, live, canWrite, isAdmin, changeSeq}`.
   `changeSeq` increments whenever anything the map shows changes (download,
   sync, outbox write) — pages poll it and call `overlay.refresh`.
- `GET /api/kinds`, `GET /api/attrs` — mivport `/v1/kinds`, `/v1/attrs`,
   cached on disk, served offline.
- `GET /api/regions` → the export manifest's regions `[{name, bytes, bbox?}]`
   plus `"all"` (legacy; the Offline tab uses countries/boxes, below).
- `GET /api/search-index` → `[{id, name, kind, lon, lat, source}]` of all
   downloaded places (+ local outbox creates). Gzip if accepted.
- `GET /api/places/:id` → `{place: <GeoJSON Feature as /v1/places/{id}>,
   reviews: [...], photos: [{id, thumb_url, view_url, user, taken_at, ...}],
   pending: [outbox items for this place], offline: bool}`. Local store first;
   if not downloaded and online, fetched live. Outbox edits applied on top.
   Photo URLs point at `BASE/photos/<uuid>.<view|thumb>.jpg` when stored,
   else the remote mivport URL; outbox photos at `BASE/outbox-photos/<item>.<part>.jpg`.
- `GET /api/places/:id/history` → proxy of `/v1/places/{id}/history` (online only).
- `GET /photos/:name`, `GET /outbox-photos/:name` — JPEG files.

Writes (`readwrite`) — each queues an outbox item and returns `{item}`; sync is kicked:
- `POST /api/edits` `{op: create|modify|delete|restore, place_id?, base_rev?, set?}`
  (the plugin fills `edit_id`, `made_at`; editing an OSM-only place → create
  with `set.osm`, as outbox.py)
- `PUT /api/places/:id/review` `{rating, text, ...as mivport}`; `DELETE /api/reviews/:id`
- `POST /api/places/:id/photos` JSON `{view: <base64 jpeg>, thumb: <base64>,
   taken_at?, lon?, lat?}` (client made the JPEGs, like photo.js); body limit 8 MB
- `DELETE /api/photos/:id`
- `POST /api/removal-requests` `{target_type, target_id, reason}`
- `GET /api/outbox` → items; `DELETE /api/outbox/:id` (discard failed/pending); `POST /api/sync`

Account (`admin`):
- `POST /api/account/device` → starts device login, returns `{user_code,
   verification_uri, expires_at}`; the plugin polls mivport until approved.
- `POST /api/account/login` `{username, password}`; `POST /api/account/logout`

Downloads (`admin`):
- `PUT /api/download` `{areas: [area spec...], photos: bool}`; `POST /api/download/run`
  (also runs on start for wanted areas not yet downloaded, and `syncMinutes` follows `/v1/changes`).
  See "Download areas" below.

## Manifest (plotterExtensions)

`apiVersion "1"`, `requires: ["overlays.data", "panels.iframe"]`, `optional:
["actions", "actions.overlay", "buttons", "windows", "map", "map.pick",
"background.iframe", "state.storage", "nightMode", "display", "events.publish"]`.

- overlay `places`: type `data`, title "mivport places", `band:
  "aboveCharts"`, `style: BASE/style.json`, `interactive: true`,
  `interactiveLayers: ["places-circle"]`, `titleProperty: "name"`, minZoom 4.
- panel `mivport` (`BASE/panel.html`, `keepAlive`): tabs Search · Kinds ·
  Offline · Account · Uploads.
- panel `place` (`BASE/place.html`): one place — details, reviews, photos,
  edit form, history, add review/photo, remove/report. Opened as a window.
- button `open-mivport` (`mapToolbar`, icon `sailing`, togglePanel `mivport`).
- action `place-details` (`default: true`, targets overlayFeature [places],
  openWindow panel `place`, `userClose: "close"`, `single`/`restoreKey` so
  one place window is reused).
- action `add-place` (target `position`, "Add mivport place here", openWindow
  `place`).
- background `runtime` (`BASE/runtime.html`): applies the saved hidden groups
  (`overlay.setState`), polls `/api/status` every 15 s and calls
  `overlay.refresh` for source `mivport` when `changeSeq` changes.

Window/panel pages get the target from the handshake `context.invocation.target`
(`featureId`/`properties.id` for a feature, `position` [lon,lat] for add) or
`context.params` (`{id}` / `{lon, lat}`) when opened by `ui.openWindow` from
the search panel. Search result click: `map.center` + open the place window.

## Web UI rules

- Port behaviour and look from the testclient (its `style.css` variables,
  group colours, form sections and field rules from `form.js`, `photo.js`
  unchanged in substance). Drop the map, themes, PWA, moderation pages.
- Follow `display.get` (`colorScheme` light/dark) and night mode (dim red-ish
  palette is optional; at least dark).
- Same-origin fetches to `BASE/api/...` with `credentials: "same-origin"`.
  Hide write controls when `status.canWrite` is false; account and download
  controls when not `isAdmin`.
- Show the attribution (ODbL) in the place window and panel footer.
- Offline: show "Offline — changes will upload when online" not errors.

## Done means

- `npm test` passes (unit tests: MVT encode/decode round trip, store queries,
  outbox queueing rules from outbox.py, routes auth with a fake app).
- `npm run build` produces `public/`.
- E2E against a local Signal K server + local mivport: manifest listed at
  `/signalk/v2/api/resources/plotterExtensions`, download of `denmark`
  completes, tiles non-empty around Denmark, place JSON works, a review queued
  and uploaded after device/password login with a test user.

## Contract changes

Asked for by the browser side (src/web); the pages also accept the original shapes.

- Review body is mivport's: `PUT /api/places/:id/review` `{stars: 1..5, body?, visited_on?}`
  (not `{rating, text}`); reviews in `GET /api/places/:id` as mivport's
  (`id, user, stars, body, visited_on, created_at`), queued ones with `pending: true`.
- `POST /api/places/:id/photos` may carry `caption` too. Photos in the place JSON
  keep mivport's `caption, attribution, license_url, created_at`; queued ones `pending: true`.
- `POST /api/edits` `create` → `{item}` with `item.place_id` (the local id the
  place has until uploaded) so the window can show the new place; that id works
  in `GET /api/places/:id`.
- `GET /api/places/:id` `place` may be the Feature or `{feature}` as /v1 returns it.
- `status.download.withPhotos` (bool): the saved photos choice for the Offline tab
  (`download.photos` stays the count).
- Outbox items (`GET /api/outbox`, `pending`): `{id, type: edit|review|review_delete|photo|photo_delete|removal_request,
  op?, state: pending|failed, error?, place_id?, place_name?, created_at}`.
- Event `mivport.place` (`events.publish`, scope `extension`, params `{id}` or
  `{lon, lat}`): the panel tells an already-open place window (reused through
  `single`) which place to show; it also stores `lastPlace` in extension state
  for hosts without `windows`.

Server side (additions; all of the above is implemented):

- `GET /api/status`: `download.photos` is the number of downloaded photos;
  the setting is `download.withPhotos`. Also `download.wantAreas` (areas
  chosen by PUT, `areas` = what is downloaded), `download.downloadedAt`,
  `outbox.lastSync`/`outbox.error`, `groupZooms`. `online` is `null` before
  mivport was ever tried.
- `GET /api/places/:id`: also `from` (`store|live|local`) and `attribution`.
  Photos carry `view_url`/`thumb_url` (local when stored), `url` (remote
  view), `attribution`, `license_url`, and `local` (pending|failed|synced) + `item`
  for outbox photos. Outbox reviews/photos also carry `local`.
  An OSM id that a place of ours now links resolves to that place (`place.id`
  is then the uuid).
- `PUT /api/places/:id/review` takes mivport's `{stars, body, visited_on}`;
  `rating`/`text` are accepted as aliases.
- `POST /api/edits` answers `{item, place_id}` (`place_id` = the new uuid for
  a create or an edit of an OSM-only place); `item` is `null` when the edit
  cancelled a queued one (delete+restore, delete of a queued create). A
  create needs `set.kind` and `set.geom: {lat, lon}`.
- `DELETE /api/reviews/:id`, `DELETE /api/photos/:id`: `{item}` is `null`
  when the review/photo was still in the outbox and was just discarded.
  `:id` may be an outbox item id for things queued on the boat.
- `GET /api/outbox` → array of not-yet-uploaded items, newest first
  (`?all=1` includes uploaded ones, `state: done`), with the fields above plus
  `kind, summary, attempts, done_at, conflicts, payload, result`. `DELETE /api/outbox/:id` → `{removed: [ids]}`.
- Account routes answer `account` as in status (`{loggedIn, username, role,
  pendingDevice}`); `POST /api/account/device` answers `pendingDevice`.
- `PUT /api/download` and `POST /api/download/run` answer `status.download`.
- Tiles carry `local: 0|1` always.

### Added during Freeboard testing

- `GET /api/points?bbox=w,s,e,n&zoom=z` — the points for the icons overlay
  (same merge as the tiles), used by the background runtime.
- Tiles carry `title` (name, or the kind label when unnamed) for Freeboard's lists.
- Manifest: second overlay `icons` (type `image`, drawn by the runtime from
  the testclient glyphs); the `places` circles become near-transparent tap
  targets while it is shown. Place window opens at 460x640 (capped to 95%/92%
  of the screen).

### Download areas, storage, token login

- An area is `{id, kind: 'country'|'box', name, iso?, bbox: [w, s, e, n]}`
  (`id` = `country-dk` or `box-<hash of bbox>`). Specs accepted by the routes:
  `{kind: 'country', iso}`, `{kind: 'box', bbox, name?}`, or a legacy region
  name (`'denmark'` → country DK, `'all'` → a world box). A saved region-name
  setting and a store from before areas are migrated on start.
- Download of an area = the manifest's `grid/*.geojsonl.gz` cells touching its
  bbox (when the manifest has `grid_deg`), else the smallest region file whose
  bbox covers it, else `all` (mivnav source.py pick_exports); culled to the
  area: a box by bbox, a country by its polygon plus 15 km (sea margin, mivnav
  cull_to_country). Borders: `plugin/data/countries.json.gz`
  (Natural Earth 1:50m, simplified; `node scripts/build-countries.mjs`).
- `place_area (place_id, area_id)` holds which areas hold a place; `/v1/changes`
  keeps a changed place when it lies in any area (or was stored already).
  `status.download.areas` is now the list of downloaded area objects (with
  `downloadedAt`, `lastSync`), `wantAreas` the saved area objects, `area` the
  one being downloaded.
- `GET /api/countries` → `[{iso, name, bbox}]` (public, no polygons).
- `GET /api/estimate?iso=DK` | `?bbox=w,s,e,n` → `{area, bytes, files}`: the
  manifest bytes the download fetches (photos extra). 503 offline.
- `GET /api/storage` (public) → `{total: {bytes, places, photos}, free (bytes,
  statfs of the data dir), areas: [{id, kind, name, iso?, bbox, places, photos,
  bytes, downloadedAt, lastSync}]}`. An area's `bytes` = its photo files plus
  its share of the database (a place in n areas counts 1/n to each).
- Admin: `POST /api/areas` `{...spec, photos?}` → `{area, download}` (adds the
  area and queues its download; downloads run one after another);
  `POST /api/areas/:id/update` (re-download); `DELETE /api/areas/:id` and
  `DELETE /api/areas` (all) → `{removed, storage}`: places no other area holds
  go with their photo files, then VACUUM, `changeSeq++`. While a download runs
  the delete queues behind it and answers `{removed: null, queued: true}`.
- Admin: `POST /api/account/token` `{token}` → `account` (as the other account
  routes). The token is checked with mivport `GET /v1/me` and stored like a
  password login's (account.json 0600, bound to the server); 401 `token not valid`.
