// Ghost: turns a viewer's mouse, keyboard and touch input into real input on this PC.
'use strict';

const { mouse, keyboard, Point, Button, Key } = require('@nut-tree-fork/nut-js');

mouse.config.autoDelayMs = 0;
keyboard.config.autoDelayMs = 0;

const BUTTONS = { 0: Button.LEFT, 1: Button.MIDDLE, 2: Button.RIGHT };

// Physical keys, by KeyboardEvent.code (the key's position on the keyboard).
const CODE_KEYS = {
  Escape: Key.Escape, Backquote: Key.Grave, Minus: Key.Minus, Equal: Key.Equal,
  Backspace: Key.Backspace, Tab: Key.Tab, BracketLeft: Key.LeftBracket,
  BracketRight: Key.RightBracket, Backslash: Key.Backslash, CapsLock: Key.CapsLock,
  Semicolon: Key.Semicolon, Quote: Key.Quote, Enter: Key.Enter, Comma: Key.Comma,
  Period: Key.Period, Slash: Key.Slash, Space: Key.Space,
  ShiftLeft: Key.LeftShift, ShiftRight: Key.RightShift,
  ControlLeft: Key.LeftControl, ControlRight: Key.RightControl,
  AltLeft: Key.LeftAlt, AltRight: Key.RightAlt,
  MetaLeft: Key.LeftWin, MetaRight: Key.RightWin, OSLeft: Key.LeftWin, OSRight: Key.RightWin,
  ContextMenu: Key.Menu,
  ArrowUp: Key.Up, ArrowDown: Key.Down, ArrowLeft: Key.Left, ArrowRight: Key.Right,
  Insert: Key.Insert, Delete: Key.Delete, Home: Key.Home, End: Key.End,
  PageUp: Key.PageUp, PageDown: Key.PageDown, PrintScreen: Key.Print,
  ScrollLock: Key.ScrollLock, NumLock: Key.NumLock,
  NumpadDecimal: Key.Decimal, NumpadAdd: Key.Add, NumpadSubtract: Key.Subtract,
  NumpadMultiply: Key.Multiply, NumpadDivide: Key.Divide, NumpadEnter: Key.Enter,
  NumpadEqual: Key.NumPadEqual,
  AudioVolumeMute: Key.AudioMute, AudioVolumeDown: Key.AudioVolDown, AudioVolumeUp: Key.AudioVolUp,
  MediaPlayPause: Key.AudioPlay, MediaStop: Key.AudioStop,
  MediaTrackNext: Key.AudioNext, MediaTrackPrevious: Key.AudioPrev
};
for (let i = 1; i <= 24; i++) CODE_KEYS[`F${i}`] = Key[`F${i}`];
for (let i = 0; i <= 9; i++) {
  CODE_KEYS[`Digit${i}`] = Key[`Num${i}`];
  CODE_KEYS[`Numpad${i}`] = Key[`NumPad${i}`];
}
for (const ch of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ') CODE_KEYS[`Key${ch}`] = Key[ch];

// Keys by KeyboardEvent.key, for buttons on a phone's key bar (which have no physical position).
const NAMED_KEYS = {
  Enter: Key.Enter, Backspace: Key.Backspace, Tab: Key.Tab, Escape: Key.Escape,
  ' ': Key.Space, Spacebar: Key.Space,
  ArrowUp: Key.Up, ArrowDown: Key.Down, ArrowLeft: Key.Left, ArrowRight: Key.Right,
  Shift: Key.LeftShift, Control: Key.LeftControl, Alt: Key.LeftAlt, AltGraph: Key.RightAlt,
  Meta: Key.LeftWin, OS: Key.LeftWin, Win: Key.LeftWin,
  Delete: Key.Delete, Insert: Key.Insert, Home: Key.Home, End: Key.End,
  PageUp: Key.PageUp, PageDown: Key.PageDown, CapsLock: Key.CapsLock,
  PrintScreen: Key.Print, ContextMenu: Key.Menu, ScrollLock: Key.ScrollLock, NumLock: Key.NumLock
};
for (let i = 1; i <= 24; i++) NAMED_KEYS[`F${i}`] = Key[`F${i}`];

// A character's key on a US keyboard, used for shortcuts like Ctrl+C sent from a phone.
const CHAR_KEYS = {
  '-': Key.Minus, '=': Key.Equal, '[': Key.LeftBracket, ']': Key.RightBracket,
  '\\': Key.Backslash, ';': Key.Semicolon, "'": Key.Quote, ',': Key.Comma,
  '.': Key.Period, '/': Key.Slash, '`': Key.Grave
};
function keyForChar(ch) {
  if (typeof ch !== 'string' || ch.length !== 1) return undefined;
  if (/^[a-z]$/i.test(ch)) return Key[ch.toUpperCase()];
  if (/^[0-9]$/.test(ch)) return Key[`Num${ch}`];
  return CHAR_KEYS[ch];
}

const MODIFIER_IDS = new Set([
  'ShiftLeft', 'ShiftRight', 'ControlLeft', 'ControlRight', 'AltLeft', 'AltRight',
  'MetaLeft', 'MetaRight', 'OSLeft', 'OSRight', 'Shift', 'Control', 'Alt', 'AltGraph', 'Meta', 'OS', 'Win'
]);
const SHORTCUT_MODIFIER_IDS = new Set([
  'ControlLeft', 'ControlRight', 'AltLeft', 'AltRight', 'MetaLeft', 'MetaRight', 'OSLeft', 'OSRight',
  'Control', 'Alt', 'Meta', 'OS', 'Win'
]);
const CONTROL_IDS = new Set(['ControlLeft', 'ControlRight', 'Control']);

const MAX_TEXT = 20000;

/**
 * @param {object} deps
 * @param {Electron.Screen} deps.screen
 * @param {() => Electron.Display} deps.getActiveDisplay
 * @param {(text: string) => void} deps.setClipboard
 * @param {() => void} [deps.onCopyShortcut]  called after Ctrl+C / Ctrl+X reaches the PC
 * @param {(msg: string) => void} [deps.log]
 */
function createInput({ screen, getActiveDisplay, setClipboard, onCopyShortcut = () => {}, log = console.log }) {
  const platform = process.platform;
  const heldKeys = new Map();   // id (code or key) -> nut-js Key
  const heldButtons = new Set();
  const lastPressAt = {};
  const ignoredPress = new Set();
  let scrollRemX = 0;
  let scrollRemY = 0;
  let lastActivity = 0;
  let pendingMove = null;       // newest pointer position not yet applied
  let moveQueued = false;

  // ---------- one-at-a-time queue, so fast input never gets scrambled ----------
  let queue = Promise.resolve();
  let queued = 0;
  function enqueue(fn) {
    queued += 1;
    queue = queue.then(fn).catch((err) => log(`Input error: ${err && err.message}`)).finally(() => { queued -= 1; });
    return queue;
  }

  function toScreenPoint(nx, ny) {
    const { x: ox, y: oy, width, height } = getActiveDisplay().bounds;
    const clamp = (v) => Math.max(0, Math.min(1, Number(v) || 0));
    const dip = {
      x: Math.round(ox + clamp(nx) * (width - 1)),
      y: Math.round(oy + clamp(ny) * (height - 1))
    };
    // Windows display scaling (125%, 150%...): convert to real pixels.
    if (platform === 'win32' && typeof screen.dipToScreenPoint === 'function') {
      return screen.dipToScreenPoint(dip);
    }
    return dip;
  }

  async function moveTo(nx, ny) {
    const p = toScreenPoint(nx, ny);
    await mouse.setPosition(new Point(p.x, p.y));
  }

  function hasNumber(v) { return typeof v === 'number' && Number.isFinite(v); }

  // Pointer moves only matter at their newest position: keep one pending, never a backlog.
  function queueMove(x, y) {
    pendingMove = { x, y };
    if (moveQueued) return;
    moveQueued = true;
    enqueue(async () => {
      moveQueued = false;
      const m = pendingMove;
      pendingMove = null;
      if (m) await moveTo(m.x, m.y);
    });
  }

  async function scroll(dx, dy) {
    // Viewers send ~100 per wheel "notch".
    if (platform === 'win32') {
      // Windows: 120 units = one notch. Many apps ignore less, so send whole notches only.
      scrollRemY += dy * 1.2;
      scrollRemX += dx * 1.2;
      const ny = Math.trunc(scrollRemY / 120);
      const nx = Math.trunc(scrollRemX / 120);
      scrollRemY -= ny * 120;
      scrollRemX -= nx * 120;
      if (ny) { const u = Math.min(Math.abs(ny), 10) * 120; ny > 0 ? await mouse.scrollDown(u) : await mouse.scrollUp(u); }
      if (nx) { const u = Math.min(Math.abs(nx), 10) * 120; nx > 0 ? await mouse.scrollRight(u) : await mouse.scrollLeft(u); }
      return;
    }
    if (platform === 'linux') {
      // X11 scrolls one notch per unit.
      scrollRemY += dy / 100;
      scrollRemX += dx / 100;
      const ny = Math.trunc(scrollRemY);
      const nx = Math.trunc(scrollRemX);
      scrollRemY -= ny;
      scrollRemX -= nx;
      if (ny) ny > 0 ? await mouse.scrollDown(Math.min(ny, 10)) : await mouse.scrollUp(Math.min(-ny, 10));
      if (nx) nx > 0 ? await mouse.scrollRight(Math.min(nx, 10)) : await mouse.scrollLeft(Math.min(-nx, 10));
      return;
    }
    // macOS: pixels.
    const py = Math.max(-1200, Math.min(1200, Math.round(dy)));
    const px = Math.max(-1200, Math.min(1200, Math.round(dx)));
    if (py) py > 0 ? await mouse.scrollDown(py) : await mouse.scrollUp(-py);
    if (px) px > 0 ? await mouse.scrollRight(px) : await mouse.scrollLeft(-px);
  }

  function shortcutModifierHeld() {
    for (const id of heldKeys.keys()) if (SHORTCUT_MODIFIER_IDS.has(id)) return true;
    return false;
  }
  function controlHeld() {
    for (const id of heldKeys.keys()) if (CONTROL_IDS.has(id)) return true;
    return false;
  }

  function resolveKey(code, key) {
    if (code && CODE_KEYS[code] !== undefined) return { id: code, key: CODE_KEYS[code] };
    if (key && NAMED_KEYS[key] !== undefined) return { id: key, key: NAMED_KEYS[key] };
    if (key && shortcutModifierHeld()) {
      const k = keyForChar(key.length === 1 ? key.toLowerCase() : key);
      if (k !== undefined) return { id: `char:${key.toLowerCase()}`, key: k };
    }
    return null;
  }

  async function typeText(text) {
    const s = String(text || '').slice(0, MAX_TEXT).replace(/\r\n?/g, '\n');
    // Type plain text in runs; press real keys for line breaks and tabs.
    for (const part of s.split(/(\n|\t)/)) {
      if (!part) continue;
      if (part === '\n') { await keyboard.pressKey(Key.Enter); await keyboard.releaseKey(Key.Enter); }
      else if (part === '\t') { await keyboard.pressKey(Key.Tab); await keyboard.releaseKey(Key.Tab); }
      else await keyboard.type(part);
    }
  }

  async function keyDown(code, key) {
    const r = resolveKey(code, key);
    if (r) {
      heldKeys.set(r.id, r.key);
      await keyboard.pressKey(r.key);
      if (controlHeld() && (r.id === 'KeyC' || r.id === 'KeyX' || r.id === 'char:c' || r.id === 'char:x')) onCopyShortcut();
      return;
    }
    // A character with no physical key here (accents, emoji...): type it.
    if (typeof key === 'string' && [...key].length === 1) await keyboard.type(key);
  }

  async function keyUp(code, key) {
    const candidates = [code, key, key ? `char:${String(key).toLowerCase()}` : null];
    let released = false;
    for (const id of candidates) {
      if (id && heldKeys.has(id)) {
        const k = heldKeys.get(id);
        heldKeys.delete(id);
        await keyboard.releaseKey(k);
        released = true;
        break;
      }
    }
    // Macs never send "key up" for a letter pressed while ⌘ is down: when the last
    // shortcut modifier is let go, let go of any letters still marked as held.
    const id = code || key;
    if (released && MODIFIER_IDS.has(id) && !shortcutModifierHeld()) {
      for (const [hid, k] of [...heldKeys]) {
        if (!MODIFIER_IDS.has(hid)) { heldKeys.delete(hid); await keyboard.releaseKey(k); }
      }
    }
  }

  async function tap(code, key) {
    const r = resolveKey(code, key);
    if (!r) return;
    await keyboard.pressKey(r.key);
    await keyboard.releaseKey(r.key);
  }

  async function combo(list) {
    const keys = [];
    for (const item of (Array.isArray(list) ? list : []).slice(0, 5)) {
      const r = resolveKey(String(item), String(item)) || (keyForChar(String(item).toLowerCase()) !== undefined
        ? { id: `char:${item}`, key: keyForChar(String(item).toLowerCase()) } : null);
      if (r) keys.push(r.key);
    }
    if (!keys.length) return;
    for (const k of keys) await keyboard.pressKey(k);
    for (const k of [...keys].reverse()) await keyboard.releaseKey(k);
  }

  async function releaseAll() {
    pendingMove = null;
    for (const [id, k] of [...heldKeys]) {
      heldKeys.delete(id);
      try { await keyboard.releaseKey(k); } catch { /* ignore */ }
    }
    for (const b of [...heldButtons]) {
      heldButtons.delete(b);
      try { await mouse.releaseButton(BUTTONS[b]); } catch { /* ignore */ }
    }
    ignoredPress.clear();
    scrollRemX = 0;
    scrollRemY = 0;
  }

  async function handle(evt) {
    switch (evt.type) {
      case 'mousedown': {
        // Ignore a press while that button is already down, or one that repeats within
        // 60 ms of the last press: Windows would turn either into a double-click.
        const b = evt.button;
        if (BUTTONS[b] === undefined) {
          if (b === 3) await combo(['AltLeft', 'ArrowLeft']);   // mouse "back" button
          if (b === 4) await combo(['AltLeft', 'ArrowRight']);  // mouse "forward" button
          return;
        }
        if (hasNumber(evt.x) && hasNumber(evt.y)) { pendingMove = null; await moveTo(evt.x, evt.y); }
        const now = Date.now();
        if (heldButtons.has(b) || now - (lastPressAt[b] || 0) < 60) { ignoredPress.add(b); return; }
        lastPressAt[b] = now;
        heldButtons.add(b);
        await mouse.pressButton(BUTTONS[b]);
        return;
      }
      case 'mouseup': {
        const b = evt.button;
        if (BUTTONS[b] === undefined) return;
        if (hasNumber(evt.x) && hasNumber(evt.y)) { pendingMove = null; await moveTo(evt.x, evt.y); }
        if (ignoredPress.delete(b)) return;
        if (!heldButtons.delete(b)) return;
        await mouse.releaseButton(BUTTONS[b]);
        return;
      }
      case 'wheel':
        if (hasNumber(evt.x) && hasNumber(evt.y) && !heldButtons.size) { pendingMove = null; await moveTo(evt.x, evt.y); }
        await scroll(Number(evt.deltaX) || 0, Number(evt.deltaY) || 0);
        return;
      case 'keydown':
        return keyDown(typeof evt.code === 'string' ? evt.code : '', typeof evt.key === 'string' ? evt.key : '');
      case 'keyup':
        return keyUp(typeof evt.code === 'string' ? evt.code : '', typeof evt.key === 'string' ? evt.key : '');
      case 'tap':
        return tap(typeof evt.code === 'string' ? evt.code : '', typeof evt.key === 'string' ? evt.key : '');
      case 'combo':
        return combo(evt.keys);
      case 'text':
        return typeText(evt.text);
      case 'paste': {
        // Put the viewer's text on this PC's clipboard, then paste it.
        if (typeof evt.text === 'string' && evt.text) setClipboard(evt.text.slice(0, 1_000_000));
        await new Promise((r) => setTimeout(r, 30));
        if (controlHeld()) { await keyboard.pressKey(Key.V); await keyboard.releaseKey(Key.V); }
        else await combo(['ControlLeft', 'KeyV']);
        return;
      }
      case 'release-all':
        return releaseAll();
      default:
    }
  }

  return {
    /** Handle one event from the viewer. Returns immediately; input runs in order. */
    push(evt) {
      if (!evt || typeof evt !== 'object' || typeof evt.type !== 'string') return;
      lastActivity = Date.now();
      if (evt.type === 'ping') return;
      if (evt.type === 'mousemove') {
        if (hasNumber(evt.x) && hasNumber(evt.y)) queueMove(evt.x, evt.y);
        return;
      }
      if (queued > 2000) { log('Input backlog: dropping event'); return; }
      enqueue(() => handle(evt));
    },
    releaseAll() { return enqueue(releaseAll); },
    /** True when a key or button is still held down. */
    holding() { return heldKeys.size > 0 || heldButtons.size > 0; },
    quietFor() { return Date.now() - lastActivity; },
    touch() { lastActivity = Date.now(); }
  };
}

module.exports = { createInput, CODE_KEYS, NAMED_KEYS };
