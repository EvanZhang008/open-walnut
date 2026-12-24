#!/bin/bash
# The TestFlight build's compile half, on a GitHub macOS runner, so it waits for no Mac's disk: an
# archive of the app with no signature, for the owner's Mac to sign and upload. The certificates and
# the App Store Connect key never leave that Mac. Run through the fleet's workflow at a commit of main:
#
#   github-run.sh <run-dir> <sha> run --runner xcode-27 -- bash tests/fleet/archive-unsigned.sh <build number>
#
# Leaves <run-dir>/out/unsigned-archive.tgz: Walnut.xcarchive, archive.json (the commit, the build
# number, the Xcode) and entitlements/<bundle>.entitlements (the ones each bundle asks for, as written
# in the sources: an archive with no signature carries none). Like all a public repo's runs leave, it
# is anyone's to download: it holds what these public sources build, nothing else.
# When the archive itself fails, <run-dir>/out/archive-failed.txt holds the compiler's errors instead.
set -euo pipefail
BUILD=${1:-}
[[ "$BUILD" =~ ^[1-9][0-9]*$ ]] || { echo "archive-unsigned: the build number must be digits, got \"$BUILD\"" >&2; exit 64; }
[ "${GITHUB_ACTIONS:-}" = true ] || { echo "archive-unsigned: for a GitHub runner only (it changes project.yml)" >&2; exit 64; }
OUT=${FLEET_OUT:?remote-run.sh sets it}
cd "$(dirname "$0")/../.."
WORK=$(mktemp -d "${RUNNER_TEMP:-/tmp}/archive.XXXXXX")

# Walnut Connect's real library: a device Release build refuses the stub (native/walnut-connect/build-apple.sh, which
# finds the runner's Homebrew rustup).
rustup target add aarch64-apple-ios
sed -i '' -E "s/(CFBundleVersion: )\"[0-9]+\"/\1\"$BUILD\"/" project.yml
[ "$(grep -cE 'CFBundleVersion:' project.yml)" = "$(grep -c "CFBundleVersion: \"$BUILD\"" project.yml)" ] \
  || { echo "archive-unsigned: could not set every CFBundleVersion to $BUILD" >&2; exit 1; }
xcodegen generate --quiet
echo "archive-unsigned: archiving build $BUILD with $(xcodebuild -version | tr '\n' ' ')"
bash tests/xcodebuild-bounded.sh archive -project Walnut.xcodeproj -scheme Walnut \
  -destination 'generic/platform=iOS' -archivePath "$WORK/Walnut.xcarchive" \
  CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO CODE_SIGN_IDENTITY= > "$WORK/archive.log" 2>&1 \
  || {
    # Its own file, so the owner's Mac tells "these sources do not compile" from a runner's own trouble
    # (a time limit, a missing tool), which leaves no compiler error.
    mkdir -p "$OUT"
    { grep -E 'error:' "$WORK/archive.log" || true; } | sort -u | head -20 > "$OUT/archive-failed.txt"
    [ -s "$OUT/archive-failed.txt" ] || rm -f "$OUT/archive-failed.txt"
    echo "archive-unsigned: ARCHIVE FAILED:"; cat "$OUT/archive-failed.txt" 2>/dev/null || true; tail -20 "$WORK/archive.log"; exit 1; }

mkdir -p "$WORK/entitlements" "$OUT"
grep -oE 'CODE_SIGN_ENTITLEMENTS: .+' project.yml | cut -d' ' -f2- | while IFS= read -r f; do cp "$f" "$WORK/entitlements/"; done
APP="$WORK/Walnut.xcarchive/Products/Applications/Walnut.app"
[ -d "$APP" ] || { echo "archive-unsigned: the archive holds no Walnut.app" >&2; exit 1; }
SHA=$(git rev-parse HEAD) XCODE=$(xcodebuild -version | tr '\n' ' ') BUILD=$BUILD python3 -c '
import json, os
print(json.dumps({"sha": os.environ["SHA"], "build": int(os.environ["BUILD"]), "xcode": os.environ["XCODE"].strip()}))' > "$WORK/archive.json"
tar czf "$OUT/unsigned-archive.tgz" -C "$WORK" Walnut.xcarchive entitlements archive.json
echo "archive-unsigned: $(cat "$WORK/archive.json"), $(du -h "$OUT/unsigned-archive.tgz" | cut -f1 | tr -d ' ')"
