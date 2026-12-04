# NeonJump — Free Remote Desktop

![version](https://img.shields.io/badge/version-1.0.4-FF5F1F) ![license](https://img.shields.io/badge/license-MIT-00F0FF)

Control your Windows PC from the NeonJump app on your iPhone or Android phone, from your Mac, or from any computer's web browser.
Styled in **Neon Orange (`#FF5F1F`)** and **Cyan (`#00F0FF`)**, built with Electron, WebRTC and Capacitor.

## Download
Get the latest installers from the [**Releases page**](../../releases/latest):

| Device | File |
| --- | --- |
| Windows PC | `NeonJump-Setup-<version>.exe` |
| Mac (Apple chip: M1, M2, M3…) | `NeonJump-<version>-arm64.dmg` |
| Mac (Intel) | `NeonJump-<version>.dmg` |
| Linux | `neonjump-desktop_<version>_amd64.deb` or `NeonJump-<version>.AppImage` (see [Install (Linux)](#install-linux)) |
| Android | `app-debug.apk` |
| iPhone | Build it yourself with Xcode (see below) |

- **Mac:** the app isn't signed by Apple (that needs a paid Apple developer certificate). If macOS won't open it, go to **System Settings → Privacy & Security** and click **Open Anyway**. If it says the app is damaged, run `xattr -cr /Applications/NeonJump.app` in Terminal and open it again.
- **Android:** `app-debug.apk` is a test ("debug") build, signed with a temporary key because the project has no permanent Android signing key yet. A newer version may refuse to install over an older one: uninstall NeonJump first, then install the new file. A debug build can be inspected by anyone who connects the phone to a computer with USB debugging on, so don't let it remember your PIN on a phone other people can get at. Install steps are in [SETUP-GUIDE.md](SETUP-GUIDE.md).

## Install (Windows, 3 steps)
1. Download and double-click `NeonJump-Setup-<version>.exe`. If Windows says "Windows protected your PC", click **More info**, then **Run anyway** (the app isn't signed with a paid certificate).
2. Open NeonJump, choose a **PIN of at least 6 characters**, and click **Start Sharing**.
3. On a Mac or another computer, open the address NeonJump shows in a web browser (for example `http://192.168.1.20:3000`) and type the Machine ID and PIN. On a phone, use the NeonJump app instead (see [SETUP-GUIDE.md](SETUP-GUIDE.md)): a phone's web browser can only watch and tap, with no typing, scrolling, dragging or right-click.

The full walkthrough, including iPhone, Android and away-from-home use, is in [SETUP-GUIDE.md](SETUP-GUIDE.md).

## Install (Linux)
On Ubuntu or Debian, the `.deb` is the easier choice. Open a Terminal in the folder you downloaded it to and run:
```bash
sudo apt install ./neonjump-desktop_<version>_amd64.deb
```
Then open **NeonJump** from the app menu, or run `neonjump-desktop` in a Terminal. (A note at the end of the install about a download being "unsandboxed" is harmless.)

To use the `.AppImage` instead, first install FUSE 2, which AppImages need: `sudo apt install libfuse2t64` on Ubuntu 24.04 and later, `sudo apt install libfuse2` on Ubuntu 22.04. Then run:
```bash
chmod +x NeonJump-<version>.AppImage
./NeonJump-<version>.AppImage
```

**Ubuntu 24.04 and later:** NeonJump may close straight away, with "The SUID sandbox helper binary was found, but is not configured correctly" in the Terminal. Ubuntu 24.04 blocks the way Electron's security sandbox normally starts.
- `.deb`: run these two lines once, and again after each NeonJump update, then open NeonJump again:
  ```bash
  sudo chown root:root /opt/NeonJump/chrome-sandbox
  sudo chmod 4755 /opt/NeonJump/chrome-sandbox
  ```
- `.AppImage`: start it with `./NeonJump-<version>.AppImage --no-sandbox`. This turns the sandbox off, so the `.deb` is the safer choice.

To share (be controlled from) a Linux PC, it must be signed in to an X11 session, because NeonJump can only move the mouse and type through X11. On Ubuntu 24.04 and earlier, click the gear button on the sign-in screen and choose **Ubuntu on Xorg**. Ubuntu 25.10 and later (including Ubuntu 26.04 LTS) no longer offer an X11 session on the standard desktop, so there a Linux PC can still connect to other PCs but can't be controlled itself, unless it runs a desktop that still offers an X11 session.

## What's in this folder
```text
NeonJump/
├── .github/workflows/build-all.yml   # Builds every installer on GitHub automatically
├── .github/workflows/secret-scan.yml # Checks every push and pull request for keys or passwords
├── .github/dependabot.yml            # Suggests updates to the apps' parts once a week
├── README.md · SETUP-GUIDE.md · SECURITY.md · CHANGELOG.md · LICENSE · VERSION
├── desktop/                          # The PC app (Windows .exe; also macOS .dmg, Linux)
├── mobile/                           # The phone app (iPhone via Xcode, Android .apk)
└── tools/make-icon.js                # Draws the app icon
```

### File by file

| File | What it does |
| --- | --- |
| `desktop/main.js` | The PC app's main program: opens the NeonJump window, captures the screen and starts sharing. |
| `desktop/server.js` | The small built-in server that introduces your phone and PC to each other; the screen video then flows directly between them, encrypted. On a home-Wi-Fi address this introduction, including your Machine ID and PIN, is not encrypted (see [SECURITY.md](SECURITY.md)). |
| `desktop/preload.js` | The safe bridge between the NeonJump window and your PC. |
| `desktop/public/index.html` | The NeonJump screen you see on the PC, and the page a browser opens to connect. |
| `desktop/package.json` · `package-lock.json` | The app's name, version, build settings and the exact list of parts it's built from. |
| `desktop/installer/neonjump.nsi` | Optional hand-made Windows installer (`npm run build:win:nsis`, needs NSIS). The installer on the Releases page is built by electron-builder from `package.json` instead. |
| `desktop/build/icon.png` · `icon.ico` | `icon.png` is the app icon on every system. `icon.ico` is used only by the optional .nsi installer. |
| `mobile/www/index.html` | The phone app's screen: type the address, Machine ID and PIN, then control your PC. |
| `mobile/capacitor.config.json` · `package.json` | Settings that turn that page into an iPhone and Android app. |
| `mobile/scripts/patch-ios.js` | Run once after adding iOS: lets the iPhone app reach your PC on your private network. |
| `mobile/assets/logo.png` | The NeonJump icon. The phone setup steps turn it into the app icon and start screen. |
| `tools/make-icon.js` | Draws the NeonJump icon (neon orange ring, cyan arrow) as a PNG. |
| `SETUP-GUIDE.md` | The full step-by-step setup, including iPhone, Android and away-from-home use. |
| `SECURITY.md` · `CHANGELOG.md` · `LICENSE` · `VERSION` | Security notes, what changed in each version, the MIT licence, and the current version number. |
| `.gitignore` · `.gitattributes` | Keep private and generated files out of GitHub, and keep line endings consistent. |

## How it works (in one paragraph)
The NeonJump app on your PC **shares** the screen. Your phone, Mac or browser **connects** to it using three things: the PC's **address**, its **Machine ID**, and your **PIN**. The picture travels directly between the two devices, encrypted. The Machine ID and PIN are **not** encrypted on the home-Wi-Fi address (such as `192.168.1.20:3000`), so only use that address on a network you trust; the Tailscale address (starting with `100.`) keeps everything encrypted. To use it away from home, install the free **Tailscale** app on every device. Your devices can then reach each other wherever they are, privately, with no router changes.

## Features
- Peer-to-peer WebRTC screen streaming, with the PC's sound on Windows
- PIN login: 6+ characters, a 15-minute lockout after 5 wrong tries, and only the PC itself can share
- Starts with Windows, shares automatically, keeps the PC awake while sharing, and lives in the system tray
- Multi-monitor switching, quality and FPS controls, clipboard sending (in a web browser, the Send Clipboard button asks you to paste the text; text copied on the PC only reaches the NeonJump apps)
- Phone: tap = click, hold then drag = drag, two-finger tap = right-click, two-finger swipe = scroll, sticky Ctrl/Alt/Shift, arrow keys, auto-reconnect
- Mac: ⌘ Cmd works as Ctrl, so ⌘C and ⌘V copy and paste on the PC
- Any computer's web browser can be the viewer: just open `http://<PC address>:3000` (on a phone, use the app: a phone's browser can only watch and tap)

> **Safety:** never "port-forward" port 3000 on your router. Use Tailscale to connect from outside your home.

## Build it yourself
First get the files: click **Code → Download ZIP** on this page and unzip it (or use `git clone`). The commands below start in that folder.

### Desktop (`cd desktop && npm install`)
- **Windows installer:** `npm run build:win` → `dist/NeonJump-Setup-<version>.exe` (adds a desktop shortcut)
- **macOS:** `npm run build:mac`
- **Linux:** `npm run build:linux` (remote control needs an X11 session; on Ubuntu: `sudo apt install libxtst-dev libpng-dev`)

### iPhone (on a Mac with Xcode)
You need **Xcode** (Mac App Store), **Node.js** (the LTS version, from nodejs.org) and **CocoaPods**: install Homebrew from brew.sh, then run `brew install cocoapods`. If you ran `ios:setup` before installing CocoaPods, delete the `mobile/ios` folder and run it again.
```bash
cd mobile
npm install
npm run ios:setup      # creates the Xcode project, adds the icon, and allows it to reach your PC
npx cap open ios       # opens Xcode: pick your iPhone and press ▶
```
Before you press ▶, open **Signing & Capabilities** in Xcode, choose your Apple ID under **Team**, and change **Bundle Identifier** to a name only you use, for example `com.yourname.neonjump`. Apple lets each app ID belong to only one account, so the built-in `com.neonjump.mobile` may already be taken. If NeonJump already installs fine with the built-in ID, you can leave it: a new ID installs as a separate app.

On iOS 16 and later, the first run also needs **Developer Mode** on the iPhone (Settings → Privacy & Security → Developer Mode). With a free Apple ID, the app has to be reinstalled from Xcode every 7 days.

### Android
You need **Node.js** and **Android Studio**. The build uses Java 17, and newer Android Studio versions come with Java 21, so in Android Studio set **Settings → Build, Execution, Deployment → Build Tools → Gradle → Gradle JDK** to a JDK 17 (for example Temurin 17; that menu can download one).
```bash
cd mobile && npm install && npm run android:setup && npx cap open android
```

## GitHub automatic builds
Every push to `main` and every pull request builds all the installers.

To publish a new version:
1. Raise the version number everywhere it appears: `VERSION`, `desktop/package.json` and `mobile/package.json` (run `npm version X.Y.Z --no-git-tag-version` in `desktop` and in `mobile`, so each `package-lock.json` updates too), the badge at the top of this README, `SETUP-GUIDE.md`, and the first line of `desktop/main.js` and `desktop/server.js`.
2. Add an entry to `CHANGELOG.md` and commit.
3. Push a tag with the same number, for example `git tag v1.0.5 && git push origin v1.0.5`. This publishes a GitHub Release with the installers attached. The release step stops if the tag doesn't match the version files.

A secret scan (gitleaks) checks every push and pull request and flags any key or password it finds, so it can be removed and the key changed. It runs after the upload, so it can't stop the upload itself.

Once a week, Dependabot (`.github/dependabot.yml`) checks the parts the desktop and phone apps are built from and may open pull requests with fixes and new minor versions, at most two at a time for each app. The phone app's Capacitor parts come together in one pull request. Nothing changes until you merge one. Big version jumps, such as a new Electron or Capacitor version, are left out on purpose: they need testing on real devices, so they are done by hand.

## Known limitations
- **Older Electron:** the PC app is built on Electron 32, which stopped getting security fixes in early 2025, including fixes to the Chromium parts that handle the screen video. Moving to a current Electron needs testing on real Windows, Mac and Linux PCs, so it is planned for a later release. Until then, use NeonJump only on a network you trust or through Tailscale, never port-forward port 3000, and quit it when you don't need it.

## Security
NeonJump gives full control of a PC, so please read [SECURITY.md](SECURITY.md). In short: use a strong PIN, never port-forward port 3000, and use Tailscale for remote access and on any Wi-Fi you don't fully trust (on the home-Wi-Fi address the PIN is sent unencrypted).

## License
[MIT](LICENSE). Free to use, change and share, as long as the copyright notice stays.
