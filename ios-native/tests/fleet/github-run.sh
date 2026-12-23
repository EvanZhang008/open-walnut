#!/bin/bash
# The GitHub half of scripts/ios-fleet-test.sh: run the iOS app's tests on a GitHub macOS runner,
# through the workflow .github/workflows/ios-fleet.yml, from a host where `gh` is signed in. To its
# caller it is a run like remote-run.sh: started through host_exec in <run-dir>, it prints what
# happens, leaves <run-dir>/out.tgz (out/summary.json, out/attachments/, out/run.mp4) and ends with
# `FLEET_RESULT {json}`.
#
#   github-run.sh <run-dir> <sha> <unit|ui|build|run> [--video] [--stub] [--server FIXTURE]
#                 [--runner macos-26|macos-26-intel|xcode-27] [--no-intel] [-- ARGS...]
#
# The run goes to an Apple silicon runner (macos-26); --runner macos-26-intel asks for an Intel one,
# --runner xcode-27 for GitHub's Xcode 27 image on Apple silicon (macOS 27). All three are standard
# runners, free on a public repo. The result line names the runner it ran on: a
# speed budget missed on Intel is Intel's, not a regression. Intel is slow: on 2026-12-23 it built
# the app in 54 min against 20 and ran the same tests 4 to 7 times slower, so neither a unit nor a ui
# run ended within the workflow's 75 min. So a run GitHub gives no runner (it fails the job: "The
# job was not acquired by Runner of type hosted") fails; only IOS_FLEET_GH_INTEL_AFTER=1 runs it once
# more on Intel then, while 30 min of its time are left (--no-intel: never).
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
# asks for it again. IOS_FLEET_GH_FOLLOW=0 always dispatches a run of its own.
#
# Exit: the tests' own status, 69 `gh` is missing or not signed in, 64 a wrong option, 1 the run did
# not start, did not finish in time, or left no result.
# Knobs for the tests: GH (the gh command), IOS_FLEET_GITHUB_REPO (owner/name), IOS_FLEET_GH_POLL_SECS
# (between looks at the run, 30), IOS_FLEET_GH_FIND_SECS (how long to look for the dispatched run,
# 300, looking every IOS_FLEET_GH_FIND_POLL_SECS, 3), IOS_FLEET_GH_MAX_SECS (how long to follow
# it, 6600: under host_exec's 2 hours for a job, both runs together), IOS_FLEET_GH_RUNNER (the first
# runner), IOS_FLEET_GH_INTEL_AFTER (1: an Intel run after a run that got no runner; 0 by default).
set -uo pipefail
{

GH=${GH:-gh}
REPO=${IOS_FLEET_GITHUB_REPO:-EvanZhang008/open-walnut}
WORKFLOW=ios-fleet.yml
# The id of the run of WORKFLOW named $1 (its run-name), or nothing. With $2 (the dispatch time,
# UTC ISO, taken before it): also the one run created since then that still has the bare workflow name, as GitHub
# lists a dispatched run waiting for a runner before it fills in its run-name (2026-12-20: a run
# queued for a macOS runner was never found, and the caller gave up after 300 s); two such runs
# are not told apart, and neither is taken.
find_run() {
  "$GH" run list -R "$REPO" -w "$WORKFLOW" -e workflow_dispatch -L 50 --json databaseId,displayTitle,createdAt 2>/dev/null \
    | python3 -c 'import json, sys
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
        and at(r.get("createdAt")) and at(r.get("createdAt")) >= start]
print(named or (str(bare[0]["databaseId"]) if len(bare) == 1 else ""))' "$@"
}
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
# The cancel a stop starts (see cancel below): `--cancel-run <run id or ""> <run name> <caller pid>`.
# A run it cancels is marked first (<FOLLOW_DIR>/<run id>/.cancelled), so no caller here takes it up
# while GitHub still lists it running (its last steps run after a cancel too).
if [ "${1:-}" = --cancel-run ]; then
  id=${2:-}
  for _ in 1 2 3 4 5 6; do [ -n "$id" ] || { id=$(find_run "$3"); [ -n "$id" ] || sleep "${IOS_FLEET_GH_FIND_POLL_SECS:-5}"; }; done
  [ -n "$id" ] || exit 0
  end=$(( $(date +%s) + ${IOS_FLEET_GH_ADOPT_SECS:-300} ))
  while ! followed "$id" "${4:-}"; do
    st=$(run_status "$id")
    [ "$st" != completed ] || exit 0
    # Still waiting for a runner (or gh could not say): it keeps its place for a caller a while.
    if { [ "$st" = queued ] || [ -z "$st" ]; } && [ "$(date +%s)" -lt "$end" ]; then
      sleep "${IOS_FLEET_GH_ADOPT_POLL_SECS:-10}"; continue
    fi
    mkdir -p "$FOLLOW_DIR/$id" 2>/dev/null && : > "$FOLLOW_DIR/$id/.cancelled"
    "$GH" run cancel "$id" -R "$REPO" >/dev/null 2>&1
    exit 0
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
    case $(run_status "$rec") in queued|in_progress|waiting|pending|requested) echo "$rec"; return 0 ;; esac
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
# The workflow's runners: Apple silicon by default, Intel or GitHub's Xcode 27 image when asked for.
DEFAULT_RUNNER=macos-26; INTEL_RUNNER=macos-26-intel; XCODE_RUNNER=xcode-27
RUNNER=${IOS_FLEET_GH_RUNNER:-$DEFAULT_RUNNER}; INTEL_AFTER=${IOS_FLEET_GH_INTEL_AFTER:-0}
while [ $# -gt 0 ]; do
  case $1 in
    --video) VIDEO=true ;;
    --stub) STUB=true ;;
    --server) SERVER=${2:-}; shift ;;
    --runner) RUNNER=${2:-}; shift ;;
    --no-intel) INTEL_AFTER=0 ;;
    --) shift; break ;;
    *) echo "github-run: unknown option $1" >&2; exit 64 ;;
  esac
  shift
