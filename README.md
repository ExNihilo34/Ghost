# Ghost: free, private remote desktop

![version](https://img.shields.io/badge/version-3.10.0-00FF41?labelColor=000000) ![license](https://img.shields.io/badge/license-MIT-00FF41?labelColor=000000)

See and control your Windows PC or Mac from your iPhone, iPad, Android phone, Mac, or any computer's web browser, at home or away.
Green-on-black "digital rain" look, and it works much like Jump Desktop: a list of your computers, touch gestures, a toolbar, keyboard keys, clipboard and file sending.
On Windows and Linux Ghost is one small native program written in Rust; the Mac app uses Electron, and the phone app Capacitor. They talk to each other over WebRTC. Ghost was called **NeonJump** until version 1.0.4.

## Download
Get the latest files from the [**Releases page**](../../releases/latest):

| Device | File |
| --- | --- |
| Windows PC (the computer you control) | `Ghost-Setup-<version>.exe` |
| Mac (Apple chip: M1, M2, M3…) | `Ghost-<version>-arm64.dmg` |
| Mac (Intel) | `Ghost-<version>.dmg` |
| Linux | `ghost-desktop_<version>_amd64.deb` or `Ghost-<version>-linux-x64.tar.gz` (see [Install (Linux)](#install-linux)) |
| Android | `Ghost-<version>-Android.apk` |
| iPhone and iPad | Nothing to download: open the PC's address in Safari and add it to the Home Screen (see [SETUP-GUIDE.md](SETUP-GUIDE.md)). An app built with Xcode is optional. |
| Any computer, without installing | `Ghost-Viewer-<version>.html`: the viewer in a single file. Double-click it to open it in your browser. |

- **Mac:** the app isn't signed by Apple (that needs a paid Apple developer certificate). If macOS won't open it, go to **System Settings → Privacy & Security** and click **Open Anyway**. If it says the app is damaged, run `xattr -cr /Applications/Ghost.app` in Terminal and open it again. To control a Mac from elsewhere, macOS needs your OK twice (to show the screen and to press keys): Ghost's window on the Mac shows the exact steps for your macOS version, with a button to the right settings page. After an update of Ghost, macOS may ask again. Needs macOS 12 or newer. To control your PC *from* a Mac, you don't need this app: use the browser or the one-file viewer.
- **Android:** the `.apk` is a test ("debug") build, signed with a temporary key because the project has no permanent Android signing key yet. A newer version may refuse to install over an older one: uninstall Ghost first, then install the new file. A debug build can be inspected by anyone who connects the phone to a computer with USB debugging on, so don't let it remember your PIN on a phone other people can get at.

## Install (Windows, 3 steps)
1. Download and double-click `Ghost-Setup-<version>.exe`. If Windows says "Windows protected your PC", click **More info**, then **Run anyway** (the app isn't signed with a paid certificate). If NeonJump is on the PC, the installer replaces it and Ghost keeps its PC name and PIN.
2. The first time Ghost opens, **name this PC** and choose a **PIN of at least 6 characters**. If Windows asks whether Ghost may use networks, click **Allow**.
3. On your Mac, iPhone or other device, open the address Ghost shows (for example `http://192.168.1.20:3000`) in a web browser, click your PC and type the PIN.

The full walkthrough, including iPhone, Android and away-from-home use, is in [SETUP-GUIDE.md](SETUP-GUIDE.md).

## Install (Linux)
On Ubuntu or Debian, the `.deb` is the easier choice. Open a Terminal in the folder you downloaded it to and run:
```bash
sudo apt install ./ghost-desktop_<version>_amd64.deb
```
Then open **Ghost** from the app menu, or run `ghost-desktop` in a Terminal.

To run it without installing, unpack the `.tar.gz` and start `ghost` in it.

To share (be controlled from) a Linux PC, it must be signed in to an X11 session, because Ghost can only move the mouse and type through X11. On Ubuntu 24.04 and earlier, click the gear button on the sign-in screen and choose **Ubuntu on Xorg**. Ubuntu 25.10 and later (including Ubuntu 26.04 LTS) no longer offer an X11 session on the standard desktop, so there a Linux PC can't be controlled, unless it runs a desktop that still offers one. The PC's sound can only be shared from Windows.

## What's in this folder
```text
Ghost/
├── .github/workflows/build-all.yml   # Builds every installer on GitHub automatically
├── .github/workflows/secret-scan.yml # Checks every push and pull request for keys or passwords
├── .github/dependabot.yml            # Suggests updates to the apps' parts once a week
├── README.md · SETUP-GUIDE.md · SECURITY.md · CHANGELOG.md · LICENSE · VERSION
├── native/                           # Ghost for Windows and Linux: one native program (Rust)
│   ├── src/main.rs                   #   starts Ghost itself, or its window
│   ├── src/host/                     #   the part by the clock: sign-in, live link, picture, input, files, updates
│   ├── src/ui/                       #   the window: look, buttons, icons, rain
│   ├── src/platform/                 #   everything only Windows or only Linux has
│   └── assets/                       #   fonts and the ghost
├── desktop/                          # The Mac app (Electron), the viewer, and the Windows installer
│   ├── *.js · engine/ · dashboard/   #   the Mac app, in parts with one job each
│   ├── public/                       #   the viewer your devices open (every Ghost serves it)
│   ├── build/                        #   icons, tray icons and installer pictures
│   └── installer/ghost.nsi           #   the Windows installer (per-user, replaces NeonJump)
├── mobile/                           # The phone app (iPhone via Xcode, Android .apk)
├── tests/                            # Checks in a real browser, and the whole app from end to end
└── tools/                            # Build helpers (see below)
```

### File by file

| File | What it does |
| --- | --- |
| `native/src/host/` | Ghost itself: the web server and PIN check (`web.rs`, `guard.rs`), the live link (`session.rs`), screen capture to H.264 (`picture.rs`), mouse and keys (`input.rs`, `keymap.rs`), clipboard, files, settings, Tailscale and updates. It has no window, so it works while nobody looks. |
| `native/src/ui/` | Ghost's window, drawn by Ghost itself with egui. It talks to Ghost over a private local line (`host/link.rs`) and can come and go. |
| `native/src/viewer/` | Controlling another computer from Ghost's own window: the list (`book.rs`, `old.rs` brings it over from Ghost 2), the connection (`link.rs`), the picture and everything your mouse and keyboard do on it (`screen.rs`, `keys.rs`, `clip.rs`). |
| `native/src/platform/` | What each system does its own way: capture, input, tray, notifications, sleep, protected storage. |
| `desktop/main.js` | The Mac app's main program. It connects the parts below: starting at sign-in, keeping the PC awake, notifications, and passing messages between the windows. |
| `desktop/windows.js` · `tray.js` | Ghost's windows (and who may ask the app for what), and its icon by the clock. |
| `desktop/server.js` | The small built-in server. It serves the viewer (`static.js`), checks the PIN and locks a device out after 5 wrong tries (`guard.js`), and introduces the device and the PC to each other. The picture and controls then flow directly between them, encrypted. On a home-Wi-Fi address this introduction, including the PIN, is not encrypted (see [SECURITY.md](SECURITY.md)). |
| `desktop/input.js` | Moves the mouse and presses keys on the PC, and lets go of anything held down if a device goes quiet. `keymap.js` says which key is which on Windows, Mac and Linux; `native.js` is the only file that touches the input library. |
| `desktop/native-mac/mouse.c` | Mouse events for a Mac, because the input library can't make a double-click there. `tools/build-mac-mouse.js` builds it. |
| `desktop/screens.js` · `displaymode.js` | Which screen is shown, where a tap lands on it, and changing the screen size (Windows). |
| `desktop/clipboard.js` · `transfers.js` | The shared clipboard, and files and pictures in both directions. |
| `desktop/macaccess.js` | Watches the two permissions a Mac needs, and knows where they are in each macOS version. |
| `desktop/updater.js` · `wake.js` · `health.js` | Installing new versions, waking another computer, and the processor, memory and disk figures. |
| `desktop/settings.js` | Saves the PC name, the PIN (hashed, never as plain text) and the settings, and carries them over from NeonJump. |
| `desktop/tailscale.js` | Finds this PC's Tailscale address, and turns on the optional `https://` secure link. |
| `desktop/engine/` | A hidden window that captures the screen and sound and streams them over WebRTC. |
| `desktop/dashboard/` | The Ghost window on the PC: sharing on or off, addresses to connect from, PIN, settings, who is connected. |
| `desktop/public/` | The viewer: the computer list, connecting, the toolbar, touch and keyboard, clipboard and files. |
| `desktop/installer/ghost.nsi` | The Windows installer: installs for the current user (no admin prompt), replaces NeonJump, adds shortcuts and an uninstaller. |
| `desktop/build/` | The app icon (`icon.png`, `icon.ico`, `icon.svg`), tray icons and the installer's pictures. |
| `desktop/package.json` · `package-lock.json` | The app's name, version, build settings and the exact list of parts it's built from. |
| `mobile/www/index.html` | The phone app's screen: the one-file viewer (made by `tools/build-viewer.js`). |
| `mobile/capacitor.config.json` · `package.json` | Settings that turn that page into an iPhone and Android app. |
| `mobile/scripts/patch-ios.js` | Run once after adding iOS: lets the iPhone app reach your PC on your private network. |
| `mobile/assets/logo.png` | The ghost logo. The phone setup steps turn it into the app icon and start screen. |
| `tests/viewer/` · `tests/e2e/` | Automatic checks: the viewer in a real browser with a pretend PC, and the real app controlled by the real viewer. |
| `tools/build-viewer.js` | Makes the one-file viewer, `Ghost-Viewer-<version>.html`, and copies it into the phone app. |
| `tools/build-installer.js` | Makes the Windows installer with NSIS. |
| `tools/build-native.js` · `licenses.js` | Build Ghost for Windows or Linux from `native/`, and list the open-source parts in it. |
| `tools/make-icons.js` · `brand.js` | Draw every icon and installer picture from the ghost artwork. |
| `SETUP-GUIDE.md` | The full step-by-step setup, including iPhone, Android and away-from-home use. |
| `SECURITY.md` · `CHANGELOG.md` · `LICENSE` · `VERSION` | Security notes, what changed in each version, the MIT licence, and the current version number. |
| `.gitignore` · `.gitattributes` | Keep private and generated files out of GitHub, and keep line endings consistent. |

## How it works (in one paragraph)
Ghost on your PC runs a small web server (port 3000) and shares the screen. Your phone, Mac or browser opens the PC's **address**, and you type your **PIN**. The two then set up a **direct, encrypted WebRTC connection**: the picture and sound go one way; mouse, keyboard, clipboard and files go the other. Nothing passes through anyone else's server. The PIN itself is **not** encrypted on the home-Wi-Fi address (such as `http://192.168.1.20:3000`), so only use that address on a network you trust; the Tailscale address (starting with `100.`) keeps everything encrypted. To use it away from home, install the free **Tailscale** app on every device: your devices can then reach each other wherever they are, privately, with no router changes.

## Features
- **Computers list** with live status (Ready, In use, Paused, Offline), the last picture, favorites and search
- **Fast picture**: H.264 when available, frames shown the moment they arrive, and Auto, Sharp, Smooth or Data saver quality
- **Touch like Jump Desktop**: tap, double-tap, tap-and-drag, hold or two-finger tap to right-click, two-finger scroll with momentum, pinch to zoom, three-finger tap for the keyboard, and a Touch or Trackpad mode
- **Keyboard**: physical keys are sent as keys (shortcuts work), your own device's shortcuts work on either system (⌘C on a PC, Ctrl+C on a Mac), and on the iPhone a row of extra keys (Esc, Tab, Ctrl, Alt, Shift, Win or ⌘ ⌥ ⌃ ⇧, arrows, F-keys) with sticky and locked modifiers
- **Clipboard** both ways, **files** both ways (they land in Downloads › Ghost), **paste a picture** from your device, the computer's **sound** (Windows, and Macs with macOS 14.2 or newer), and **multiple monitors**
- **Stays connected**: reconnects by itself after Wi-Fi blips, sleep, or a paused share; heartbeats on both sides; the PC lets go of held keys and buttons if a device goes quiet
- **Safety**: a PIN of 6+ characters stored hashed, a 15-minute lockout after 5 wrong tries (per device and overall), one device at a time, only the PC itself can turn sharing on, a notification on the PC when a device connects, and a list of the last devices that did

> **Safety:** never "port-forward" port 3000 on your router. Use Tailscale to connect from outside your home.

## Build it yourself
First get the files: click **Code → Download ZIP** on this page and unzip it (or use `git clone`). The commands below start in that folder. You need **Node.js** (the LTS version, from nodejs.org), and for Windows and Linux also **Rust** (rustup.rs), **CMake** and **NASM** (nasm.us).

### Desktop (`cd desktop`)
- **Windows installer:** `npm run build:win` → `dist/Ghost-Setup-<version>.exe`. Needs NSIS 3 for the last step (nsis.sourceforge.io, or `choco install nsis`). On Ubuntu it works too: `sudo apt install nsis mingw-w64`, `rustup target add x86_64-pc-windows-gnu`, then `node ../tools/build-native.js windows && node ../tools/build-installer.js`.
- **Linux:** `npm run build:linux` → a `.deb` and a `.tar.gz` (remote control needs an X11 session, see above).
- **macOS:** `npm install`, then `npm run build:mac` on a Mac with Apple's command line tools (`xcode-select --install`). Then allow Ghost under System Settings › Privacy & Security › Screen Recording and Accessibility.
- **One-file viewer:** `npm run build:viewer` → `dist/Ghost-Viewer-<version>.html` (also copied into `mobile/www/`)
- **Try it without installing:** `cargo run` in `native/` (on a Mac: `npm start` in `desktop/`)

### iPhone app (optional, on a Mac with Xcode)
Safari's **Add to Home Screen** gives you Ghost on the iPhone with no Xcode at all (see [SETUP-GUIDE.md](SETUP-GUIDE.md)). To build the app instead, you need **Xcode** (Mac App Store), **Node.js** and **CocoaPods**: install Homebrew from brew.sh, then run `brew install cocoapods`. If you ran `ios:setup` before installing CocoaPods, delete the `mobile/ios` folder and run it again.
```bash
cd mobile
npm install
npm run ios:setup      # builds the viewer, creates the Xcode project, adds the icon, and lets it reach your PC
npx cap open ios       # opens Xcode: pick your iPhone and press ▶
```
Before you press ▶, open **Signing & Capabilities** in Xcode, choose your Apple ID under **Team**, and change **Bundle Identifier** to a name only you use, for example `com.yourname.ghost`. Apple lets each app ID belong to only one account, so the built-in `com.ghost.mobile` may already be taken.

On iOS 16 and later, the first run also needs **Developer Mode** on the iPhone (Settings → Privacy & Security → Developer Mode). With a free Apple ID, the app has to be reinstalled from Xcode every 7 days.

### Android
You need **Node.js** and **Android Studio**. The build uses Java 17, and newer Android Studio versions come with Java 21, so in Android Studio set **Settings → Build, Execution, Deployment → Build Tools → Gradle → Gradle JDK** to a JDK 17 (for example Temurin 17; that menu can download one).
```bash
cd mobile && npm install && npm run android:setup && npx cap open android
```

### Icons
`node tools/make-icons.js` redraws every icon and installer picture from `tools/brand.js`. It needs Google Chrome and the `playwright-core` package (see the top of the file).

## GitHub automatic builds
Every push to `main` and every pull request checks that the Windows installer, both Mac apps, the Linux packages, the Android app, the one-file viewer and the iPhone app all build. To save GitHub's storage, which is small and fills up fast, those builds don't keep the finished files.

To get the files without publishing a release, open the **Actions** tab, choose **Build Ghost**, and click **Run workflow**. The files are attached to that run, at the bottom of its page, for 3 days.

To publish a new version:
1. Raise the version number everywhere it appears: `VERSION`, `desktop/package.json` and `mobile/package.json` (run `npm version X.Y.Z --no-git-tag-version` in `desktop` and in `mobile`, so each `package-lock.json` updates too), `VERSION` at the top of `desktop/public/js/core.js`, the badge at the top of this README, and the title of `SETUP-GUIDE.md`. Then run `node tools/build-viewer.js` (it stops if the version numbers don't match) and commit `mobile/www/index.html` too.
2. Add an entry to `CHANGELOG.md` and commit.
3. Merge it into `main`. GitHub sees a version that has no release yet, builds everything and publishes the release with the files attached. It stops if the version numbers don't match or the changelog has no entry.

A secret scan (gitleaks) checks every push and pull request and flags any key or password it finds, so it can be removed and the key changed. It runs after the upload, so it can't stop the upload itself.

Once a week, Dependabot (`.github/dependabot.yml`) checks the parts the desktop and phone apps are built from and may open pull requests with fixes and new minor versions, at most two at a time for each app. The phone app's Capacitor parts come together in one pull request. Nothing changes until you merge one. Big version jumps, such as a new Electron or Capacitor version, are left out on purpose: they need testing on real devices, so they are done by hand.

## Known limitations
- **The Windows sign-in and lock screen, Ctrl+Alt+Del, and admin prompts** ("Do you want to allow this app to make changes?") can't be seen or controlled, and windows that run as administrator, such as Task Manager, don't respond to clicks or typing. Windows keeps these away from normal apps.
- Ghost can't **wake** the PC you're connecting to from outside your home. Another computer at home that runs Ghost can wake it (status menu › **Wake …**), and Ghost keeps the PC awake while sharing is on.
- **Mac and Linux** as the controlled computer: no screen-size changes. Linux: no sound either.
- **One device at a time:** a second device takes over, and the first is told.

## Security
Ghost gives full control of a PC, so please read [SECURITY.md](SECURITY.md). In short: use a strong PIN, never port-forward port 3000, and use Tailscale for remote access and on any Wi-Fi you don't fully trust (on the home-Wi-Fi address the PIN is sent unencrypted).

## License
[MIT](LICENSE). Free to use, change and share, as long as the copyright notice stays. The GhostMono font is under the SIL Open Font License ([desktop/public/fonts/OFL.txt](desktop/public/fonts/OFL.txt)).
