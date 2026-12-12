// Ghost: wake a sleeping computer over the home network (Wake-on-LAN).
//
// A sleeping PC can't run Ghost, so something else that is awake on the same
// home network has to send it a "magic packet". A PC running Ghost can do that
// for another computer, and Ghost tells each viewer this PC's network card
// addresses, so they can be used with any wake-up app or a router that offers it.
'use strict';

const os = require('os');
const dgram = require('dgram');

/** "aa-bb-cc-dd-ee-ff", "AABBCCDDEEFF", … → "aa:bb:cc:dd:ee:ff", or null. */
function cleanMac(v) {
  const hex = String(v || '').replace(/[^0-9a-f]/gi, '').toLowerCase();
  if (hex.length !== 12 || /^0{12}$/.test(hex) || /^f{12}$/.test(hex)) return null;
  return hex.match(/../g).join(':');
}

/** The packet that wakes a computer: 6 × FF, then its address 16 times. */
function magicPacket(mac) {
  const m = cleanMac(mac);
  if (!m) throw new Error('Not a network card address.');
  const bytes = Buffer.from(m.replace(/:/g, ''), 'hex');
  return Buffer.concat([Buffer.alloc(6, 0xff), ...Array(16).fill(bytes)]);
}

function isHomeNetwork(name, a) {
  if (a.internal || (a.family !== 'IPv4' && a.family !== 4)) return false;
  if (a.address.startsWith('169.254.')) return false;
  if (/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(a.address) || /tailscale/i.test(name)) return false;
  return !/vethernet|virtualbox|vmware|docker|wsl|hyper-v|loopback/i.test(name);
}

/** This PC's real network cards: [{ name, mac }]. */
function localMacs(interfaces = os.networkInterfaces()) {
  const out = [];
  for (const [name, list] of Object.entries(interfaces)) {
    for (const a of list || []) {
      const mac = cleanMac(a.mac);
      if (!mac || !isHomeNetwork(name, a)) continue;
      if (!out.some((x) => x.mac === mac)) out.push({ name, mac });
    }
  }
  return out;
}

/** Where to shout on each home network: 192.168.1.20 / 255.255.255.0 → 192.168.1.255. */
function broadcastAddresses(interfaces = os.networkInterfaces()) {
  const out = new Set(['255.255.255.255']);
  for (const [name, list] of Object.entries(interfaces)) {
    for (const a of list || []) {
      if (!isHomeNetwork(name, a) || !a.netmask) continue;
      const ip = a.address.split('.').map(Number);
      const mask = a.netmask.split('.').map(Number);
      if (ip.length === 4 && mask.length === 4) out.add(ip.map((b, i) => (b | (~mask[i] & 255))).join('.'));
    }
  }
  return [...out];
}

/** Sends the wake-up packet a few times. Resolves with how many were sent. */
function wake(mac, { addresses = broadcastAddresses(), ports = [9, 7] } = {}) {
  const packet = magicPacket(mac);
  return new Promise((resolve, reject) => {
    const sock = dgram.createSocket('udp4');
    let sent = 0;
    let pending = 0;
    sock.on('error', (err) => { try { sock.close(); } catch { /* closed */ } reject(err); });
    sock.bind(0, () => {
      try { sock.setBroadcast(true); } catch (err) { sock.close(); return reject(err); }
      for (let round = 0; round < 3; round++) {
        for (const address of addresses) {
          for (const port of ports) {
            pending += 1;
            sock.send(packet, port, address, (err) => {
              if (!err) sent += 1;
              pending -= 1;
              if (pending === 0) { sock.close(); if (sent) resolve(sent); else reject(new Error('The network refused the wake-up packet.')); }
            });
          }
        }
      }
    });
  });
}

module.exports = { cleanMac, magicPacket, localMacs, broadcastAddresses, wake };
