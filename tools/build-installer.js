// Makes the Windows installer, desktop/dist/Ghost-Setup-<version>.exe, from the app in
// desktop/dist/win-unpacked, using NSIS (makensis) and desktop/installer/ghost.nsi.
// Works on Windows, macOS and Linux. `npm run build:win` (in desktop/) runs it for you.
//
//   node tools/build-installer.js
//
// Needs NSIS 3: Windows: https://nsis.sourceforge.io (or `choco install nsis`),
// macOS: `brew install makensis`, Ubuntu/Debian: `sudo apt install nsis`.
// To use a makensis that isn't found by itself, set MAKENSIS=/path/to/makensis.
'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const DESKTOP = path.join(__dirname, '..', 'desktop');
const { version } = require(path.join(DESKTOP, 'package.json'));
const script = path.join(DESKTOP, 'installer', 'ghost.nsi');
const appExe = path.join(DESKTOP, 'dist', 'win-unpacked', 'Ghost.exe');
const output = path.join(DESKTOP, 'dist', `Ghost-Setup-${version}.exe`);

if (!fs.existsSync(appExe)) {
  console.error(`Missing ${path.relative(process.cwd(), appExe)}. Build the app first: npm run build:win (in desktop/).`);
  process.exit(1);
}

function findMakensis() {
  const candidates = [];
  if (process.env.MAKENSIS) candidates.push(process.env.MAKENSIS);
  if (process.platform === 'win32') {
    for (const base of [process.env['ProgramFiles(x86)'], process.env.ProgramFiles]) {
      if (base) candidates.push(path.join(base, 'NSIS', 'makensis.exe'), path.join(base, 'NSIS', 'Bin', 'makensis.exe'));
    }
  }
  return candidates.find((c) => fs.existsSync(c)) || 'makensis';
}

const makensis = findMakensis();
console.log(`Building Ghost-Setup-${version}.exe with ${makensis}`);
const res = spawnSync(makensis, ['-V2', `-DVERSION=${version}`, script], { stdio: 'inherit' });
if (res.error) {
  console.error(res.error.code === 'ENOENT'
    ? 'NSIS (makensis) wasn\'t found. Install NSIS 3 (see the top of tools/build-installer.js) and try again.'
    : `Couldn't run makensis: ${res.error.message}`);
  process.exit(1);
}
if (res.status !== 0) process.exit(res.status || 1);
if (!fs.existsSync(output)) {
  console.error(`makensis finished, but ${path.relative(process.cwd(), output)} wasn't made.`);
  process.exit(1);
}
console.log(`Done: ${path.relative(process.cwd(), output)} (${(fs.statSync(output).size / 1048576).toFixed(1)} MB)`);
