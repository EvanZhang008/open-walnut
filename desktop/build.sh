#!/bin/bash
set -euo pipefail

# Fast single-architecture build (native arch of the build machine). Good for
# local development / testing. For a distributable universal binary + DMG, use
# build-release.sh instead.

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
APP_NAME="Walnut"
APP_BUNDLE="$SCRIPT_DIR/$APP_NAME.app"
CONTENTS="$APP_BUNDLE/Contents"
MACOS="$CONTENTS/MacOS"
RESOURCES="$CONTENTS/Resources"
# Icon ships in the repo's web assets (source-controlled — no build required).
ICON_SRC="$SCRIPT_DIR/../web/public/walnut-icon.png"

echo "Building $APP_NAME.app..."

# Sign with a real identity when one exists (Developer ID > Apple Development),
# falling back to ad-hoc. This matters beyond Gatekeeper: macOS ties permission
# grants (microphone TCC) to the signing identity. Ad-hoc identity = the binary
# hash, so EVERY rebuild looked like a brand-new app and re-prompted for the
# mic. A certificate identity is stable across rebuilds — grant once, keep it.
# A REVOKED certificate is worse than no certificate: macOS refuses to launch
# the app with a misleading "can't use this version of the application" alert
# (and may quarantine it), so every candidate is signed then verified, and we
# fall back to ad-hoc unless the result actually passes assessment.
# (`|| true`: grep exits 1 on no-match, which set -euo pipefail would fatal.)
CANDIDATES=$(security find-identity -v -p codesigning 2>/dev/null \
    | { grep -o '"\(Developer ID Application\|Apple Development\)[^"]*"' || true; } | tr -d '"')
# The identity that signed the installed app goes first: macOS keys the app's permission grants
# (microphone, calendar, local network) on it, so another certificate would ask for each again.
INSTALLED_ID=$(codesign -dvvv /Applications/Walnut.app 2>&1 | grep -E '^Authority=(Developer ID Application|Apple Development):' | head -1 | sed 's/^Authority=//' || true)
if [ -n "$INSTALLED_ID" ] && grep -qxF -- "$INSTALLED_ID" <<<"$CANDIDATES"; then
    CANDIDATES=$(printf '%s\n' "$INSTALLED_ID"; printf '%s\n' "$CANDIDATES" | grep -vxF "$INSTALLED_ID" || true)
fi
# Only CERTIFICATE TRUST failures (CSSMERR_*: revoked, expired) make an app
# unlaunchable. A plain "rejected" is expected for an Apple Development
# cert — that assesses *distribution*, and the app still runs locally with
# a stable identity, which is all the TCC grant needs.
opens_here() {
    ASSESS=$(spctl -a -vv "$APP_BUNDLE" 2>&1 || true)
    case "$ASSESS" in *CSSMERR*) echo "  Skipping unusable identity: $1 ($ASSESS)"; return 1 ;; esac
    SIGNED_WITH="$1"
    echo "Code signing with: $1"
}
SIGNED_WITH=""

# The app on Chromium in this one's place, on one's own Mac: WALNUT_APP_REPLACES=1. finish-mac.sh signs it
# and all it holds.
source "$SCRIPT_DIR/electron/make-app.sh"
# A Mac that has that one already gets it again, never the Swift app in its place.
if [ -d "${WALNUT_INSTALLED_APP:-/Applications/Walnut.app}/Contents/Frameworks/Electron Framework.framework" ]; then export WALNUT_APP_REPLACES=1; fi
if [ "${WALNUT_APP_REPLACES:-}" = 1 ]; then
    ELECTRON_ARCH=x64; [ "$(uname -m)" = arm64 ] && ELECTRON_ARCH=arm64
    WALNUT_APP_VERSION="${WALNUT_APP_VERSION:-1.0}" electron_app "$APP_BUNDLE" "$ELECTRON_ARCH"
    WALNUT_SIGN_IDENTITY=- bash "$SCRIPT_DIR/build-demo.sh" "$APP_BUNDLE" "$CONTENTS/Helpers/Walnut Demo.app" --uses-parent-release
    while IFS= read -r ID; do
        [ -n "$ID" ] || continue
        WALNUT_SIGN_IDENTITY="$ID" bash "$FINISH" "$APP_BUNDLE" < /dev/null || { echo "  Skipping identity (signing failed): $ID"; continue; }
        opens_here "$ID" && break
    done <<< "$CANDIDATES"
    [ -n "$SIGNED_WITH" ] || WALNUT_SIGN_IDENTITY=- bash "$FINISH" "$APP_BUNDLE"
    echo "Done! Built: $APP_BUNDLE"
    exit 0
