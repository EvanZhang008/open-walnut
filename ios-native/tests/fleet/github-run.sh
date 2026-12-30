#!/bin/bash
# The GitHub half of scripts/ios-fleet-test.sh: run the iOS app's tests on a GitHub macOS runner,
# through the workflow .github/workflows/ios-fleet.yml, from a host where `gh` is signed in. To its
# caller it is a run like remote-run.sh: started through host_exec in <run-dir>, it prints what
# happens, leaves <run-dir>/out.tgz (out/summary.json, out/attachments/, out/run.mp4) and ends with
# `FLEET_RESULT {json}`.
#
#   github-run.sh <run-dir> <sha> <unit|ui|build|run> [--video] [--stub] [--server FIXTURE]
#                 [--runner macos-26|macos-26-intel|xcode-27] [-- ARGS...]
#
# The same tests go to two Apple silicon runners at once, macos-26 (Xcode 26) and xcode-27 (GitHub's Xcode
# 27 image, macOS 27): the first of the two to get a runner is the run, the other is cancelled at once
# (IOS_FLEET_GH_SECOND_AFTER, 0: the seconds the second one waits). A run in line holds none of the
# account's five macOS places. Measured on 2026-12-24 over 15 pairs sent 120 s apart: 11 got a runner, after
# 8 min in the middle and 25 at most, and each of the two won about half; the same UI tests gave the same
# results on both. GitHub gives up on a run that got no runner after 15 to 60 min; when it gave up on
# both, they are sent again while IOS_FLEET_GH_AGAIN_SECS (2700) have not passed.
# --runner names the one runner it may use, so no second is sent: macos-26, xcode-27, or macos-26-intel,
# which is slow (2026-12-23: it built the app in 54 min against 20 and ran the same tests 4 to 7 times
# slower, so neither a unit nor a ui run ended within the workflow's 75 min). All three are standard
# runners, free on a public repo. The result line names the runner it ran on.
#
# <sha> is a commit of GitHub's main: the workflow runs no other (a runner tests only what is public
# already, and pushing a task's unlanded work to be tested is a public push, which is not this
# script's to make). --server runs the UI tests against a throwaway Walnut on the runner (the
# Playwright plugin fixture FIXTURE, test data only), paired with a device token it issues.
#
# A run of the same tests (the commit, the mode, the tests, the options and the runner: the key at the
# end of its name) that GitHub already holds, queued or running, from this task or another, is followed
# instead of dispatched again: a new dispatch waits at the back of GitHub's line (2026-12-23: one
# task's unit run, cancelled and dispatched again, waited 33 to 36 min each of three times). A stop
# cancels the run only when no other caller follows it; one still waiting for a runner holds none of
# the five macOS places, so it keeps its place in line IOS_FLEET_GH_ADOPT_SECS (300) for a caller that
# asks for it again. Callers of the same tests share both runs of a race and its outcome: one dispatches
# at a time, the first to see a runner given writes the winner down (<FOLLOW_DIR>/<loser>/.lost), and the
# last of them to leave the loser cancels it, by its run id; a caller that named that runner keeps it.
# IOS_FLEET_GH_FOLLOW=0 always dispatches runs of its own.
#
# Exit: the tests' own status, 69 `gh` is missing or not signed in, 64 a wrong option, 1 the run did
# not start, did not finish in time, or left no result.
# Knobs for the tests: GH (the gh command), IOS_FLEET_GITHUB_REPO (owner/name), IOS_FLEET_GH_POLL_SECS
# (between looks at the run, 30), IOS_FLEET_GH_FIND_SECS (how long to look for the dispatched run,
# 300, looking every IOS_FLEET_GH_FIND_POLL_SECS, 3), IOS_FLEET_GH_MAX_SECS (how long to follow
# it, 6600: under host_exec's 2 hours for a job, both runs together), IOS_FLEET_GH_RUNNER (as --runner).
set -uo pipefail
{

GH=${GH:-gh}
REPO=${IOS_FLEET_GITHUB_REPO:-EvanZhang008/open-walnut}
WORKFLOW=ios-fleet.yml
# The id of the run of WORKFLOW named $1 (its run-name), or nothing. With $2 (the dispatch time,
# UTC ISO, taken before it): also the one run created since then that still has the bare workflow name, as GitHub
# lists a dispatched run waiting for a runner before it fills in its run-name (2026-12-20: a run
# queued for a macOS runner was never found, and the caller gave up after 300 s); two such runs
# are not told apart, and neither is taken. One a caller here already follows is not this caller's.
find_run() {
  "$GH" run list -R "$REPO" -w "$WORKFLOW" -e workflow_dispatch -L 50 --json databaseId,displayTitle,createdAt 2>/dev/null \
    | FOLLOW_DIR="$FOLLOW_DIR" python3 -c 'import json, os, sys
try: runs = json.load(sys.stdin)
except ValueError: runs = []
title, since = sys.argv[1], (sys.argv[2] if len(sys.argv) > 2 else "")
named = next((str(r["databaseId"]) for r in runs if r.get("displayTitle") == title), "")
from datetime import datetime, timedelta
def at(t):
    try: return datetime.strptime(str(t), "%Y-%m-%dT%H:%M:%SZ")
    except ValueError: return None
# Ten seconds of slack between this clock and the one at GitHub.
start = at(since) - timedelta(seconds=10) if at(since) else None
bare = [r for r in runs if start and r.get("displayTitle") == "iOS fleet run"
        and at(r.get("createdAt")) and at(r.get("createdAt")) >= start
        and not os.path.isdir(os.path.join(os.environ["FOLLOW_DIR"], str(r.get("databaseId"))))]
print(named or (str(bare[0]["databaseId"]) if len(bare) == 1 else ""))' "$@"
}
# True when run $1 is one these callers dispatched: marked so (<FOLLOW_DIR>/<run id>/.ours) by the id gh
# printed at its dispatch, or its name ends with the key of $2, the name it was given. A run found only
# by its time may be another host's: it is never cancelled.
ours() {
  [ ! -e "$FOLLOW_DIR/$1/.ours" ] || return 0
  local t="" n
  for n in 1 2 3; do t=$("$GH" run view "$1" -R "$REPO" --json displayTitle 2>/dev/null); [ -z "$t" ] || break; sleep "$n"; done
  case $t in *"-k${2##*-k}\""*) mark_ours "$1" ;; *) return 1 ;; esac
}
# The run id in what gh said to a dispatch.
run_id_in() { sed -nE "s|.*/actions/runs/([0-9]+).*|\1|p" | head -1; }
mark_ours() { mkdir -p "$FOLLOW_DIR/$1" 2>/dev/null && : > "$FOLLOW_DIR/$1/.ours"; }
# The callers that follow a run: <FOLLOW_DIR>/<run id>/<pid>, holding the caller's start time (a pid
# used again later is not that caller).
FOLLOW_DIR=${IOS_FLEET_GH_FOLLOW_DIR:-$HOME/.cache/ios-fleet-gh/follow}
started_at() { LC_ALL=C ps -o lstart= -p "$1" 2>/dev/null | tr -s ' '; }
# True while a caller other than $2 follows run $1; files of callers gone are removed.
followed() {
  local f p
  for f in "$FOLLOW_DIR/$1"/*; do
    [ -f "$f" ] || continue
    p=${f##*/}; [ "$p" != "${2:-}" ] || continue
    if [ -n "$(started_at "$p")" ] && [ "$(started_at "$p")" = "$(cat "$f" 2>/dev/null)" ]; then return 0; fi
    rm -f "$f"
  done
  return 1
}
# A run's status on GitHub (queued, in_progress, completed...), or nothing when gh could not say.
run_status() {
  "$GH" run view "$1" -R "$REPO" --json status 2>/dev/null | python3 -c 'import json, sys
try: print(json.load(sys.stdin).get("status", ""))
except ValueError: print("")'
}
# The cancel a stop or a lost race starts (see cancel_later): `--cancel-run <run id or ""> <run name> <caller pid> [file]`.
# With no id: the one in the file (gh's answer to the dispatch), else the run of that name, looked for
# IOS_FLEET_GH_LATE_SECS (2400): GitHub may list a run in line without its name for minutes.
# A run it cancels is marked first (<FOLLOW_DIR>/<run id>/.cancelled), so no caller here takes it up
# while GitHub still lists it running (its last steps run after a cancel too).
if [ "${1:-}" = --cancel-run ]; then
  id=${2:-}
  late=$(( $(date +%s) + ${IOS_FLEET_GH_LATE_SECS:-2400} )); n=0
  while [ -z "$id" ]; do
    [ ! -s "${5:-}" ] || { id=$(run_id_in < "$5"); [ -z "$id" ] || { mark_ours "$id"; echo "$id" > "$FOLLOW_DIR/key-${3##*-k}"; break; }; }
    id=$(find_run "$3")
    [ -z "$id" ] && [ "$(date +%s)" -lt "$late" ] || break
    n=$((n + 1)); [ "$n" -gt 6 ] && sleep "${IOS_FLEET_GH_FIND_POLL_SECS:-30}" || sleep "${IOS_FLEET_GH_FIND_POLL_SECS:-5}"
  done
  [ -z "${5:-}" ] || rm -f "$5"
  [ -n "$id" ] || exit 0
  end=$(( $(date +%s) + ${IOS_FLEET_GH_ADOPT_SECS:-300} ))
  while [ ! -e "$FOLLOW_DIR/$id/.cancelled" ]; do
    ! followed "$id" "${4:-}" || exit 0
    st=$(run_status "$id")
    [ "$st" != completed ] || exit 0
    # Still waiting for a runner (or gh could not say): it keeps its place for a caller a while.
    if { [ "$st" = queued ] || [ -z "$st" ]; } && [ "$(date +%s)" -lt "$end" ]; then
      sleep "${IOS_FLEET_GH_ADOPT_POLL_SECS:-10}"; continue
    fi
    break
  done
  ours "$id" "$3" || exit 0
  mkdir -p "$FOLLOW_DIR/$id" 2>/dev/null && : > "$FOLLOW_DIR/$id/.cancelled"
  for _ in 1 2 3 4 5 6 7 8 9 10; do
    ! "$GH" run cancel "$id" -R "$REPO" >/dev/null 2>&1 || exit 0
    [ "$(run_status "$id")" != completed ] || exit 0
    sleep "${IOS_FLEET_GH_ADOPT_POLL_SECS:-10}"
  done
  exit 0
