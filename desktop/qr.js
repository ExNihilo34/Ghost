// Ghost: QR codes for the dashboard, so a phone's camera can open this computer's address.
'use strict';

const qrcode = require('qrcode-generator');

/** → { size, path }: an SVG path of the dark squares on a size × size grid. */
function qrPath(text) {
  const qr = qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  const size = qr.getModuleCount();
  let path = '';
  for (let r = 0; r < size; r++) for (let c = 0; c < size; c++) if (qr.isDark(r, c)) path += `M${c} ${r}h1v1h-1z`;
  return { size, path };
}

module.exports = { qrPath };
