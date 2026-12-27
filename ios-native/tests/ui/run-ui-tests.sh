#!/usr/bin/env bash
# Run the XCUITest layer (WalnutUITests) on a simulator, with the pairing the
# paired tests need actually reaching the test runner.
#
# WHY THIS SCRIPT EXISTS, in one paragraph. The paired UI tests read
# `WALNUT_UITEST_SERVER` / `WALNUT_UITEST_TOKEN` from
# `ProcessInfo.processInfo.environment` and XCTSkip when they are absent. That is
# the right policy — a machine with no paired server is not a regression — but
# for a long time nothing could satisfy it, so the tests skipped on every machine
# forever, which is indistinguishable from having deleted them. The reason is
# narrow and easy to get wrong: **xcodebuild does not pass the invoking shell's
# environment to the XCUITest runner process.** `export WALNUT_UITEST_SERVER=…`
# then `xcodebuild test` skips, every time. The runner only ever sees variables
# that are written into the `.xctestrun` file's `EnvironmentVariables`.
#
# `TEST_RUNNER_<NAME>=…` is the documented way to get one there, and this script
# does pass it — but do not TRUST it. Measured on Xcode 26 / iOS 26.0, on a clean
# derived-data tree, with the setting given to `build-for-testing` (the step that
# generates the file): the variable did NOT appear in the .xctestrun, and the run
# skipped. xcodebuild echoes `Build settings from command line: TEST_RUNNER_… =`
# back at you either way, which is exactly how this got mis-reported as working
# more than once. It is also a silent no-op when handed to a `test` action whose
# products are already up to date.
#
# So the script treats it as a hint, not a mechanism: pass it, then GREP the
# .xctestrun with plutil, and write the variables in directly when they are not
# there. The grep is the load-bearing part — it is what stops this recipe from
# rotting back into "everything skipped and nobody noticed".
#
# Usage:
#   ios-native/tests/ui/run-ui-tests.sh                      # whole WalnutUITests target
#   ios-native/tests/ui/run-ui-tests.sh -only-testing:WalnutUITests/VoiceQuickActionUITests
#   WALNUT_UITEST_SERVER=https://my.server WALNUT_UITEST_TOKEN=abc \
#     ios-native/tests/ui/run-ui-tests.sh -only-testing:WalnutUITests/BoardRingTapUITests
#
# Environment:
#   WALNUT_UITEST_SERVER  server the app is paired to. Default: a DEAD PORT (see below).
#   WALNUT_UITEST_TOKEN   device token. Default: a throwaway string.
#   WALNUT_UITEST_ROW_ID  throwaway task id the board tap test may toggle done.
#   WALNUT_UITEST_ROW_QUERY
#                         search text that narrows the board to that one row.
#                         Both are injected below for the same reason as the rest:
#                         an XCUITest runner never sees your shell's exports.
#   WALNUT_UITEST_ALLOW_SPRINGBOARD_LAUNCH=1
#                         opt into the one test SpringBoard cold-launches (see
#                         below). Default unset. Exporting it alone is NOT enough —
#                         like the two above it only reaches the runner through the
#                         .xctestrun, which is why this script injects it.
#   WALNUT_UITEST_UDID    the simulator to run on (inbox-items and private-tasks runs:
#                         must match WALNUT_UITEST_GATE_UDID). Else WALNUT_SIM_UDID,
#                         else one lent by WALNUT_SIM_QUEUE_SCRIPT on SIM_LANE (b or
#                         c; lane a is the machine owner's own and is never lent)
#                         (scripts/lib/sim-device.sh). With none it refuses: it
#                         never takes whichever simulator happens to be booted.
#   WALNUT_SIM_QUEUE_NAME  the name this run uses with the queue, for the lease and
#                         for the may/taken admission alike. Default: inbox-items.
#   WALNUT_UITEST_GATE_UDID  simulator reserved for isolated UI verification.
#   WALNUT_HEAVY_SLOT_SCRIPT  machine-wide heavy-command admission script.
#   WALNUT_UITEST_ISOLATED=1  confirms the loopback fixture, never a paired live server.
#   WALNUT_UITEST_DD      derived data path. Default: /tmp/walnut-uitest-dd.
#   WALNUT_UITEST_BUILD_ONLY=1  build for testing into WALNUT_UITEST_DD and stop: no test
#                         run (CI's ios-build job, which builds once for every UI shard).
#   WALNUT_UITEST_PREBUILT=1  run the build already in WALNUT_UITEST_DD, never building
#                         (a CI shard, with the run's build unpacked there); this run's server
#                         and token are written into its .xctestrun, whatever it was built with.
#   WALNUT_UITEST_LEASE_HELD=1  the caller already holds the simulator alone (the fleet's
#                         remote-run.sh: its own lock, or a queue lease), so no lane lock is
#                         taken here.
#
# The default server is deliberately a dead port, and it touches nobody's data.
# Pairing only has to be SHAPED right for the app to leave SetupView: a transport
# error is inconclusive to ConnectionStore, so the app stays paired and simply
# reads as offline. Measured on that default: all 3 VoiceQuickActionUITests pass
# (they assert UI facts — tab bar, tab switch, mic open, which callback delivered
# the shortcut — and already accept the offline caption). BoardRingTapUITests' three
# geometry tests measure a fixture board of their own; its tap test needs
# `WALNUT_UITEST_ROW_ID` for a throwaway task the run owns — it refuses to complete
# somebody's real task.
set -uo pipefail

