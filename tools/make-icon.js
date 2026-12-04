// Draws the NeonJump icon (neon orange ring, cyan "jump" arrow) as a square PNG.
// Usage: node tools/make-icon.js <output.png> [size]   (size defaults to 512)
// desktop/build/icon.png is 512; mobile/assets/logo.png is 1024 (what the phone
// icon and start-screen tool expects).
const fs = require('fs');
const zlib = require('zlib');
const S = Number(process.argv[3]) || 512;
const scale = S / 512; // the drawing below is laid out for 512 px
const px = Buffer.alloc(S * S * 4);
const orange = [255, 95, 31], cyan = [0, 240, 255], bg = [7, 11, 18];
function blend(i, c, a) { for (let k = 0; k < 3; k++) px[i + k] = Math.round(px[i + k] * (1 - a) + c[k] * a); px[i + 3] = Math.max(px[i + 3], Math.round(255 * a)); }
function distSeg(x, y, x1, y1, x2, y2) {
  const dx = x2 - x1, dy = y2 - y1; const t = Math.max(0, Math.min(1, ((x - x1) * dx + (y - y1) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(x - (x1 + t * dx), y - (y1 + t * dy));
}
const c = S / 2;
const segs = [[150, 340, 256, 190], [256, 190, 362, 340], [256, 190, 256, 400]].map((s) => s.map((v) => v * scale));
for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
  const i = (y * S + x) * 4; const r = Math.hypot(x - c + 0.5, y - c + 0.5);
  // rounded dark background disc
  const bgA = Math.max(0, Math.min(1, 246 * scale - r)); if (bgA > 0) blend(i, bg, bgA);
  // glow + ring
  const ringD = Math.abs(r - 205 * scale);
  if (ringD < 60 * scale) blend(i, orange, Math.max(0, 0.35 * (1 - ringD / (60 * scale))) * bgA);
  blend(i, orange, Math.max(0, Math.min(1, 18 * scale - ringD)) * bgA);
  // cyan arrow
  const d = Math.min(...segs.map((s) => distSeg(x, y, ...s)));
  if (d < 50 * scale) blend(i, cyan, 0.3 * (1 - d / (50 * scale)) * bgA);
  blend(i, cyan, Math.max(0, Math.min(1, 22 * scale - d)) * bgA);
}
function crc32(buf) { let c, crc = 0xffffffff; for (let n = 0; n < buf.length; n++) { c = (crc ^ buf[n]) & 0xff; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crc = (crc >>> 8) ^ c; } return (crc ^ 0xffffffff) >>> 0; }
function chunk(type, data) { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td)); return Buffer.concat([len, td, crc]); }
const raw = Buffer.alloc((S * 4 + 1) * S);
for (let y = 0; y < S; y++) { raw[y * (S * 4 + 1)] = 0; px.copy(raw, y * (S * 4 + 1) + 1, y * S * 4, (y + 1) * S * 4); }
const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(S, 0); ihdr.writeUInt32BE(S, 4); ihdr[8] = 8; ihdr[9] = 6;
const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
fs.writeFileSync(process.argv[2] || 'icon.png', png);
console.log('wrote', process.argv[2]);
