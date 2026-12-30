#!/bin/bash
set -euo pipefail

# Puts the Walnut browser extension into Walnut.app as its Safari extension:
#   Walnut.app/Contents/PlugIns/Walnut Safari Extension.appex
# Safari lists it under Settings, Extensions once the app has been opened; the person turns it on
# there. Its pages are dist/extension/safari (scripts/build-extension.mjs, the same build Chrome and
# Firefox get, made here when missing), its code one tiny handler Safari requires
# (safari-extension/SafariWebExtensionHandler.swift).
#
# Usage: build-safari-extension.sh <Walnut.app>
#        build-safari-extension.sh --pages <new directory>   only the pages: installs what they are
#                          bundled with, needs no app and no identity. A release build runs it before
#                          its certificate is on the Mac and passes them in WALNUT_SAFARI_EXTENSION_DIR
#   WALNUT_SIGN_IDENTITY   the parent's identity ("-" or unset: ad-hoc); signed with the hardened
#                          runtime and the sandbox Safari requires, before the parent is signed again
#   WALNUT_SIGN_KEYCHAIN   the keychain that identity is in
#   WALNUT_SAFARI_UNIVERSAL=1  arm64 and x86_64 (the release); else this Mac's arch
#   WALNUT_SIGN_TIMESTAMP=1    a secure timestamp on the signature (the release: notarization
#                              needs it; a local build stays offline-safe without it)
#   WALNUT_SAFARI_EXTENSION_DIR  pages built already (else built here from this checkout)

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
ROOT="$SCRIPT_DIR/.."

# Built from this checkout every time, never a copy left in dist/ by an older build (it would ship
# pages that do not match this Walnut). A release checkout has no node_modules: install them first.
build_pages() {
    local bun="${WALNUT_BUN:-bun}" out
    [ -d "$ROOT/node_modules" ] || (cd "$ROOT" && "$bun" install --frozen-lockfile)
    out="$(mktemp -d "${TMPDIR:-/tmp}/walnut-safari-ext.XXXXXX")"
    "$bun" "$ROOT/scripts/build-extension.mjs" --out "$out" --no-zip
    mkdir -p "$(dirname "$1")"
    rm -rf "$1"
    mv "$out/safari" "$1"
    rm -rf "$out"
}
if [ "${1:-}" = --pages ]; then
    build_pages "${2:?Pass the directory the pages go into}"
    exit 0
fi

APP="${1:?Pass the Walnut.app the extension goes into}"
[ -f "$APP/Contents/Info.plist" ] || { echo "No app at $APP" >&2; exit 1; }
APP_ID=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$APP/Contents/Info.plist")
APP_VERSION=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$APP/Contents/Info.plist")
APP_BUILD=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleVersion' "$APP/Contents/Info.plist" 2>/dev/null || echo "$APP_VERSION")
if [ -n "${WALNUT_SAFARI_EXTENSION_DIR:-}" ]; then
    EXT_SRC="$WALNUT_SAFARI_EXTENSION_DIR"
    [ -f "$EXT_SRC/manifest.json" ] || { echo "WALNUT_SAFARI_EXTENSION_DIR has no manifest.json: $EXT_SRC" >&2; exit 1; }
else
    EXT_OUT="$(mktemp -d "${TMPDIR:-/tmp}/walnut-safari-pages.XXXXXX")"
    trap 'rm -rf "$EXT_OUT"' EXIT
    EXT_SRC="$EXT_OUT/safari"
    build_pages "$EXT_SRC"
fi

APPEX="$APP/Contents/PlugIns/Walnut Safari Extension.appex"
rm -rf "$APPEX"
mkdir -p "$APPEX/Contents/MacOS" "$APPEX/Contents/Resources"
ARCHS=("$(uname -m)")
if [ "${WALNUT_SAFARI_UNIVERSAL:-0}" = 1 ]; then ARCHS=(arm64 x86_64); fi
for ARCH in "${ARCHS[@]}"; do
    # An app extension's entry point is NSExtensionMain, not a main of its own.
    swiftc -O -target "$ARCH-apple-macos12.0" -application-extension -parse-as-library -module-name WalnutSafariExtension \
        -Xlinker -e -Xlinker _NSExtensionMain \
        -o "$APPEX/Contents/MacOS/ext-$ARCH" "$SCRIPT_DIR/safari-extension/SafariWebExtensionHandler.swift" \
        -framework Foundation -framework SafariServices
done
if [ "${#ARCHS[@]}" = 2 ]; then
    lipo -create "$APPEX/Contents/MacOS/ext-arm64" "$APPEX/Contents/MacOS/ext-x86_64" -output "$APPEX/Contents/MacOS/Walnut Safari Extension"
else
    mv "$APPEX/Contents/MacOS/ext-${ARCHS[0]}" "$APPEX/Contents/MacOS/Walnut Safari Extension"
fi
for ARCH in "${ARCHS[@]}"; do rm -f "$APPEX/Contents/MacOS/ext-$ARCH"; done
cp -R "$EXT_SRC/." "$APPEX/Contents/Resources/"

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
    <string>Walnut Safari Extension</string>
    <key>CFBundleIdentifier</key>
    <string>$APP_ID.safari-extension</string>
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
    <string>$APP_VERSION</string>
    <key>CFBundleVersion</key>
    <string>$APP_BUILD</string>
    <key>LSMinimumSystemVersion</key>
    <string>12.0</string>
    <key>NSHumanReadableDescription</key>
    <string>Passwords from your Walnut vault, a quick question about the page, and Walnut agents in Safari.</string>
    <key>NSExtension</key>
    <dict>
        <key>NSExtensionPointIdentifier</key>
        <string>com.apple.Safari.web-extension</string>
        <key>NSExtensionPrincipalClass</key>
        <string>WalnutSafariExtension.SafariWebExtensionHandler</string>
    </dict>
</dict>
</plist>
PLIST

ID="${WALNUT_SIGN_IDENTITY:--}"
SIGN_ARGS=()
[ -n "${WALNUT_SIGN_KEYCHAIN:-}" ] && SIGN_ARGS+=(--keychain "$WALNUT_SIGN_KEYCHAIN")
[ "${WALNUT_SIGN_TIMESTAMP:-0}" = 1 ] && SIGN_ARGS+=(--timestamp)
if [ "$ID" = "-" ]; then
    codesign --force --sign - --entitlements "$SCRIPT_DIR/safari-extension/safari-extension.entitlements" "$APPEX"
else
    codesign --force --options runtime --entitlements "$SCRIPT_DIR/safari-extension/safari-extension.entitlements" \
        "${SIGN_ARGS[@]+"${SIGN_ARGS[@]}"}" --sign "$ID" "$APPEX"
fi
echo "Safari extension: $APPEX ($APP_ID.safari-extension)"
