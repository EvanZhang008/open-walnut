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
# When the Macs keep refusing it, the run goes to a GitHub macOS runner instead (2026-12-07, the
# Walnut VP: a task whose simulator run the Macs' gate held back for an hour waits no longer; one
# recording waited 20 hours). That happens after --github-after minutes of refusals (60; earlier
# tries of this task's runs that ended at most 20 minutes before count, so a task that tries again
# keeps its time), at once with --github or --server, and at once for a run that touches audio,
# which no Mac may play. A runner tests only what GitHub's main already holds: this checkout's
# iOS sources must be those of one of its last 300 commits (unlanded or uncommitted iOS changes
# are not, and are never pushed to be tested: land them first). It runs through
# .github/workflows/ios-fleet.yml, dispatched by ios-native/tests/fleet/github-run.sh on the host
# whose gh is signed in (IOS_FLEET_GH_HOST, this Walnut's own Mac by default), and its results
# come back to the same <run>/out/ (screened first: a public repo's artifacts are anyone's).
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
#   --look           the run checks how the app works and looks, never its speed: once nobody touched
#                    the Mac for 10 minutes it starts at up to 6 per CPU (84 on 14 cores), and it is
#                    stopped and waits again when the person is back or in a call
#   --wait MIN       when no Mac can take the run now, wait up to MIN minutes for one
#                    (default 30; 0 gives up at once). A wait outlasts a tool call's
#                    foreground limit: start the script in the background to wait
#   --udid U         drive that simulator on the Mac instead of the run's own one
#   --clean          remove this task's build products on that Mac afterwards
#   --audio WHY      the run touches voice, the microphone or audio (found from the tests or the
#                    command it runs when not given): no Mac of the fleet may make a sound, so it
#                    goes to a GitHub runner, or is refused when GitHub's main lacks its sources
#   --here-because W keep the run on that Mac when its simulator queue says its lane runs on
#                    another Mac now (SIM_LANE_B_HERE there; W says why)
#   --github         run it on a GitHub macOS runner now, never on a Mac
#   --github-after M go to a GitHub runner once the Macs have refused the run for M minutes
#                    (default 60); without --wait the run waits that long for a Mac first
#   --no-github      never a GitHub runner: wait for a Mac (up to --wait), as before
#   --server F       for ui on a GitHub runner: pair the app to a throwaway Walnut running the
#                    plugin fixture F (PW_PLUGIN_FIXTURE, tests/e2e/browser/plugin-mic-server.ts)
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
# 76 --github or --server, and GitHub's main lacks this checkout's iOS sources;
# 69 no host in the fleet is tagged ios; 64 a wrong option.
set -uo pipefail

# The whole script is one block that ends in exit: bash reads all of it before it runs a
# line, so an edit to this file during a run (a commit, an editor) cannot change the rest
# of the run (2026-11-04: one did, and a passed run ended in a syntax error).
{

die() { printf 'ios-fleet: %s\n' "$1" >&2; exit "${2:-1}"; }
say() { printf 'ios-fleet: %s\n' "$*" >&2; }

HOST=""; AUDIO_WHY=${SIM_TEST_AUDIO:-}; MIN_IDLE=25; MAX_LOAD=2; FLAGS=(); CLEAN=0; VERBOSE=0; WAIT_MIN=30; HERE_BECAUSE=""
WAIT_SET=0; GITHUB=auto; GITHUB_AFTER_MIN=60; SERVER=""
KEY_LINES='^(remote-run:|github-run:|FLEET_RESULT|\*\* (BUILD|TEST)|Test Case .* failed|.*: error: )'
while [ $# -gt 0 ]; do
  case $1 in
    --host) HOST=$2; shift ;;
    --video|--keep-xcresult|--stub|--look) FLAGS+=("$1") ;;
    --udid) FLAGS+=(--udid "$2"); shift ;;
    --max-load) MAX_LOAD=$2; shift ;;
    --min-idle) MIN_IDLE=$2; shift ;;
    --wait) WAIT_MIN=$2; WAIT_SET=1; shift ;;
    --github) GITHUB=now ;;
    --no-github) GITHUB=never ;;
    --github-after) GITHUB_AFTER_MIN=$2; shift ;;
    --server) SERVER=$2; shift ;;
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
# An option of this script after the mode went to the tests: xcodebuild refused it only after the whole build
# (2026-12-24, `ui --stub -- ...`: 41 minutes on a runner, no test run).
if [ "${1:-}" != "--" ] && [ "$MODE" != run ]; then
  for a in "$@"; do [ "$a" != "--" ] || die "options go before the mode: $1 stands after $MODE" 64; done