fi
# The run GitHub holds for key $1, queued or running, or nothing: the one this host last dispatched
# or followed for it (<FOLLOW_DIR>/key-<key>; GitHub may list a queued run without its name for
# minutes), else the one its list names, a running one before a queued one. Never one marked cancelled.
find_twin() {
  local rec
  rec=$(cat "$FOLLOW_DIR/key-$1" 2>/dev/null)
  if [[ "$rec" =~ ^[0-9]+$ ]] && [ ! -e "$FOLLOW_DIR/$rec/.cancelled" ]; then
    # No answer from gh says nothing about the run: ask again, then take it as live.
    local st="" n
    for n in 1 2 3; do st=$(run_status "$rec"); [ -z "$st" ] || break; sleep "$n"; done
    case ${st:-queued} in queued|in_progress|waiting|pending|requested) echo "$rec"; return 0 ;; esac
  fi
  "$GH" run list -R "$REPO" -w "$WORKFLOW" -e workflow_dispatch -L 50 --json databaseId,displayTitle,status,createdAt 2>/dev/null \
    | python3 -c 'import json, os, sys
try: runs = json.load(sys.stdin)
except ValueError: runs = []
end, marks = "-k" + sys.argv[1], sys.argv[2]
live = sorted((r for r in runs if str(r.get("displayTitle", "")).endswith(end)
               and r.get("status") in ("queued", "in_progress", "waiting", "pending", "requested")
               and not os.path.exists(os.path.join(marks, str(r.get("databaseId")), ".cancelled"))),
              key=lambda r: (r.get("status") == "in_progress", str(r.get("createdAt", ""))), reverse=True)
