// Ghost: desktop app (Electron main process).
//
// Three parts work together:
//   • the server (server.js) serves the viewer and checks PINs;
//   • the engine (engine/), a hidden window, streams the screen over WebRTC;
//   • the dashboard (dashboard/) is the window you see on the PC.
'use strict';

const {
  app, BrowserWindow, desktopCapturer, session, ipcMain, screen, clipboard,
  Tray, Menu, nativeImage, powerSaveBlocker, shell, powerMonitor, Notification, dialog
} = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const { startServer } = require('./server');
const { createInput } = require('./input');
const { createStore, MIN_PIN_LENGTH } = require('./settings');
const tailscale = require('./tailscale');
const { createUpdater } = require('./updater');
const { createHealth } = require('./health');
const { createDisplayModes, bestFit, menuModes } = require('./displaymode');
const wol = require('./wake');

const APP_ID = 'com.ghost.desktop';
const PORT = Number(process.env.GHOST_PORT) || 3000;
const START_HIDDEN = process.argv.includes('--hidden');
const VERSION = app.getVersion();
const IS_WIN = process.platform === 'win32';

// Show this PC's real network addresses to WebRTC instead of private "*.local"
// names. Those names can't be looked up over Tailscale, which made connections
// from away from home unreliable.
app.commandLine.appendSwitch('disable-features', 'WebRtcHideLocalIpsWithMdns');
// Keep streaming at full speed while the dashboard is closed or minimised.
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-background-timer-throttling');

if (IS_WIN) app.setAppUserModelId(APP_ID);

if (!app.requestSingleInstanceLock()) {
  app.quit();
  return;
}

// ---------- Log file (helps when something goes wrong) ----------
const logDir = () => path.join(app.getPath('userData'), 'logs');
function log(msg) {
  const line = `${new Date().toISOString()} ${msg}`;
  console.log(line);
  try {
    const file = path.join(logDir(), 'ghost.log');
    fs.mkdirSync(logDir(), { recursive: true });
    try { if (fs.statSync(file).size > 2 * 1024 * 1024) fs.renameSync(file, path.join(logDir(), 'ghost.old.log')); } catch { /* new file */ }
    fs.appendFileSync(file, `${line}\n`);
  } catch { /* logging must never break the app */ }
}
process.on('uncaughtException', (err) => log(`Uncaught: ${err && err.stack}`));
process.on('unhandledRejection', (err) => log(`Unhandled: ${err && (err.stack || err)}`));

// ---------- State ----------
const store = createStore({ app, log });
const hostToken = crypto.randomBytes(24).toString('hex');
let serverHandle = null;
let serverError = null;
let tray = null;
let dashWin = null;
let engineWin = null;
let viewerWin = null;
let quitting = false;
let wantSharing = false;       // the user wants this PC shared
let sharing = false;           // the engine is connected and ready
let liveSession = null;        // { sessionId, device, since, stats }
let pcLocked = false;
let activeDisplayId = null;
let keepAwakeId = null;
let screenAwakeId = null;
let tsState = { installed: false };
let tsJob = null;              // secure-link progress shown in the dashboard
let firstCloseHintShown = false;
let started = false;            // start-up finished
let updater = null;
const health = createHealth();
let displayModes = null;        // set up once the app is ready
let updateState = { phase: 'idle' };

const asset = (...p) => path.join(__dirname, ...p);
const iconPath = () => asset('build', 'icon.png');

// ---------- Input ----------
let lastClipboardText = '';
function writeClipboard(text) {
  if (typeof text !== 'string' || text.length > 1_000_000) return;
  lastClipboardText = text;
  clipboard.writeText(text);
}
const input = createInput({
  screen,
  getActiveDisplay,
  setClipboard: writeClipboard,
  onCopyShortcut: () => fastPollClipboard(),
  log
});

// Safety net: if anything is held down and the remote device has gone quiet for
// 4 seconds (it slept, lost its connection, or its tab closed), let go of
// everything so this PC never stays stuck with a key or button pressed.
setInterval(() => {
  if (input.holding() && input.quietFor() > 4000) {
    log('Remote device went quiet: releasing held keys and buttons');
    input.releaseAll();
  }
}, 1000);

// ---------- Displays ----------
function getActiveDisplay() {
  const displays = screen.getAllDisplays();
  return displays.find((d) => String(d.id) === activeDisplayId) || screen.getPrimaryDisplay();
}

async function getDisplayList() {
  const displays = screen.getAllDisplays();
  const primaryId = screen.getPrimaryDisplay().id;
  let sources = [];
  try { sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } }); } catch { /* none */ }
  return displays.map((d, idx) => {
    const matched = sources.find((s) => s.display_id === String(d.id)) || sources[idx];
    const w = Math.round(d.bounds.width * d.scaleFactor);
    const h = Math.round(d.bounds.height * d.scaleFactor);
    return {
      id: String(d.id),
      sourceId: matched ? matched.id : null,
      label: d.label || `Display ${idx + 1}`,
      primary: d.id === primaryId,
      bounds: d.bounds,
      pixels: { width: w, height: h },
      index: idx + 1
    };
  });
}