fi
[ "${1:-}" = "--" ] && shift
ARGS=("$@")
[ "$MODE" != run ] || [ ${#ARGS[@]} -gt 0 ] || die "run needs a command after --" 64
case " ${FLAGS[*]-} " in *" --stub "*) [ "$MODE" = ui ] || die "--stub pairs a ui run to the stub: use it with ui" 64 ;; esac
case $GITHUB_AFTER_MIN in ''|*[!0-9]*) die "--github-after takes whole minutes" 64 ;; esac
[ ${#GITHUB_AFTER_MIN} -le 4 ] || die "--github-after takes at most 9999 minutes" 64
GITHUB_AFTER_SECS=${IOS_FLEET_GITHUB_AFTER_SECS:-$(( 10#$GITHUB_AFTER_MIN * 60 ))}
case $GITHUB_AFTER_SECS in ''|*[!0-9]*) die "IOS_FLEET_GITHUB_AFTER_SECS takes whole seconds" 64 ;; esac
if [ -n "$SERVER" ]; then
  [[ "$SERVER" =~ ^[a-z][a-z-]*$ ]] || die "--server takes a plugin fixture name (lower-case letters and dashes)" 64
  [ "$MODE" = ui ] || die "--server pairs a ui run to a throwaway Walnut: use it with ui" 64
  [ "$GITHUB" != never ] || die "--server runs on a GitHub runner, which --no-github rules out" 64
  [ -z "$HOST" ] || [ "$HOST" = "@ios" ] || die "--server runs on a GitHub runner, never on the Mac --host names" 64
  GITHUB=now
fi
[ "$MODE" != run ] || [ "$GITHUB" != now ] || die "a command run (run mode) never goes to a GitHub runner: the command is not GitHub main's code" 64
# A Mac named with --host is the one asked for: no GitHub runner instead, unless --github says so.
[ -z "$HOST" ] || [ "$HOST" = "@ios" ] || [ "$GITHUB" != auto ] || GITHUB=never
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
# A command on the computer this script runs on. Walnut runs no host_exec through itself
# (same_host: "run the command with your own Bash tool"), so a session on this Walnut's own Mac
# got every host_exec to __local__ refused: the gh check and the start of a GitHub run (2026-12-20,
# 0be899a2: --github died with exit 76), and a run on this Mac, its reads, stop and clean-up.
# Such a call runs here instead and answers the fields this script reads: exitCode and output,
# or a background start's jobId ("here-..."), whose host_exec_read and host_exec_stop are
# answered here from its log and its exit file. Only __local__, as copy() does: another Mac that
# turns out to be this computer is skipped by the main loop (SELF).
hx() { # $1 = op, $2 = JSON args; as op
  local e="$LOCAL/.hx-err" out
  case $1 in host_exec|host_exec_read|host_exec_stop) ;; *) op "$1" "$2"; return ;; esac
  if printf '%s' "$2" | js 'sys.exit(0 if str(d.get("job_id", "")).startswith("here-") else 1)'; then
    here_op "$1" "$2"; return
  fi
  if out=$(op "$1" "$2" 2>"$e"); then cat "$e" >&2; rm -f "$e"; printf '%s' "$out"; return 0; fi
  if [ "$1" = host_exec ] && grep -q same_host "$e" && grep -q '"host": *"__local__"' <<<"$2"; then
    rm -f "$e"; here_op "$1" "$2"; return
  fi
  cat "$e" >&2; rm -f "$e"; return 1
}
here_op() { # $1 = op, $2 = JSON args
  python3 - "$1" "$2" "$LOCAL/.here-jobs" <<'PY'
import json, os, signal, subprocess, sys, time
op, a, jobs = sys.argv[1], json.loads(sys.argv[2]), sys.argv[3]
def files(jid):
    b = os.path.join(jobs, jid)
    return b + ".pid", b + ".log", b + ".exit"
def stop_group(pgid, grace):
    # As host_exec stops a job: TERM to its whole process group, KILL once the grace is over.
    for sig, wait in ((signal.SIGTERM, grace), (signal.SIGKILL, 0)):
        try:
            os.killpg(pgid, sig)
        except OSError:
            return
        end = time.time() + wait
        while time.time() < end:
            try:
                os.killpg(pgid, 0)
            except OSError:
                return
            time.sleep(0.2)
if op == "host_exec":
    argv = a.get("argv") or ["/bin/bash", "-c", a["command"]]
    secs = max(1, int(a.get("timeout_ms", 120000)) // 1000)
    cwd = os.path.expanduser(a.get("cwd") or "~")
    if not a.get("background"):
        p = subprocess.Popen(argv, cwd=cwd, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                             stderr=subprocess.STDOUT, start_new_session=True)
        try:
            out, _ = p.communicate(timeout=secs); rc, late = p.returncode, False
        except subprocess.TimeoutExpired:
            stop_group(p.pid, 2); out, _ = p.communicate(); rc, late = None, True
        print(json.dumps({"exitCode": rc, "running": False, "timedOut": late, "output": out.decode(errors="replace")}))
        sys.exit(0)
    os.makedirs(jobs, exist_ok=True)
    jid = "here-%d-%d" % (int(time.time()), os.getpid())
    pidf, logf, exitf = files(jid)
    if os.fork() == 0:
        # The job's keeper, in a session of its own and holding none of the caller's pipes (a
        # command substitution waits for every writer): it starts the job in its own process
        # group, stops that group at the deadline, and writes the exit file when the job ends.
        os.setsid()
        null = os.open(os.devnull, os.O_RDWR)
        for fd in (0, 1, 2):
            os.dup2(null, fd)
        with open(logf, "ab") as log:
            p = subprocess.Popen(argv, cwd=cwd, stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT,
                                 start_new_session=True)
        with open(pidf + ".tmp", "w") as f:
            f.write(str(p.pid))
        os.replace(pidf + ".tmp", pidf)
        try:
            rc = p.wait(timeout=secs)
        except subprocess.TimeoutExpired:
            stop_group(p.pid, 2); rc = 124
        with open(exitf + ".tmp", "w") as f:
            f.write(str(rc))
        os.replace(exitf + ".tmp", exitf)
        os._exit(0)
    end = time.time() + 30
    while not os.path.exists(pidf) and time.time() < end:
        time.sleep(0.05)
    if not os.path.exists(pidf):
        sys.stderr.write("could not start the run on this computer\n"); sys.exit(1)
    print(json.dumps({"jobId": jid, "running": True}))
elif op == "host_exec_read":
    _, logf, exitf = files(a["job_id"])
    off = int(a.get("offset", 0))
    end = time.time() + int(a.get("wait_ms", 0)) / 1000.0
    while not os.path.exists(exitf) and os.path.getsize(logf) <= off and time.time() < end:
        time.sleep(0.5)
    running = not os.path.exists(exitf)  # before the read: once it ended, the log is whole
    with open(logf, "rb") as f:
        f.seek(off); data = f.read()
    print(json.dumps({"running": running, "output": data.decode(errors="replace"), "nextOffset": off + len(data),
                      "outputBytes": off + len(data)}))
elif op == "host_exec_stop":
    pidf, _, exitf = files(a["job_id"])
    if not os.path.exists(exitf):
        with open(pidf) as f:
            stop_group(int(f.read().strip()), 3)
    print(json.dumps({"stopped": True}))
PY
}
# Voice, microphone and audio tests never run on a Mac where a person sits (2026-11-08, the Walnut
# VP: the CEO's rule; an iPhone voice recording run went to another person's Mac). A run is one when
# --audio or SIM_TEST_AUDIO says why, or by what it does (scripts/lib/ios-run-audio.py): the tests
# it selects and what their sources call, or the command it runs. Never by the words of its task:
# a board test was refused because its task quoted the user's "voice" message (2026-11-11).
# No Mac of the fleet takes one (2026-11-26, the Walnut VP: the user's Macs, a colleague's and any
# home computer never make a sound, so no Mac is one that may): it goes to a GitHub runner, where
# nobody sits, once its sources are known to be on GitHub's main (below), else it is refused; the
# Mac half refuses it too for an older caller (remote-run.sh --audio).
if [ -z "$AUDIO_WHY" ]; then
  AUDIO_WHY=$(python3 "$(dirname "${BASH_SOURCE[0]}")/lib/ios-run-audio.py" "$ROOT/ios-native" "$MODE" ${ARGS[@]+"${ARGS[@]}"} 2>/dev/null) || AUDIO_WHY=
fi
AUDIO_REFUSED="this run touches voice, the microphone or audio ($AUDIO_WHY): no Mac of the fleet runs one, since none may make a sound; GitHub Actions' iOS UI job runs these tests"
[ -z "$AUDIO_WHY" ] || [ "$GITHUB" != never ] || die "$AUDIO_REFUSED" 64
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
    out=$(hx "$1" "$2" 2>&1) && { printf '%s' "$out"; return 0; }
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
    if grep -q same_host "$err" && [[ "$1" == *'"__local__"'* ]]; then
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
  case $2 in
    here-*) JOB_LOG_REMOTE="$LOCAL/.here-jobs/$2.log" ;;  # a job hx started on this computer
    *) JOB_LOG_REMOTE="~/.local/state/open-walnut/tasks/$TASK_ID/host-exec/$2.log" ;;
  esac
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
  # A host whose load did not come back in time is asked once more, a moment later
  # (IOS_FLEET_LOAD_AGAIN_SECS: the tests ask at once).
  if printf '%s' "$loads" | js 'sys.exit(0 if any(not h.get("known") for h in d["hosts"]) else 1)'; then
    sleep "${IOS_FLEET_LOAD_AGAIN_SECS:-2}"; loads=$(op host_load '{}') || loads='{"hosts":[]}'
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
# No Mac can take the run now ($1 says why): wait a turn, go to GitHub once the Macs have refused it
# for GITHUB_AFTER_SECS (GO_GITHUB set, nothing slept), or give up once --wait is spent. When GitHub
# can take it and no --wait was given, the wait lasts until it goes there.
wait_turn() {
  local now waited refused left gh_left
  twin_once
  now=$(date +%s); waited=$(( now - WAIT_START )); refused=$(( now - BLOCK_START ))
  gh_left=$(( GITHUB_AFTER_SECS - refused ))
  if [ -n "$GH_SHA" ] && [ "$refused" -ge "$GITHUB_AFTER_SECS" ]; then
    # A --wait that is spent sends it to GitHub after all: the hold never turns it into a "none could take it".
    if [ "$refused" -ge $(( GITHUB_AFTER_SECS + GH_BACKLOG_HOLD_SECS )) ] || { [ "$WAIT_SET" = 1 ] && [ "$waited" -ge "$WAIT_SECS" ]; } \
      || ! gh_backlog; then
      GO_GITHUB="$1, for $(dur "$refused")"
      return 0
    fi
    gh_left=$(( GITHUB_AFTER_SECS + GH_BACKLOG_HOLD_SECS - refused ))
    if [ "$BACKLOG_SAID" = 0 ]; then
      say "GitHub's macOS runners are backed up ($GH_BACKLOG): a run sent there now would wait behind them, so this one stays in the Macs' line, and goes to GitHub once that clears (looked at every $(dur "$GH_BACKLOG_CHECK_SECS")) or in $(dur "$gh_left") at most"
      BACKLOG_SAID=1
    fi
  fi
  clock_keep "$now"
  if [ "$waited" -ge "$WAIT_SECS" ] && { [ -z "$GH_SHA" ] || [ "$WAIT_SET" = 1 ]; }; then
    [ -z "$GH_NOT" ] || say "a GitHub macOS runner cannot take it instead: $GH_NOT"
    [ "$WAIT_SECS" -gt 0 ] && die "$1, and none could take it in the $(dur "$WAIT_SECS") this run waited; try again later, or pass --wait, --min-idle or --max-load" 75
    die "$1; try again later, or pass --wait, --min-idle or --max-load" 75
  fi
  keep_places
  left=$(( WAIT_SECS - waited ))
  if [ -n "$GH_SHA" ]; then
    [ "$WAIT_SET" = 1 ] && [ "$left" -lt "$gh_left" ] || left=$gh_left
  fi
  if [ "$WAIT_SAID" = 0 ]; then
    if [ -n "$GH_SHA" ] && [ "$left" = "$gh_left" ]; then
      say "$1; waiting for one (up to $(dur "$left") more, then a GitHub macOS runner takes it; asking again every ${WAIT_POLL} s)"
    else
      say "$1; waiting for one (up to $(dur "$WAIT_SECS"), asking again every ${WAIT_POLL} s; --wait 0 does not wait)"
    fi
    WAIT_SAID=1
  fi
  # Never past the end of the wait (the poll may be a fraction of a second in the tests).
  sleep "$(awk -v p="$WAIT_POLL" -v l="$left" 'BEGIN { print (p < l ? p : l) }')"
}
# On the way out: this run's folder goes from every Mac the sources went to but that did not
# run it to the end (a busy one, a stopped run), and the scratch files here go.
SENT=" "; DONE_ON=""
# A command on Mac $1, in the foreground (a minute at most); its output is dropped.
mac_sh() {
  hx host_exec "$(python3 -c 'import json,sys; print(json.dumps({"host": sys.argv[1], "argv": ["/bin/bash", "-c", sys.argv[2]], "timeout_ms": int(sys.argv[3])}))' "$1" "$2" "${3:-60000}")" >/dev/null 2>&1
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
# The Macs where this run's folder there IS its folder here: this computer, for a task of its own
# (its task directory is ~/.local/state/open-walnut/tasks/<id> on both sides). That folder holds what
# the run brings back, so only its queue place and its sources ever go from it.
HERE_DIR=" "
# Give this run's place in Mac $1's queue back and remove its folder there.
drop_folder() {
  case "$HERE_DIR" in
    *" $1 "*) mac_sh "$1" "D=\"\$HOME/$REMOTE_REL\"; $LEAVE_SH; rm -rf \"\$D/src\"" || true ;;
    *) mac_sh "$1" "D=\"\$HOME/$REMOTE_REL\"; $LEAVE_SH; rm -rf \"\$D\"" || true ;;
  esac
}
leave() {
  local h
  for h in $SENT; do
    [ "$h" != "$DONE_ON" ] || continue
    drop_folder "$h"
  done
  rm -f "$LOCAL/src.tgz" "$LOCAL/.packed" "$LOCAL/.gh-err" "$LOCAL/.op-args.json" "$LOCAL/.op-err" "$LOCAL/.read-err" "$LOCAL/.skips" "$LOCAL/.copy-err" "$LOCAL/.start-err" "$LOCAL/.hx-err"
  # A job hx ran here: its log is run.log by now, and a job still running keeps writing to its open file.
  rm -rf "$LOCAL/.here-jobs"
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
# is left out, as the build there would not see it either; tar would refuse the whole pack. The list
# (.packed) is what a GitHub runner must hold to take the run (github_twin).
( cd "$ROOT" && git ls-files -co --exclude-standard -z -- ios-native native/walnut-connect scripts/lib ${REFS[@]+"${REFS[@]}"} \
    | while IFS= read -r -d '' f; do if [ -e "$f" ]; then printf '%s\0' "$f"; fi; done > "$LOCAL/.packed" \
    && tar --null -T "$LOCAL/.packed" -czf "$LOCAL/src.tgz" ) \
  || die "could not pack the sources"
say "packed $(du -h "$LOCAL/src.tgz" | cut -f1) of sources ($(git -C "$ROOT" rev-parse --short HEAD)$([ -n "$(git -C "$ROOT" status --porcelain -- ios-native)" ] && echo ', with uncommitted changes'))"

# A GitHub macOS runner takes the run when the Macs keep refusing it, but only for sources GitHub's
# main already holds (2026-12-07, the Walnut VP: never a push of a task's unlanded work to test it,
# which would publish it): GH_SHA is the newest of main's last IOS_FLEET_GITHUB_DEPTH commits that
# holds exactly the files packed here (uncommitted and new ones included; with --server, which builds
# a Walnut from that commit too, the whole checkout), else empty. Looked up once, when first needed.
GH_REPO=${IOS_FLEET_GITHUB_REPO:-EvanZhang008/open-walnut}
GH_URL=${IOS_FLEET_GITHUB_URL:-https://github.com/$GH_REPO.git}
# The host whose gh dispatches the run and fetches its results: this Walnut's own Mac by default.
GH_HOST=${IOS_FLEET_GH_HOST:-__local__}
GH_DEPTH=${IOS_FLEET_GITHUB_DEPTH:-300}
# GitHub's main, fetched into a ref of its own: never FETCH_HEAD, which another agent's fetch in the
# same clone may be about to read, and each later fetch brings only what is new.
GH_REF=refs/ios-fleet/github-main
PACK_PATHS=(ios-native native/walnut-connect scripts/lib ${REFS[@]+"${REFS[@]}"})
# A command with a deadline (its whole process group): a fetch that hangs never holds the run.
deadline() {
  perl -e '$t = shift; $pid = fork; if (!$pid) { setpgrp(0, 0); exec @ARGV; exit 127 }
    $SIG{ALRM} = sub { kill "TERM", -$pid; exit 124 }; alarm $t; waitpid($pid, 0); exit($? >> 8)' "$@"
}
# The packed paths of a tree or commit, as git lists them: the same list is the same sources.
paths_of() { git -C "$ROOT" ls-tree "$1" -- "${PACK_PATHS[@]}" 2>/dev/null; }
# What a GitHub run would have to test, as a tree of a throwaway index: exactly the packed files, or
# with --server the whole checkout as `git add -A` sees it (from a fresh index: a copy of the
# checkout's own would keep its skip-worktree and assume-unchanged files out of the add). Any git
# failure is no tree, never the committed one
# taken for the files. Made right after the pack, from the files as they were packed: an edit while
# the run waits for a Mac changes neither what goes to a Mac nor what a GitHub runner must hold.
checkout_tree() {
  local tmp idx tree=""
  tmp=$(mktemp -d) || return 1
  idx="$tmp/index"
  if [ -n "$SERVER" ]; then
    GIT_INDEX_FILE=$idx git -C "$ROOT" read-tree HEAD >/dev/null 2>&1 \
      && GIT_INDEX_FILE=$idx git -C "$ROOT" add -A >/dev/null 2>&1 \
      && tree=$(GIT_INDEX_FILE=$idx git -C "$ROOT" write-tree 2>/dev/null)
  else
    GIT_INDEX_FILE=$idx git -C "$ROOT" read-tree --empty >/dev/null 2>&1 \
      && ( cd "$ROOT" && GIT_INDEX_FILE=$idx git update-index --add -z --stdin < "$LOCAL/.packed" ) >/dev/null 2>&1 \
      && tree=$(GIT_INDEX_FILE=$idx git -C "$ROOT" write-tree 2>/dev/null)
  fi
  rm -rf "$tmp"
  [ -n "$tree" ] && printf '%s' "$tree"
}
PACKED_TREE=""
if [ "$GITHUB" != never ] && [ "$MODE" != run ]; then PACKED_TREE=$(checkout_tree) || PACKED_TREE=""; fi
github_twin() {
  local want c
  [ -n "$PACKED_TREE" ] || return 1
  # No FETCH_HEAD written (git 2.29 and later), which another agent's pull in the same clone may be
  # about to read.
  local nofh=()
  case "$(git fetch -h 2>&1)" in *write-fetch-head*) nofh=(--no-write-fetch-head) ;; esac
  deadline "${IOS_FLEET_GITHUB_FETCH_SECS:-120}" env GIT_TERMINAL_PROMPT=0 \
    git -C "$ROOT" fetch -q --no-tags ${nofh[@]+"${nofh[@]}"} "$GH_URL" "+main:$GH_REF" >/dev/null 2>&1 || return 1
  [ -n "$SERVER" ] || { want=$(paths_of "$PACKED_TREE"); [ -n "$want" ] || return 1; }
  for c in $(git -C "$ROOT" rev-list --first-parent -n "$GH_DEPTH" "$GH_REF" 2>/dev/null); do
    if [ -n "$SERVER" ]; then
      [ "$(git -C "$ROOT" rev-parse "$c^{tree}" 2>/dev/null)" = "$PACKED_TREE" ] && { printf '%s' "$c"; return 0; }
    else
      [ "$(paths_of "$c")" = "$want" ] && { printf '%s' "$c"; return 0; }
    fi
  done
  return 1
}
# A GitHub run's inputs are public (its page shows them): only plain test selectors and options go
# there, never a path of this machine or free text. (No {m,n} bound over 255 here: macOS's regex
# library refuses it.)
gh_args_ok() {
  local a
  for a in ${ARGS[@]+"${ARGS[@]}"}; do
    if [ ${#a} -gt 300 ] || ! [[ "$a" =~ ^[A-Za-z0-9_.:/=,+-]+$ ]] || [[ "$a" == /* || "$a" == *..* || "$a" == *//* ]]; then
      GH_BAD=$a; return 1
    fi
  done
}
# The host that dispatches the run has gh, signed in to github.com: asked before the run is promised
# to GitHub. GH_READY_WHY says what stood in the way.
GH_READY_WHY=""
gh_ready() {
  local got
  if ! got=$(op_again host_exec "$(python3 -c 'import json,sys; print(json.dumps({"host": sys.argv[1], "argv": ["/bin/bash", "-c", "command -v \"${GH:-gh}\" >/dev/null || exit 3; \"${GH:-gh}\" auth status -h github.com >/dev/null 2>&1 || exit 4"], "timeout_ms": 30000}))' "$GH_HOST")" 2>"$LOCAL/.gh-err"); then
    GH_READY_WHY="could not ask $GH_HOST whether gh is signed in ($(grep -v '^ *$' "$LOCAL/.gh-err" | tail -1 | cut -c1-200))"
    rm -f "$LOCAL/.gh-err"; return 1
  fi
  rm -f "$LOCAL/.gh-err"
  case $(printf '%s' "$got" | js 'print(d.get("exitCode"))') in
    0) return 0 ;;
    3) GH_READY_WHY="gh is not installed on $GH_HOST, which dispatches GitHub runs (IOS_FLEET_GH_HOST)" ;;
    4) GH_READY_WHY="gh is not signed in to github.com on $GH_HOST, which dispatches GitHub runs (gh auth login there, or IOS_FLEET_GH_HOST)" ;;
    *) GH_READY_WHY="the gh check on $GH_HOST did not finish" ;;
  esac
  return 1
}
# GitHub's own line for a macOS runner (2026-12-23, the Walnut VP: in 260 of 305 minutes an Apple
# silicon job of ours waited there while one of the five places was free): while a run of this
# workflow has waited GH_BACKLOG_SECS (5 min) for a runner, a new one would wait behind it, so the run
# stays in the Macs' line instead, up to GH_BACKLOG_HOLD_SECS (1 h) more. GH_BACKLOG says what was seen;
# the line is looked at once every GH_BACKLOG_CHECK_SECS, and an answer that cannot be read is no backlog.
GH_BACKLOG_SECS=${IOS_FLEET_GH_BACKLOG_SECS:-300}
GH_BACKLOG_HOLD_SECS=${IOS_FLEET_GH_BACKLOG_HOLD_SECS:-3600}
GH_BACKLOG_CHECK_SECS=${IOS_FLEET_GH_BACKLOG_CHECK_SECS:-300}
GH_BACKLOG=""; GH_BACKLOG_AT=""; BACKLOG_SAID=0
gh_backlog() {
  local now got
  now=$(date +%s)
  if [ -z "$GH_BACKLOG_AT" ] || [ $(( now - GH_BACKLOG_AT )) -ge "$GH_BACKLOG_CHECK_SECS" ]; then
    GH_BACKLOG_AT=$now
    # shellcheck disable=SC2016
    got=$(op_again host_exec "$(python3 -c 'import json,sys; print(json.dumps({"host": sys.argv[1], "argv": ["/bin/bash", "-c",
      "\"${GH:-gh}\" run list -R \"$1\" -w ios-fleet.yml -s queued -L 30 --json createdAt 2>/dev/null | python3 -c \"$3\" \"$2\"", "_",
      sys.argv[2], sys.argv[3], sys.argv[4]], "timeout_ms": 30000}))' "$GH_HOST" "$GH_REPO" "$GH_BACKLOG_SECS" 'import calendar, json, sys, time
