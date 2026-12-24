#!/bin/bash
# The Mac app on Chromium in the Swift app's place, on a CI Mac only: it starts apps. Made-up data only.
#  1. The Swift app updates to it, and the drafts it held are there, letter for letter.
#  2. A version of it that does not start gives the place back to the one before it.
#  3. Its keys, typing into another app, camera, microphone and a notice (tests/desktop/app-keys.mjs):
#     to read, never a failure: macOS may not let a CI Mac try them.
#  4. The memory of both on one page (tests/desktop/app-memory.mjs): numbers to read, never a failure.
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
update to-chromium "$SWIFT" "$CHROMIUM" --seed
update back "$CHROMIUM" "$OUT/9.0.2/Walnut.app" --back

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
exit "$failed"
