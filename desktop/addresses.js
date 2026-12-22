// Ghost: the addresses other devices can use to reach this computer.
'use strict';

const os = require('os');

const TAILSCALE_IP = /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./;
const VIRTUAL = /vethernet|virtualbox|vmware|docker|wsl|hyper-v|bridge|vmnet|utun/i;

/** → [{ kind: 'tailscale' | 'home', host, port, url }], Tailscale first because it works from anywhere. */
function localAddresses(port, interfaces = os.networkInterfaces()) {
  const out = [];
  for (const [name, list] of Object.entries(interfaces)) {
    for (const a of list || []) {
      if ((a.family !== 'IPv4' && a.family !== 4) || a.internal || a.address.startsWith('169.254.')) continue;
      const tailscale = TAILSCALE_IP.test(a.address) || /tailscale/i.test(name);
      if (!tailscale && VIRTUAL.test(name)) continue;
      out.push({ kind: tailscale ? 'tailscale' : 'home', host: a.address, port, url: `http://${a.address}:${port}` });
    }
  }
  return out.sort((a, b) => Number(b.kind === 'tailscale') - Number(a.kind === 'tailscale'));
}

module.exports = { localAddresses };
