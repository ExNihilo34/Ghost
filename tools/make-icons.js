// Draws every Ghost icon: app icon (PNG + Windows ICO), tray icons, web/iPhone
// icons, the phone apps' logo, and the installer's side and header pictures.
//
// Needs a Chrome/Chromium and the playwright-core package:
//   npm i -g playwright-core   (or set PLAYWRIGHT_CORE=/path/to/playwright-core)
//   CHROME=/path/to/chrome node tools/make-icons.js
'use strict';

const fs = require('fs');
const path = require('path');
const brand = require('./brand');

const { chromium } = require(process.env.PLAYWRIGHT_CORE || 'playwright-core');
const CHROME = process.env.CHROME || '/usr/bin/google-chrome';
const ROOT = path.join(__dirname, '..');
const BUILD = path.join(ROOT, 'desktop', 'build');
const WEB = path.join(ROOT, 'desktop', 'public', 'icons');
const PHONE = path.join(ROOT, 'mobile', 'assets');

async function renderSvg(page, svg, size, { transparent = true } = {}) {
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(`<!DOCTYPE html><html><body style="margin:0;background:transparent">
    <div style="width:${size}px;height:${size}px">${svg.replace('<svg ', `<svg width="${size}" height="${size}" `)}</div></body></html>`);
  await page.waitForTimeout(60);
  return page.screenshot({ omitBackground: transparent, clip: { x: 0, y: 0, width: size, height: size } });
}

async function renderHtml(page, html, width, height) {
  await page.setViewportSize({ width, height });
  await page.setContent(html);
  await page.waitForTimeout(200);
  return page.screenshot({ clip: { x: 0, y: 0, width, height } });
}

// Windows .ico holding PNG images (supported by Windows Vista and later).
function makeIco(images) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  const dir = Buffer.alloc(16 * images.length);
  let offset = 6 + dir.length;
  images.forEach(({ size, png }, i) => {
    const e = i * 16;
    dir.writeUInt8(size >= 256 ? 0 : size, e);
    dir.writeUInt8(size >= 256 ? 0 : size, e + 1);
    dir.writeUInt8(0, e + 2);
    dir.writeUInt8(0, e + 3);
    dir.writeUInt16LE(1, e + 4);
    dir.writeUInt16LE(32, e + 6);
    dir.writeUInt32LE(png.length, e + 8);
    dir.writeUInt32LE(offset, e + 12);
    offset += png.length;
  });
  return Buffer.concat([header, dir, ...images.map((i) => i.png)]);
}

// 24-bit BMP from raw RGBA pixels (the installer needs .bmp pictures).
function makeBmp(width, height, rgba) {
  const rowSize = Math.ceil((width * 3) / 4) * 4;
  const data = Buffer.alloc(rowSize * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const src = (y * width + x) * 4;
      const dst = (height - 1 - y) * rowSize + x * 3;
      data[dst] = rgba[src + 2];
      data[dst + 1] = rgba[src + 1];
      data[dst + 2] = rgba[src];
    }
  }
  const file = Buffer.alloc(54);
  file.write('BM', 0);
  file.writeUInt32LE(54 + data.length, 2);
  file.writeUInt32LE(54, 10);
  file.writeUInt32LE(40, 14);
  file.writeInt32LE(width, 18);
  file.writeInt32LE(height, 22);
  file.writeUInt16LE(1, 26);
  file.writeUInt16LE(24, 28);
  file.writeUInt32LE(data.length, 34);
  file.writeInt32LE(2835, 38);
  file.writeInt32LE(2835, 42);
  return Buffer.concat([file, data]);
}

async function pixelsOf(page, pngBuffer, width, height) {
  const b64 = pngBuffer.toString('base64');
  await page.setViewportSize({ width, height });
  return Buffer.from(await page.evaluate(async ({ b64, width, height }) => {
    const img = new Image();
    img.src = `data:image/png;base64,${b64}`;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = width; c.height = height;
    const ctx = c.getContext('2d');
    ctx.drawImage(img, 0, 0);
    return Array.from(ctx.getImageData(0, 0, width, height).data);
  }, { b64, width, height }));
}

const RAIN_SCRIPT = `
  const c = document.getElementById('rain'); const ctx = c.getContext('2d');
  const W = c.width, H = c.height, F = 11; const cols = Math.ceil(W / F);
  const glyphs = 'ｱｲｳｴｵｶｷｸｹｺｻｼｽｾｿﾀﾁﾂﾃﾄﾅﾆﾇﾈﾉﾊﾋﾌﾍﾎﾏﾐﾑﾒﾓﾔﾕﾖﾗﾘﾙﾚﾛﾜﾝ0123456789';
  let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  ctx.font = F + "px 'JetBrains Mono', 'Noto Sans JP', monospace";
  for (let i = 0; i < cols; i++) {
    const head = Math.floor(rnd() * (H / F + 10)); const len = 6 + Math.floor(rnd() * 14);
    for (let j = 0; j < len; j++) {
      const row = head - j; if (row < 0) continue;
      const a = j === 0 ? 0.9 : Math.max(0, 0.55 - j / len * 0.55);
      ctx.fillStyle = j === 0 ? 'rgba(200,255,215,' + a + ')' : 'rgba(0,255,65,' + a * 0.6 + ')';
      ctx.fillText(glyphs[Math.floor(rnd() * glyphs.length)], i * F, row * F);
    }
  }`;

