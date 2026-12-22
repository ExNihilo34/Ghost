// Ghost: this computer's screens. Which one is being shown, where on it the pointer goes,
// and (on Windows) changing its size to suit the connected device.
'use strict';

const { bestFit, menuModes } = require('./displaymode');

const ANSWER_MS = 6000;           // how long listing the screens may take...
const NO_PERMISSION_MS = 2500;    // ...and when macOS hasn't allowed it (yet)

/**
 * @param {object} o
 * @param {object} o.screen            Electron's screen
 * @param {object} o.desktopCapturer   Electron's desktopCapturer
 * @param {object} o.displayModes      see displaymode.js
 * @param {() => boolean} [o.mayRecord]  has macOS allowed Ghost to record the screen?
 * @param {string} [o.platform]
 */
function createScreens({ screen, desktopCapturer, displayModes, mayRecord = () => true, platform = process.platform }) {
  let activeId = String(screen.getPrimaryDisplay().id);

  const all = () => screen.getAllDisplays();
  const has = (id) => all().some((d) => String(d.id) === String(id));
  const active = () => all().find((d) => String(d.id) === activeId) || screen.getPrimaryDisplay();
  // Without permission macOS never answers this at all. Asking is still worth it: that is
  // what makes macOS put its question on the screen and Ghost on its list.
  function capturable() {
    let timer;
    const noAnswer = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('the system didn’t answer')), mayRecord() ? ANSWER_MS : NO_PERMISSION_MS); });
    return Promise.race([desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } }), noAnswer]).finally(() => clearTimeout(timer));
  }

  // The shown screen in real pixels. Windows and Linux scaling (125%, 150%...) makes
  // Electron's own units bigger than a pixel; the pointer needs pixels.
  function pixelBounds(d) {
    if (platform === 'win32') return screen.dipToScreenRect(null, d.bounds);
    if (platform === 'linux') {
      const { x, y } = screen.dipToScreenPoint({ x: d.bounds.x, y: d.bounds.y });
      return { x, y, width: Math.round(d.bounds.width * d.scaleFactor), height: Math.round(d.bounds.height * d.scaleFactor) };
    }
    return d.bounds;
  }

  async function windowsScreen() {
    const res = await displayModes.list();
    if (!res || !res.ok || !Array.isArray(res.displays) || !res.displays.length) return { error: (res && res.error) || 'Windows didn’t list its screens.' };
    const d = active();
    const px = pixelBounds(d);
    const hit = res.displays.find((w) => Math.abs(w.x - px.x) <= 2 && Math.abs(w.y - px.y) <= 2)
      || (d.id === screen.getPrimaryDisplay().id ? res.displays.find((w) => w.primary) : null)
      || (res.displays.length === 1 ? res.displays[0] : null);
    return hit ? { display: hit } : { error: 'Ghost couldn’t tell which screen this is.' };
  }
  const describe = (w) => ({ supported: true, width: w.width, height: w.height, changed: displayModes.isChanged(w.device), modes: menuModes(w.modes) });

  return {
    get activeId() { return activeId; },
    active,
    modes: displayModes,

    /** Shows another screen. Unknown ids are ignored. */
    select(id) {
      if (has(id)) activeId = String(id);
      return activeId;
    },

    /** A screen was added, removed or moved: fall back to the main one if ours is gone. */
    refresh() { if (!has(activeId)) activeId = String(screen.getPrimaryDisplay().id); },

    /** 0..1 across the shown screen → where the pointer goes. */
    toScreenPoint(nx, ny) {
      const b = pixelBounds(active());
      return { x: Math.round(b.x + nx * (b.width - 1)), y: Math.round(b.y + ny * (b.height - 1)) };
    },

    /** The list a viewer shows. */
    list() {
      const primaryId = screen.getPrimaryDisplay().id;
      return all().map((d, i) => ({
        id: String(d.id),
        label: d.label || `Display ${i + 1}`,
        primary: d.id === primaryId,
        bounds: d.bounds,
        pixels: { width: Math.round(d.bounds.width * d.scaleFactor), height: Math.round(d.bounds.height * d.scaleFactor) },
        index: i + 1
      }));
    },

    /** What to capture for the shown screen, or null when macOS or Windows offers nothing. */
    async source() {
      const sources = await capturable();
      const id = String(active().id);
      const i = all().findIndex((d) => String(d.id) === id);
      return sources.find((s) => s.display_id === id) || sources[Math.max(0, i)] || sources[0] || null;
    },

    /** Lists or changes the shown screen's size. op: list, fit, set or reset. */
    async size({ op, width, height }) {
      if (!displayModes.supported) return { ok: false, supported: false };
      const found = await windowsScreen();
      if (!found.display) return { ok: false, supported: true, error: found.error };
      const w = found.display;
      if (op === 'list') return { ok: true, ...describe(w) };
      let res;
      if (op === 'reset') res = await displayModes.reset(w.device);
      else {
        const want = { width: Number(width) || 0, height: Number(height) || 0 };
        const target = op === 'fit' ? bestFit(w.modes, want) : w.modes.find((m) => m.width === want.width && m.height === want.height);
        if (!target) return { ok: false, ...describe(w), error: 'This screen has no size like that.' };
        if (target.width === w.width && target.height === w.height) return { ok: true, ...describe(w), same: true };
        res = await displayModes.set(w.device, target.width, target.height);
      }
      const after = (await windowsScreen()).display || w;
      return { ...describe(after), ok: !!(res && res.ok), error: res && res.ok ? undefined : (res && res.error) || 'Windows refused this screen size.' };
    }
  };
}

module.exports = { createScreens };