// ---------- Addresses to connect to ----------
function localAddresses() {
  const out = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    for (const a of list || []) {
      if (a.family !== 'IPv4' && a.family !== 4) continue;
      if (a.internal || a.address.startsWith('169.254.')) continue;
      const ts = /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(a.address) || /tailscale/i.test(name);
      if (!ts && /vethernet|virtualbox|vmware|docker|wsl|hyper-v/i.test(name)) continue;
      out.push({ kind: ts ? 'tailscale' : 'home', host: a.address, port: PORT, url: `http://${a.address}:${PORT}` });
    }
  }
  out.sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'tailscale' ? -1 : 1));
  return out;
}

// ---------- State shared with the dashboard and tray ----------
function stateSnapshot() {
  const s = store.settings;
  return {
    version: VERSION,
    platform: process.platform,
    port: PORT,
    name: s.machineName,
    hasPin: store.hasPin(),
    minPin: MIN_PIN_LENGTH,
    prefs: {
      autoShare: s.autoShare, startAtLogin: s.startAtLogin, keepAwake: s.keepAwake,
      shareSound: s.shareSound, clipboardSync: s.clipboardSync, notifyOnConnect: s.notifyOnConnect,
      autoUpdate: s.autoUpdate
    },
    update: updateState,
    serverError,
    wantSharing,
    sharing,
    pcLocked,
    session: liveSession ? { device: liveSession.device, since: liveSession.since, stats: liveSession.stats || null } : null,
    addresses: localAddresses(),
    tailscale: { ...tsState, job: tsJob }
  };
}

let stateTimer = null;
function pushState() {
  clearTimeout(stateTimer);
  stateTimer = setTimeout(() => {
    if (dashWin && !dashWin.isDestroyed()) dashWin.webContents.send('state', stateSnapshot());
    updateTray();
  }, 30);
}

function engineConfig() {
  const s = store.settings;
  return {
    token: hostToken,
    port: PORT,
    sharing: wantSharing && !serverError && store.hasPin(),
    shareSound: IS_WIN && s.shareSound,
    clipboardSync: s.clipboardSync,
    version: VERSION,
    name: s.machineName,
    platform: process.platform
  };
}
function pushEngineConfig() {
  if (engineWin && !engineWin.isDestroyed()) engineWin.webContents.send('host:config', engineConfig());
}

function setWantSharing(on) {
  wantSharing = !!on && store.hasPin() && !serverError;
  pushEngineConfig();
  applyKeepAwake();
  pushState();
}

// ---------- Keep-awake ----------
function applyKeepAwake() {
  const s = store.settings;
  const wantSystem = wantSharing && s.keepAwake;
  if (wantSystem && keepAwakeId === null) keepAwakeId = powerSaveBlocker.start('prevent-app-suspension');
  if (!wantSystem && keepAwakeId !== null) { powerSaveBlocker.stop(keepAwakeId); keepAwakeId = null; }
  // While someone is connected, keep the screen on too, so the picture never freezes.
  const wantScreen = !!liveSession;
  if (wantScreen && screenAwakeId === null) screenAwakeId = powerSaveBlocker.start('prevent-display-sleep');
  if (!wantScreen && screenAwakeId !== null) { powerSaveBlocker.stop(screenAwakeId); screenAwakeId = null; }
}

// ---------- Clipboard: this PC → the viewer ----------
let clipTimer = null;
let fastClipUntil = 0;
function pollClipboard() {
  if (!liveSession || !store.settings.clipboardSync) return;
  let current = '';
  try { current = clipboard.readText(); } catch { return; }
  if (current && current !== lastClipboardText && current.length <= 1_000_000) {
    lastClipboardText = current;
    if (engineWin && !engineWin.isDestroyed()) engineWin.webContents.send('host:clipboard', current);
  }
}
function startClipboardWatch() {
  try { lastClipboardText = clipboard.readText(); } catch { /* ignore */ }
  clearInterval(clipTimer);
  clipTimer = setInterval(() => {
    if (Date.now() > fastClipUntil) pollClipboard();
  }, 500);
}
// Right after Ctrl+C reaches this PC, check quickly so the copy shows up on the viewer at once.
function fastPollClipboard() {
  fastClipUntil = Date.now() + 1500;
  let n = 0;
  const tick = () => {
    pollClipboard();
    if (++n < 25 && Date.now() < fastClipUntil) setTimeout(tick, 60);
  };
  setTimeout(tick, 40);
}

