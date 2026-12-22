// Files, clipboard, settings and permissions: the parts that must never lose anything.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createTransfers, safeFileName } = require('../transfers');
const { createClipboard } = require('../clipboard');
const { createStore } = require('../settings');
const { createMacAccess, guide, canShareSound } = require('../macaccess');
const { createScreens } = require('../screens');
const { localAddresses } = require('../addresses');

const tempDir = (t) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ghost-test-')); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function transfers(t, over = {}) {
  const dir = tempDir(t);
  const received = [];
  const pictures = [];
  const x = createTransfers({ folder: () => path.join(dir, 'in'), pick: async () => [], onReceived: (f) => received.push(f), onPicture: async (b) => { pictures.push(b); }, ...over });
  const put = async (id, name, parts, size, more) => {
    const s = await x.receive({ op: 'start', id, name, size: size ?? parts.reduce((n, p) => n + p.length, 0), ...more });
    if (!s.ok) return s;
    for (const p of parts) { const r = await x.receive({ op: 'chunk', id, data: p }); if (!r.ok) return r; }
    return x.receive({ op: 'end', id });
  };
  return { x, dir, inbox: path.join(dir, 'in'), received, pictures, put };
}

test('files: names can’t leave the folder or upset Windows', () => {
  assert.equal(safeFileName('../../etc/passwd'), 'passwd');
  assert.equal(safeFileName('C:\\Windows\\win.ini'), 'win.ini');
  assert.equal(safeFileName('a<b>:c|d?.txt'), 'a_b__c_d_.txt');
  assert.match(safeFileName('CON.txt'), /^file-\d+\.txt$/);
  assert.match(safeFileName('..'), /^file-\d+$/);
  assert.equal(safeFileName('café 😀.png'), 'café 😀.png');
  const long = safeFileName(`${'x'.repeat(300)}.jpeg`);
  assert.equal(long.length, 120);
  assert.ok(long.endsWith('.jpeg'));
});

test('files: saved whole, and never over another file', async (t) => {
  const f = transfers(t);
  assert.equal((await f.put('1', 'a.txt', [Buffer.from('one'), Buffer.from('two')])).savedAs, 'a.txt');
  assert.equal((await f.put('2', 'a.txt', [Buffer.from('new')])).savedAs, 'a (2).txt');
  assert.equal(fs.readFileSync(path.join(f.inbox, 'a.txt'), 'utf8'), 'onetwo');
  assert.equal(fs.readFileSync(path.join(f.inbox, 'a (2).txt'), 'utf8'), 'new');
  assert.equal((await f.put('3', 'empty', [])).ok, true);
  assert.equal(f.received.length, 3);
});

test('files: half a file, too much data or a hang-up leaves nothing behind', async (t) => {
  const f = transfers(t);
  assert.equal((await f.put('1', 'half', [Buffer.from('12')], 10)).ok, false);
  assert.match((await f.put('2', 'over', [Buffer.from('12345')], 3)).error, /More data/);
  await f.x.receive({ op: 'start', id: '3', name: 'left', size: 5 });
  assert.equal(f.x.busy, true);
  await f.x.stop();
  assert.equal(f.x.busy, false);
  assert.deepEqual(fs.readdirSync(f.inbox), []);
  assert.equal((await f.x.receive({ op: 'chunk', id: '3', data: Buffer.from('x') })).ok, false);
  for (const size of [-1, NaN, 1.5, 9e12, 'x']) assert.equal((await f.x.receive({ op: 'start', id: 'z', name: 'n', size })).ok, false);
});

test('files: a folder that can’t be written to gives a clear message', async (t) => {
  const dir = tempDir(t);
  fs.writeFileSync(path.join(dir, 'file'), '');
  const f = transfers(t, { folder: () => path.join(dir, 'file', 'inside') });
  assert.deepEqual(await f.put('1', 'a', []), { ok: false, error: 'The file couldn’t be saved.' });
});

