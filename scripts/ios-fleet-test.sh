#!/usr/bin/env bash
# Build and test the iOS app on a Mac of the fleet, from a task on any host (a Linux
# devbox included), the way a Linux test runs anywhere. Walnut does the moving:
#
#   1. pick a Mac: host_list's hosts tagged `ios` that are connected, most free CPU first
#      (host_load's cpuBusy), skipping any with under --min-idle percent of its CPU idle or
#      over --max-load per CPU; or the one --host names. When no
#      Mac can take it now (each busy, offline, or running another run), it waits its
#      turn, up to --wait minutes, and asks again every minute. The
#      Mac Walnut runs on (`__local__`) comes last, after every other Mac, and the run
#      says when it falls back to it (2026-11-04, the user: iOS tests go to the other
#      Macs, this one only when none of them can take it);
#   2. send this checkout's iOS sources (tracked and untracked, not ignored) with
#      host_copy into this task's directory on that Mac;
#   3. run ios-native/tests/fleet/remote-run.sh there through host_exec, in the
#      background, printing its output as it comes;
#   4. bring out.tgz back with host_copy into $WALNUT_TASK_DIR/ios-fleet/<run>/ and
#      unpack it into <run>/out/: summary.json (xcresulttool's summary), attachments/
#      (screenshots the tests attached), run.mp4 (with --video), and Test.xcresult (with
#      --keep-xcresult). <run>/run.log is the whole run log.
#
# Usage:
#   scripts/ios-fleet-test.sh [options] unit [-- XCODEBUILD ARGS]     # WalnutTests
#   scripts/ios-fleet-test.sh [options] ui [-- RUN-UI-TESTS ARGS]     # WalnutUITests (paired runner)
#   scripts/ios-fleet-test.sh [options] build [-- XCODEBUILD ARGS]    # build-for-testing only
#   scripts/ios-fleet-test.sh [options] run -- COMMAND...             # any command in ios-native,
#                                                                     # with WALNUT_SIM_UDID set
# Options:
#   --host H         a host alias or selector (default: pick among the `ios` Macs)
#   --video          record the simulator's screen while the tests run (run.mp4); for ui:
#                    unit tests do not drive the screen, so a unit video shows the app idle
#   --keep-xcresult  bring the whole result bundle back too (it can be large)
#   --stub           for ui: pair the app to ios-native/tests/ui/mid-turn-stub-server.mjs, started
#                    on that Mac for the run (the tests that call `stubUnderTest()` skip without it)
#   --min-idle P     refuse a Mac with under P percent of its CPU idle (default 25)
#   --max-load N     refuse a Mac whose load per CPU is over N (default 2, 28 on 14 cores, the load
#                    watchdog's line). The old 0.75 kept a run waiting 110 minutes on a Mac with room
#                    (2026-11-07); a backstop of 4 let a lease boot at load 48 and the load reach 377
#                    (2026-11-08). Free CPU (--min-idle) is an extra condition, never instead of it;
#                    the Mac itself also refuses while its memory is tight (remote-run.sh)
#   --wait MIN       when no Mac can take the run now, wait up to MIN minutes for one
#                    (default 30; 0 gives up at once). A wait outlasts a tool call's
#                    foreground limit: start the script in the background to wait
#   --udid U         drive that simulator on the Mac instead of the run's own one
#   --clean          remove this task's build products on that Mac afterwards
#   --audio WHY      the run touches voice, the microphone or audio (found from the tests or the
#                    command it runs when not given): refused, since no Mac of the fleet may make a
#                    sound; GitHub Actions' iOS UI job runs these tests
#   --here-because W keep the run on that Mac when its simulator queue says its lane runs on
#                    another Mac now (SIM_LANE_B_HERE there; W says why)
#   --verbose        print the whole run log (default: the lines that matter; all of it
#                    is in run.log)
#
# The first use for a task on a Mac asks the user to allow it (host_exec's grant):
# the script stops with the grant's message; run it again once they have.
# The Mac may be someone else's computer: see remote-run.sh for how a run stays out of
# their way (no window, its own simulator, utility priority, refuses when busy).
#
# The sources are packed once, when the script starts, so a run that waits its turn tests
# the checkout as it was then.
#
# Exit: the tests' own status; 75 no Mac could take the run within --wait; 74 the run ended but its
# results did not come back (they stay on the Mac, and the line to fetch them is printed);
# 69 no host in the fleet is tagged ios; 64 a wrong option.
set -uo pipefail

# The whole script is one block that ends in exit: bash reads all of it before it runs a
# line, so an edit to this file during a run (a commit, an editor) cannot change the rest
# of the run (2026-11-04: one did, and a passed run ended in a syntax error).
{

die() { printf 'ios-fleet: %s\n' "$1" >&2; exit "${2:-1}"; }
say() { printf 'ios-fleet: %s\n' "$*" >&2; }

HOST=""; AUDIO_WHY=${SIM_TEST_AUDIO:-}; MIN_IDLE=25; MAX_LOAD=2; FLAGS=(); CLEAN=0; VERBOSE=0; WAIT_MIN=30; HERE_BECAUSE=""
KEY_LINES='^(remote-run:|FLEET_RESULT|\*\* (BUILD|TEST)|Test Case .* failed|.*: error: )'
while [ $# -gt 0 ]; do
  case $1 in
    --host) HOST=$2; shift ;;
    --video|--keep-xcresult|--stub) FLAGS+=("$1") ;;
    --udid) FLAGS+=(--udid "$2"); shift ;;
    --max-load) MAX_LOAD=$2; shift ;;
    --min-idle) MIN_IDLE=$2; shift ;;
    --wait) WAIT_MIN=$2; shift ;;
    --clean) CLEAN=1 ;;
    --audio) AUDIO_WHY=$2; shift ;;
    --here-because) HERE_BECAUSE=$2; [ -n "$2" ] || die "--here-because takes a reason" 64; shift ;;
    --verbose) VERBOSE=1 ;;
    unit|ui|build|run) break ;;
    -h|--help) awk 'NR > 1 && /^#/ { sub(/^# ?/, ""); print; next } NR > 1 { exit }' "$0"; exit 0 ;;
    *) die "unknown option $1 (see --help)" 64 ;;
  esac
  shift