fi

rm -rf "$APP_BUNDLE"
mkdir -p "$MACOS" "$RESOURCES"

# Compile the Swift source
SOURCES=(
    "$SCRIPT_DIR/main.swift" "$SCRIPT_DIR/DesktopDiagnostics.swift" "$SCRIPT_DIR/GlobalDictation.swift" "$SCRIPT_DIR/DictationHUD.swift" "$SCRIPT_DIR/DictationPillView.swift" "$SCRIPT_DIR/DictationGuard.swift" "$SCRIPT_DIR/DictationShortcut.swift" "$SCRIPT_DIR/DictationBridge.swift" "$SCRIPT_DIR/QuickBarPanel.swift" "$SCRIPT_DIR/NoticeCardView.swift" \
    "$SCRIPT_DIR/WebContentPolicy.swift" "$SCRIPT_DIR/WebContentHolds.swift" "$SCRIPT_DIR/WebContentWatchdog.swift" "$SCRIPT_DIR/WebContentProcess.swift" "$SCRIPT_DIR/QuietKeyWindow.swift" "$SCRIPT_DIR/LinkPolicy.swift" \
    "$SCRIPT_DIR/SessionHost.swift" "$SCRIPT_DIR/CalendarBridge.swift" "$SCRIPT_DIR/ReaderBridge.swift" "$SCRIPT_DIR/ClaudeSignInBridge.swift" \
    "$SCRIPT_DIR/BundledRuntime.swift" "$SCRIPT_DIR/AppBuiltCheckout.swift" "$SCRIPT_DIR/AppUpdateMachine.swift" "$SCRIPT_DIR/AppUpdater.swift" "$SCRIPT_DIR/AppUpdateCheck.swift" \
    "$SCRIPT_DIR/AppUpdateBridge.swift" "$SCRIPT_DIR/NotificationBridge.swift" "$SCRIPT_DIR/DesktopUpdateBridge.swift" "$SCRIPT_DIR/AppLink.swift" "$SCRIPT_DIR/CommandLineTool.swift" \
    "$SCRIPT_DIR/../src/data/walnut-calendar.swift" "$SCRIPT_DIR/../src/data/walnut-reader.swift" "$SCRIPT_DIR/WalnutIntents.swift" "$SCRIPT_DIR/WordsBack.swift" "$SCRIPT_DIR/WordsBackDecisions.swift"
)
source "$SCRIPT_DIR/app-intents.sh"
# Scratch for the compiler and the processor; its log stays there when listing fails.
INTENTS_OBJ="$(mktemp -d "${TMPDIR:-/tmp}/walnut-intents.XXXXXX")"
INTENTS_FLAGS=()
while IFS= read -r flag; do INTENTS_FLAGS+=("$flag"); done < <(app_intents_swift_flags "$INTENTS_OBJ")
# The release runs on macOS 12 too: the same target here catches an API that is newer.
TRIPLE="$(uname -m)-apple-macos12.0"
swiftc -O -o "$MACOS/$APP_NAME" "${SOURCES[@]}" -D WALNUT_APP "${INTENTS_FLAGS[@]}" -target "$TRIPLE" \
    -framework Cocoa -framework WebKit -framework AVFoundation -framework Carbon -framework EventKit -framework Security -framework UserNotifications -Xlinker -weak_framework -Xlinker AppIntents

# The installer a first launch runs (BundledRuntime.swift): the same install.sh
# every release attaches, so the app and `curl … | sh` install the same way.
cp "$SCRIPT_DIR/../scripts/install.sh" "$RESOURCES/install.sh"
chmod 755 "$RESOURCES/install.sh"
# The app's update swaps itself with this once it has quit (AppUpdater.swift).
cp "$SCRIPT_DIR/apply-update.sh" "$RESOURCES/apply-update.sh"
chmod 755 "$RESOURCES/apply-update.sh"
# How it takes in the unsent words of the edition on Chromium (WordsBack.swift).
"${WALNUT_BUN:-bun}" "$SCRIPT_DIR/build-words-back.mjs" "$RESOURCES/words-back.js"

