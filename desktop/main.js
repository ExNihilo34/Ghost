// Ghost: desktop app (Electron main process).
//
// Three parts work together:
//   • the server (server.js) serves the viewer and checks PINs;
//   • the engine (engine/), a hidden window, streams the screen over WebRTC;
//   • the dashboard (dashboard/) is the window you see on this computer.
// This file starts them and passes things between them. The work is in the other files.
'use strict';

const {
  app, session, ipcMain, screen, clipboard, ClipboardItem, desktopCapturer, nativeImage, systemPreferences,
  powerSaveBlocker, shell, powerMonitor, Notification, dialog
} = require('electron');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { createLog } = require('./log');
const { startServer } = require('./server');
const { createInput } = require('./input');
const { loadNative } = require('./native');
const { createStore, MIN_PIN_LENGTH } = require('./settings');
const { createWindows } = require('./windows');
const { createTray } = require('./tray');
const { createScreens } = require('./screens');
const { createClipboard } = require('./clipboard');
const { createTransfers } = require('./transfers');
const { createMacAccess, canShareSound } = require('./macaccess');
const { createUpdater } = require('./updater');
const { createHealth } = require('./health');
const { createDisplayModes } = require('./displaymode');
const { localAddresses } = require('./addresses');
const { qrPath } = require('./qr');
const tailscale = require('./tailscale');
const wol = require('./wake');

const APP_ID = 'com.ghost.desktop';
const PORT = Number(process.env.GHOST_PORT) || 3000;
const VERSION = app.getVersion();
const IS_WIN = process.platform === 'win32';
const IS_MAC = process.platform === 'darwin';
// Electron can hear this computer's own sound on Windows, and on macOS 14.2 or newer.
const HAS_SOUND = IS_WIN || (IS_MAC && canShareSound(process.getSystemVersion()));
const THIS = IS_MAC ? 'this Mac' : 'this PC';
// Lets the automatic tests stand in for GitHub and the file window. Never set on a normal computer.
const TESTING = process.env.GHOST_UPDATE_TEST === '1';
const QUIET_MS = 4000;                  // held keys are let go when a device is silent this long
const TAILSCALE_EVERY_MS = 60 * 1000;

// Show this computer's real network addresses to WebRTC instead of private "*.local"
// names. Those can't be looked up over Tailscale, which made connections from away unreliable.
app.commandLine.appendSwitch('disable-features', 'WebRtcHideLocalIpsWithMdns');
// Keep streaming at full speed while the dashboard is closed or minimised.
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-background-timer-throttling');
if (IS_WIN) app.setAppUserModelId(APP_ID);

if (TESTING && process.env.GHOST_TEST_DIR) {
  for (const name of ['userData', 'downloads']) app.setPath(name, path.join(process.env.GHOST_TEST_DIR, name));
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
  return;
}

const dataDir = (...p) => path.join(app.getPath('userData'), ...p);
const receivedDir = () => path.join(app.getPath('downloads'), 'Ghost');
const icon = path.join(__dirname, 'build', 'icon.png');
const log = createLog(() => dataDir('logs'));
process.on('uncaughtException', (err) => log(`Uncaught: ${err && err.stack}`));
process.on('unhandledRejection', (err) => log(`Unhandled: ${err && (err.stack || err)}`));

// ---------- State ----------
const store = createStore({ app, log });
const hostToken = crypto.randomBytes(24).toString('hex');
let server = null;
let serverError = null;
let started = false;
let quitting = false;
let wantSharing = false;       // the owner wants this computer shared
let sharing = false;           // the engine is connected and ready
let live = null;               // the connected device: { sessionId, device, since, stats }
let locked = false;            // the lock screen is showing
let away = null;               // 'sleep' or 'shutdown' while this computer is going away
let secureLink = { installed: false };
let secureLinkJob = null;      // progress of switching the secure link on
let updateState = { phase: 'idle' };
// Set up once Electron is ready:
let tray;
let screens;
let input;
let clip;
let transfers;
let access;
let updater;
let inputWorks = false;        // the part that presses keys could be loaded
const health = createHealth();

