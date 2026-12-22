// Ghost: turns a viewer's mouse, keyboard and touch input into real input on this computer.
//
// The keys to press come from keymap.js and are pressed through native.js. Nothing in
// here is specific to one library, so the tests drive it with a pretend one.
'use strict';

const { keyForCode, keyForName, keyForChar, modifierOf } = require('./keymap');

const BUTTONS = { 0: 'left', 1: 'middle', 2: 'right' };
const MAX_TEXT = 20000;
const MAX_CLIPBOARD = 1_000_000;
const MAX_QUEUED = 2000;
const DOUBLE_PRESS_MS = 60;     // a second press this soon is a stutter, not a click
const CLICKS_IN_A_ROW_MS = 500; // clicks this close together, and on about the same spot, count as a double-click
const SAME_SPOT_PX = 5;
const PASTE_SETTLE_MS = 30;     // time for the clipboard to reach other apps before Ctrl+V

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const isNumber = (v) => typeof v === 'number' && Number.isFinite(v);
const text = (v) => (typeof v === 'string' ? v : '');
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

/**
 * @param {object} deps
 * @param {object} deps.native  what presses the keys (see native.js)
 * @param {(x: number, y: number) => {x: number, y: number}} deps.toScreenPoint  0..1 on the shown screen → pointer position
 * @param {(text: string) => (void|Promise<void>)} deps.setClipboard
 * @param {(text: string, paste: () => Promise<void>) => Promise<void>} [deps.borrowClipboard]
 *        puts text on the clipboard, runs paste, then puts back what was there
 * @param {() => void} [deps.onCopyShortcut]  called after a copy or cut shortcut reaches this computer
 * @param {(msg: string) => void} [deps.log]
 * @param {string} [deps.platform]
 */
