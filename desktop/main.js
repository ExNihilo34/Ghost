// NeonJump 1.0.4 — desktop app (Electron main process).
const {
  app, BrowserWindow, desktopCapturer, session, ipcMain, screen, clipboard,
  Tray, Menu, nativeImage, powerSaveBlocker, shell, powerMonitor, dialog
} = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const { mouse, keyboard, Point, Button, Key } = require('@nut-tree-fork/nut-js');
const { startServer } = require('./server');

const PORT = Number(process.env.NEONJUMP_PORT) || 3000;
const START_HIDDEN = process.argv.includes('--hidden');

mouse.config.autoDelayMs = 0;
keyboard.config.autoDelayMs = 0;

// ---------- Single instance ----------
if (!app.requestSingleInstanceLock()) {
  app.quit();
  return;
}

// ---------- Settings (saved in the user's AppData folder) ----------
const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');
const DEFAULT_SETTINGS = {
  machineId: (os.hostname() || 'my-pc').toLowerCase().replace(/[^a-z0-9-]/g, '-').slice(0, 32),
  pin: '',
  autoHost: true,
  startWithWindows: process.platform === 'win32' // a Mac/Linux copy is usually just a viewer
};
let settings = { ...DEFAULT_SETTINGS };

function loadSettings() {
  try {
    settings = { ...DEFAULT_SETTINGS, ...JSON.parse(fs.readFileSync(settingsFile(), 'utf8')) };
  } catch { settings = { ...DEFAULT_SETTINGS }; }
}

function saveSettings(patch) {
  const allowed = ['machineId', 'pin', 'autoHost', 'startWithWindows'];
  for (const k of allowed) if (k in patch) settings[k] = patch[k];
  settings.machineId = String(settings.machineId || '').trim().slice(0, 64);
  settings.pin = String(settings.pin || '').trim().slice(0, 64);
  settings.autoHost = !!settings.autoHost;
  settings.startWithWindows = !!settings.startWithWindows;
  try {
    fs.mkdirSync(path.dirname(settingsFile()), { recursive: true });
    fs.writeFileSync(settingsFile(), JSON.stringify(settings, null, 2));
  } catch (err) { console.error('Could not save settings:', err.message); }
  applyLoginItem();
  return settings;
}

function applyLoginItem() {
  if (process.platform !== 'win32' && process.platform !== 'darwin') return;
  if (!app.isPackaged) return; // don't register the dev copy
  app.setLoginItemSettings({ openAtLogin: settings.startWithWindows, args: ['--hidden'] });
}

// ---------- Window, tray, keep-awake ----------
let mainWin = null;
let tray = null;
let quitting = false;
let serverReady = false; // the window only ever loads NeonJump's own page
let hosting = false;
let keepAwakeId = null;
let activeDisplayId = null;
let lastClipboardText = '';
const hostToken = crypto.randomBytes(24).toString('hex');

const iconPath = () => path.join(__dirname, 'build', 'icon.png');

function showWindow() {
  if (!serverReady) return;
  if (!mainWin || mainWin.isDestroyed()) return createWindow(true);
  mainWin.show();
  mainWin.focus();
}

function createTray() {
  if (tray) return;
  let img = nativeImage.createFromPath(iconPath());
  if (!img.isEmpty()) img = img.resize({ width: 16, height: 16 });
  tray = new Tray(img);
  tray.setToolTip('NeonJump');
  tray.on('click', showWindow);
  updateTrayMenu();
}

function updateTrayMenu() {
  if (!tray) return;
  tray.setToolTip(hosting ? 'NeonJump — sharing this PC' : 'NeonJump');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: hosting ? 'Sharing this PC' : 'Not sharing', enabled: false },
    { label: 'Open NeonJump', click: showWindow },
    { label: 'Release stuck keys and mouse', click: () => queueInput(releaseAll) },
    { type: 'separator' },
    { label: 'Quit NeonJump', click: () => { quitting = true; app.quit(); } }
  ]));
}

function setHosting(on) {
  hosting = !!on;
  if (hosting && keepAwakeId === null) {
    keepAwakeId = powerSaveBlocker.start('prevent-app-suspension'); // PC won't go to sleep
  } else if (!hosting && keepAwakeId !== null) {
    powerSaveBlocker.stop(keepAwakeId);
    keepAwakeId = null;
  }
  updateTrayMenu();
}