print(str(live[0]["databaseId"]) if live else "")' "$1" "$FOLLOW_DIR"
}

RUN_DIR=${1:?run dir}; SHA=${2:?sha}; MODE=${3:?mode}; shift 3
VIDEO=false; STUB=false; SERVER=""
# The workflow's runners: Apple silicon by default, then GitHub's Xcode 27 image; Intel when asked for.
DEFAULT_RUNNER=macos-26; INTEL_RUNNER=macos-26-intel; XCODE_RUNNER=xcode-27
RUNNER=${IOS_FLEET_GH_RUNNER:-}
while [ $# -gt 0 ]; do
  case $1 in
    --video) VIDEO=true ;;
    --stub) STUB=true ;;
    --server) SERVER=${2:-}; shift ;;
    --runner) RUNNER=${2:-none}; shift ;;
    --) shift; break ;;
    *) echo "github-run: unknown option $1" >&2; exit 64 ;;
  esac
  shift
done
# The runner that races the first while it has none; none when the caller named the one to use.
NEXT_RUNNER=""
[ -n "$RUNNER" ] || { RUNNER=$DEFAULT_RUNNER; NEXT_RUNNER=$XCODE_RUNNER; }
POLL=${IOS_FLEET_GH_POLL_SECS:-30}
FIND_SECS=${IOS_FLEET_GH_FIND_SECS:-300}
FIND_POLL=${IOS_FLEET_GH_FIND_POLL_SECS:-3}
MAX_SECS=${IOS_FLEET_GH_MAX_SECS:-6600}
SECOND_AFTER=${IOS_FLEET_GH_SECOND_AFTER:-0}
AGAIN_SECS=${IOS_FLEET_GH_AGAIN_SECS:-2700}   # later than this, too little of MAX_SECS is left for a run
ROUND=0   # how many races were started
GAVE_UP_SECS=${IOS_FLEET_GH_GAVE_UP_SECS:-600}   # a run over sooner failed for another reason: not sent again
# The run's name on GitHub: the task and this run's folder (<UTC time>-<pid>), so no other run has it.
NAME=$(printf '%s' "$RUN_DIR" | sed -nE 's|.*/tasks/([^/]+)/ios-fleet/([^/]+)/?$|\1-\2|p')
[ -n "$NAME" ] || NAME=$(basename "$RUN_DIR")
NAME=$(printf '%s' "$NAME" | tr -c 'A-Za-z0-9._-' '-' | cut -c1-100)
OUT="$RUN_DIR/out"
T0=$(date +%s); STARTED_AT=$(date -u +%Y-%m-%dT%H:%M:%SZ)
URL=""; ENDED=0

say() { echo "github-run: $*" >&2; }
# The result line the caller reads, as remote-run.sh writes it, with the run's address on GitHub, and
# `ended` once GitHub said the run was over: a caller that stopped waiting before has not heard how it went.
result() { # $1 = exit status, $2 = state word, $3 = the runner's own FLEET_RESULT JSON (or empty)
  python3 - "$1" "$2" "${3:-}" "$RUN_DIR/out.tgz" "$URL" "$STARTED_AT" "$(( $(date +%s) - T0 ))" "$RUNNER" "$ENDED" <<'PY'
import json, os, sys, time
status, state, inner, out, url, started, secs, runner, ended = sys.argv[1:10]
r = {}
try:
    r = json.loads(inner) if inner else {}
except ValueError:
    r = {}
keep = {k: r[k] for k in ("xcode", "runtime", "passed", "failed", "skipped", "xcodeSecs") if k in r}
line = {"exit": int(status), "state": state, "out": out, "bytes": os.path.getsize(out) if os.path.exists(out) else 0,
        "udid": r.get("udid", ""), "xcode": keep.pop("xcode", ""), "runtime": keep.pop("runtime", ""),
        "startedAt": started, "endedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "secs": int(secs),
        "place": "", "where": "github", "url": url, "runner": runner, "ended": ended == "1"}
line.update(keep)
print("FLEET_RESULT " + json.dumps(line, separators=(",", ":")))
PY
}
fail() { say "$2"; result "$1" "${3:-failed}"; exit "$1"; }

