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

## 4. Put the app on your iPhone (10 min, uses the MacBook)
1. Install **Xcode** from the Mac App Store. It's free but large.
2. Install **Node.js** (the LTS version) from nodejs.org.
3. Unzip the NeonJump folder on the Mac. Open **Terminal**, type `cd ` (with a space), drag the **mobile** folder onto the Terminal window, and press Enter. Then run:
   ```
   npm install
   npm run ios:setup
   npx cap open ios
   ```
4. In Xcode, click **App** in the left column, then **Signing & Capabilities**. Tick **Automatically manage signing** and choose your Apple ID under **Team**. If no team is listed, use **Add Account**.
5. Plug in your iPhone, choose it at the top of Xcode, and press **▶**.
6. On the iPhone, go to **Settings → General → VPN & Device Management**, tap your Apple ID, and choose **Trust**. Then open NeonJump.
7. When the iPhone asks to find devices on your **Local Network**, tap **Allow**.
8. Enter the PC address, Machine ID and PIN, then tap **Connect to PC**.

**On the phone:** tap to click. Hold still for half a second, then drag, to drag. Two-finger tap to right-click. Swipe with two fingers to scroll. **Keyboard** opens typing. **Ctrl**, then a letter, does shortcuts such as Ctrl, then C, to copy.

With a free Apple ID, repeat step 5 every 7 days, or the app stops opening.

## 5. Use it away from home with Tailscale (5 min)
1. Make a free account at **tailscale.com**. Install Tailscale on the **PC**, the **MacBook** and the **iPhone**, and sign in to the same account on all three.
2. Back in NeonJump on the PC, the page now also shows an address starting with **100.** and marked "Tailscale". Use that address on the MacBook and iPhone. It works from anywhere, including on mobile data.
3. Keep Tailscale switched on on the iPhone when you're out.

## If something goes wrong
- **"PC not found"**: NeonJump on the PC isn't sharing. Open it from the tray and click Start Sharing.
- **"Can't reach the PC"**: the PC is off or asleep, or (away from home) Tailscale is off on one of the devices.
- **"Too many wrong PINs"**: wait 15 minutes.
- **Admin windows don't respond to clicks** (Task Manager, "allow changes" prompts): Windows blocks remote control of those for normal apps. Do them in person.