try: runs = json.load(sys.stdin)
except ValueError: runs = []
ages = [time.time() - calendar.timegm(time.strptime(r["createdAt"], "%Y-%m-%dT%H:%M:%SZ")) for r in runs if r.get("createdAt")]
old = [a for a in ages if a >= float(sys.argv[1])]
if old: print("BACKLOG %d %d" % (len(old), max(old) // 60))')" 2>/dev/null) || got=""
    GH_BACKLOG=$(printf '%s' "$got" | python3 -c 'import json, sys
try: out = json.load(sys.stdin).get("output") or ""
except ValueError: out = ""
for l in out.splitlines():
    w = l.split()
    if len(w) == 3 and w[0] == "BACKLOG" and w[1].isdigit() and w[2].isdigit():
        print("%s run%s of ours waiting there for a runner, the oldest %s min" % (w[1], "" if w[1] == "1" else "s", w[2])); break' 2>/dev/null)
  fi
  [ -n "$GH_BACKLOG" ]
}
GH_SHA=""; GH_NOT=""; GH_CHECKED=0; GH_BAD=""
twin_once() {
  local what="iOS sources"
  [ "$GH_CHECKED" = 0 ] || return 0
  GH_CHECKED=1
  [ "$GITHUB" != never ] || return 0
  if [ "$MODE" = run ]; then
    GH_NOT="a command run (run mode) never goes to a GitHub runner: the command is not GitHub main's code"; return 0
  fi
  if ! gh_args_ok; then
    GH_NOT="its arguments are not all plain test selectors (\"$GH_BAD\"), and a GitHub run's inputs are public"; return 0
  fi
  [ -z "$SERVER" ] || what="sources (with --server, the whole checkout)"
  if GH_SHA=$(github_twin); then
    if gh_ready; then
      say "these $what are GitHub main's ${GH_SHA:0:12} too: a GitHub macOS runner can take this run"
    else
      GH_SHA=""; GH_NOT=$GH_READY_WHY
    fi
  else
    GH_SHA=""
    GH_NOT="its $what are none of GitHub main's last $GH_DEPTH commits (unlanded or uncommitted changes, or GitHub unreadable from here), and a runner tests only what GitHub's main holds: land them, then run again"
  fi
}
if [ -n "$AUDIO_WHY" ]; then
  twin_once
  [ -n "$GH_SHA" ] || die "$AUDIO_REFUSED; a GitHub runner cannot take it either: $GH_NOT" 64
  GITHUB=now
fi
if [ "$GITHUB" = now ]; then
  twin_once
  [ -n "$GH_SHA" ] || die "a GitHub runner cannot take this run: $GH_NOT" 76
fi

# Since when the Macs have refused this task's runs: this run's start, or an earlier try's when that
# one ended refused at most 20 minutes before (a task that tries again keeps its time). Cleared when
# a run starts on a Mac or on GitHub.
CLOCK="$WALNUT_TASK_DIR/ios-fleet/.macs-refused"
BLOCK_START=$WAIT_START
if [ -f "$CLOCK" ] && read -r since last < "$CLOCK" && [[ "$since" =~ ^[0-9]+$ && "$last" =~ ^[0-9]+$ ]] \
    && [ $(( WAIT_START - last )) -le "${IOS_FLEET_CLOCK_KEEP_SECS:-1200}" ] && [ "$since" -lt "$WAIT_START" ]; then
  BLOCK_START=$since
  say "the Macs have refused this task's iOS runs for $(dur $(( WAIT_START - since ))) already (earlier tries)"
fi
clock_keep() { printf '%s %s\n' "$BLOCK_START" "$1" > "$CLOCK" 2>/dev/null || true; }
clock_clear() { rm -f "$CLOCK"; }
# Set (to why) once the run goes to GitHub instead of a Mac.
GO_GITHUB=""; RUN_KIND=mac
[ "$GITHUB" != now ] || GO_GITHUB=$([ -n "$AUDIO_WHY" ] && echo "no Mac may play its audio" || echo "asked for (${SERVER:+--server, }--github)")
# Off to GitHub: the Macs it was sent to give its places back and lose its folder (as leave() does
# on the way out), and the GitHub run is the one pick left.
to_github() {
  local h
  say "$GO_GITHUB: it runs on a GitHub macOS runner instead, at GitHub main ${GH_SHA:0:12} (the same sources)"
  case " ${FLAGS[*]-} " in *" --udid "*|*" --keep-xcresult "*) say "--udid and --keep-xcresult do not go to GitHub: the runner makes its own simulator, and the result bundle is never public" ;; esac
  for h in $SENT; do drop_folder "$h"; done
  SENT=" "; QUEUED_ON=" "; BUSY_LAST=" "; RUN_KIND=github
  PICKS=$(printf '%s\tGitHub Actions (%s), dispatched with gh on %s' "$GH_HOST" "$GH_REPO" "$GH_HOST")
  clock_clear
}
GH_FLAGS=()
for f in ${FLAGS[@]+"${FLAGS[@]}"}; do case $f in --video|--stub) GH_FLAGS+=("$f") ;; esac; done
[ -z "$SERVER" ] || GH_FLAGS+=(--server "$SERVER")