async function main() {
  fs.mkdirSync(BUILD, { recursive: true });
  fs.mkdirSync(WEB, { recursive: true });
  const browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox'] });
  const page = await browser.newPage();

  // App icon
  const full = brand.appIcon();
  fs.writeFileSync(path.join(BUILD, 'icon.png'), await renderSvg(page, full, 512));
  fs.writeFileSync(path.join(BUILD, 'icon.svg'), full);
  const ico = [];
  for (const size of [16, 20, 24, 32, 40, 48]) ico.push({ size, png: await renderSvg(page, brand.smallIcon(), size) });
  for (const size of [64, 128, 256]) ico.push({ size, png: await renderSvg(page, brand.appIcon({ rain: size >= 128 }), size) });
  fs.writeFileSync(path.join(BUILD, 'icon.ico'), makeIco(ico));

  // Tray icons, with sharper versions for scaled Windows displays.
  for (const state of ['off', 'on', 'live']) {
    const svg = brand.trayIcon(state);
    fs.writeFileSync(path.join(BUILD, `tray-${state}.png`), await renderSvg(page, svg, 16));
    fs.writeFileSync(path.join(BUILD, `tray-${state}@1.25x.png`), await renderSvg(page, svg, 20));
    fs.writeFileSync(path.join(BUILD, `tray-${state}@1.5x.png`), await renderSvg(page, svg, 24));
    fs.writeFileSync(path.join(BUILD, `tray-${state}@2x.png`), await renderSvg(page, svg, 32));
  }

  // Web, iPhone home screen and browser tab icons.
  fs.writeFileSync(path.join(WEB, 'icon-192.png'), await renderSvg(page, brand.appIcon(), 192));
  fs.writeFileSync(path.join(WEB, 'icon-512.png'), await renderSvg(page, brand.appIcon(), 512));
  fs.writeFileSync(path.join(WEB, 'maskable-512.png'), await renderSvg(page, brand.appIcon({ rounded: false, inset: 8 }), 512, { transparent: false }));
  fs.writeFileSync(path.join(WEB, 'apple-touch-icon.png'), await renderSvg(page, brand.appIcon({ rounded: false }), 180, { transparent: false }));
  fs.writeFileSync(path.join(WEB, 'favicon-32.png'), await renderSvg(page, brand.smallIcon(), 32));
  fs.writeFileSync(path.join(WEB, 'favicon.svg'), brand.smallIcon());

  // Phone apps: `npm run assets` (in mobile/) turns this into their icon and start screen.
  fs.mkdirSync(PHONE, { recursive: true });
  fs.writeFileSync(path.join(PHONE, 'logo.png'), await renderSvg(page, brand.logo(), 1024));

  // Installer pictures.
  const markSvg = brand.mark({});
  const sidebar = `<!DOCTYPE html><html><body style="margin:0;background:#000;overflow:hidden">
    <div style="position:relative;width:164px;height:314px;background:radial-gradient(120% 70% at 50% 38%,#06301a 0%,#020c05 55%,#000 100%)">
      <canvas id="rain" width="164" height="314" style="position:absolute;inset:0;opacity:.55"></canvas>
      <div style="position:absolute;left:0;right:0;top:92px;display:flex;justify-content:center;filter:drop-shadow(0 0 10px rgba(0,255,65,.55))">
        ${markSvg.replace('<svg ', '<svg width="84" height="84" ')}
      </div>
      <div style="position:absolute;left:0;right:0;top:190px;text-align:center;font:700 22px/1 'JetBrains Mono',monospace;letter-spacing:7px;color:#00ff41;text-shadow:0 0 12px rgba(0,255,65,.6)">GHOST</div>
      <div style="position:absolute;left:0;right:0;top:220px;text-align:center;font:500 9px/1.4 'JetBrains Mono',monospace;letter-spacing:1.5px;color:#7fdc9a">REMOTE DESKTOP</div>
    </div><script>${RAIN_SCRIPT}</script></body></html>`;
  const sidePng = await renderHtml(page, sidebar, 164, 314);
  fs.writeFileSync(path.join(BUILD, 'installer-welcome.bmp'), makeBmp(164, 314, await pixelsOf(page, sidePng, 164, 314)));
  const header = `<!DOCTYPE html><html><body style="margin:0;background:#000">
    <div style="width:150px;height:57px;display:flex;align-items:center;justify-content:center;gap:9px;background:linear-gradient(90deg,#000,#03140a)">
      ${markSvg.replace('<svg ', '<svg width="30" height="30" style="filter:drop-shadow(0 0 5px rgba(0,255,65,.6))" ')}
      <span style="font:700 17px/1 'JetBrains Mono',monospace;letter-spacing:4px;color:#00ff41">GHOST</span>
    </div></body></html>`;
  const headPng = await renderHtml(page, header, 150, 57);
  fs.writeFileSync(path.join(BUILD, 'installer-header.bmp'), makeBmp(150, 57, await pixelsOf(page, headPng, 150, 57)));

  await browser.close();
  console.log('Icons written to desktop/build, desktop/public/icons and mobile/assets');
}

main().catch((err) => { console.error(err); process.exit(1); });
