#!/bin/bash
# Builds Ghost for Macs from the native/ folder. Run it on a Mac with Xcode, Rust and CMake:
#
#   tools/build-native-mac.sh           Ghost.app and its disk image
#   tools/build-native-mac.sh --test    "Ghost Native Test.app": its own name and id, so it can
#                                       sit next to an installed Ghost
#
# The results are in desktop/dist/mac-native/. The app is signed for this Mac only ("ad hoc").
set -euo pipefail
cd "$(dirname "$0")/.."

NAME=Ghost ID=com.ghost.desktop
if [ "${1:-}" = --test ]; then NAME="Ghost Native Test" ID=com.ghost.desktop.nativetest; fi
VERSION=$(tr -d '[:space:]' < VERSION)
export MACOSX_DEPLOYMENT_TARGET=13.0
(cd native && cargo build --release --locked)
PROGRAM="${CARGO_TARGET_DIR:-native/target}/release/ghost"

OUT=desktop/dist/mac-native
APP="$OUT/$NAME.app"
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources/licenses"
cp "$PROGRAM" "$APP/Contents/MacOS/Ghost"

# The icon, in every size macOS asks for.
ICONS=$(mktemp -d)/Ghost.iconset
mkdir -p "$ICONS"
for s in 16 32 128 256 512; do
  sips -z $s $s desktop/build/icon.png --out "$ICONS/icon_${s}x$s.png" > /dev/null
  sips -z $((s * 2)) $((s * 2)) desktop/build/icon.png --out "$ICONS/icon_${s}x$s@2x.png" > /dev/null
done
iconutil -c icns "$ICONS" -o "$APP/Contents/Resources/Ghost.icns"
rm -rf "$(dirname "$ICONS")"

cat > "$APP/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleName</key><string>$NAME</string>
<key>CFBundleDisplayName</key><string>$NAME</string>
<key>CFBundleIdentifier</key><string>$ID</string>
<key>CFBundleExecutable</key><string>Ghost</string>
<key>CFBundleIconFile</key><string>Ghost</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>$VERSION</string>
<key>CFBundleVersion</key><string>$VERSION</string>
<key>LSMinimumSystemVersion</key><string>13.0</string>
<key>LSApplicationCategoryType</key><string>public.app-category.utilities</string>
<key>LSUIElement</key><true/>
<key>NSHighResolutionCapable</key><true/>
<key>NSSupportsAutomaticGraphicsSwitching</key><true/>
<key>NSScreenCaptureUsageDescription</key><string>Ghost shares this Mac's screen with your own devices.</string>
<key>NSAudioCaptureUsageDescription</key><string>Ghost can share this Mac's sound with your own devices.</string>
<key>NSLocalNetworkUsageDescription</key><string>Ghost talks to your own devices on your network.</string>
</dict></plist>
PLIST
plutil -lint "$APP/Contents/Info.plist" > /dev/null

cp LICENSE "$APP/Contents/Resources/licenses/Ghost.txt"
cp native/assets/fonts/*.txt "$APP/Contents/Resources/licenses/"
if command -v node > /dev/null; then node tools/licenses.js; fi
if [ -f native/THIRD-PARTY.txt ]; then cp native/THIRD-PARTY.txt "$APP/Contents/Resources/licenses/"; else echo "Note: no list of open-source parts was added (Node.js isn't here)."; fi

# macOS ties its permissions to the exact program, so they are asked for again after each update.
# The test copy is recognised by its name instead, so they stay from one build to the next.
if [ "$NAME" = Ghost ]; then codesign --force --sign - --identifier "$ID" "$APP"
else codesign --force --sign - --identifier "$ID" -r="designated => identifier \"$ID\"" "$APP"; fi
codesign --verify --deep --strict "$APP"

# The disk image: Ghost and a way to drag it into Applications.
ROOM=$(mktemp -d)
cp -R "$APP" "$ROOM/"
ln -s /Applications "$ROOM/Applications"
DMG="$OUT/${NAME// /-}-$VERSION-native-$(uname -m).dmg"
rm -f "$DMG"
hdiutil create -quiet -volname "$NAME $VERSION" -srcfolder "$ROOM" -format UDZO "$DMG"
rm -rf "$ROOM"
echo "Done: $APP and $DMG"
