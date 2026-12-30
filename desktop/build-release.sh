#!/bin/bash
set -euo pipefail

# Distributable build: universal binary (arm64 + x86_64), packaged into a DMG
# with an /Applications drag target. For a quick local dev build, use build.sh.
#
# Signed with a Developer ID Application identity when there is one (ad-hoc
# otherwise), with the hardened runtime and desktop/Walnut.entitlements, which
# notarization requires. Knobs (the release workflow, .github/workflows/mac-app.yml,
# sets them all):
#   WALNUT_APP_VERSION            CFBundleShortVersionString (default: package.json)
#   WALNUT_APP_EDITION            swift (the default) or chromium: which of a release's two apps
#                                 (scripts/mac-editions.mjs). The app on Electron (desktop/electron)
#                                 is Walnut-Chromium-<arch>.dmg, never the name without it
#   WALNUT_APP_UPDATE_FEED        where the app checks for its updates (default: the GitHub releases)
#   WALNUT_SIGN_IDENTITY          the identity to use, instead of searching
#   WALNUT_SIGN_KEYCHAIN          the keychain that holds it
#   WALNUT_REQUIRE_DEVELOPER_ID=1 fail rather than fall back to ad-hoc
#   WALNUT_NOTARY_KEY, WALNUT_NOTARY_KEY_ID, WALNUT_NOTARY_ISSUER
#                                 an App Store Connect API key (.p8 path, key id,
#                                 issuer id): notarize and staple the app, then
#                                 the DMG
#   WALNUT_APP_HALF               unsigned or signed: one half of the build (unset: both, one after the
#                                 other). `unsigned` installs, compiles and packages, and stops at an app
#                                 nobody signed; `signed` takes that app and runs no package manager and
#                                 no bundler. A release puts its certificate on the Mac between the two,
#                                 so no third-party build code runs beside it
#   WALNUT_APP_RUNTIME, WALNUT_APP_RUNTIME_SUMS
#                                 a release's walnut-<version>-darwin-<arch>.gz (the
#                                 compiled Walnut, scripts/release-files.mjs) and its
#                                 SHA256SUMS: the app carries the file, so its first
#                                 launch installs with no network
#                                 (scripts/desktop-carry-release.mjs), and the DMG
#                                 is Walnut-<arch>.dmg. Without them it is Walnut.dmg
#                                 and its first launch downloads the release's.

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
APP_NAME="Walnut"
APP_BUNDLE="$SCRIPT_DIR/$APP_NAME.app"
CONTENTS="$APP_BUNDLE/Contents"
MACOS="$CONTENTS/MacOS"
RESOURCES="$CONTENTS/Resources"
# Icon ships in the repo's web assets (source-controlled — no build required).
ICON_SRC="$SCRIPT_DIR/../web/public/walnut-icon.png"
EDITION="${WALNUT_APP_EDITION:-swift}"
case "$EDITION" in
    swift) DMG_NAME="$APP_NAME" ;;
    chromium) DMG_NAME="$APP_NAME-Chromium" ;;
    *) echo "No edition is called '$EDITION' (swift or chromium)" >&2; exit 1 ;;
esac
HALF="${WALNUT_APP_HALF:-}"
case "$HALF" in
    '' | unsigned | signed) ;;
    *) echo "No half of the build is called '$HALF' (unsigned or signed)" >&2; exit 1 ;;
