// Ghost: the one place that talks to the input library (libnut), which moves this
// computer's pointer and presses its keys. Everything else works with the small
// object returned here, so tests can swap in a pretend one.
'use strict';

const PACKAGES = {
  win32: '@nut-tree-fork/libnut-win32',
  darwin: '@nut-tree-fork/libnut-darwin',
  linux: '@nut-tree-fork/libnut-linux'
};

function loadNative(platform = process.platform) {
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
    position: () => lib.getMousePos()
  };
}

module.exports = { loadNative };