const windows = createWindows({
  port: PORT,
  icon,
  onEngineGone(why) {
    log(`Streaming engine stopped (${why}); restarting`);
    tryingSound = false;
    sharing = false;
    changed();
  },
  onDashboardClosed() {
    if (quitting || !wantSharing || store.settings.closeHintShown) return;
    store.note({ closeHintShown: true });
    notify('Ghost is still running', IS_MAC ? 'This Mac stays reachable. Find Ghost in the menu bar.' : 'This PC stays reachable. Find Ghost by the clock (you may need to click ^).');
  }
});

// ---------- A Mac's sound ----------
// The first time (and possibly after an update) macOS asks whether Ghost may hear the Mac. Until
// someone answers, it holds back the picture as well. So Ghost only tries while someone is using its
// window, and a connected device gets sound once that has worked.
let tryingSound = false;
const maySendSound = () => HAS_SOUND && store.settings.shareSound && (!IS_MAC || store.settings.macSoundIn === VERSION);
function trySound() {
  if (!IS_MAC || !HAS_SOUND || !store.settings.shareSound || maySendSound() || tryingSound || !sharing || !access.state.screen) return;
  tryingSound = true;
  windows.toEngine('host:try-sound');
}

// ---------- What the dashboard and the tray show ----------
function snapshot() {
  const s = store.settings;
  return {
    version: VERSION,
    platform: process.platform,
    canShareSound: HAS_SOUND,
    soundBlocked: HAS_SOUND && s.shareSound && !maySendSound(),
    port: PORT,
    name: s.machineName,
    hasPin: store.hasPin(),
    minPin: MIN_PIN_LENGTH,
    prefs: {
      autoShare: s.autoShare, startAtLogin: s.startAtLogin, keepAwake: s.keepAwake, shareSound: s.shareSound,
      clipboardSync: s.clipboardSync, notifyOnConnect: s.notifyOnConnect, autoUpdate: s.autoUpdate
    },
    update: updateState,
    serverError,
    wantSharing,
    sharing,
    pcLocked: locked,
    access: access.state,
    recent: s.recent,
    session: live ? { device: live.device, since: live.since, stats: live.stats } : null,
    addresses: localAddresses(PORT),
    tailscale: { ...secureLink, job: secureLinkJob }
  };
}

let changedTimer = null;
function changed() {
  if (!tray) return;
  clearTimeout(changedTimer);
  changedTimer = setTimeout(() => {
    windows.toDashboard('state', snapshot());
    tray.update({
      platform: process.platform, serverError: !!serverError, needsPermission: !access.state.control || !access.state.screen,
      device: live && live.device.name, sharing, wantSharing, hasPin: store.hasPin(),
      updateReady: updateState.phase === 'ready' ? updateState.latest : null
    });
  }, 30);
}

function notify(title, body, onClick = windows.openDashboard) {
  try {
    if (!Notification.isSupported()) return;
    const n = new Notification({ title, body, icon });
    n.on('click', onClick);
    n.show();
  } catch (err) { log(`Notification failed: ${err.message}`); }
}

// ---------- The streaming engine ----------
function engineConfig() {
  const s = store.settings;
  return {
    token: hostToken,
    port: PORT,
    sharing: wantSharing,
    shareSound: maySendSound(),
    clipboardSync: s.clipboardSync,
    version: VERSION,
    name: s.machineName,
    platform: process.platform,
    state: hostState()
  };
}
const configureEngine = () => windows.toEngine('host:config', engineConfig());

// What the connected device should know about this computer right now.
function hostState() {
  const { control, guide } = access.state;
  return { locked, away, input: control, guide: control ? undefined : guide };
}
const tellDevice = () => windows.toEngine('host:state', hostState());