esac
# What the first half leaves for the second: each edition its own, so both can wait here.
UNSIGNED="$SCRIPT_DIR/.unsigned-$EDITION"
# A switch for one's own Mac (build.sh). Here only the edition decides, which also names the file.
unset WALNUT_APP_REPLACES
DMG_OUT="$SCRIPT_DIR/$DMG_NAME.dmg"
ENTITLEMENTS="$SCRIPT_DIR/Walnut.entitlements"
# The carried file's own: what its JavaScript engine needs under the hardened runtime.
FILE_ENTITLEMENTS="$SCRIPT_DIR/walnut-file.entitlements"
# A bundle version is numbers and dots only: a nightly's "-nightly.…" goes.
APP_VERSION="${WALNUT_APP_VERSION:-$(sed -n 's/^  "version": *"\([^"]*\)".*/\1/p' "$SCRIPT_DIR/../package.json" | sed -n 1p)}"
APP_VERSION="${APP_VERSION%%-*}"
case "$APP_VERSION" in
    '' | *[!0-9.]*) echo "Not a version: '$APP_VERSION'" >&2; exit 1 ;;
esac

UPDATE_FEED="${WALNUT_APP_UPDATE_FEED:-https://github.com/EvanZhang008/open-walnut/releases}"
rm -rf "$APP_BUNDLE" "$DMG_OUT"
[ "$HALF" = signed ] || rm -rf "$UNSIGNED"

# The app on Chromium (desktop/electron). Electron has one app per architecture: the carried release's,
# else this Mac's. From the signing on, both editions are built the same way.
FINISH=""
source "$SCRIPT_DIR/electron/make-app.sh"
if [ "$EDITION" = chromium ]; then
    case "${WALNUT_APP_RUNTIME:-$(uname -m)}" in *darwin-arm64* | arm64) ELECTRON_ARCH=arm64 ;; *) ELECTRON_ARCH=x64 ;; esac
    ENTITLEMENTS="$SCRIPT_DIR/electron/launcher.entitlements"
    electron_finish "$ELECTRON_ARCH"
fi
if [ "$HALF" = signed ]; then
    [ -d "$UNSIGNED/$APP_NAME.app" ] || { echo "No unsigned app to sign: run this with WALNUT_APP_HALF=unsigned first." >&2; exit 1; }
    mv "$UNSIGNED/$APP_NAME.app" "$APP_BUNDLE"
elif [ "$EDITION" = chromium ]; then
    echo "=== Building $APP_NAME.app on Electron ($ELECTRON_ARCH) ==="
    WALNUT_APP_VERSION="$APP_VERSION" WALNUT_APP_UPDATE_FEED="$UPDATE_FEED" electron_app "$APP_BUNDLE" "$ELECTRON_ARCH"
else
echo "=== Building $APP_NAME.app (Universal Binary) ==="
mkdir -p "$MACOS" "$RESOURCES"

# Compile for both architectures and create a universal binary
SOURCES=(
    "$SCRIPT_DIR/main.swift" "$SCRIPT_DIR/DesktopDiagnostics.swift" "$SCRIPT_DIR/GlobalDictation.swift" "$SCRIPT_DIR/DictationHUD.swift" "$SCRIPT_DIR/DictationPillView.swift" "$SCRIPT_DIR/DictationGuard.swift" "$SCRIPT_DIR/DictationShortcut.swift" "$SCRIPT_DIR/DictationBridge.swift" "$SCRIPT_DIR/QuickBarPanel.swift" "$SCRIPT_DIR/NoticeCardView.swift" \
    "$SCRIPT_DIR/WebContentPolicy.swift" "$SCRIPT_DIR/WebContentHolds.swift" "$SCRIPT_DIR/WebContentWatchdog.swift" "$SCRIPT_DIR/WebContentProcess.swift" "$SCRIPT_DIR/QuietKeyWindow.swift" "$SCRIPT_DIR/LinkPolicy.swift" \
    "$SCRIPT_DIR/SessionHost.swift" "$SCRIPT_DIR/CalendarBridge.swift" "$SCRIPT_DIR/ReaderBridge.swift" "$SCRIPT_DIR/ClaudeSignInBridge.swift" \
    "$SCRIPT_DIR/BundledRuntime.swift" "$SCRIPT_DIR/AppBuiltCheckout.swift" "$SCRIPT_DIR/AppUpdateMachine.swift" "$SCRIPT_DIR/AppUpdater.swift" "$SCRIPT_DIR/AppUpdateCheck.swift" \
    "$SCRIPT_DIR/AppUpdateBridge.swift" "$SCRIPT_DIR/NotificationBridge.swift" "$SCRIPT_DIR/DesktopUpdateBridge.swift" "$SCRIPT_DIR/AppLink.swift" "$SCRIPT_DIR/CommandLineTool.swift" \
    "$SCRIPT_DIR/../src/data/walnut-calendar.swift" "$SCRIPT_DIR/../src/data/walnut-reader.swift" "$SCRIPT_DIR/WalnutIntents.swift" "$SCRIPT_DIR/WordsBack.swift" "$SCRIPT_DIR/WordsBackDecisions.swift"
)
FRAMEWORKS=(-framework Cocoa -framework WebKit -framework AVFoundation -framework Carbon -framework EventKit -framework Security -framework UserNotifications -Xlinker -weak_framework -Xlinker AppIntents)
# The Spotlight and Shortcuts actions are listed from the arm64 compile's constants (app-intents.sh);
# the list describes Swift types, the same for both architectures.
source "$SCRIPT_DIR/app-intents.sh"
INTENTS_OBJ="$(mktemp -d "${TMPDIR:-/tmp}/walnut-intents.XXXXXX")"
INTENTS_FLAGS=()
while IFS= read -r flag; do INTENTS_FLAGS+=("$flag"); done < <(app_intents_swift_flags "$INTENTS_OBJ")