done
POLL=${IOS_FLEET_GH_POLL_SECS:-30}
FIND_SECS=${IOS_FLEET_GH_FIND_SECS:-300}
FIND_POLL=${IOS_FLEET_GH_FIND_POLL_SECS:-3}
MAX_SECS=${IOS_FLEET_GH_MAX_SECS:-6600}
# The run's name on GitHub: the task and this run's folder (<UTC time>-<pid>), so no other run has it.
NAME=$(printf '%s' "$RUN_DIR" | sed -nE 's|.*/tasks/([^/]+)/ios-fleet/([^/]+)/?$|\1-\2|p')
[ -n "$NAME" ] || NAME=$(basename "$RUN_DIR")
NAME=$(printf '%s' "$NAME" | tr -c 'A-Za-z0-9._-' '-' | cut -c1-100)
OUT="$RUN_DIR/out"
T0=$(date +%s); STARTED_AT=$(date -u +%Y-%m-%dT%H:%M:%SZ); RUN_AT=$STARTED_AT
RUN_ID=""; URL=""
# The least time left that still takes an Intel run after one that got no runner.
INTEL_MIN_SECS=1800

say() { echo "github-run: $*" >&2; }
# The result line the caller reads, as remote-run.sh writes it, with the run's address on GitHub.
result() { # $1 = exit status, $2 = state word, $3 = the runner's own FLEET_RESULT JSON (or empty)
  python3 - "$1" "$2" "${3:-}" "$RUN_DIR/out.tgz" "$URL" "$STARTED_AT" "$(( $(date +%s) - T0 ))" "$RUNNER" <<'PY'
import json, os, sys, time
status, state, inner, out, url, started, secs, runner = sys.argv[1:9]
r = {}
try:
    r = json.loads(inner) if inner else {}
except ValueError:
    r = {}
keep = {k: r[k] for k in ("xcode", "runtime", "passed", "failed", "skipped", "xcodeSecs") if k in r}
line = {"exit": int(status), "state": state, "out": out, "bytes": os.path.getsize(out) if os.path.exists(out) else 0,
        "udid": r.get("udid", ""), "xcode": keep.pop("xcode", ""), "runtime": keep.pop("runtime", ""),
        "startedAt": started, "endedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "secs": int(secs),
        "place": "", "where": "github", "url": url, "runner": runner}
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
"$GH" auth status -h github.com >/dev/null 2>&1 || fail 69 "gh is not signed in to github.com on this host (gh auth login)" missing
command -v python3 >/dev/null 2>&1 || fail 69 "python3 is not on this host" missing
ARGS_JSON=$(python3 -c 'import json, sys; print(json.dumps(sys.argv[1:]))' "$@")
# The key of what it tests, at the end of its name (see the head of this file).
# This host's name is in it: callers on another host keep their own followers, so they never share a run.
KEY=$(printf '%s\n' "$SHA" "$MODE" "$ARGS_JSON" "$VIDEO" "$STUB" "$SERVER" "$RUNNER" "$(uname -n)" | python3 -c 'import hashlib, sys; print(hashlib.sha1(sys.stdin.buffer.read()).hexdigest()[:10])')
NAME="$(printf '%s' "$NAME" | cut -c1-88)-k$KEY"

# A stop of this job (host_exec_stop, the caller's Ctrl-C) cancels the run on GitHub too: a runner
# nobody reads any more is a macOS runner the next run waits for. The cancel runs in a session of
# its own, as host_exec_stop kills the job's whole process group 3 s after its TERM, and finds the
# run by its name when the stop came before the run was found. Every wait is `sleep & wait`, so the
# TERM is handled at once.
# The cancel runs from a copy of this script: the caller removes the run's folder, this script
# with it, as soon as the job has stopped.
cancel_later() {
  local me
  me=$(mktemp "${TMPDIR:-/tmp}/github-run-cancel.XXXXXX") && cp "$0" "$me" || return 0
  if command -v perl >/dev/null 2>&1; then
    perl -MPOSIX -e 'POSIX::setsid(); exec @ARGV' /bin/bash -c '/bin/bash "$1" --cancel-run "$2" "$3" "$4"; rm -f "$1"' _ "$me" "$RUN_ID" "$TITLE" "$$" </dev/null >/dev/null 2>&1 &
  else
    /bin/bash -c '/bin/bash "$1" --cancel-run "$2" "$3" "$4"; rm -f "$1"' _ "$me" "$RUN_ID" "$TITLE" "$$" </dev/null >/dev/null 2>&1 &
  fi
}
cancel() {
  [ -z "$NAP_PID" ] || kill "$NAP_PID" 2>/dev/null
  unfollow
  cancel_later
  say "stopped; cancelling the run ${RUN_ID:-named \"$TITLE\"} on GitHub"
  exit 143
}
NAP_PID=""
nap() { sleep "$1" & NAP_PID=$!; wait "$NAP_PID"; }
TITLE="iOS fleet run $NAME"
# This caller follows the run RUN_ID (see followed): a stop of another caller leaves it to this one.
FOLLOWING=""
follow() { unfollow; mkdir -p "$FOLLOW_DIR/$RUN_ID" 2>/dev/null && started_at $$ > "$FOLLOW_DIR/$RUN_ID/$$" && FOLLOWING=$RUN_ID; }
unfollow() { [ -z "$FOLLOWING" ] || rm -f "$FOLLOW_DIR/$FOLLOWING/$$"; FOLLOWING=""; }
trap cancel HUP INT TERM
trap unfollow EXIT
mkdir -p "$RUN_DIR"

# One run on the runner $1: dispatch it, find it, follow it to its end. Sets RUN_ID, URL, CONCLUSION,
# and NO_RUNNER=1 when GitHub never gave its job a runner (2026-12-23: Apple silicon runners had no
# room; GitHub fails such a job after 15 min, "The job was not acquired by Runner of type hosted").
attempt() {
  local label=$1 a0 view
  # URL stays the last run's until this one is found, so a failure before that still names a run.
  a0=$(date +%s); RUN_AT=$(date -u +%Y-%m-%dT%H:%M:%SZ); RUN_ID=""; NO_RUNNER=0
  # The default runner is the workflow's own default: a workflow older than its runner input still
  # takes the dispatch, so only another runner is named.
  local runner_f=() older="" twin=""; TWIN=0
  [ "$label" = "$DEFAULT_RUNNER" ] || { runner_f=(-f runner="$label"); older="; main's $WORKFLOW may have no runner input yet"; }
  # The first run of these tests (its name ends with the key) follows one GitHub already holds.
  case $NAME in *-k"$KEY") [ "${IOS_FLEET_GH_FOLLOW:-1}" = 0 ] || [ "$OWN" = 1 ] || twin=$(find_twin "$KEY") ;; esac
  if [ -n "$twin" ]; then
    RUN_ID=$twin; TWIN=1
    say "GitHub already holds this run (the same commit, mode, tests and runner): following https://github.com/$REPO/actions/runs/$RUN_ID instead of dispatching another"
  else
    "$GH" workflow run "$WORKFLOW" -R "$REPO" --ref main -f sha="$SHA" -f mode="$MODE" -f args="$ARGS_JSON" \
      -f video="$VIDEO" -f stub="$STUB" -f server="$SERVER" -f name="$NAME" ${runner_f[@]+"${runner_f[@]}"} >&2 \
      || fail 1 "GitHub did not take the dispatch of $WORKFLOW on $label (see gh's words above$older)"
    say "asked GitHub for a macOS runner ($label): $WORKFLOW at main ${SHA:0:12}, $MODE${ARGS_JSON:+ $ARGS_JSON}"

    # The dispatch answers no run id: the run is found by its name (the workflow's run-name), which no
    # other run has (the task and this run's own folder), or while it waits for a runner by its time.
    while :; do
      RUN_ID=$(find_run "$TITLE" "$RUN_AT")
      [ -z "$RUN_ID" ] || break
      # Not found in time: a run that shows up later is cancelled too, as nobody would read it.
      [ $(( $(date +%s) - a0 )) -lt "$FIND_SECS" ] || { cancel_later; fail 1 "GitHub listed no run named \"$TITLE\" in $FIND_SECS s after the dispatch; a run of that name is cancelled if one shows up"; }
      nap "$FIND_POLL"
    done
  fi
  follow
  case $NAME in *-k"$KEY") mkdir -p "$FOLLOW_DIR" 2>/dev/null && echo "$RUN_ID" > "$FOLLOW_DIR/key-$KEY" ;; esac
  URL="https://github.com/$REPO/actions/runs/$RUN_ID"
  say "run $URL"

  # Follow it: one line each time its state or its current step changes, never the same twice. The
  # fields are split on \x1f, never on tabs: bash folds a run of tabs, so an empty conclusion moved
  # the step into its place. The fourth: no job of the run ever started a step (it got no runner).
  local said="" st="" co="" sp="" idle=""
  while :; do
    view=$("$GH" run view "$RUN_ID" -R "$REPO" --json status,conclusion,jobs 2>/dev/null) || view=""
    local now
    now=$(printf '%s' "$view" | python3 -c 'import json, sys
try: d = json.load(sys.stdin)
except ValueError: sys.exit(0)
step = ""
jobs = d.get("jobs") or []
for j in jobs:
    for s in j.get("steps") or []:
        if s.get("status") == "in_progress": step = s.get("name", "")
idle = "1" if jobs and not any(j.get("steps") for j in jobs) else ""
print("\x1f".join(x.replace("\x1f", " ").replace("\n", " ") for x in (d.get("status", ""), d.get("conclusion") or "", step, idle)))')
    if [ -n "$now" ]; then
      IFS=$'\x1f' read -r st co sp idle <<< "$now"
      local shown="$st${co:+ ($co)}${sp:+: $sp}"
      if [ "$shown" != "$said" ]; then say "$shown"; said=$shown; fi
    fi
    [ "$st" != completed ] || break
    if [ $(( $(date +%s) - T0 )) -ge "$MAX_SECS" ]; then
      # Not cancelled: the run goes on, and its results stay on GitHub for 3 days.
      fail 1 "the run had not finished after $(( MAX_SECS / 60 )) min; it goes on at $URL, and its artifact ios-fleet-out stays there 3 days: gh run download $RUN_ID -R $REPO -n ios-fleet-out"
    fi
    nap "$POLL"
  done
  CONCLUSION=$co
  # A failed run whose job never ran a step. A job GitHub refused for another reason (a workflow
  # error, a billing hold) reads the same, and costs one more dispatch that fails the same way.
  [ "$co" != failure ] || [ "$idle" != 1 ] || NO_RUNNER=1
}

