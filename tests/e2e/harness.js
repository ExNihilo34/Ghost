// Runs the real Ghost app, connects the real viewer to it, and shows what arrives on the
// computer being controlled. Needs a screen: on Linux run it with `xvfb-run -a`.
//
// GHOST_APP can point at an installed Ghost to test that instead of the source code.
'use strict';

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright');
const { createStore } = require('../../desktop/settings');

const DESKTOP = path.join(__dirname, '..', '..', 'desktop');
const PIN = '739154';           // only for the throwaway copy of Ghost started here
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** Asks again and again until fn returns something, and says what was missing if it never does. */
async function until(what, fn, ms = 5000) {
  const end = Date.now() + ms;
  let last;
  for (;;) {
    try { last = await fn(); if (last) return last; } catch (err) { last = err.message; }
    if (Date.now() > end) throw new Error(`Waited too long for ${what} (last: ${JSON.stringify(last)})`);
    await wait(40);
  }
}

async function start({ port = 3900 + Math.floor(Math.random() * 90), env = {} } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ghost-e2e-'));
  for (const d of ['userData', 'downloads']) fs.mkdirSync(path.join(dir, d));
  const store = createStore({ app: { getPath: (n) => path.join(dir, n) }, log: () => {} });
  await store.load();
  store.save({ machineName: 'Test computer', startAtLogin: false, autoUpdate: false, shareSound: true });
  await store.setPin(PIN);
  if (process.env.GHOST_E2E_SOUND) store.note({ macSoundIn: require(path.join(DESKTOP, 'package.json')).version });   // someone will answer macOS's question

  // ---------- Ghost itself ----------
  const [program, args] = process.env.GHOST_APP ? [process.env.GHOST_APP, []] : [require(path.join(DESKTOP, 'node_modules', 'electron')), [DESKTOP]];
  if (process.platform === 'linux') args.push('--no-sandbox', '--disable-gpu');
  const output = [];
  const app = spawn(program, [...args, '--hidden'], {
    env: { ...process.env, GHOST_PORT: String(port), GHOST_UPDATE_TEST: '1', GHOST_UPDATE_API: 'http://127.0.0.1:9', GHOST_TEST_DIR: dir, ...env },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  for (const s of [app.stdout, app.stderr]) s.on('data', (d) => output.push(String(d)));
  const gone = new Promise((r) => app.on('exit', (code, signal) => r({ code, signal })));
  const base = `http://127.0.0.1:${port}`;
  const info = async () => (await fetch(`${base}/api/info`)).json();

  // ---------- a window on the controlled computer, and the viewer ----------
  let targetBrowser;
  let viewerBrowser;
  async function stop() {
    await Promise.allSettled([viewerBrowser && viewerBrowser.close(), targetBrowser && targetBrowser.close()]);
    app.kill();
    const done = await Promise.race([gone, wait(8000)]);
    if (!done) app.kill('SIGKILL');
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    return done;
  }
  const log = () => { try { return fs.readFileSync(path.join(dir, 'userData', 'logs', 'ghost.log'), 'utf8'); } catch { return output.join(''); } };

  try {
    await until('Ghost to share its screen', async () => (await info()).sharing, 40000);
    targetBrowser = await chromium.launch({ headless: false, args: ['--kiosk', '--window-position=0,0', `--window-size=${process.env.TARGET_SIZE || '1280,900'}`, '--no-first-run', '--disable-infobars'] });
    const target = await (await targetBrowser.newContext({ viewport: null })).newPage();
    await target.goto(`file://${path.join(__dirname, 'target.html')}`);
    viewerBrowser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
    return { base, port, dir, app, gone, info, log, output, stop, target, viewerBrowser, downloads: path.join(dir, 'downloads', 'Ghost') };
  } catch (err) {
    console.error(log());
    await stop();
    throw err;
  }
}

/** Opens the viewer as a computer or phone and connects. Without a pin it stops at the PIN question. */
async function connect(g, { pin = PIN, context = {}, settings = {}, takeOver = false } = {}) {
  const ctx = await g.viewerBrowser.newContext({ viewport: { width: 1280, height: 800 }, permissions: ['clipboard-read', 'clipboard-write'], ...context });
  const page = await ctx.newPage();
  page.errors = [];
  page.on('pageerror', (e) => page.errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') page.errors.push(m.text()); });
  await page.addInitScript(([addr, p, set]) => {
    if (localStorage.getItem('ghost.computers')) return;
    localStorage.setItem('ghost.computers', JSON.stringify([{ id: 'e2e', name: 'Test computer', addr, pin: p }]));
    localStorage.setItem('ghost.settings', JSON.stringify({ rain: false, ...set }));
    localStorage.setItem('ghost.tip.gestures', '1');
  }, [g.base, pin, settings]);
  await page.goto(g.base);
  await page.locator('.computer').first().click();
  if (takeOver) await page.getByRole('button', { name: 'Take over' }).click();
  if (pin) await live(page);
  return page;
}

const live = (page) => page.waitForFunction(() => session && session.live && document.getElementById('screen').videoWidth > 0, null, { timeout: 15000 });

module.exports = { start, connect, live, until, wait, PIN };