done
case $WAIT_MIN in ''|*[!0-9]*) die "--wait takes whole minutes" 64 ;; esac
case $MIN_IDLE in ''|*[!0-9]*) die "--min-idle takes a whole percent (0 to 100)" 64 ;; esac
[ "$MIN_IDLE" -le 100 ] || die "--min-idle takes a whole percent (0 to 100)" 64
awk -v m="$MAX_LOAD" 'BEGIN { exit !(m ~ /^[0-9]+(\.[0-9]+)?$/ && m > 0) }' || die "--max-load takes a number of load per CPU" 64
[ ${#WAIT_MIN} -le 4 ] || die "--wait takes at most 9999 minutes" 64
WAIT_MIN=$((10#$WAIT_MIN))   # 10#: "08" is eight minutes, not a bad octal number
# A queue, not a race: the Macs are shared (one is someone else's computer), so a run that
# finds them all busy waits its turn instead of failing (2026-11-04: a UI test run failed at
# once while another task's run held the only free Mac). The env knobs are for the tests.
WAIT_SECS=${IOS_FLEET_WAIT_SECS:-$((WAIT_MIN * 60))}
WAIT_POLL=${IOS_FLEET_WAIT_POLL_SECS:-60}
case $WAIT_SECS in ''|*[!0-9]*) die "IOS_FLEET_WAIT_SECS takes whole seconds" 64 ;; esac
case $WAIT_POLL in ''|*[!0-9.]*) die "IOS_FLEET_WAIT_POLL_SECS takes seconds" 64 ;; esac
MODE=${1:-}; [ -n "$MODE" ] || die "say what to run: unit, ui, build or run (see --help)" 64
shift
[ "${1:-}" = "--" ] && shift
ARGS=("$@")
[ "$MODE" != run ] || [ ${#ARGS[@]} -gt 0 ] || die "run needs a command after --" 64
case " ${FLAGS[*]-} " in *" --stub "*) [ "$MODE" = ui ] || die "--stub pairs a ui run to the stub: use it with ui" 64 ;; esac
case " ${FLAGS[*]-} " in *" --video "*) [ "$MODE" != unit ] || say "--video with unit records the app idle (unit tests do not drive the screen); use it with ui to see a run" ;; esac

command -v walnut >/dev/null || die "the walnut command is not on PATH (this runs from a Walnut task session)"
[ -n "${WALNUT_TASK_DIR:-}" ] || die "WALNUT_TASK_DIR is not set (this runs from a Walnut task session)"
TASK_ID=$(basename "$WALNUT_TASK_DIR")
ROOT=$(git rev-parse --show-toplevel 2>/dev/null) || die "run it inside the Walnut checkout"
[ -d "$ROOT/ios-native" ] || die "no ios-native in $ROOT"

RUN="$(date -u +%Y%m%dT%H%M%SZ)-$$"
LOCAL="$WALNUT_TASK_DIR/ios-fleet/$RUN"
mkdir -p "$LOCAL"
REMOTE_REL=".local/state/open-walnut/tasks/$TASK_ID/ios-fleet/$RUN"

# One op call; the JSON answer on stdout. A refusal (non-zero exit) is shown as it came.
op() { # $1 = op, $2 = JSON args; prints the answer's JSON only (a notice on stderr is not part of it)
  local f="$LOCAL/.op-args.json" e="$LOCAL/.op-err" out
  printf '%s' "$2" > "$f"
  out=$(walnut tools call "$1" "@$f" 2>"$e" </dev/null) || { cat "$e" >&2; printf '%s\n' "$out" >&2; return 1; }
  printf '%s' "$out"
}
js() { python3 -c "import json,sys; d=json.load(sys.stdin); $1"; }
# Voice, microphone and audio tests never run on a Mac where a person sits (2026-11-08, the Walnut
# VP: the CEO's rule; an iPhone voice recording run went to another person's Mac). A run is one when
# --audio or SIM_TEST_AUDIO says why, or by what it does (scripts/lib/ios-run-audio.py): the tests
# it selects and what their sources call, or the command it runs. Never by the words of its task:
# a board test was refused because its task quoted the user's "voice" message (2026-11-11).
# No Mac of the fleet takes one (2026-11-26, the Walnut VP: the user's Macs, a colleague's and any
# home computer never make a sound, so no Mac is one that may): it is refused here, and the Mac
# half refuses it too for an older caller (remote-run.sh --audio). Such tests run in GitHub
# Actions' iOS UI job, on a runner nobody sits at.
if [ -z "$AUDIO_WHY" ]; then
  AUDIO_WHY=$(python3 "$(dirname "${BASH_SOURCE[0]}")/lib/ios-run-audio.py" "$ROOT/ios-native" "$MODE" ${ARGS[@]+"${ARGS[@]}"} 2>/dev/null) || AUDIO_WHY=
fi
[ -z "$AUDIO_WHY" ] || die "this run touches voice, the microphone or audio ($AUDIO_WHY): no Mac of the fleet runs one, since none may make a sound; GitHub Actions' iOS UI job runs these tests" 64
# A call Walnut may drop while the Mac it runs on is loaded (hub_timeout, hub_unreachable,
# throttled), that found no Walnut to take it (the server or this host's daemon restarting: a
# deploy), or that this host's replica refused before passing it on because the Mac's Walnut
# was away (needs_leader: nothing reached the Mac) is asked again, 10 s apart for up to five
# minutes (IOS_FLEET_AGAIN_TRIES); any other refusal is final. (2026-11-03: a deploy restarted
# the server just as a passed run's results were fetched; 2026-11-29: three runs that had
# waited for a calm Mac gave up on one needs_leader while its Walnut restarted for a deploy.)
OP_AGAIN_WHY='hub_timeout|hub_unreachable|needs_leader|throttled|server not running|not reachable|socket unreachable|is restarting'
AGAIN_TRIES=${IOS_FLEET_AGAIN_TRIES:-30}
op_again() { # $1 = op, $2 = JSON args
  local out i why
  for ((i = 1; i <= AGAIN_TRIES; i++)); do
    out=$(op "$1" "$2" 2>&1) && { printf '%s' "$out"; return 0; }
    why=$(printf '%s' "$out" | grep -oE "$OP_AGAIN_WHY" | head -1)
    [ -n "$why" ] && [ "$i" -lt "$AGAIN_TRIES" ] || { printf '%s\n' "$out" >&2; return 1; }
    say "$1: Walnut did not answer ($why); asking again in ${IOS_FLEET_RETRY_SECS:-10} s"
    sleep "${IOS_FLEET_RETRY_SECS:-10}"
  done
}
# host_copy, waited for: a big file answers running:true first, host_copy_result waits on.
copy() { # $1 = JSON args; prints the finished answer
  local got id err
  # This Walnut's own Mac (the last resort) is no other host when the script runs ON it:
  # host_copy refuses a copy to itself (same_host), and then the file is copied here. From
  # any other host (a Linux devbox) that Mac is a remote host like the rest, so host_copy
  # is always asked first (2026-11-08: the shortcut copied a file onto itself from clouddev).
  err=$(mktemp)
  if ! got=$(op_again host_copy "$1" 2>"$err"); then
    if grep -q same_host "$err" && printf '%s' "$1" | grep -q '"__local__"'; then
      rm -f "$err"
      printf '%s' "$1" | python3 -c '
import json, os, shutil, sys
a = json.load(sys.stdin)
src, dst = os.path.expanduser(a["from"]), os.path.expanduser(a["to"])
os.makedirs(os.path.dirname(dst) or ".", exist_ok=True)
# The task directory is the same path on its own Mac: the file is there already.
if not (os.path.exists(dst) and os.path.samefile(src, dst)): shutil.copyfile(src, dst)
print(json.dumps({"outcome": "Copied on this computer to " + dst}))'
      return
    fi
    cat "$err" >&2; rm -f "$err"; return 1
  fi
  cat "$err" >&2; rm -f "$err"
  while printf '%s' "$got" | js 'sys.exit(0 if d.get("running") else 1)'; do
    id=$(printf '%s' "$got" | js 'print(d.get("copyId") or "")')
    [ -n "$id" ] || { printf '%s\n' "$got" >&2; return 1; }
    got=$(op_again host_copy_result "{\"copy_id\":\"$id\",\"wait_ms\":60000}") || return 1
  done
  printf '%s' "$got"
}

# The rest of a job's log, read from its file on the Mac when the Mac's daemon no longer
# holds the job: copied back until the result line is in it, while it still grows (a run
# that outlived its daemon), giving up once it has not grown for 5 minutes.
job_log_rest() { # $1 = host, $2 = job id, $3 = bytes already read, $4 = local log to append to
  local f="$LOCAL/job.log" size=-1 still=0
  JOB_LOG_REMOTE="~/.local/state/open-walnut/tasks/$TASK_ID/host-exec/$2.log"
  while :; do
    rm -f "$f"
    copy "$(python3 -c 'import json,sys; print(json.dumps({"from_host": sys.argv[1], "from": sys.argv[2], "to": sys.argv[3]}))' "$1" "$JOB_LOG_REMOTE" "$f")" >/dev/null || return 1
    if grep -q '^FLEET_RESULT ' "$f"; then
      tail -c +"$(($3 + 1))" "$f" > "$4.part"
      if [ "$VERBOSE" = 1 ]; then cat "$4.part"; else grep -E "$KEY_LINES" "$4.part" || true; fi
      cat "$4.part" >> "$4"; rm -f "$4.part" "$f"
      return 0
    fi
    if [ "$(wc -c < "$f")" -gt "$size" ]; then size=$(wc -c < "$f"); still=0; else still=$((still + 1)); fi
    [ "$still" -lt 10 ] || return 1
    sleep "${IOS_FLEET_LOG_POLL_SECS:-30}"
  done
}

# The Macs to try, best first: connected, tagged ios, under the load line, with free CPU. Over the
# line, the load counts only in the share our processes hold of its runnable threads (host_load's
# ownThreads; scripts/lib/own-load.sh; 2026-11-08, a call app and security agents held this Mac's
# load at 40 to 80 for hours with a third of the CPU idle, so no fleet run could pick it). A Mac
# whose share is unknown and is over the line with free CPU is tried after the others: its own
# check (remote-run.sh) counts our share.
candidates() {
  local hosts loads
  hosts=$(op_again host_list '{}') || return 1
  loads=$(op host_load '{}') || loads='{"hosts":[]}'
  # A host whose load did not come back in time is asked once more.
  if printf '%s' "$loads" | js 'sys.exit(0 if any(not h.get("known") for h in d["hosts"]) else 1)'; then
    sleep 2; loads=$(op host_load '{}') || loads='{"hosts":[]}'
  fi
  # The fleet's answers go through files: host_list grew past the kernel's argument limit
  # (2026-11-04: "python3: Argument list too long", so no Mac could be picked).
  local hosts_f loads_f
  hosts_f=$(mktemp) loads_f=$(mktemp)
  printf '%s' "$hosts" > "$hosts_f"; printf '%s' "$loads" > "$loads_f"
  python3 - "$MAX_LOAD" "$hosts_f" "$loads_f" "$MIN_IDLE" <<'PY'
import json, os, sys
# Over the ceiling the whole load counts again, whoever holds it (scripts/lib/own-load.sh).
try:
    ceiling = float(os.environ.get("OWN_LOAD_CEILING") or 6)
except ValueError:
    ceiling = 6.0
cap = float(sys.argv[1]); min_idle = float(sys.argv[4]); hosts = json.load(open(sys.argv[2]))["hosts"]; loads = {h["host"]: h for h in json.load(open(sys.argv[3]))["hosts"]}
# host_list answers an agent compact rows ({tags, connected}); its whole card nests them under
# capabilities and connection (2026-11-22: the compact rows read as "no host tagged ios"). Read both.
def tags(h): return h.get("tags") or (h.get("capabilities") or {}).get("tags") or []
def connected(h): return h.get("connected") is True or (h.get("connection") or {}).get("connected") is True
# No host tagged ios at all (an offline one keeps its tags): nothing to wait for.
if not any("ios" in tags(h) for h in hosts):
    sys.exit(3)
rows = []
for h in hosts:
    if "ios" not in tags(h) or not connected(h):
        continue
    l = loads.get(h["host"], {})
    per = l.get("loadPerCpu")
    share = l.get("ownThreads") or {}
    if per is not None and cap < per <= ceiling and (share.get("others") or 0) > 0:
        whole = per
        per = round(per * share.get("ours", 0) / (share.get("ours", 0) + share["others"]), 2)
    else:
        whole = None
    busy = l.get("cpuBusy")
    idle = None if busy is None else (1 - busy) * 100
    free = None if busy is None else round((1 - busy) * (l.get("cpus") or 1), 1)
    note = f"{h['label']} ({h['host']}): " + (f"load {per} per CPU" if per is not None else "load unknown")
    if whole is not None:
        note += f" (our share of {whole})"
    if idle is not None:
        note += f", {round(idle)}% CPU idle" + (f" ({free} cores)" if l.get("cpus") else "")
    if per is None:
        print("SKIP\t" + note, file=sys.stderr); continue
    if idle is not None and idle < min_idle:
        print("SKIP\t" + note + f", under {min_idle:g}% idle", file=sys.stderr); continue
    if per > ceiling:
        print("SKIP\t" + note + f", over {ceiling:g} per CPU, where the whole load counts", file=sys.stderr); continue
    over = per > cap
    if over and idle is None:
        print("SKIP\t" + note + f", over {cap:g} per CPU", file=sys.stderr); continue
    if over:
        note += f", over {cap:g} per CPU: tried after the others, its own check counts our share of its load"
    # Under the line first; then most free cores; a Mac whose idle CPU did not come back after
    # those, least loaded first.
    rows.append(((over, free is None, -(free or 0), per), h["host"], note))
# Every other Mac first; this Walnut's own Mac only after them.
others = [r for r in rows if r[1] != "__local__"]
for per, host, note in sorted(rows, key=lambda r: (r[1] == "__local__", r[0])):
    if host == "__local__":
        note += "; no other iOS Mac can take the run" if not others else "; after the other Macs"
    print(host + "\t" + note)
PY
  local rc=$?
  rm -f "$hosts_f" "$loads_f"
  return $rc
}

[ -z "$HOST" ] || [ "${HOST#@}" = "$HOST" ] || [ "$HOST" = "@ios" ] || die "only @ios is a selector this script picks from; name a host instead" 64
# The Macs to try now, into PICKS; one that said busy last round goes after the others. The
# reasons a Mac was passed over are printed when they change (the load figures aside, which
# move every minute), so a long wait does not repeat the same lines.
SKIPS_SAID=""; BUSY_LAST=" "
# The Mac this script runs on when it is not this Walnut's own (a session on another fleet Mac):
# Walnut runs no copy or command there through itself (same_host), so it is never picked again
# (2026-12-02: a run from a session on another Mac picked that Mac and died "could not send the
# sources"). Found by the refused copy, as host_list does not say which host is this one.
SELF=" "
# Said with a wait when the computer this script runs on was the one left.
self_note() { [ "$SELF" = " " ] || printf '; never this computer (%s), where Walnut runs nothing through itself' "$(echo $SELF)"; }
pick() {
  if [ -n "$HOST" ] && [ "${HOST#@}" = "$HOST" ]; then
    PICKS=$(printf '%s\tnamed with --host\n' "$HOST"); return
  fi
  local skips key rc first="" last="" h n
  PICKS=$(candidates 2>"$LOCAL/.skips"); rc=$?
  [ "$rc" != 3 ] || die "no host in the fleet is tagged ios (host_list); name a Mac with --host" 69
  if [ "$rc" != 0 ]; then
    # Walnut kept dropping the answer (op_again gave up): no Mac this round, the wait goes on.
    if grep -qE "$OP_AGAIN_WHY" "$LOCAL/.skips"; then
      say "could not read the fleet now ($(grep -oE "$OP_AGAIN_WHY" "$LOCAL/.skips" | head -1)); no Mac this round"; PICKS=""; return
    fi
    cat "$LOCAL/.skips" >&2; die "could not read the fleet"
  fi
  skips=$(sed 's/^SKIP\t/ios-fleet: not using /' "$LOCAL/.skips")
  key=$(printf '%s' "$skips" | sed -E 's/[0-9]+(\.[0-9]+)?/N/g')
  if [ "$key" != "$SKIPS_SAID" ]; then [ -z "$skips" ] || printf '%s\n' "$skips" >&2; SKIPS_SAID=$key; fi
  while IFS=$'\t' read -r h n; do
    [ -n "$h" ] || continue
    case "$SELF" in *" $h "*) continue ;; esac
    case "$BUSY_LAST" in *" $h "*) last="$last$h"$'\t'"$n"$'\n' ;; *) first="$first$h"$'\t'"$n"$'\n' ;; esac
  done <<< "$PICKS"
  PICKS="$first$last"
}
dur() { if [ "$1" -ge 60 ]; then echo "$(($1 / 60)) min"; else echo "$1 s"; fi; }
WAIT_START=$(date +%s); WAIT_SAID=0
# A Mac whose queue keeps this run's place but that this round did not ask (its load kept it out
# of the picks) is asked for the place again, at most every KEEP_SECS, under the queue's
# 15 minutes after which a head that has not asked loses its turn.
KEEP_SECS=${IOS_FLEET_KEEP_SECS:-300}
keep_places() {
  local h now
  [ "$QUEUED_ON" != " " ] || return 0
  now=$(date +%s); [ $(( now - KEPT_AT )) -ge "$KEEP_SECS" ] || return 0
  KEPT_AT=$now
  # A Mac the last round asked (its try is an ask) needs none now; the next look starts afresh.
  for h in $QUEUED_ON; do
    case "$ASKED_NOW" in *" $h "*) continue ;; esac
    mac_sh "$h" "$(place_sh 'fleet_lent_lane "$HOME/.config/walnut/fleet.env" && fleet_keep_place "${D##*/}" "$D"')" 20000 \
      || say "could not ask $h's simulator queue to keep this run's place; its next try asks again"
  done
  ASKED_NOW=" "
}
# No Mac can take the run now ($1 says why): wait a turn, or give up once --wait is spent.
wait_turn() {
  local waited=$(( $(date +%s) - WAIT_START ))
  if [ "$waited" -ge "$WAIT_SECS" ]; then
    [ "$WAIT_SECS" -gt 0 ] && die "$1, and none could take it in the $(dur "$WAIT_SECS") this run waited; try again later, or pass --wait, --min-idle or --max-load" 75
    die "$1; try again later, or pass --wait, --min-idle or --max-load" 75
  fi
  keep_places
  if [ "$WAIT_SAID" = 0 ]; then
    say "$1; waiting for one (up to $(dur "$WAIT_SECS"), asking again every ${WAIT_POLL} s; --wait 0 does not wait)"; WAIT_SAID=1
  fi
  # Never past the end of the wait (the poll may be a fraction of a second in the tests).
  sleep "$(awk -v p="$WAIT_POLL" -v l=$(( WAIT_SECS - waited )) 'BEGIN { print (p < l ? p : l) }')"
}
# On the way out: this run's folder goes from every Mac the sources went to but that did not
# run it to the end (a busy one, a stopped run), and the scratch files here go.
SENT=" "; DONE_ON=""
# A command on Mac $1, in the foreground (a minute at most); its output is dropped.
mac_sh() {
  op host_exec "$(python3 -c 'import json,sys; print(json.dumps({"host": sys.argv[1], "argv": ["/bin/bash", "-c", sys.argv[2]], "timeout_ms": int(sys.argv[3])}))' "$1" "$2" "${3:-60000}")" >/dev/null 2>&1
}
# The shell words that run mac-share.sh's $1 (fleet_keep_place) on a Mac for this run's folder
# there, from the sources sent to it.
place_sh() {
  printf 'D="$HOME/%s"; S="$D/src/ios-native/tests/fleet/mac-share.sh"; [ -f "$S" ] && . "$S" && %s' "$REMOTE_REL" "$1"
}
# mac-share.sh's FLEET_LEAVE_SH, word for word (a test holds them equal): it gives the place back
# with no sent sources needed, so a folder whose sources are gone still leaves the queue.
LEAVE_SH='f="$D/queued"; if [ -f "$f" ]; then { read -r q; read -r l; read -r n; } < "$f"; [ -n "$q" ] && [ -f "$q" ] && [ -n "$n" ] && SIM_LANE="$l" bash "$q" leave "$n" >/dev/null 2>&1 </dev/null; rm -f "$f"; fi'

