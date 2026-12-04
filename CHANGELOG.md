# Changelog

All notable changes to NeonJump. Versions follow MAJOR.MINOR.FIX.

## Unreleased
### Fixed
- The PC's connection service no longer stops when a device sends it a broken message.
- If another program is already using port 3000, NeonJump now says so and closes, instead of getting stuck at start-up or opening that program's page.
- Switching monitors while sharing no longer cuts the PC's sound.
- In a web browser, Send Clipboard now asks you to paste the text to send, instead of always failing.
- 'Start at login' is hidden on Linux and 'Share automatically' on Mac and Linux, where they did nothing.
- Mac: clicking NeonJump in the Dock after closing its window opens it again.
- The phone apps now have the NeonJump icon and start screen instead of Capacitor's.
- The optional hand-made Windows installer (`npm run build:win:nsis`) now also builds on Windows.

### Changed
- Automatic builds use current tools (Node.js 24), run for pull requests, install the exact locked versions of everything, and run with read-only access except when publishing a release. A release now stops if its tag doesn't match the version number.
- The secret scan is described accurately: it checks every push and pull request and flags any key it finds, but it can't stop an upload.
- GitHub's Dependabot now checks the desktop and phone apps' parts once a week and suggests fixes and minor updates as pull requests to review (at most two open at a time for each app). Big version jumps, such as a new Electron, are left out because they need testing on real devices. Nothing is updated until a pull request is merged.
- The desktop app now opens its own page at 127.0.0.1 instead of localhost, so another program on the PC can't stand in for it. Because of this, the Connect tab forgets the saved PC address, Machine ID and 'Use Cmd as Ctrl' choice once: enter them again after updating.

### Documentation
- New Android install steps, with a note that the Android download is a test build (uninstall it before installing a newer one). Both Mac download files are named, with how to open the unsigned Mac app.
- iPhone steps now say where to get the files and include CocoaPods and Developer Mode.
- New Linux install steps for the `.deb` and the `.AppImage`, including the extra step Ubuntu 24.04 and later need when NeonJump closes straight away. Controlling a Linux PC needs an X11 session: Ubuntu 24.04 and earlier offer one at sign-in, but the standard desktop on Ubuntu 25.10 and later doesn't, so there a Linux PC can connect to other PCs but can't be controlled.
- iPhone steps now tell you to set your own Bundle Identifier in Xcode, because the built-in one can only belong to one Apple account and Xcode refuses it once someone else has it.
- The Tailscale step says to restart NeonJump to see the new address.
- Build steps list what the iPhone and Android builds need, and the release steps list the version files to update first.
- SECURITY.md has a private fallback if the "Report a vulnerability" button isn't shown.
- The README, setup guide and SECURITY.md now say plainly that on the home-Wi-Fi address the Machine ID and PIN are sent unencrypted, and recommend the Tailscale address on any network you don't fully trust.
- New "Known limitations" section in the README: the PC app is still built on Electron 32, which no longer gets security fixes. Moving to a current version is planned once it can be tested on real devices.
- The README no longer sends phone users to the web-browser page, which on a phone can only watch and tap. Phones should use the NeonJump app; the browser page is for computers.

## 1.0.4 (2026-12-03)
First public release on GitHub. No changes to how the app works.
- Added LICENSE (MIT), CHANGELOG, VERSION and SECURITY.md
- README now has Download and Install sections
- Version numbers made consistent across every file (some still said 1.0.1)
- Added an automatic secret scan (gitleaks) to every GitHub build
- Expanded .gitignore so common key, log and backup files are left out of uploads by default

## 1.0.3
- Last private build before the GitHub move.