function createWindow(show = true) {
  mainWin = new BrowserWindow({
    width: 1200,
    height: 780,
    show,
    backgroundColor: '#070b12',
    icon: iconPath(),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false // keep sharing smoothly while minimised to the tray
    }
  });

  // 127.0.0.1, not localhost: the window may try IPv6 (::1) first for localhost,
  // where another program could be listening; NeonJump's server is on IPv4.
  mainWin.loadURL(`http://127.0.0.1:${PORT}/`);

  // Never let the app window wander off to other websites.
  mainWin.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  mainWin.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith(`http://127.0.0.1:${PORT}/`)) e.preventDefault();
  });

  // Closing the window keeps NeonJump running in the tray so the PC stays reachable.
  mainWin.on('close', (e) => {
    if (!quitting) {
      e.preventDefault();
      mainWin.hide();
    }
  });
}

function startClipboardWatch() {
  lastClipboardText = clipboard.readText();
  setInterval(() => {
    if (!mainWin || mainWin.isDestroyed()) return;
    const current = clipboard.readText();
    if (current && current !== lastClipboardText) {
      lastClipboardText = current;
      mainWin.webContents.send('host-clipboard', current);
    }
  }, 800);
}

// ---------- Displays ----------
async function getDisplayList() {
  const displays = screen.getAllDisplays();
  const sources = await desktopCapturer.getSources({ types: ['screen'] });
  return displays.map((d, idx) => {
    const matched = sources.find((s) => s.display_id === String(d.id)) || sources[idx];
    return {
      id: String(d.id),
      sourceId: matched ? matched.id : null,
      label: d.label || `Display ${idx + 1} (${d.bounds.width}x${d.bounds.height})`,
      bounds: d.bounds
    };
  });
}

function getActiveDisplay() {
  const displays = screen.getAllDisplays();
  return displays.find((d) => String(d.id) === activeDisplayId) || screen.getPrimaryDisplay();
}

function localAddresses() {
  const out = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    for (const a of list || []) {
      if (a.family !== 'IPv4' || a.internal) continue;
      const tailscale = a.address.startsWith('100.') || /tailscale/i.test(name);
      out.push({ address: `${a.address}:${PORT}`, kind: tailscale ? 'tailscale' : 'home' });
    }
  }
  return out.sort((a, b) => (a.kind === 'tailscale' ? -1 : 1) - (b.kind === 'tailscale' ? -1 : 1));
}

// ---------- Remote input ----------
const BUTTON_MAP = { 0: Button.LEFT, 1: Button.MIDDLE, 2: Button.RIGHT };
const SPECIAL_KEYS = {
  Enter: Key.Enter, Backspace: Key.Backspace, Tab: Key.Tab, Escape: Key.Escape,
  ' ': Key.Space, ArrowUp: Key.Up, ArrowDown: Key.Down, ArrowLeft: Key.Left,
  ArrowRight: Key.Right, Shift: Key.LeftShift, Control: Key.LeftControl,
  Alt: Key.LeftAlt, AltGraph: Key.RightAlt, Meta: Key.LeftSuper, OS: Key.LeftSuper,
  Delete: Key.Delete, Insert: Key.Insert, Home: Key.Home, End: Key.End,
  PageUp: Key.PageUp, PageDown: Key.PageDown, CapsLock: Key.CapsLock,
  PrintScreen: Key.Print, ContextMenu: Key.Menu
};
for (let i = 1; i <= 12; i++) SPECIAL_KEYS[`F${i}`] = Key[`F${i}`];
for (const k of Object.keys(SPECIAL_KEYS)) if (SPECIAL_KEYS[k] === undefined) delete SPECIAL_KEYS[k];

const MODIFIERS = new Set(['Shift', 'Control', 'Alt', 'AltGraph', 'Meta', 'OS']);
const heldKeys = new Set();     // keys currently held down by the remote viewer
const heldButtons = new Set();
const lastPressAt = {};
const ignoredPress = new Set();

// A plain character typed while Ctrl/Alt/Win is held must be sent as a real key,
// otherwise shortcuts like Ctrl+C don't work.
function keyForChar(ch) {
  if (/^[a-z]$/i.test(ch)) return Key[ch.toUpperCase()];
  if (/^[0-9]$/.test(ch)) return Key[`Num${ch}`];
  return undefined;
}

function shortcutModifierHeld() {
  return ['Control', 'Alt', 'Meta', 'OS'].some((m) => heldKeys.has(m));
}