// ---------- Files sent from a viewer ----------
const incoming = new Map();     // id -> { stream, path, name, size, received }
function safeFileName(name) {
  let n = path.basename(String(name || 'file')).replace(/[\u0000-\u001f<>:"/\\|?*]/g, '_').replace(/^[. ]+|[. ]+$/g, '').slice(0, 120);
  if (!n || /^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(n)) n = `file-${Date.now()}`;
  return n;
}
function uniquePath(dir, name) {
  const ext = path.extname(name);
  const base = name.slice(0, name.length - ext.length);
  let candidate = path.join(dir, name);
  for (let i = 2; fs.existsSync(candidate) && i < 1000; i++) candidate = path.join(dir, `${base} (${i})${ext}`);
  return candidate;
}
function handleFileOp(op) {
  if (!op || typeof op !== 'object') return { ok: false };
  if (!liveSession) return { ok: false, error: 'No session' };
  if (op.op === 'start') {
    const size = Number(op.size) || 0;
    if (size > 8 * 1024 * 1024 * 1024) return { ok: false, error: 'Files up to 8 GB can be sent.' };
    const dir = path.join(app.getPath('downloads'), 'Ghost');
    fs.mkdirSync(dir, { recursive: true });
    const target = uniquePath(dir, safeFileName(op.name));
    const stream = fs.createWriteStream(target);
    stream.on('error', (err) => log(`File write error: ${err.message}`));
    incoming.set(String(op.id), { stream, path: target, name: path.basename(target), size, received: 0 });
    return { ok: true, savedAs: path.basename(target) };
  }
  const job = incoming.get(String(op.id));
  if (!job) return { ok: false, error: 'Unknown transfer' };
  if (op.op === 'chunk') {
    if (op.data instanceof Uint8Array || Buffer.isBuffer(op.data)) {
      job.received += op.data.length;
      job.stream.write(Buffer.from(op.data));
    }
    return { ok: true };
  }
  if (op.op === 'end') {
    incoming.delete(String(op.id));
    job.stream.end();
    log(`Received file ${job.name} (${job.received} bytes)`);
    notify(`Received ${job.name}`, `Saved in Downloads › Ghost${liveSession ? `, from ${liveSession.device.name}` : ''}.`, () => shell.showItemInFolder(job.path));
    return { ok: true, savedAs: job.name, folder: 'Downloads › Ghost' };
  }
  if (op.op === 'abort') {
    incoming.delete(String(op.id));
    job.stream.destroy();
    fs.rm(job.path, { force: true }, () => {});
    return { ok: true };
  }
  return { ok: false };
}
function abortAllFiles() {
  for (const id of [...incoming.keys()]) handleFileOp({ op: 'abort', id });
}

// ---------- Files fetched by a viewer ----------
// The person picks the files in a normal Windows "Open" window on this PC (they see
// it through the live picture), so a viewer can never browse this PC's files by itself.
const outgoing = new Map();     // id -> { fd, name, size }
let pickingFiles = false;
const MAX_PULL_BYTES = 2 * 1024 * 1024 * 1024;
async function handlePullOp(op) {
  if (!op || typeof op !== 'object' || !liveSession) return { ok: false, error: 'No session' };
  if (op.op === 'pick') {
    if (pickingFiles) return { ok: false, error: 'The file window is already open on the PC.' };
    pickingFiles = true;
    try {
      // GHOST_UPDATE_TEST=1 with GHOST_TEST_PICK lets a test stand in for the file window.
      const res = process.env.GHOST_UPDATE_TEST === '1' && process.env.GHOST_TEST_PICK
        ? { canceled: false, filePaths: process.env.GHOST_TEST_PICK.split(path.delimiter) }
        : await dialog.showOpenDialog({
        title: `Send files to ${liveSession.device.name}`,
        buttonLabel: 'Send',
        defaultPath: app.getPath('documents'),
        properties: ['openFile', 'multiSelections', 'dontAddToRecent']
      });
      if (res.canceled || !res.filePaths.length || !liveSession) return { ok: true, files: [] };
      const files = [];
      for (const file of res.filePaths.slice(0, 20)) {
        try {
          const st = fs.statSync(file);
          if (!st.isFile()) continue;
          if (st.size > MAX_PULL_BYTES) { files.push({ name: path.basename(file), size: st.size, tooBig: true }); continue; }
          const id = crypto.randomBytes(8).toString('hex');
          outgoing.set(id, { fd: fs.openSync(file, 'r'), name: path.basename(file), size: st.size });
          files.push({ id, name: path.basename(file), size: st.size });
        } catch (err) { log(`Could not open ${path.basename(file)}: ${err.message}`); }
      }
      return { ok: true, files };
    } finally { pickingFiles = false; }
  }
  const job = outgoing.get(String(op.id));
  if (!job) return { ok: false, error: 'Unknown transfer' };
  if (op.op === 'read') {
    const length = Math.max(0, Math.min(Number(op.length) || 0, 256 * 1024));
    const buf = Buffer.alloc(length);
    const n = await new Promise((resolve, reject) => fs.read(job.fd, buf, 0, length, Number(op.offset) || 0, (err, bytes) => (err ? reject(err) : resolve(bytes))));
    return { ok: true, data: new Uint8Array(buf.buffer, buf.byteOffset, n) };
  }
  if (op.op === 'close') {
    outgoing.delete(String(op.id));
    try { fs.closeSync(job.fd); } catch { /* closed */ }
    if (op.done) log(`Sent file ${job.name} (${job.size} bytes) to ${liveSession ? liveSession.device.name : 'the viewer'}`);
    return { ok: true };
  }
  return { ok: false };
}
function closeAllPulls() {
  for (const [id, job] of [...outgoing]) { outgoing.delete(id); try { fs.closeSync(job.fd); } catch { /* closed */ } }
}

// ---------- Screen size (resolution) for the connected device ----------
// Which Windows screen is the one being shown?
async function activeWindowsDisplay() {
  const res = await displayModes.list();
  if (!res || !res.ok || !Array.isArray(res.displays) || !res.displays.length) return { error: (res && res.error) || 'Windows didn’t list its screens.' };
  const d = getActiveDisplay();
  let px = d.bounds;
  try { px = screen.dipToScreenRect(null, d.bounds); } catch { /* not on Windows */ }
  const hit = res.displays.find((w) => Math.abs(w.x - px.x) <= 2 && Math.abs(w.y - px.y) <= 2)
    || (d.id === screen.getPrimaryDisplay().id ? res.displays.find((w) => w.primary) : null)
    || (res.displays.length === 1 ? res.displays[0] : null);
  return hit ? { display: hit } : { error: 'Ghost couldn’t tell which screen this is.' };
}
async function handleDisplayMode(op) {
  if (!displayModes || !displayModes.supported) return { ok: false, supported: false };
  if (!liveSession || !op || typeof op !== 'object') return { ok: false };
  const found = await activeWindowsDisplay();
  if (!found.display) return { ok: false, supported: true, error: found.error };
  const w = found.display;
  const info = () => ({ supported: true, width: w.width, height: w.height, changed: displayModes.isChanged(w.device), modes: menuModes(w.modes) });
  if (op.op === 'list') return { ok: true, ...info() };
  let res;
  if (op.op === 'reset') res = await displayModes.reset(w.device);
  else {
    const target = op.op === 'fit' ? bestFit(w.modes, { width: Number(op.width) || 0, height: Number(op.height) || 0 })
      : w.modes.find((m) => m.width === Number(op.width) && m.height === Number(op.height));
    if (!target) return { ok: false, ...info(), error: 'This screen has no size like that.' };
    if (target.width === w.width && target.height === w.height) return { ok: true, ...info(), same: true };
    res = await displayModes.set(w.device, target.width, target.height);
  }
  const after = await activeWindowsDisplay();
  const now = after.display || w;
  return { ok: !!(res && res.ok), supported: true, error: res && !res.ok ? (res.error || 'Windows refused this screen size.') : undefined,
    width: now.width, height: now.height, changed: displayModes.isChanged(now.device), modes: menuModes(now.modes) };
}
function restoreDisplays() {
  if (displayModes && displayModes.hasChanges()) displayModes.restoreAll().catch((err) => log(`Screen restore failed: ${err.message}`));
}

// ---------- Notifications ----------
function notify(title, body, onClick) {
  try {
    if (!Notification.isSupported()) return;
    const n = new Notification({ title, body, icon: iconPath(), silent: false });
    n.on('click', onClick || showDashboard);
    n.show();
  } catch (err) { log(`Notification failed: ${err.message}`); }
}

// Toasts on Windows need the Start-menu shortcut to carry Ghost's app id.
function tagStartMenuShortcut() {
  if (!IS_WIN || !app.isPackaged) return;
  const lnk = path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Ghost', 'Ghost.lnk');
  try {
    if (!fs.existsSync(lnk)) return;
    const current = shell.readShortcutLink(lnk);
    if (current.appUserModelId === APP_ID) return;
    shell.writeShortcutLink(lnk, 'update', { appUserModelId: APP_ID });
  } catch (err) { log(`Could not tag shortcut: ${err.message}`); }
}

// ---------- Server events ----------
function onServerEvent(evt) {
  if (evt.type === 'viewer-joined') {
    liveSession = { sessionId: evt.sessionId, device: evt.device, since: Date.now(), stats: null };
    log(`Connected: ${evt.device.name} ${evt.device.browser || ''} from ${evt.device.address}`);
    if (store.settings.notifyOnConnect) {
      notify(`${evt.device.name} connected`, `${evt.device.name} can now see and control this PC. Open Ghost to disconnect it.`);
    }
    startClipboardWatch();
  } else if (evt.type === 'wake') {
    // The connected device asked this PC to wake another computer on the home network.
    wol.wake(evt.mac).then(() => log(`Sent a wake-up packet to ${wol.cleanMac(evt.mac)}`), (err) => log(`Wake-up failed: ${err.message}`));
    return;
  } else if (evt.type === 'update-now') {
    // The connected device asked to update this PC (it reconnects by itself afterwards).
    if (updater && updateState.phase === 'ready') {
      log(`Update requested from ${liveSession ? liveSession.device.name : 'a viewer'}`);
      updater.install();
    }
    return;
  } else if (evt.type === 'viewer-left') {
    if (liveSession && liveSession.sessionId === evt.sessionId) {
      log(`Disconnected: ${liveSession.device.name}`);
      liveSession = null;
      input.releaseAll();
      abortAllFiles();
      closeAllPulls();
      restoreDisplays();
    }
  }
  applyKeepAwake();
  pushState();
}

// ---------- Windows ----------
function lockDownContents(win, allowedPrefix) {
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (!allowedPrefix || !url.startsWith(allowedPrefix)) e.preventDefault();
  });
}

