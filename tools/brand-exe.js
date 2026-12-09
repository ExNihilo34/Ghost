// Gives Ghost.exe its icon and its name and version (what Explorer, Task Manager and
// Windows' firewall prompt show), without needing Windows or Wine.
//
//   node tools/brand-exe.js desktop/dist/win-unpacked/Ghost.exe
'use strict';

const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const DESKTOP = path.join(ROOT, 'desktop');
const ResEdit = require(require.resolve('resedit', { paths: [DESKTOP] }));
const { version } = require(path.join(DESKTOP, 'package.json'));

const exePath = path.resolve(process.argv[2] || path.join(DESKTOP, 'dist', 'win-unpacked', 'Ghost.exe'));
const exe = ResEdit.NtExecutable.from(fs.readFileSync(exePath), { ignoreCert: true });
const res = ResEdit.NtExecutableResource.from(exe);

// Icon
const groups = ResEdit.Resource.IconGroupEntry.fromEntries(res.entries);
if (groups.length !== 1) throw new Error(`Expected one icon in ${exePath}, found ${groups.length}`);
const ico = ResEdit.Data.IconFile.from(fs.readFileSync(path.join(DESKTOP, 'build', 'icon.ico')));
ResEdit.Resource.IconGroupEntry.replaceIconsForResource(res.entries, groups[0].id, groups[0].lang, ico.icons.map((i) => i.data));

// Name and version
const vi = ResEdit.Resource.VersionInfo.fromEntries(res.entries)[0];
const lang = vi.getAllLanguagesForStringValues()[0];
const [a, b, c] = version.split('.').map((n) => parseInt(n, 10) || 0);
vi.setFileVersion(a, b, c, 0, lang.lang);
vi.setProductVersion(a, b, c, 0, lang.lang);
vi.removeStringValue(lang, 'SquirrelAwareVersion');
vi.setStringValues(lang, {
  CompanyName: 'Ghost',
  FileDescription: 'Ghost',
  ProductName: 'Ghost',
  InternalName: 'Ghost',
  OriginalFilename: 'Ghost.exe',
  LegalCopyright: 'Ghost. Built with Electron.',
  FileVersion: version,
  ProductVersion: version
});
vi.outputToResourceEntries(res.entries);

res.outputResource(exe);
fs.writeFileSync(exePath, Buffer.from(exe.generate()));
console.log(`Branded ${path.relative(ROOT, exePath)}: Ghost ${version}, ${ico.icons.length} icon sizes`);