IOS="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
# Every build and test run goes through the bounded xcodebuild (nice, -jobs 4 at most, one simulator).
XCBB="$IOS/tests/xcodebuild-bounded.sh"
PROJ="$IOS/Walnut.xcodeproj"
BUNDLE=dev.openwalnut.ios
DD="${WALNUT_UITEST_DD:-/tmp/walnut-uitest-dd}"
SERVER="${WALNUT_UITEST_SERVER:-http://127.0.0.1:59999}"
# Deliberately no default: this one must be opted into per run.
ALLOW_SPRINGBOARD="${WALNUT_UITEST_ALLOW_SPRINGBOARD_LAUNCH:-}"
# Also opt-in only: the tap test toggles a task DONE, so it must never guess a row.
ROW_ID="${WALNUT_UITEST_ROW_ID:-}"
ROW_QUERY="${WALNUT_UITEST_ROW_QUERY:-}"
TOKEN="${WALNUT_UITEST_TOKEN:-ui-test-offline}"
# Default to the whole target. Assigned before any `"${ONLY[@]}"` expansion so
# this stays safe on macOS's stock bash 3.2, where expanding an empty array under
# `set -u` is an error.
if [ "$#" -gt 0 ]; then ONLY=("$@"); else ONLY=(-only-testing:WalnutUITests); fi

say() { printf '\n== %s\n' "$*"; }
die() { printf '\n!! %s\n' "$*" >&2; exit 1; }
# The .xctestrun names $1. Captured, not piped: under pipefail `plutil | grep -q` reads a match
# as a miss when grep quits before plutil's last write (SIGPIPE).
xctestrun_has() { [[ "$(/usr/bin/plutil -p "$XCTESTRUN")" == *"$1"* ]]; }
[ "${WALNUT_UITEST_BUILD_ONLY:-}" = 1 ] && [ "${WALNUT_UITEST_PREBUILT:-}" = 1 ] \
  && die "WALNUT_UITEST_BUILD_ONLY and WALNUT_UITEST_PREBUILT ask for opposite runs: set one"

# The simulator (scripts/lib/sim-device.sh): WALNUT_UITEST_UDID, else WALNUT_SIM_UDID,
# else a lease from WALNUT_SIM_QUEUE_SCRIPT on SIM_LANE, else a refusal. One queue name
# for the lease and for the admission below.
WALNUT_SIM_QUEUE_NAME="${WALNUT_SIM_QUEUE_NAME:-inbox-items}"
# shellcheck source=../../../scripts/lib/sim-device.sh
. "$IOS/../scripts/lib/sim-device.sh"
# shellcheck source=machine-gate-wait.sh
. "$(dirname "${BASH_SOURCE[0]}")/machine-gate-wait.sh"
GATE_RUN=no
if [ "${WALNUT_UITEST_INBOX_ITEMS:-}" = 1 ] || [ "${WALNUT_UITEST_PRIVATE_TASKS:-}" = 1 ] || [ "${WALNUT_UITEST_TEAM_UNLINK:-}" = 1 ]; then GATE_RUN=yes; fi
check_gate_device() {
  [ "$(walnut_sim_upper "$1")" = "$(walnut_sim_upper "${WALNUT_UITEST_GATE_UDID:-}")" ] \
    || die "simulator must match explicit WALNUT_UITEST_GATE_UDID"
}