echo "Compiling for arm64..."
swiftc -O -o "$MACOS/${APP_NAME}_arm64" "${SOURCES[@]}" -D WALNUT_APP "${INTENTS_FLAGS[@]}" \
    "${FRAMEWORKS[@]}" -target arm64-apple-macos12.0

echo "Compiling for x86_64..."
swiftc -O -o "$MACOS/${APP_NAME}_x86_64" "${SOURCES[@]}" -D WALNUT_APP -module-name "$WALNUT_MODULE" \
    "${FRAMEWORKS[@]}" -target x86_64-apple-macos12.0

app_intents_metadata "$APP_BUNDLE" "$MACOS/${APP_NAME}_arm64" "$INTENTS_OBJ" arm64-apple-macos12.0 com.local.walnut-desktop "${SOURCES[@]}"
# A release built where the processor exists ships its actions or stops: a warning alone let every
# release go out without them.
if [ ! -d "$RESOURCES/Metadata.appintents" ] && xcrun --find appintentsmetadataprocessor >/dev/null 2>&1; then
    echo "The Spotlight actions were not listed; see $INTENTS_OBJ/metadata.log" >&2
    exit 1
fi

echo "Creating universal binary..."
lipo -create "$MACOS/${APP_NAME}_arm64" "$MACOS/${APP_NAME}_x86_64" \
    -output "$MACOS/$APP_NAME"
rm "$MACOS/${APP_NAME}_arm64" "$MACOS/${APP_NAME}_x86_64"

lipo -archs "$MACOS/$APP_NAME"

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
    <!-- Where the app looks for its own updates (AppUpdater.swift): a GitHub
         releases page; a local build (build.sh) has none and never updates. -->
    <key>WalnutUpdateFeed</key>
    <string>@UPDATE_FEED@</string>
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
    <string>12.0</string>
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
sed -i '' "s/@APP_VERSION@/$APP_VERSION/g" "$CONTENTS/Info.plist"
sed -i '' "s#@UPDATE_FEED@#$UPDATE_FEED#g" "$CONTENTS/Info.plist"

# Create .icns from the PNG icon — first rounding it into the macOS Big Sur
# icon shape (824pt squircle on a transparent 1024 canvas), so it sits in the
# Dock like every other app instead of a full-bleed square.
if [ -f "$ICON_SRC" ]; then
    echo "Creating app icon..."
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
fi
# The pages of its Safari extension, bundled before anything is signed (package-mac.mjs does it for the other app).
bash "$SCRIPT_DIR/build-safari-extension.sh" --pages "$UNSIGNED/safari-pages"
fi

