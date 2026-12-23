// Ghost: a small log file on this computer, for when something goes wrong. It holds no
// PINs, keys or typed text, and is replaced once it reaches 2 MB (one older file is kept).
'use strict';

const fs = require('fs');
const path = require('path');

const MAX_BYTES = 2 * 1024 * 1024;

/** @param {() => string} dir  the folder; asked for each time, because it is only known once the app is up */
function createLog(dir) {
  return function log(msg) {
    const line = `${new Date().toISOString()} ${msg}`;
    console.log(line);
    try {
      const file = path.join(dir(), 'ghost.log');
      fs.mkdirSync(dir(), { recursive: true });
      const size = fs.statSync(file, { throwIfNoEntry: false })?.size || 0;
      if (size > MAX_BYTES) fs.renameSync(file, path.join(dir(), 'ghost.old.log'));
      fs.appendFileSync(file, `${line}\n`);
    } catch { /* logging must never break the app */ }
  };
}

module.exports = { createLog };
