// Ghost: which key on this computer each key name from a viewer means.
//
// Values are the names Ghost's input library (libnut) uses. Viewers send either a
// physical key ("KeyA", its position on the keyboard) or a named one ("Enter").
'use strict';

// Physical keys, by KeyboardEvent.code.
const CODE_KEYS = {
  Escape: 'escape', Backquote: '`', Minus: '-', Equal: '=', Backspace: 'backspace', Tab: 'tab',
  BracketLeft: '[', BracketRight: ']', Backslash: '\\', CapsLock: 'caps_lock',
  Semicolon: ';', Quote: "'", Enter: 'return', Comma: ',', Period: '.', Slash: '/', Space: 'space',
  ShiftLeft: 'shift', ShiftRight: 'right_shift', ControlLeft: 'control', ControlRight: 'right_control',
  AltLeft: 'alt', AltRight: 'right_alt', MetaLeft: 'meta', MetaRight: 'right_meta', OSLeft: 'meta', OSRight: 'right_meta',
  ContextMenu: 'menu',
  ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right',
  Insert: 'insert', Delete: 'delete', Home: 'home', End: 'end', PageUp: 'pageup', PageDown: 'pagedown',
  PrintScreen: 'printscreen', ScrollLock: 'scroll_lock', NumLock: 'num_lock', Pause: 'pause',
  NumpadDecimal: 'numpad_decimal', NumpadAdd: 'add', NumpadSubtract: 'subtract',
  NumpadMultiply: 'multiply', NumpadDivide: 'divide', NumpadEnter: 'enter',
  AudioVolumeMute: 'audio_mute', AudioVolumeDown: 'audio_vol_down', AudioVolumeUp: 'audio_vol_up',
  MediaPlayPause: 'audio_play', MediaStop: 'audio_stop', MediaTrackNext: 'audio_next', MediaTrackPrevious: 'audio_prev'
};
for (let i = 1; i <= 24; i++) CODE_KEYS[`F${i}`] = `f${i}`;
for (let i = 0; i <= 9; i++) {
  CODE_KEYS[`Digit${i}`] = String(i);
  CODE_KEYS[`Numpad${i}`] = `numpad_${i}`;
}
for (const ch of 'abcdefghijklmnopqrstuvwxyz') CODE_KEYS[`Key${ch.toUpperCase()}`] = ch;

// Keys by KeyboardEvent.key, for buttons on a phone's key bar (which have no physical position).
const NAMED_KEYS = {
  Enter: 'return', Backspace: 'backspace', Tab: 'tab', Escape: 'escape', ' ': 'space', Spacebar: 'space',
  ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right',
  Shift: 'shift', Control: 'control', Alt: 'alt', AltGraph: 'right_alt', Meta: 'meta', OS: 'meta', Win: 'meta',
  Delete: 'delete', Insert: 'insert', Home: 'home', End: 'end', PageUp: 'pageup', PageDown: 'pagedown',
  CapsLock: 'caps_lock', PrintScreen: 'printscreen', ContextMenu: 'menu', ScrollLock: 'scroll_lock', NumLock: 'num_lock'
};
for (let i = 1; i <= 24; i++) NAMED_KEYS[`F${i}`] = `f${i}`;

// Characters with their own key on a US keyboard, for shortcuts like Ctrl+C sent from a phone.
const CHAR_KEYS = new Set([..."abcdefghijklmnopqrstuvwxyz0123456789-=[]\\;',./`"]);

const own = (map, key) => (typeof key === 'string' && Object.hasOwn(map, key) ? map[key] : undefined);
const keyForCode = (code) => own(CODE_KEYS, code);
const keyForName = (name) => own(NAMED_KEYS, name);
function keyForChar(ch) {
  const c = typeof ch === 'string' ? ch.toLowerCase() : '';
  return CHAR_KEYS.has(c) ? c : undefined;
}

// What a key does, whatever name it was sent under.
const ROLE = {
  shift: 'shift', right_shift: 'shift', control: 'control', right_control: 'control',
  alt: 'alt', right_alt: 'alt', meta: 'meta', right_meta: 'meta'
};
/** 'shift' | 'control' | 'alt' | 'meta', or null for a key that isn't a modifier. */
const modifierOf = (key) => ROLE[key] || null;

module.exports = { CODE_KEYS, NAMED_KEYS, keyForCode, keyForName, keyForChar, modifierOf };
