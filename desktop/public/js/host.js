// Ghost viewer: what differs between the computers you can control. The wording
// ("the PC" or "the Mac"), the key that goes with C and V, and the shortcuts on offer.
'use strict';

const HOSTS = {
  win32: {
    noun: 'PC', system: 'Windows', trayPlace: 'by the clock',
    command: 'ControlLeft', wordKey: 'ControlLeft', paste: 'Ctrl+V',
    keybar: [['ctrl', 'ControlLeft', 'Ctrl'], ['alt', 'AltLeft', 'Alt'], ['shift', 'ShiftLeft', 'Shift'], ['win', 'MetaLeft', 'Windows key']],
    redo: ['ControlLeft', 'KeyY'], lineStart: ['Home'],
    firewall: 'On the PC, allow Ghost through Windows Firewall. Windows asks the first time Ghost runs.',
    cannot: 'Ctrl+Alt+Del and the Windows sign-in screen can’t be controlled remotely.',
    shortcuts: [
      { label: 'Start menu', keys: ['MetaLeft'], show: 'Win' },
      { label: 'Switch apps', keys: ['AltLeft', 'Tab'], show: 'Alt Tab' },
      { label: 'Task view', keys: ['MetaLeft', 'Tab'], show: 'Win Tab' },
      { label: 'Show desktop', keys: ['MetaLeft', 'KeyD'], show: 'Win D' },
      { label: 'File Explorer', keys: ['MetaLeft', 'KeyE'], show: 'Win E' },
      { label: 'Search', keys: ['MetaLeft', 'KeyS'], show: 'Win S' },
      { label: 'Snip a screenshot', keys: ['MetaLeft', 'ShiftLeft', 'KeyS'], show: 'Win Shift S' },
      { label: 'Close window', keys: ['AltLeft', 'F4'], show: 'Alt F4' },
      { label: 'Task Manager', keys: ['ControlLeft', 'ShiftLeft', 'Escape'], show: 'Ctrl Shift Esc' },
      { sep: true },
      { label: 'Copy', keys: ['ControlLeft', 'KeyC'], show: 'Ctrl C' },
      { label: 'Paste', keys: ['ControlLeft', 'KeyV'], show: 'Ctrl V' },
      { label: 'Undo', keys: ['ControlLeft', 'KeyZ'], show: 'Ctrl Z' },
      { label: 'Select all', keys: ['ControlLeft', 'KeyA'], show: 'Ctrl A' }
    ]
  },
  darwin: {
    noun: 'Mac', system: 'macOS', trayPlace: 'in the menu bar',
    command: 'MetaLeft', wordKey: 'AltLeft', paste: '⌘V',
    keybar: [['⌘', 'MetaLeft', 'Command'], ['⌥', 'AltLeft', 'Option'], ['⌃', 'ControlLeft', 'Control'], ['⇧', 'ShiftLeft', 'Shift']],
    redo: ['MetaLeft', 'ShiftLeft', 'KeyZ'], lineStart: ['MetaLeft', 'ArrowLeft'],
    firewall: 'If the Mac’s firewall is on, allow Ghost in System Settings › Network › Firewall › Options.',
    cannot: 'The Mac’s sign-in screen and Touch ID can’t be controlled remotely.',
    shortcuts: [
      { label: 'Spotlight search', keys: ['MetaLeft', 'Space'], show: '⌘ Space' },
      { label: 'Switch apps', keys: ['MetaLeft', 'Tab'], show: '⌘ Tab' },
      { label: 'Mission Control', keys: ['ControlLeft', 'ArrowUp'], show: '⌃ ↑' },
      { label: 'Windows of this app', keys: ['ControlLeft', 'ArrowDown'], show: '⌃ ↓' },
      { label: 'New window', keys: ['MetaLeft', 'KeyN'], show: '⌘ N' },
      { label: 'Screenshot tools', keys: ['ShiftLeft', 'MetaLeft', 'Digit5'], show: '⇧ ⌘ 5' },
      { label: 'Close window', keys: ['MetaLeft', 'KeyW'], show: '⌘ W' },
      { label: 'Quit app', keys: ['MetaLeft', 'KeyQ'], show: '⌘ Q' },
      { label: 'Force quit…', keys: ['AltLeft', 'MetaLeft', 'Escape'], show: '⌥ ⌘ Esc' },
      { sep: true },
      { label: 'Copy', keys: ['MetaLeft', 'KeyC'], show: '⌘ C' },
      { label: 'Paste', keys: ['MetaLeft', 'KeyV'], show: '⌘ V' },
      { label: 'Undo', keys: ['MetaLeft', 'KeyZ'], show: '⌘ Z' },
      { label: 'Select all', keys: ['MetaLeft', 'KeyA'], show: '⌘ A' }
    ]
  }
};
HOSTS.linux = {
  ...HOSTS.win32, system: 'Linux', trayPlace: 'in the system tray',
  keybar: [...HOSTS.win32.keybar.slice(0, 3), ['super', 'MetaLeft', 'Super key']],
  redo: ['ControlLeft', 'ShiftLeft', 'KeyZ'],
  firewall: 'If the PC has a firewall, allow Ghost’s port (3000) through it.',
  cannot: 'The sign-in screen can’t be controlled remotely.',
  shortcuts: [
    { label: 'Overview', keys: ['MetaLeft'], show: 'Super' },
    { label: 'Switch apps', keys: ['AltLeft', 'Tab'], show: 'Alt Tab' },
    { label: 'Show desktop', keys: ['MetaLeft', 'KeyD'], show: 'Super D' },
    { label: 'Close window', keys: ['AltLeft', 'F4'], show: 'Alt F4' },
    { sep: true },
    ...HOSTS.win32.shortcuts.slice(-4)
  ]
};

const hostKind = (platform) => HOSTS[platform] || HOSTS.win32;

// The computer you are connecting to, or connected to.
const remote = {
  ...HOSTS.win32,
  platform: 'win32',
  get isMac() { return this.platform === 'darwin'; },
  get isWindows() { return this.platform === 'win32'; },

  set(platform) {
    const next = HOSTS[platform] ? platform : 'win32';
    const changed = next !== this.platform;
    Object.assign(this, HOSTS[next], { platform: next });
    if (changed && window.ghostInput) window.ghostInput.hostChanged();
    // Fixed texts on the page that mention the computer.
    for (const el of document.querySelectorAll('[data-say]')) el.textContent = this.worded(el.dataset.say);
    for (const el of document.querySelectorAll('[data-say-title]')) el.title = this.worded(el.dataset.sayTitle);
  },

  // Ghost's texts are written for "the PC".
  worded(text) { return this.noun === 'PC' ? text : text.replace(/\bPC\b/g, this.noun); }
};

// say`Send files to the PC` says "Mac" when that is what you control. Only the text itself
// changes: names put in with ${...} stay as they are.
function say(strings, ...values) {
  return strings.reduce((out, s, i) => out + (i ? values[i - 1] : '') + remote.worded(s), '');
}
