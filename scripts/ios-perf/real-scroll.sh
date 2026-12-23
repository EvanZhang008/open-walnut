#!/usr/bin/env bash
# How the iOS app scrolls on a REAL server's own tasks, measured in a simulator, read-only.
#
# The simulator (scripts/lib/sim-device.sh) gets this build installed; one that was down is shut down
# again however this ends.
#
#   WALNUT_SIM_UDID=<udid> scripts/ios-perf/real-scroll.sh --app <Walnut.app> <taskId> [<taskId> ...]
#
# For each task: opens it as a tap on one of its thread pushes does, lets the page settle, then the
# app scrolls the page's tallest list by itself for SECONDS at a fling's speed (no XCTest query runs
# meanwhile: a query snapshots the whole page and is slower than the scroll). It prints the frames,
# the late ones and the worst, and keeps in --out: the report, a screenshot, the main thread's
# samples during the scroll, and what the app asked the server for.
#
# Nothing on the server changes: the app reaches it through readonly-proxy.mjs, which answers every
# write itself. What the page shows is its owner's data: --out stays on their machine.
#
#   --app <path>      a DEBUG simulator build (build it with SWIFT_OPTIMIZATION_LEVEL=-O)
#   --upstream <url>  the server (default http://127.0.0.1:3456); --token-file <path> if it needs one
#   --delay-ms <n>    each answer held back this long, a phone's network (default 40)
#   --voice <n>       a voice history of n saved recordings on the simulator (default 0)
#   --seconds <n>     how long it scrolls (default 20)
#   --flings          a fling and a second's rest, over and over, as a person reads (only the
#                     flings' frames are counted); without it, one steady scroll
#   --chat            the task's chat instead of its Threads
#   --stops <n>       then a picture at each of n places from the list's top to its end, to hold
#                     against another build's: <task>-stop-<i>.png
#   --arg <k>=<v>     one more launch argument (-k v), such as walnut.debugCardWindow=NO
#   --out <dir>       default ${TMPDIR:-/tmp}/walnut-real-scroll
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
BUNDLE=dev.openwalnut.ios
APP="" UPSTREAM=http://127.0.0.1:3456 TOKEN_FILE="" DELAY=40 VOICE=0 SECONDS_LONG=20 PORT=34570 MOVING=1 STOPS=0
EXTRA=()
OUT="${TMPDIR:-/tmp}/walnut-real-scroll"
TASKS=()
while [ $# -gt 0 ]; do
  case "$1" in
    --app) APP=$2; shift 2 ;;
    --upstream) UPSTREAM=$2; shift 2 ;;
    --token-file) TOKEN_FILE=$2; shift 2 ;;
    --delay-ms) DELAY=$2; shift 2 ;;
    --voice) VOICE=$2; shift 2 ;;
    --seconds) SECONDS_LONG=$2; shift 2 ;;
    --flings) MOVING=2; EXTRA+=(-walnut.debugThreadsFlings YES); shift ;;
    --chat) EXTRA+=(-walnut.debugScrollChat YES); shift ;;
    --stops) STOPS=$2; EXTRA+=(-walnut.debugScrollStops "$2"); shift 2 ;;
    --arg) EXTRA+=("-${2%%=*}" "${2#*=}"); shift 2 ;;
    --out) OUT=$2; shift 2 ;;
    -*) echo "unknown option $1" >&2; exit 2 ;;
    *) TASKS+=("$1"); shift ;;
  esac
