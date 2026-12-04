# NeonJump 1.0.4: setup guide

About 20 minutes the first time. Do the steps in order.

## 1. Install NeonJump on your PC (5 min)
1. Double-click **NeonJump-Setup-1.0.4.exe**.
2. If Windows shows **"Windows protected your PC"**, click **More info**, then **Run anyway**. It appears because the app isn't signed with a paid certificate.
3. Click through the installer. It puts a **NeonJump** shortcut on your desktop and in the Start menu, then opens the app.
4. If Windows Firewall asks, tick **Private networks** and click **Allow**.

## 2. Set it up on the PC (2 min)
1. In NeonJump, under **Share this PC**:
   - **Machine ID** is your PC's name. You can keep it.
   - **PIN**: choose one with **at least 6 characters**. Don't reuse an important password.
   - Leave **Start with Windows** and **Share automatically** ticked.
2. Click **Start Sharing**. The badge turns orange, and the page lists your PC's **address**, for example `192.168.1.20:3000`.
3. You can close the window. NeonJump keeps running in the system tray, the little icons by the clock. Right-click its icon to quit.

The PC must be **on and signed in to Windows**. NeonJump keeps it from going to sleep while sharing. It can't get past the Windows lock or sign-in screen.

## 3. Try it from the MacBook, at home (2 min)
1. On the MacBook, open **Safari or Chrome** and go to `http://` followed by the PC's address, for example `http://192.168.1.20:3000`.
2. Type the **Machine ID** and **PIN**, then click **Connect**.
3. Click inside the picture to control the PC. ⌘C and ⌘V work as copy and paste on the PC. Press **Sound** to hear the PC.

On this home-Wi-Fi address (any address not starting with `100.`, for example `192.168…` or `10.0…`), the Machine ID and PIN are sent **unencrypted**, so anyone who can watch your Wi-Fi could capture them. Use it only on a network you trust. The Tailscale address from step 6 encrypts everything, so you can use it at home too.

## 4. Put the app on your iPhone (15 min, uses the MacBook)
1. Install **Xcode** from the Mac App Store. It's free but large.
2. Install **Node.js** (the LTS version) from nodejs.org.
3. Install **CocoaPods**, which the iPhone app needs to build: install **Homebrew** by following the one-line instructions on brew.sh, then open **Terminal** and run `brew install cocoapods`.
4. On the Mac, open the NeonJump GitHub page, click **Code → Download ZIP**, and unzip it if Safari hasn't already (the folder is called **NeonJump-main**). Open **Terminal**, type `cd ` (with a space), drag the **mobile** folder from it onto the Terminal window, and press Enter. Then run:
   ```
   npm install
   npm run ios:setup
   npx cap open ios
   ```
   If you ran these before installing CocoaPods, delete the **ios** folder inside **mobile** and run them again.
5. In Xcode, click **App** in the left column, then **Signing & Capabilities**. Tick **Automatically manage signing** and choose your Apple ID under **Team**. If no team is listed, use **Add Account**.
   - On the same page, change **Bundle Identifier** to a name only you use, for example `com.yourname.neonjump` (letters, numbers, dots and hyphens only). Apple lets each app ID belong to only one account, so the built-in `com.neonjump.mobile` may already be taken, and Xcode would then say it "cannot be registered to your development team". You only need to do this once: it stays set unless you delete the **ios** folder. If NeonJump already installs fine with the built-in ID, you can leave it: a new ID installs as a separate app, without your saved PC address and Machine ID.
6. Plug in your iPhone, choose it at the top of Xcode, and press **▶**.
   - The first time, Xcode may say **Developer Mode** is off (iPhones on iOS 16 and later). On the iPhone, go to **Settings → Privacy & Security → Developer Mode** (it appears once the iPhone has been plugged into the Mac with Xcode open), turn it on and let the iPhone restart. When it asks, tap **Turn On** and enter your passcode. Then press **▶** in Xcode again.
7. On the iPhone, go to **Settings → General → VPN & Device Management**, tap your Apple ID, and choose **Trust**. Then open NeonJump.
8. When the iPhone asks to find devices on your **Local Network**, tap **Allow**.
9. Enter the PC address, Machine ID and PIN, then tap **Connect to PC**.

**On the phone:** tap to click. Hold still for half a second, then drag, to drag. Two-finger tap to right-click. Swipe with two fingers to scroll. **Keyboard** opens typing. **Ctrl**, then a letter, does shortcuts such as Ctrl, then C, to copy.

With a free Apple ID, repeat step 6 every 7 days, or the app stops opening.

## 5. Put the app on an Android phone (3 min)
1. On the phone, open the NeonJump **Releases** page on GitHub, download **app-debug.apk**, and tap it.
2. If Android says your browser isn't allowed to install unknown apps, tap **Settings**, turn on **Allow from this source**, and go back.
3. If Google Play Protect warns about the app, tap **More details**, then **Install anyway**. It warns because the app doesn't come from the Play Store.
4. Open NeonJump, enter the PC address, Machine ID and PIN, then tap **Connect to PC**.

This is a test build, signed with a temporary key. If a newer version won't install over the old one, uninstall NeonJump first, then install the new file.

## 6. Use it away from home with Tailscale (5 min)
1. Make a free account at **tailscale.com**. Install Tailscale on the **PC**, the **MacBook** and the **phone**, and sign in to the same account on all of them.
2. On the PC, right-click the NeonJump icon by the clock, choose **Quit NeonJump**, then open NeonJump again from the Start menu. The page now also shows an address starting with **100.** and marked "Tailscale". Use that address on the MacBook and the phone. It works from anywhere, including on mobile data.
3. Keep Tailscale switched on on the phone when you're out.

## If something goes wrong
- **"PC not found"**: NeonJump on the PC isn't sharing. Open it from the tray and click Start Sharing.
- **"Can't reach the PC"**: the PC is off or asleep, or (away from home) Tailscale is off on one of the devices.
- **"Too many wrong PINs"**: wait 15 minutes.
- **Admin windows don't respond to clicks** (Task Manager, "allow changes" prompts): Windows blocks remote control of those for normal apps. Do them in person.
