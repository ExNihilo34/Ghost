// Ghost: the one place that talks to the input library (libnut), which moves this
// computer's pointer and presses its keys. Everything else works with the small
// object returned here, so tests can swap in a pretend one.
'use strict';

const PACKAGES = {
  win32: '@nut-tree-fork/libnut-win32',
  darwin: '@nut-tree-fork/libnut-darwin',
  linux: '@nut-tree-fork/libnut-linux'
};

// macOS's own numbers for the buttons and for the modifier keys (see native-mac/mouse.c).
const MAC_BUTTONS = { left: 0, right: 1, middle: 2 };
const MAC_FLAGS = { shift: 0x20000, control: 0x40000, alt: 0x80000, meta: 0x100000 };

// Mouse events for a Mac, made by Ghost itself, because the library can't make a double-click.
// Null when that part isn't there (Ghost started from its source code without building it).
function loadMacMouse(log) {
  let mouse;
  try { ({ mouse } = require('./native-mac/mouse.node')); } catch (err) {
    log(`Double-clicks won't work: Ghost's mouse part for the Mac didn't load (${err.message.split('\n')[0]})`);
    return null;
  }
  const flags = (modifiers) => modifiers.reduce((sum, m) => sum | MAC_FLAGS[m], 0);
  return {
    move: (x, y, { held = null, clicks = 0, modifiers = [] } = {}) => { mouse(0, held ? MAC_BUTTONS[held] : -1, x, y, held ? clicks : 0, flags(modifiers)); },
    button: (name, down, { x, y, clicks = 1, modifiers = [] }) => { mouse(down ? 1 : 2, MAC_BUTTONS[name], x, y, clicks, flags(modifiers)); }
  };
}

/**
 * move(x, y, mouse) and button(name, down, mouse) also get what only a Mac needs to be told:
 *   mouse = { x, y, clicks, held, modifiers }: the spot, how many clicks in a row this is, the
 *   button being held while moving, and the modifier keys that are down.
 */
function loadNative({ platform = process.platform, log = console.log } = {}) {
  const pkg = PACKAGES[platform];
  if (!pkg) throw new Error(`Ghost can't control ${platform} computers`);
  // The library itself, not the package's wrapper: on a Mac the wrapper pops up its own
  // permission questions and hides the answer. Ghost handles that itself (macaccess.js).
  const lib = require(`${pkg}/build/Release/libnut.node`);
  // The library waits 10 ms after every action unless told not to.
  lib.setMouseDelay(0);
  lib.setKeyboardDelay(0);
  return {
    move: (x, y) => { lib.moveMouse(x, y); },
    button: (name, down) => { lib.mouseToggle(down ? 'down' : 'up', name); },
    // Positive dx scrolls right and positive dy scrolls down. The library counts the other way round.
    scroll: (dx, dy) => { lib.scrollMouse(-dx, -dy); },
    key: (name, down) => { lib.keyToggle(name, down ? 'down' : 'up', []); },
    type: (text) => { lib.typeString(text); },
    position: () => lib.getMousePos(),
    ...(platform === 'darwin' ? loadMacMouse(log) : null)
  };
}

module.exports = { loadNative };
