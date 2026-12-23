// Ghost: hands the viewer's own files (and nothing else) to browsers.
//
// The files are read once, kept in memory, and sent compressed. Browsers ask each time
// whether their copy is still current, so an updated Ghost updates every viewer, and an
// unchanged file costs one tiny "still the same" answer.
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.webmanifest': 'application/manifest+json',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8'
};
const COMPRESS = new Set(['.html', '.js', '.css', '.svg', '.webmanifest', '.txt']);

// What the viewer page may do. It runs only its own scripts, no other site can put it in
// a frame, and it may connect to any address, because it lists and controls other computers.
const PAGE_POLICY = [
  "default-src 'none'", "script-src 'self'", "style-src 'self' 'unsafe-inline'", "font-src 'self'",
  "img-src 'self' data: blob:", "media-src 'self' data: blob: mediastream:", "manifest-src 'self'",
  'connect-src http: https: ws: wss:', "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'"
].join('; ');

const COMMON_HEADERS = {
  'Cache-Control': 'no-cache',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer'
};

function loadFiles(dir) {
  const files = new Map();
  const walk = (sub) => {
    for (const entry of fs.readdirSync(path.join(dir, sub), { withFileTypes: true })) {
      const rel = sub ? `${sub}/${entry.name}` : entry.name;
      if (entry.isDirectory()) { walk(rel); continue; }
      const ext = path.extname(entry.name);
      if (!TYPES[ext]) continue;
      const body = fs.readFileSync(path.join(dir, rel));
      files.set(`/${rel}`, { ext, body, etag: `"${crypto.createHash('sha256').update(body).digest('base64url').slice(0, 22)}"`, packed: {} });
    }
  };
  walk('');
  if (files.has('/index.html')) files.set('/', files.get('/index.html'));
  return files;
}

function pick(file, accept) {
  if (!COMPRESS.has(file.ext)) return { body: file.body };
  for (const [name, pack] of [
    ['br', (b) => zlib.brotliCompressSync(b, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 9 } })],
    ['gzip', (b) => zlib.gzipSync(b, { level: 9 })]
  ]) {
    if (!new RegExp(`\\b${name}\\b(?!\\s*;\\s*q=0(\\.0*)?\\s*(,|$))`).test(accept)) continue;
    if (!file.packed[name]) file.packed[name] = pack(file.body);
    return { body: file.packed[name], encoding: name };
  }
  return { body: file.body };
}

/** @returns {(req, res) => boolean} answers a request for a viewer file; false when there is no such file. */
function createStatic(dir) {
  const files = loadFiles(dir);
  return (req, res) => {
    let name;
    try { name = decodeURIComponent(String(req.url).split('?')[0]); } catch { return false; }
    const file = files.get(name);
    if (!file) return false;
    const headers = { ...COMMON_HEADERS, 'Content-Type': TYPES[file.ext], ETag: file.etag, Vary: 'Accept-Encoding' };
    if (file.ext === '.html') headers['Content-Security-Policy'] = PAGE_POLICY;
    if (String(req.headers['if-none-match'] || '').split(',').some((t) => t.trim().replace(/^W\//, '') === file.etag)) {
      res.writeHead(304, headers);
      res.end();
      return true;
    }
    const { body, encoding } = pick(file, String(req.headers['accept-encoding'] || ''));
    if (encoding) headers['Content-Encoding'] = encoding;
    headers['Content-Length'] = body.length;
    res.writeHead(200, headers);
    res.end(req.method === 'HEAD' ? undefined : body);
    return true;
  };
}

module.exports = { createStatic, COMMON_HEADERS, PAGE_POLICY };
