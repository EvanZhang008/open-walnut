#!/bin/bash
# The two Mac apps of a release, on a CI Mac only: it starts apps. Made-up data only.
#  1. An old Swift app updates to the new Swift one, changes to the one on Chromium in Settings (the drafts
#     it held are there, letter for letter), and goes back in Settings.
#  2. The same change, and back by the app menu while the page is a dead one.
#     Both ways back bring along made-up words typed there that the server never got (a draft over 64 KB).
#  3. An app on Chromium that does not start gives the place back: after a change to the Swift app, after
#     an update to the version before it.
#  4. Its keys, typing into another app, camera, microphone and a notice (tests/desktop/app-keys.mjs):
#     to read, never a failure: macOS may not let a CI Mac try them.
#  5. The memory of both on one page (tests/desktop/app-memory.mjs): numbers to read, never a failure.
# Sunday's nightly runs 4 and 5 (UTC), every other night 1 to 3: all of them do not fit the job's 45 minutes (it took
# 44 with fewer of 1 to 3, and with all of them it was ended at 45, 2026-12-31).
set -euo pipefail
if [ "${GITHUB_ACTIONS:-}" != true ]; then
    echo "test-desktop-electron: runs on a CI Mac only, never on a Mac a person uses"
    exit 1
fi
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="$(cd "$(mktemp -d "${RUNNER_TEMP:-/tmp}/walnut-electron.XXXXXX")" && pwd -P)"
trap 'rm -rf "$OUT"' EXIT
cd "$ROOT"
say() { echo "== $* ($(date -u +%T)Z)"; }

# An app takes only an update that meets its own signature's requirement (AppUpdater.swift). An ad-hoc one asks for
# its own hash, unless it is signed with another: here, the test copy's id. (No certificate made for the test:
# macOS 26 on a CI Mac refuses to have one trusted.)
ID=dev.openwalnut.replace-check
export WALNUT_SIGN_IDENTITY=-
sign() { codesign --force --sign - -r="designated => identifier \"$ID\"" --entitlements "$2" "$1" && codesign --verify --deep --strict "$1"; }

say "the Swift app, as a test copy"
WALNUT_APP_VERSION=1.0 bash desktop/build.sh
SWIFT="$OUT/swift/Walnut.app"
mkdir -p "$OUT/swift"
mv desktop/Walnut.app "$SWIFT"
rm -rf "$SWIFT/Contents/PlugIns" "$SWIFT/Contents/Resources/Metadata.appintents"
/usr/libexec/PlistBuddy -c "Set :CFBundleIdentifier $ID" -c 'Add :LSUIElement bool true' "$SWIFT/Contents/Info.plist"
sign "$SWIFT" desktop/Walnut.entitlements
# The same app as the Swift file of two later releases.
swift_copy() {
    mkdir -p "$OUT/swift-$1"
    ditto "$SWIFT" "$OUT/swift-$1/Walnut.app"
    /usr/libexec/PlistBuddy -c "Set :CFBundleShortVersionString $1" "$OUT/swift-$1/Walnut.app/Contents/Info.plist"
    sign "$OUT/swift-$1/Walnut.app" desktop/Walnut.entitlements
}
swift_copy 9.0.1
swift_copy 9.0.2

say "the app on Chromium: 9.0.1, and 9.0.2, which does not start"
export WALNUT_APP_REPLACES=1
ARCH=x64; [ "$(uname -m)" != arm64 ] || ARCH=arm64
(cd desktop/electron && bun install --frozen-lockfile)
for version in 9.0.1 9.0.2; do
    (
        cd desktop/electron
        export WALNUT_APP_BUNDLE_ID="$ID" WALNUT_APP_VERSION="$version"
        bun build.mjs
        # It ends at an error before its first window.
        [ "$version" = 9.0.1 ] || echo 'throw new Error("made to fail")' >> out/main.js
        bun package-mac.mjs "$ARCH"
        mv "dist/Walnut-darwin-$ARCH" "$OUT/$version"
    )
    bash "$OUT/$version/finish/finish-mac.sh" "$OUT/$version/Walnut.app"
    sign "$OUT/$version/Walnut.app" desktop/electron/launcher.entitlements
done
CHROMIUM="$OUT/9.0.1/Walnut.app"

say "the server the apps start"
[ -f dist/web/static/index.html ] || bun run web:build
SOURCE="$OUT/source"
mkdir "$SOURCE"
cp -cR dist "$SOURCE/dist"
cp package.json "$SOURCE/"
ln -s "$ROOT/node_modules" "$SOURCE/node_modules"

failed=0
update() {
    local name="$1" old="$2" new="$3"
    shift 3
    say "$name"
    bun scripts/desktop-update-e2e.mjs --old "$old" --new "$new" --source "$SOURCE" --work "$OUT/$name" --keep "$@" || {
        failed=1
        tail -n 40 "$OUT/$name"/app-*.log "$OUT/$name/home/Library/Caches/Walnut/Updates/apply-update.log" "$OUT/$name/home/Library/Application Support/Walnut/desktop.log" || true
    }
    rm -rf "$OUT/$name"
}
if [ "$(date -u +%u)" != 7 ]; then
    NEW_SWIFT="$OUT/swift-9.0.1/Walnut.app"
    update change-and-back "$SWIFT" "$NEW_SWIFT" --change "$CHROMIUM" --seed
    update back-by-menu "$NEW_SWIFT" "$NEW_SWIFT" --change "$CHROMIUM" --by-menu
    update change-fails "$OUT/swift-9.0.2/Walnut.app" "$OUT/swift-9.0.2/Walnut.app" --change "$OUT/9.0.2/Walnut.app" --back
    update update-fails "$CHROMIUM" "$OUT/9.0.2/Walnut.app" --back
    exit "$failed"
fi

say "keys, typing, camera, microphone, a notice"
# Its entry point has to be in a file named main.swift.
mkdir "$OUT/keys-src" && cp tests/desktop/app-keys.swift "$OUT/keys-src/main.swift"
swiftc -O "$ROOT/desktop/QuietKeyWindow.swift" "$OUT/keys-src/main.swift" -o "$OUT/app-keys"
bun tests/desktop/app-keys.mjs --app "$CHROMIUM" --keys "$OUT/app-keys" --work "$OUT/keys" || echo "not all of it was right, or could be tried"

say "memory of both on one page"
swiftc -O tests/desktop/app-memory.swift -o "$OUT/app-memory"
bun tests/desktop/app-memory.mjs --swift "$SWIFT" --chromium "$CHROMIUM" --meter "$OUT/app-memory" --work "$OUT/memory" || {
    echo "the memory of the two was not measured"
    tail -n 30 "$OUT"/memory/*/app.log || true
}