test('files: a picture goes to the clipboard, not to a file', async (t) => {
  const f = transfers(t);
  assert.equal((await f.put('p', 'picture', [Buffer.from('ab'), Buffer.from('c')], 3, { picture: true })).ok, true);
  assert.equal(f.pictures[0].toString(), 'abc');
  assert.ok(!fs.existsSync(f.inbox));
});

test('files: only picked files can be read', async (t) => {
  const dir = tempDir(t);
  fs.writeFileSync(path.join(dir, 'yes'), 'hello world');
  const f = transfers(t, { pick: async () => [path.join(dir, 'yes'), path.join(dir, 'gone'), dir] });
  const { files } = await f.x.send({ op: 'pick' });
  assert.deepEqual(files.map((x) => [x.name, x.size, !!x.id]), [['yes', 11, true], ['gone', 0, false]]);
  const r = await f.x.send({ op: 'read', id: files[0].id, offset: 6, length: 100 });
  assert.equal(Buffer.from(r.data).toString(), 'world');
  await f.x.send({ op: 'close', id: files[0].id, done: true });
  assert.equal((await f.x.send({ op: 'read', id: files[0].id, offset: 0, length: 5 })).ok, false);
  assert.equal((await f.x.send({ op: 'read', id: path.join(dir, 'yes'), offset: 0, length: 5 })).ok, false);
});

function fakeClipboard() {
  let parts = {};
  class ClipboardItem { constructor(p) { this.p = p; } get types() { return Object.keys(this.p); } async getType(x) { return this.p[x]; } }
  const c = {
    get now() { return parts; }, set now(p) { parts = p; },
    readText: async () => parts['text/plain'] || '', writeText: async (s) => { parts = { 'text/plain': s }; },
    read: async () => (Object.keys(parts).length ? [new ClipboardItem(parts)] : []), write: async ([i]) => { parts = i.p; }, clear() { parts = {}; }
  };
  return { c, ClipboardItem };
}

test('clipboard: reports new copies only, never what was there before', async (t) => {
  const { c, ClipboardItem } = fakeClipboard();
  const copied = [];
  const clip = createClipboard({ clipboard: c, ClipboardItem, onCopied: (s) => copied.push(s) });
  t.after(() => clip.stop());
  c.now = { 'text/plain': 'private' };
  await clip.start();
  clip.hurry();
  await wait(100);
  assert.deepEqual(copied, []);
  await clip.write('from the device');
  await wait(100);
  assert.deepEqual(copied, []);
  c.now = { 'text/plain': 'fresh' };
  await wait(100);
  assert.deepEqual(copied, ['fresh']);
  clip.stop();
  c.now = { 'text/plain': 'later' };
  await wait(100);
  assert.deepEqual(copied, ['fresh']);
});

test('clipboard: lending it out gives back everything, pictures included', async () => {
  const { c, ClipboardItem } = fakeClipboard();
  const clip = createClipboard({ clipboard: c, ClipboardItem, onCopied: () => {} });
  c.now = { 'image/png': 'pixels', 'text/html': '<b>x</b>', 'odd/type': '?' };
  let during;
  await clip.borrow('é', async () => { during = c.now['text/plain']; });
  assert.equal(during, 'é');
  assert.deepEqual(c.now, { 'image/png': 'pixels', 'text/html': '<b>x</b>' });
  c.now = {};
  await clip.borrow('é', async () => {});
  assert.deepEqual(c.now, {});
});

test('settings: a damaged file is repaired from the spare, PIN included', async (t) => {
  const dir = tempDir(t);
  const app = { getPath: () => dir };
  const make = () => createStore({ app, log: () => {} });
  const a = make();
  assert.equal((await a.load()).firstRun, true);
  assert.match((await a.setPin('123456')).error, /simple/);
  assert.equal((await a.setPin('839201')).ok, true);
  a.save({ machineName: 'Desk <1>', keepAwake: false, nonsense: 1 });
  assert.ok(!fs.readFileSync(path.join(dir, 'settings.json'), 'utf8').includes('839201'));
  for (const damage of ['', '{"machineName":"De', '[]']) {
    fs.writeFileSync(path.join(dir, 'settings.json'), damage);
    const b = make();
    assert.equal((await b.load()).firstRun, false);
    assert.equal(b.settings.machineName, 'Desk 1');
    assert.equal(b.settings.keepAwake, false);
    assert.equal(await b.verifyPin('839201'), true);
    assert.equal(await b.verifyPin('839202'), false);
  }
});