function setSharing(on) {
  if (!on && live && server) server.kickViewer('Sharing was paused on that computer.', 'paused');
  wantSharing = !!on && store.hasPin() && !serverError;
  configureEngine();
  keepAwake();
  changed();
}

// ---------- Keep awake ----------
const blockers = {};
function block(kind, on) {
  if (on && blockers[kind] === undefined) blockers[kind] = powerSaveBlocker.start(kind);
  if (!on && blockers[kind] !== undefined) { powerSaveBlocker.stop(blockers[kind]); delete blockers[kind]; }
}
function keepAwake() {
  block('prevent-app-suspension', wantSharing && store.settings.keepAwake);
  // While someone is connected, keep the screen on too, so the picture never freezes.
  block('prevent-display-sleep', !!live);
}

// ---------- What happens on the server ----------
const onServer = {
  'viewer-joined'({ sessionId, device }) {
    live = { sessionId, device, since: Date.now(), stats: null };
    store.remember(device, live.since);
    log(`Connected: ${device.name} ${device.browser} from ${device.address}`);
    if (store.settings.notifyOnConnect) notify(`${device.name} connected`, `${device.name} can now see and control ${THIS}. Open Ghost to disconnect it.`);
    if (store.settings.clipboardSync) clip.start();
    keepAwake();
    changed();
  },
  'viewer-left'({ sessionId }) {
    if (!live || live.sessionId !== sessionId) return;
    log(`Disconnected: ${live.device.name}`);
    store.remember(live.device, live.since, Date.now());
    live = null;
    input.releaseAll();
    clip.stop();
    transfers.stop();
    screens.modes.restoreAll().catch((err) => log(`Screen restore failed: ${err.message}`));
    keepAwake();
    changed();
  },
  'update-now'() {
    if (updateState.phase !== 'ready') return;
    log(`Update requested from ${live ? live.device.name : 'a viewer'}`);
    updater.install();
  },
  wake({ mac }) {
    wol.wake(mac).then(() => log(`Sent a wake-up packet to ${wol.cleanMac(mac)}`), (err) => log(`Wake-up failed: ${err.message}`));
  },
  'pin-locked'({ address }) {
    notify('Someone typed 5 wrong PINs', `The device at ${address} is locked out for 15 minutes. If that wasn’t you, choose a longer PIN.`);
  },
  'pin-paused'() {
    notify('Many wrong PINs', 'Several devices are guessing the PIN. Ghost refuses everyone for 5 minutes. If that wasn’t you, choose a longer PIN.');
  }
};

// ---------- Messages from the engine ----------
// Only the engine's own page is listened to, and the device-driven ones only while a device is connected.
function fromEngine(channel, fn, { always = false } = {}) {
  ipcMain.handle(`engine:${channel}`, async (e, ...args) => {
    if (!windows.fromEngine(e) || (!always && !live)) return { ok: false, error: 'No session' };
    try { return await fn(...args); } catch (err) {
      log(`${channel} failed: ${err.message}`);
      return { ok: false, error: 'That didn’t work on that computer.' };
    }
  });
}
function engineSays(channel, fn) {
  ipcMain.on(`engine:${channel}`, (e, arg) => { if (windows.fromEngine(e)) fn(arg); });
}

fromEngine('hello', () => { startedWell(); return engineConfig(); }, { always: true });
engineSays('status', (st) => {
  sharing = !!(st && st.ready);
  if (live && st && st.stats) live.stats = st.stats;
  changed();
});
engineSays('input', (evt) => {
  if (!live || !evt) return;
  if (evt.type === 'clipboard' && !store.settings.clipboardSync) return;
  input.push(evt);
});
engineSays('sound-tried', (works) => {
  tryingSound = false;
  log(works ? 'This Mac’s sound can be shared' : 'macOS isn’t letting Ghost hear this Mac’s sound');
  if (works) { store.note({ macSoundIn: VERSION }); configureEngine(); }
  changed();
});
engineSays('log', (msg) => log(`[engine] ${String(msg).slice(0, 500)}`));
fromEngine('displays', () => ({ displays: screens.list(), activeId: screens.activeId }));
fromEngine('select-display', (id) => ({ activeId: screens.select(id) }));
fromEngine('display-mode', (op) => screens.size(op));
fromEngine('file', (op) => transfers.receive(op));
fromEngine('pull', (op) => transfers.send(op));
fromEngine('health', () => health.read());
fromEngine('lock', () => { input.releaseAll(); lockScreen(); });