# Before anything is signed: this app is the edition its file will be named for.
check_edition() { "${WALNUT_BUN:-bun}" "$SCRIPT_DIR/../scripts/check-mac-edition.mjs" "$@" --version "$APP_VERSION"; }
check_edition --app "$APP_BUNDLE" --edition "$EDITION"
if [ "$HALF" = unsigned ]; then
    mkdir -p "$UNSIGNED"
    mv "$APP_BUNDLE" "$UNSIGNED/$APP_NAME.app"
    echo "=== The unsigned app is ready ($EDITION): WALNUT_APP_HALF=signed goes on from here ==="
    exit 0
fi

# Sign with a Developer ID Application identity when one exists, falling back
# to ad-hoc. macOS ties permission grants (microphone TCC) to the signing
# identity, so a real one keeps grants across updates.
# DISTRIBUTABLE build: only "Developer ID Application" is acceptable — never an
# "Apple Development" cert. A Development cert buys other users nothing (it is
# not a Gatekeeper-trusted distribution identity), and it is an active hazard:
# it expires yearly, and an expired/revoked identity makes the app refuse to
# launch on EVERY user's machine behind a misleading "can't use this version of
# the application" alert. Ad-hoc never expires, so it is the safer fallback.
# A REVOKED certificate is still checked for below (sign, then assess).
# (`|| true`: grep exits 1 on no-match, which set -euo pipefail would fatal.)
KEYCHAIN_ARGS=()
[ -n "${WALNUT_SIGN_KEYCHAIN:-}" ] && KEYCHAIN_ARGS=(--keychain "$WALNUT_SIGN_KEYCHAIN")
if [ -n "${WALNUT_SIGN_IDENTITY:-}" ]; then
    CANDIDATES="$WALNUT_SIGN_IDENTITY"
else
    CANDIDATES=$(security find-identity -v -p codesigning ${WALNUT_SIGN_KEYCHAIN:+"$WALNUT_SIGN_KEYCHAIN"} 2>/dev/null \
        | { grep -o '"Developer ID Application[^"]*"' || true; } | tr -d '"')
fi

# The app on Chromium holds programs of its own: built and signed before the app, once per identity.
FINISHED_WITH=""
finish_parts() {
    [ -n "$FINISH" ] && [ "$FINISHED_WITH" != "$1" ] || return 0
    WALNUT_SIGN_IDENTITY="$1" WALNUT_SIGN_TIMESTAMP=1 bash "$FINISH" "$APP_BUNDLE" || return 1
    FINISHED_WITH="$1"
}
# The hardened runtime and a secure timestamp: notarization takes nothing less.
sign_app() {
    finish_parts "$1" || return 1
    codesign --force --options runtime --timestamp --entitlements "$ENTITLEMENTS" \
        "${KEYCHAIN_ARGS[@]+"${KEYCHAIN_ARGS[@]}"}" --sign "$1" "$APP_BUNDLE"
}

SIGNED_WITH=""
while IFS= read -r ID; do
    [ -n "$ID" ] || continue
    if ! sign_app "$ID"; then
        echo "  Skipping identity (codesign failed): $ID"
        continue
    fi
    # Only CERTIFICATE TRUST failures (CSSMERR_*: revoked, expired) make an app
    # unlaunchable. "rejected (Unnotarized Developer ID)" is expected until it
    # is notarized below.
    ASSESS=$(spctl -a -vv "$APP_BUNDLE" 2>&1 || true)
    case "$ASSESS" in
        *CSSMERR*)
            echo "  Skipping unusable identity: $ID ($ASSESS)" ;;
        *)
            SIGNED_WITH="$ID"
            echo "Code signing with: $ID"
            break ;;
    esac
