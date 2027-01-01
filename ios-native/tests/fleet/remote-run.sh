#!/bin/bash
# The Mac half of scripts/ios-fleet-test.sh: build and test the iOS app on THIS Mac for a
# task that runs on another host. The caller sends the sources (src.tgz, unpacked into
# <run-dir>/src), runs this through host_exec, and fetches <run-dir>/out.tgz back.
#
#   remote-run.sh <run-dir> <unit|ui|build|run> [--video] [--keep-xcresult] [--stub] [--min-idle P] [--max-load N] [--look] [--udid U] [--runner] [-- ARGS...]
#   remote-run.sh --can-start [--min-idle P] [--max-load N] [--look] [--queue-name NAME]
#
# --can-start asks only whether a run would start on this Mac now: it goes through the same
# refusals a run meets before it builds (the tools, a hold or the night, load, memory, free CPU,
# Simulator open, a deploy, a call, disk room, another fleet run, and the lent lane's queue, asked
# with its read-only `peek` under NAME), takes nothing (no queue place, lock or lease) and prints one last line,
# `CAN_START ready` (exit 0) or `CAN_START <busy|missing|failed|no-room> <why>` (the exit a run
# would give). Pass the --min-idle and --max-load your runs pass (ios-fleet-test.sh: 25 and 2, the
# defaults). It takes about 5 to 15 s (own-load's samples, a 5 s idle sample, pmset, the queue's
# gate). A trigger that waits for a Mac asks this, never a copy of part of it
# (mac-free-check.sh): a check that reads only load and memory can fire again and again while each
# run it starts is refused busy by a deploy, the lane's queue or memory.
#   unit   xcodebuild test -only-testing:WalnutTests ARGS
#   ui     tests/ui/run-ui-tests.sh ARGS (the pairing-aware XCUITest runner); with --stub, paired
#          to tests/ui/mid-turn-stub-server.mjs (tests/ui/with-ui-stub.sh, its log out/stub.log);
#          with --video it builds first and records only the tests
#   build  xcodebuild build-for-testing ARGS
#   run    ARGS is a command, run in ios-native with WALNUT_SIM_UDID and FLEET_OUT (the run's out/) set
#
# --look: the run checks how the app works and looks, never its speed. Once nobody touched this Mac for
# 10 minutes its load line is 6 per CPU (84 on 14), here and in the lent queue, which ends the run when
# the person is back or in a call; it is then sent away busy, its place asked for again at the next try.
# --runner: this is a CI runner nobody sits at (.github/workflows/ios-fleet.yml), so none of the
# refusals below that keep a person's Mac theirs apply (a hold, the night, audio, load, memory, a
# call, a deploy, Simulator open); it waits until xcodebuild sees the simulator it booted
# (tests/wait-sim-visible.sh), as CI's own iOS job does.
#
# The Mac may be someone else's computer in use, so the run stays out of their way:
#   - it refuses to start (exit 75, "BUSY") while the load per CPU is over --max-load (default 2,
#     the load watchdog's line), memory is tight, or under --min-idle percent of the CPU is idle
#     (default 25, over 5 seconds; an extra condition, never instead of the load), a call is on (mac-share.sh), or another fleet run holds this Mac's test
#     simulator;
#   - xcodebuild runs through tests/xcodebuild-bounded.sh: utility QoS, nice 10, at most 4
#     compile jobs and one simulator, so the person's own apps keep the machine;
#   - the simulator boots headless (simctl, never Simulator.app), so no window opens
#     and nothing takes focus;
#   - it drives only the simulator it made for itself here, "Walnut Fleet Test", by the
#     UDID it wrote down when it made it (never a lookup by name or by state), the one
#     --udid names, or the one the Mac's owner lends from their simulator queue
#     (~/.config/walnut/fleet.env, see mac-share.sh), in which case it makes none; a WALNUT_SIM_UDID their login shell exports is ignored, and their
#     WALNUT_SIM_PROTECTED_UDIDS is honoured (scripts/lib/sim-device.sh); it shuts down
#     only a simulator it started, also when the run is killed (a watchdog outside the
#     run's process group does it), and it refuses while Simulator is open;
#   - its build products live in this task's directory, never in their DerivedData.
# Exit: the test command's own status, 75 busy, 69 a tool is missing, 70 no disk room. A part the
# disk floor stopped while it ran (scripts/lib/disk-floor.sh) exits 75 as well, with state "failed"
# and a `remote-run: STOPPED FOR DISK OR MEMORY: <why>` line: a caller reads the state, never the code alone.
# The last line of output is `FLEET_RESULT {json}` for the caller to read.
set -uo pipefail

