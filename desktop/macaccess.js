// Ghost: on a Mac, the two permissions Ghost needs from the person who owns it.
//
// Without the first one macOS silently ignores every click and key Ghost sends, and
// without the second the picture stays empty. macOS has renamed the page for the first
// one twice, so the steps shown depend on the macOS version.
'use strict';

const LINKS = {
  control: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility',
  screen: 'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture'
};
const CHECK_MS = 2000;

/** Where the permission to control the Mac is, in this version of macOS. */
function guide(osVersion) {
  const [major = 0, minor = 0] = String(osVersion || '').split('.').map(Number);
  if (major > 27 || (major === 27 && minor >= 3)) {
    return {
      page: 'System & App Protection Override',
      steps: ['Open System Settings, then Privacy & Security, then System & App Protection Override.', 'Click +, pick Ghost, and choose Override System Protections. (Choose Apps isn’t enough: clicks would only reach the apps you pick.)', 'If Ghost is already in the list, remove it with − first, then add it again.', 'Restart Ghost.']
    };
  }
  const page = major === 27 ? 'Device Control and Data Access' : 'Accessibility';
  return {
    page,
    steps: [`Open System Settings, then Privacy & Security, then ${page}.`, 'Switch Ghost on. If it isn’t in the list, click + and pick Ghost from Applications.', 'If Ghost is already on, remove it with − and add it again: macOS can hold on to an older copy.', 'Restart Ghost.']
  };
}

/** macOS lets apps hear the Mac's own sound since version 14.2. */
function canShareSound(osVersion) {
  const [major = 0, minor = 0] = String(osVersion || '').split('.').map(Number);
  return major > 14 || (major === 14 && minor >= 2);
}

/**
 * Watches the two permissions. On other systems everything is always allowed.
 * @param {object} o
 * @param {string} o.platform
 * @param {string} o.osVersion
 * @param {object} o.systemPreferences  Electron's
 * @param {(state: object) => void} o.onChange
 */
function createMacAccess({ platform, osVersion, systemPreferences, onChange }) {
  const isMac = platform === 'darwin';
  const look = () => ({
    control: !isMac || systemPreferences.isTrustedAccessibilityClient(false),
    screen: !isMac || systemPreferences.getMediaAccessStatus('screen') === 'granted'
  });
  let now = look();
  // macOS tells a running app about a new permission late or not at all, so a restart is offered.
  let sinceStart = false;
  let timer = null;

  const state = () => ({ ...now, restart: sinceStart, ...(isMac ? { guide: guide(osVersion) } : {}) });

  return {
    get state() { return state(); },
    check() {
      const next = look();
      if (next.control === now.control && next.screen === now.screen) return;
      if ((next.control && !now.control) || (next.screen && !now.screen)) sinceStart = true;
      now = next;
      onChange(state());
    },
    start() { if (isMac && !timer) timer = setInterval(() => this.check(), CHECK_MS); },
    stop() { clearInterval(timer); timer = null; },
    /** Asks macOS to show its own question. Newer versions may not show one. */
    ask() { if (isMac) systemPreferences.isTrustedAccessibilityClient(true); },
    link: (which) => LINKS[which] || LINKS.control
  };
}

module.exports = { createMacAccess, guide, canShareSound };
