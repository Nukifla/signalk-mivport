// SPDX-License-Identifier: GPL-2.0-only
// Ported from ../poi-testclient/icons.js (unchanged).
// Icons for the client: one glyph per place kind, a few UI icons, and
// helpers that turn them into inline SVG or a canvas Path2D.
//
// GLYPH SOURCE: Lucide (ISC license, https://lucide.dev), iconNode data copied
// from lucide-solid 1.24.0 (../mivnav/frontend/node_modules/lucide-solid).
// The kind choices follow ../mivnav (frontend/src/features/poi/icons.ts and
// plugins/noforeignland/frontend/icons.ts). Lucide `polygon` nodes are
// rewritten as an equivalent path. The two "composed" glyphs below (mooring,
// pump_out) are not Lucide icons but mivnav's own Lucide-weight drawings.
//
// A glyph is a list of 24x24 primitives, stroked (not filled):
//   ["path", d] | ["circle", cx, cy, r] | ["line", x1, y1, x2, y2]
//   | ["rect", x, y, w, h, rx?]

/** Lucide iconNodes, by Lucide icon name. */
const LUCIDE = {
  sailboat: [
    ["path", "M10 2v15"],
    ["path", "M7 22a4 4 0 0 1-4-4 1 1 0 0 1 1-1h16a1 1 0 0 1 1 1 4 4 0 0 1-4 4z"],
    ["path", "M9.159 2.46a1 1 0 0 1 1.521-.193l9.977 8.98A1 1 0 0 1 20 13H4a1 1 0 0 1-.824-1.567z"],
  ],
  ship: [
    ["path", "M12 10.189V14"],
    ["path", "M12 2v3"],
    ["path", "M19 13V7a2 2 0 0 0-2-2H7a2 2 0 0 0-2 2v6"],
    ["path", "M19.38 20A11.6 11.6 0 0 0 21 14l-8.188-3.639a2 2 0 0 0-1.624 0L3 14a11.6 11.6 0 0 0 2.81 7.76"],
    ["path", "M2 21c.6.5 1.2 1 2.5 1 2.5 0 2.5-2 5-2 1.3 0 1.9.5 2.5 1s1.2 1 2.5 1c2.5 0 2.5-2 5-2 1.3 0 1.9.5 2.5 1"],
  ],
  anchor: [
    ["path", "M12 6v16"],
    ["path", "m19 13 2-1a9 9 0 0 1-18 0l2 1"],
    ["path", "M9 11h6"],
    ["circle", 12, 4, 2],
  ],
  fuel: [
    ["path", "M14 13h2a2 2 0 0 1 2 2v2a2 2 0 0 0 4 0v-6.998a2 2 0 0 0-.59-1.42L18 5"],
    ["path", "M14 21V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v16"],
    ["path", "M2 21h13"],
    ["path", "M3 9h11"],
  ],
  landmark: [
    ["path", "M10 18v-7"],
    ["path", "M11.119 2.205a2 2 0 0 1 1.762 0l7.84 3.846A.5.5 0 0 1 20.5 7h-17a.5.5 0 0 1-.22-.949z"],
    ["path", "M14 18v-7"],
    ["path", "M18 18v-7"],
    ["path", "M3 22h18"],
    ["path", "M6 18v-7"],
  ],
  stamp: [
    ["path", "M14 13V8.5C14 7 15 7 15 5a3 3 0 0 0-6 0c0 2 1 2 1 3.5V13"],
    ["path", "M20 15.5a2.5 2.5 0 0 0-2.5-2.5h-11A2.5 2.5 0 0 0 4 15.5V17a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1z"],
    ["path", "M5 22h14"],
  ],
  "trash-2": [
    ["path", "M10 11v6"],
    ["path", "M14 11v6"],
    ["path", "M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"],
    ["path", "M3 6h18"],
    ["path", "M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"],
  ],
  "waves-ladder": [
    ["path", "M19 5a2 2 0 0 0-2 2v11"],
    ["path", "M2 18c.6.5 1.2 1 2.5 1 2.5 0 2.5-2 5-2 2.6 0 2.4 2 5 2 2.5 0 2.5-2 5-2 1.3 0 1.9.5 2.5 1"],
    ["path", "M7 13h10"],
    ["path", "M7 9h10"],
    ["path", "M9 5a2 2 0 0 0-2 2v11"],
  ],
  "waves-arrow-up": [
    ["path", "M12 2v8"],
    ["path", "M2 15c.6.5 1.2 1 2.5 1 2.5 0 2.5-2 5-2 2.6 0 2.4 2 5 2 2.5 0 2.5-2 5-2 1.3 0 1.9.5 2.5 1"],
    ["path", "M2 21c.6.5 1.2 1 2.5 1 2.5 0 2.5-2 5-2 2.6 0 2.4 2 5 2 2.5 0 2.5-2 5-2 1.3 0 1.9.5 2.5 1"],
    ["path", "m8 6 4-4 4 4"],
  ],
  hammer: [
    ["path", "m15 12-9.373 9.373a1 1 0 0 1-3.001-3L12 9"],
    ["path", "m18 15 4-4"],
    ["path", "m21.5 11.5-1.914-1.914A2 2 0 0 1 19 8.172v-.344a2 2 0 0 0-.586-1.414l-1.657-1.657A6 6 0 0 0 12.516 3H9l1.243 1.243A6 6 0 0 1 12 8.485V10l2 2h1.172a2 2 0 0 1 1.414.586L18.5 14.5"],
  ],
  scissors: [
    ["circle", 6, 6, 3],
    ["path", "M8.12 8.12 12 12"],
    ["path", "M20 4 8.12 15.88"],
    ["circle", 6, 18, 3],
    ["path", "M14.8 14.8 20 20"],
  ],
  spool: [
    ["path", "M17 13.44 4.442 17.082A2 2 0 0 0 4.982 21H19a2 2 0 0 0 .558-3.921l-1.115-.32A2 2 0 0 1 17 14.837V7.66"],
    ["path", "m7 10.56 12.558-3.642A2 2 0 0 0 19.018 3H5a2 2 0 0 0-.558 3.921l1.115.32A2 2 0 0 1 7 9.163v7.178"],
  ],
  "life-buoy": [
    ["circle", 12, 12, 10],
    ["path", "m4.93 4.93 4.24 4.24"],
    ["path", "m14.83 9.17 4.24-4.24"],
    ["path", "m14.83 14.83 4.24 4.24"],
    ["path", "m9.17 14.83-4.24 4.24"],
    ["circle", 12, 12, 4],
  ],
  "ship-wheel": [
    ["circle", 12, 12, 8],
    ["path", "M12 2v7.5"],
    ["path", "m19 5-5.23 5.23"],
    ["path", "M22 12h-7.5"],
    ["path", "m19 19-5.23-5.23"],
    ["path", "M12 14.5V22"],
    ["path", "M10.23 13.77 5 19"],
    ["path", "M9.5 12H2"],
    ["path", "M10.23 10.23 5 5"],
    ["circle", 12, 12, 2.5],
  ],
  "flag-triangle-right": [
    ["path", "M6 22V2.8a.8.8 0 0 1 1.17-.71l11.38 5.69a.8.8 0 0 1 0 1.44L6 15.5"],
  ],
  droplet: [
    ["path", "M12 22a7 7 0 0 0 7-7c0-2-1-3.9-3-5.5s-3.5-4-4-6.5c-.5 2.5-2 4.9-4 6.5C6 11.1 5 13 5 15a7 7 0 0 0 7 7z"],
  ],
  "plug-zap": [
    ["path", "M6.3 20.3a2.4 2.4 0 0 0 3.4 0L12 18l-6-6-2.3 2.3a2.4 2.4 0 0 0 0 3.4Z"],
    ["path", "m2 22 3-3"],
    ["path", "M7.5 13.5 10 11"],
    ["path", "M10.5 16.5 13 14"],
    ["path", "m18 3-4 4h6l-4 4"],
  ],
  toilet: [
    ["path", "M7 12h13a1 1 0 0 1 1 1 5 5 0 0 1-5 5h-.598a.5.5 0 0 0-.424.765l1.544 2.47a.5.5 0 0 1-.424.765H5.402a.5.5 0 0 1-.424-.765L7 18"],
    ["path", "M8 18a5 5 0 0 1-5-5V4a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v8"],
  ],
  "shower-head": [
    ["path", "m4 4 2.5 2.5"],
    ["path", "M13.5 6.5a4.95 4.95 0 0 0-7 7"],
    ["path", "M15 5 5 15"],
    ["path", "M14 17v.01"],
    ["path", "M10 16v.01"],
    ["path", "M13 13v.01"],
    ["path", "M16 10v.01"],
    ["path", "M11 20v.01"],
    ["path", "M17 14v.01"],
    ["path", "M20 11v.01"],
  ],
  shirt: [
    ["path", "M20.38 3.46 16 2a4 4 0 0 1-8 0L3.62 3.46a2 2 0 0 0-1.34 2.23l.58 3.47a1 1 0 0 0 .99.84H6v10c0 1.1.9 2 2 2h8a2 2 0 0 0 2-2V10h2.15a1 1 0 0 0 .99-.84l.58-3.47a2 2 0 0 0-1.34-2.23z"],
  ],
  "shopping-cart": [
    ["circle", 8, 21, 1],
    ["circle", 19, 21, 1],
    ["path", "M2.05 2.05h2l2.66 12.42a2 2 0 0 0 2 1.58h9.78a2 2 0 0 0 1.95-1.57l1.65-7.43H5.12"],
  ],
  store: [
    ["path", "M15 21v-5a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v5"],
    ["path", "M17.774 10.31a1.12 1.12 0 0 0-1.549 0 2.5 2.5 0 0 1-3.451 0 1.12 1.12 0 0 0-1.548 0 2.5 2.5 0 0 1-3.452 0 1.12 1.12 0 0 0-1.549 0 2.5 2.5 0 0 1-3.77-3.248l2.889-4.184A2 2 0 0 1 7 2h10a2 2 0 0 1 1.653.873l2.895 4.192a2.5 2.5 0 0 1-3.774 3.244"],
    ["path", "M4 10.95V19a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8.05"],
  ],
  croissant: [
    ["path", "M10.2 18H4.774a1.5 1.5 0 0 1-1.352-.97 11 11 0 0 1 .132-6.487"],
    ["path", "M18 10.2V4.774a1.5 1.5 0 0 0-.97-1.352 11 11 0 0 0-6.486.132"],
    ["path", "M18 5a4 3 0 0 1 4 3 2 2 0 0 1-2 2 10 10 0 0 0-5.139 1.42"],
    ["path", "M5 18a3 4 0 0 0 3 4 2 2 0 0 0 2-2 10 10 0 0 1 1.42-5.14"],
    ["path", "M8.709 2.554a10 10 0 0 0-6.155 6.155 1.5 1.5 0 0 0 .676 1.626l9.807 5.42a2 2 0 0 0 2.718-2.718l-5.42-9.807a1.5 1.5 0 0 0-1.626-.676"],
  ],
  wrench: [
    ["path", "M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.106-3.105c.32-.322.863-.22.983.218a6 6 0 0 1-8.259 7.057l-7.91 7.91a1 1 0 0 1-2.999-3l7.91-7.91a6 6 0 0 1 7.057-8.259c.438.12.54.662.219.984z"],
  ],
  pill: [
    ["path", "m10.5 20.5 10-10a4.95 4.95 0 1 0-7-7l-10 10a4.95 4.95 0 1 0 7 7Z"],
    ["path", "m8.5 8.5 7 7"],
  ],
  cross: [
    ["path", "M4 9a2 2 0 0 0-2 2v2a2 2 0 0 0 2 2h4a1 1 0 0 1 1 1v4a2 2 0 0 0 2 2h2a2 2 0 0 0 2-2v-4a1 1 0 0 1 1-1h4a2 2 0 0 0 2-2v-2a2 2 0 0 0-2-2h-4a1 1 0 0 1-1-1V4a2 2 0 0 0-2-2h-2a2 2 0 0 0-2 2v4a1 1 0 0 1-1 1z"],
  ],
  mail: [
    ["path", "m22 7-8.991 5.727a2 2 0 0 1-2.009 0L2 7"],
    ["rect", 2, 4, 20, 16, 2],
  ],
  banknote: [
    ["rect", 2, 6, 20, 12, 2],
    ["circle", 12, 12, 2],
    ["path", "M6 12h.01M18 12h.01"],
  ],
  "credit-card": [
    ["rect", 2, 5, 20, 14, 2],
    ["line", 2, 10, 22, 10],
  ],
  utensils: [
    ["path", "M3 2v7c0 1.1.9 2 2 2h4a2 2 0 0 0 2-2V2"],
    ["path", "M7 2v20"],
    ["path", "M21 15V2a5 5 0 0 0-5 5v6c0 1.1.9 2 2 2h3Zm0 0v7"],
  ],
  coffee: [
    ["path", "M10 2v2"],
    ["path", "M14 2v2"],
    ["path", "M16 8a1 1 0 0 1 1 1v8a4 4 0 0 1-4 4H7a4 4 0 0 1-4-4V9a1 1 0 0 1 1-1h14a4 4 0 1 1 0 8h-1"],
    ["path", "M6 2v2"],
  ],
  beer: [
    ["path", "M17 11h1a3 3 0 0 1 0 6h-1"],
    ["path", "M9 12v6"],
    ["path", "M13 12v6"],
    ["path", "M14 7.5c-1 0-1.44.5-3 .5s-2-.5-3-.5-1.72.5-2.5.5a2.5 2.5 0 0 1 0-5c.78 0 1.57.5 2.5.5S9.44 2 11 2s2 1.5 3 1.5 1.72-.5 2.5-.5a2.5 2.5 0 0 1 0 5c-.78 0-1.5-.5-2.5-.5Z"],
    ["path", "M5 8v12a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2V8"],
  ],
  "map-pin": [
    ["path", "M20 10c0 4.993-5.539 10.193-7.399 11.799a1 1 0 0 1-1.202 0C9.539 20.193 4 14.993 4 10a8 8 0 0 1 16 0"],
    ["circle", 12, 10, 3],
  ],
  bath: [
    ["path", "M10 4 8 6"],
    ["path", "M17 19v2"],
    ["path", "M2 12h20"],
    ["path", "M7 19v2"],
    ["path", "M9 5 7.621 3.621A2.121 2.121 0 0 0 4 5v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-5"],
  ],
  plus: [
    ["path", "M5 12h14"],
    ["path", "M12 5v14"],
  ],
  funnel: [
    ["path", "M10 20a1 1 0 0 0 .553.895l2 1A1 1 0 0 0 14 21v-7a2 2 0 0 1 .517-1.341L21.74 4.67A1 1 0 0 0 21 3H3a1 1 0 0 0-.742 1.67l7.225 7.989A2 2 0 0 1 10 14z"],
  ],
  layers: [
    ["path", "M12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83z"],
    ["path", "M2 12a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 12"],
    ["path", "M2 17a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 17"],
  ],
  user: [
    ["path", "M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"],
    ["circle", 12, 7, 4],
  ],
  "user-plus": [
    ["path", "M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"],
    ["circle", 9, 7, 4],
    ["line", 19, 8, 19, 14],
    ["line", 22, 11, 16, 11],
  ],
  "log-in": [
    ["path", "m10 17 5-5-5-5"],
    ["path", "M15 12H3"],
    ["path", "M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4"],
  ],
  "log-out": [
    ["path", "m16 17 5-5-5-5"],
    ["path", "M21 12H9"],
    ["path", "M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"],
  ],
  settings: [
    ["path", "M9.671 4.136a2.34 2.34 0 0 1 4.659 0 2.34 2.34 0 0 0 3.319 1.915 2.34 2.34 0 0 1 2.33 4.033 2.34 2.34 0 0 0 0 3.831 2.34 2.34 0 0 1-2.33 4.033 2.34 2.34 0 0 0-3.319 1.915 2.34 2.34 0 0 1-4.659 0 2.34 2.34 0 0 0-3.32-1.915 2.34 2.34 0 0 1-2.33-4.033 2.34 2.34 0 0 0 0-3.831A2.34 2.34 0 0 1 6.35 6.051a2.34 2.34 0 0 0 3.319-1.915"],
    ["circle", 12, 12, 3],
  ],
  x: [
    ["path", "M18 6 6 18"],
    ["path", "m6 6 12 12"],
  ],
  pencil: [
    ["path", "M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z"],
    ["path", "m15 5 4 4"],
  ],
  "rotate-ccw": [
    ["path", "M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"],
    ["path", "M3 3v5h5"],
  ],
  history: [
    ["path", "M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"],
    ["path", "M3 3v5h5"],
    ["path", "M12 7v5l4 2"],
  ],
  star: [
    ["path", "M11.525 2.295a.53.53 0 0 1 .95 0l2.31 4.679a2.123 2.123 0 0 0 1.595 1.16l5.166.756a.53.53 0 0 1 .294.904l-3.736 3.638a2.123 2.123 0 0 0-.611 1.878l.882 5.14a.53.53 0 0 1-.771.56l-4.618-2.428a2.122 2.122 0 0 0-1.973 0L6.396 21.01a.53.53 0 0 1-.77-.56l.881-5.139a2.122 2.122 0 0 0-.611-1.879L2.16 9.795a.53.53 0 0 1 .294-.906l5.165-.755a2.122 2.122 0 0 0 1.597-1.16z"],
  ],
  camera: [
    ["path", "M13.997 4a2 2 0 0 1 1.76 1.05l.486.9A2 2 0 0 0 18.003 7H20a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2h1.997a2 2 0 0 0 1.759-1.048l.489-.904A2 2 0 0 1 10.004 4z"],
    ["circle", 12, 13, 3],
  ],
  image: [
    ["rect", 3, 3, 18, 18, 2],
    ["circle", 9, 9, 2],
    ["path", "m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"],
  ],
  upload: [
    ["path", "M12 3v12"],
    ["path", "m17 8-5-5-5 5"],
    ["path", "M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"],
  ],
  "message-square": [
    ["path", "M22 17a2 2 0 0 1-2 2H6.828a2 2 0 0 0-1.414.586l-2.202 2.202A.71.71 0 0 1 2 21.286V5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2z"],
  ],
  "clipboard-list": [
    ["rect", 8, 2, 8, 4, 1],
    ["path", "M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"],
    ["path", "M12 11h4"],
    ["path", "M12 16h4"],
    ["path", "M8 11h.01"],
    ["path", "M8 16h.01"],
  ],
  "sticky-note": [
    ["path", "M21 9a2.4 2.4 0 0 0-.706-1.706l-3.588-3.588A2.4 2.4 0 0 0 15 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2z"],
    ["path", "M15 3v5a1 1 0 0 0 1 1h5"],
  ],
  "map-pin-plus": [
    ["path", "M19.914 11.105A7.298 7.298 0 0 0 20 10a8 8 0 0 0-16 0c0 4.993 5.539 10.193 7.399 11.799a1 1 0 0 0 1.202 0 32 32 0 0 0 .824-.738"],
    ["circle", 12, 10, 3],
    ["path", "M16 18h6"],
    ["path", "M19 15v6"],
  ],
  "locate-fixed": [
    ["line", 2, 12, 5, 12],
    ["line", 19, 12, 22, 12],
    ["line", 12, 2, 12, 5],
    ["line", 12, 19, 12, 22],
    ["circle", 12, 12, 7],
    ["circle", 12, 12, 3],
  ],
  crosshair: [
    ["circle", 12, 12, 10],
    ["line", 22, 12, 18, 12],
    ["line", 6, 12, 2, 12],
    ["line", 12, 6, 12, 2],
    ["line", 12, 22, 12, 18],
  ],
  search: [
    ["path", "m21 21-4.34-4.34"],
    ["circle", 11, 11, 8],
  ],
  sun: [
    ["circle", 12, 12, 4],
    ["path", "M12 2v2"],
    ["path", "M12 20v2"],
    ["path", "m4.93 4.93 1.41 1.41"],
    ["path", "m17.66 17.66 1.41 1.41"],
    ["path", "M2 12h2"],
    ["path", "M20 12h2"],
    ["path", "m6.34 17.66-1.41 1.41"],
    ["path", "m19.07 4.93-1.41 1.41"],
  ],
  moon: [
    ["path", "M20.985 12.486a9 9 0 1 1-9.473-9.472c.405-.022.617.46.402.803a6 6 0 0 0 8.268 8.268c.344-.215.825-.004.803.401"],
  ],
  monitor: [
    ["rect", 2, 3, 20, 14, 2],
    ["line", 8, 21, 16, 21],
    ["line", 12, 17, 12, 21],
  ],
  "chevron-left": [
    ["path", "m15 18-6-6 6-6"],
  ],
  "chevron-right": [
    ["path", "m9 18 6-6-6-6"],
  ],
  "chevron-down": [
    ["path", "m6 9 6 6 6-6"],
  ],
  "chevron-up": [
    ["path", "m18 15-6-6-6 6"],
  ],
  "external-link": [
    ["path", "M15 3h6v6"],
    ["path", "M10 14 21 3"],
    ["path", "M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"],
  ],
  flag: [
    ["path", "M4 22V4a1 1 0 0 1 .4-.8A6 6 0 0 1 8 2c3 0 5 2 7.333 2q2 0 3.067-.8A1 1 0 0 1 20 4v10a1 1 0 0 1-.4.8A6 6 0 0 1 16 16c-3 0-5-2-8-2a6 6 0 0 0-4 1.528"],
  ],
  check: [
    ["path", "M20 6 9 17l-5-5"],
  ],
  "triangle-alert": [
    ["path", "m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"],
    ["path", "M12 9v4"],
    ["path", "M12 17h.01"],
  ],
  info: [
    ["circle", 12, 12, 10],
    ["path", "M12 16v-4"],
    ["path", "M12 8h.01"],
  ],
  navigation: [
    ["path", "M3 11L22 2L13 21L11 13L3 11Z"],
  ],
  copy: [
    ["rect", 8, 8, 14, 14, 2],
    ["path", "M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"],
  ],
  "share-2": [
    ["circle", 18, 5, 3],
    ["circle", 6, 12, 3],
    ["circle", 18, 19, 3],
    ["line", 8.59, 13.51, 15.42, 17.49],
    ["line", 15.41, 6.51, 8.59, 10.49],
  ],
  menu: [
    ["path", "M4 5h16"],
    ["path", "M4 12h16"],
    ["path", "M4 19h16"],
  ],
  eye: [
    ["path", "M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0"],
    ["circle", 12, 12, 3],
  ],
  "eye-off": [
    ["path", "M10.733 5.076a10.744 10.744 0 0 1 11.205 6.575 1 1 0 0 1 0 .696 10.747 10.747 0 0 1-1.444 2.49"],
    ["path", "M14.084 14.158a3 3 0 0 1-4.242-4.242"],
    ["path", "M17.479 17.499a10.75 10.75 0 0 1-15.417-5.151 1 1 0 0 1 0-.696 10.75 10.75 0 0 1 4.446-5.143"],
    ["path", "m2 2 20 20"],
  ],
  "refresh-cw": [
    ["path", "M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"],
    ["path", "M21 3v5h-5"],
    ["path", "M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"],
    ["path", "M8 16H3v5"],
  ],
  "loader-circle": [
    ["path", "M21 12a9 9 0 1 1-6.219-8.56"],
  ],
  shield: [
    ["path", "M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"],
  ],
};