case $MODE in unit|ui|build|run) ;; *) fail 64 "unknown mode $MODE (unit, ui, build, run)" ;; esac
[[ "$SHA" =~ ^[0-9a-f]{40}$ ]] || fail 64 "the commit must be a whole sha of GitHub's main"
[[ "$SERVER" =~ ^[a-z-]*$ ]] || fail 64 "--server takes a fixture name (lower-case letters and dashes)"
case $RUNNER in "$DEFAULT_RUNNER"|"$INTEL_RUNNER"|"$XCODE_RUNNER") ;; *) fail 64 "--runner takes $DEFAULT_RUNNER, $INTEL_RUNNER or $XCODE_RUNNER" ;; esac
[ -z "$SERVER" ] || [ "$MODE" = ui ] || fail 64 "--server pairs a ui run to a throwaway Walnut: use it with ui"
command -v "$GH" >/dev/null 2>&1 || fail 69 "gh is not on this host; a GitHub run is dispatched from a host where gh is signed in" missing
# The token itself, read on this host: `gh auth status` asks GitHub, and calls a good sign-in invalid while
# GitHub refuses the account's calls over its hourly limit.
"$GH" auth token -h github.com >/dev/null 2>&1 || fail 69 "gh is not signed in to github.com on this host (gh auth login)" missing
command -v python3 >/dev/null 2>&1 || fail 69 "python3 is not on this host" missing
ARGS_JSON=$(python3 -c 'import json, sys; print(json.dumps(sys.argv[1:]))' "$@")
# The key of what it tests, at the end of its name (see the head of this file).
# This host's name is in it: callers on another host keep their own followers, so they never share a run.
NAME=$(printf '%s' "$NAME" | cut -c1-88)
name_for_runner() { # $1 = the runner; sets KEY and TITLE
  KEY=$(printf '%s\n' "$SHA" "$MODE" "$ARGS_JSON" "$VIDEO" "$STUB" "$SERVER" "$1" "$(uname -n)" | python3 -c 'import hashlib, sys; print(hashlib.sha1(sys.stdin.buffer.read()).hexdigest()[:10])')
  TITLE="iOS fleet run $NAME-k$KEY"
}

# A stop of this job (host_exec_stop, the caller's Ctrl-C) cancels the run on GitHub too: a runner
# nobody reads any more is a macOS runner the next run waits for. The cancel runs in a session of
# its own, as host_exec_stop kills the job's whole process group 3 s after its TERM, and finds the
# run by its name when the stop came before the run was found. Every wait is `sleep & wait`, so the
# TERM is handled at once.
# The cancel runs from a copy of this script: the caller removes the run's folder, this script
# with it, as soon as the job has stopped.
cancel_later() { # $1 = the run's id, empty while it is not found yet, $2 = its name, $3 = gh's answer (a file)
  local me
  me=$(mktemp "${TMPDIR:-/tmp}/github-run-cancel.XXXXXX") && cp "$0" "$me" || return 0
  if command -v perl >/dev/null 2>&1; then
    perl -MPOSIX -e 'POSIX::setsid(); exec @ARGV' /bin/bash -c '/bin/bash "$1" --cancel-run "$2" "$3" "$4" "$5"; rm -f "$1"' _ "$me" "$1" "$2" "$$" "${3:-}" </dev/null >/dev/null 2>&1 9>&- &
  else
    /bin/bash -c '/bin/bash "$1" --cancel-run "$2" "$3" "$4" "$5"; rm -f "$1"' _ "$me" "$1" "$2" "$$" "${3:-}" </dev/null >/dev/null 2>&1 9>&- &
  fi
}
cancel() {
  [ -z "$NAP_PID" ] || kill "$NAP_PID" 2>/dev/null
  unfollow_all
  local i=0 what=""
  while [ "$i" -lt "$N" ]; do
    if [ "${LIVE[$i]}" = 1 ]; then cancel_later "${IDS[$i]}" "${TITLES[$i]}"; what="${what:+$what and }${IDS[$i]}"
    # A run another one beat: this stop may have ended its canceller before that had a session of its own.
    elif [ -e "$FOLLOW_DIR/${IDS[$i]}/.cancelled" ]; then cancel_later "${IDS[$i]}" "${TITLES[$i]}"; fi
    i=$((i + 1))
  done
  [ -z "$PENDING" ] || { cancel_later "" "$PENDING" "$ANSWER"; what="${what:+$what and the run }named \"$PENDING\""; }
  say "stopped; cancelling the run ${what:-(none left)} on GitHub"
  exit 143
}
NAP_PID=""
nap() { sleep "$1" & NAP_PID=$!; wait "$NAP_PID"; }
# The runs this caller waits for, one or, while neither has a runner, two: their ids, runners, names,
# whether each was dispatched by another caller, and whether it is still in the race. PENDING is the
# name of a run dispatched and not found yet, ANSWER the file of gh's words to that dispatch.
N=0; IDS=(); RUNNERS=(); TITLES=(); TWINS=(); LIVE=(); SAID=(); PENDING=""; ANSWER=""
# This caller follows a run (see followed): a stop of another caller leaves it to this one.
follow() { mkdir -p "$FOLLOW_DIR/$1" 2>/dev/null && started_at $$ > "$FOLLOW_DIR/$1/$$"; }
unfollow() { rm -f "$FOLLOW_DIR/$1/$$"; }
unfollow_all() { local i=0; while [ "$i" -lt "$N" ]; do unfollow "${IDS[$i]}"; i=$((i + 1)); done; }
trap cancel HUP INT TERM
trap unfollow_all EXIT
mkdir -p "$RUN_DIR"