done <<< "$CANDIDATES"

if [ -z "$SIGNED_WITH" ]; then
    if [ "${WALNUT_REQUIRE_DEVELOPER_ID:-}" = 1 ]; then
        echo "No usable Developer ID Application identity, and WALNUT_REQUIRE_DEVELOPER_ID=1." >&2
        exit 1
    fi
    echo "No Developer ID Application certificate — ad-hoc signing."
    echo "  Recipients will hit Gatekeeper on first open (right-click → Open, or"
    echo "  xattr -dr com.apple.quarantine Walnut.app). This is expected and safe;"
    echo "  an Apple Development cert is deliberately NOT used here (see above)."
    finish_parts -
    codesign --force --sign - "$APP_BUNDLE"
fi

# The release it installs, inside it: one app, and one DMG, per Mac architecture.
# Carried once the identity is known: a Developer ID build signs the carried file
# with it (notarization looks at every binary in the app), and the app is then
# signed again over what it now carries.
if [ -n "${WALNUT_APP_RUNTIME:-}" ]; then
    CARRY_SIGN=()
    [ -n "$SIGNED_WITH" ] && CARRY_SIGN=(--sign "$SIGNED_WITH" ${WALNUT_SIGN_KEYCHAIN:+--keychain "$WALNUT_SIGN_KEYCHAIN"} --entitlements "$FILE_ENTITLEMENTS")
    CARRIED=$("${WALNUT_BUN:-bun}" "$SCRIPT_DIR/../scripts/desktop-carry-release.mjs" --app "$APP_BUNDLE" \
        --file "$WALNUT_APP_RUNTIME" --sums "${WALNUT_APP_RUNTIME_SUMS:?WALNUT_APP_RUNTIME_SUMS must name the SHA256SUMS of that release}" \
        "${CARRY_SIGN[@]+"${CARRY_SIGN[@]}"}")
    CARRIED_ARCH="${CARRIED%% *}"
    CARRIED_VERSION="${CARRIED#* }"
    if [ "$CARRIED_VERSION" != "$APP_VERSION" ]; then
        echo "Walnut.app $APP_VERSION would carry Walnut $CARRIED_VERSION" >&2
        exit 1
    fi
    DMG_OUT="$SCRIPT_DIR/$DMG_NAME-$CARRIED_ARCH.dmg"
    rm -f "$DMG_OUT"
    echo "Carries: $(basename "$WALNUT_APP_RUNTIME") ($(du -h "$WALNUT_APP_RUNTIME" | cut -f1))"
    if [ -n "$SIGNED_WITH" ]; then sign_app "$SIGNED_WITH"; else codesign --force --sign - "$APP_BUNDLE"; fi
fi

# Both Demo copies must be embedded and signed before the parent is notarized.
STANDALONE_DEMO="$SCRIPT_DIR/Walnut Demo.app"
WALNUT_DEMO_UNIVERSAL=1 WALNUT_SIGN_IDENTITY="${SIGNED_WITH:--}" bash "$SCRIPT_DIR/build-demo.sh" "$APP_BUNDLE" "$STANDALONE_DEMO"
WALNUT_DEMO_UNIVERSAL=1 WALNUT_SIGN_IDENTITY="${SIGNED_WITH:--}" bash "$SCRIPT_DIR/build-demo.sh" "$APP_BUNDLE" "$CONTENTS/Helpers/Walnut Demo.app" --uses-parent-release
# The Walnut extension for Safari, signed before the parent is notarized like the Demo copies.
# finish-mac.sh may have put it in already.
compgen -G "$CONTENTS/PlugIns/*Safari*.appex" > /dev/null || \
WALNUT_SAFARI_EXTENSION_DIR="$UNSIGNED/safari-pages" WALNUT_SAFARI_UNIVERSAL=1 WALNUT_SIGN_TIMESTAMP=1 WALNUT_SIGN_IDENTITY="${SIGNED_WITH:--}" bash "$SCRIPT_DIR/build-safari-extension.sh" "$APP_BUNDLE"
if [ -n "$SIGNED_WITH" ]; then sign_app "$SIGNED_WITH"; else codesign --force --sign - "$APP_BUNDLE"; fi
codesign --verify --deep --strict --verbose=2 "$APP_BUNDLE"

