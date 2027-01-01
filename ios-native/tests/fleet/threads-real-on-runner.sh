#!/bin/bash
# The Threads walk against a real server (tests/ui/run-threads-real-ui.sh), on a GitHub macOS runner, so it waits for no Mac's
# disk or quiet hour. Run through the fleet's workflow at a commit of main:
#
#   github-run.sh <run-dir> <sha> run --video -- bash tests/fleet/threads-real-on-runner.sh [<test>...]
#
# It installs bun and the repo's packages, builds the app with its UI tests, and runs ThreadsRealServerUITests, or the tests of
# it named, on the run's simulator. The server is a throwaway with invented cards and a mock CLI. Leaves <run-dir>/out/attachments
# (the pictures), walk.log and summary.json.
set -euo pipefail
[ "${GITHUB_ACTIONS:-}" = true ] || { echo "threads-real-on-runner: for a GitHub runner only (it installs bun and packages)" >&2; exit 64; }
OUT=${FLEET_OUT:?remote-run.sh sets it} UDID=${WALNUT_SIM_UDID:?remote-run.sh sets it}
cd "$(dirname "$0")/../.."
ROOT=$(cd .. && pwd)
WORK=$(mktemp -d "${RUNNER_TEMP:-/tmp}/threads-real.XXXXXX")
mkdir -p "$OUT"

only=()
for t in "$@"; do
  [[ "$t" =~ ^test[A-Za-z0-9]+$ ]] || { echo "threads-real-on-runner: \"$t\" is no test name" >&2; exit 64; }
  only+=("-only-testing:WalnutUITests/ThreadsRealServerUITests/$t")
done

# The bun package.json names.
BUN_PACKAGE=$(python3 -c 'import json, sys; print(json.load(open(sys.argv[1]))["packageManager"])' "$ROOT/package.json")
npm install --silent --no-audit --no-fund --prefix "$WORK/bun" "$BUN_PACKAGE"
export PATH="$WORK/bun/node_modules/.bin:$PATH"
echo "threads-real-on-runner: bun $(bun --version)"
# Beside the app's build, which takes most of the run.
(cd "$ROOT" && bun install --frozen-lockfile) > "$OUT/install.log" 2>&1 &
install=$!

xcodegen generate --quiet
bash tests/xcodebuild-bounded.sh build-for-testing -project Walnut.xcodeproj -scheme Walnut \
  -destination "platform=iOS Simulator,id=$UDID" -derivedDataPath "$WORK/dd" -only-testing:WalnutUITests > "$WORK/build.log" 2>&1 \
  || { grep -E "error:" "$WORK/build.log" | sort -u | head -20; tail -20 "$WORK/build.log"; exit 1; }
echo "threads-real-on-runner: built"
wait "$install" || { tail -40 "$OUT/install.log"; exit 1; }

rc=0
SIM_UDID=$UDID DD="$WORK/dd" OUT="$WORK/run" bash tests/ui/run-threads-real-ui.sh ${only[@]+"${only[@]}"} > "$OUT/walk.log" 2>&1 || rc=$?
grep -E "Test Case .* (passed|failed)|: error: |^ui=|did not|^== " "$OUT/walk.log" || true
[ ! -d "$WORK/run/pictures" ] || mv "$WORK/run/pictures" "$OUT/attachments"
cp "$WORK/run/harness/server.log" "$OUT/threads-server.log" 2>/dev/null || true
xcrun xcresulttool get test-results summary --path "$WORK/run/UI.xcresult" --compact > "$OUT/summary.json" 2>/dev/null || true
exit "$rc"
