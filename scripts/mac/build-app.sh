#!/bin/sh
# Builds "Take One.app": a small native window onto the studio, compiled on this Mac so it needs no signing.
# Usage: build-app.sh <take-one folder> <applications folder> <studio url> <version>
set -eu
SRC="$1"; APPS="$2"; URL="$3"; VERSION="$4"
NODE="${NODE:-node}"

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
APP="$TMP/Take One.app"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"

swiftc -O -suppress-warnings "$SRC/native/app.swift" -o "$APP/Contents/MacOS/Take One"
"$NODE" "$SRC/scripts/mac/icon.mjs" "$SRC/src/app/icon.svg" "$TMP/AppIcon.iconset"
iconutil -c icns "$TMP/AppIcon.iconset" -o "$APP/Contents/Resources/AppIcon.icns"

cat > "$APP/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>Take One</string>
  <key>CFBundleDisplayName</key><string>Take One</string>
  <key>CFBundleIdentifier</key><string>com.takeone.app</string>
  <key>CFBundleExecutable</key><string>Take One</string>
  <key>CFBundleIconFile</key><string>AppIcon</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>$VERSION</string>
  <key>CFBundleVersion</key><string>$VERSION</string>
  <key>LSMinimumSystemVersion</key><string>13.0</string>
  <key>LSApplicationCategoryType</key><string>public.app-category.video</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSPrincipalClass</key><string>NSApplication</string>
  <key>NSAppTransportSecurity</key><dict><key>NSAllowsLocalNetworking</key><true/></dict>
  <key>TakeOneURL</key><string>$URL</string>
</dict>
</plist>
PLIST

# A local signature keeps macOS from treating the app as damaged; without it the app still opens from Finder.
codesign --force --sign - "$APP" || echo "Warning: couldn't sign Take One.app locally; it may need a right-click > Open the first time." >&2
mkdir -p "$APPS"
rm -rf "$APPS/Take One.app.old"
if [ -d "$APPS/Take One.app" ]; then mv "$APPS/Take One.app" "$APPS/Take One.app.old"; fi
if ! mv "$APP" "$APPS/Take One.app"; then
  # Put the old app back rather than leave none.
  [ -d "$APPS/Take One.app.old" ] && mv "$APPS/Take One.app.old" "$APPS/Take One.app"
  echo "Couldn't put Take One.app in $APPS." >&2
  exit 1
fi
rm -rf "$APPS/Take One.app.old"
# Tell Finder and the Dock about the new icon.
touch "$APPS/Take One.app"