CAN_START=0; QUEUE_NAME=can-start
if [ "${1:-}" = --can-start ]; then CAN_START=1; RUN_DIR=""; MODE=can-start; shift
else RUN_DIR=${1:?run dir}; MODE=${2:?mode}; shift 2
fi
VIDEO=0; KEEP_XCRESULT=0; STUB=0; MIN_IDLE=25; MAX_LOAD=2; ASKED_UDID=""; AUDIO_WHY=""; RUNNER=0; FLEET_LOOK=0; FLEET_LOOK_AWAY=0
while [ $# -gt 0 ]; do
  case $1 in
    --video) VIDEO=1 ;;
    --runner) RUNNER=1 ;;
    --udid) ASKED_UDID=$2; shift ;;
    --keep-xcresult) KEEP_XCRESULT=1 ;;
    --stub) STUB=1 ;;
    --max-load) MAX_LOAD=$2; shift ;;
    --look) FLEET_LOOK=1 ;;
    --min-idle) MIN_IDLE=$2; shift ;;
    --audio) AUDIO_WHY=$2; shift ;;
    --queue-name) QUEUE_NAME=$2; shift ;;
    --) shift; break ;;
    *) echo "remote-run: unknown option $1" >&2; exit 64 ;;
  esac
  shift
done
# First in a GitHub run's arguments: the smallest phone there is, for how a page looks on one. A Mac keeps its own simulator.
SMALL=0; if [ "${1:-}" = +small-phone ]; then shift; [ "$RUNNER" = 0 ] || SMALL=1; fi; export SMALL
case $MIN_IDLE in ''|*[!0-9]*) echo "remote-run: --min-idle takes a whole percent" >&2; exit 64 ;; esac

# The login shell host_exec runs this from reads the Mac owner's profile, which may name
# their own simulator (ios-native/README.md tells developers to export one): never use it.
unset WALNUT_SIM_UDID WALNUT_UITEST_UDID WALNUT_UITEST_GATE_UDID SIM_LANE WALNUT_SIM_QUEUE_SCRIPT

SIM_NAME="Walnut Fleet Test"
OUT="$RUN_DIR/out"
# One DerivedData per task (next to the runs), so a second run builds incrementally.
DERIVED="$(dirname "$RUN_DIR")/DerivedData"
LOCK_DIR="$HOME/Library/Caches/walnut-fleet/sim.lock"
LAST_BUSY="$HOME/Library/Caches/walnut-fleet/last-busy"   # when a run was last sent away busy (refuse)
SIM_FILE="$HOME/Library/Caches/walnut-fleet/simulator-udid"   # the UDID of the one it made
[ "$CAN_START" = 1 ] || mkdir -p "$OUT"
# In UTC, so runs on Macs in other time zones (and the caller) read the same clock.
T0=$(date +%s); RUN_AT=$(date -u +%Y-%m-%dT%H:%M:%SZ)
export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:$PATH"