// Composed in mivnav (plugins/noforeignland/frontend/icons.ts), Lucide weight.
const MOORING = [
  // a mooring ball with its pick-up ring, afloat on a wave
  ["circle", 12, 4, 2],
  ["path", "M12 6v3"],
  ["path", "M5 16a7 7 0 0 1 14 0"],
  ["path", "M2 20c.6.5 1.2 1 2.5 1 2.5 0 2.5-2 5-2 2.6 0 2.4 2 5 2 2.5 0 2.5-2 5-2 1.3 0 1.9.5 2.5 1"],
];
const PUMP_OUT = [
  // a hull on the water with a hose rising from its deck
  ["path", "M3 14h18l-2 4H5z"],
  ["path", "M2 22c.6.5 1.2 1 2.5 1 2.5 0 2.5-2 5-2 2.6 0 2.4 2 5 2 2.5 0 2.5-2 5-2 1.3 0 1.9.5 2.5 1"],
  ["path", "M8 14V9a5 5 0 0 1 5-5h7"],
  ["path", "m17 1 3 3-3 3"],
];

/** Glyph per kind, for every kind `/v1/kinds` returns. */
export const KIND_GLYPHS = {
  // harbour
  marina: LUCIDE.sailboat,
  harbour: LUCIDE.ship,
  // anchoring
  anchorage: LUCIDE.anchor,
  mooring: MOORING,
  // service
  fuel: LUCIDE.fuel,
  harbour_office: LUCIDE.landmark, // mivnav's harbourmaster
  customs: LUCIDE.stamp, // mivnav/NFL port_of_entry
  pump_out: PUMP_OUT,
  waste_disposal: LUCIDE["trash-2"],
  slipway: LUCIDE["waves-ladder"],
  boat_hoist: LUCIDE["waves-arrow-up"], // lifted out of the water
  boatyard: LUCIDE.hammer,
  sailmaker: LUCIDE.scissors,
  chandlery: LUCIDE["life-buoy"],
  boat_shop: LUCIDE["ship-wheel"], // mivnav's boat_dealer
  club: LUCIDE["flag-triangle-right"], // a burgee
  // facility
  water: LUCIDE.droplet,
  electricity: LUCIDE["plug-zap"],
  toilets: LUCIDE.toilet,
  showers: LUCIDE["shower-head"],
  laundry: LUCIDE.shirt,
  // shore
  supermarket: LUCIDE["shopping-cart"],
  convenience: LUCIDE.store,
  bakery: LUCIDE.croissant,
  hardware: LUCIDE.wrench,
  pharmacy: LUCIDE.pill,
  hospital: LUCIDE.cross,
  post_office: LUCIDE.mail,
  bank: LUCIDE.banknote,
  atm: LUCIDE["credit-card"],
  restaurant: LUCIDE.utensils,
  cafe: LUCIDE.coffee,
  pub: LUCIDE.beer,
  // other
  other: LUCIDE["map-pin"],
};

