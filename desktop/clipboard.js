// Ghost: keeps this computer's clipboard and the connected device's the same, and lends
// the clipboard to Ghost for a moment when text has to be pasted instead of typed.
'use strict';

const MAX_TEXT = 1_000_000;
const POLL_MS = 500;            // how often to look for something new
const FAST_POLL_MS = 60;        // ...and right after a copy shortcut
const FAST_FOR_MS = 1500;
const GIVE_BACK_MS = 350;       // apps read the clipboard a moment after Ctrl+V
const KEEP_TYPES = ['text/plain', 'text/html', 'text/rtf', 'image/png', 'text/uri-list'];

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * @param {object} o
 * @param {object} o.clipboard      Electron's clipboard
 * @param {Function} o.ClipboardItem  Electron's ClipboardItem
 * @param {(text: string) => void} o.onCopied  new text was copied on this computer
 * @param {(msg: string) => void} [o.log]
 */
function createClipboard({ clipboard, ClipboardItem, onCopied, log = () => {} }) {
  let known = '';               // the text both sides already have
  let timer = null;
  let borrowed = false;         // Ghost is using the clipboard: don't report what's on it
  let fastUntil = 0;
  let looking = false;

  const read = async () => { try { return await clipboard.readText(); } catch { return ''; } };

  async function look() {
    if (borrowed || looking) return;
    looking = true;
    try {
      const now = await read();
      if (!timer || borrowed || !now || now === known || now.length > MAX_TEXT) return;
      known = now;
      onCopied(now);
    } finally { looking = false; }
  }

  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(async () => { await look(); if (timer) schedule(); }, Date.now() < fastUntil ? FAST_POLL_MS : POLL_MS);
  }

  async function write(text) {
    if (typeof text !== 'string' || text.length > MAX_TEXT) return;
    known = text;
    await clipboard.writeText(text);
  }

  async function writePicture(png) {
    await clipboard.write([new ClipboardItem({ 'image/png': new Blob([png], { type: 'image/png' }) })]);
  }

  // Everything worth keeping that is on the clipboard now, ready to put back.
  async function save() {
    const parts = {};
    try {
      const [item] = await clipboard.read();
      for (const type of (item ? item.types : []).filter((t) => KEEP_TYPES.includes(t))) {
        try { parts[type] = await item.getType(type); } catch { /* this kind is gone already */ }
      }
    } catch (err) { log(`Could not keep the clipboard: ${err.message}`); }
    return Object.keys(parts).length ? new ClipboardItem(parts) : null;
  }

  return {
    write,
    writePicture,
    /** Puts text on the clipboard, runs paste, then puts back what was there. */
    async borrow(text, paste) {
      borrowed = true;
      try {
        const before = await save();
        await clipboard.writeText(text);
        await paste();
        await wait(GIVE_BACK_MS);
        if (before) await clipboard.write([before]);
        else clipboard.clear();
      } finally { borrowed = false; }
    },
    /** Starts reporting what is copied here. What is on the clipboard now stays private. */
    async start() {
      this.stop();
      timer = setTimeout(() => {}, 0);
      known = await read();
      if (timer) schedule();
    },
    stop() { clearTimeout(timer); timer = null; },
    /** A copy shortcut just reached this computer: look often for a moment. */
    hurry() {
      if (!timer) return;
      fastUntil = Date.now() + FAST_FOR_MS;
      schedule();
    }
  };
}

module.exports = { createClipboard };