UDID=""; REC_PID=""; STATUS=0; XCODE=""; RUNTIME_NAME=""; LENT=""; PLACE=""
# The test counts and xcodebuild's own time (build and tests) from the result bundle's summary,
# as JSON members
# (empty without one). plutil, never python3: on a Mac without the Command Line Tools,
# /usr/bin/python3 opens their install dialog.
counts() {
  local f="$OUT/summary.json" k v out=""
  [ -f "$f" ] || return 0
  for k in passedTests failedTests skippedTests; do
    v=$(/usr/bin/plutil -extract "$k" raw -o - "$f" 2>/dev/null) && case $v in ''|*[!0-9]*) ;; *) out="$out,\"${k%Tests}\":$v" ;; esac
  done
  local a b
  a=$(/usr/bin/plutil -extract startTime raw -o - "$f" 2>/dev/null) && b=$(/usr/bin/plutil -extract finishTime raw -o - "$f" 2>/dev/null) \
    && out="$out,\"xcodeSecs\":$(awk -v a="$a" -v b="$b" 'BEGIN { printf "%d", b - a + 0.5 }')"
  printf '%s' "$out"
}
result() { # $1 = exit status, $2 = word
  local bytes=0 more ended secs
  [ -f "$RUN_DIR/out.tgz" ] && bytes=$(stat -f %z "$RUN_DIR/out.tgz")
  more=$(counts); ended=$(date -u +%Y-%m-%dT%H:%M:%SZ); secs=$(( $(date +%s) - T0 ))
  # One line a person reads instead of xcodebuild's thousands.
  if [ -n "$more" ]; then
    n() { printf '%s' "$more" | sed -n "s/.*\"$1\":\([0-9]*\).*/\1/p"; }
    echo "remote-run: $2: $(n passed) passed, $(n failed) failed, $(n skipped) skipped; $secs s in all (xcodebuild $(n xcodeSecs) s), $RUN_AT to $ended" >&2
  fi
  printf 'FLEET_RESULT {"exit":%s,"state":"%s","out":"%s","bytes":%s,"udid":"%s","xcode":"%s","runtime":"%s","startedAt":"%s","endedAt":"%s","secs":%s,"place":"%s"%s}\n' "$1" "$2" "$RUN_DIR/out.tgz" "$bytes" "$UDID" "$XCODE" "$RUNTIME_NAME" "$RUN_AT" "$ended" "$secs" "$(printf '%s' "${PLACE:-}" | tr -d '"\\')" "$more"
}
# The queue place this run keeps (fleet_keep_place) stays only for a run sent away busy, which
# tries again; a run that ends any other way takes it back (a run that took the lane already left
# the queue then: the lease's acquire takes its name off).
KEEP_PLACE=""
place_gone() { [ -n "$KEEP_PLACE" ] || ! type fleet_leave_place >/dev/null 2>&1 || fleet_leave_place "$RUN_DIR"; return 0; }
refuse() {
  # --can-start took nothing, so it gives nothing back: it only says what a run would meet.
  if [ "$CAN_START" = 1 ]; then printf 'CAN_START %s %s\n' "$3" "$2"; exit "$1"; fi
  echo "remote-run: $2" >&2
  # A run sent away busy says when, so a trigger that told a session this Mac was free fires again
  # once it is free again (mac-free-check.sh), even when no check in between saw it busy.
  [ "$3" != busy ] || { KEEP_PLACE=1; mkdir -p "$(dirname "$LAST_BUSY")" && date +%s > "$LAST_BUSY"; } 2>/dev/null
  place_gone; result "$1" "$3"; exit "$1"
}