# Create Info.plist
cat > "$CONTENTS/Info.plist" << 'EOF'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>CFBundleName</key>
    <string>Walnut</string>
    <key>CFBundleDisplayName</key>
    <string>Walnut</string>
    <key>CFBundleIdentifier</key>
    <string>com.local.walnut-desktop</string>
    <key>CFBundleVersion</key>
    <string>@APP_VERSION@</string>
    <key>CFBundleShortVersionString</key>
    <string>@APP_VERSION@</string>
    <!-- The app that installs this one keeps the old one until it did (AppUpdateStarts). -->
    <key>WalnutSaysItStarted</key>
    <true/>
    <key>CFBundlePackageType</key>
    <string>APPL</string>
    <key>CFBundleExecutable</key>
    <string>Walnut</string>
    <key>CFBundleIconFile</key>
    <string>AppIcon</string>
    <key>LSMinimumSystemVersion</key>
    <string>14.0</string>
    <key>NSHighResolutionCapable</key>
    <true/>
    <key>NSAppTransportSecurity</key>
    <dict>
        <key>NSAllowsLocalNetworking</key>
        <true/>
    </dict>
    <!-- Without this key WKWebView hides navigator.mediaDevices entirely,
         which silently removes the web console's voice-input mic button. -->
    <key>NSMicrophoneUsageDescription</key>
    <string>Walnut uses the microphone for voice input (speech-to-text) and for the sound of videos you record in chat.</string>
    <!-- The chat's Camera (+ menu): without this key WKWebView answers the
         page's getUserMedia for video with an error, and macOS ends an app
         that touches the camera without it. -->
    <key>NSCameraUsageDescription</key>
    <string>Walnut uses the camera for photos and videos you send in chat. It is on only while the camera panel is open.</string>
    <!-- The calendar view shells out to the walnut-calendar EventKit helper, but
         TCC attributes that request to the RESPONSIBLE process — this app bundle
         — not to the helper binary. Without these keys tccd refuses the request
         outright ("Refusing authorization request ... without
         NSCalendarsUsageDescription key"): no prompt appears, and a Full Access
         toggle already granted to `node` is never consulted. macOS 14+ wants the
         Full Access variant; the legacy key must ALSO be present or the request
         is refused before the variant is read. -->
    <key>NSCalendarsUsageDescription</key>
    <string>Walnut shows and edits your Mac calendar events alongside your tasks.</string>
    <key>NSCalendarsFullAccessUsageDescription</key>
    <string>Walnut shows and edits your Mac calendar events alongside your tasks.</string>
    <!-- open-walnut:// links (AppLink.swift): a plugin install link clicked in a
         browser or a chat app opens the app on the Plugin Store, filled in. -->
    <key>CFBundleURLTypes</key>
    <array>
        <dict>
            <key>CFBundleURLName</key>
            <string>Walnut link</string>
            <key>CFBundleURLSchemes</key>
            <array>
                <string>open-walnut</string>
            </array>
        </dict>
    </array>
</dict>
</plist>
EOF

# WALNUT_APP_VERSION: a test of the app's update builds two versions.
sed -i '' "s/@APP_VERSION@/${WALNUT_APP_VERSION:-1.0}/g" "$CONTENTS/Info.plist"

# Spotlight and Shortcuts actions (app-intents.sh).
app_intents_metadata "$APP_BUNDLE" "$MACOS/$APP_NAME" "$INTENTS_OBJ" "$TRIPLE" com.local.walnut-desktop "${SOURCES[@]}"

# Create .icns from the PNG icon — first rounding it into the macOS Big Sur
# icon shape (824pt squircle on a transparent 1024 canvas), so it sits in the
# Dock like every other app instead of a full-bleed square.
if [ -f "$ICON_SRC" ]; then
    echo "Creating app icon from walnut-icon.png..."
    ROUNDED_ICON="$SCRIPT_DIR/.icon-rounded.png"
    if swift "$SCRIPT_DIR/make-icon.swift" "$ICON_SRC" "$ROUNDED_ICON" 2>/dev/null; then
        ICON_SRC="$ROUNDED_ICON"
    else
        echo "  Warning: icon rounding failed, using the square source."
    fi
    ICONSET="$SCRIPT_DIR/AppIcon.iconset"
    mkdir -p "$ICONSET"
    sips -z 16 16     "$ICON_SRC" --out "$ICONSET/icon_16x16.png"      > /dev/null 2>&1
    sips -z 32 32     "$ICON_SRC" --out "$ICONSET/icon_16x16@2x.png"   > /dev/null 2>&1
    sips -z 32 32     "$ICON_SRC" --out "$ICONSET/icon_32x32.png"      > /dev/null 2>&1
    sips -z 64 64     "$ICON_SRC" --out "$ICONSET/icon_32x32@2x.png"   > /dev/null 2>&1
    sips -z 128 128   "$ICON_SRC" --out "$ICONSET/icon_128x128.png"    > /dev/null 2>&1
    sips -z 256 256   "$ICON_SRC" --out "$ICONSET/icon_128x128@2x.png" > /dev/null 2>&1
    sips -z 256 256   "$ICON_SRC" --out "$ICONSET/icon_256x256.png"    > /dev/null 2>&1
    sips -z 512 512   "$ICON_SRC" --out "$ICONSET/icon_256x256@2x.png" > /dev/null 2>&1
    sips -z 512 512   "$ICON_SRC" --out "$ICONSET/icon_512x512.png"    > /dev/null 2>&1
    sips -z 1024 1024 "$ICON_SRC" --out "$ICONSET/icon_512x512@2x.png" > /dev/null 2>&1
    iconutil -c icns "$ICONSET" -o "$RESOURCES/AppIcon.icns"
    rm -rf "$ICONSET"
    echo "  Icon created."
else
    echo "  Warning: walnut-icon.png not found at $ICON_SRC, skipping icon."
fi


# The hardened runtime, as release builds have it (build-release.sh): no other program
# may load code into the app (DYLD_INSERT_LIBRARIES) or attach a debugger to it, so a
# local build runs as the released app does.
while IFS= read -r ID; do
    [ -n "$ID" ] || continue
    if ! codesign --force --options runtime --entitlements "$SCRIPT_DIR/Walnut.entitlements" --sign "$ID" "$APP_BUNDLE" 2>/dev/null; then
        echo "  Skipping identity (codesign failed): $ID"
        continue
    fi
    opens_here "$ID" && break
done <<< "$CANDIDATES"

if [ -z "$SIGNED_WITH" ]; then
    echo "No usable signing identity — ad-hoc signing (permission prompts repeat after each rebuild)."
    codesign --force --sign - "$APP_BUNDLE"
fi

# Embedding before the final signature keeps Demo available when only Walnut.app is installed.
WALNUT_SIGN_IDENTITY="${SIGNED_WITH:--}" bash "$SCRIPT_DIR/build-demo.sh" "$APP_BUNDLE" "$CONTENTS/Helpers/Walnut Demo.app" --uses-parent-release
# The Walnut extension for Safari (Settings, Extensions in Safari lists it once the app has run).
WALNUT_SIGN_IDENTITY="${SIGNED_WITH:--}" bash "$SCRIPT_DIR/build-safari-extension.sh" "$APP_BUNDLE"
# The final signature keeps the hardened runtime and the entitlements of the first one: a plain
# `--sign` drops both (2026-11-18: since 11-08 every app this script built ran without the hardened
# runtime, so Walnut could not tell the Mac app from a script: tests/scripts/desktop-app-signing.test.ts).
if [ -n "$SIGNED_WITH" ]; then
    codesign --force --options runtime --entitlements "$SCRIPT_DIR/Walnut.entitlements" --sign "$SIGNED_WITH" "$APP_BUNDLE"
    # Read whole first: `grep -q` stops at its match, and codesign cut off mid-write fails the pipe.
    SIGNATURE="$(codesign -dvvv "$APP_BUNDLE" 2>&1 || true)"
    if ! printf '%s\n' "$SIGNATURE" | grep -E '^CodeDirectory .*flags=0x[0-9a-f]+\([^)]*runtime' >/dev/null; then
        echo "The signed app does not run under the hardened runtime: Walnut would not take its approval key." >&2
        exit 1
    fi
else
    codesign --force --sign - "$APP_BUNDLE"
fi
codesign --verify --deep --strict "$APP_BUNDLE"

echo ""
echo "Done! Built: $APP_BUNDLE"
echo ""
echo "To install to ~/Applications:"
echo "  cp -r \"$APP_BUNDLE\" ~/Applications/"
echo ""
echo "Or launch directly:"
echo "  open \"$APP_BUNDLE\""