function createEngine() {
  engineWin = new BrowserWindow({
    show: false,
    width: 320,
    height: 240,
    skipTaskbar: true,
    webPreferences: {
      preload: asset('engine', 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      backgroundThrottling: false
    }
  });
  lockDownContents(engineWin, null);
  engineWin.loadFile(asset('engine', 'engine.html'));
  engineWin.webContents.on('render-process-gone', (_e, details) => {
    log(`Streaming engine stopped (${details.reason}); restarting`);
    sharing = false;
    pushState();
    setTimeout(() => {
      if (quitting) return;
      try { engineWin.destroy(); } catch { /* ignore */ }
      createEngine();
    }, 1500);
  });
  engineWin.on('closed', () => { engineWin = null; });
}

function showDashboard() {
  if (dashWin && !dashWin.isDestroyed()) {
    if (dashWin.isMinimized()) dashWin.restore();
    dashWin.show();
    dashWin.focus();
    return;
  }
  createDashboard(true);
}

function createDashboard(show = true) {
  dashWin = new BrowserWindow({
    width: 1040,
    height: 720,
    minWidth: 860,
    minHeight: 600,
    show: false,
    title: 'Ghost',
    backgroundColor: '#000000',
    icon: iconPath(),
    autoHideMenuBar: true,
    titleBarStyle: 'hidden',
    titleBarOverlay: process.platform === 'darwin' ? undefined : { color: '#030a06', symbolColor: '#9fd3ae', height: 43 },
    trafficLightPosition: { x: 16, y: 16 },
    webPreferences: {
      preload: asset('dashboard', 'preload.js'),
      contextIsolation: true,
      sandbox: true
    }
  });
  lockDownContents(dashWin, null);
  dashWin.loadFile(asset('dashboard', 'index.html'));
  dashWin.once('ready-to-show', () => { if (show) { dashWin.show(); dashWin.focus(); } });
  dashWin.on('close', () => {
    if (quitting || firstCloseHintShown) return;
    firstCloseHintShown = true;
    if (wantSharing) notify('Ghost is still running', 'This PC stays reachable. Find Ghost by the clock (you may need to click ^).');
  });
  dashWin.on('closed', () => { dashWin = null; });
}

// A viewer on this PC, for controlling another computer that runs Ghost.
function openViewerWindow() {
  if (viewerWin && !viewerWin.isDestroyed()) { viewerWin.show(); viewerWin.focus(); return; }
  const base = `http://127.0.0.1:${PORT}/`;
  viewerWin = new BrowserWindow({
    width: 1280, height: 820, minWidth: 640, minHeight: 480,
    title: 'Ghost Viewer', backgroundColor: '#000000', icon: iconPath(), autoHideMenuBar: true,
    webPreferences: { contextIsolation: true, sandbox: true }
  });
  lockDownContents(viewerWin, base);
  viewerWin.loadURL(`${base}?local=1`);
  viewerWin.on('closed', () => { viewerWin = null; });
}

// ---------- Tray ----------
function trayImage(state) {
  const img = nativeImage.createFromPath(asset('build', `tray-${state}.png`));
  return img.isEmpty() ? nativeImage.createFromPath(iconPath()).resize({ width: 16, height: 16 }) : img;
}

function createTray() {
  if (tray) return;
  tray = new Tray(trayImage('off'));
  tray.on('click', showDashboard);
  tray.on('double-click', showDashboard);
  updateTray();
}

function updateTray() {
  if (!tray) return;
  const state = liveSession ? 'live' : sharing ? 'on' : 'off';
  tray.setImage(trayImage(state));
  const headline = serverError ? 'Ghost needs attention'
    : liveSession ? `${liveSession.device.name} is connected`
      : sharing ? 'Sharing this PC'
        : wantSharing ? 'Starting…'
          : store.hasPin() ? 'Sharing paused' : 'Set a PIN to share this PC';
  tray.setToolTip(`Ghost — ${headline}`);
  const items = [
    { label: headline, enabled: false },
    { type: 'separator' },
    { label: 'Open Ghost', click: showDashboard }
  ];
  if (store.hasPin() && !serverError) {
    items.push(wantSharing
      ? { label: 'Pause sharing', click: () => { if (liveSession && serverHandle) serverHandle.kickViewer('The PC paused sharing.', 'paused'); setWantSharing(false); } }
      : { label: 'Resume sharing', click: () => setWantSharing(true) });
  }
  if (updateState.phase === 'ready' && updateState.latest) items.push({ label: `Update to Ghost ${updateState.latest} now`, click: () => updater && updater.install() });
  if (liveSession) items.push({ label: `Disconnect ${liveSession.device.name}`, click: () => serverHandle && serverHandle.kickViewer('The PC ended this session.') });
  items.push(
    { label: 'Release stuck keys and mouse', click: () => input.releaseAll() },
    { type: 'separator' },
    { label: 'Quit Ghost', click: () => { quitting = true; app.quit(); } }
  );
  tray.setContextMenu(Menu.buildFromTemplate(items));
}

// ---------- Start at login ----------
function applyLoginItem() {
  if (!app.isPackaged || (!IS_WIN && process.platform !== 'darwin')) return;
  const opts = { openAtLogin: !!store.settings.startAtLogin, args: ['--hidden'] };
  if (IS_WIN) { opts.name = 'Ghost'; opts.path = process.execPath; }
  try { app.setLoginItemSettings(opts); } catch (err) { log(`Login item: ${err.message}`); }
}

// ---------- Tailscale ----------
async function refreshTailscale() {
  try { tsState = await tailscale.getState(PORT); } catch (err) { tsState = { installed: false, error: err.message }; }
  pushState();
  return tsState;
}

// ---------- IPC: streaming engine ----------
function fromEngine(e) { return engineWin && !engineWin.isDestroyed() && e.sender === engineWin.webContents; }
function fromDash(e) { return dashWin && !dashWin.isDestroyed() && e.sender === dashWin.webContents; }

ipcMain.handle('engine:hello', (e) => (fromEngine(e) ? engineConfig() : null));
ipcMain.on('engine:status', (e, st) => {
  if (!fromEngine(e) || !st || typeof st !== 'object') return;
  sharing = !!st.ready;
  if (liveSession && st.stats && typeof st.stats === 'object') liveSession.stats = st.stats;
  pushState();
});
ipcMain.on('engine:input', (e, evt) => {
  if (!fromEngine(e) || !liveSession) return;
  input.push(evt);
});
ipcMain.on('engine:clipboard', (e, text) => {
  if (!fromEngine(e) || !liveSession || !store.settings.clipboardSync) return;
  writeClipboard(text);
});
ipcMain.handle('engine:get-displays', async (e) => {
  if (!fromEngine(e)) return null;
  return { displays: await getDisplayList(), activeId: activeDisplayId };
});
ipcMain.handle('engine:select-display', (e, id) => {
  if (!fromEngine(e)) return null;
  if (screen.getAllDisplays().some((d) => String(d.id) === String(id))) activeDisplayId = String(id);
  return { activeId: activeDisplayId };
});
ipcMain.handle('engine:file', (e, op) => (fromEngine(e) ? handleFileOp(op) : { ok: false }));
ipcMain.handle('engine:pull', (e, op) => (fromEngine(e) ? handlePullOp(op).catch((err) => ({ ok: false, error: err.message })) : { ok: false }));
ipcMain.handle('engine:health', (e) => (fromEngine(e) && liveSession ? health.read() : null));
ipcMain.handle('engine:display-mode', (e, op) => (fromEngine(e) ? handleDisplayMode(op).catch((err) => { log(`Screen size: ${err.message}`); return { ok: false, error: 'That didn’t work.' }; }) : { ok: false }));
ipcMain.on('engine:log', (e, msg) => { if (fromEngine(e)) log(`[engine] ${String(msg).slice(0, 500)}`); });

// ---------- IPC: dashboard ----------
ipcMain.handle('dash:state', (e) => (fromDash(e) ? stateSnapshot() : null));
ipcMain.handle('dash:set-pin', async (e, pin) => {
  if (!fromDash(e)) return { ok: false };
  const res = await store.setPin(pin);
  if (res.ok) {
    log('PIN changed');
    // A new PIN signs out whoever is connected.
    if (liveSession && serverHandle) serverHandle.kickViewer('The PIN on this PC was changed.');
    if (!wantSharing && store.settings.autoShare) setWantSharing(true);
    pushState();
  }
  return res;
});
ipcMain.handle('dash:save', (e, patch) => {
  if (!fromDash(e)) return null;
  const before = { ...store.settings };
  store.save(patch);
  if (before.startAtLogin !== store.settings.startAtLogin) applyLoginItem();
  if (before.keepAwake !== store.settings.keepAwake) applyKeepAwake();
  if (before.shareSound !== store.settings.shareSound || before.machineName !== store.settings.machineName ||
      before.clipboardSync !== store.settings.clipboardSync) pushEngineConfig();
  pushState();
  return stateSnapshot();
});
ipcMain.handle('dash:set-sharing', (e, on) => {
  if (!fromDash(e)) return null;
  if (!on && liveSession && serverHandle) serverHandle.kickViewer('The PC paused sharing.', 'paused');
  setWantSharing(!!on);
  return stateSnapshot();
});
ipcMain.handle('dash:kick', (e) => { if (fromDash(e) && serverHandle) serverHandle.kickViewer('The PC ended this session.'); return true; });
ipcMain.handle('dash:release', (e) => { if (fromDash(e)) input.releaseAll(); return true; });
ipcMain.handle('dash:copy', (e, text) => { if (fromDash(e) && typeof text === 'string') { lastClipboardText = text; clipboard.writeText(text.slice(0, 2000)); } return true; });
ipcMain.handle('dash:qr', (e, text) => {
  if (!fromDash(e)) return null;
  try {
    const qrcode = require('qrcode-generator');
    const qr = qrcode(0, 'M');
    qr.addData(String(text).slice(0, 300));
    qr.make();
    const n = qr.getModuleCount();
    let d = '';
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) d += `M${c} ${r}h1v1h-1z`;
    return { size: n, path: d };
  } catch (err) { log(`QR failed: ${err.message}`); return null; }
});
ipcMain.handle('dash:open', (e, url) => {
  if (fromDash(e) && typeof url === 'string' && /^https:\/\//i.test(url)) shell.openExternal(url);
  return true;
});
ipcMain.handle('dash:open-logs', (e) => { if (fromDash(e)) shell.openPath(logDir()); return true; });
ipcMain.handle('dash:open-downloads', (e) => {
  if (!fromDash(e)) return true;
  const dir = path.join(app.getPath('downloads'), 'Ghost');
  fs.mkdirSync(dir, { recursive: true });
  shell.openPath(dir);
  return true;
});
ipcMain.handle('dash:update', async (e, action) => {
  if (!fromDash(e) || !updater) return null;
  if (action === 'check') return updater.check({ manual: true });
  if (action === 'install') return updater.install();
  if (action === 'page' && /^https:\/\//.test(updateState.page || '')) shell.openExternal(updateState.page);
  return updater.state;
});
ipcMain.handle('dash:open-viewer', (e) => { if (fromDash(e)) openViewerWindow(); return true; });
ipcMain.handle('dash:tailscale', async (e, action) => {
  if (!fromDash(e)) return null;
  if (action === 'refresh') return refreshTailscale();
  if (action === 'disable') {
    const res = await tailscale.disableServe(PORT);
    tsJob = res.ok ? null : { phase: 'error', error: res.error };
    await refreshTailscale();
    return res;
  }
  if (action === 'enable') {
    tsJob = { phase: 'starting' };
    pushState();
    tailscale.enableServe(PORT, async (u) => {
      tsJob = u.phase === 'on' ? null : u;
      if (u.phase === 'needs-approval' && u.enableUrl) shell.openExternal(u.enableUrl);
      if (u.phase === 'on' || u.phase === 'error') await refreshTailscale();
      pushState();
    });
    return true;
  }
  return null;
});

// ---------- Start-up ----------
app.on('second-instance', showDashboard);
// Mac: clicking Ghost in the Dock opens its window again (once start-up is done).
app.on('activate', () => { if (started) showDashboard(); });

app.whenReady().then(async () => {
  const { firstRun, migrated } = await store.load();
  log(`Ghost ${VERSION} starting (${process.platform}${START_HIDDEN ? ', hidden' : ''})${firstRun ? ', first run' : ''}`);
  applyLoginItem();
  tagStartMenuShortcut();
  activeDisplayId = String(screen.getPrimaryDisplay().id);
  displayModes = createDisplayModes({ dir: path.join(app.getPath('userData'), 'helpers'), log });

  // Only Ghost's own pages run in this app, and they only need screen capture.
  session.defaultSession.setPermissionRequestHandler((_wc, permission, cb) => cb(permission === 'media' || permission === 'clipboard-sanitized-write'));

  session.defaultSession.setDisplayMediaRequestHandler(async (request, callback) => {
    try {
      const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } });
      const displays = screen.getAllDisplays();
      const idx = displays.findIndex((d) => String(d.id) === activeDisplayId);
      const source = sources.find((s) => s.display_id === activeDisplayId) || sources[idx >= 0 ? idx : 0] || sources[0];
      if (!source) return callback({});
      // This PC's sound can be shared on Windows only.
      const audio = IS_WIN && request.audioRequested && store.settings.shareSound ? { audio: 'loopback' } : {};
      callback({ video: source, ...audio });
    } catch (err) {
      log(`Screen capture failed: ${err.message}`);
      callback({});
    }
  });

  const res = await startServer({
    port: PORT,
    hostToken,
    verifyPin: (pin) => store.verifyPin(pin),
    getInfo: () => ({
      name: store.settings.machineName, version: VERSION, platform: process.platform,
      update: updateState.phase === 'ready' ? updateState.latest : null,
      macs: wol.localMacs().map((m) => m.mac)
    }),
    onEvent: onServerEvent,
    publicDir: asset('public'),
    log
  });
  if (res.server) serverHandle = res;
  else serverError = res.error === 'EADDRINUSE'
    ? `Another program is using port ${PORT}. If NeonJump (Ghost's old name) is still running, quit it from its icon by the clock, then restart Ghost.`
    : `Ghost couldn't start its connection server (${res.error}).`;

  wantSharing = store.settings.autoShare && store.hasPin() && !serverError;
  applyKeepAwake();

  // Let go of everything if this PC locks or goes to sleep, and tell the viewer.
  for (const ev of ['lock-screen', 'suspend', 'shutdown']) {
    powerMonitor.on(ev, () => {
      input.releaseAll();
      // Tell the connected device why the picture is about to stop.
      if (ev !== 'lock-screen' && engineWin && !engineWin.isDestroyed()) engineWin.webContents.send('host:state', { locked: pcLocked, away: ev === 'suspend' ? 'sleep' : 'shutdown' });
      if (ev !== 'lock-screen') log(ev === 'suspend' ? 'This PC is going to sleep' : 'This PC is shutting down');
      if (ev === 'lock-screen') {
        pcLocked = true;
        if (engineWin && !engineWin.isDestroyed()) engineWin.webContents.send('host:state', { locked: true });
        pushState();
      }
    });
  }
  powerMonitor.on('resume', () => {
    log('This PC woke up');
    if (engineWin && !engineWin.isDestroyed()) engineWin.webContents.send('host:state', { locked: pcLocked, away: null });
  });
  powerMonitor.on('unlock-screen', () => {
    pcLocked = false;
    if (engineWin && !engineWin.isDestroyed()) engineWin.webContents.send('host:state', { locked: false });
    pushState();
  });

  // Screens added, removed or rearranged.
  const onDisplays = () => {
    if (!screen.getAllDisplays().some((d) => String(d.id) === activeDisplayId)) {
      activeDisplayId = String(screen.getPrimaryDisplay().id);
    }
    if (engineWin && !engineWin.isDestroyed()) engineWin.webContents.send('host:displays-changed');
  };
  screen.on('display-added', onDisplays);
  screen.on('display-removed', onDisplays);
  screen.on('display-metrics-changed', onDisplays);

  createTray();
  createEngine();
  if (!START_HIDDEN || serverError || !store.hasPin()) createDashboard(true);
  if (migrated && migrated.pin) {
    notify('NeonJump is now Ghost', 'Your PC name and PIN were carried over. Everything works as before.');
  }
  refreshTailscale();
  setInterval(refreshTailscale, 60 * 1000);
  startUpdater();
  pushState();
  started = true;
});