# A tool the run needs. Never `xcrun` on a Mac without Xcode: that opens an install dialog.
DEV=$(/usr/bin/xcode-select -p 2>/dev/null || true)
case $DEV in *.app/*) ;; *) refuse 69 "no full Xcode on this Mac (xcode-select -p: ${DEV:-none})" missing ;; esac
command -v xcodegen >/dev/null || refuse 69 "xcodegen is not on this Mac (brew install xcodegen)" missing
# Named in the result: a test can pass on one Mac's Xcode and fail on another's.
XCODE=$(/usr/bin/xcodebuild -version 2>/dev/null | awk 'NR == 1 {print $2}')
SIM_LIB="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)/scripts/lib/sim-device.sh"
[ -f "$SIM_LIB" ] || refuse 69 "the sent sources have no scripts/lib/sim-device.sh" missing
. "$SIM_LIB"
. "$(dirname "${BASH_SOURCE[0]}")/mac-share.sh" || refuse 69 "the sent sources have no ios-native/tests/fleet/mac-share.sh" missing

CPUS=$(sysctl -n hw.ncpu)
LOAD1=$(sysctl -n vm.loadavg | awk '{print $2}')
FLEET_LENT_LANE=""
# A CI runner nobody sits at (--runner) has no person to keep its Mac for: none of these apply.
if [ "$RUNNER" = 0 ]; then
  fleet_lent_lane "$HOME/.config/walnut/fleet.env" || refuse 64 "$FLEET_LENT_ERROR" failed
  # A voice, microphone or audio run runs on no Mac of the fleet: a person may be near any of them, so
  # none may make a sound, ~/.config/walnut/no-audio or not. Refused as failed, not busy:
  # no other Mac takes it either. GitHub Actions' iOS UI job runs these tests.
  if [ -n "$AUDIO_WHY" ]; then
    refuse 64 "this run touches voice, the microphone or audio ($AUDIO_WHY): no Mac of the fleet runs one, since none may make a sound; GitHub Actions' iOS UI job runs these tests" failed
  fi
  # A Mac on hold starts no run, and one that keeps its nights quiet none from 22:00 to 08:00 Pacific
  # (a test run must not disturb anyone near the Mac at night): HOLD (its first line says why)
  # or NIGHT-QUIET beside its lent simulator queue, or ~/.config/walnut/hold and night-quiet.
  # FLEET_TEST_PACIFIC_HOUR stands for the clock in tests. Before the queue place below: a hold or the
  # night is no turn to wait in line for, and a run kept queued through it would hold the lane's head.
  HOLD_DIR=${FLEET_LENT_QUEUE:+$(dirname "$FLEET_LENT_QUEUE")}
  WHY=$(fleet_held_why "$HOLD_DIR")
  [ -z "$WHY" ] || refuse 75 "BUSY: $WHY" busy
  # The lent lane's machine gate, which every build of the run waits on: a spent daily budget no
  # wait clears is no turn to queue for either; --can-start meets any wait it says.
  WHY=$(fleet_gate_why "$([ "$CAN_START" = 1 ] && echo all || echo budget)")
  [ -z "$WHY" ] || refuse 75 "BUSY: $WHY" busy
  # A run that will ask the owner's queue for its lane keeps a place in that queue before the
  # checks that only make it wait (load, memory, a call, a deploy, another run), so every try until
  # its turn is one the queue sees (mac-share.sh fleet_keep_place); the caller takes the place back
  # when the run gives up or runs elsewhere. From the join on, a stop gives the place back too.
  # --can-start keeps none: it asks the queue with `may` below instead.
  if [ "$CAN_START" = 0 ] && [ -z "$ASKED_UDID" ] && [ -n "$FLEET_LENT_LANE" ]; then
    trap place_gone EXIT
    trap 'exit 143' HUP INT TERM
    fleet_keep_place "$(basename "$RUN_DIR")" "$RUN_DIR"; PLACE=$FLEET_PLACE
    [ -z "$PLACE" ] || echo "remote-run: lane $FLEET_LENT_LANE of this Mac's simulator queue: $PLACE" >&2
  fi
  # Only on a lent lane: its governor is what ends the run when the person is back.
  if [ "$FLEET_LOOK" = 1 ] && [ -n "$FLEET_LENT_LANE" ] && [ -z "$ASKED_UDID" ] && fleet_away; then FLEET_LOOK_AWAY=1; MAX_LOAD=$(awk -v m="$MAX_LOAD" 'BEGIN { print (m > 6) ? m : 6 }'); fi
  # The load line is our own work's share of the load (scripts/lib/own-load.sh): processes we
  # neither own nor can stop (a call app, security agents) held it at 40 to 80 for hours.
  OWN_LOAD_NOTE=
  if [ -f "$(dirname "$SIM_LIB")/own-load.sh" ]; then
    . "$(dirname "$SIM_LIB")/own-load.sh"
    own_load "$LOAD1" "$CPUS" "$MAX_LOAD"; LOAD1=$OWN_LOAD
  fi
  # Every other reason a person's Mac sends a run away busy, in one place (mac-share.sh), so
  # --can-start meets exactly what a run meets.
  WHY=$(fleet_busy_why "$MIN_IDLE" "$MAX_LOAD" "$LOAD1" "$CPUS" "$OWN_LOAD_NOTE")
  [ -z "$WHY" ] || refuse 75 "BUSY: $WHY" busy
fi
export SIM_TEST_AUDIO=${AUDIO_WHY:-}
# The caller judged the run by what it does (scripts/lib/ios-run-audio.py). With no reason it is no
# audio run, and the lent queue must not guess again from the words of the task.
[ -n "$AUDIO_WHY" ] || export SIM_TEST_NOT_AUDIO="judged by the tests it runs (ios-fleet-test.sh)"
# Disk room: the shared floor (scripts/lib/disk-floor.sh), what a build and its results take on
# top (3 GiB). The video and a `run` command also run under its watch below; every xcodebuild under
# xcodebuild-bounded.sh's.
FLOOR=$(cd "$(dirname "$0")/../../.." && pwd)/scripts/lib/disk-floor.sh
[ -f "$FLOOR" ] || refuse 69 "the sources hold no scripts/lib/disk-floor.sh" missing
ROOM=$(bash "$FLOOR" --check --need-gb 3 --label "a fleet run" --path "${RUN_DIR:-$HOME}" 2>&1) \
  || refuse 70 "${ROOM#disk-floor: }" no-room
# --can-start ends here, after the two things left a run would be refused for, in a run's order:
# another run holding the simulator lock (which a run takes below), then the lent lane's queue.
if [ "$CAN_START" = 1 ]; then
  WHY=$(fleet_lock_why "$LOCK_DIR")
  [ -z "$WHY" ] || refuse 75 "BUSY: $WHY" busy
  if [ -z "$ASKED_UDID" ] && [ -n "$FLEET_LENT_LANE" ]; then
    MAY=$(fleet_lane_may "$QUEUE_NAME") || refuse 75 "BUSY: this Mac's simulator queue lends nothing on lane $FLEET_LENT_LANE now ($MAY); try another Mac or later" busy
  fi
  echo "CAN_START ready"
  exit 0
fi

# One fleet run per Mac drives the test simulator; a lock left by a dead run is taken over.
mkdir -p "$(dirname "$LOCK_DIR")"
if ! mkdir "$LOCK_DIR" 2>/dev/null; then
  OWNER=$(cat "$LOCK_DIR/pid" 2>/dev/null || true)
  if [ -n "$OWNER" ] && kill -0 "$OWNER" 2>/dev/null; then
    refuse 75 "BUSY: another fleet iOS run (pid $OWNER) is using this Mac's test simulator" busy
  fi
  rm -rf "$LOCK_DIR"; mkdir "$LOCK_DIR" || refuse 75 "BUSY: could not take the simulator lock" busy
fi
echo $$ > "$LOCK_DIR/pid"

# The lent queue ended this look run (the person is back, a call, a Mac short of memory): no verdict on
# the tests, so it is sent away busy and tried again.
look_ended() {
  [ "$FLEET_LOOK" = 1 ] || return 0
  local why; why=$(fleet_stopped_why "$$")
  [ -n "$why" ] || return 0
  rm -rf "$OUT/Test.xcresult"   # xcodebuild refuses a result bundle that is there at the next try
  refuse 75 "BUSY: the run was stopped: $why; it starts again once this Mac is free" busy
}

STARTED=""   # set once this run started the simulator: only then is it shut down
finish() {
  place_gone
  [ -n "$REC_PID" ] && { kill -INT "$REC_PID" 2>/dev/null; wait "$REC_PID" 2>/dev/null; }
  [ -n "$STARTED" ] && /usr/bin/xcrun simctl shutdown "$STARTED" >/dev/null 2>&1
  rm -f "$LOCK_DIR/started"
  [ "$(cat "$LOCK_DIR/pid" 2>/dev/null)" = "$$" ] && rm -rf "$LOCK_DIR"
}
trap finish EXIT
trap 'exit 143' HUP INT TERM

# A stop from host_exec kills this whole process group (SIGTERM, SIGKILL 3 s later), which
# can end the run before its trap cleans up. watchdog.py, in its own session, outlives the
# group: once this script's pid is gone it gives back a lent simulator, shuts down the one this
# run started and frees the lock if it is still ours.
/usr/bin/python3 "$(dirname "${BASH_SOURCE[0]}")/watchdog.py" "$$" "$LOCK_DIR" >/dev/null 2>&1 </dev/null &

# The simulator: the one --udid names, else the one the owner lends from their queue, else the
# one this tool made here (its UDID in SIM_FILE), made on the newest iOS runtime when it is
# missing or gone.
if [ -n "$ASKED_UDID" ]; then
  UDID=$ASKED_UDID
elif [ -n "$FLEET_LENT_LANE" ]; then
  LENT_RC=0; fleet_take_lent "$(basename "$RUN_DIR")" "$LOCK_DIR" 2>"$OUT/lease.txt" || LENT_RC=$?
  # walnut_sim_resolve set its own EXIT trap; this run's cleanup gives the lease back first.
  trap 'fleet_give_back "$LOCK_DIR"; finish' EXIT
  trap 'exit 143' HUP INT TERM
  sed 's/^/remote-run: /' "$OUT/lease.txt" >&2
  [ "$LENT_RC" = 0 ] || look_ended   # it ended while the simulator booted
  [ "$LENT_RC" != 1 ] || refuse 75 "BUSY: this Mac's simulator queue lends nothing on lane $FLEET_LENT_LANE now; try another Mac or later" busy
  [ "$LENT_RC" = 0 ] || refuse 64 "this Mac's simulator queue could not lend lane $FLEET_LENT_LANE (see its words above; ~/.config/walnut/fleet.env names it)" failed
  UDID=$WALNUT_SIM_DEVICE; LENT=$UDID
  echo "remote-run: lane $FLEET_LENT_LANE of this Mac's simulator queue lent $UDID; no simulator of the run's own here"
else
  UDID=$(cat "$SIM_FILE" 2>/dev/null || true)
  if [ -n "$UDID" ] && ! /usr/bin/xcrun simctl list -j devices available | /usr/bin/python3 -c '
import json, sys
sys.exit(0 if any(d["udid"] == sys.argv[1] for ds in json.load(sys.stdin)["devices"].values() for d in ds) else 1)' "$UDID"; then
    echo "remote-run: the test simulator $UDID is gone; making a new one"
    UDID=""
  fi
  if [ -z "$UDID" ]; then
    read -r RUNTIME DEVTYPE < <(/usr/bin/xcrun simctl list -j runtimes available | /usr/bin/python3 -c '
import json, os, re, sys
rts = [r for r in json.load(sys.stdin)["runtimes"] if r.get("platform") == "iOS" and r.get("isAvailable")]
if not rts: sys.exit(1)
# The device TYPE for simctl create: the newest plain iPhone ("iPhone 17" before "iPhone 17 Pro").
def rank(t):
    m = re.match(r"iPhone (\d+)( Pro)?$", t["name"])
    return (int(m.group(1)), 0 if m.group(2) else 1) if m else (-1, 0)
def types(r):
    return sorted((t for t in r.get("supportedDeviceTypes", []) if t.get("productFamily") == "iPhone"), key=rank)
# The newest runtime that has a plain iPhone: the xcode-27 image of GitHub has a newer one for the iPhone Duo alone, whose
# bars sit on its right side, and 13 of 24 UI tests failed there (2026-12-24).
def order(r):
    plain = any(rank(t)[0] >= 0 for t in types(r))
    return (plain, tuple(int(x) for x in r["version"].split(".")))
rt = max(rts, key=order)
# The smallest screen first: an SE, then a mini, then the plain small one of a year (iPhone 17e).
def small(t):
    n = t["name"]
    return 3 if n.split()[1:2] == ["SE"] else 2 if n.endswith(" mini") else 1 if re.match(r"\S+ \d+e$", n) else 0
at = max((t for t in types(rt) if small(t)), key=small, default=None) if os.environ.get("SMALL") == "1" else None
print(rt["identifier"], (at or (types(rt) or rt["supportedDeviceTypes"])[-1])["identifier"])') \
      || refuse 69 "no iOS simulator runtime on this Mac (Xcode > Settings > Components)" missing
    UDID=$(/usr/bin/xcrun simctl create "$SIM_NAME" "$DEVTYPE" "$RUNTIME") || refuse 69 "could not create the test simulator" missing
    printf '%s\n' "$UDID" > "$SIM_FILE"
    echo "remote-run: made the test simulator $UDID ($DEVTYPE, $RUNTIME)"
  fi
fi
walnut_sim_check "$UDID" || refuse 64 "the simulator $UDID may not be used here (see above)" failed
UDID=$WALNUT_SIM_DEVICE
RUNTIME_NAME=$(/usr/bin/xcrun simctl list -j devices | /usr/bin/python3 -c '
import json, sys
for rt, devs in json.load(sys.stdin)["devices"].items():
    if any(d["udid"] == sys.argv[1] for d in devs):
        print(rt.rsplit(".", 1)[-1].replace("iOS-", "iOS ", 1).replace("-", ".")); break' "$UDID" 2>/dev/null)
echo "remote-run: simulator $UDID (${RUNTIME_NAME:-runtime unknown}, Xcode ${XCODE:-unknown}); load $LOAD1 on $CPUS CPUs"
# A boot that works is this run's to undo; one that fails found it running already (or
# broken, which bootstatus says next).
# A lent simulator is the queue's to boot and shut down, never this run's.
if [ -z "$LENT" ] && /usr/bin/xcrun simctl boot "$UDID" >/dev/null 2>&1; then
  STARTED=$UDID; echo "$$ $UDID" > "$LOCK_DIR/started"
fi
/usr/bin/xcrun simctl bootstatus "$UDID" -b >/dev/null || { look_ended; refuse 1 "the simulator $UDID did not boot" failed; }

cd "$RUN_DIR/src/ios-native" || refuse 1 "no ios-native in the sent sources" failed
xcodegen generate --quiet || refuse 1 "xcodegen generate failed" failed
look_ended
# A runner's first boot can take minutes before xcodebuild lists the simulator (CI's iOS job).
if [ "$RUNNER" = 1 ] && [ -f tests/wait-sim-visible.sh ]; then
  bash tests/wait-sim-visible.sh "$UDID" || refuse 1 "xcodebuild never listed the simulator $UDID" failed
fi

export WALNUT_SIM_UDID=$UDID FLEET_OUT=$OUT
POLITE=(nice -n 10 /usr/sbin/taskpolicy -c utility)
# xcodebuild itself: nice, utility QoS, at most 4 compile jobs, one simulator (tests/xcodebuild-bounded.sh).
XCBB=(bash tests/xcodebuild-bounded.sh)
JOBS=4
# A runner is this run's alone: every core, at full speed.
[ "$RUNNER" = 0 ] || { POLITE=(env); JOBS=$CPUS; export XCB_BOUNDED_FULL=1; }
# What the disk floor stopped (a build, the tests, the video or a run command, under the disk's
# floor while it ran) says why in out/disk-floor.txt, and the run's result names it.
mkdir -p "$OUT"; rm -f "$OUT/disk-floor.txt"; export DISK_FLOOR_REASON_FILE="$OUT/disk-floor.txt" DISK_FLOOR_PATH="$RUN_DIR"
# A recorded UI run builds first, outside the recording, so the video shows the tests alone (a
# build is minutes of an idle home screen); the tests then run that build (WALNUT_UITEST_PREBUILT).
UI_PREBUILT=""
# (Sources older than the runner's build-only pass, 2026-12-04, build and record in one go, as before.)
if [ "$VIDEO" = 1 ] && [ "$MODE" = ui ] && grep -q WALNUT_UITEST_BUILD_ONLY tests/ui/run-ui-tests.sh 2>/dev/null; then
  echo "remote-run: building the app and its UI tests before the recording starts"
  WALNUT_UITEST_LEASE_HELD=1 WALNUT_UITEST_DD="$DERIVED" WALNUT_UITEST_BUILD_ONLY=1 \
    "${POLITE[@]}" bash tests/ui/run-ui-tests.sh "$@" &
  fleet_look_wait $! "$$" || { look_ended; refuse 1 "the build for the UI tests failed (see above)" failed; }
  UI_PREBUILT=1
fi

if [ "$VIDEO" = 1 ]; then
  # Under the disk floor: its SIGINT below goes on to the recorder, which saves the video; a disk
  # that runs low stops the recording the same way.
  bash "$FLOOR" --label "the run's video" -- /usr/bin/xcrun simctl io "$UDID" recordVideo --codec=h264 --force "$OUT/run.mp4" >/dev/null 2>&1 &
  REC_PID=$!
fi

XCB=(-project Walnut.xcodeproj -scheme Walnut -destination "platform=iOS Simulator,id=$UDID"
     -derivedDataPath "$DERIVED" -jobs "$JOBS")
# In the background with a wait, so a stop's SIGTERM runs the trap at once (bash defers it
# until a foreground child exits).
[ "$MODE" != run ] || [ $# -gt 0 ] || refuse 64 "run needs a command after --" failed
# ui: the pairing-aware runner, paired to the mid-turn stub with --stub.
look_ended
UI_RUN=(bash tests/ui/run-ui-tests.sh "$@")
[ "$STUB" = 0 ] || UI_RUN=(bash tests/ui/with-ui-stub.sh "$OUT/stub.log" "${UI_RUN[@]}")
# On a runner the wall-clock perf gates are left to the Macs, as CI's own iOS job leaves them: one list,
# IOS_CI_SKIP_UNIT in the sources' .github/workflows/ios-app.yml (ci.yml in commits before 2026-12-24). A shared runner misses them by up to 2.7x,
# so a red there says nothing of the code (2026-12-23: 4 to 12 of them over budget at 1.4 to 2.2x in
# every full unit run on macos-26, a different set each time). A run that names its own tests runs them.
RUNNER_SKIP=()
NAMED=0; for arg in "$@"; do case $arg in -only-testing*) NAMED=1 ;; esac; done
# A runner's simulator is made for the run and holds nobody's pairing: a UI run that names its tests
# runs those that ask first before they pair over one (the walks a continuous run leaves out).
[ "$RUNNER:$MODE:$NAMED" != 1:ui:1 ] || export WALNUT_UITEST_MAY_ERASE_APP_DATA=1
if [ "$RUNNER" = 1 ] && [ "$MODE" = unit ]; then
  # The sources' own list; else (none there, or a commit older than it) the one beside this script.
  for CI_YML in ../.github/workflows/ios-app.yml ../.github/workflows/ci.yml "${SIM_LIB%/scripts/lib/sim-device.sh}/.github/workflows/ios-app.yml"; do
    [ "$NAMED" = 0 ] && [ -f "$CI_YML" ] || continue
    while IFS= read -r skip; do RUNNER_SKIP+=("$skip"); done \
      < <(awk '/IOS_CI_SKIP_UNIT: >-/ { on = 1; next } on && $1 ~ /^-skip-testing:/ { print $1; next } on { exit }' "$CI_YML")
    [ ${#RUNNER_SKIP[@]} = 0 ] || break
  done
  [ "$NAMED" = 1 ] || echo "remote-run: the perf gates are left to the Macs on a runner: ${#RUNNER_SKIP[@]} skipped (IOS_CI_SKIP_UNIT in $CI_YML)"
fi
case $MODE in
  unit) "${XCBB[@]}" test "${XCB[@]}" -resultBundlePath "$OUT/Test.xcresult" -only-testing:WalnutTests ${RUNNER_SKIP[@]+"${RUNNER_SKIP[@]}"} "$@" & ;;
  build) "${XCBB[@]}" build-for-testing "${XCB[@]}" "$@" & ;;
  # This run holds its simulator alone (its own lock, or the queue's lease): the UI runner takes
  # no lane lock of the machine's on top (one would be the owner's own lane a).
  ui) WALNUT_UITEST_LEASE_HELD=1 WALNUT_UITEST_DD="$DERIVED" WALNUT_UITEST_PREBUILT=$UI_PREBUILT WALNUT_UITEST_RESULT_BUNDLE="$OUT/Test.xcresult" "${POLITE[@]}" "${UI_RUN[@]}" & ;;
  run) "${POLITE[@]}" bash "$FLOOR" --label "the run's command" -- "$@" & ;;
  *) refuse 64 "unknown mode $MODE (unit, ui, build, run)" failed ;;
esac
fleet_look_wait $! "$$"
STATUS=$?

if [ -n "$REC_PID" ]; then kill -INT "$REC_PID" 2>/dev/null; wait "$REC_PID" 2>/dev/null; REC_PID=""; fi
look_ended
if [ -s "$OUT/disk-floor.txt" ]; then
  # A stopped build or test fails the run itself (its exit 75); a stopped video only ends early,
  # and the tests' own result stands. Either way the result says why.
  echo "remote-run: STOPPED FOR DISK OR MEMORY: $(sed 's/^disk-floor: //' "$OUT/disk-floor.txt")" >&2
fi
if [ -d "$OUT/Test.xcresult" ]; then
  /usr/bin/xcrun xcresulttool get test-results summary --path "$OUT/Test.xcresult" --compact > "$OUT/summary.json" 2>/dev/null || true
  /usr/bin/xcrun xcresulttool export attachments --path "$OUT/Test.xcresult" --output-path "$OUT/attachments" >/dev/null 2>&1 || true
  [ "$KEEP_XCRESULT" = 1 ] || rm -rf "$OUT/Test.xcresult"
fi
tar -czf "$RUN_DIR/out.tgz" -C "$RUN_DIR" out
rm -rf "$RUN_DIR/src" "$RUN_DIR/src.tgz"
result "$STATUS" "$([ "$STATUS" = 0 ] && echo passed || echo failed)"
exit "$STATUS"
