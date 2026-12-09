// Builds the standalone Ghost viewer: one HTML file with everything inside it
// (styles, scripts, fonts, icons), so it works when opened straight from a file
// on a Mac or PC, and inside the iPhone and Android apps.
//
//   node tools/build-viewer.js
//
// Writes desktop/dist/Ghost-Viewer-<version>.html and mobile/www/index.html.
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const PUB = path.join(ROOT, 'desktop', 'public');
const { version } = require(path.join(ROOT, 'desktop', 'package.json'));

const read = (p) => fs.readFileSync(path.join(PUB, p), 'utf8');
const dataUri = (p, type) => `data:${type};base64,${fs.readFileSync(path.join(PUB, p)).toString('base64')}`;

// The viewer shows its own version: it must match the app's.
const coreVersion = (read('js/core.js').match(/const VERSION = '([^']+)'/) || [])[1];
if (coreVersion !== version) {
  console.error(`Version mismatch: package.json says ${version}, js/core.js says ${coreVersion}.`);
  process.exit(1);
}

let html = read('index.html');

// Styles, with the GhostMono font files embedded.
const css = ['theme.css', 'app.css'].map(read).join('\n')
  .replace(/url\('fonts\/([\w-]+\.woff2)'\)/g, (_, f) => `url('${dataUri(`fonts/${f}`, 'font/woff2')}')`);
html = html.replace(/\s*<link rel="stylesheet" href="theme\.css" \/>\s*<link rel="stylesheet" href="app\.css" \/>/,
  () => `\n  <style>\n${css}\n  </style>`);

// Icons. (No web-app manifest: it can't be used from a file.)
html = html
  .replace(/\s*<link rel="manifest" href="manifest\.webmanifest" \/>/, () => '')
  .replace('href="icons/favicon.svg"', () => `href="${dataUri('icons/favicon.svg', 'image/svg+xml')}"`)
  .replace('href="icons/favicon-32.png"', () => `href="${dataUri('icons/favicon-32.png', 'image/png')}"`)
  .replace('href="icons/apple-touch-icon.png"', () => `href="${dataUri('icons/apple-touch-icon.png', 'image/png')}"`);

// Scripts, in the same order.
html = html.replace(/<script src="([\w/.-]+)"><\/script>/g,
  (_, src) => `<script>\n${read(src).replace(/<\/script/gi, '<\\/script')}\n</script>`);

// Anything still pointing at a separate file would be missing next to a lone HTML file.
const leftovers = html.match(/\s(?:src|href)="(?!data:|#|https?:|mailto:)[^"]*"/g);
if (leftovers) {
  console.error(`Not embedded: ${leftovers.join(', ')}`);
  process.exit(1);
}

const outDir = path.join(ROOT, 'desktop', 'dist');
fs.mkdirSync(outDir, { recursive: true });
const out = path.join(outDir, `Ghost-Viewer-${version}.html`);
fs.writeFileSync(out, html);
const www = path.join(ROOT, 'mobile', 'www', 'index.html');
fs.mkdirSync(path.dirname(www), { recursive: true });
fs.writeFileSync(www, html);
console.log(`Built ${path.relative(ROOT, out)} and ${path.relative(ROOT, www)} (${Math.round(html.length / 1024)} KB)`);