/** Fallback glyph per group, for a kind not in KIND_GLYPHS. */
export const GROUP_GLYPHS = {
  harbour: LUCIDE.sailboat,
  anchoring: LUCIDE.anchor,
  service: LUCIDE.wrench,
  facility: LUCIDE.bath,
  shore: LUCIDE.store,
  other: LUCIDE["map-pin"],
};

/** Last resort: a plain ring (mivnav's default). */
export const DEFAULT_GLYPH = [["circle", 12, 12, 7]];

/** UI icons by name. Some names are aliases for the same glyph. */
export const UI_ICONS = {
  plus: LUCIDE.plus,
  filter: LUCIDE.funnel,
  layers: LUCIDE.layers,
  user: LUCIDE.user,
  "user-plus": LUCIDE["user-plus"],
  "log-in": LUCIDE["log-in"],
  "log-out": LUCIDE["log-out"],
  settings: LUCIDE.settings,
  x: LUCIDE.x,
  pencil: LUCIDE.pencil,
  trash: LUCIDE["trash-2"],
  restore: LUCIDE["rotate-ccw"],
  "rotate-ccw": LUCIDE["rotate-ccw"],
  history: LUCIDE.history,
  star: LUCIDE.star,
  camera: LUCIDE.camera,
  image: LUCIDE.image,
  upload: LUCIDE.upload,
  review: LUCIDE["message-square"],
  "message-square": LUCIDE["message-square"],
  clipboard: LUCIDE["clipboard-list"],
  note: LUCIDE["sticky-note"],
  "map-pin": LUCIDE["map-pin"],
  "map-pin-plus": LUCIDE["map-pin-plus"],
  locate: LUCIDE["locate-fixed"],
  crosshair: LUCIDE.crosshair,
  search: LUCIDE.search,
  sun: LUCIDE.sun,
  moon: LUCIDE.moon,
  monitor: LUCIDE.monitor, // "system" theme
  "chevron-left": LUCIDE["chevron-left"],
  "chevron-right": LUCIDE["chevron-right"],
  "chevron-down": LUCIDE["chevron-down"],
  "chevron-up": LUCIDE["chevron-up"],
  "external-link": LUCIDE["external-link"],
  flag: LUCIDE.flag, // report abuse
  check: LUCIDE.check,
  "alert-triangle": LUCIDE["triangle-alert"],
  info: LUCIDE.info,
  navigation: LUCIDE.navigation,
  copy: LUCIDE.copy,
  share: LUCIDE["share-2"],
  menu: LUCIDE.menu,
  eye: LUCIDE.eye,
  "eye-off": LUCIDE["eye-off"],
  refresh: LUCIDE["refresh-cw"],
  spinner: LUCIDE["loader-circle"],
  shield: LUCIDE.shield, // moderator
};

