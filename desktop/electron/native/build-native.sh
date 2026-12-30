#!/bin/bash
# Builds what the app has beside Electron, on a Mac, into the app that package-mac.mjs put together:
#   build-native.sh <path to the app> <arch>
#  - Contents/Resources/{titlebar,workspace}.node: two things Electron has no call for
#  - Contents/MacOS/<name>: the launcher, in place of Electron's own small program (launcher/main.swift)
#  - Contents/Helpers/Walnut Dictation.app: dictation and sign-in (helper/main.swift)
# The Swift files are the Mac app's own (desktop/), copied beside this script by package-mac.mjs.
# Nothing is signed here; finish-mac.sh does that.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
APP="$1"
ARCH="$2"
SWIFT="$HERE/../swift"
TARGET="$ARCH-apple-macos13.0"
plist() { /usr/libexec/PlistBuddy -c "Print :$1" "$APP/Contents/Info.plist"; }

for name in titlebar workspace; do
    clang++ -O2 -fobjc-arc -bundle -undefined dynamic_lookup -mmacosx-version-min=13.0 -arch "$ARCH" \
        -I "$HERE/../include" -framework Cocoa -o "$APP/Contents/Resources/$name.node" "$HERE/$name.mm"
done

LAUNCHER=(
    "$HERE/launcher/main.swift" "$SWIFT/SessionHost.swift" "$SWIFT/CalendarBridge.swift" "$SWIFT/ReaderBridge.swift"
    "$SWIFT/DesktopUpdateBridge.swift" "$SWIFT/walnut-calendar.swift" "$SWIFT/walnut-reader.swift"
    # What the app that takes the installed one's place asks (AppCore.swift says from which file).
    "$HERE/launcher/AppCore.swift" "$HERE/helper/HelperLine.swift" "$HERE/helper/HelperLogger.swift"
    "$SWIFT/BundledRuntime.swift" "$SWIFT/AppBuiltCheckout.swift" "$SWIFT/CommandLineTool.swift"
    "$SWIFT/AppUpdateMachine.swift" "$SWIFT/AppUpdater.swift" "$SWIFT/AppUpdateCheck.swift" "$SWIFT/DesktopDiagnostics.swift"
)
swiftc -O -module-name WalnutLauncher -D WALNUT_APP -D WALNUT_ELECTRON -target "$TARGET" "${LAUNCHER[@]}" \
    -o "$APP/Contents/MacOS/$(plist CFBundleExecutable)"

HELPER_APP="$APP/Contents/Helpers/Walnut Dictation.app"
rm -rf "$HELPER_APP"
mkdir -p "$HELPER_APP/Contents/MacOS"
sed -e "s/@ID@/$(plist CFBundleIdentifier).dictation/" -e "s/@VERSION@/$(plist CFBundleShortVersionString)/" \
    "$HERE/helper/Info.plist" > "$HELPER_APP/Contents/Info.plist"
HELPER=(
    "$HERE/helper/main.swift" "$HERE/helper/HelperLine.swift" "$HERE/helper/HelperLogger.swift"
    "$SWIFT/GlobalDictation.swift" "$SWIFT/DictationHUD.swift" "$SWIFT/DictationPillView.swift" "$SWIFT/DictationGuard.swift"
    "$SWIFT/DictationShortcut.swift" "$SWIFT/NoticeCardView.swift" "$SWIFT/ClaudeSignInBridge.swift"
)
swiftc -O -module-name WalnutDictation -D WALNUT_ELECTRON -target "$TARGET" "${HELPER[@]}" \
    -o "$HELPER_APP/Contents/MacOS/Walnut Dictation"