if [ -z "$GO_GITHUB" ]; then
  pick
  while [ -z "$PICKS" ]; do
    wait_turn "no iOS Mac can take a run now (each is busy, offline, or has no simulator runtime)"
    [ -z "$GO_GITHUB" ] || break
    pick
  done
fi
if [ -n "$GO_GITHUB" ]; then to_github
elif [ "$WAIT_SAID" != 0 ]; then say "a Mac is free after $(( $(date +%s) - WAIT_START )) s of waiting"; fi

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
      say "$(printf '%s' "$sent" | js 'print(d.get("outcome") or "sent")')"
      case $sent in *"Copied on this computer"*) [ ! "$HOME/$REMOTE_REL" -ef "$LOCAL" ] || HERE_DIR="$HERE_DIR$H " ;; esac ;;
  esac
  if [ "$RUN_KIND" = github ]; then
    # The GitHub half needs only its own script from the sources there.
    SCRIPT="D=\"\$HOME/$REMOTE_REL\"; mkdir -p \"\$D/src\" && tar -xzf \"\$D/src.tgz\" -C \"\$D/src\" ios-native/tests/fleet/github-run.sh && exec /bin/bash \"\$D/src/ios-native/tests/fleet/github-run.sh\" \"\$D\" $(q "$GH_SHA" "$MODE" ${GH_FLAGS[@]+"${GH_FLAGS[@]}"} -- ${ARGS[@]+"${ARGS[@]}"})"
  else
    # Unpacked once for a run: one that waits for a free Mac asks again every minute, and unpacking the same
    # 1,450 files for each ask was most of a Mac's file changes (2026-12-28: 4,360 of 7,700 in a minute).
    SCRIPT="${HERE_BECAUSE:+export SIM_LANE_B_HERE=$(q "$HERE_BECAUSE"); }D=\"\$HOME/$REMOTE_REL\"; mkdir -p \"\$D/src\" && { [ -f \"\$D/src/.unpacked\" ] || { tar -xzf \"\$D/src.tgz\" -C \"\$D/src\" && : > \"\$D/src/.unpacked\"; }; } && exec /bin/bash \"\$D/src/ios-native/tests/fleet/remote-run.sh\" \"\$D\" $(q "$MODE" ${FLAGS[@]+"${FLAGS[@]}"} --min-idle "$MIN_IDLE" --max-load "$MAX_LOAD" -- ${ARGS[@]+"${ARGS[@]}"})"
  fi
  START_ARGS=$(python3 -c 'import json,sys; print(json.dumps({"host": sys.argv[1], "argv": ["/bin/bash", "-c", sys.argv[2]], "background": True, "timeout_ms": 7200000}))' "$H" "$SCRIPT")
  # A start Walnut never received (hub_unreachable: "nothing ran"; needs_leader: this host's
  # replica refused it while the Mac's Walnut was away, so nothing reached the Mac) is asked
  # again, 10 s apart for up to AGAIN_TRIES times; one that may have reached the Mac (a timeout,
  # a lost answer) is not, so a run never starts twice (2026-11-08: the server was away for a
  # moment on a loaded Mac, and a run that had waited hours for a calm Mac gave up).
  for ((i = 1; i <= AGAIN_TRIES; i++)); do
    started=$(hx host_exec "$START_ARGS" 2>"$LOCAL/.start-err") && break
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
  case $JOB in here-*) say "running on this computer as $JOB (Walnut runs no host_exec through itself; a stop of this script stops it)" ;; *) say "running on $H as job $JOB (host_exec_stop stops it)" ;; esac
  # Ctrl-C or a stop here stops the run there too.
  trap 'hx host_exec_stop "{\"host\":\"$H\",\"job_id\":\"$JOB\"}" >/dev/null 2>&1; say "stopped job $JOB on $H"; exit 130' INT TERM HUP
  OFF=0; FAILS=0; SAME=0; LOG="$LOCAL/run.log"; : > "$LOG"
  # Every byte of the log, to its end after the run stops: the result line is the last one.
  # The terminal gets the lines that matter (a test run prints megabytes of app logs);
  # --verbose prints everything. The whole log is run.log either way.
  while :; do
    # The answer whole (`_full`): this loop reads it as data, and an agent's shortened answer
    # leaves a long line out (2026-11-24: a 256 KB xcodebuild line read the same 4 KB 7,700 times).
    if ! got=$(hx host_exec_read "{\"host\":\"$H\",\"job_id\":\"$JOB\",\"offset\":$OFF,\"wait_ms\":15000,\"_full\":true}" 2>"$LOCAL/.read-err"); then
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
  RAN=1; DONE_ON=$H; QUEUED_ON=${QUEUED_ON/ $H / }; clock_clear
  GH_RUN_URL=$(printf '%s' "$RES" | js 'print(d.get("url") or "")')
  [ -z "$GH_RUN_URL" ] || say "ran on a GitHub macOS runner: $GH_RUN_URL"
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
    case "$HERE_DIR" in
      *" $H "*) CLEANUP="rm -rf \"\$HOME/$REMOTE_REL/src\"" ;;
      *) CLEANUP="rm -rf \"\$HOME/$REMOTE_REL\"" ;;
    esac
    [ "$CLEAN" = 1 ] && CLEANUP="$CLEANUP \"\$HOME/.local/state/open-walnut/tasks/$TASK_ID/ios-fleet/DerivedData\""
    hx host_exec "$(python3 -c 'import json,sys; print(json.dumps({"host": sys.argv[1], "argv": ["/bin/bash", "-c", sys.argv[2]], "timeout_ms": 60000}))' "$H" "$CLEANUP")" >/dev/null || true
  fi
  break