// ---------- Updates ----------
// The installer waits for this file after a quiet update. If it doesn't appear, the
// installer puts the previous Ghost back (see installer/ghost.nsi).
function markStartedOk() {
  try { fs.writeFileSync(path.join(app.getPath('userData'), 'started-ok'), `${VERSION}\n`); }
  catch (err) { log(`Could not write the started-ok file: ${err.message}`); }
}
// Left by the installer when a new version didn't start and it went back to this one.
function readFailedUpdate() {
  try {
    const v = fs.readFileSync(path.join(app.getPath('userData'), 'update-failed.txt'), 'utf8').trim();
    return /^\d+\.\d+\.\d+$/.test(v) ? v : null;
  } catch { return null; }
}

function startUpdater() {
  markStartedOk();
  const failed = readFailedUpdate();
  if (failed && failed !== VERSION && store.settings.failedUpdateTold !== failed) {
    log(`Ghost ${failed} did not start after its update; this PC went back to ${VERSION}`);
    notify(`Ghost ${failed} didn’t start`, `So Ghost went back to ${VERSION}, which works. It will skip ${failed} and wait for the next version.`);
    store.noteFailedUpdate(failed);
  }
  const before = store.noteVersion(VERSION);
  if (before && before !== VERSION) {
    log(`Updated from Ghost ${before} to ${VERSION}`);
    notify(`Ghost updated to ${VERSION}`, 'Ghost installed its latest version by itself. Everything is as you left it.');
  }
  updater = createUpdater({
    version: VERSION,
    platform: (process.env.GHOST_UPDATE_TEST === '1' && process.env.GHOST_UPDATE_PLATFORM) || process.platform,
    arch: process.arch,
    dir: path.join(app.getPath('userData'), 'updates'),
    isPackaged: () => app.isPackaged || process.env.GHOST_UPDATE_TEST === '1',
    autoInstall: () => !!store.settings.autoUpdate,
    // Only needed if Ghost's GitHub repo is private: a read-only key.
    getToken: () => process.env.GHOST_UPDATE_TOKEN || '',
    // A version that failed to start here is not tried again.
    skipVersion: () => readFailedUpdate(),
    isBusy: () => !!liveSession || incoming.size > 0,
    beforeInstall: () => {
      if (liveSession && serverHandle) serverHandle.kickViewer('Ghost is updating on this PC. It reconnects by itself in about a minute.', 'updating');
      input.releaseAll();
    },
    onChange: (u) => {
      const announce = u.phase === 'ready' && updateState.phase !== 'ready';
      updateState = u;
      if (announce && !store.settings.autoUpdate) notify(`Ghost ${u.latest} is ready`, 'Open Ghost and click Update now.');
      pushState();
    },
    log
  });
  updater.start();
}

app.on('before-quit', () => {
  quitting = true;
  input.releaseAll();
  closeAllPulls();
  restoreDisplays();
});

app.on('window-all-closed', () => {
  // Stay alive in the tray: the hidden engine keeps this PC reachable.
});