# notarize <file>: submit, wait, fail unless accepted; staple <file>: retried (desktop/notarize.sh).
source "$SCRIPT_DIR/notarize.sh"
NOTARIZE=""
if [ -n "${WALNUT_NOTARY_KEY:-}" ]; then
    [ -n "$SIGNED_WITH" ] || { echo "Notarization needs a Developer ID signature." >&2; exit 1; }
    NOTARIZE=1
    echo ""
    echo "=== Notarizing $APP_NAME.app ==="
    APP_ZIP="$SCRIPT_DIR/.notarize-$APP_NAME.zip"
    rm -f "$APP_ZIP"
    ditto -c -k --keepParent "$APP_BUNDLE" "$APP_ZIP"
    notarize "$APP_ZIP"
    rm -f "$APP_ZIP"
    # The ticket goes into the app too, so a copy dragged out of the DMG opens offline.
    staple "$APP_BUNDLE"
fi

# Stapling the standalone Demo leaves the notarized parent unchanged.
if [ -n "$NOTARIZE" ]; then
    echo ""
    echo "=== Notarizing Walnut Demo.app ==="
    DEMO_ZIP="$SCRIPT_DIR/.notarize-demo.zip"
    rm -f "$DEMO_ZIP"
    ditto -c -k --keepParent "$STANDALONE_DEMO" "$DEMO_ZIP"
    notarize "$DEMO_ZIP"
    rm -f "$DEMO_ZIP"
    staple "$STANDALONE_DEMO"
fi

echo ""
echo "=== Creating DMG ==="
# Create a DMG with the app and a symlink to /Applications
DMG_TEMP="$SCRIPT_DIR/dmg_staging"
rm -rf "$DMG_TEMP"
mkdir -p "$DMG_TEMP"
# ditto keeps the signature, the stapled ticket and every attribute as they are.
ditto "$APP_BUNDLE" "$DMG_TEMP/$APP_NAME.app"
ditto "$STANDALONE_DEMO" "$DMG_TEMP/Walnut Demo.app"
ln -s /Applications "$DMG_TEMP/Applications"

# make_dmg: a sized, retried hdiutil create (desktop/make-dmg.sh).
source "$SCRIPT_DIR/make-dmg.sh"
make_dmg "$APP_NAME" "$DMG_TEMP" "$DMG_OUT"

rm -rf "$DMG_TEMP" "$UNSIGNED"
check_edition --dmg "$DMG_OUT"

if [ -n "$SIGNED_WITH" ]; then
    codesign --force --timestamp "${KEYCHAIN_ARGS[@]+"${KEYCHAIN_ARGS[@]}"}" --sign "$SIGNED_WITH" "$DMG_OUT"
fi
if [ -n "$NOTARIZE" ]; then
    echo ""
    echo "=== Notarizing $(basename "$DMG_OUT") ==="
    notarize "$DMG_OUT"
    staple "$DMG_OUT"
    # What Gatekeeper decides for a DMG a browser downloaded.
    spctl -a -vv -t open --context context:primary-signature "$DMG_OUT"
fi

echo ""
echo "=== Done! ==="
echo ""
echo "Distributable: $DMG_OUT"
echo "Size: $(du -h "$DMG_OUT" | cut -f1)"
echo "Version: $APP_VERSION"
echo "Signed with: ${SIGNED_WITH:-ad-hoc}${NOTARIZE:+, notarized and stapled}"
echo ""
echo "Users open the DMG and drag Walnut.app into Applications."