async function releaseAll() {
  for (const k of [...heldKeys]) {
    const key = SPECIAL_KEYS[k] ?? keyForChar(k);
    heldKeys.delete(k);
    if (key !== undefined) { try { await keyboard.releaseKey(key); } catch {} }
  }
  for (const b of [...heldButtons]) {
    heldButtons.delete(b);
    try { await mouse.releaseButton(BUTTON_MAP[b]); } catch {}
  }
}

function toScreenPoint(nx, ny) {
  const { x: ox, y: oy, width, height } = getActiveDisplay().bounds;
  const dip = {
    x: Math.round(ox + Math.max(0, Math.min(1, nx)) * (width - 1)),
    y: Math.round(oy + Math.max(0, Math.min(1, ny)) * (height - 1))
  };
  // Windows display scaling (125%, 150%...): convert to real pixels.
  if (process.platform === 'win32' && typeof screen.dipToScreenPoint === 'function') {
    return screen.dipToScreenPoint(dip);
  }
  return dip;
}

let scrollRemainder = 0;
async function scroll(deltaY) {
  const d = Number(deltaY) || 0;
  if (!d) return;
  if (process.platform === 'linux') {
    // X11 scrolls one notch per unit; browsers report ~100px per notch.
    scrollRemainder += d / 100;
    const notches = Math.trunc(scrollRemainder);
    if (!notches) return;
    scrollRemainder -= notches;
    if (notches > 0) await mouse.scrollDown(Math.min(notches, 10));
    else await mouse.scrollUp(Math.min(-notches, 10));
    return;
  }
  if (process.platform === 'win32') {
    // Windows: 120 units = one wheel notch. Many apps ignore anything smaller, so
    // add up small trackpad steps and only send whole notches.
    scrollRemainder += d * 1.2;
    const notches = Math.trunc(scrollRemainder / 120);
    if (!notches) return;
    scrollRemainder -= notches * 120;
    const units = Math.min(Math.abs(notches), 10) * 120;
    if (notches > 0) await mouse.scrollDown(units);
    else await mouse.scrollUp(units);
    return;
  }
  // macOS: pixels.
  const px = Math.max(-1200, Math.min(1200, Math.round(d)));
  if (px > 0) await mouse.scrollDown(px);
  else if (px < 0) await mouse.scrollUp(-px);
}

// Inputs run one at a time, in order, so fast typing doesn't get scrambled.
let inputQueue = Promise.resolve();
function queueInput(fn) {
  inputQueue = inputQueue.then(fn).catch((err) => console.error('Input injection error:', err.message));
}

async function handleInput(evt) {
  if (!evt || typeof evt !== 'object') return;
  switch (evt.type) {
    case 'mousemove': {
      const p = toScreenPoint(Number(evt.x), Number(evt.y));
      await mouse.setPosition(new Point(p.x, p.y));
      break;
    }
    case 'mousedown': {
      // Ignore a press while that button is already down, or one that repeats within
      // 60 ms of the last press: Windows would turn either into a double-click.
      const b = evt.button;
      if (BUTTON_MAP[b] === undefined) break;
      const now = Date.now();
      if (heldButtons.has(b) || now - (lastPressAt[b] || 0) < 60) { ignoredPress.add(b); break; }
      lastPressAt[b] = now;
      heldButtons.add(b);
      await mouse.pressButton(BUTTON_MAP[b]);
      break;
    }
    case 'mouseup': {
      const b = evt.button;
      if (BUTTON_MAP[b] === undefined) break;
      if (ignoredPress.delete(b)) break;
      if (!heldButtons.delete(b)) break;
      await mouse.releaseButton(BUTTON_MAP[b]);
      break;
    }
    case 'wheel':
      await scroll(evt.deltaY);
      break;
    case 'keydown': {
      const k = String(evt.key || '');
      if (SPECIAL_KEYS[k] !== undefined) {
        heldKeys.add(k);
        await keyboard.pressKey(SPECIAL_KEYS[k]);
      } else if (k.length >= 1 && [...k].length === 1) {
        const real = shortcutModifierHeld() ? keyForChar(k) : undefined;
        if (real !== undefined) { heldKeys.add(k); await keyboard.pressKey(real); }
        else await keyboard.type(k);
      }
      break;
    }
    case 'keyup': {
      const k = String(evt.key || '');
      const key = SPECIAL_KEYS[k] ?? (heldKeys.has(k) ? keyForChar(k) : undefined);
      if (key !== undefined && heldKeys.has(k)) {
        heldKeys.delete(k);
        await keyboard.releaseKey(key);
      }
      // Some keyboards (e.g. Mac Cmd+key) never send keyup for the letter: clear it with the modifier.
      if (MODIFIERS.has(k) && !shortcutModifierHeld()) {
        for (const h of [...heldKeys]) {
          if (!MODIFIERS.has(h) && keyForChar(h) !== undefined) {
            heldKeys.delete(h);
            await keyboard.releaseKey(keyForChar(h));
          }
        }
      }
      break;
    }
    case 'release-all':
      ignoredPress.clear();
      scrollRemainder = 0;
      await releaseAll();
      break;
  }
}

