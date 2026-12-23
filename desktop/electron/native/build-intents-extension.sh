#!/bin/bash
# Puts Walnut's Spotlight and Shortcuts actions into the Electron app as an App Intents extension:
#   <app>/Contents/Extensions/Walnut Actions.appex
# from desktop/WalnutIntents.swift, the file today's app is compiled with, and IntentsExtension.swift.
# macOS lists the actions under the app's own bundle id. A quick key or a saved shortcut names that
# id, the team and the type names (AskWalnutIntent ...), so those stay as they are.
#   build-intents-extension.sh <app>      run by finish-mac.sh, before the app itself is signed
#   WALNUT_SIGN_IDENTITY   the app's identity ("-" or unset: ad-hoc)
#   WALNUT_SIGN_KEYCHAIN   the keychain that identity is in
#   WALNUT_SIGN_TIMESTAMP=1    a secure timestamp (the release: notarization asks for one on every program)
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
DESKTOP="$HERE/../desktop"   # what package-mac.mjs copied from the repo's desktop/
APP="${1:?Pass the app the extension goes into}"
plist() { /usr/libexec/PlistBuddy -c "Print :$1" "$APP/Contents/Info.plist"; }
APP_ID="$(plist CFBundleIdentifier)"
VERSION="$(plist CFBundleShortVersionString)"
source "$DESKTOP/app-intents.sh"
if ! xcrun --find appintentsmetadataprocessor >/dev/null 2>&1; then
    echo "  Warning: appintentsmetadataprocessor not found (it comes with Xcode): the app has no Spotlight actions."
    exit 0
fi

NAME="Walnut Actions"
APPEX="$APP/Contents/Extensions/$NAME.appex"
rm -rf "$APPEX"
mkdir -p "$APPEX/Contents/MacOS" "$APPEX/Contents/Resources"
OBJ="$(mktemp -d "${TMPDIR:-/tmp}/walnut-intents.XXXXXX")"
FLAGS=()
while IFS= read -r flag; do FLAGS+=("$flag"); done < <(app_intents_swift_flags "$OBJ")
SOURCES=("$DESKTOP/WalnutIntents.swift" "$HERE/IntentsExtension.swift")
# The app's own architecture; the actions need macOS 13, where App Intents begin.
TRIPLE="$(lipo -archs "$APP/Contents/MacOS/$(plist CFBundleExecutable)" | awk '{print $1}')-apple-macos13.0"
swiftc -O -o "$APPEX/Contents/MacOS/$NAME" "${SOURCES[@]}" -D WALNUT_INTENTS_EXTENSION "${FLAGS[@]}" -target "$TRIPLE" \
    -application-extension -parse-as-library -framework AppIntents -framework Cocoa

# NSAllowsLocalNetworking as in today's app: plain http to the server on this Mac.
cat > "$APPEX/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>CFBundleDevelopmentRegion</key>
    <string>en</string>
    <key>CFBundleDisplayName</key>
    <string>Walnut</string>
    <key>CFBundleExecutable</key>
    <string>$NAME</string>
    <key>CFBundleIdentifier</key>
    <string>$APP_ID.intents</string>
    <key>CFBundleInfoDictionaryVersion</key>
    <string>6.0</string>
    <key>CFBundleName</key>
    <string>Walnut</string>
    <key>CFBundlePackageType</key>
    <string>XPC!</string>
    <key>CFBundleSupportedPlatforms</key>
    <array>
        <string>MacOSX</string>
    </array>
    <key>CFBundleShortVersionString</key>
    <string>$VERSION</string>
    <key>CFBundleVersion</key>
    <string>$VERSION</string>
    <key>LSMinimumSystemVersion</key>
    <string>13.0</string>
    <key>NSAppTransportSecurity</key>
    <dict>
        <key>NSAllowsLocalNetworking</key>
        <true/>
    </dict>
    <key>EXAppExtensionAttributes</key>
    <dict>
        <key>EXExtensionPointIdentifier</key>
        <string>com.apple.appintents-extension</string>
    </dict>
</dict>
</plist>
PLIST

app_intents_metadata "$APPEX" "$APPEX/Contents/MacOS/$NAME" "$OBJ" "$TRIPLE" "$APP_ID.intents" "${SOURCES[@]}"
# The app is not finished without its actions: the user's quick keys would stop.
[ -d "$APPEX/Contents/Resources/Metadata.appintents" ] || { echo "The Spotlight actions were not listed; see $OBJ/metadata.log" >&2; exit 1; }
rm -rf "$OBJ"

ID="${WALNUT_SIGN_IDENTITY:--}"
OPTIONS=(--force --sign "$ID" --entitlements "$HERE/intents-extension.entitlements")
if [ "$ID" != "-" ]; then
    if [ "${WALNUT_SIGN_TIMESTAMP:-}" = 1 ]; then OPTIONS+=(--options runtime --timestamp); else OPTIONS+=(--options runtime --timestamp=none); fi
    [ -z "${WALNUT_SIGN_KEYCHAIN:-}" ] || OPTIONS+=(--keychain "$WALNUT_SIGN_KEYCHAIN")
fi
codesign "${OPTIONS[@]}" "$APPEX"
echo "Spotlight actions: $APPEX ($APP_ID.intents)"