function createInput({ native, toScreenPoint, setClipboard, borrowClipboard, onCopyShortcut = () => {}, log = console.log, platform = process.platform }) {
  const isMac = platform === 'darwin';
  // The key that goes with C, V, X...: ⌘ on a Mac, Ctrl everywhere else.
  const COMMAND = isMac ? 'meta' : 'control';

  const heldKeys = new Map();       // the name it was sent under -> the key it pressed
  const heldButtons = new Set();
  const ignoredPress = new Set();
  const lastPressAt = {};
  let pointer = { x: 0, y: 0 };
  let lastPress = { button: null, at: 0, x: 0, y: 0, clicks: 0 };
  const unknownKeys = new Set();    // keys this computer doesn't have (told once in the log)
  let scrollRest = { x: 0, y: 0 };
  let lastActivity = 0;
  let waitingMove = null;           // a move that hasn't happened yet, with nothing queued after it

  // ---------- one at a time, so fast input never gets scrambled ----------
  let queue = Promise.resolve();
  let queued = 0;
  function enqueue(fn) {
    queued += 1;
    queue = queue.then(fn).catch((err) => log(`Input error: ${err && err.message}`)).finally(() => { queued -= 1; });
    return queue;
  }

  // ---------- pointer ----------
  function moveTo(nx, ny) {
    const p = toScreenPoint(clamp(nx, 0, 1), clamp(ny, 0, 1));
    pointer = { x: Math.round(p.x), y: Math.round(p.y) };
    native.move(pointer.x, pointer.y, mouseState());
  }
  // What a Mac wants to know with every mouse event; other systems work it out themselves.
  function mouseState() {
    const [held] = heldButtons;
    return { ...pointer, clicks: lastPress.clicks, held: held === undefined ? null : BUTTONS[held], modifiers: [...new Set([...heldKeys.values()].map(modifierOf).filter(Boolean))] };
  }
  function moveWith(evt) {
    // Without a position it happens where the pointer is now (someone may have moved the real mouse).
    if (!isNumber(evt.x) || !isNumber(evt.y)) { if (native.position) pointer = native.position(); return; }
    moveTo(evt.x, evt.y);
  }

  // Pointer moves only matter at their newest position: change the one that waits, never a backlog.
  function queueMove(x, y) {
    if (waitingMove) { Object.assign(waitingMove, { x, y }); return; }
    const m = { x, y };
    waitingMove = m;
    enqueue(() => {
      if (waitingMove === m) waitingMove = null;
      if (!m.skip) moveTo(m.x, m.y);
    });
  }

  // Viewers send about 100 per wheel "notch". What a notch is differs per system.
  function scroll(dx, dy) {
    if (isMac) {      // pixels
      const px = clamp(Math.round(dx), -1200, 1200);
      const py = clamp(Math.round(dy), -1200, 1200);
      if (px || py) native.scroll(px, py);
      return;
    }
    // Whole notches only: many Windows apps ignore less. The rest is kept for next time.
    const perNotch = 100;
    scrollRest = { x: scrollRest.x + dx, y: scrollRest.y + dy };
    const nx = Math.trunc(scrollRest.x / perNotch);
    const ny = Math.trunc(scrollRest.y / perNotch);
    scrollRest = { x: scrollRest.x - nx * perNotch, y: scrollRest.y - ny * perNotch };
    if (!nx && !ny) return;
    const unit = platform === 'win32' ? 120 : 1;
    native.scroll(clamp(nx, -10, 10) * unit, clamp(ny, -10, 10) * unit);
  }

  function mouseDown(evt) {
    const b = evt.button;
    if (!Object.hasOwn(BUTTONS, b)) {
      if (b === 3) press(isMac ? ['meta', '['] : ['alt', 'left']);      // the mouse's "back" button
      if (b === 4) press(isMac ? ['meta', ']'] : ['alt', 'right']);     // ...and "forward"
      return;
    }
    moveWith(evt);
    // Ignore a press while that button is already down, or one that repeats within a
    // blink of the last press: Windows would turn either into a double-click.
    const now = Date.now();
    if (heldButtons.has(b) || now - (lastPressAt[b] || 0) < DOUBLE_PRESS_MS) { ignoredPress.add(b); return; }
    lastPressAt[b] = now;
    const inARow = lastPress.button === b && now - lastPress.at < CLICKS_IN_A_ROW_MS
      && Math.abs(pointer.x - lastPress.x) <= SAME_SPOT_PX && Math.abs(pointer.y - lastPress.y) <= SAME_SPOT_PX;
    lastPress = { button: b, at: now, ...pointer, clicks: inARow ? lastPress.clicks + 1 : 1 };
    heldButtons.add(b);
    native.button(BUTTONS[b], true, mouseState());
  }

  function mouseUp(evt) {
    const b = evt.button;
    if (!Object.hasOwn(BUTTONS, b)) return;
    moveWith(evt);
    if (ignoredPress.delete(b)) return;
    if (heldButtons.delete(b)) native.button(BUTTONS[b], false, mouseState());
  }

  // ---------- keys ----------
  // Presses or lets go of one key. False when this computer has no such key.
  function key(name, down) {
    if (unknownKeys.has(name)) return false;
    try { native.key(name, down); return true; } catch (err) {
      unknownKeys.add(name);
      log(`This computer has no "${name}" key (${err.message})`);
      return false;
    }
  }

  // A key, or several together (Ctrl+C): down in order, up in reverse.
  function press(names) {
    const done = [];
    for (const n of names) if (key(n, true)) done.push(n);
    for (const n of done.reverse()) key(n, false);
  }

  function holds(role) {
    for (const k of heldKeys.values()) if (modifierOf(k) === role) return true;
    return false;
  }
  const holdsShortcutModifier = () => holds('control') || holds('alt') || holds('meta');

  // → { id, key } for what a viewer sent, or null when it isn't a key on this computer.
  function resolve(code, name) {
    if (keyForCode(code)) return { id: code, key: keyForCode(code) };
    if (keyForName(name)) return { id: name, key: keyForName(name) };
    if (name && holdsShortcutModifier() && keyForChar(name)) return { id: `char:${name.toLowerCase()}`, key: keyForChar(name) };
    return null;
  }

  async function keyDown(code, name) {
    const r = resolve(code, name);
    if (r) {
      if (!key(r.key, true)) return;
      heldKeys.set(r.id, r.key);
      if ((r.key === 'c' || r.key === 'x') && holds(COMMAND)) onCopyShortcut();
      return;
    }
    // A character with no key here (accents, emoji...): type it.
    if ([...name].length === 1) await type(name);
  }

  function keyUp(code, name) {
    const id = [code, name, `char:${name.toLowerCase()}`].find((x) => x && heldKeys.has(x));
    if (!id) return;
    const k = heldKeys.get(id);
    heldKeys.delete(id);
    key(k, false);
    // Macs never send "key up" for a letter pressed while ⌘ is down: when the last
    // shortcut modifier is let go, let go of any letters still marked as held.
    if (modifierOf(k) && !holdsShortcutModifier()) {
      for (const [hid, hk] of [...heldKeys]) {
        if (!modifierOf(hk)) { heldKeys.delete(hid); key(hk, false); }
      }
    }
  }

  function tap(code, name) {
    const r = resolve(code, name);
    if (r) press([r.key]);
  }

  function combo(list) {
    const names = (Array.isArray(list) ? list : []).slice(0, 5).map(String)
      .map((item) => keyForCode(item) || keyForName(item) || keyForChar(item)).filter(Boolean);
    if (!names.length) return;
    press(names);
    const last = names[names.length - 1];
    if ((last === 'c' || last === 'x') && names.some((n) => modifierOf(n) === COMMAND)) onCopyShortcut();
  }

  // ---------- text ----------
  // Outside macOS the input library only types plain characters correctly: "é" or "😀" comes
  // out as something else (and on Linux so does "!"). Text with any of those is pasted instead.
  const TYPEABLE = platform === 'linux' ? /^[A-Za-z0-9 \-=[\]\\;',./`]*$/ : /^[\x20-\x7e]*$/;
  const canType = (s) => isMac || !borrowClipboard || TYPEABLE.test(s);

  async function type(raw) {
    const s = raw.slice(0, MAX_TEXT).replace(/\r\n?/g, '\n');
    if (!canType(s.replace(/[\n\t]/g, ''))) {
      await borrowClipboard(s, async () => { await wait(PASTE_SETTLE_MS); pressPaste(); });
      return;
    }
    // Type plain text in runs; press real keys for line breaks and tabs.
    for (const part of s.split(/(\n|\t)/)) {
      if (part === '\n') press(['return']);
      else if (part === '\t') press(['tab']);
      else if (part) native.type(part);
    }
  }

  function pressPaste() {
    press(holds(COMMAND) ? ['v'] : [COMMAND, 'v']);
  }

  async function paste(value) {
    if (value) await setClipboard(value.slice(0, MAX_CLIPBOARD));
    await wait(PASTE_SETTLE_MS);
    pressPaste();
  }

  function letGo() {
    for (const [id, k] of [...heldKeys]) { heldKeys.delete(id); key(k, false); }
    for (const b of [...heldButtons]) {
      heldButtons.delete(b);
      try { native.button(BUTTONS[b], false, mouseState()); } catch { /* nothing more to do */ }
    }
    ignoredPress.clear();
    scrollRest = { x: 0, y: 0 };
  }

  function handle(evt) {
    switch (evt.type) {
      case 'mousedown': return mouseDown(evt);
      case 'mouseup': return mouseUp(evt);
      case 'wheel':
        if (!heldButtons.size) moveWith(evt);
        return scroll(Number(evt.deltaX) || 0, Number(evt.deltaY) || 0);
      case 'keydown': return keyDown(text(evt.code), text(evt.key));
      case 'keyup': return keyUp(text(evt.code), text(evt.key));
      case 'tap': return tap(text(evt.code), text(evt.key));
      case 'combo': return combo(evt.keys);
      case 'text': return type(text(evt.text));
      case 'paste': return paste(text(evt.text));
      case 'clipboard': return setClipboard(text(evt.text).slice(0, MAX_CLIPBOARD));
      case 'release-all': return letGo();
      default: return undefined;
    }
  }

  return {
    /** Handle one event from the viewer. Returns immediately; input runs in order. */
    push(evt) {
      if (!evt || typeof evt !== 'object' || typeof evt.type !== 'string') return;
      lastActivity = Date.now();
      if (evt.type === 'ping') return;
      if (evt.type === 'mousemove') {
        if (isNumber(evt.x) && isNumber(evt.y)) queueMove(evt.x, evt.y);
        return;
      }
      // A flood can't pile up forever, but letting go always gets through.
      if (queued > MAX_QUEUED && !['release-all', 'keyup', 'mouseup'].includes(evt.type)) { log('Input backlog: dropping event'); return; }
      // What comes after this happens after it. A press or release brings its own position.
      if (waitingMove && (evt.type === 'mousedown' || evt.type === 'mouseup') && isNumber(evt.x) && isNumber(evt.y)) waitingMove.skip = true;
      waitingMove = null;
      enqueue(() => handle(evt));
    },
    releaseAll() { return enqueue(letGo); },
    /** Resolves when everything pushed so far has happened. */
    settled() { return queue; },
    /** True when a key or button is still held down. */
    holding() { return heldKeys.size > 0 || heldButtons.size > 0; },
    quietFor() { return Date.now() - lastActivity; }
  };
}

module.exports = { createInput };
