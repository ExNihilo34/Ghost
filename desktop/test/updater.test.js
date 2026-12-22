// Checks Ghost's self-updater without touching the internet: run with `node --test desktop/test/`.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { EventEmitter } = require('events');
const { createUpdater, isNewer, pickAsset } = require('../updater');

const body = Buffer.from('pretend installer');
const goodDigest = `sha256:${crypto.createHash('sha256').update(body).digest('hex')}`;

function fakeGitHub(digest, tag = 'v1.2.0') {
  const calls = [];
  const fetch = async (url, opts) => {
    calls.push({ url, opts });
    if (url.endsWith('/releases/latest')) {
      return new Response(JSON.stringify({ tag_name: tag, html_url: 'https://example.invalid/r', body: 'notes',
        assets: [{ name: `Ghost-Setup-${tag.slice(1)}.exe`, id: 7, size: body.length, digest }] }), { status: 200 });
    }
    if (url.includes('/releases/assets/7')) return new Response(null, { status: 302, headers: { location: 'https://files.example.invalid/x' } });
    if (url === 'https://files.example.invalid/x') return new Response(body, { status: 200, headers: { 'content-length': String(body.length) } });
    return new Response('', { status: 500 });
  };
  fetch.calls = calls;
  return fetch;
}

function make(o) {
  return createUpdater({
    version: '1.1.0', platform: 'win32', arch: 'x64', dir: fs.mkdtempSync(path.join(os.tmpdir(), 'ghost-upd-')),
    isPackaged: () => true, autoInstall: () => false, isBusy: () => false, onChange: () => {}, log: () => {}, ...o
  });
}

test('compares versions', () => {
  assert.ok(isNewer('1.2.0', '1.1.0'));
  assert.ok(isNewer('1.10.0', '1.9.9'));
  assert.ok(!isNewer('1.1.0', '1.1.0'));
  assert.ok(!isNewer('1.0.9', '1.1.0'));
  assert.ok(!isNewer('nonsense', '1.0.0'));
});

test('picks the right file for each computer', () => {
  const a = [{ name: 'Ghost-Setup-1.2.0.exe' }, { name: 'Ghost-1.2.0-arm64.dmg' }, { name: 'Ghost-1.2.0.dmg' }, { name: 'Ghost-1.2.0.AppImage' }];
  assert.equal(pickAsset(a, '1.2.0', 'win32').name, 'Ghost-Setup-1.2.0.exe');
  assert.equal(pickAsset(a, '1.2.0', 'darwin', 'arm64').name, 'Ghost-1.2.0-arm64.dmg');
  assert.equal(pickAsset(a, '1.2.0', 'darwin', 'x64').name, 'Ghost-1.2.0.dmg');
  assert.equal(pickAsset(a, '1.2.0', 'linux').name, 'Ghost-1.2.0.AppImage');
});

test('downloads and checks a newer Windows installer', async () => {
  const fetch = fakeGitHub(goodDigest);
  const u = make({ fetch, getToken: () => 'key' });
  const s = await u.check();
  assert.equal(s.phase, 'ready');
  assert.equal(s.latest, '1.2.0');
  // The key only ever goes to GitHub's API, never to the file server.
  for (const c of fetch.calls) if (!c.url.startsWith('https://api.github.com/')) assert.ok(!c.opts.headers.Authorization);
});

test('throws away a damaged download', async () => {
  const u = make({ fetch: fakeGitHub(`sha256:${'0'.repeat(64)}`) });
  const s = await u.check();
  assert.equal(s.phase, 'error');
  assert.match(s.error, /damaged/);
});

test('stays put when already up to date, and never goes back a version', async () => {
  assert.equal((await make({ version: '1.2.0', fetch: fakeGitHub(goodDigest) }).check()).phase, 'up-to-date');
  assert.equal((await make({ version: '1.3.0', fetch: fakeGitHub(goodDigest) }).check()).phase, 'up-to-date');
});

test('Mac and Linux get a download link instead', async () => {
  assert.equal((await make({ platform: 'darwin', arch: 'arm64', fetch: fakeGitHub(goodDigest) }).check()).phase, 'manual');
});

test('a copy that was not installed does not update', async () => {
  assert.equal((await make({ isPackaged: () => false, fetch: fakeGitHub(goodDigest) }).check()).phase, 'dev');
});

test('an installer that ends without updating is reported, and not started again by itself', async (t) => {
  const started = [];
  const u = make({
    autoInstall: () => true,
    fetch: fakeGitHub(goodDigest),
    spawn: (file) => { const child = new EventEmitter(); child.unref = () => {}; started.push({ file, child }); return child; }
  });
  await u.check();
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: Date.now() });
  u.start();
  t.mock.timers.tick(2 * 60 * 1000);
  await u.check();                       // the check at start-up has begun: wait for it
  t.mock.timers.tick(3 * 60 * 1000);
  assert.equal(started.length, 1);
  assert.equal(u.state.phase, 'installing');
  started[0].child.emit('exit', 2);
  t.mock.timers.tick(5000);
  assert.equal(u.state.phase, 'ready');
  assert.match(u.state.error, /didn’t install.*code 2/);
  t.mock.timers.tick(10 * 60 * 1000);
  assert.equal(started.length, 1, 'not again by itself');
  assert.equal(u.install(), true, 'but Update now still works');
  assert.equal(started.length, 2);
  u.stop();
});