/** Group colors: mid-dark and saturated, so a white glyph reads on them and
 * they stand out on both light and dark tiles (with the marker ring). */
export const GROUP_COLORS = {
  harbour: '#1d6fe0',
  anchoring: '#7c3aed',
  service: '#c2410c',
  facility: '#0f8a4f',
  shore: '#c0266d',
  other: '#5b6470',
};

export const GROUP_LABELS = {
  harbour: 'Harbours', anchoring: 'Anchoring', service: 'Services',
  facility: 'Facilities', shore: 'Shore', other: 'Other',
};

/** The glyph for a kind: its own, else its group's, else the ring. */
export function kindGlyph(kind, group) {
  return KIND_GLYPHS[kind] ?? GROUP_GLYPHS[group] ?? DEFAULT_GLYPH;
}

const SVG_NS = 'http://www.w3.org/2000/svg';

/** An inline <svg> (24x24 viewBox, stroke currentColor) for a glyph. */
export function glyphSvg(glyph, { size = 16, cls, title } = {}) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  const attrs = {
    viewBox: '0 0 24 24', width: size, height: size, fill: 'none',
    stroke: 'currentColor', 'stroke-width': 2,
    'stroke-linecap': 'round', 'stroke-linejoin': 'round',
  };
  for (const [k, v] of Object.entries(attrs)) svg.setAttribute(k, v);
  if (cls) svg.setAttribute('class', cls);
  if (title) {
    svg.setAttribute('role', 'img');
    const t = document.createElementNS(SVG_NS, 'title');
    t.textContent = title;
    svg.append(t);
  } else {
    svg.setAttribute('aria-hidden', 'true');
  }
  for (const prim of glyph) svg.append(primElement(prim));
  return svg;
}

