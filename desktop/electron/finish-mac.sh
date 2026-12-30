#!/bin/bash
# The macOS half of the packaging: builds the native parts (native/build-native.sh) and signs the app. The
# app that takes the installed one's place (WALNUT_APP_REPLACES=1 at the packaging) also gets its two extensions: the
# Spotlight and Shortcuts actions, and the one for Safari. The version beside it must not add a
# second set of either.
#   finish-mac.sh <path to the app>
# Signs for this Mac only, with the certificate the installed Walnut.app has (desktop/build.sh's
# rule: macOS keys the microphone permission on it), else ad-hoc. Never notarizes or installs.
# A release (desktop/build-release.sh) names its own: WALNUT_SIGN_IDENTITY, WALNUT_SIGN_KEYCHAIN, and
# WALNUT_SIGN_TIMESTAMP=1 for the secure timestamp that notarization asks of every program inside.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
APP="$1"
[ -d "$APP/Contents/Frameworks/Electron Framework.framework" ] || { echo "Not the app: $APP" >&2; exit 1; }

ARCH="$(lipo -archs "$APP/Contents/Frameworks/Electron Framework.framework/Electron Framework" | awk '{print $1}')"
bash "$HERE/native/build-native.sh" "$APP" "$ARCH"
# Reads the unsent drafts of the installed app out of its store (src/move/move-in.ts).
# A test copy's reads the store of its own id: never the one of the app a person uses.
TEST_COPY="$(plutil -extract WalnutTestCopy raw -o - "$APP/Contents/Info.plist")"
STORE_OF=com.local.walnut-desktop; [ "$TEST_COPY" != true ] || STORE_OF="$(plutil -extract CFBundleIdentifier raw -o - "$APP/Contents/Info.plist")"
bash "$HERE/native/build-old-app-store.sh" "$APP/Contents/Resources/old-app-store" "$ARCH" "$STORE_OF"

INSTALLED="$(codesign -dvvv /Applications/Walnut.app 2>&1 | grep -E '^Authority=(Developer ID Application|Apple Development):' | head -1 | sed 's/^Authority=//' || true)"
# Only when this Mac holds its key: a downloaded Walnut.app names a certificate that is not here.
if [ -n "$INSTALLED" ] && ! security find-identity -v -p codesigning | grep -F -- "\"$INSTALLED\"" > /dev/null; then INSTALLED=""; fi
ID="${WALNUT_SIGN_IDENTITY:-${INSTALLED:--}}"
OPTIONS=(--force --sign "$ID")
# Ad-hoc code has no team, so the hardened runtime would refuse Electron's own framework.
if [ "$ID" != "-" ]; then
    if [ "${WALNUT_SIGN_TIMESTAMP:-}" = 1 ]; then OPTIONS+=(--options runtime --timestamp); else OPTIONS+=(--options runtime --timestamp=none); fi
    [ -z "${WALNUT_SIGN_KEYCHAIN:-}" ] || OPTIONS+=(--keychain "$WALNUT_SIGN_KEYCHAIN")
fi

if [ "$(plutil -extract replacesInstalledApp raw -o - "$HERE/flavor.json")" = true ]; then
    # Each signs what it makes; the app is signed after them, below.
    WALNUT_SIGN_IDENTITY="$ID" bash "$HERE/native/build-intents-extension.sh" "$APP"
    # A test copy goes again, and macOS then drops its extension: an open Safari shows a dialog for it, and
    # opens no new page until someone closes that. So only a test of the extension itself asks for one.
    # WALNUT_NO_SAFARI_EXTENSION=1: for an app that may be taken out again, by the same dialog.
    if { [ "$TEST_COPY" != true ] && [ "${WALNUT_NO_SAFARI_EXTENSION:-}" != 1 ]; } || [ "${WALNUT_TEST_SAFARI_EXTENSION:-}" = 1 ]; then
        WALNUT_SIGN_IDENTITY="$ID" WALNUT_SAFARI_UNIVERSAL=1 WALNUT_SAFARI_EXTENSION_DIR="$HERE/desktop/safari-pages" \
            bash "$HERE/desktop/build-safari-extension.sh" "$APP"
    fi
fi

# Inside out: each program and library before what holds it.
while IFS= read -r file; do codesign "${OPTIONS[@]}" "$file"; done < <(find "$APP/Contents/Frameworks" "$APP/Contents/Resources" -type f \( -name '*.dylib' -o -name '*.node' -o -name chrome_crashpad_handler -o -name ShipIt -o -name old-app-store \))
for f in "$APP/Contents/Frameworks"/*.framework; do codesign "${OPTIONS[@]}" "$f"; done
for f in "$APP/Contents/Frameworks"/*.app; do codesign "${OPTIONS[@]}" --entitlements "$HERE/entitlements.plist" "$f"; done
codesign "${OPTIONS[@]}" --entitlements "$HERE/native/helper/entitlements.plist" "$APP/Contents/Helpers/Walnut Dictation.app"
DEMO="$APP/Contents/Helpers/Walnut Demo.app"
[ ! -d "$DEMO" ] || codesign "${OPTIONS[@]}" "$DEMO"
codesign "${OPTIONS[@]}" --entitlements "$HERE/launcher.entitlements" "$APP"
codesign --verify --deep --strict "$APP"
echo "Signed with: $ID"