# One caller of this host at a time looks for a run to follow, dispatches one and finds it: callers
# that shared a run see it get no runner at the same moment, and each would dispatch the next one.
# The lock is on this shell's fd 9, so it is gone with the shell however that ends.
lock_dispatch() {
  local f="$FOLLOW_DIR/dispatch.lock" l0
  mkdir -p "$FOLLOW_DIR" 2>/dev/null; { : >> "$f"; } 2>/dev/null || return 0
  exec 9>> "$f"; l0=$(date +%s)
  until python3 -c 'import fcntl, sys
try: fcntl.flock(9, fcntl.LOCK_EX | fcntl.LOCK_NB)
except OSError: sys.exit(1)'; do
    [ $(( $(date +%s) - l0 )) -lt $(( FIND_SECS + 60 )) ] || { say "another caller here has been dispatching for $(( FIND_SECS / 60 + 1 )) min; going on without waiting for it"; break; }
    nap 1
  done
}
unlock_dispatch() { exec 9>&-; }

# Enter the run $1 on the runner $2 into the race; $3 its name, $4 1 when another caller dispatched it.
enter() {
  IDS[$N]=$1; RUNNERS[$N]=$2; TITLES[$N]=$3; TWINS[$N]=$4; LIVE[$N]=1; SAID[$N]=""
  N=$((N + 1))
  follow "$1"
  # The two runs of a race name each other: a caller that joins either one never adds a third.
  [ "$N" != 2 ] || { echo "$1" > "$FOLLOW_DIR/${IDS[0]}/.pair"; echo "${IDS[0]}" > "$FOLLOW_DIR/$1/.pair"; }
  say "run https://github.com/$REPO/actions/runs/$1"
}

# The tests on the runner $1, entered into the race: a run GitHub already holds, or one of its own
# (never one of its own with $2 = held). Fails, with WHY, when there is none.
take_run() {
  local label=$1 a0 at id="" twin="" older="" took=0 runner_f=()
  lock_dispatch
  name_for_runner "$label"
  # The default runner is the workflow's own default: a workflow older than its runner input still
  # takes the dispatch, so only another runner is named.
  [ "$label" = "$DEFAULT_RUNNER" ] || { runner_f=(-f runner="$label"); older="; main's $WORKFLOW may have no runner input yet"; }
  [ "${IOS_FLEET_GH_FOLLOW:-1}" = 0 ] || twin=$(find_twin "$KEY")
  if [ -n "$twin" ]; then
    id=$twin
    say "GitHub already holds this run (the same commit, mode, tests and runner): following https://github.com/$REPO/actions/runs/$id instead of dispatching another"
  elif [ "${2:-}" = held ]; then
    WHY="GitHub holds no run of these tests on $label"; unlock_dispatch; return 1
  else
    a0=$(date +%s); at=$(date -u +%Y-%m-%dT%H:%M:%SZ); PENDING=$TITLE
    ANSWER=$(mktemp "${TMPDIR:-/tmp}/github-run-answer.XXXXXX") || ANSWER=/dev/null
    "$GH" workflow run "$WORKFLOW" -R "$REPO" --ref main -f sha="$SHA" -f mode="$MODE" -f args="$ARGS_JSON" \
      -f video="$VIDEO" -f stub="$STUB" -f server="$SERVER" -f name="$NAME-k$KEY" ${runner_f[@]+"${runner_f[@]}"} > "$ANSWER" 2>&1 || took=1
    cat "$ANSWER" >&2
    if [ "$took" = 1 ]; then
      WHY="GitHub did not take the dispatch of $WORKFLOW on $label (see gh's words above$older)"
      PENDING=""; [ "$ANSWER" = /dev/null ] || rm -f "$ANSWER"; unlock_dispatch; return 1
    fi
    say "asked GitHub for a macOS runner ($label): $WORKFLOW at main ${SHA:0:12}, $MODE${ARGS_JSON:+ $ARGS_JSON}"
    # gh prints the new run's address (2.87 and later). An older one answers no id: the run is found by
    # its name (the workflow's run-name), which no other run has (the task and this run's own folder),
    # or while it waits for a runner by its time.
    id=$(run_id_in < "$ANSWER")
    [ -z "$id" ] || mark_ours "$id"
    while [ -z "$id" ]; do
      id=$(find_run "$TITLE" "$at")
      [ -z "$id" ] || break
      # Not found in time: a run that shows up later is cancelled too, as nobody would read it.
      if [ $(( $(date +%s) - a0 )) -ge "$FIND_SECS" ]; then
        cancel_later "" "$TITLE"
        WHY="GitHub listed no run named \"$TITLE\" in $FIND_SECS s after the dispatch; a run of that name is cancelled if one shows up"
        PENDING=""; [ "$ANSWER" = /dev/null ] || rm -f "$ANSWER"; unlock_dispatch; return 1
      fi
      nap "$FIND_POLL"
    done
  fi
  enter "$id" "$label" "$TITLE" "$([ -n "$twin" ] && echo 1 || echo 0)"
  PENDING=""; case $ANSWER in ''|/dev/null) ;; *) rm -f "$ANSWER" ;; esac; ANSWER=""
  echo "$id" > "$FOLLOW_DIR/key-$KEY" 2>/dev/null
  unlock_dispatch
}

