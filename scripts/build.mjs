// SPDX-License-Identifier: GPL-2.0-only
// Bundle the extension pages (src/web) into public/, which the plugin serves
// at /plotterext/signalk-mivport/. Like signalk-poi-search's build.mjs.

import { build } from 'esbuild';
import { cpSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const pub = join(root, 'public');
const web = join(root, 'src/web');
mkdirSync(join(pub, 'js'), { recursive: true });

const pages = [
  ['panel', 'mivport'],
  ['place', 'mivport place'],
  ['runtime', 'mivport runtime'],
];

await build({
  entryPoints: pages.map(([name]) => join(web, `${name}.js`)),
  bundle: true,
  format: 'iife',
  outdir: join(pub, 'js'),
  sourcemap: true,
  target: ['es2022'],
  logLevel: 'warning',
});

cpSync(join(web, 'mivport.css'), join(pub, 'mivport.css'));
cpSync(join(web, 'assets'), join(pub, 'assets'), { recursive: true });

const page = (name, title) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<link rel="stylesheet" href="mivport.css">
</head>
<body class="${name}">
<div id="root"></div>
<script src="js/${name}.js"></script>
</body>
</html>
`;
for (const [name, title] of pages) writeFileSync(join(pub, `${name}.html`), page(name, title));

console.error('public/ written');