function primElement(prim) {
  const [type, ...a] = prim;
  const e = document.createElementNS(SVG_NS, type);
  const set = (names) => names.forEach((n, i) => { if (a[i] != null) e.setAttribute(n, a[i]); });
  if (type === 'path') set(['d']);
  else if (type === 'circle') set(['cx', 'cy', 'r']);
  else if (type === 'line') set(['x1', 'y1', 'x2', 'y2']);
  else if (type === 'rect') set(['x', 'y', 'width', 'height', 'rx']);
  return e;
}

/** A UI icon as an <svg>. An unknown name gives an empty icon (and a warning). */
export function icon(name, opts = {}) {
  const glyph = UI_ICONS[name];
  if (!glyph) console.warn(`icons.js: no UI icon "${name}"`);
  return glyphSvg(glyph ?? [], opts);
}

/** A kind's icon as an <svg>. `opts.group` picks the fallback for unknown kinds. */
export function kindIcon(kind, opts = {}) {
  return glyphSvg(kindGlyph(kind, opts.group), opts);
}

// A path starting with a relative "m" is absolute only as the first command;
// once joined after another path it would be relative to that one's end. So
// make it "M x y", and turn any implicit coordinate pairs after it (relative
// linetos) into an explicit "l".
const NUM = String.raw`-?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?`;
const REL_START = new RegExp(String.raw`^\s*m\s*(${NUM})\s*,?\s*(${NUM})\s*,?\s*`, 'i');
function absoluteStart(d) {
  const m = d.match(REL_START);
  if (!m || d.trimStart()[0] !== 'm') return d;
  const rest = d.slice(m[0].length);
  return `M${m[1]} ${m[2]}` + (/^[-.\d]/.test(rest) ? 'l' : '') + rest;
}

