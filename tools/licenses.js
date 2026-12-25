// Lists the open-source parts inside Ghost's native program, with their licence texts: native/THIRD-PARTY.txt.
// tools/build-native.js runs this and adds the file to the app.
'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const NATIVE = path.join(__dirname, '..', 'native');
const parts = new Map();
for (const target of ['x86_64-pc-windows-msvc', 'x86_64-unknown-linux-gnu', 'aarch64-apple-darwin']) {
  const meta = JSON.parse(execFileSync('cargo', ['metadata', '--format-version', '1', '--locked', '--filter-platform', target], { cwd: NATIVE, maxBuffer: 1 << 28 }));
  const byId = new Map(meta.packages.map((p) => [p.id, p]));
  const nodes = new Map(meta.resolve.nodes.map((n) => [n.id, n]));
  // Only what ends up in the program: not the parts used to build or test it.
  const seen = new Set();
  const visit = (id) => {
    if (seen.has(id)) return;
    seen.add(id);
    for (const d of nodes.get(id).deps) if (d.dep_kinds.some((k) => k.kind === null)) visit(d.pkg);
  };
  visit(meta.resolve.root);
  for (const id of seen) if (id !== meta.resolve.root) parts.set(id, byId.get(id));
}

const texts = new Map();      // licence text → the parts that use it
for (const p of [...parts.values()].sort((a, b) => a.name.localeCompare(b.name))) {
  const dir = path.dirname(p.manifest_path);
  const files = fs.readdirSync(dir).filter((f) => /^(licen[sc]e|copying|notice|unlicense)/i.test(f) && fs.statSync(path.join(dir, f)).isFile());
  // Offered under several licences: Ghost uses it under MIT where it can.
  const pick = files.filter((f) => /mit/i.test(f));
  for (const f of pick.length ? pick : files) {
    const text = fs.readFileSync(path.join(dir, f), 'utf8').replace(/\r/g, '').trim();
    texts.set(text, [...(texts.get(text) || []), `${p.name} ${p.version}`]);
  }
  if (!files.length) texts.set(`Licence: ${p.license || 'see the project'}`, [...(texts.get(`Licence: ${p.license || 'see the project'}`) || []), `${p.name} ${p.version}`]);
}
const line = '='.repeat(78);
const out = ['Ghost is made with these open-source parts. Thank you to everyone who made them.', '',
  ...[...parts.values()].map((p) => `${p.name} ${p.version}  (${p.license || 'see below'})`).sort(), '',
  ...[...texts].flatMap(([text, who]) => [line, who.join(', '), line, text, ''])];
fs.writeFileSync(path.join(NATIVE, 'THIRD-PARTY.txt'), `${out.join('\n')}\n`);
console.log(`${parts.size} parts, ${texts.size} licence texts`);