done <<< "$PICKS"
[ "$RAN" = 0 ] || break
# A GitHub run never answers busy: its start failed (its words above).
[ "$RUN_KIND" = mac ] || die "the GitHub run did not start through $GH_HOST" 1
BUSY_LAST=$BUSY_NOW
wait_turn "every iOS Mac that could take it is busy$(self_note)"
if [ -z "$GO_GITHUB" ]; then
  pick
  while [ -z "$PICKS" ]; do
    wait_turn "no iOS Mac can take a run now (each is busy, offline, or has no simulator runtime)$(self_note)"
    [ -z "$GO_GITHUB" ] || break
    pick
  done
fi
[ -z "$GO_GITHUB" ] || to_github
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
# GitHub mails the run's end too, and Walnut hands that mail to this task. Its result is said above, so
# the mail need not start a turn for it. Last on purpose: a script stopped before here told nobody, and
# the mail comes. Not taken by Walnut, it comes too.
if printf '%s' "$RES" | js 'sys.exit(0 if d.get("ended") is True and d.get("url") else 1)'; then
  op api "$(python3 -c 'import json,sys; print(json.dumps({"method": "POST", "path": "/api/v1/router/run-read", "body": {"url": sys.argv[1]}}))' "$GH_RUN_URL")" >/dev/null 2>&1 || true
fi
exit "$STATUS"
}