# Everything that can refuse this run is checked BEFORE it queues for the machine's
# heavy-command slot, so a misconfigured run is refused at once, not after the wait.
walnut_sim_check "${WALNUT_UITEST_UDID:-}" || exit 2
if [ "$WALNUT_SIM_FROM" = queue ]; then
  case "$SIM_LANE" in b|c) ;; *) die "SIM_LANE must be b or c for a simulator lent by the queue" ;; esac
else
  case "${SIM_LANE:-a}" in a|b) ;; *) die "SIM_LANE must be a or b" ;; esac
fi
if [ "$GATE_RUN" = yes ]; then
  [[ "${WALNUT_UITEST_GATE_UDID:-}" =~ $WALNUT_SIM_UDID_RE ]] || die "WALNUT_UITEST_GATE_UDID must be a simulator UDID"
  [ "$WALNUT_SIM_FROM" = queue ] || check_gate_device "$WALNUT_SIM_DEVICE"
  [ "${WALNUT_UITEST_ISOLATED:-}" = 1 ] || die "only an isolated fixture server is allowed"
  [ -z "$ALLOW_SPRINGBOARD" ] || die "SpringBoard launch is not allowed on the gate runner"
  python3 - "$SERVER" <<'PY' || die "server must be an isolated loopback port, never production"
import sys, urllib.parse
u = urllib.parse.urlparse(sys.argv[1])
assert u.scheme == 'http' and u.hostname in ('127.0.0.1', 'localhost')
assert u.port and u.port not in (3456, 3457)
PY
fi
command -v xcodegen >/dev/null || die "xcodegen not on PATH"

# Then re-run inside the heavy-command slot, and only there take the simulator. No
# lease crosses the exec: the exec would drop its release trap, and the re-run is a
# new process. The lease's holder pid is the process that runs the tests, and its
# own EXIT trap gives it back.
SLOT="${WALNUT_HEAVY_SLOT_SCRIPT:-}"
run_heavy() {
  if [ -n "$SLOT" ] && [ "${WALNUT_UITEST_HEAVY_HELD:-}" != 1 ]; then bash "$SLOT" "$@"; else "$@"; fi
}
if [ -n "$SLOT" ] && [ "${WALNUT_UITEST_HEAVY_HELD:-}" != 1 ]; then
  exec bash "$SLOT" env WALNUT_UITEST_HEAVY_HELD=1 bash "${BASH_SOURCE[0]}" "$@"
fi
walnut_sim_resolve "${WALNUT_UITEST_UDID:-}" || exit 2
UDID="$WALNUT_SIM_DEVICE"
[ "$GATE_RUN" = yes ] && check_gate_device "$UDID"
say "simulator $UDID (from $WALNUT_SIM_FROM)"
if [ "$SERVER" = "http://127.0.0.1:59999" ]; then
  say "pairing at the OFFLINE DEFAULT ($SERVER): enough for the voice/warm-delivery tests; pass WALNUT_UITEST_SERVER for anything needing real board content"
else
  say "pairing at $SERVER"
fi

# One simulator is an EXCLUSIVE resource, so hold a lease for the whole run. Two
# concurrent runs are not slow, they are wrong: they install the same bundle id
# on the same device, so one gets `Simulator device failed to launch`, the other
# restarts its test host mid-suite and silently orphans cases, and every pass and
# fail either one prints is garbage. `xcodegen generate` also rewrites the shared
# Walnut.xcodeproj, so even the build step races. Same reasoning as the
# machine-wide Playwright gate (tests/e2e/browser/pw-gate.ts).
#
# A simulator the queue lent IS that lease (the queue's acquire took the lane's
# lock under this pid), so the run takes no second one: it would find its own lease
# busy and wait on itself. A simulator named explicitly takes the lane lock here.
#
# Queuing here is correct behaviour, not a hang. A lease whose holder is gone is
# reclaimed. TERM is trapped alongside EXIT because a bare `trap … EXIT` does NOT
# run when a supervisor kills this script on a timeout, which leaks the lease and
# blocks the machine for everyone.
if [ "$WALNUT_SIM_FROM" = queue ]; then
  say "simulator lease held (lane $SIM_LANE, from the queue)"
