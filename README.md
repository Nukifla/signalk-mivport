# signalk-mivport

A [Signal K](https://signalk.org) server plugin that puts
[mivport](https://mivport.nukifla.com) — harbours, anchorages and services
for sailors, with reviews and photos — on Freeboard-SK (3.5.0+) and other
chartplotters that speak the Plotter Extensions API.

- A map overlay of mivport places with per-kind icons, and a place window
  (details, reviews, photos, history, edit form) when you tap one.
  Freeboard 3.5.0 can't draw icons in a data overlay, so the icons are a
  second, image overlay ("mivport icons") drawn by the background runtime;
  the coloured circles underneath stay the tap targets. Hosts without image
  overlays show just the circles.
- Works offline at sea: download areas (places, reviews, photos) to the boat.
- Reviews, photos, edits and removal requests made on board queue on the
  boat and upload when the boat is back online.

## Install

From the Signal K App Store (search "mivport"), or in the server's config
directory:

```sh
npm install signalk-mivport
```

Restart the server, enable **mivport** under *Server → Plugin Config*, and
open Freeboard-SK: the mivport button is on the map toolbar.

Requires Node.js 22.13 or newer (it uses the built-in `node:sqlite`); no
other runtime dependencies.

## Configuration

| Option | Default | |
|---|---|---|
| `mivportUrl` | `https://mivport.nukifla.com` | the mivport server |
| `webUrl` | same as `mivportUrl` | where "open in mivport" links go |
| `live` | on | show places worldwide while online (held in memory only) |
| `photos` | on | download photos with the offline data |
| `syncMinutes` | 60 | how often the downloaded data follows mivport's changes while online |

The mivport login is not plugin config: an admin logs in from the panel's
Account tab (password, a device code approved on a phone, or an API token
made on mivport). The token is
kept in the plugin's data directory (`account.json`, mode 0600) and only
sent to the server that issued it.

Reading is open to everyone who can see the chart. Writing (reviews, photos,
edits) needs a Signal K user with read/write permission; logging in and
choosing download areas needs admin. With server security off, everyone can
do everything.

## Offline and uploads

- **Download**: in the panel's Offline tab, pick a country (kept with 15 km
  of sea around it, so offshore anchorages come along) or a box (the current
  map view, or two corners tapped on the chart); the size to download is shown
  first. The plugin fetches the smallest mivport export covering the area,
  culls it to the area, catches up with everything changed since through `/v1/changes`,
  attaches reviews and photo records, and downloads the photos. All of it
  lives in the plugin's data directory (`places.sqlite`, `photos/`). While
  online it then follows `/v1/changes` every `syncMinutes`. The tab lists
  what is on board (places, photos, MB, dates, free space) with Update and
  Delete per area; a place shared by two areas stays until both are deleted.
- **Map**: tiles are cut on the boat from the downloaded places, plus live
  places from mivport while online, plus your own not-yet-uploaded changes.
- **Uploads**: every write goes to an outbox (`outbox.sqlite`) first and
  shows on the map and in the place window at once. The outbox uploads
  every 30 s while something is pending and the boat is logged in, backing
  off while mivport is unreachable. Refused items stay in the Uploads tab
  with mivport's reason until you discard them.

## Development

```sh
npm install
npm test          # unit tests (node --test)
npm run build     # bundles src/web into public/
node scripts/build-countries.mjs  # rebuilds plugin/data/countries.json.gz (from mivnav's Natural Earth file)
```

The HTTP contract between the plugin and its pages is in `SPEC.md`. Server
code is a CommonJS port of the mivport client in mivnav
(`backend/mivnav/features/poi/mivport/`).

## Publishing

`package.json` carries the keywords the App Store lists
(`signalk-node-server-plugin`, `signalk-category-plotter-extensions`,
`signalk-category-chart-plotters`). Bump the version, then:

```sh
npm publish
```

(`prepare` builds `public/` first; only `plugin/`, `public/`, the
screenshots, `README.md` and `LICENSE` are published.)

## License

GPL-2.0-only. Map data © OpenStreetMap contributors and © mivport
contributors (ODbL); photos CC BY-SA 4.0 by their uploaders.