// ---------- IPC from the window ----------
ipcMain.handle('get-host-info', () => ({
  token: hostToken,
  settings,
  platform: process.platform,
  addresses: localAddresses(),
  startHidden: START_HIDDEN
}));

ipcMain.handle('save-settings', (_, patch) => saveSettings(patch || {}));
ipcMain.on('hosting-state', (_, on) => setHosting(on));

ipcMain.handle('get-displays', async () => {
  const list = await getDisplayList();
  return { displays: list, activeId: activeDisplayId };
});

ipcMain.handle('select-display', async (_, displayId) => {
  const exists = screen.getAllDisplays().some((d) => String(d.id) === String(displayId));
  if (exists) activeDisplayId = String(displayId);
  return { activeId: activeDisplayId };
});

ipcMain.on('set-clipboard', (_, text) => {
  if (typeof text === 'string' && text.length < 1_000_000 && text !== lastClipboardText) {
    lastClipboardText = text;
    clipboard.writeText(text);
  }
});

// Safety net: if anything is held down and the remote device has gone quiet for
// 4 seconds (it went to sleep, lost its connection, or its browser tab closed),
// let go of everything so the PC never stays stuck with a key or button pressed.
let lastRemoteActivity = 0;
setInterval(() => {
  if ((heldKeys.size || heldButtons.size) && Date.now() - lastRemoteActivity > 4000) {
    console.log('Remote device went quiet: releasing held keys and buttons');
    queueInput(releaseAll);
  }
}, 1000);

ipcMain.on('remote-input', (_, evt) => {
  if (!hosting && evt?.type !== 'release-all') return;
  lastRemoteActivity = Date.now();
  if (evt?.type === 'ping') return; // "still here" signal from the viewer
  queueInput(() => handleInput(evt));
});

// ---------- Start-up ----------
app.on('second-instance', showWindow);
// macOS: clicking the Dock icon, or opening the app again, brings the window back.
app.on('activate', () => { if (mainWin) showWindow(); });

app.whenReady().then(async () => {
  loadSettings();
  applyLoginItem();

  const server = await startServer({ port: PORT, hostToken });
  if (!server) {
    // Never open the window on another program's page: it would get control of this PC.
    console.error(`NeonJump could not start: port ${PORT} is busy.`);
    dialog.showErrorBox('NeonJump',
      `NeonJump could not start because another program is using port ${PORT}.\n\n` +
      'Close that program, then open NeonJump again.');
    quitting = true;
    app.quit();
    return;
  }
  serverReady = true;

  activeDisplayId = String(screen.getPrimaryDisplay().id);

  session.defaultSession.setDisplayMediaRequestHandler(async (request, callback) => {
    try {
      const sources = await desktopCapturer.getSources({ types: ['screen'] });
      const displays = screen.getAllDisplays();
      const idx = displays.findIndex((d) => String(d.id) === activeDisplayId);
      const source =
        sources.find((s) => s.display_id === activeDisplayId) ||
        sources[idx >= 0 ? idx : 0] ||
        sources[0];
      // System-audio capture is only supported on Windows.
      const audio = process.platform === 'win32' ? { audio: 'loopback' } : {};
      callback(source ? { video: source, ...audio } : {});
    } catch {
      callback({});
    }
  });

  // Let go of everything if the PC locks or goes to sleep.
  for (const ev of ['lock-screen', 'suspend', 'shutdown']) {
    powerMonitor.on(ev, () => queueInput(releaseAll));
  }

  createTray();
  createWindow(!START_HIDDEN);
  startClipboardWatch();
});

app.on('before-quit', () => { quitting = true; });

app.on('window-all-closed', () => {
  // Stay alive in the tray.
});