elif [ "${WALNUT_UITEST_LEASE_HELD:-}" = 1 ]; then
  say "simulator held by the caller (WALNUT_UITEST_LEASE_HELD=1)"
else
# The lane locks live in /tmp, where the machine's queue keeps them; a queue under test
# keeps them in SIM_QUEUE_DIR, and WALNUT_SIM_LOCK_DIR (test-only) points them anywhere.
LOCK_DIR="${WALNUT_SIM_LOCK_DIR:-${SIM_QUEUE_DIR:-/tmp}}"
case "${SIM_LANE:-a}" in
  a) LOCK="$LOCK_DIR/walnut-ios-sim.lock" ;;
  b) LOCK="$LOCK_DIR/walnut-ios-sim-b.lock" ;;
  *) die "SIM_LANE must be a or b" ;;
esac
# Release only a lease this process actually owns. A queuing run that gets killed
# must not drop the ACTIVE holder's lease, which would unleash the exact
# concurrency the lease exists to prevent.
release_lease() { [ "$(cat "$LOCK/pid" 2>/dev/null || true)" = "$$" ] && rm -rf "$LOCK"; return 0; }
took=no
for attempt in $(seq 1 240); do
  if [ -n "${WALNUT_SIM_QUEUE_SCRIPT:-}" ] && ! bash "$WALNUT_SIM_QUEUE_SCRIPT" may "$WALNUT_SIM_QUEUE_NAME"; then
    sleep 15; continue
  fi
  if mkdir "$LOCK" 2>/dev/null; then
    echo "$$" > "$LOCK/pid"
    trap release_lease EXIT INT TERM HUP
    if [ -n "${WALNUT_SIM_QUEUE_SCRIPT:-}" ]; then bash "$WALNUT_SIM_QUEUE_SCRIPT" taken "$WALNUT_SIM_QUEUE_NAME"; fi
    took=yes; break
  fi
  holder=$(cat "$LOCK/pid" 2>/dev/null || true)
  if [ -n "$holder" ] && ! kill -0 "$holder" 2>/dev/null; then
    say "reclaiming $LOCK from dead pid $holder"; rm -rf "$LOCK"; continue
  fi
  [ "$attempt" = 1 ] && say "another simulator run holds $LOCK (pid ${holder:-?}) — queuing, this is not a hang"
  sleep 15
done
[ "$took" = yes ] || die "could not take $LOCK after 60 min (holder pid $(cat "$LOCK/pid" 2>/dev/null || echo '?'))"
say "simulator lease held"
fi

( cd "$IOS" && xcodegen generate >/dev/null ) || die "xcodegen generate failed"

# 1. Generate the .xctestrun WITH the runner env baked in. This is the step that
#    has to carry TEST_RUNNER_*; a later `test` action cannot add them.
if [ "${WALNUT_UITEST_PREBUILT:-}" = 1 ]; then
say "build-for-testing skipped: WALNUT_UITEST_PREBUILT=1 runs the build already in $DD"
else
say "build-for-testing → $DD"
# WALNUT_UITEST_ALLOW_SPRINGBOARD_LAUNCH=1 opts into the one test whose launch comes
# from SpringBoard and therefore CANNOT be pinned to $SERVER — it runs against
# whatever server the SIMULATOR is paired to. Set it only on an unpaired or
# throwaway-paired simulator; check with
#   plutil -p "$(xcrun simctl get_app_container <udid> dev.openwalnut.ios data)"/Library/Preferences/dev.openwalnut.ios.plist
# and confirm `walnut.serverUrl` is absent or points somewhere disposable.
#
# It is injected into the .xctestrun below, NOT merely exported: exporting it does
# exactly nothing, which cost one run to discover even with this file's own warning
# already written down.
# A full-width build beside a booting simulator took a 14-core Mac to load 165 (2026-12-02):
# xcodebuild runs through tests/xcodebuild-bounded.sh, which also holds -jobs at 4 or under.
BUILD_JOBS=${WALNUT_UITEST_JOBS:-$(n=$(sysctl -n hw.ncpu 2>/dev/null || echo 4); echo $(( n > 3 ? n / 2 : 1 )))}
uitest_machine_gate "$UDID" "the build"
run_heavy bash "$XCBB" build-for-testing \
  -project "$PROJ" -scheme Walnut \
  -destination "platform=iOS Simulator,id=$UDID" \
  -derivedDataPath "$DD" -quiet -jobs "$BUILD_JOBS" \
  -parallel-testing-enabled NO -maximum-concurrent-test-simulator-destinations 1 \
  "TEST_RUNNER_WALNUT_UITEST_SERVER=$SERVER" \
  "TEST_RUNNER_WALNUT_UITEST_TOKEN=$TOKEN" \
  || die "build-for-testing failed"
