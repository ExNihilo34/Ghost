// Run once after `npx cap add ios`. Lets the iPhone app talk to your PC:
//  - allows plain (non-https) connections, which NeonJump uses on your private network
//  - explains the "Local Network" permission iOS asks for
const fs = require('fs');
const path = require('path');
const plist = path.join(__dirname, '..', 'ios', 'App', 'App', 'Info.plist');
if (!fs.existsSync(plist)) {
  console.error('ios/App/App/Info.plist not found. Run `npx cap add ios` first.');
  process.exit(1);
}
let xml = fs.readFileSync(plist, 'utf8');
const additions = {
  NSAppTransportSecurity: '<dict>\n\t\t<key>NSAllowsArbitraryLoads</key>\n\t\t<true/>\n\t</dict>',
  NSLocalNetworkUsageDescription: '<string>NeonJump connects to your computer on your network so you can control it.</string>'
};
let changed = false;
for (const [key, value] of Object.entries(additions)) {
  if (xml.includes(`<key>${key}</key>`)) continue;
  const idx = xml.lastIndexOf('</dict>');
  xml = `${xml.slice(0, idx)}\t<key>${key}</key>\n\t${value}\n${xml.slice(idx)}`;
  changed = true;
}
if (changed) fs.writeFileSync(plist, xml);
console.log(changed ? 'Info.plist updated for NeonJump.' : 'Info.plist already set up.');
