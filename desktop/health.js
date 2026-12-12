// Ghost: how busy this PC is (processor, memory, disk), shown in the viewer's status menu.
'use strict';

const os = require('os');
const fs = require('fs');

function cpuTimes() {
  let idle = 0;
  let total = 0;
  for (const c of os.cpus()) {
    for (const v of Object.values(c.times)) total += v;
    idle += c.times.idle;
  }
  return { idle, total };
}

/** Share of processor time in use between two readings, 0..100 (null when it can't be told). */
function cpuPercent(before, after) {
  const total = after.total - before.total;
  const idle = after.idle - before.idle;
  if (!(total > 0)) return null;
  return Math.max(0, Math.min(100, Math.round((1 - idle / total) * 100)));
}

function createHealth({ diskPath } = {}) {
  let last = cpuTimes();
  let disk = null;
  let diskAt = 0;

  function readDisk() {
    // The disk rarely changes: look once a minute.
    if (Date.now() - diskAt < 60000) return disk;
    diskAt = Date.now();
    try {
      const s = fs.statfsSync(diskPath || os.homedir());
      disk = { free: s.bavail * s.bsize, total: s.blocks * s.bsize };
    } catch { disk = null; }
    return disk;
  }

  return {
    read() {
      const now = cpuTimes();
      const cpu = cpuPercent(last, now);
      last = now;
      const total = os.totalmem();
      const d = readDisk();
      return {
        cpu,
        memUsed: total - os.freemem(),
        memTotal: total,
        diskFree: d ? d.free : null,
        diskTotal: d ? d.total : null,
        uptime: Math.round(os.uptime())
      };
    }
  };
}

module.exports = { createHealth, cpuPercent };
