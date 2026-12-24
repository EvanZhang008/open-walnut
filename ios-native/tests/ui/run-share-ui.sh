#!/usr/bin/env bash
# ShareExtensionUITests (ios-native/WalnutUITests/ShareExtensionUITests.swift) against its own
# isolated server: ios-native/tests/ui/share-server.ts, a real Walnut in a throwaway home with
# the mock daemon and the mock CLI, behind a proxy that records each share and stands in for
# the speech engine (nothing listens or speaks on this Mac).
#
#   SIM_UDID=<simulator you hold> DD=<derived data built for testing> OUT=<dir> \
#     ios-native/tests/ui/run-share-ui.sh
#
# The caller holds the simulator (a lane lease, sim-batch's run.sh) and has run
# `xcodebuild build-for-testing` into DD. It adds two pictures to the simulator's Photos, runs
# the share unit tests and the UI test with test-without-building, and stops the harness.
set -uo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
: "${SIM_UDID:?the simulator you hold}" "${DD:?derived data built for testing}" "${OUT:?where results go}"
PORT=38841
mkdir -p "$OUT/harness" "$OUT/media"
say() { printf '\n== %s\n' "$*"; }

BUN=${BUN:-$(command -v bun || echo "$HOME/.bun/bin/bun")}
SHARE_UI_MAX_MIN=40 "$BUN" "$ROOT/ios-native/tests/ui/share-server.ts" "$PORT" "$OUT/harness" > "$OUT/harness/server.log" 2>&1 &
HPID=$!
stop_harness() { kill -TERM "$HPID" 2>/dev/null; for _ in $(seq 1 40); do kill -0 "$HPID" 2>/dev/null || return 0; sleep 0.5; done; kill -KILL "$HPID" 2>/dev/null; return 0; }
trap stop_harness EXIT INT TERM HUP
for _ in $(seq 1 240); do [ -s "$OUT/harness/ready.json" ] && break; kill -0 "$HPID" 2>/dev/null || break; sleep 0.5; done
[ -s "$OUT/harness/ready.json" ] || { tail -40 "$OUT/harness/server.log"; echo "the share harness did not start"; exit 1; }
say "harness up on 127.0.0.1:$PORT"

# Two pictures in Photos: a landscape and a plain sky, from macOS's own wallpapers.
for name in Sonoma "Radial Sky Blue"; do
  src="/System/Library/Desktop Pictures/$name.heic"
  [ -f "$src" ] && sips -s format jpeg -Z 2400 "$src" --out "$OUT/media/${name// /-}.jpg" >/dev/null 2>&1
done
# Its caller normally booted it; one that is down is booted here and shut down again at the end.
# shellcheck source=../../../scripts/lib/sim-device.sh
. "$ROOT/scripts/lib/sim-device.sh"
walnut_sim_boot "$SIM_UDID" || true
ls "$OUT"/media/*.jpg >/dev/null 2>&1 && xcrun simctl addmedia "$SIM_UDID" "$OUT"/media/*.jpg

cd "$ROOT/ios-native" || exit 1
XCBB="$ROOT/ios-native/tests/xcodebuild-bounded.sh"
X() { bash "$XCBB" test-without-building -project Walnut.xcodeproj -scheme Walnut -destination "platform=iOS Simulator,id=$SIM_UDID" -derivedDataPath "$DD" "$@"; }
X -resultBundlePath "$OUT/Unit.xcresult" -only-testing:WalnutTests/ShareExtensionTests ${SHARE_UNIT_EXTRA:-}
u=$?
# The UI test drives Photos, an app the OS launched, so it runs only with
# WALNUT_UITEST_ALLOW_SPRINGBOARD_LAUNCH=1 (UITestLaunchRatchetTests). This run is the case that
# opt-in is for: the simulator is paired to the throwaway harness above. An exported variable never
# reaches the test runner (run-ui-tests.sh), so it goes into a copy of the .xctestrun, beside the
# original (its paths are relative to its folder), checked there and removed after.
XCTESTRUN=$(ls -t "$DD"/Build/Products/*.xctestrun 2>/dev/null | grep -v share-optin | head -1)
[ -n "$XCTESTRUN" ] || { echo "no .xctestrun under $DD/Build/Products"; exit 1; }
SHARE_RUN="$(dirname "$XCTESTRUN")/Walnut-share-optin.xctestrun"
/usr/bin/python3 - "$XCTESTRUN" "$SHARE_RUN" <<'PY' || { echo "could not write $SHARE_RUN"; exit 1; }
import plistlib, sys
src, dst = sys.argv[1:3]
with open(src, 'rb') as f: doc = plistlib.load(f)
targets = [t for c in doc.get('TestConfigurations', []) for t in c.get('TestTargets', [])
           if 'UITest' in t.get('BlueprintName', '')]
# xctestrun v1 (the format older Xcodes, GitHub's runners included, write): one top-level dict per target.
if not targets:
    targets = [t for name, t in doc.items() if isinstance(t, dict) and 'UITest' in name]
for t in targets:
    for key in ('EnvironmentVariables', 'TestingEnvironmentVariables'):
        env = dict(t.get(key) or {}); env['WALNUT_UITEST_ALLOW_SPRINGBOARD_LAUNCH'] = '1'; t[key] = env
if not targets: raise SystemExit("no UI test target in " + src)
with open(dst, 'wb') as f: plistlib.dump(doc, f)
PY
# Captured, not piped: under pipefail `plutil | grep -q` reads a match as a miss when grep quits
# before plutil's last write (SIGPIPE).
[[ "$(/usr/bin/plutil -p "$SHARE_RUN")" == *WALNUT_UITEST_ALLOW_SPRINGBOARD_LAUNCH* ]] \
  || { rm -f "$SHARE_RUN"; echo "the opt-in did not reach $SHARE_RUN: the share UI test would skip and look fine"; exit 1; }
bash "$XCBB" test-without-building -xctestrun "$SHARE_RUN" \
  -destination "platform=iOS Simulator,id=$SIM_UDID" -resultBundlePath "$OUT/UI.xcresult" \
  -only-testing:WalnutUITests/ShareExtensionUITests
i=$?
rm -f "$SHARE_RUN"
# A skip passes: a run where the share test skipped (no harness, no opt-in) is a failure here.
skipped=$(/usr/bin/xcrun xcresulttool get test-results summary --path "$OUT/UI.xcresult" --compact 2>/dev/null \
  | /usr/bin/python3 -c 'import json,sys; print(json.load(sys.stdin).get("skippedTests", 0))' 2>/dev/null)
if [ "$i" = 0 ] && [ "${skipped:-0}" != 0 ]; then echo "the share UI test skipped ($skipped)"; i=1; fi
cp "$OUT/harness/share-server.jsonl" "$OUT/share-server.jsonl" 2>/dev/null
echo "unit=$u ui=$i"
[ $u = 0 ] && [ $i = 0 ]