test('mac: names the right page for each macOS, and notices a permission being given', () => {
  assert.equal(guide('15.6').page, 'Accessibility');
  assert.equal(guide('26.1').page, 'Accessibility');
  assert.equal(guide('27.0').page, 'Device Control and Data Access');
  assert.equal(guide('27.3').page, 'System & App Protection Override');
  assert.equal(guide('28.0').page, 'System & App Protection Override');
  assert.deepEqual(['13.6', '14.1', '14.2', '15.0', '27.3', ''].map(canShareSound), [false, false, true, true, true, false]);
  let trusted = false;
  const seen = [];
  const prefs = { isTrustedAccessibilityClient: () => trusted, getMediaAccessStatus: () => 'granted' };
  const a = createMacAccess({ platform: 'darwin', osVersion: '27.3', systemPreferences: prefs, onChange: (s) => seen.push(s) });
  assert.equal(a.state.control, false);
  a.check();
  assert.equal(seen.length, 0);
  trusted = true;
  a.check();
  assert.deepEqual([seen[0].control, seen[0].restart], [true, true]);
  assert.deepEqual(createMacAccess({ platform: 'win32', osVersion: '10', systemPreferences: {}, onChange() {} }).state, { control: true, screen: true, restart: false });
});

test('screens: the pointer lands on real pixels, also with scaling and a second screen', () => {
  const displays = [
    { id: 1, bounds: { x: 0, y: 0, width: 1536, height: 864 }, scaleFactor: 1.25 },
    { id: 2, bounds: { x: -1280, y: 0, width: 1280, height: 1024 }, scaleFactor: 1, label: 'Side' }
  ];
  const screen = {
    getAllDisplays: () => displays, getPrimaryDisplay: () => displays[0],
    dipToScreenRect: (_w, b) => (b.x < 0 ? b : { x: 0, y: 0, width: 1920, height: 1080 })
  };
  const s = createScreens({ screen, desktopCapturer: {}, displayModes: { supported: false }, platform: 'win32' });
  assert.deepEqual(s.toScreenPoint(1, 1), { x: 1919, y: 1079 });
  assert.deepEqual(s.list().map((d) => [d.index, d.label, d.primary, d.pixels.width]), [[1, 'Display 1', true, 1920], [2, 'Side', false, 1280]]);
  assert.equal(s.select('nope'), '1');
  assert.equal(s.select(2), '2');
  assert.deepEqual(s.toScreenPoint(0, 0), { x: -1280, y: 0 });
  displays.pop();
  s.refresh();
  assert.equal(s.activeId, '1');
});

test('addresses: Tailscale first, virtual networks left out', () => {
  const ip = (address) => [{ family: 'IPv4', address, internal: false }];
  assert.deepEqual(localAddresses(3000, { Ethernet: ip('192.168.1.5'), 'vEthernet (WSL)': ip('172.20.0.1'), utun4: ip('100.101.1.2'), Dead: ip('169.254.1.1') }).map((a) => a.url),
    ['http://100.101.1.2:3000', 'http://192.168.1.5:3000']);
});

test('screens: a Mac that never answers (no permission yet) is an error, not an endless wait', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const display = { id: 1, bounds: { x: 0, y: 0, width: 100, height: 100 }, scaleFactor: 1 };
  const s = createScreens({
    screen: { getPrimaryDisplay: () => display, getAllDisplays: () => [display] },
    desktopCapturer: { getSources: () => new Promise(() => {}) }, displayModes: { supported: false }, mayRecord: () => false, platform: 'darwin'
  });
  const asked = assert.rejects(s.source(), /didn’t answer/);
  t.mock.timers.tick(2500);
  await asked;
});