# The status of run $1 in the list of the workflow's latest runs, or nothing. One list a LIST_SECS serves every
# caller on this host: a look at one run takes 3 of the 5000 calls GitHub gives an account an hour, and runs wait
# in line for a macOS runner for an hour or more, so ten callers with two runs each took them all by looking at
# runs in line, and GitHub then refused everything else of the account, the check before a push included.
LIST_SECS=${IOS_FLEET_GH_LIST_SECS:-25}
file_age() { python3 -c 'import os, sys, time
try: print(int(time.time() - os.stat(sys.argv[1]).st_mtime))
except OSError: print(999999)' "$1"; }
listed_status() {
  local f lock age
  f="${FOLLOW_DIR%/*}/runs-$(printf '%s' "$REPO" | tr '/' '-')"; lock="$f.lock"
  mkdir -p "${FOLLOW_DIR%/*}" 2>/dev/null || return 0
  age=$(file_age "$f")
  if [ "$age" -ge "$LIST_SECS" ]; then
    # A caller that ended with the lock held it at most a minute.
    [ ! -d "$lock" ] || [ "$(file_age "$lock")" -lt 60 ] || rmdir "$lock" 2>/dev/null
    if mkdir "$lock" 2>/dev/null; then
      if "$GH" api "repos/$REPO/actions/workflows/ios-fleet.yml/runs?per_page=100" --jq '.workflow_runs[] | "\(.id) \(.status)"' > "$f.$$" 2>/dev/null && [ -s "$f.$$" ]; then
        mv -f "$f.$$" "$f"; age=0
      else rm -f "$f.$$"; fi
      rmdir "$lock" 2>/dev/null
    fi
  fi
  # An older list says nothing: the run itself is asked.
  [ "$age" -lt $((LIST_SECS + 75)) ] || return 0
  awk -v id="$1" '$1 == id { print $2; exit }' "$f" 2>/dev/null
}

# Look at the race's run $1: sets ST (its status), CO (its conclusion) and IDLE (1: no job of it ever
# started a step, ?: it lists no job yet), and says each new state or step once. The fields are split on \x1f, never on
# tabs: bash folds a run of tabs, so an empty conclusion moved the step into its place.
look() {
  local view="" now sp="" shown st
  ST=""; CO=""; IDLE=""
  st=$(listed_status "${IDS[$1]}")
  if [ "$st" = queued ]; then
    now=$'queued\x1f\x1f\x1f?'
  else
    # A run the list calls running: only its jobs are asked for (1 call, where `gh run view` makes 3). With no job
    # left to end, the list is behind: the run is over, maybe cancelled, and is asked for itself.
    [ "$st" != in_progress ] || view=$("$GH" api "repos/$REPO/actions/runs/${IDS[$1]}/jobs?per_page=100" \
      --jq 'select(any(.jobs[]; .status != "completed"))' 2>/dev/null) || view=""
    [ -n "$view" ] || { st=""; view=$("$GH" run view "${IDS[$1]}" -R "$REPO" --json status,conclusion,jobs 2>/dev/null) || view=""; }
    now=$(printf '%s' "$view" | python3 -c 'import json, sys
try: d = json.load(sys.stdin)
except ValueError: sys.exit(0)
step = ""
jobs = d.get("jobs") or []
for j in jobs:
    for s in j.get("steps") or []:
        if s.get("status") == "in_progress": step = s.get("name", "")
idle = "?" if not jobs else "" if any(j.get("steps") for j in jobs) else "1"
print("\x1f".join(x.replace("\x1f", " ").replace("\n", " ") for x in (d.get("status") or sys.argv[1], d.get("conclusion") or "", step, idle)))' "$st")
  fi
  [ -n "$now" ] || return 0
  IFS=$'\x1f' read -r ST CO sp IDLE <<< "$now"
  shown="$ST${CO:+ ($CO)}${sp:+: $sp}"
  if [ "$shown" != "${SAID[$1]}" ]; then
    say "$([ "$N" -lt 2 ] || echo "${RUNNERS[$1]}: ")$shown"; SAID[$1]=$shown
  fi
}

# Leave the race's run $1, which another run won: cancelled at once, by its id, unless another caller
# still follows it (a caller of the same race leaves it too, and the last one cancels). The lock is
# held, so no caller takes it up between the look and the mark that keeps callers off it. The cancel
# runs on its own (cancel_later), so a stop of this caller now does not end it; until then the run
# stays in the race, and the stop cancels it.
leave_run() {
  local id=${IDS[$1]}
  unfollow "$id"
  if followed "$id" "$$"; then say "the ${RUNNERS[$1]} run $id is left to the other caller that follows it"
  elif ! ours "$id" "${TITLES[$1]}"; then say "the ${RUNNERS[$1]} run $id is not known to be this caller's (GitHub shows no name for it yet), so it is not cancelled"
  else
    : > "$FOLLOW_DIR/$id/.cancelled"
    cancel_later "$id" "${TITLES[$1]}"
    say "cancelling the ${RUNNERS[$1]} run $id, which the other runner beat"
  fi
  LIVE[$1]=0
}

# True when the run $1 ended cancelled.
run_cancelled() { [[ "$("$GH" run view "$1" -R "$REPO" --json conclusion 2>/dev/null)" == *'"cancelled"'* ]]; }

# The race's run $1 has a runner, or ($2 = lost) another caller wrote down that it lost: sets W to the
# run that counts, and leaves the others. The first caller of these tests to get here decides for all.
settle() {
  local i=0 won wrunner lost
  W=$1
  [ -n "$NEXT_RUNNER" ] || return 0
  lock_dispatch
  lost="$FOLLOW_DIR/${IDS[$W]}/.lost"
  if read -r won wrunner 2>/dev/null < "$lost" && { [ -e "$FOLLOW_DIR/$won/.cancelled" ] || run_cancelled "$won"; }; then
    # Its winner was stopped since, and this run went on for a caller that named its runner: it counts.
    rm -f "$lost"
    # Seen before this run was looked at: whether it has a runner is still to be seen.
    [ "${2:-}" != lost ] || { W=-1; unlock_dispatch; return 0; }
  elif [ -n "${won:-}" ]; then
    W=-1
    while [ "$i" -lt "$N" ]; do [ "${IDS[$i]}" != "$won" ] || W=$i; i=$((i + 1)); done
    [ "$W" != -1 ] || { name_for_runner "$wrunner"; W=$N; enter "$won" "$wrunner" "$TITLE" 1; }
  elif [ "${2:-}" = lost ]; then
    # Another caller found the winner stopped while this one waited for the lock.
    W=-1; unlock_dispatch; return 0
  fi
  i=0
  while [ "$i" -lt "$N" ]; do
    if [ "$i" != "$W" ] && [ "${LIVE[$i]}" = 1 ]; then
      [ -e "$FOLLOW_DIR/${IDS[$i]}/.lost" ] || echo "${IDS[$W]} ${RUNNERS[$W]}" > "$FOLLOW_DIR/${IDS[$i]}/.lost"
      leave_run "$i"
    fi
    i=$((i + 1))
  done
  unlock_dispatch
}

# Run $1 waited in GitHub's line as long as GitHub waits before it gives up: by the run's own times, so
# two callers of it, one of which came late, answer the same.
waited_long() {
  "$GH" run view "$1" -R "$REPO" --json createdAt,updatedAt 2>/dev/null | python3 -c 'import datetime, json, sys
at = lambda t: datetime.datetime.strptime(t, "%Y-%m-%dT%H:%M:%SZ")
try: d = json.load(sys.stdin); waited = (at(d["updatedAt"]) - at(d["createdAt"])).total_seconds()
except (ValueError, KeyError, TypeError): waited = 0
sys.exit(waited < float(sys.argv[1]))' "$GAVE_UP_SECS"
}

# The first run of a race: one GitHub holds on the first runner, else on the second (GitHub gave up on
# the first runner's run, or a caller that named the second one asked for it), else a new one.
start_race() {
  # A later race's runs have names of their own: an older gh finds a run by its name alone.
  ROUND=$((ROUND + 1)); [ "$ROUND" = 1 ] || NAME="$(printf '%s' "$NAME" | sed -E 's/-r[0-9]+$//' | cut -c1-84)-r$ROUND"
  RACE_AT=$(date +%s); SECOND=$NEXT_RUNNER; W=-1; N=0; NONE=""
  if [ -n "$NEXT_RUNNER" ] && [ "${IOS_FLEET_GH_FOLLOW:-1}" != 0 ]; then
    ! take_run "$DEFAULT_RUNNER" held || return 0
    if take_run "$NEXT_RUNNER" held; then SECOND=$DEFAULT_RUNNER; return 0; fi
  fi
  take_run "$RUNNER" || fail 1 "$WHY"
}
# Another caller of the same tests sent the second run already: it is followed as soon as this host
# wrote it down, so a stop of that caller leaves it to this one. One that is over is not sent again.
join_second() {
  local pair
  [ "${IOS_FLEET_GH_FOLLOW:-1}" != 0 ] && pair=$(cat "$FOLLOW_DIR/${IDS[0]}/.pair" 2>/dev/null) && [ -n "$pair" ] || return 0
  # A second run a stop cancelled holds no place in line: this caller may send one.
  if [ -e "$FOLLOW_DIR/$pair/.cancelled" ] || run_cancelled "$pair"; then rm -f "$FOLLOW_DIR/${IDS[0]}/.pair"; return 0; fi
  take_run "$SECOND" held; SECOND=""
}
start_race
while :; do
  [ -z "$SECOND" ] || [ "$W" != -1 ] || join_second
  i=0; left=0; seen=-1
  while [ "$i" -lt "$N" ] && [ "$W" = -1 ]; do
    if [ "${LIVE[$i]}" = 1 ]; then
      # Another caller of the race saw the other runner win.
      if [ -n "$NEXT_RUNNER" ] && [ -e "$FOLLOW_DIR/${IDS[$i]}/.lost" ]; then settle "$i" lost; [ "$W" = -1 ] || break; fi
      look "$i"; seen=$i
      # A run that ended with no job ever started: GitHub gave it no runner and failed it
      # (2026-12-23: "The job was not acquired by Runner of type hosted", after 15 to 35 min), or
      # someone cancelled it. A job GitHub refused for another reason (a workflow error, a billing
      # hold) reads the same, and costs one more dispatch that fails the same way.
      if [ "$ST" = completed ] && [ "$IDLE" = 1 ] && [ "$CO" = failure ]; then
        LIVE[$i]=0; unfollow "${IDS[$i]}"
        NONE="${NONE:+$NONE, }${RUNNERS[$i]} (https://github.com/$REPO/actions/runs/${IDS[$i]})"
        say "GitHub gave the ${RUNNERS[$i]} run no runner: its job never started"
      elif [ "$ST" = completed ] && [ "$CO" = cancelled ] && [ "$N" -gt 1 ] && [ "${LIVE[$((1 - i))]}" = 1 ]; then
        LIVE[$i]=0; unfollow "${IDS[$i]}"
      # A run in progress has a runner once a step of it started: GitHub also calls a run in progress for
      # a moment as it gives up on it (2026-12-24, run 51591603091), and the other run must live on then.
      elif { [ "$ST" = in_progress ] && [ -z "$IDLE" ]; } || [ "$ST" = completed ]; then settle "$i"
      else left=$((left + 1)); fi
    fi
    i=$((i + 1))
  done
  if [ "$W" != -1 ]; then
    [ "$seen" = "$W" ] || look "$W"
    if [ "$ST" = completed ]; then
      [ "$CO" = cancelled ] && [ "${TWINS[$W]}" = 1 ] || break
      # A run it followed that another caller's stop cancelled is no result: the race starts again,
      # with a run of its own unless another caller of these tests has one by now.
      say "the run it followed was cancelled by another caller; starting again"
      LIVE[$W]=0; unfollow "${IDS[$W]}"
      URL="https://github.com/$REPO/actions/runs/${IDS[$W]}"
      mkdir -p "$FOLLOW_DIR/${IDS[$W]}" 2>/dev/null && : > "$FOLLOW_DIR/${IDS[$W]}/.cancelled"
      start_race
    fi
  elif [ -n "$SECOND" ] && { [ "$left" = 0 ] || [ $(( $(date +%s) - RACE_AT )) -ge "$SECOND_AFTER" ]; }; then
    say "sending the same tests to $SECOND too: the first of the two to get a runner runs them"
    # A second run GitHub does not take leaves the first in line.
    take_run "$SECOND" || { say "$WHY"; [ "$left" != 0 ] || { URL="https://github.com/$REPO/actions/runs/${IDS[0]}"; fail 1 "$WHY"; }; }
    SECOND=""; continue
  elif [ "$left" = 0 ] && [ -n "$NEXT_RUNNER" ] && [ $(( $(date +%s) - T0 )) -lt "$AGAIN_SECS" ] \
      && [ $(( $(date +%s) - T0 )) -lt $(( MAX_SECS / 2 )) ] && waited_long "${IDS[$((N - 1))]}"; then
    say "GitHub had no runner for either ($NONE); sending them again"
    start_race; continue
  elif [ "$left" = 0 ]; then
    URL="https://github.com/$REPO/actions/runs/${IDS[$((N - 1))]}"; RUNNER=${RUNNERS[$((N - 1))]}
    fail 1 "GitHub gave these tests no macOS runner, their job never started: $NONE"
  fi
  if [ $(( $(date +%s) - T0 )) -ge "$MAX_SECS" ]; then
    # Not cancelled: a run goes on, and its results stay on GitHub for 3 days.
    i=$W; [ "$i" != -1 ] || i=0; [ "${LIVE[$i]}" = 1 ] || i=$((N - 1))
    URL="https://github.com/$REPO/actions/runs/${IDS[$i]}"; RUNNER=${RUNNERS[$i]}
    fail 1 "the run had not finished after $(( MAX_SECS / 60 )) min; it goes on at $URL, and its artifact ios-fleet-out stays there 3 days: gh run download ${IDS[$i]} -R $REPO -n ios-fleet-out"
  fi
  nap "$POLL"
done
RUN_ID=${IDS[$W]}; RUNNER=${RUNNERS[$W]}; CONCLUSION=$CO; ENDED=1
URL="https://github.com/$REPO/actions/runs/$RUN_ID"

# The results: the workflow's one artifact, screened before it was uploaded (ios-fleet.yml).
rm -rf "$RUN_DIR/art"; mkdir -p "$RUN_DIR/art"
if ! "$GH" run download "$RUN_ID" -R "$REPO" -n ios-fleet-out -D "$RUN_DIR/art" >&2; then
  fail 1 "the run ended ($CONCLUSION) with no results to fetch: $URL"
fi
INNER=$(cat "$RUN_DIR/art/result.json" 2>/dev/null || true)
STATUS=$(printf '%s' "$INNER" | python3 -c 'import json, sys
try: print(int(json.load(sys.stdin)["exit"]))
except Exception: print("")')
if [ -z "$STATUS" ]; then
  # No result from the run itself (it failed before the tests, or was cancelled): its conclusion.
  STATUS=1; [ "$CONCLUSION" = success ] && STATUS=0
  say "the run left no result line of its own; read as $CONCLUSION"
fi
[ -d "$RUN_DIR/art/out" ] || mkdir -p "$RUN_DIR/art/out"
tar -czf "$RUN_DIR/out.tgz" -C "$RUN_DIR/art" out
rm -rf "$RUN_DIR/art"
say "the run ended: $CONCLUSION; $URL"
result "$STATUS" "$([ "$STATUS" = 0 ] && echo passed || echo failed)" "$INNER"
exit "$STATUS"
}
