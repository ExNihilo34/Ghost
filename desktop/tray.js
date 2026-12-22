// Ghost: the little icon by the clock (or in the Mac's menu bar).
'use strict';

const { Tray, Menu, nativeImage } = require('electron');
const path = require('path');

/**
 * @param {object} o
 * @param {string} o.icon  used when a tray picture is missing
 * @param {object} o.actions  open, pause, resume, disconnect, update, release, quit
 */
function createTray({ icon, actions }) {
  const picture = (state) => {
    const img = nativeImage.createFromPath(path.join(__dirname, 'build', `tray-${state}.png`));
    return img.isEmpty() ? nativeImage.createFromPath(icon).resize({ width: 16, height: 16 }) : img;
  };
  const tray = new Tray(picture('off'));
  let shown = '';
  tray.on('click', actions.open);
  tray.on('double-click', actions.open);

  function headline(s) {
    if (s.serverError || s.needsPermission) return 'Ghost needs attention';
    if (s.device) return `${s.device} is connected`;
    if (s.sharing) return s.platform === 'darwin' ? 'Sharing this Mac' : 'Sharing this PC';
    if (s.wantSharing) return 'Starting…';
    return s.hasPin ? 'Sharing paused' : 'Set a PIN to start sharing';
  }

  /** Call as often as you like: the menu is only rebuilt when something in it changed. */
  function update(s) {
    const now = JSON.stringify(s);
    if (now === shown) return;
    shown = now;
    const title = headline(s);
    tray.setImage(picture(s.device ? 'live' : s.sharing ? 'on' : 'off'));
    tray.setToolTip(`Ghost: ${title}`);
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: title, enabled: false },
      { type: 'separator' },
      { label: 'Open Ghost', click: actions.open },
      ...(s.hasPin && !s.serverError ? [s.wantSharing ? { label: 'Pause sharing', click: actions.pause } : { label: 'Resume sharing', click: actions.resume }] : []),
      ...(s.updateReady ? [{ label: `Update to Ghost ${s.updateReady} now`, click: actions.update }] : []),
      ...(s.device ? [{ label: `Disconnect ${s.device}`, click: actions.disconnect }] : []),
      { label: 'Release stuck keys and mouse', click: actions.release },
      { type: 'separator' },
      { label: 'Quit Ghost', click: actions.quit }
    ]));
  }

  return { update };
}

module.exports = { createTray };
