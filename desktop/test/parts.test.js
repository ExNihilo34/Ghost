// Checks the smaller parts of Ghost on the PC: wake-up packets, screen sizes,
// weak-connection handling, PC health. Run with `node --test desktop/test/*.test.js`.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const dgram = require('dgram');
const wol = require('../wake');
const { bestFit, menuModes, createDisplayModes } = require('../displaymode');
const adapt = require('../engine/adapt');
const { cpuPercent, createHealth } = require('../health');
const { createUpdater } = require('../updater');

test('wake: understands network card addresses however they are written', () => {
  assert.equal(wol.cleanMac('AA-BB-CC-DD-EE-0F'), 'aa:bb:cc:dd:ee:0f');
  assert.equal(wol.cleanMac('aabb.ccdd.ee0f'), 'aa:bb:cc:dd:ee:0f');
  assert.equal(wol.cleanMac('00:00:00:00:00:00'), null);
  assert.equal(wol.cleanMac('nonsense'), null);
});

test('wake: the magic packet is 6 × FF then the address 16 times', () => {
  const p = wol.magicPacket('01:23:45:67:89:ab');
  assert.equal(p.length, 102);
  assert.ok(p.subarray(0, 6).equals(Buffer.alloc(6, 0xff)));
  for (let i = 0; i < 16; i++) assert.equal(p.subarray(6 + i * 6, 12 + i * 6).toString('hex'), '0123456789ab');
  assert.throws(() => wol.magicPacket('nope'));
});

test('wake: lists real network cards only, and where to send', () => {
  const nets = {
    Ethernet: [{ address: '192.168.1.20', netmask: '255.255.255.0', family: 'IPv4', mac: 'aa:bb:cc:00:00:01', internal: false }],
    Tailscale: [{ address: '100.101.102.103', netmask: '255.255.255.255', family: 'IPv4', mac: 'aa:bb:cc:00:00:02', internal: false }],
    'vEthernet (WSL)': [{ address: '172.20.0.1', netmask: '255.255.240.0', family: 'IPv4', mac: 'aa:bb:cc:00:00:03', internal: false }],
    lo: [{ address: '127.0.0.1', netmask: '255.0.0.0', family: 'IPv4', mac: '00:00:00:00:00:00', internal: true }]
  };
  assert.deepEqual(wol.localMacs(nets), [{ name: 'Ethernet', mac: 'aa:bb:cc:00:00:01' }]);
  assert.deepEqual(wol.broadcastAddresses(nets), ['255.255.255.255', '192.168.1.255']);
});

test('wake: really sends the packet', async () => {
  const sock = dgram.createSocket('udp4');
  await new Promise((r) => sock.bind(0, '127.0.0.1', r));
  const got = new Promise((r) => sock.once('message', r));
  await wol.wake('01:23:45:67:89:ab', { addresses: ['127.0.0.1'], ports: [sock.address().port] });
  const msg = await got;
  sock.close();
  assert.ok(msg.equals(wol.magicPacket('01:23:45:67:89:ab')));
});

const MODES = [[3840, 2160], [2560, 1440], [1920, 1200], [1920, 1080], [1680, 1050], [1600, 900], [1440, 900], [1366, 768], [1280, 1024], [1280, 800], [1280, 720], [1024, 768], [800, 600]]
  .map(([width, height]) => ({ width, height }));

test('screen size: picks a size that suits the device', () => {
  // iPhone 15 held sideways (852×393 points, doubled): a wide, modest size, not 4K.
  const phone = bestFit(MODES, { width: 786, height: 1704 });
  assert.ok(phone.width <= 1920 && phone.width / phone.height > 1.7, JSON.stringify(phone));
  // A 16:10 MacBook gets a 16:10 size.
  const mac = bestFit(MODES, { width: 2940, height: 1912 });
  assert.ok(Math.abs(mac.width / mac.height - 1.6) < 0.05 || mac.width >= 2560, JSON.stringify(mac));
  // A 4:3 iPad gets a 4:3-ish size.
  const pad = bestFit(MODES, { width: 2048, height: 1536 });
  assert.ok(pad.width / pad.height < 1.4, JSON.stringify(pad));
  assert.equal(bestFit([], { width: 100, height: 100 }), null);
  assert.equal(bestFit(MODES, { width: 0, height: 0 }), null);
});

test('screen size: the menu list is short, biggest first, never tiny', () => {
  const list = menuModes(MODES, 8);
  assert.ok(list.length <= 8);
  assert.deepEqual(list[0], { width: 3840, height: 2160 });
  assert.ok(list.every((m) => m.width >= 1024));
});

test('screen size: remembers what it changed and puts it back', async () => {
  const calls = [];
  const dm = createDisplayModes({ run: async (args) => { calls.push(args.join(' ')); return { ok: true, width: 1280, height: 720 }; } });
  assert.equal(dm.hasChanges(), false);
  await dm.set('\\\\.\\DISPLAY1', 1280, 720);
  assert.ok(dm.isChanged('\\\\.\\DISPLAY1'));
  await dm.restoreAll();
  assert.equal(dm.hasChanges(), false);
  assert.match(calls[calls.length - 1], /-Action reset/);
});

test('weak connection: frame rate steps down first, and comes back slowly', () => {
  const a = adapt.create();
  assert.equal(a.step({ limit: 'none' }), 60);
  assert.equal(a.step({ limit: 'bandwidth' }), 60);        // one bad reading isn't enough
  assert.equal(a.step({ limit: 'bandwidth' }), 30);
  assert.equal(a.step({ limit: 'bandwidth' }), 30);
  assert.equal(a.step({ limit: 'bandwidth' }), 20);
  for (let i = 0; i < 10; i++) a.step({ limit: 'cpu' });
  assert.equal(a.fps, 15);                                  // never below the last step
  for (let i = 0; i < 4; i++) assert.equal(a.step({ limit: 'none' }), 15);
  assert.equal(a.step({ limit: 'none' }), 20);             // five good readings to step back up
  for (let i = 0; i < 10; i++) a.step({ limit: 'none' });
  assert.equal(a.fps, 60);
});

test('PC health: processor share is worked out from two readings', () => {
  assert.equal(cpuPercent({ idle: 100, total: 200 }, { idle: 150, total: 400 }), 75);
  assert.equal(cpuPercent({ idle: 0, total: 0 }, { idle: 0, total: 0 }), null);
  const h = createHealth().read();
  assert.ok(h.memTotal > 0 && h.memUsed > 0 && h.memUsed <= h.memTotal);
});

test('updates: a version that failed to start on this PC is not tried again', async () => {
  const fetch = async () => new Response(JSON.stringify({ tag_name: 'v1.4.0', html_url: 'https://example.invalid', body: '', assets: [{ name: 'Ghost-Setup-1.4.0.exe', id: 1, size: 3 }] }), { status: 200 });
  const u = createUpdater({ version: '1.3.0', platform: 'win32', arch: 'x64', dir: require('os').tmpdir(), isPackaged: () => true, autoInstall: () => true, isBusy: () => false, onChange: () => {}, log: () => {}, fetch, skipVersion: () => '1.4.0' });
  const s = await u.check();
  assert.equal(s.phase, 'up-to-date');
  assert.equal(s.skipped, '1.4.0');
});
