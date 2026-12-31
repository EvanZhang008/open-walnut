#!/usr/bin/env bash
# ThreadsRealServerUITests (ios-native/WalnutUITests/ThreadsRealServerUITests.swift) against its own
# server: ios-native/tests/ui/threads-real-server.ts, a real Walnut in a throwaway home with the mock
# daemon and the mock CLI, behind a proxy that can hold the phone's Acknowledge on its way.
#
#   SIM_UDID=<simulator you hold> DD=<derived data built for testing> OUT=<dir> \
#     ios-native/tests/ui/run-threads-real-ui.sh [-only-testing:WalnutUITests/ThreadsRealServerUITests/<test>]
#
# The caller holds the simulator (a lane lease, sim-batch's run.sh) and has run
# `xcodebuild build-for-testing` into DD (its Build/Products alone will do, built on another Mac too). It runs the UI test with test-without-building, writes the
# pictures to OUT/pictures, and stops the harness.
set -uo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
: "${SIM_UDID:?the simulator you hold}" "${DD:?derived data built for testing}" "${OUT:?where results go}"
PORT=38842
XCTESTRUN=$(find "$DD/Build/Products" -maxdepth 1 -name '*.xctestrun' 2>/dev/null | head -1)
[ -n "$XCTESTRUN" ] || { echo "no .xctestrun under $DD/Build/Products"; exit 1; }
mkdir -p "$OUT/harness"
rm -f "$OUT/harness/ready.json"

BUN=${BUN:-$(command -v bun || echo "$HOME/.bun/bin/bun")}
THREADS_UI_MAX_MIN=60 "$BUN" "$ROOT/ios-native/tests/ui/threads-real-server.ts" "$PORT" "$OUT/harness" > "$OUT/harness/server.log" 2>&1 &
HPID=$!
stop_harness() { kill -TERM "$HPID" 2>/dev/null; for _ in $(seq 1 40); do kill -0 "$HPID" 2>/dev/null || return 0; sleep 0.5; done; kill -KILL "$HPID" 2>/dev/null; return 0; }
trap stop_harness EXIT
trap 'exit 130' INT TERM HUP
for _ in $(seq 1 240); do [ -s "$OUT/harness/ready.json" ] && break; kill -0 "$HPID" 2>/dev/null || break; sleep 0.5; done
[ -s "$OUT/harness/ready.json" ] || { tail -40 "$OUT/harness/server.log"; echo "the Threads harness did not start"; exit 1; }
printf '\n== harness up on 127.0.0.1:%s\n' "$PORT"

# Its caller normally booted it; one that is down is booted here and shut down again at the end.
# shellcheck source=../../../scripts/lib/sim-device.sh
. "$ROOT/scripts/lib/sim-device.sh"
walnut_sim_boot "$SIM_UDID" || true

[ $# -gt 0 ] || set -- -only-testing:WalnutUITests/ThreadsRealServerUITests
rm -rf "$OUT/UI.xcresult" "$OUT/pictures"
bash "$ROOT/ios-native/tests/xcodebuild-bounded.sh" test-without-building -xctestrun "$XCTESTRUN" \
  -destination "platform=iOS Simulator,id=$SIM_UDID" -resultBundlePath "$OUT/UI.xcresult" "$@"
ui=$?
# A skip passes, and so does a result nobody could read: here every test has to have run and passed.
counts=$(/usr/bin/xcrun xcresulttool get test-results summary --path "$OUT/UI.xcresult" --compact 2>/dev/null \
  | /usr/bin/python3 -c 'import json,sys; d=json.load(sys.stdin); print(d["passedTests"], d["skippedTests"])' 2>/dev/null)
read -r passed skipped <<< "${counts:-0 unknown}"
if [ "$ui" = 0 ] && { [ "$passed" = 0 ] || [ "$skipped" != 0 ]; }; then echo "the Threads UI tests did not all run (passed $passed, skipped $skipped)"; ui=1; fi
/usr/bin/xcrun xcresulttool export attachments --path "$OUT/UI.xcresult" --output-path "$OUT/pictures" >/dev/null 2>&1
echo "ui=$ui pictures=$OUT/pictures"
exit "$ui"