/** A glyph as one SVG path string in 24x24 space. */
export function glyphPathData(glyph) {
  return glyph.map((prim) => {
    const [type, ...a] = prim;
    switch (type) {
      case 'path': return absoluteStart(a[0]);
      case 'circle': {
        const [cx, cy, r] = a;
        return `M${cx - r} ${cy}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0z`;
      }
      case 'line': return `M${a[0]} ${a[1]}L${a[2]} ${a[3]}`;
      case 'rect': {
        const [x, y, w, h, rx = 0] = a;
        const r = Math.min(rx, w / 2, h / 2);
        if (!r) return `M${x} ${y}h${w}v${h}h${-w}z`;
        return `M${x + r} ${y}h${w - 2 * r}a${r} ${r} 0 0 1 ${r} ${r}v${h - 2 * r}`
          + `a${r} ${r} 0 0 1 ${-r} ${r}h${-(w - 2 * r)}a${r} ${r} 0 0 1 ${-r} ${-r}`
          + `v${-(h - 2 * r)}a${r} ${r} 0 0 1 ${r} ${-r}z`;
      }
      default: return '';
    }
  }).join(' ');
}

const path2dCache = new Map();

/** A cached Path2D in 24x24 space, for a kind name (with optional group
 * fallback) or a glyph array. Stroke it; don't fill it. */
export function glyphPath2D(kindOrGlyph, group) {
  const glyph = Array.isArray(kindOrGlyph) ? kindOrGlyph : kindGlyph(kindOrGlyph, group);
  let p = path2dCache.get(glyph);
  if (!p) {
    p = new Path2D(glyphPathData(glyph));
    path2dCache.set(glyph, p);
  }
  return p;
}