# The Macs whose lane queue keeps this run's place (remote-run.sh joined it there and said so in
# its result's "place"): the place is asked for again while the run waits, and taken back when
# the run gives up or runs elsewhere (2026-12-04: runs that never joined were refused "QUEUED:
# <name> is next" at every try, and tasks joined by hand and kept a trigger asking for them).
QUEUED_ON=" "; KEPT_AT=0; ASKED_NOW=" "
leave() {
  local h
  for h in $SENT; do
    [ "$h" != "$DONE_ON" ] || continue
    mac_sh "$h" "D=\"\$HOME/$REMOTE_REL\"; $LEAVE_SH; rm -rf \"\$D\"" || true
  done
  rm -f "$LOCAL/src.tgz" "$LOCAL/.op-args.json" "$LOCAL/.op-err" "$LOCAL/.read-err" "$LOCAL/.skips" "$LOCAL/.copy-err"
  rmdir "$LOCAL" 2>/dev/null || true
}
trap leave EXIT

# The sources: what git tracks plus new files not ignored, under ios-native, the shared
# script helpers the iOS scripts source, the Walnut Connect library the app's first build
# phase builds (native/walnut-connect: its Rust sources, or the stub without Rust), and every repo path the iOS sources name as a
# literal ("tests/fixtures/ask-list", "src/core/types.ts": tests read them through
# #filePath), so a test that starts reading another file takes it along by itself.
repo_refs() {
  grep -rhoE --include='*.swift' '"(src|web|tests|docs|scripts|packages|desktop|examples)/[A-Za-z0-9_./-]+"' "$ROOT/ios-native" \
    | tr -d '"' | sed 's:/*$::' | sort -u | while read -r p; do [ -e "$ROOT/$p" ] && printf '%s\n' "$p"; done
}
REFS=()
while IFS= read -r p; do REFS+=("$p"); done < <(repo_refs)
# Only the files the tree has now: a tracked file deleted in the working tree (not committed yet)
# is left out, as the build there would not see it either; tar would refuse the whole pack.
( cd "$ROOT" && git ls-files -co --exclude-standard -z -- ios-native native/walnut-connect scripts/lib ${REFS[@]+"${REFS[@]}"} \
    | while IFS= read -r -d '' f; do [ -e "$f" ] && printf '%s\0' "$f"; done | tar --null -T - -czf "$LOCAL/src.tgz" ) \
  || die "could not pack the sources"
