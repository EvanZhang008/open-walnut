#!/bin/bash
# The Mac app on Chromium in the Swift app's place, on a CI Mac only: it starts apps, trusts a certificate
# it makes for itself and turns desktop/electron/src/flavor.json on in this checkout. Made-up data only.
#  1. The Swift app updates to it, and the drafts it held are there, letter for letter.
#  2. A version of it that does not start gives the place back to the one before it.
#  3. The memory of both on one page (tests/desktop/app-memory.mjs): numbers to read, never a failure.
set -euo pipefail
if [ "${GITHUB_ACTIONS:-}" != true ]; then
    echo "test-desktop-electron: runs on a CI Mac only, never on a Mac a person uses"
    exit 1
fi
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="$(cd "$(mktemp -d "${RUNNER_TEMP:-/tmp}/walnut-electron.XXXXXX")" && pwd -P)"
FLAVOR="$ROOT/desktop/electron/src/flavor.json"
cp "$FLAVOR" "$OUT/flavor.json"
KEYCHAIN="$OUT/test.keychain-db"
cleanup() {
    cp "$OUT/flavor.json" "$FLAVOR"
    security delete-keychain "$KEYCHAIN" 2>/dev/null || true
    rm -rf "$OUT"
}
trap cleanup EXIT
cd "$ROOT"
say() { echo "== $* ($(date -u +%T)Z)"; }

say "a certificate of this run's own: an app takes only an update signed as it is itself"
NAME="Walnut CI test"
export WALNUT_SIGN_IDENTITY="$NAME" WALNUT_SIGN_NO_TEAM=1
cat > "$OUT/cert.cnf" <<EOF
[req]
distinguished_name = dn
x509_extensions = ext
prompt = no
[dn]
CN = $NAME
[ext]
basicConstraints = critical,CA:false
keyUsage = critical,digitalSignature
extendedKeyUsage = critical,codeSigning
EOF
/usr/bin/openssl req -x509 -newkey rsa:2048 -nodes -days 2 -config "$OUT/cert.cnf" -keyout "$OUT/key.pem" -out "$OUT/cert.pem" 2>/dev/null
/usr/bin/openssl pkcs12 -export -inkey "$OUT/key.pem" -in "$OUT/cert.pem" -out "$OUT/cert.p12" -passout pass:test
security create-keychain -p test "$KEYCHAIN"
security set-keychain-settings "$KEYCHAIN"
security unlock-keychain -p test "$KEYCHAIN"
security import "$OUT/cert.p12" -k "$KEYCHAIN" -P test -T /usr/bin/codesign > /dev/null
security set-key-partition-list -S apple-tool:,apple: -s -k test "$KEYCHAIN" > /dev/null
KEYCHAINS=()
while IFS= read -r k; do KEYCHAINS+=("$k"); done < <(security list-keychains -d user | sed -e 's/^ *"//' -e 's/"$//')
security list-keychains -d user -s "$KEYCHAIN" ${KEYCHAINS[@]+"${KEYCHAINS[@]}"}
sudo security authorizationdb write com.apple.trust-settings.admin allow
# Trusted where it already is: a second copy, in the System keychain, would make the name ambiguous to codesign.
sudo security add-trusted-cert -d -r trustRoot -p codeSign -k "$KEYCHAIN" "$OUT/cert.pem"
[ "$(security find-identity -v -p codesigning | tee /dev/stderr | grep -cF "\"$NAME\"")" = 1 ]

say "the Swift app, as a test copy"
ID=dev.openwalnut.replace-check
WALNUT_APP_VERSION=1.0 bash desktop/build.sh
SWIFT="$OUT/swift/Walnut.app"
mkdir -p "$OUT/swift"
mv desktop/Walnut.app "$SWIFT"
rm -rf "$SWIFT/Contents/PlugIns" "$SWIFT/Contents/Resources/Metadata.appintents"
/usr/libexec/PlistBuddy -c "Set :CFBundleIdentifier $ID" -c 'Add :LSUIElement bool true' "$SWIFT/Contents/Info.plist"
for helper in "$SWIFT/Contents/Helpers"/*.app; do codesign --force --sign "$NAME" "$helper"; done
codesign --force --entitlements desktop/Walnut.entitlements --sign "$NAME" "$SWIFT"
codesign --verify --deep --strict "$SWIFT"

say "the app on Chromium: 9.0.1, and 9.0.2, which does not start"
sed -i '' 's/"replacesInstalledApp": *false/"replacesInstalledApp": true/' "$FLAVOR"
grep -q '"replacesInstalledApp": true' "$FLAVOR"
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

say "memory of both on one page"
swiftc -O tests/desktop/app-memory.swift -o "$OUT/app-memory"
bun tests/desktop/app-memory.mjs --swift "$SWIFT" --chromium "$CHROMIUM" --meter "$OUT/app-memory" --work "$OUT/memory" || {
    echo "the memory of the two was not measured"
    tail -n 30 "$OUT"/memory/*/app.log || true
}
exit "$failed"