done
[ -d "$APP" ] || { echo "--app <Walnut.app> is needed" >&2; exit 2; }
[ ${#TASKS[@]} -gt 0 ] || { echo "name at least one task id" >&2; exit 2; }
mkdir -p "$OUT"
# shellcheck source=../lib/sim-device.sh
. "$HERE/../lib/sim-device.sh"
walnut_sim_resolve || exit 2
U="$WALNUT_SIM_DEVICE"
walnut_sim_boot "$U"

bun "$HERE/readonly-proxy.mjs" --port $PORT --upstream "$UPSTREAM" --delay-ms "$DELAY" \
  ${TOKEN_FILE:+--token-file "$TOKEN_FILE"} > "$OUT/proxy.log" 2>&1 &
PROXY=$!
restore() { :; }
finish() {
  kill $PROXY 2>/dev/null || true
  xcrun simctl terminate "$U" $BUNDLE >/dev/null 2>&1 || true
  restore
  walnut_sim_release
}
trap finish EXIT
SERVER="http://127.0.0.1:$PORT"
for _ in $(seq 50); do curl -s -o /dev/null -m 1 "$SERVER/__stats" && break; sleep 0.2; done
curl -sf -m 20 -o /dev/null "$SERVER/api/v1/status" || { echo "the server does not answer: $UPSTREAM" >&2; exit 1; }

xcrun simctl install "$U" "$APP"
DATA="$(xcrun simctl get_app_container "$U" $BUNDLE data)"
RECORDINGS="$DATA/Library/Application Support/voice-recordings"
KEPT=""
# A recording kept here goes back to the server it was archived on, past the proxy: moved aside, always.
if [ -d "$RECORDINGS" ]; then KEPT="$RECORDINGS.kept-$$"; mv "$RECORDINGS" "$KEPT"; fi
if [ "$VOICE" -gt 0 ]; then
  bun "$HERE/seed-voice-history.mjs" --server "$SERVER" --out "$RECORDINGS" --most "$VOICE"
fi
restore() {
  rm -rf "$RECORDINGS"
  if [ -n "$KEPT" ]; then mv "$KEPT" "$RECORDINGS"; fi
}

for TASK in "${TASKS[@]}"; do
  THREAD="$(curl -s -m 30 "$SERVER/api/v1/tasks/$TASK/threads" | bun -e '
    let s = ""; process.stdin.on("data", (d) => { s += d; }).on("end", () => {
      const t = JSON.parse(s).threads ?? [];
      console.log((t.find((x) => x.shown) ?? t[0])?.id ?? "");
    });')"
  [ -n "$THREAD" ] || { echo "$TASK has no thread to open it on" >&2; continue; }
  REPORT="$DATA/tmp/scroll-report.txt"
  rm -f "$REPORT"
  curl -s -H 'x-reset: 1' -o /dev/null "$SERVER/__stats"
  xcrun simctl terminate "$U" $BUNDLE >/dev/null 2>&1 || true
  PID="$(xcrun simctl launch "$U" $BUNDLE -walnut.serverUrl "$SERVER" -walnut.deviceToken read-only \
    -walnut.uiTestKeychain YES -walnut.silentAudio YES -walnut.uiTestFreshViews YES \
    -walnut.debugThreadPush "$TASK $THREAD" -walnut.debugThreadsPerf YES -walnut.debugScrollReport YES \
    -walnut.debugThreadsAutoScroll "$SECONDS_LONG" -walnut.debugThreadsAutoScrollDelay 10 ${EXTRA[@]+"${EXTRA[@]}"} | awk '{ print $NF }')"
  for _ in $(seq 90); do [ -f "$REPORT" ] && break; sleep 1; done
  [ -f "$REPORT" ] || { echo "$TASK: the page never started to scroll"; xcrun simctl io "$U" screenshot "$OUT/$TASK-stuck.png" >/dev/null 2>&1; continue; }
  # The whole scroll: what holds a page up may come once every few seconds.
  sample "$PID" $((SECONDS_LONG - 1)) 2 -mayDie -file "$OUT/$TASK.sample.txt" >/dev/null 2>&1 || true
  xcrun simctl io "$U" screenshot "$OUT/$TASK.png" >/dev/null 2>&1 || true
  for _ in $(seq $((SECONDS_LONG + 60))); do grep -q '^done' "$REPORT" && break; sleep 1; done
  cp "$REPORT" "$OUT/$TASK.report.txt"
  for ((i = 0; i < STOPS; i++)); do
    for _ in $(seq 100); do grep -q "^stop=$i " "$REPORT" && break; sleep 0.1; done
    xcrun simctl io "$U" screenshot "$OUT/$TASK-stop-$i.png" >/dev/null 2>&1 || true
  done
  curl -s "$SERVER/__stats" > "$OUT/$TASK.requests.json"
  bun -e '
    const r = require("fs").readFileSync(process.argv[1], "utf8");
    const content = r.match(/content=(\d+)/)?.[1];
    const a = (r.match(/auto=(\S+)/)?.[1] ?? "").split("/").map(Number);
    if (a.length < 8) { console.log(`${process.argv[2]}: no numbers: ${r.slice(0, 200)}`); process.exit(0); }
    const secs = Number(process.argv[3]);
    console.log(`${process.argv[2]}: content ${content} pt, ${a[0]} frames in ${secs} s of scrolling (${Math.round(a[0] / secs)} fps), ${a[1]} late, ${Math.round(a[2] / secs)} ms late per second, over 50/100/250 ms: ${a[3]}/${a[4]}/${a[5]}, worst ${a[6]} ms`);
  ' "$OUT/$TASK.report.txt" "$TASK" "$((SECONDS_LONG / MOVING))"
done
echo "kept in $OUT"