OWN=0
attempt "$RUNNER"
# A run it followed that another caller's stop cancelled is no result: it runs one of its own.
if [ "$TWIN" = 1 ] && [ "$CONCLUSION" = cancelled ]; then
  say "the run it followed was cancelled by another caller; dispatching one of its own"
  unfollow; OWN=1
  attempt "$RUNNER"
fi
# No Apple silicon runner: once on Intel, a standard runner too (free on a public repo), with a name
# of its own so it is never taken for the first run; only with time left for it to finish.
if [ "$NO_RUNNER" = 1 ] && [ "$RUNNER" = "$DEFAULT_RUNNER" ] && [ "$INTEL_AFTER" != 0 ]; then
  left=$(( MAX_SECS - ($(date +%s) - T0) ))
  [ "$left" -ge "$INTEL_MIN_SECS" ] \
    || fail 1 "GitHub gave $URL no $RUNNER runner (its job never started), and $(( left / 60 )) min are left: too few for a run on $INTEL_RUNNER"
  say "GitHub gave $URL no $RUNNER runner (its job never started); running it on $INTEL_RUNNER instead"
  RUNNER=$INTEL_RUNNER
  NAME="$(printf '%s' "$NAME" | cut -c1-94)-intel"; TITLE="iOS fleet run $NAME"
  attempt "$RUNNER"
fi
[ "$NO_RUNNER" = 0 ] || fail 1 "GitHub gave the run no $RUNNER runner: its job never started ($URL)"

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