say "packed $(du -h "$LOCAL/src.tgz" | cut -f1) of sources ($(git -C "$ROOT" rev-parse --short HEAD)$(git -C "$ROOT" status --porcelain -- ios-native | grep -q . && echo ', with uncommitted changes'))"

pick
while [ -z "$PICKS" ]; do
  wait_turn "no iOS Mac can take a run now (each is busy, offline, or has no simulator runtime)"
  pick
done
[ "$WAIT_SAID" = 0 ] || say "a Mac is free after $(( $(date +%s) - WAIT_START )) s of waiting"

q() { printf '%q ' "$@"; }
STATUS=1; FETCHED=1; RAN=0
while :; do
BUSY_NOW=" "
while IFS=$'\t' read -r H NOTE; do
  [ -n "$H" ] || continue
  say "using $NOTE"
  REMOTE="~/$REMOTE_REL"
  # A Mac that said busy before keeps the sources this run sent it: they go once.
  case "$SENT" in
    *" $H "*) say "the sources are already on $H from an earlier try" ;;
    *)
      SENT="$SENT$H "
      if ! sent=$(copy "$(python3 -c 'import json,sys; print(json.dumps({"from": sys.argv[1], "to_host": sys.argv[2], "to": sys.argv[3]}))' "$LOCAL/src.tgz" "$H" "$REMOTE/src.tgz")" 2>"$LOCAL/.copy-err"); then
        if [ "$H" != __local__ ] && grep -q same_host "$LOCAL/.copy-err"; then
          SELF="$SELF$H "; SENT=${SENT/ $H / }
          # A Mac named with --host (not the @ios selector, which picks the next one) is refused.
          [ -z "$HOST" ] || [ "${HOST#@}" != "$HOST" ] || die "$H is the computer this script runs on, where Walnut runs nothing through itself: name another Mac with --host, or run ios-native/tests/fleet/remote-run.sh here" 64
          say "not using $H: it is the computer this script runs on, where Walnut runs nothing through itself; trying the next Mac"
          continue
        fi
        cat "$LOCAL/.copy-err" >&2
        die "could not send the sources to $H"
      fi
      cat "$LOCAL/.copy-err" >&2
      say "$(printf '%s' "$sent" | js 'print(d.get("outcome") or "sent")')" ;;
  esac
  SCRIPT="${HERE_BECAUSE:+export SIM_LANE_B_HERE=$(q "$HERE_BECAUSE"); }D=\"\$HOME/$REMOTE_REL\"; mkdir -p \"\$D/src\" && tar -xzf \"\$D/src.tgz\" -C \"\$D/src\" && exec /bin/bash \"\$D/src/ios-native/tests/fleet/remote-run.sh\" \"\$D\" $(q "$MODE" ${FLAGS[@]+"${FLAGS[@]}"} --min-idle "$MIN_IDLE" --max-load "$MAX_LOAD" -- ${ARGS[@]+"${ARGS[@]}"})"
  START_ARGS=$(python3 -c 'import json,sys; print(json.dumps({"host": sys.argv[1], "argv": ["/bin/bash", "-c", sys.argv[2]], "background": True, "timeout_ms": 7200000}))' "$H" "$SCRIPT")
  # A start Walnut never received (hub_unreachable: "nothing ran"; needs_leader: this host's
  # replica refused it while the Mac's Walnut was away, so nothing reached the Mac) is asked
  # again, 10 s apart for up to AGAIN_TRIES times; one that may have reached the Mac (a timeout,
  # a lost answer) is not, so a run never starts twice (2026-11-08: the server was away for a
  # moment on a loaded Mac, and a run that had waited hours for a calm Mac gave up).
  for ((i = 1; i <= AGAIN_TRIES; i++)); do
    started=$(op host_exec "$START_ARGS" 2>"$LOCAL/.start-err") && break
    if [ "$i" -lt "$AGAIN_TRIES" ] && { { grep -q 'hub_unreachable' "$LOCAL/.start-err" && grep -q 'nothing ran' "$LOCAL/.start-err"; } || grep -q 'needs_leader' "$LOCAL/.start-err"; }; then
      why=$(grep -oE 'hub_unreachable|needs_leader' "$LOCAL/.start-err" | head -1)
      say "host_exec: Walnut did not take the start ($why, nothing ran); asking again in ${IOS_FLEET_RETRY_SECS:-10} s"
      sleep "${IOS_FLEET_RETRY_SECS:-10}"; continue
    fi
    cat "$LOCAL/.start-err" >&2
    die "could not start the run on $H"
  done
  JOB=$(printf '%s' "$started" | js 'print(d.get("jobId") or "")')
  [ -n "$JOB" ] || die "host_exec gave no job id: $started"
  say "running on $H as job $JOB (host_exec_stop stops it)"
  # Ctrl-C or a stop here stops the run there too.
  trap 'op host_exec_stop "{\"host\":\"$H\",\"job_id\":\"$JOB\"}" >/dev/null 2>&1; say "stopped job $JOB on $H"; exit 130' INT TERM HUP
  OFF=0; FAILS=0; SAME=0; LOG="$LOCAL/run.log"; : > "$LOG"
  # Every byte of the log, to its end after the run stops: the result line is the last one.
  # The terminal gets the lines that matter (a test run prints megabytes of app logs);
  # --verbose prints everything. The whole log is run.log either way.
  while :; do
    # The answer whole (`_full`): this loop reads it as data, and an agent's shortened answer
    # leaves a long line out (2026-11-24: a 256 KB xcodebuild line read the same 4 KB 7,700 times).
    if ! got=$(op host_exec_read "{\"host\":\"$H\",\"job_id\":\"$JOB\",\"offset\":$OFF,\"wait_ms\":15000,\"_full\":true}" 2>"$LOCAL/.read-err"); then
      if grep -q 'unknown_job' "$LOCAL/.read-err"; then
        # The Mac no longer holds the job (its daemon was replaced, or the run ended over an
        # hour ago), but the job's log stays in this task's folder there: read the rest from it.
        say "$H no longer holds job $JOB; reading the rest of its log file there"
        job_log_rest "$H" "$JOB" "$OFF" "$LOG" || die "job $JOB on $H left no result line in its log; it is $JOB_LOG_REMOTE there"
        break
      fi
      cat "$LOCAL/.read-err" >&2
      # Walnut or the Mac out of reach for a while: the run goes on there; say how to read it.
      FAILS=$((FAILS + 1))
      [ "$FAILS" -lt 60 ] || die "lost $H for 5 minutes; job $JOB may still run there: host_exec_read {\"host\":\"$H\",\"job_id\":\"$JOB\"}; its log stays there as ~/.local/state/open-walnut/tasks/$TASK_ID/host-exec/$JOB.log"
      sleep 5; continue
    fi
    FAILS=0
    NEXT=$(printf '%s' "$got" | js 'print(d.get("nextOffset", 0))')
    # A read that did not move shows what an earlier one showed: kept once.
    if [ "$NEXT" != "$OFF" ]; then
      printf '%s' "$got" | js 'sys.stdout.write(d.get("output") or "")' >> "$LOG.part"
      if [ "$VERBOSE" = 1 ]; then cat "$LOG.part"; else grep -E "$KEY_LINES" "$LOG.part" || true; fi
      cat "$LOG.part" >> "$LOG"; rm -f "$LOG.part"
    fi
    printf '%s' "$got" | js 'sys.exit(0 if d.get("running") or d.get("nextOffset", 0) < d.get("outputBytes", 0) else 1)' || break
    # An ended job whose reads stop moving: read the rest from its log file there, never spin.
    if [ "$NEXT" = "$OFF" ] && printf '%s' "$got" | js 'sys.exit(1 if d.get("running") else 0)'; then
      SAME=$((SAME + 1))
      if [ "$SAME" -ge 3 ]; then
        say "reads of job $JOB stopped moving at offset $OFF; reading the rest of its log file there"
        job_log_rest "$H" "$JOB" "$OFF" "$LOG" || die "job $JOB on $H left no result line in its log; it is $JOB_LOG_REMOTE there"
        break
      fi
    else SAME=0; fi
    OFF=$NEXT
  done
  trap - INT TERM HUP
  RES=$(grep '^FLEET_RESULT ' "$LOG" | tail -1 | cut -d' ' -f2-)
  if [ -z "$RES" ]; then
    # A read Walnut shortened ("... [Walnut cut: N more characters]") can glue the result line to the
    # line before it (2026-11-24: a passed UI run came back with no result and no screenshots): read the
    # job's whole log from its file there instead of the stream.
    say "the streamed log has no whole result line; reading job $JOB's log file on $H"
    : > "$LOG.file"
    if job_log_rest "$H" "$JOB" 0 "$LOG.file"; then mv "$LOG.file" "$LOG"; RES=$(grep '^FLEET_RESULT ' "$LOG" | tail -1 | cut -d' ' -f2-); fi
    rm -f "$LOG.file"
  fi
  [ -n "$RES" ] || die "the run on $H ended without a result line; its log: $LOG"
  STATUS=$(printf '%s' "$RES" | js 'print(d["exit"])')
  STATE=$(printf '%s' "$RES" | js 'print(d["state"])')
  # It refused to start (its BUSY line above says why: another run, its load, Simulator
  # open): the next Mac, or this one's turn after a wait.
  if [ "$STATE" = busy ]; then
    BUSY_NOW="$BUSY_NOW$H "; ASKED_NOW="$ASKED_NOW$H "
    PLACE=$(printf '%s' "$RES" | js 'print(d.get("place") or "")')
    [ -n "$PLACE" ] || QUEUED_ON=${QUEUED_ON/ $H / }
    if [ -n "$PLACE" ]; then
      case "$QUEUED_ON" in *" $H "*) ;; *) QUEUED_ON="$QUEUED_ON$H " ;; esac
      say "$H is busy (see its BUSY line above); this run keeps its place in its simulator queue ($PLACE); trying the next Mac"
    else
      say "$H is busy (see its BUSY line above); trying the next Mac"
    fi
    continue
  fi
  RAN=1; DONE_ON=$H; QUEUED_ON=${QUEUED_ON/ $H / }
  VERSIONS=$(printf '%s' "$RES" | js 'print(" and ".join(x for x in (("Xcode " + d["xcode"]) if d.get("xcode") else "", d.get("runtime") or "") if x))')
  [ -z "$VERSIONS" ] || say "ran with $VERSIONS on $H"
  TIMES=$(printf '%s' "$RES" | js 'print("%s s there, %s to %s%s" % (d["secs"], d.get("startedAt", "?"), d.get("endedAt", "?"), (" (xcodebuild %s s)" % d["xcodeSecs"]) if "xcodeSecs" in d else "") if "secs" in d else "")')
  [ -z "$TIMES" ] || say "took $TIMES"
  FETCH=$(python3 -c 'import json,sys; print(json.dumps({"from_host": sys.argv[1], "from": sys.argv[2], "to": sys.argv[3]}))' "$H" "$REMOTE/out.tgz" "$LOCAL/out.tgz")
  FETCHED=1
  if [ "$(printf '%s' "$RES" | js 'print(d.get("bytes", 0))')" != 0 ]; then
    if ! { copy "$FETCH" >/dev/null && tar -xzf "$LOCAL/out.tgz" -C "$LOCAL"; }; then
      FETCHED=0
      say "could not bring the results back from $H; they stay there until fetched: walnut tools call host_copy '$FETCH' && tar -xzf '$LOCAL/out.tgz' -C '$LOCAL'"
    fi
  fi
  # The run's folder on the Mac goes only once its results are here.
  if [ "$FETCHED" = 1 ]; then
    CLEANUP="rm -rf \"\$HOME/$REMOTE_REL\""
    [ "$CLEAN" = 1 ] && CLEANUP="$CLEANUP \"\$HOME/.local/state/open-walnut/tasks/$TASK_ID/ios-fleet/DerivedData\""
    op host_exec "$(python3 -c 'import json,sys; print(json.dumps({"host": sys.argv[1], "argv": ["/bin/bash", "-c", sys.argv[2]], "timeout_ms": 60000}))' "$H" "$CLEANUP")" >/dev/null || true
  fi
  break