fi

# 2. An explicit -derivedDataPath is also what makes the NEXT line safe: several
#    Walnut-* DerivedData trees exist on a machine that builds from more than one
#    checkout, and picking one with `find | head -1` silently tests a stale app.
XCTESTRUN=$(ls -t "$DD"/Build/Products/*.xctestrun 2>/dev/null | head -1)
[ -n "$XCTESTRUN" ] || die "no .xctestrun under $DD/Build/Products"
say "xctestrun $XCTESTRUN"
if [ "${WALNUT_UITEST_BUILD_ONLY:-}" = 1 ]; then
  say "built only (WALNUT_UITEST_BUILD_ONLY=1): no test run"
  exit 0
fi

# 3. PROVE the variable landed rather than trusting that it did. This check is the
#    whole reason the recipe can't rot back into "it skipped and nobody knew why".
# The opt-in flag has no TEST_RUNNER_ path at all, so when it is requested the
# injector must run even if the server variables did arrive on their own.
if [ -n "$ALLOW_SPRINGBOARD" ] || [ -n "$ROW_ID" ] || [ -n "$ROW_QUERY" ] \
  || [ "${WALNUT_UITEST_INBOX_ITEMS:-}" = 1 ] \
  || [ "${WALNUT_UITEST_PRIVATE_TASKS:-}" = 1 ] \
  || [ "${WALNUT_UITEST_TEAM_UNLINK:-}" = 1 ] \
  || [ "${WALNUT_UITEST_REAL_SERVER:-}" = 1 ] \
  || [ "${WALNUT_UITEST_MAY_ERASE_APP_DATA:-}" = 1 ] \
  || [ -n "${WALNUT_UITEST_LETTER_VIDEO:-}" ] || [ -n "${WALNUT_UITEST_VIDEO_MARKS:-}" ] \
  || [ "${WALNUT_UITEST_PREBUILT:-}" = 1 ] \
  || ! xctestrun_has WALNUT_UITEST_SERVER; then
  say "injecting runner environment into the .xctestrun directly"
  # A python whose plistlib loads. A Homebrew python can be built against a newer
  # libexpat than the system's, and then pyexpat does not load (2026-11-03 on a fleet
  # Mac: "Symbol not found: _XML_SetAllocTrackerActivationThreshold"); Xcode's python,
  # which this run needs anyway, always has it.
  PLIST_PY=""
  for py in python3 /usr/bin/python3; do "$py" -c 'import plistlib' >/dev/null 2>&1 && { PLIST_PY=$py; break; }; done
  [ -n "$PLIST_PY" ] || die "no python3 here can load plistlib (tried python3 and /usr/bin/python3)"
  "$PLIST_PY" - "$XCTESTRUN" "$SERVER" "$TOKEN" "$ALLOW_SPRINGBOARD" "$ROW_ID" "$ROW_QUERY" <<'PY' || die "xctestrun injection failed"
import os, plistlib, sys
path, server, token, allow_springboard, row_id, row_query = sys.argv[1:7]
with open(path, 'rb') as f: doc = plistlib.load(f)
def inject(target):
    for key in ('EnvironmentVariables', 'TestingEnvironmentVariables'):
        env = dict(target.get(key) or {})
        env['WALNUT_UITEST_SERVER'] = server
        env['WALNUT_UITEST_TOKEN'] = token
        if os.environ.get('WALNUT_UITEST_INBOX_ITEMS') == '1':
            env['WALNUT_UITEST_INBOX_ITEMS'] = '1'
        # The private tasks walk: its opt-in and the fixture's three task ids. The team unlink
        # walk: its opt-in and the fixture's team. Talk against a real paired server
        # (TalkRealServerUITests): its opt-in.
        for name in ('WALNUT_UITEST_PRIVATE_TASKS', 'WALNUT_UITEST_SYNCED_TASK', 'WALNUT_UITEST_KEPT_TASK', 'WALNUT_UITEST_HELD_TASK',
                     'WALNUT_UITEST_TEAM_UNLINK', 'WALNUT_UITEST_TEAM_LEADER', 'WALNUT_UITEST_TEAM_FIRST',
                     'WALNUT_UITEST_TEAM_SECOND', 'WALNUT_UITEST_TEAM_OWN', 'WALNUT_UITEST_TEAM_CONTROL',
                     'WALNUT_UITEST_REAL_SERVER', 'WALNUT_UITEST_LETTER_VIDEO', 'WALNUT_UITEST_VIDEO_MARKS',
                     'WALNUT_UITEST_MAY_ERASE_APP_DATA'):
            if os.environ.get(name):
                env[name] = os.environ[name]
        # Absent, not empty: the test reads presence, and an empty string would
        # opt a caller in who never asked.
        for name, value in (
            ('WALNUT_UITEST_ALLOW_SPRINGBOARD_LAUNCH', allow_springboard),
            ('WALNUT_UITEST_ROW_ID', row_id),
            ('WALNUT_UITEST_ROW_QUERY', row_query),
        ):
            if value:
                env[name] = value
            else:
                env.pop(name, None)
        target[key] = env
n = 0
for cfg in doc.get('TestConfigurations', []):
    for target in cfg.get('TestTargets', []):
        if 'UITest' in target.get('BlueprintName', ''):
            inject(target); n += 1
if not n:  # xctestrun v1: top-level target dict
    for name, target in doc.items():
        if isinstance(target, dict) and 'UITest' in name:
            inject(target); n += 1
with open(path, 'wb') as f: plistlib.dump(doc, f)
print(f"injected into {n} UI test target(s)")
if n == 0: raise SystemExit("found no UI test target to inject into")
PY
  xctestrun_has WALNUT_UITEST_SERVER \
    || die "injection did not take — the runner will skip"
fi
say "verified: the runner will see WALNUT_UITEST_SERVER"
if [ -n "$ALLOW_SPRINGBOARD" ]; then
  xctestrun_has WALNUT_UITEST_ALLOW_SPRINGBOARD_LAUNCH \
    || die "WALNUT_UITEST_ALLOW_SPRINGBOARD_LAUNCH did not reach the .xctestrun — the SpringBoard test would skip and look fine"
  say "verified: SpringBoard cold launch is OPTED IN (simulator must be unpaired or throwaway-paired)"
fi
for pair in "WALNUT_UITEST_ROW_ID:$ROW_ID" "WALNUT_UITEST_ROW_QUERY:$ROW_QUERY"; do
  name=${pair%%:*}; value=${pair#*:}
  [ -n "$value" ] || continue
  xctestrun_has "$name" \
    || die "$name did not reach the .xctestrun — the board tap test would skip and look fine"
  say "verified: the runner will see $name"
done

# 4. Microphone, for the voice tests. A denied mic reads as "the shortcut is
#    broken", which is the wrong diagnosis for a permission nobody granted.
uitest_machine_gate "$UDID" "the boot"
walnut_sim_boot "$UDID"
xcrun simctl privacy "$UDID" grant microphone "$BUNDLE" >/dev/null 2>&1 \
  && say "microphone granted to $BUNDLE" \
  || say "could not grant microphone (install the app once, then re-run)"

say "test-without-building ${ONLY[*]}"
RESULT_ARGS=()
if [ -n "${WALNUT_UITEST_RESULT_BUNDLE:-}" ]; then
  RESULT_ARGS=(-resultBundlePath "$WALNUT_UITEST_RESULT_BUNDLE")
fi
uitest_fresh_sim_settle "$UDID"
uitest_machine_gate "$UDID" "the test run"
run_heavy bash "$XCBB" test-without-building \
  -xctestrun "$XCTESTRUN" \
  ${RESULT_ARGS[@]+"${RESULT_ARGS[@]}"} \
  -parallel-testing-enabled NO -maximum-concurrent-test-simulator-destinations 1 \
  -destination "platform=iOS Simulator,id=$UDID" \
  "${ONLY[@]}"
rc=$?
say "xcodebuild rc=$rc"
exit $rc
