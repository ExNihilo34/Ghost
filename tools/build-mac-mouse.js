// Builds desktop/native-mac/mouse.node on a Mac, for Apple and Intel chips in one file.
// Needs Apple's command line tools (`xcode-select --install`). `npm run build:mac` runs it.
'use strict';

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

if (process.platform !== 'darwin') {
  console.error('This part can only be built on a Mac.');
  process.exit(1);
}

const dir = path.join(__dirname, '..', 'desktop', 'native-mac');
const out = path.join(dir, 'mouse.node');
const headers = path.join(path.dirname(path.dirname(fs.realpathSync(process.execPath))), 'include', 'node');
if (!fs.existsSync(path.join(headers, 'node_api.h'))) {
  console.error(`Node's header files aren't in ${headers}. Install Node from nodejs.org or Homebrew.`);
  process.exit(1);
}

execFileSync('clang', [
  '-O2', '-Wall', '-Wextra', '-Werror', '-arch', 'arm64', '-arch', 'x86_64', '-mmacosx-version-min=12.0',
  '-bundle', '-undefined', 'dynamic_lookup', '-framework', 'ApplicationServices',
  '-I', headers, path.join(dir, 'mouse.c'), '-o', out
], { stdio: 'inherit' });
if (typeof require(out).mouse !== 'function') throw new Error('The built file has no mouse()');
console.log(`Built ${path.relative(process.cwd(), out)}`);
