// Ghost: its three windows. The dashboard is the one people see, the engine is hidden and
// streams the screen, and the viewer controls another computer from this one.
'use strict';

const { BrowserWindow, shell } = require('electron');
const path = require('path');

const asset = (...p) => path.join(__dirname, ...p);
const isUp = (win) => !!win && !win.isDestroyed();

// Windows show Ghost's own pages only. Links open in the normal browser.
function lockDown(win, allowed) {
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => { if (!allowed || !url.startsWith(allowed)) e.preventDefault(); });
}

/**
 * @param {object} o
 * @param {number} o.port
 * @param {string} o.icon
 * @param {(why: string) => void} o.onEngineGone
 * @param {() => void} o.onDashboardClosed
 */
function createWindows({ port, icon, onEngineGone, onDashboardClosed }) {
  let engine = null;
  let dashboard = null;
  let viewer = null;
  let closing = false;

  const pageOptions = (preload) => ({ ...(preload ? { preload } : {}), contextIsolation: true, sandbox: true, nodeIntegration: false });
  const from = (win, e) => isUp(win) && e.sender === win.webContents && e.senderFrame === win.webContents.mainFrame;

  function openEngine() {
    engine = new BrowserWindow({
      show: false, width: 320, height: 240, skipTaskbar: true,
      webPreferences: { ...pageOptions(asset('engine', 'preload.js')), backgroundThrottling: false }
    });
    lockDown(engine, null);
    engine.loadFile(asset('engine', 'engine.html'));
    engine.webContents.on('render-process-gone', (_e, details) => {
      if (closing) return;
      onEngineGone(details.reason);
      setTimeout(() => {
        if (closing) return;
        if (isUp(engine)) engine.destroy();
        openEngine();
      }, 1500);
    });
  }

  function openDashboard() {
    if (isUp(dashboard)) {
      if (dashboard.isMinimized()) dashboard.restore();
      dashboard.show();
      dashboard.focus();
      return;
    }
    dashboard = new BrowserWindow({
      width: 1040, height: 720, minWidth: 860, minHeight: 600, show: false,
      title: 'Ghost', backgroundColor: '#000000', icon, autoHideMenuBar: true,
      titleBarStyle: 'hidden',
      titleBarOverlay: process.platform === 'darwin' ? undefined : { color: '#030a06', symbolColor: '#9fd3ae', height: 43 },
      trafficLightPosition: { x: 16, y: 16 },
      webPreferences: pageOptions(asset('dashboard', 'preload.js'))
    });
    lockDown(dashboard, null);
    dashboard.loadFile(asset('dashboard', 'index.html'));
    dashboard.once('ready-to-show', () => { if (isUp(dashboard)) { dashboard.show(); dashboard.focus(); } });
    dashboard.on('closed', () => { dashboard = null; if (!closing) onDashboardClosed(); });
  }

  function openViewer() {
    if (isUp(viewer)) { viewer.show(); viewer.focus(); return; }
    const base = `http://127.0.0.1:${port}/`;
    viewer = new BrowserWindow({
      width: 1280, height: 820, minWidth: 640, minHeight: 480,
      title: 'Ghost Viewer', backgroundColor: '#000000', icon, autoHideMenuBar: true,
      webPreferences: pageOptions()
    });
    lockDown(viewer, base);
    viewer.loadURL(`${base}?local=1`);
    viewer.on('closed', () => { viewer = null; });
  }

  return {
    openEngine,
    openDashboard,
    openViewer,
    toEngine(channel, ...args) { if (isUp(engine)) engine.webContents.send(channel, ...args); },
    toDashboard(channel, ...args) { if (isUp(dashboard)) dashboard.webContents.send(channel, ...args); },
    fromEngine: (e) => from(engine, e),
    fromDashboard: (e) => from(dashboard, e),
    // What each window's page may use. Everything else is refused.
    mayUse(webContents, permission) {
      if (isUp(engine) && webContents === engine.webContents) return ['media', 'display-capture'].includes(permission);
      if (isUp(viewer) && webContents === viewer.webContents) return ['clipboard-read', 'clipboard-sanitized-write', 'fullscreen', 'keyboardLock', 'pointerLock', 'screen-wake-lock'].includes(permission);
      if (isUp(dashboard) && webContents === dashboard.webContents) return permission === 'clipboard-sanitized-write';
      return false;
    },
    /** Ghost is quitting: nothing comes back by itself any more. */
    closing() { closing = true; }
  };
}

module.exports = { createWindows };
