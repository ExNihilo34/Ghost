// Ghost viewer: mouse, keyboard, touch and pencil, turned into input for the PC.
//
// Touch mode (like tapping a tablet):  tap = click, double-tap = double-click,
//   tap then drag = drag, press and hold = right-click, two-finger tap = right-click,
//   two fingers = scroll, pinch = zoom, one finger when zoomed = move around,
//   three-finger tap = keyboard.
// Trackpad mode (like a laptop): drag anywhere to move the pointer, tap = click,
//   everything else as above, at the pointer.
'use strict';

(() => {
  const DRAG_SLOP = 9;          // px a finger may drift and still count as a tap
  const DOUBLE_MS = 330;        // max gap between the taps of a double-tap
  const DOUBLE_SLOP = 38;       // px between the taps of a double-tap (touch mode)
  const HOLD_MS = 520;          // press and hold = right-click
  const SECOND_HOLD_MS = 360;   // tap, then press and hold = hold the button down
  const NUDGE_PX = 6;           // PC pixels: keeps tap-then-drag from reading as a double-click
  const PAD = '\u200b'.repeat(4);

  const SHIFTED = {
    '!': 'Digit1', '@': 'Digit2', '#': 'Digit3', $: 'Digit4', '%': 'Digit5', '^': 'Digit6', '&': 'Digit7', '*': 'Digit8',
    '(': 'Digit9', ')': 'Digit0', _: 'Minus', '+': 'Equal', '{': 'BracketLeft', '}': 'BracketRight', '|': 'Backslash',
    ':': 'Semicolon', '"': 'Quote', '<': 'Comma', '>': 'Period', '?': 'Slash', '~': 'Backquote'
  };
  const PLAIN = {
    '-': 'Minus', '=': 'Equal', '[': 'BracketLeft', ']': 'BracketRight', '\\': 'Backslash', ';': 'Semicolon',
    "'": 'Quote', ',': 'Comma', '.': 'Period', '/': 'Slash', '`': 'Backquote', ' ': 'Space'
  };
  const MOD_CODES = ['ControlLeft', 'AltLeft', 'ShiftLeft', 'MetaLeft'];
  const keybarKeys = () => [
    { label: 'esc', code: 'Escape' }, { label: 'tab', code: 'Tab' }, { sep: true },
    ...remote.keybar.map(([label, mod, title]) => ({ label, mod, title })), { sep: true },
    { label: '←', code: 'ArrowLeft', repeat: true, title: 'Left' }, { label: '↑', code: 'ArrowUp', repeat: true, title: 'Up' },
    { label: '↓', code: 'ArrowDown', repeat: true, title: 'Down' }, { label: '→', code: 'ArrowRight', repeat: true, title: 'Right' },
    { sep: true },
    { label: 'del', code: 'Delete', repeat: true }, { label: 'home', code: 'Home' }, { label: 'end', code: 'End' },
    { label: 'pg up', code: 'PageUp', repeat: true }, { label: 'pg dn', code: 'PageDown', repeat: true }, { sep: true },
    ...Array.from({ length: 12 }, (_, i) => ({ label: `f${i + 1}`, code: `F${i + 1}` }))
  ];

  let s = null;
  let attached = false;
  let cursor = { x: 0.5, y: 0.5 };   // where the PC's pointer is (0..1)
  let pendingMove = null;
  let moveRaf = 0;
  let wheelAcc = null;
  let wheelRaf = 0;
  let lastButtons = 0;
  const down = new Map();            // keys that are down here: code -> the code the computer was sent
  let physCtrl = false;
  const mac = { cmd: false, sent: false, alt: false, altSent: false };   // ⌘ and ⌥ on this Mac, and what the computer was told
  let pasteWait = null;
  let remoteCopyAt = 0;
  let lastBlurAt = 0;
  const mods = { ControlLeft: 0, AltLeft: 0, ShiftLeft: 0, MetaLeft: 0 }; // 0 off, 1 next key, 2 locked
  const modTapAt = {};
  let lastKeyAt = { key: '', t: 0 };
  let composing = false;
  let skipNextInput = false;
  let ringTimer = null;

  // touch state
  const touches = new Map();
  let g = null;
  let lastTap = null;
  let inertia = null;
  let gestureZoom = null;
  let tbAuto = false;

  const stage = () => $('stage');
  const kbd = () => $('kbd');
  const trackpad = () => IS_TOUCH_DEVICE && settings.inputMode === 'trackpad';

  // ================= sending =================
  function live() { return attached && s && s.live; }

  function isTextField(el) {
    return !!el && el !== kbd() && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable);
  }

  function active() { return live() && !overlayOpen() && !isTextField(document.activeElement); }

  function send(obj) { return s ? s.send(obj) : false; }

  function moveTo(n, now) {
    cursor = { x: clamp(n.x, 0, 1), y: clamp(n.y, 0, 1) };
    pendingMove = cursor;
    if (now) { flushMove(); return; }
    if (!moveRaf) moveRaf = requestAnimationFrame(flushMove);
  }

  function flushMove() {
    if (moveRaf) { cancelAnimationFrame(moveRaf); moveRaf = 0; }
    if (!pendingMove || !s) return;
    const p = pendingMove;
    pendingMove = null;
    s.sendPointer({ type: 'mousemove', x: p.x, y: p.y });
  }

  function press(button, n) {
    if (n) cursor = { x: clamp(n.x, 0, 1), y: clamp(n.y, 0, 1) };
    pendingMove = null;
    if (s) s.sendPointer({ type: 'mousedown', button, x: cursor.x, y: cursor.y });
  }

  function release(button, n) {
    if (n) cursor = { x: clamp(n.x, 0, 1), y: clamp(n.y, 0, 1) };
    pendingMove = null;
    if (s) s.sendPointer({ type: 'mouseup', button, x: cursor.x, y: cursor.y });
  }

  // A click, holding any modifier keys picked on the key bar (Ctrl+click, Shift+click).
  function click(button, n) {
    const held = latched();
    for (const code of held) send({ type: 'keydown', code, key: '' });
    press(button, n);
    release(button, n);
    for (const code of held.reverse()) send({ type: 'keyup', code, key: '' });
    if (held.length) consumeLatched();
  }

  function tapKey(code, key) {
    send({ type: 'keydown', code, key: key || '' });
    send({ type: 'keyup', code, key: key || '' });
  }

  function combo(keys) {
    const list = [...latched(), ...keys].filter((k, i, a) => a.indexOf(k) === i);
    consumeLatched();
    if (list.length === 1) tapKey(list[0]);
    else send({ type: 'combo', keys: list });
    if (list.includes(remote.command) && (list.includes('KeyC') || list.includes('KeyX'))) remoteCopyAt = Date.now();
  }

  function queueWheel(dx, dy, at) {
    if (!wheelAcc) wheelAcc = { x: 0, y: 0, at };
    wheelAcc.x += dx;
    wheelAcc.y += dy;
    wheelAcc.at = at;
    if (!wheelRaf) wheelRaf = requestAnimationFrame(flushWheel);
  }

  function flushWheel() {
    wheelRaf = 0;
    if (!wheelAcc || !s) return;
    const w = wheelAcc;
    wheelAcc = null;
    if (Math.abs(w.x) < 0.5 && Math.abs(w.y) < 0.5) return;
    flushMove();
    s.sendPointer({ type: 'wheel', deltaX: Math.round(w.x * 10) / 10, deltaY: Math.round(w.y * 10) / 10, x: w.at.x, y: w.at.y });
  }

  // ================= modifier keys on the key bar =================
  function latched() { return MOD_CODES.filter((c) => mods[c] === 1); }

  function consumeLatched() {
    let changed = false;
    for (const c of MOD_CODES) if (mods[c] === 1) { mods[c] = 0; changed = true; }
    if (changed) paintKeybar();
  }

  function tapModifier(code) {
    const now = performance.now();
    const st = mods[code];
    if (st === 0) mods[code] = 1;
    else if (st === 1 && now - (modTapAt[code] || 0) < 380) { mods[code] = 2; send({ type: 'keydown', code, key: '' }); }
    else if (st === 1) mods[code] = 0;
    else { mods[code] = 0; send({ type: 'keyup', code, key: '' }); }
    modTapAt[code] = now;
    paintKeybar();
  }

  function clearModifiers(tellPc) {
    for (const c of MOD_CODES) {
      if (mods[c] === 2 && tellPc) send({ type: 'keyup', code: c, key: '' });
      mods[c] = 0;
    }
    paintKeybar();
  }

  // ================= typing =================
  function charKey(ch) {
    if (/^[a-z]$/.test(ch)) return { code: `Key${ch.toUpperCase()}`, shift: false };
    if (/^[A-Z]$/.test(ch)) return { code: `Key${ch}`, shift: true };
    if (/^[0-9]$/.test(ch)) return { code: `Digit${ch}`, shift: false };
    if (PLAIN[ch]) return { code: PLAIN[ch], shift: false };
    if (SHIFTED[ch]) return { code: SHIFTED[ch], shift: true };
    return null;
  }

  // Text from the on-screen keyboard (or a tablet's keyboard).
  function typeText(raw, forceText) {
    let text = String(raw || '').replace(/\r\n?/g, '\n');
    if (!text) return;
    const keysMode = settings.typeMode !== 'text' && !forceText;
    if (keysMode) text = text.replace(/[‘’‚]/g, "'").replace(/[“”„]/g, '"');
    const held = latched();
    if (held.length) {
      // A shortcut: Ctrl (from the key bar) + a typed letter.
      for (const ch of [...text]) {
        const k = charKey(ch.toLowerCase()) || charKey(ch);
        if (ch === '\n') send({ type: 'combo', keys: [...held, 'Enter'] });
        else if (k) send({ type: 'combo', keys: [...held, ...(k.shift && !/[A-Z]/.test(ch) ? ['ShiftLeft'] : []), k.code] });
        else send({ type: 'text', text: ch });
        if (held.includes(remote.command) && (ch === 'c' || ch === 'x')) remoteCopyAt = Date.now();
      }
      consumeLatched();
      return;
    }
    if (!keysMode) { send({ type: 'text', text }); return; }
    let buf = '';
    const flush = () => { if (buf) { send({ type: 'text', text: buf }); buf = ''; } };
    for (const ch of [...text]) {
      if (ch === '\n') { flush(); tapKey('Enter'); continue; }
      if (ch === '\t') { flush(); tapKey('Tab'); continue; }
      const k = charKey(ch);
      if (!k) { buf += ch; continue; }
      flush();
      if (k.shift) send({ type: 'combo', keys: ['ShiftLeft', k.code] });
      else tapKey(k.code, ch);
    }
    flush();
  }

  function namedTap(code) {
    const held = latched();
    if (held.length) combo([code]);
    else tapKey(code);
  }

  function recent(key) { return lastKeyAt.key === key && performance.now() - lastKeyAt.t < 120; }

  function kbdReset() {
    const el = kbd();
    if (el.value !== PAD + PAD) el.value = PAD + PAD;
    try { el.setSelectionRange(PAD.length, PAD.length); } catch { /* ignore */ }
  }

  function kbdDiff(forceText) {
    const el = kbd();
    const v = el.value;
    let lead = 0;
    while (lead < v.length && v[lead] === '\u200b') lead++;
    let trail = 0;
    while (trail < v.length - lead && v[v.length - 1 - trail] === '\u200b') trail++;
    const back = Math.max(0, PAD.length - lead);
    const fwd = Math.max(0, PAD.length - trail);
    const text = v.replace(/\u200b/g, '');
    for (let i = 0; i < back; i++) tapKey('Backspace');
    for (let i = 0; i < fwd; i++) tapKey('Delete');
    if (text) typeText(text, forceText);
    kbdReset();
  }

  function onBeforeInput(e) {
    if (!active() || !IS_TOUCH_DEVICE) { if (e.cancelable && live() && !isTextField(document.activeElement)) e.preventDefault(); return; }
    if (e.isComposing || e.inputType === 'insertCompositionText') return;
    let handled = true;
    const dataOf = () => (e.dataTransfer && e.dataTransfer.getData('text/plain')) || e.data || '';
    switch (e.inputType) {
      case 'insertText': typeText(e.data || ''); break;
      case 'insertReplacementText': typeText(dataOf()); break;
      case 'insertLineBreak':
      case 'insertParagraph': if (!recent('Enter')) namedTap('Enter'); break;
      case 'deleteContentBackward': if (!recent('Backspace')) namedTap('Backspace'); break;
      case 'deleteContentForward': if (!recent('Delete')) namedTap('Delete'); break;
      case 'deleteWordBackward': combo([remote.wordKey, 'Backspace']); break;
      case 'deleteWordForward': combo([remote.wordKey, 'Delete']); break;
      case 'deleteSoftLineBackward':
      case 'deleteHardLineBackward': combo(['ShiftLeft', ...remote.lineStart]); tapKey('Backspace'); break;
      case 'insertFromPaste':
      case 'insertFromDrop': {
        const t = dataOf();
        if (t) { send({ type: 'paste', text: t }); view.remoteClip = t; }
        break;
      }
      case 'historyUndo': combo([remote.command, 'KeyZ']); break;
      case 'historyRedo': combo(remote.redo); break;
      default: handled = false;
    }
    if (handled) {
      if (e.cancelable) e.preventDefault();
      else skipNextInput = true;
    }
  }

  function onInput() {
    if (!live()) { kbdReset(); return; }
    if (composing) return;
    if (skipNextInput) { skipNextInput = false; kbdReset(); return; }
    if (IS_TOUCH_DEVICE) kbdDiff(false);
    else kbdReset();
  }

  // ================= keyboard (computers, and tablets with a keyboard) =================
  function onKeyDown(e) {
    if (!active()) return;
    if (e.isComposing || e.keyCode === 229) return;
    const code = e.code;
    const key = e.key;
    lastKeyAt = { key, t: performance.now() };
    if (code === 'ControlLeft' || code === 'ControlRight') physCtrl = true;
    view.flushClipboard();

    // On phones and tablets, letters come through the text box (see onBeforeInput).
    const plainChar = key && [...key].length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey;
    if (IS_TOUCH_DEVICE && e.target === kbd() && (plainChar || key === 'Unidentified' || !code)) return;
    if (IS_TOUCH_DEVICE && e.target === kbd() && (key === 'Backspace' || key === 'Enter' || key === 'Delete') && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      namedTap(key);
      return;
    }

    if (APPLE && settings.macShortcuts && macKeyDown(e)) return;

    // Ctrl+V (⌘V on a Mac): paste this device's clipboard on the PC.
    if (code === 'KeyV' && e.ctrlKey && !APPLE && !e.altKey && !e.metaKey && settings.clipboardSync && !IS_TOUCH_DEVICE) {
      startPaste();
      return; // no preventDefault: the browser now fires a paste event
    }

    if (code === 'CapsLock' && IS_MAC) { e.preventDefault(); tapKey('CapsLock'); return; }
    if (!code && !key) return;
    const swap = remote.isMac && !APPLE && settings.macShortcuts;
    if (swap && pcKeyToMac(e)) return;
    e.preventDefault();
    const sent = (swap && PC_TO_MAC[code]) || code;
    down.set(code || key, sent);
    send({ type: 'keydown', code: sent, key: sent === code ? key : sent.replace(/Left|Right/, '') });
    if ((code === 'KeyC' || code === 'KeyX') && commandHeld()) remoteCopyAt = Date.now();
  }

  function onKeyUp(e) {
    if (!attached || !s) return;
    const code = e.code;
    if (code === 'ControlLeft' || code === 'ControlRight') physCtrl = false;
    if (APPLE && settings.macShortcuts && macKeyUp(e)) return;
    if (code === 'CapsLock' && IS_MAC) { if (live()) tapKey('CapsLock'); return; }
    const id = code || e.key;
    if (!down.has(id)) return;
    const sent = down.get(id);
    down.delete(id);
    e.preventDefault();
    send({ type: 'keyup', code: sent, key: sent === code ? e.key : sent.replace(/Left|Right/, '') });
  }

  // ----- shortcuts between Macs and PCs -----
  // The key that goes with C and V is ⌘ on a Mac and Ctrl elsewhere. The two functions below
  // let people use the shortcuts of the device in front of them on any computer.

  function commandCodes() { return remote.isMac ? ['MetaLeft', 'MetaRight'] : ['ControlLeft', 'ControlRight']; }
  function commandHeld() { return mac.sent || [...down.values()].some((c) => commandCodes().includes(c)); }

  // Tells the computer that its command key is down (or up) on behalf of this Mac's ⌘.
  function holdCommand(on) {
    if (mac.sent === on) return;
    mac.sent = on;
    send({ type: on ? 'keydown' : 'keyup', code: remote.command, key: remote.isMac ? 'Meta' : 'Control' });
  }
  function holdAlt(on) {
    if (mac.altSent === on) return;
    mac.altSent = on;
    send({ type: on ? 'keydown' : 'keyup', code: 'AltLeft', key: 'Alt' });
  }

  // This device is a Mac (or an iPad with a keyboard).
  // Nothing is sent for ⌘ or ⌥ alone, so a stray tap never pops up a menu on a PC.
  function macKeyDown(e) {
    const code = e.code;
    if (code === 'MetaLeft' || code === 'MetaRight') { mac.cmd = true; e.preventDefault(); return true; }
    if (code === 'AltLeft' || code === 'AltRight') { mac.alt = true; e.preventDefault(); return true; }
    if (mac.cmd) {
      if (code === 'KeyV' && settings.clipboardSync) { startPaste(); return true; }
      if (!code) return true;
      e.preventDefault();
      if (!remote.isMac && macLineKey(code)) return true;
      if (mac.alt) holdAlt(true);
      holdCommand(true);
      // Macs never report a key going up while ⌘ is held: press and let go now.
      tapKey(code, e.key);
      if (code === 'KeyC' || code === 'KeyX') remoteCopyAt = Date.now();
      return true;
    }
    if (mac.alt) {
      if (!remote.isMac && ['ArrowLeft', 'ArrowRight', 'Backspace', 'Delete'].includes(code)) {
        e.preventDefault();
        holdAlt(false);
        send({ type: 'combo', keys: ['ControlLeft', code] });
        return true;
      }
      if (code) holdAlt(true);
    }
    return false;
  }

  // ⌘ with the arrows or ⌫ works on whole lines on a Mac. PCs use Home and End for that.
  function macLineKey(code) {
    const nav = { ArrowLeft: 'Home', ArrowRight: 'End', ArrowUp: 'Home', ArrowDown: 'End' }[code];
    if (nav) {
      holdCommand(code === 'ArrowUp' || code === 'ArrowDown');
      tapKey(nav);
      return true;
    }
    if (code !== 'Backspace') return false;
    holdCommand(false);
    send({ type: 'combo', keys: ['ShiftLeft', 'Home'] });
    tapKey('Backspace');
    return true;
  }

  function macKeyUp(e) {
    const code = e.code;
    if (code === 'MetaLeft' || code === 'MetaRight') { mac.cmd = false; holdCommand(false); return true; }
    if (code === 'AltLeft' || code === 'AltRight') { mac.alt = false; holdAlt(false); return true; }
    return false;
  }

  // This device has a PC keyboard and controls a Mac: Ctrl and the Windows key swap places.
  const PC_TO_MAC = { ControlLeft: 'MetaLeft', ControlRight: 'MetaRight', MetaLeft: 'ControlLeft', MetaRight: 'ControlRight' };

  // Moving and deleting by word, line or page has its own keys on a Mac. → true when handled
  function pcKeyToMac(e) {
    let keys = null;
    if (e.ctrlKey && ['ArrowLeft', 'ArrowRight', 'Backspace', 'Delete'].includes(e.code)) keys = ['AltLeft', e.code];
    else if (e.code === 'Home') keys = ['MetaLeft', e.ctrlKey ? 'ArrowUp' : 'ArrowLeft'];
    else if (e.code === 'End') keys = ['MetaLeft', e.ctrlKey ? 'ArrowDown' : 'ArrowRight'];
    else if (e.ctrlKey && e.code === 'KeyY') keys = remote.redo;
    if (!keys || e.altKey) return false;
    e.preventDefault();
    // Ctrl went over as ⌘: lift it for a moment, or it would join in.
    const held = [...down.values()].filter((c) => commandCodes().includes(c));
    for (const code of held) send({ type: 'keyup', code, key: 'Meta' });
    send({ type: 'combo', keys });
    for (const code of held) send({ type: 'keydown', code, key: 'Meta' });
    return true;
  }

  // ----- paste -----
  function pcPaste() {
    if (commandHeld()) tapKey('KeyV', 'v');
    else send({ type: 'combo', keys: [remote.command, 'KeyV'] });
  }

  function startPaste() {
    clearTimeout(pasteWait);
    // If the browser doesn't hand over a clipboard (empty, or a picture), paste the PC's own.
    pasteWait = setTimeout(() => { pasteWait = null; pcPaste(); }, 350);
    const el = kbd();
    if (document.activeElement !== el) el.focus({ preventScroll: true });
  }

  function onPaste(e) {
    if (!live() || isTextField(document.activeElement) || overlayOpen()) return;
    e.preventDefault();
    const text = (e.clipboardData && e.clipboardData.getData('text/plain')) || '';
    const files = [...((e.clipboardData && e.clipboardData.files) || [])];
    clearTimeout(pasteWait);
    pasteWait = null;
    // Copied on the PC more recently than anything here? Then the PC already has the newest clipboard.
    const pcIsNewer = (text && text === view.remoteClip) || (remoteCopyAt && remoteCopyAt > lastBlurAt);
    // A picture is pasted there; copied files are sent. (Office apps add a picture of the text: skip that.)
    if (files.length && !pcIsNewer && (!text || files.some((f) => text.includes(f.name)))) {
      if (files.length === 1 && !text && /^image\//.test(files[0].type) && s.hostInfo && s.hostInfo.picture) s.files.addPicture(files[0]);
      else s.files.add(files);
      return;
    }
    if (!text || pcIsNewer) { pcPaste(); return; }
    send({ type: 'paste', text });
    view.remoteClip = text;
  }

  function onBlur() {
    lastBlurAt = Date.now();
    if (!attached) return;
    // Keys held while leaving the window (⌘Tab, Alt+Tab) never send "key up": let go of everything.
    if (down.size || lastButtons || mac.sent || mac.altSent) send({ type: 'release-all' });
    down.clear();
    mac.cmd = false; mac.sent = false; mac.alt = false; mac.altSent = false;
    physCtrl = false;
    lastButtons = 0;
  }

  // ================= mouse (computers, and tablets with a mouse) =================
  function stagePoint(e) {
    const r = stage().getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }
  function remoteAt(p) { return view.toRemote(p.x, p.y); }

  const BUTTON_BITS = [[1, 0], [2, 2], [4, 1], [8, 3], [16, 4]];

  function mouseButtons(e) {
    const now = e.buttons || 0;
    const changed = now ^ lastButtons;
    if (!changed) return;
    const n = remoteAt(stagePoint(e));
    // ⌘+click and ⌥+click: only now does the computer need to know about those keys.
    if (now && mac.cmd) holdCommand(true);
    if (now && mac.alt) holdAlt(true);
    for (const [bit, button] of BUTTON_BITS) {
      if (!(changed & bit)) continue;
      if (now & bit) { if (latched().length && button === 0) click(0, n); else press(button, n); }
      else if (button < 3) release(button, n);
    }
    lastButtons = now;
  }

  function onMouseMove(e) {
    const p = stagePoint(e);
    view.mouse = p;
    if (view.overflows()) view.panToMouse();
    // The toolbar peeks out when the mouse touches the top edge.
    if (p.y < 6 && view.toolbar.collapsed) { view.toolbar.expand(0); tbAuto = true; }
    else if (tbAuto && p.y > 120) { tbAuto = false; view.toolbar.arm(700); }
    if (!active()) return;
    const coalesced = e.buttons !== lastButtons;
    moveTo(remoteAt(p));
    if (coalesced) { flushMove(); mouseButtons(e); }
  }

  // ================= touch =================
  function dist(a, b) { return Math.hypot(a.x - b.x, a.y - b.y); }
  function mid(a, b) { return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }; }

  function fx(p, kind) {
    const layer = $('touchFx');
    const r = h('div', { class: `ripple ${kind || ''}`, style: { left: `${p.x}px`, top: `${p.y}px` } });
    layer.append(r);
    setTimeout(() => r.remove(), kind === 'hold' ? 700 : 480);
    return r;
  }

  function showRing(stick) {
    const ring = $('pointerRing');
    const p = view.toStage(cursor.x, cursor.y);
    ring.style.transform = `translate(${p.x}px, ${p.y}px)`;
    ring.hidden = false;
    ring.classList.remove('fading');
    clearTimeout(ringTimer);
    if (!stick && !trackpad()) ringTimer = setTimeout(() => ring.classList.add('fading'), 1400);
  }

  function screenPixels() {
    const d = s && s.displays && s.displays.displays && s.displays.displays.find((x) => String(x.id) === String(s.displays.activeId));
    if (d && d.pixels) return { w: d.pixels.width, h: d.pixels.height };
    return { w: view.layout.vw || 1920, h: view.layout.vh || 1080 };
  }

  // Move the press a few pixels off the first tap so Windows doesn't see a double-click.
  function nudged(first, n, dir) {
    if (!first) return n;
    const { w, h: hgt } = screenPixels();
    const dx = (n.x - first.x) * w;
    const dy = (n.y - first.y) * hgt;
    if (Math.abs(dx) >= NUDGE_PX || Math.abs(dy) >= NUDGE_PX) return n;
    const horiz = Math.abs(dir.x) >= Math.abs(dir.y);
    const sign = horiz ? (dir.x < 0 ? -1 : 1) : (dir.y < 0 ? -1 : 1);
    return horiz
      ? { x: clamp(first.x + (sign * NUDGE_PX) / w, 0, 1), y: n.y }
      : { x: n.x, y: clamp(first.y + (sign * NUDGE_PX) / hgt, 0, 1) };
  }

  function relMove(dx, dy, dt) {
    const L = view.layout;
    const v = Math.hypot(dx, dy) / Math.max(dt, 4);
    const accel = 1 + Math.min(2.4, v * 0.85);
    const k = (settings.pointerSpeed * accel * 1.3) / L.scale;
    moveTo({ x: cursor.x + (dx * k) / L.vw, y: cursor.y + (dy * k) / L.vh });
    view.reveal(cursor.x, cursor.y, 40);
    showRing(true);
  }

  function startOne(p, now) {
    const tp = trackpad();
    const second = !!lastTap && now - lastTap.t < DOUBLE_MS && (tp || dist(p, lastTap.p) < DOUBLE_SLOP);
    g = { kind: 'one', t0: now, p0: p, last: p, lastT: now, moved: false, mode: 'pending', second, holdFx: null };
    g.holdTimer = setTimeout(onHold, second ? SECOND_HOLD_MS : HOLD_MS);
    if (!second) g.fxTimer = setTimeout(() => { if (g && g.kind === 'one' && !g.moved) g.holdFx = fx(tp ? view.toStage(cursor.x, cursor.y) : p, 'hold'); }, 170);
  }

  function onHold() {
    if (!g || g.kind !== 'one' || g.moved || g.mode !== 'pending') return;
    if (g.second) {
      startDrag({ x: 1, y: 0 });
      return;
    }
    const n = trackpad() ? cursor : remoteAt(g.p0);
    click(2, n);
    fx(view.toStage(n.x, n.y), 'right');
    showRing();
    g.mode = 'done';
    lastTap = null;
  }

  function startDrag(dir) {
    const tp = trackpad();
    const first = lastTap ? lastTap.n : null;
    const n = nudged(first, tp ? cursor : remoteAt(g.p0), dir);
    moveTo(n, true);
    g.dragMods = latched();
    for (const code of g.dragMods) send({ type: 'keydown', code, key: '' });
    press(0, n);
    g.mode = 'dragging';
    lastTap = null;
    $('pointerRing').classList.add('pressed');
    showRing(true);
  }

  function endDrag(n) {
    release(0, n);
    for (const code of (g.dragMods || []).reverse()) send({ type: 'keyup', code, key: '' });
    if (g.dragMods && g.dragMods.length) consumeLatched();
    $('pointerRing').classList.remove('pressed');
    showRing();
  }

  function moveOne(p, now) {
    const tp = trackpad();
    const dx = p.x - g.last.x;
    const dy = p.y - g.last.y;
    const dt = now - g.lastT;
    if (!g.moved && dist(p, g.p0) < DRAG_SLOP && g.mode !== 'dragging') return;
    if (!g.moved) {
      g.moved = true;
      clearTimeout(g.holdTimer);
      clearTimeout(g.fxTimer);
      if (g.holdFx) g.holdFx.remove();
      if (g.mode === 'pending') {
        if (g.second) startDrag({ x: p.x - g.p0.x, y: p.y - g.p0.y });
        else g.mode = tp ? 'pointer' : view.overflows() ? 'pan' : 'hover';
      }
    }
    switch (g.mode) {
      case 'pan': view.panBy(dx, dy); break;
      case 'hover': moveTo(remoteAt(p)); showRing(); break;
      case 'pointer': relMove(dx, dy, dt); break;
      case 'dragging':
        if (tp) relMove(dx, dy, dt);
        else { moveTo(remoteAt(p)); showRing(true); }
        break;
      default:
    }
    g.last = p;
    g.lastT = now;
  }

  function endOne(now, cancelled) {
    clearTimeout(g.holdTimer);
    clearTimeout(g.fxTimer);
    if (g.holdFx) g.holdFx.remove();
    const tp = trackpad();
    if (g.mode === 'dragging') { flushMove(); endDrag(tp ? cursor : remoteAt(g.last)); return; }
    if (cancelled || g.moved || g.mode !== 'pending') return;
    if (g.second && lastTap) {
      // Double-tap: click exactly where the first tap clicked.
      const n = lastTap.n;
      click(0, n);
      fx(view.toStage(n.x, n.y));
      lastTap = { t: now, p: lastTap.p, n };
    } else {
      const n = tp ? cursor : remoteAt(g.p0);
      click(0, n);
      fx(tp ? view.toStage(n.x, n.y) : g.p0);
      lastTap = { t: now, p: g.p0, n };
    }
    showRing();
  }

  function startTwo(now) {
    if (g && g.kind === 'one') {
      clearTimeout(g.holdTimer);
      clearTimeout(g.fxTimer);
      if (g.holdFx) g.holdFx.remove();
      if (g.mode === 'dragging') endDrag(trackpad() ? cursor : remoteAt(g.last));
    }
    const [a, b] = [...touches.values()];
    const c = mid(a, b);
    g = { kind: 'two', t0: now, d0: dist(a, b), c0: c, last: c, lastT: now, mode: 'pending', z0: view.layout.zoom, maxMove: 0, v: { x: 0, y: 0 } };
    lastTap = null;
  }

  function moveTwo(now) {
    const [a, b] = [...touches.values()];
    const c = mid(a, b);
    const d = dist(a, b);
    g.maxMove = Math.max(g.maxMove, dist(c, g.c0), Math.abs(d - g.d0));
    if (g.mode === 'pending') {
      if (Math.abs(d - g.d0) > 22) { g.mode = 'pinch'; g.d0 = d; g.z0 = view.layout.zoom; g.last = c; }
      else if (dist(c, g.c0) > 10) g.mode = 'scroll';
      else return;
    }
    const dx = c.x - g.last.x;
    const dy = c.y - g.last.y;
    const dt = Math.max(1, now - g.lastT);
    if (g.mode === 'pinch') {
      view.panBy(dx, dy);
      view.setZoom(g.z0 * (d / g.d0), c);
      if (trackpad()) showRing(true);
      else if (!$('pointerRing').hidden) showRing();
    } else {
      scrollBy(dx, dy, g.c0);
      g.v = { x: g.v.x * 0.6 + (dx / dt) * 0.4, y: g.v.y * 0.6 + (dy / dt) * 0.4 };
    }
    g.last = c;
    g.lastT = now;
  }

  function scrollAt(p) { return trackpad() ? cursor : remoteAt(p); }

  // Natural scrolling: the page follows your fingers.
  function scrollBy(dx, dy, at) {
    const f = clamp(1.6 / view.layout.scale, 1.2, 6);
    queueWheel(-dx * f, -dy * f, scrollAt(at));
  }

  function endTwo(now) {
    if (g.mode === 'pending' && now - g.t0 < 320 && g.maxMove < 14) {
      const n = trackpad() ? cursor : remoteAt(g.c0);
      click(2, n);
      fx(view.toStage(n.x, n.y), 'right');
      showRing();
    } else if (g.mode === 'scroll' && now - g.lastT < 80) {
      startInertia(g.v, g.c0);
    }
    g = { kind: 'done' };
  }

  function startInertia(v, at) {
    const speed = Math.hypot(v.x, v.y);
    if (speed < 0.35) return;
    let vx = v.x;
    let vy = v.y;
    let last = performance.now();
    const t0 = last;
    const step = (now) => {
      if (!inertia) return;
      const dt = Math.min(40, now - last);
      last = now;
      vx *= Math.pow(0.94, dt / 16);
      vy *= Math.pow(0.94, dt / 16);
      if (Math.hypot(vx, vy) < 0.04 || now - t0 > 1600) { inertia = null; return; }
      scrollBy(vx * dt, vy * dt, at);
      inertia = requestAnimationFrame(step);
    };
    inertia = requestAnimationFrame(step);
  }

  function stopInertia() {
    if (inertia) { cancelAnimationFrame(inertia); inertia = null; }
  }

  function startThree(now) {
    if (g && g.kind === 'two' && g.mode === 'pending') { /* becomes three */ }
    const pts = [...touches.values()];
    const c = { x: pts.reduce((a, p) => a + p.x, 0) / pts.length, y: pts.reduce((a, p) => a + p.y, 0) / pts.length };
    g = { kind: 'three', t0: now, c0: c, maxMove: 0 };
  }

  function onPointerDown(e) {
    if (!live()) return;
    if (e.pointerType === 'mouse') {
      e.preventDefault();
      const el = kbd();
      if (document.activeElement !== el && !IS_TOUCH_DEVICE) el.focus({ preventScroll: true });
      view.flushClipboard();
      try { stage().setPointerCapture(e.pointerId); } catch { /* ignore */ }
      if (!view.toolbar.collapsed && !tbAuto) view.toolbar.arm(400);
      if (!active()) return;
      moveTo(remoteAt(stagePoint(e)), true);
      mouseButtons(e);
      return;
    }
    e.preventDefault();
    stopInertia();
    if (!$('menu').hidden) closeMenu();
    if (!view.toolbar.collapsed) view.toolbar.collapse();
    try { stage().setPointerCapture(e.pointerId); } catch { /* ignore */ }
    const p = stagePoint(e);
    const now = performance.now();
    if (e.pointerType === 'pen') {
      g = { kind: 'pen', button: e.button === 2 || e.button === 5 || (e.buttons & 2) ? 2 : 0 };
      const n = remoteAt(p);
      moveTo(n, true);
      press(g.button, n);
      showRing(true);
      return;
    }
    touches.set(e.pointerId, { x: p.x, y: p.y });
    const count = touches.size;
    if (count === 1) startOne(p, now);
    else if (count === 2) startTwo(now);
    else if (count === 3) startThree(now);
  }

  function onPointerMove(e) {
    if (e.pointerType === 'mouse') { onMouseMove(e); return; }
    if (!live()) return;
    const p = stagePoint(e);
    const now = performance.now();
    if (e.pointerType === 'pen') {
      moveTo(remoteAt(p));
      showRing(!!(g && g.kind === 'pen'));
      return;
    }
    const t = touches.get(e.pointerId);
    if (!t) return;
    t.x = p.x;
    t.y = p.y;
    if (!g) return;
    if (g.kind === 'one' && touches.size === 1) moveOne(p, now);
    else if (g.kind === 'two' && touches.size === 2) moveTwo(now);
    else if (g.kind === 'three') {
      const pts = [...touches.values()];
      const c = { x: pts.reduce((a, q) => a + q.x, 0) / pts.length, y: pts.reduce((a, q) => a + q.y, 0) / pts.length };
      g.maxMove = Math.max(g.maxMove, dist(c, g.c0));
    }
  }

  function onPointerUp(e) {
    if (e.pointerType === 'mouse') {
      if (!attached) return;
      if (active()) { moveTo(remoteAt(stagePoint(e)), true); mouseButtons(e); }
      return;
    }
    const now = performance.now();
    const cancelled = e.type === 'pointercancel';
    if (e.pointerType === 'pen') {
      if (g && g.kind === 'pen') {
        release(g.button, remoteAt(stagePoint(e)));
        g = null;
        showRing();
      }
      return;
    }
    if (!touches.has(e.pointerId)) return;
    touches.delete(e.pointerId);
    if (!g || !live()) { if (!touches.size) g = null; return; }
    if (g.kind === 'one' && touches.size === 0) { endOne(now, cancelled); g = null; }
    else if (g.kind === 'two' && touches.size < 2) endTwo(now);
    else if (g.kind === 'three' && touches.size < 3) {
      if (!cancelled && now - g.t0 < 450 && g.maxMove < 30) toggleKeyboard();
      g = { kind: 'done' };
    }
    if (!touches.size) g = null;
  }

  function onWheel(e) {
    if (!live()) return;
    e.preventDefault();
    if (overlayOpen()) return;
    let dx = e.deltaX;
    let dy = e.deltaY;
    if (e.deltaMode === 1) { dx *= 40; dy *= 40; } else if (e.deltaMode === 2) { dx *= 800; dy *= 800; }
    const p = stagePoint(e);
    // A trackpad pinch arrives as Ctrl+scroll without the Ctrl key: zoom here, not on the PC.
    if (e.ctrlKey && !physCtrl) {
      view.mouse = p;
      view.setZoom(view.layout.zoom * Math.exp(-dy * 0.012), p);
      return;
    }
    if (settings.reverseScroll) { dx = -dx; dy = -dy; }
    view.mouse = p;
    queueWheel(dx, dy, remoteAt(p));
  }

  // Safari on Macs reports trackpad pinches as "gesture" events.
  function onGestureStart(e) {
    e.preventDefault();
    if (IS_TOUCH_DEVICE) return;
    gestureZoom = view.layout.zoom;
  }
  function onGestureChange(e) {
    e.preventDefault();
    if (IS_TOUCH_DEVICE || gestureZoom == null) return;
    view.setZoom(gestureZoom * e.scale, view.mouse || undefined);
  }
  function onGestureEnd(e) { e.preventDefault(); gestureZoom = null; }

  // ================= keyboard on phones =================
  function toggleKeyboard() {
    const el = kbd();
    if (document.activeElement === el && IS_TOUCH_DEVICE) { el.blur(); return; }
    kbdReset();
    el.focus({ preventScroll: true });
    kbdReset();
  }

  let keybarPinned = false;
  function toggleKeybar() {
    keybarPinned = $('keybar').hidden;
    showKeybar(keybarPinned);
  }

  function showKeybar(on) {
    const kb = $('keybar');
    if (on === !kb.hidden) return;
    kb.hidden = !on;
    placeKeybar();
    view.relayout();
    if (on) view.reveal(cursor.x, cursor.y, 60);
  }

  function placeKeybar() {
    const kb = $('keybar');
    const vv = window.visualViewport;
    if (kb.hidden || !vv) return;
    const covered = Math.max(0, window.innerHeight - (vv.height + vv.offsetTop));
    kb.style.transform = covered > 0 ? `translateY(${-covered}px)` : '';
    kb.classList.toggle('with-kbd', covered > 40);
    document.body.style.setProperty('--kb-covered', `${covered}px`);
  }

  function buildKeybar() {
    const box = $('keybarKeys');
    box.replaceChildren(...keybarKeys().map((k) => {
      if (k.sep) return h('span', { class: 'key-sep' });
      const b = h('button', {
        class: `key${k.mod ? ' mod' : ''}`, type: 'button', 'data-code': k.code || k.mod, title: k.title || null, 'aria-label': k.title || k.label
      }, k.label);
      // Keep the keyboard open: don't let the key take focus.
      b.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        if (!live()) return;
        if (k.mod) { tapModifier(k.mod); return; }
        namedTap(k.code);
        b.classList.add('flash');
        if (k.repeat) {
          let n = 0;
          const rep = () => { namedTap(k.code); n++; b.repeatTimer = setTimeout(rep, n > 8 ? 40 : 70); };
          b.repeatTimer = setTimeout(rep, 420);
        }
      });
      const stop = () => { clearTimeout(b.repeatTimer); b.classList.remove('flash'); };
      b.addEventListener('pointerup', stop);
      b.addEventListener('pointercancel', stop);
      b.addEventListener('pointerleave', stop);
      return b;
    }));
  }

  function wireHideKey() {
    const hide = document.querySelector('.keybar-hide');
    hide.addEventListener('pointerdown', (e) => e.preventDefault());
    hide.addEventListener('click', () => {
      keybarPinned = false;
      if (document.activeElement === kbd()) kbd().blur();
      showKeybar(false);
    });
  }

  function paintKeybar() {
    for (const b of document.querySelectorAll('#keybarKeys .key.mod')) {
      const st = mods[b.dataset.code];
      b.classList.toggle('latched', st === 1);
      b.classList.toggle('locked', st === 2);
      b.setAttribute('aria-pressed', String(st > 0));
    }
  }

  // ================= hooking up =================
  const listeners = [];
  function on(target, type, fn, opts) {
    target.addEventListener(type, fn, opts);
    listeners.push(() => target.removeEventListener(type, fn, opts));
  }

  function attach(sess) {
    detach();
    s = sess;
    attached = true;
    cursor = { x: 0.5, y: 0.5 };
    lastButtons = 0;
    down.clear();
    lastTap = null;
    g = null;
    touches.clear();
    keybarPinned = false;
    clearModifiers(false);
    const st = stage();
    on(st, 'pointerdown', onPointerDown);
    on(st, 'pointermove', onPointerMove);
    on(st, 'pointerup', onPointerUp);
    on(st, 'pointercancel', onPointerUp);
    on(st, 'lostpointercapture', (e) => { if (e.pointerType === 'touch' && touches.has(e.pointerId)) onPointerUp(e); });
    on(st, 'wheel', onWheel, { passive: false });
    on(st, 'contextmenu', (e) => e.preventDefault());
    on(st, 'mousedown', (e) => { if (e.button > 2) e.preventDefault(); });
    on(st, 'mouseup', (e) => { if (e.button > 2) e.preventDefault(); });
    on(st, 'auxclick', (e) => e.preventDefault());
    on(st, 'dragstart', (e) => e.preventDefault());
    on(document, 'gesturestart', onGestureStart);
    on(document, 'gesturechange', onGestureChange);
    on(document, 'gestureend', onGestureEnd);
    on(document, 'keydown', onKeyDown);
    on(document, 'keyup', onKeyUp);
    on(document, 'paste', onPaste);
    on(window, 'blur', onBlur);
    const el = kbd();
    on(el, 'beforeinput', onBeforeInput);
    on(el, 'input', onInput);
    on(el, 'compositionstart', () => { composing = true; });
    on(el, 'compositionend', () => {
      composing = false;
      setTimeout(() => { if (live() && IS_TOUCH_DEVICE) kbdDiff(true); else kbdReset(); }, 0);
    });
    on(el, 'focus', () => { kbdReset(); if (IS_TOUCH_DEVICE) showKeybar(true); });
    on(el, 'blur', () => { if (IS_TOUCH_DEVICE && !keybarPinned) showKeybar(false); });
    // iPhones scroll the page to show a focused box: keep the session pinned in place.
    on(window, 'scroll', () => { if (window.scrollY || window.scrollX) window.scrollTo(0, 0); });
    // Files dropped on the picture go to the PC.
    let dragDepth = 0;
    on(st, 'dragenter', (e) => { if (hasFiles(e)) { e.preventDefault(); dragDepth++; $('dropZone').hidden = false; } });
    on(st, 'dragover', (e) => { if (hasFiles(e)) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; } });
    on(st, 'dragleave', () => { dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) $('dropZone').hidden = true; });
    on(st, 'drop', (e) => {
      e.preventDefault();
      dragDepth = 0;
      $('dropZone').hidden = true;
      if (s && e.dataTransfer && e.dataTransfer.files.length) s.files.add(e.dataTransfer.files);
    });
    kbdReset();
    if (!IS_TOUCH_DEVICE) setTimeout(() => { if (attached && !overlayOpen()) kbd().focus({ preventScroll: true }); }, 50);
    onModeChange();
  }

  function hasFiles(e) { return !!(e.dataTransfer && [...(e.dataTransfer.types || [])].includes('Files')); }

  function detach() {
    for (const off of listeners.splice(0)) off();
    if (attached && s && s.live) send({ type: 'release-all' });
    reset();
    attached = false;
    s = null;
    const el = kbd();
    if (document.activeElement === el) el.blur();
    showKeybar(false);
    $('pointerRing').hidden = true;
  }

  // The connection dropped: forget what was held (the PC lets go by itself).
  function reset() {
    stopInertia();
    clearTimeout(pasteWait);
    pasteWait = null;
    if (g && g.holdTimer) clearTimeout(g.holdTimer);
    g = null;
    touches.clear();
    lastTap = null;
    down.clear();
    lastButtons = 0;
    mac.cmd = false; mac.sent = false; mac.alt = false; mac.altSent = false;
    pendingMove = null;
    wheelAcc = null;
    for (const c of MOD_CODES) mods[c] = 0;
    paintKeybar();
    $('pointerRing').classList.remove('pressed');
  }

  function releaseAll() {
    send({ type: 'release-all' });
    down.clear();
    lastButtons = 0;
    clearModifiers(false);
    mac.sent = false;
    mac.altSent = false;
  }

  function onLayout() {
    const ring = $('pointerRing');
    if (!ring.hidden) {
      const p = view.toStage(cursor.x, cursor.y);
      ring.style.transform = `translate(${p.x}px, ${p.y}px)`;
    }
  }

  function onModeChange() {
    const ring = $('pointerRing');
    ring.classList.toggle('cursor', trackpad());
    if (trackpad()) showRing(true);
    else ring.classList.add('fading');
  }

  function onViewport() {
    placeKeybar();
    if (!$('keybar').hidden) view.reveal(cursor.x, cursor.y, 60);
  }

  buildKeybar();
  wireHideKey();

  window.ghostInput = {
    attach, detach, reset, releaseAll, combo, toggleKeyboard, toggleKeybar, onLayout, onModeChange, onViewport, hostChanged: buildKeybar
  };
})();