// ---------- Messages from the dashboard ----------
function fromDashboard(channel, fn) {
  ipcMain.handle(`dash:${channel}`, (e, ...args) => (windows.fromDashboard(e) ? fn(...args) : null));
}
const openSite = (url) => { if (/^https:\/\//i.test(String(url))) shell.openExternal(url); };

fromDashboard('state', () => { trySound(); return snapshot(); });
fromDashboard('set-pin', async (pin) => {
  const res = await store.setPin(pin);
  if (!store.hasPin()) return res;
  if (res.ok) {
    log('PIN changed');
    if (live && server) server.kickViewer('The PIN on that computer was changed.');
    if (!wantSharing && store.settings.autoShare) setSharing(true);
    changed();
  }
  return res;
});
fromDashboard('save', (patch) => {
  const before = { ...store.settings };
  const now = store.save(patch);
  const differs = (...keys) => keys.some((k) => before[k] !== now[k]);
  if (differs('startAtLogin')) applyLoginItem();
  if (differs('keepAwake')) keepAwake();
  if (differs('shareSound', 'machineName', 'clipboardSync')) configureEngine();
  if (differs('shareSound')) trySound();
  if (differs('clipboardSync') && live) { if (now.clipboardSync) clip.start(); else clip.stop(); }
  changed();
  return snapshot();
});
fromDashboard('set-sharing', (on) => { setSharing(on); return snapshot(); });
fromDashboard('kick', () => { if (server) server.kickViewer('That computer ended the session.'); });
fromDashboard('release', () => input.releaseAll());
fromDashboard('copy', (text) => clip.write(String(text).slice(0, 2000)));
fromDashboard('qr', (text) => qrPath(String(text).slice(0, 300)));
fromDashboard('open', openSite);
fromDashboard('open-logs', () => { shell.openPath(dataDir('logs')); });
fromDashboard('open-downloads', () => {
  fs.mkdirSync(receivedDir(), { recursive: true });
  shell.openPath(receivedDir());
});
fromDashboard('open-viewer', () => windows.openViewer());
fromDashboard('open-permission', (which) => {
  if (!IS_MAC) return;
  if (which === 'control') access.ask();
  shell.openExternal(access.link(which));
});
fromDashboard('restart', () => {
  app.relaunch({ args: process.argv.slice(1).filter((a) => a !== '--hidden') });
  app.quit();
});
fromDashboard('update', (action) => {
  if (action === 'check') return updater.check({ manual: true });
  if (action === 'install') return updater.install();
  if (action === 'page') openSite(updateState.page);
  return updater.state;
});
fromDashboard('tailscale', async (action) => {
  if (action === 'enable') {
    secureLinkJob = { phase: 'starting' };
    changed();
    tailscale.enableServe(PORT, async (u) => {
      secureLinkJob = u.phase === 'on' ? null : u;
      if (u.phase === 'needs-approval') openSite(u.enableUrl);
      if (u.phase === 'on' || u.phase === 'error') await refreshTailscale();
      changed();
    });
    return true;
  }
  if (action === 'disable') {
    const res = await tailscale.disableServe(PORT);
    secureLinkJob = res.ok ? null : { phase: 'error', error: res.error };
  }
  return refreshTailscale();
});

async function refreshTailscale() {
  try { secureLink = await tailscale.getState(PORT); } catch (err) { secureLink = { installed: false, error: err.message }; }
  changed();
  return secureLink;
}

// ---------- Working with Windows and macOS ----------
function applyLoginItem() {
  if (!app.isPackaged || (!IS_WIN && !IS_MAC)) return;
  const opts = { openAtLogin: !!store.settings.startAtLogin, args: ['--hidden'], ...(IS_WIN ? { name: 'Ghost', path: process.execPath } : {}) };
  try { app.setLoginItemSettings(opts); } catch (err) { log(`Login item: ${err.message}`); }
}

// Windows shows notifications only when the Start-menu shortcut carries Ghost's app id.
function tagStartMenuShortcut() {
  if (!IS_WIN || !app.isPackaged) return;
  const lnk = path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Ghost', 'Ghost.lnk');
  try {
    if (fs.existsSync(lnk) && shell.readShortcutLink(lnk).appUserModelId !== APP_ID) shell.writeShortcutLink(lnk, 'update', { appUserModelId: APP_ID });
  } catch (err) { log(`Could not tag shortcut: ${err.message}`); }
}

// Windows ignores Win+L from programs, so it is asked directly.
function lockScreen() {
  if (IS_MAC) { input.push({ type: 'combo', keys: ['ControlLeft', 'MetaLeft', 'KeyQ'] }); return; }
  const [program, arg] = IS_WIN ? ['rundll32.exe', 'user32.dll,LockWorkStation'] : ['loginctl', 'lock-session'];
  execFile(program, [arg], (err) => { if (err) log(`Lock failed: ${err.message}`); });
}

function watchPower() {
  const on = (event, fn) => powerMonitor.on(event, () => { fn(); tellDevice(); changed(); });
  // Let go of everything when this computer locks or goes away, and say why the picture stops.
  on('lock-screen', () => { input.releaseAll(); locked = true; });
  on('unlock-screen', () => { locked = false; });
  on('suspend', () => { input.releaseAll(); away = 'sleep'; log('This computer is going to sleep'); });
  on('shutdown', () => { input.releaseAll(); away = 'shutdown'; log('This computer is shutting down'); });
  on('resume', () => { away = null; log('This computer woke up'); });
}

// ---------- Setting up the parts ----------
async function pickFiles() {
  if (TESTING && process.env.GHOST_TEST_DIR) return fs.readFileSync(path.join(process.env.GHOST_TEST_DIR, 'picks.txt'), 'utf8').split('\n').filter(Boolean);
  if (IS_MAC) app.focus({ steal: true });
  const res = await dialog.showOpenDialog({
    title: `Send files to ${live.device.name}`,
    buttonLabel: 'Send',
    defaultPath: app.getPath('documents'),
    properties: ['openFile', 'multiSelections', 'dontAddToRecent']
  });
  return res.canceled || !live ? [] : res.filePaths;
}

function setUpParts() {
  screens = createScreens({ screen, desktopCapturer, displayModes: createDisplayModes({ dir: dataDir('helpers'), log }), mayRecord: () => access.state.screen });
  clip = createClipboard({ clipboard, ClipboardItem, log, onCopied: (text) => windows.toEngine('host:clipboard', text) });
  let native;
  try { native = loadNative({ log }); inputWorks = true; } catch (err) {
    log(`Mouse and keyboard control isn't available: ${err.message}`);
    native = { move() {}, button() {}, scroll() {}, key() {}, type() {} };
  }
  input = createInput({
    native,
    toScreenPoint: screens.toScreenPoint,
    setClipboard: clip.write,
    borrowClipboard: clip.borrow,
    onCopyShortcut: () => clip.hurry(),
    log
  });
  transfers = createTransfers({
    folder: receivedDir,
    pick: pickFiles,
    log,
    onReceived: (file) => notify(`Received ${file.name}`, `Saved in Downloads › Ghost${live ? `, from ${live.device.name}` : ''}.`, () => shell.showItemInFolder(file.path)),
    async onPicture(data) {
      const picture = nativeImage.createFromBuffer(data);
      if (picture.isEmpty()) throw new Error('That picture can’t be read.');
      await clip.writePicture(picture.toPNG());
      input.push({ type: 'paste' });
    }
  });
  access = createMacAccess({
    platform: process.platform, osVersion: process.getSystemVersion(), systemPreferences,
    onChange(state) {
      log(`Permissions: control ${state.control ? 'on' : 'off'}, screen recording ${state.screen ? 'on' : 'off'}`);
      tellDevice();
      changed();
    }
  });
  if (IS_MAC) log(`Permissions: control ${access.state.control ? 'on' : 'off'}, screen recording ${access.state.screen ? 'on' : 'off'}`);
  access.start();
  tray = createTray({
    icon,
    actions: {
      open: windows.openDashboard,
      pause: () => setSharing(false),
      resume: () => setSharing(true),
      disconnect: () => server && server.kickViewer('That computer ended the session.'),
      update: () => updater && updater.install(),
      release: () => input.releaseAll(),
      quit: () => app.quit()
    }
  });
  // If anything is held down and the device has gone quiet (it slept, lost its
  // connection, or its tab closed), let go, so nothing here stays stuck.
  setInterval(() => {
    if (!input.holding() || input.quietFor() < QUIET_MS) return;
    log('Remote device went quiet: releasing held keys and buttons');
    input.releaseAll();
  }, 1000);
}

function setUpPermissions() {
  session.defaultSession.setPermissionRequestHandler((contents, permission, allow) => allow(windows.mayUse(contents, permission)));
  session.defaultSession.setDisplayMediaRequestHandler(async (request, callback) => {
    try {
      const video = await screens.source();
      if (!video) return callback({});
      const audio = HAS_SOUND && access.state.screen && request.audioRequested && store.settings.shareSound ? { audio: 'loopback' } : {};
      return callback({ video, ...audio });
    } catch (err) {
      log(`Screen capture failed: ${err.message}`);
      return callback({});
    }
  });
}

async function setUpServer() {
  const res = await startServer({
    port: PORT,
    hostToken,
    verifyPin: store.verifyPin,
    getInfo: () => ({
      name: store.settings.machineName, version: VERSION, platform: process.platform,
      update: updateState.phase === 'ready' ? updateState.latest : null,
      macs: wol.localMacs().map((m) => m.mac)
    }),
    onEvent: (evt) => onServer[evt.type](evt),
    log
  });
  if (res.server) { server = res; return; }
  serverError = res.error === 'EADDRINUSE'
    ? `Another program is using port ${PORT}. If NeonJump (Ghost's old name) is still running, quit it, then restart Ghost.`
    : `Ghost couldn't start its connection server (${res.error}).`;
}

// ---------- Updates ----------
// After a quiet update the installer waits for this file. If it doesn't appear, the installer
// puts the previous Ghost back (see installer/ghost.nsi). So it is written only once the parts
// that make this computer reachable work: the engine's page is up, and input can be sent.
let saidStarted = false;
function startedWell() {
  if (saidStarted || !inputWorks) return;
  saidStarted = true;
  try { fs.writeFileSync(dataDir('started-ok'), `${VERSION}\n`); } catch (err) { log(`Could not write the started-ok file: ${err.message}`); }
}

// Left by the installer when a new version didn't start and it went back to this one.
function failedUpdate() {
  try {
    const v = fs.readFileSync(dataDir('update-failed.txt'), 'utf8').trim();
    return /^\d+\.\d+\.\d+$/.test(v) ? v : null;
  } catch { return null; }
}

function setUpUpdates() {
  const failed = failedUpdate();
  if (failed && failed !== VERSION && store.settings.failedUpdateTold !== failed) {
    log(`Ghost ${failed} did not start after its update; went back to ${VERSION}`);
    notify(`Ghost ${failed} didn’t start`, `So Ghost went back to ${VERSION}, which works. It will skip ${failed} and wait for the next version.`);
    store.note({ failedUpdateTold: failed });
  }
  const before = store.settings.lastVersion;
  if (before !== VERSION) store.note({ lastVersion: VERSION });
  if (before && before !== VERSION) {
    log(`Updated from Ghost ${before} to ${VERSION}`);
    notify(`Ghost updated to ${VERSION}`, 'Everything is as you left it.');
  }

  updater = createUpdater({
    version: VERSION,
    platform: (TESTING && process.env.GHOST_UPDATE_PLATFORM) || process.platform,
    arch: process.arch,
    dir: dataDir('updates'),
    isPackaged: () => app.isPackaged || TESTING,
    autoInstall: () => !!store.settings.autoUpdate,
    // Only needed if Ghost's GitHub repo is private: a read-only key.
    getToken: () => process.env.GHOST_UPDATE_TOKEN || '',
    // A version that failed to start here is not tried again.
    skipVersion: failedUpdate,
    isBusy: () => !!live || transfers.busy,
    beforeInstall() {
      if (live && server) server.kickViewer('Ghost is updating on that computer. It reconnects by itself in about a minute.', 'updating');
      input.releaseAll();
    },
    onChange(u) {
      if (u.phase === 'ready' && updateState.phase !== 'ready' && !store.settings.autoUpdate) notify(`Ghost ${u.latest} is ready`, 'Open Ghost and click Update now.');
      updateState = u;
      changed();
    },
    log
  });
  updater.start();
}

// ---------- Start-up ----------
app.on('second-instance', () => { if (started) windows.openDashboard(); });
// Mac: clicking Ghost in the Dock opens its window again.
app.on('activate', () => { if (started) windows.openDashboard(); });

app.whenReady().then(async () => {
  // Started by the computer itself at sign-in: stay in the tray (or menu bar) without opening the window.
  // macOS only answers this once the app is ready.
  const hidden = process.argv.includes('--hidden') || (IS_MAC && app.getLoginItemSettings().wasOpenedAtLogin);
  const { firstRun, migrated } = await store.load();
  log(`Ghost ${VERSION} starting (${process.platform} ${process.getSystemVersion()}${hidden ? ', hidden' : ''})${firstRun ? ', first run' : ''}`);
  setUpParts();
  setUpPermissions();
  await setUpServer();
  wantSharing = store.settings.autoShare && store.hasPin() && !serverError;

  applyLoginItem();
  tagStartMenuShortcut();
  keepAwake();
  watchPower();
  for (const event of ['display-added', 'display-removed', 'display-metrics-changed']) {
    screen.on(event, () => { screens.refresh(); windows.toEngine('host:displays-changed'); });
  }

  windows.openEngine();
  const needsAttention = serverError || !store.hasPin() || !access.state.control || !access.state.screen;
  if (!hidden || needsAttention) windows.openDashboard();
  if (migrated && migrated.pin) notify('NeonJump is now Ghost', 'Your PC name and PIN were carried over. Everything works as before.');
  refreshTailscale();
  setInterval(refreshTailscale, TAILSCALE_EVERY_MS);
  setUpUpdates();
  started = true;
  changed();
});

app.on('before-quit', () => {
  quitting = true;
  windows.closing();
});

// Closing Ghost waits a moment, so nothing stays pressed and the screen gets its size back.
let tidied = false;
app.on('will-quit', (e) => {
  if (tidied || !input) return;
  e.preventDefault();
  tidied = true;
  const tidy = Promise.allSettled([input.releaseAll(), transfers.stop(), screens.modes.restoreAll()]);
  Promise.race([tidy, new Promise((r) => setTimeout(r, 5000))]).then(() => app.exit());
});

// Stay alive when the window is closed: the hidden engine keeps this computer reachable.
app.on('window-all-closed', () => {});
