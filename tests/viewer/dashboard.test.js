// Ghost's own window, with a pretend app behind it.
'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require('playwright');
const { guide } = require('../../desktop/macaccess');

const PAGE = pathToFileURL(path.join(__dirname, '..', '..', 'desktop', 'dashboard', 'index.html')).href;
const HOUR = 3600000;
const state = (over = {}) => ({
  version: '9.9.9', name: 'Study', platform: 'win32', canShareSound: true, hasPin: true, serverError: null, wantSharing: true, sharing: true,
  prefs: { autoShare: true, startAtLogin: true, keepAwake: true, shareSound: true, clipboardSync: true, notifyOnConnect: true, autoUpdate: true },
  update: { phase: 'up-to-date', checkedAt: Date.now() }, access: { control: true, screen: true }, recent: [], session: null,
  addresses: [{ kind: 'lan', url: 'http://192.168.1.5:3000' }], tailscale: { installed: false }, ...over
});

let browser;
before(async () => { browser = await chromium.launch(); });
after(() => browser.close());

async function open(st) {
  const page = await browser.newPage({ viewport: { width: 1000, height: 900 } });
  page.errors = [];
  page.on('pageerror', (e) => page.errors.push(e.message));
  await page.addInitScript((first) => {
    window.asked = [];
    const known = { platform: first.platform, state: async () => first, onState: (fn) => { window.push = fn; } };
    window.ghost = new Proxy(known, { get: (t, name) => t[name] || (async (...args) => { window.asked.push([name, ...args]); return { ok: true }; }) });
  }, st);
  await page.goto(PAGE);
  await page.waitForFunction(() => document.getElementById('version').textContent);
  // Keys pressed before a page has been drawn once are thrown away by the browser.
  await page.evaluate(() => new Promise((r) => { requestAnimationFrame(() => requestAnimationFrame(r)); }));
  return page;
}

test('a Mac that hasn’t allowed Ghost shows the steps, and the buttons that help', async () => {
  const st = state({ platform: 'darwin', access: { control: false, screen: true, guide: guide('27.3') } });
  const page = await open(st);
  const card = page.locator('#access');
  await card.getByText('System & App Protection Override').first().waitFor();
  await card.getByRole('button', { name: 'Open System Settings' }).click();
  await page.evaluate((next) => window.push(next), { ...st, access: { control: true, screen: true, restart: true } });
  await card.getByRole('button', { name: 'Restart Ghost' }).click();
  assert.deepEqual(await page.evaluate(() => window.asked), [['openPermission', 'control'], ['restart']]);
  assert.doesNotMatch(await page.locator('#dash').innerText(), /this pc/i);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test('a PC never sees the Mac steps, and lists who connected lately', async () => {
  const page = await open(state({ recent: [{ name: 'iPhone', kind: 'phone', address: '100.64.0.2', at: Date.now() - 2 * HOUR, until: Date.now() - HOUR }] }));
  assert.equal(await page.locator('#access').isVisible(), false);
  assert.match(await page.locator('#recent').innerText(), /iPhone[\s\S]*1 h 0 min[\s\S]*100\.64\.0\.2/);
  await page.close();
});

test('the first run asks for a matching PIN before it shares', async () => {
  const page = await open(state({ hasPin: false, wantSharing: false, sharing: false }));
  await page.locator('#setupPin').fill('428613');
  await page.locator('#setupPin2').fill('428614');
  await page.locator('#setupPin2').press('Enter');
  await page.getByText('The two PINs don’t match.').waitFor();
  await page.locator('#setupPin2').fill('428613');
  await page.locator('#setupPin2').press('Enter');
  await page.waitForFunction(() => window.asked.some(([name]) => name === 'setSharing'));
  assert.deepEqual((await page.evaluate(() => window.asked)).map(([name]) => name), ['setPin', 'setSharing']);
  await page.close();
});

test('a Mac waiting for the sound permission says what to do', async () => {
  const st = state({ platform: 'darwin', soundBlocked: true });
  const page = await open(st);
  const row = page.locator('#prefs .row', { hasText: 'sound' });
  assert.match(await row.innerText(), /choose Allow when it asks/);
  await page.evaluate((next) => window.push(next), { ...st, soundBlocked: false });
  await page.waitForFunction(() => /Play its sound on the connected device/.test(document.getElementById('prefs').innerText));
  assert.deepEqual(page.errors, []);
  await page.close();
});
