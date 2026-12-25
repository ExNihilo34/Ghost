// Builds Ghost for Windows or Linux from the native/ folder.
//
//   node tools/build-native.js            for this computer
//   node tools/build-native.js windows    from Linux, with MinGW (apt install mingw-w64)
//
// Windows: desktop/dist/win-unpacked/ (tools/build-installer.js then makes the installer from it).
// Linux:   desktop/dist/linux-unpacked/, a .deb and a .tar.gz.
// Needs Rust (https://rustup.rs) and CMake.
'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const NATIVE = path.join(ROOT, 'native');
const DIST = path.join(ROOT, 'desktop', 'dist');
const version = fs.readFileSync(path.join(ROOT, 'VERSION'), 'utf8').trim();
const windows = (process.argv[2] || process.platform).startsWith('win');
if (!windows && process.platform !== 'linux') throw new Error('On a Mac, Ghost is still built with `npm run build:mac`.');

const target = windows ? `x86_64-pc-windows-${process.platform === 'win32' ? 'msvc' : 'gnu'}` : null;

execFileSync('cargo', ['build', '--release', '--locked', ...(target ? ['--target', target] : [])], { cwd: NATIVE, stdio: 'inherit' });

execFileSync(process.execPath, [path.join(__dirname, 'licenses.js')], { stdio: 'inherit' });

const built = path.join(NATIVE, 'target', ...(target ? [target] : []), 'release', windows ? 'ghost.exe' : 'ghost');
const app = path.join(DIST, windows ? 'win-unpacked' : 'linux-unpacked');
fs.rmSync(app, { recursive: true, force: true });
fs.mkdirSync(path.join(app, 'licenses'), { recursive: true });
fs.copyFileSync(built, path.join(app, windows ? 'Ghost.exe' : 'ghost'));
fs.copyFileSync(path.join(ROOT, 'desktop', 'build', 'icon.png'), path.join(app, 'icon.png'));
fs.copyFileSync(path.join(ROOT, 'LICENSE'), path.join(app, 'licenses', 'Ghost.txt'));
for (const f of fs.readdirSync(path.join(NATIVE, 'assets', 'fonts'))) if (f.endsWith('.txt')) fs.copyFileSync(path.join(NATIVE, 'assets', 'fonts', f), path.join(app, 'licenses', f));
fs.copyFileSync(path.join(NATIVE, 'THIRD-PARTY.txt'), path.join(app, 'licenses', 'THIRD-PARTY.txt'));

if (!windows) {
  const pack = path.join(DIST, 'deb');
  fs.rmSync(pack, { recursive: true, force: true });
  const put = (to, data, mode = 0o644) => { const f = path.join(pack, to); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, data, { mode }); };
  const size = fs.statSync(path.join(app, 'ghost')).size;
  put('opt/Ghost/ghost', fs.readFileSync(path.join(app, 'ghost')), 0o755);
  fs.cpSync(path.join(app, 'licenses'), path.join(pack, 'usr/share/doc/ghost'), { recursive: true });
  fs.mkdirSync(path.join(pack, 'usr/bin'), { recursive: true });
  fs.symlinkSync('/opt/Ghost/ghost', path.join(pack, 'usr/bin/ghost-desktop'));
  put('usr/share/icons/hicolor/512x512/apps/ghost.png', fs.readFileSync(path.join(app, 'icon.png')));
  put('usr/share/applications/ghost.desktop', '[Desktop Entry]\nType=Application\nName=Ghost\nComment=Use this computer from your other devices\nExec=/opt/Ghost/ghost\nIcon=ghost\nCategories=Network;RemoteAccess;\nStartupWMClass=ghost\n');
  put('DEBIAN/control', `Package: ghost-desktop\nVersion: ${version}\nArchitecture: amd64\nMaintainer: Ghost <ghost@localhost>\nInstalled-Size: ${Math.ceil(size / 1024)}\nDepends: libc6, libgl1, libegl1, libx11-6, libxcursor1, libxi6, libxkbcommon0, libxkbcommon-x11-0\nSection: net\nPriority: optional\nDescription: Use this computer from your phone or laptop\n Free and private: nothing goes through anyone else's server.\n`);
  execFileSync('dpkg-deb', ['--build', '--root-owner-group', pack, path.join(DIST, `ghost-desktop_${version}_amd64.deb`)], { stdio: 'inherit' });
  fs.rmSync(pack, { recursive: true, force: true });
  execFileSync('tar', ['-czf', path.join(DIST, `Ghost-${version}-linux-x64.tar.gz`), '--transform', `s,^linux-unpacked,Ghost-${version},`, '-C', DIST, 'linux-unpacked']);
}
console.log(`Done: ${path.relative(ROOT, app)} (${(fs.statSync(built).size / 1048576).toFixed(1)} MB program)`);
