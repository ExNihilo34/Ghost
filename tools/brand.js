// Ghost brand artwork as SVG, shared by the icon generator and the apps.
'use strict';

// The ghost's outline, on a 64 x 64 grid.
const GHOST_PATH = 'M14 27.5C14 17.5 22 9.5 32 9.5S50 17.5 50 27.5V49c0 3.2-2.6 5.6-5.4 4.4-1.4-.6-2.6-1.4-4-1.4-1.9 0-3 2.8-5.4 2.8-2.2 0-2.8-2.8-5-2.8s-3.2 2.8-5.4 2.8c-2.3 0-3.4-2.8-5.4-2.8-1.5 0-2.5 1.2-3.5 1.4-1.1.2-1.9-.8-1.9-2V27.5z';
const EYES = (fill) => `<rect x="23.5" y="22.5" width="5" height="9.5" rx="1.3" fill="${fill}"/><rect x="35.5" y="22.5" width="5" height="9.5" rx="1.3" fill="${fill}"/>`;
const EYES_BOLD = (fill) => `<rect x="23" y="22" width="6" height="11" rx="1.5" fill="${fill}"/><rect x="35" y="22" width="6" height="11" rx="1.5" fill="${fill}"/>`;

// Full app icon: dark tile, faint digital rain, glowing ghost that dissolves into scan lines.
function appIcon({ rain = true, rounded = true, inset = 0 } = {}) {
  const s = 64;
  const scale = (s - inset * 2) / s;
  const tile = rounded ? `<rect width="64" height="64" rx="14" fill="url(#bg)"/>` : `<rect width="64" height="64" fill="url(#bg)"/>`;
  const rim = rounded ? `<rect x=".5" y=".5" width="63" height="63" rx="13.5" fill="none" stroke="#00ff41" stroke-opacity=".2"/>` : '';
  const glyphs = rain ? `
  <g font-family="'JetBrains Mono', 'Noto Sans JP', monospace" font-size="5" fill="#00ff41" opacity=".26">
    <text x="5" y="10">ｱ</text><text x="5" y="16" opacity=".6">7</text><text x="5" y="22" opacity=".3">ﾊ</text>
    <text x="56" y="30">ﾐ</text><text x="56" y="36" opacity=".6">ｸ</text><text x="56" y="42" opacity=".3">2</text>
    <text x="8.5" y="50" opacity=".5">ﾂ</text><text x="8.5" y="56" opacity=".25">0</text>
    <text x="52" y="12" opacity=".4">ﾓ</text><text x="52" y="58" opacity=".55">ﾈ</text>
  </g>` : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <defs>
    <linearGradient id="body" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#a6ffc0"/><stop offset=".42" stop-color="#00ff41"/><stop offset="1" stop-color="#00c236"/></linearGradient>
    <radialGradient id="bg" cx=".5" cy=".4" r=".75"><stop offset="0" stop-color="#07301a"/><stop offset=".55" stop-color="#020e06"/><stop offset="1" stop-color="#000"/></radialGradient>
    <filter id="glow" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="2.6"/></filter>
    <mask id="dissolve"><rect width="64" height="64" fill="#fff"/>
      <rect y="37.2" width="64" height=".9" fill="#000"/><rect y="40.6" width="64" height="1.3" fill="#000"/>
      <rect y="44.2" width="64" height="1.8" fill="#000"/><rect y="48.1" width="64" height="2.4" fill="#000"/>
    </mask>
  </defs>
  ${tile}${glyphs}
  <g transform="translate(${inset} ${inset}) scale(${scale})">
    <path d="${GHOST_PATH}" fill="#00ff41" filter="url(#glow)" opacity=".42"/>
    <path d="${GHOST_PATH}" fill="url(#body)" mask="url(#dissolve)"/>
    ${EYES('#002a0c')}
  </g>
  ${rim}
</svg>`;
}

// The glowing ghost on its own, on a clear background: the phone apps' icon and
// start screen are made from it (mobile/assets/logo.png), on black. It is drawn at
// 70% size, so Android's round icon masks don't cut off its head or feet.
function logo() {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <defs>
    <linearGradient id="body" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#a6ffc0"/><stop offset=".42" stop-color="#00ff41"/><stop offset="1" stop-color="#00c236"/></linearGradient>
    <filter id="glow" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="2.6"/></filter>
    <mask id="dissolve"><rect width="64" height="64" fill="#fff"/>
      <rect y="37.2" width="64" height=".9" fill="#000"/><rect y="40.6" width="64" height="1.3" fill="#000"/>
      <rect y="44.2" width="64" height="1.8" fill="#000"/><rect y="48.1" width="64" height="2.4" fill="#000"/>
    </mask>
  </defs>
  <g transform="translate(32 32) scale(.7) translate(-32 -32.4)">
    <path d="${GHOST_PATH}" fill="#00ff41" filter="url(#glow)" opacity=".5"/>
    <path d="${GHOST_PATH}" fill="url(#body)" mask="url(#dissolve)"/>
    ${EYES('#002a0c')}
  </g>
</svg>`;
}

// Simple, solid mark for small sizes (16-48 px) and in-app logos.
function mark({ fill = '#00ff41', eyes = '#001a07', outline = null } = {}) {
  const stroke = outline ? ` stroke="${outline}" stroke-width="3" stroke-linejoin="round" paint-order="stroke"` : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><path d="${GHOST_PATH}" fill="${fill}"${stroke}/>${EYES_BOLD(eyes)}</svg>`;
}

// Small icon on a dark tile, for 16-48 px app icon sizes.
function smallIcon() {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="12" fill="#020e06"/><rect x="1" y="1" width="62" height="62" rx="11" fill="none" stroke="#00ff41" stroke-opacity=".35" stroke-width="2"/><g transform="translate(3.2 3.6) scale(.9)"><path d="${GHOST_PATH}" fill="#00ff41"/>${EYES_BOLD('#001a07')}</g></svg>`;
}

// Tray icons: works on both light and dark taskbars.
function trayIcon(state) {
  const fill = state === 'off' ? '#9aa8a0' : '#00e63b';
  const badge = state === 'live'
    ? '<circle cx="50" cy="15" r="11" fill="#ff3d4f" stroke="#ffffff" stroke-width="4"/>'
    : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><path d="${GHOST_PATH}" fill="${fill}" stroke="#0b2414" stroke-width="3.2" stroke-linejoin="round" paint-order="stroke"/>${EYES_BOLD('#06140b')}${badge}</svg>`;
}

module.exports = { GHOST_PATH, appIcon, logo, mark, smallIcon, trayIcon };
