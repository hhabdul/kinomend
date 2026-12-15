#!/bin/sh
# Builds "Kinomend.app": a small native window onto the studio, compiled on this Mac so it needs no signing.
# Usage: build-app.sh <kinomend folder> <applications folder> <studio url> <version>
set -eu
SRC="$1"; APPS="$2"; URL="$3"; VERSION="$4"
NODE="${NODE:-node}"
NAME="Kinomend"
# The bundle id is still the one from before version 1.1: macOS keeps the window's saved data
# (sign-ins and settings inside the studio page) under it, so changing it would lose them.
BUNDLE_ID="com.takeone.app"
OLD_APP="$APPS/Take One.app"

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
APP="$TMP/$NAME.app"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"

swiftc -O -suppress-warnings "$SRC/native/app.swift" -o "$APP/Contents/MacOS/$NAME"
"$NODE" "$SRC/scripts/mac/icon.mjs" "$SRC/assets/brand/kinomend-icon.svg" "$TMP/AppIcon.iconset" "$SRC/assets/brand/kinomend-icon-small.svg"
iconutil -c icns "$TMP/AppIcon.iconset" -o "$APP/Contents/Resources/AppIcon.icns"

cat > "$APP/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>$NAME</string>
  <key>CFBundleDisplayName</key><string>$NAME</string>
  <key>CFBundleIdentifier</key><string>$BUNDLE_ID</string>
  <key>CFBundleExecutable</key><string>$NAME</string>
  <key>CFBundleIconFile</key><string>AppIcon</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>$VERSION</string>
  <key>CFBundleVersion</key><string>$VERSION</string>
  <key>LSMinimumSystemVersion</key><string>13.0</string>
  <key>LSApplicationCategoryType</key><string>public.app-category.video</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSPrincipalClass</key><string>NSApplication</string>
  <key>NSAppTransportSecurity</key><dict><key>NSAllowsLocalNetworking</key><true/></dict>
  <key>KinomendURL</key><string>$URL</string>
</dict>
</plist>
PLIST

# A local signature keeps macOS from treating the app as damaged; without it the app still opens from Finder.
codesign --force --sign - "$APP" || echo "Warning: couldn't sign $NAME.app locally; it may need a right-click > Open the first time." >&2
mkdir -p "$APPS"
DEST="$APPS/$NAME.app"
rm -rf "$DEST.old"
if [ -d "$DEST" ]; then mv "$DEST" "$DEST.old"; fi
if ! mv "$APP" "$DEST"; then
  # Put the old app back rather than leave none.
  [ -d "$DEST.old" ] && mv "$DEST.old" "$DEST"
  echo "Couldn't put $NAME.app in $APPS." >&2
  exit 1
fi
rm -rf "$DEST.old"
# The app from before the rename, only if it's ours (same bundle id), so there's one app, not two.
if [ -d "$OLD_APP" ] && [ "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$OLD_APP/Contents/Info.plist" 2>/dev/null)" = "$BUNDLE_ID" ]; then
  rm -rf "$OLD_APP" || echo "Couldn't remove the old Take One.app from $APPS; you can delete it yourself." >&2
fi
# Tell Finder and the Dock about the new icon.
touch "$DEST"