done <<< "$PICKS"
[ "$RAN" = 0 ] || break
BUSY_LAST=$BUSY_NOW
wait_turn "every iOS Mac that could take it is busy$(self_note)"
pick
while [ -z "$PICKS" ]; do wait_turn "no iOS Mac can take a run now (each is busy, offline, or has no simulator runtime)$(self_note)"; pick; done
done

if [ -f "$LOCAL/out/summary.json" ]; then
  python3 - "$LOCAL/out/summary.json" <<'PY' >&2
import json, sys
s = json.load(open(sys.argv[1]))
print("ios-fleet: %s: %s passed, %s failed, %s skipped of %s" % (s.get("result"), s.get("passedTests"), s.get("failedTests"), s.get("skippedTests"), s.get("totalTestCount")))
for f in (s.get("testFailures") or [])[:10]:
    print("  FAIL %s: %s" % (f.get("testIdentifierString") or f.get("testName"), (f.get("failureText") or "")[:200]))
PY
fi
if [ "$FETCHED" = 0 ]; then
  # The run ended there, but nothing of it is here: not a pass for the caller.
  say "the run ended with exit $STATUS on $H, but its results are still there (see above); only its log is here: $LOCAL/run.log"
  exit 74
fi
say "results: $LOCAL$([ -f "$LOCAL/out/run.mp4" ] && echo " (video: $LOCAL/out/run.mp4)")"
exit "$STATUS"
}
