# The deploy queue of scripts/deploy-committed.sh: at most one production restart
# per gap, and each deploy ships the newest commit of then.
#
# 2026-11-03: 27 production restarts in one day, two of them 7 minutes apart while
# the link to a remote host was already failing; every restart costs every open
# window seconds of timeouts and pushes a new daemon to every host. A deploy inside
# the old 120 s cooldown exited 0 saying the server was current while the caller's
# commit was not live, and two at once failed outright.
#
# Now a caller files a request (its commit) and waits; ONE runner, detached from
# every caller so a caller's timeout never cuts a deploy, does the deploys:
#   - nothing goes out sooner than WALNUT_DEPLOY_MIN_GAP_SECS (600) after the last
#     restart (this queue's own record, dev-prod.sh's success stamp, the served
#     build's time, whichever is latest) or 125 s after a deploy attempt;
#   - the build starts at most WALNUT_DEPLOY_PREBUILD_SECS (475) before the gap ends, as late as the
#     last five builds allow (dq_prebuild_fit), and the
#     stop of the old server waits for the gap's end (dq_hold_gap, dev-prod.sh right
#     before the stop): the gap still holds restarts apart, and no longer adds a build
#     on top of it (2026-11-23: a commit waited the gap's 10 minutes, then 8 more for
#     the build that only began then);
#   - then it deploys the checkout's HEAD of that moment, which carries every
#     waiting commit on it (a commit HEAD does not carry goes alone, in turn,
#     unless that would take production back: a commit a rebase replaced);
#   - with `git config walnut.deployCeiling <ref>` set (a ref that a later test of main moves
#     to each commit it passed), it deploys that ref instead of HEAD, and a waiting commit the
#     ref does not carry yet is answered "held": production goes only to tested commits;
#   - it runs detached from every caller, with none of a caller's WALNUT_DEVPROD_*
#     knobs (a rehearsal's own excepted);
#   - every caller whose commit it carried hears "deployed X, which contains your
#     commit", or its failure with the log; a commit production already serves is
#     answered at once, as before.
# WALNUT_DEPLOY_NO_WAIT=1 files the request and returns; WALNUT_DEPLOY_WAIT_SECS
# (2400) caps a caller's wait (the runner goes on). WALNUT_DEVPROD_FORCE=1 and a dry
# run skip the queue. A rehearsal keeps its queue in its own state dir.
# State (WALNUT_DEPLOY_QUEUE_DIR, else ~/.local/state/open-walnut/deploy-queue):
#   requests/<id>  a waiting commit     results/<id>  ok|failed|refused|held <target> <log> <code>
#   runner.lock/   the runner's pid     current       the deploy running now
#   next-at        when it may go       last-restart  its last deploy that served
#   stop-at        when the running deploy may stop production (its build began before the gap's end)
#   logs/          one log per deploy   runner.log    the runner's own lines
#   busy, moving   why next-at waits (a busy Mac, a move production runs)
#   disk           why a deploy waits for room on the data disk (with next-at: until when)
#   holding        what the running deploy's built server waits on before it stops production
#                  (the gap, a move, a freeze, a busy Mac, the Mac asleep, a pause in the input):
#                  "<since> <pid> <reason>"; dq_hold_note reads it
# Ratchet: tests/scripts/deploy-queue.test.ts. Needs SERVE_ROOT, JS_RUN and DQ_SCRIPT (the runner;
# dev-prod.sh sources it for its holds before the stop: dq_hold_gap, dq_hold_moves, dq_hold_set).

# 1200 since 2026-11-26 (300 from 2026-11-23, 600 before). The 5-minute gap made every land its own
# restart: 104 restarts in a day (42 to 69 a day before it), and each one, short as its stop is
# (4.2 to 4.9 s), drops every open window's socket, every host's link and every open session's
# history read, which all come back after it (2026-11-26: 104 socket drops in the browser, 34 of
# 34 newdev disconnects, 68 failed history reads). Replayed over that day's 237 lands that change
# production, 20 minutes halves the restarts and puts a land live in about 16 minutes (median),
# as before 2026-11-23; the build still starts WALNUT_DEPLOY_PREBUILD_SECS before the gap's end.
# 1800 since 2026-12-11 (Walnut VP, with the in-use gap at an hour): each restart still cost every
# window a reconnect and a reload and wrote about 450 MB, 35 restarts on 12-10.
# 600 since 2026-12-23, and the same while someone uses Walnut: the user asked for every wait between a
# finished change and its use to go "almost zero", and knows each restart as a few seconds without an
# answer. The day before, a built deploy stood 25 to 36 minutes before its restart, and a land was live
# after 36 minutes (median). About one build long, so commits landing meanwhile still go out together.
DQ_GAP="${WALNUT_DEPLOY_MIN_GAP_SECS:-600}"
[[ "$DQ_GAP" =~ ^[0-9]+$ ]] || DQ_GAP=600
# Half that once nobody has used Walnut for DQ_USE_IDLE (2026-12-24): a restart costs nobody anything then,
# and the wait for the next deploy was the longest part of a change's way to production (11 of 38 minutes,
# median of 381 in a day). No shorter: a build takes about 5 minutes and may begin 125 s after a restart,
# so the build, not this gap, sets the pace. The runner picks one of the two each round (dq_gap_pick);
# someone who comes back while a build runs gets the whole gap again (dq_hold_in_use).
# That is the first deploy after they left. The ones after it, while still nobody is there, come at least
# DQ_AWAY_NEXT apart (2026-12-29: 10 of 14 restarts of one evening came with nobody there, 5 to 8 minutes
# apart; nobody waits then, and each costs the sessions and the machine). A dq_urgent of a named kind keeps the shorter one.
# WALNUT_DEPLOY_MIN_GAP_SECS alone sets them all.
DQ_GAP_WHOLE=$DQ_GAP
DQ_AWAY_GAP="${WALNUT_DEPLOY_AWAY_GAP_SECS:-${WALNUT_DEPLOY_MIN_GAP_SECS:-300}}"
[[ "$DQ_AWAY_GAP" =~ ^[0-9]+$ ]] && DQ_AWAY_GAP=$(( 10#$DQ_AWAY_GAP )) || DQ_AWAY_GAP=300
(( DQ_AWAY_GAP <= DQ_GAP )) || DQ_AWAY_GAP=$DQ_GAP
DQ_AWAY_NEXT="${WALNUT_DEPLOY_AWAY_NEXT_GAP_SECS:-${WALNUT_DEPLOY_AWAY_GAP_SECS:-${WALNUT_DEPLOY_MIN_GAP_SECS:-1200}}}"
[[ "$DQ_AWAY_NEXT" =~ ^[0-9]+$ ]] && DQ_AWAY_NEXT=$(( 10#$DQ_AWAY_NEXT )) || DQ_AWAY_NEXT=1200
dq_gap_pick() { # $1 = 1: nobody uses Walnut; 2: and nobody did at the last restart either
  case "${1:-}" in 1) DQ_GAP=$DQ_AWAY_GAP ;; 2) DQ_GAP=$DQ_AWAY_NEXT ;; *) DQ_GAP=$DQ_GAP_WHOLE ;; esac
}
# After any deploy attempt (dev-prod.sh's own 120 s cooldown answers sooner). WALNUT_DEPLOY_ATTEMPT_GAP_SECS
# for tests, whose stub has no cooldown.
DQ_ATTEMPT_GAP="${WALNUT_DEPLOY_ATTEMPT_GAP_SECS:-125}"
[[ "$DQ_ATTEMPT_GAP" =~ ^[0-9]+$ ]] || DQ_ATTEMPT_GAP=125
# How long before the gap's end the build may start (its stop still waits for the end). At most the
# gap less the attempt gap: a build never starts inside dev-prod.sh's cooldown after the last
# restart, where it would be skipped and tried again at once. That most is the default: a build with its
# checks takes about 10 minutes (5 of them the build), so each second it begins later is one the commits wait after the gap
# (420 until 2026-12-23 evening).
DQ_PREBUILD="${WALNUT_DEPLOY_PREBUILD_SECS:-475}"
[[ "$DQ_PREBUILD" =~ ^[0-9]+$ ]] || DQ_PREBUILD=475
dq_prebuild_cap() { (( DQ_PREBUILD <= DQ_GAP - DQ_ATTEMPT_GAP )) || DQ_PREBUILD=$(( DQ_GAP > DQ_ATTEMPT_GAP ? DQ_GAP - DQ_ATTEMPT_GAP : 0 )); }
dq_prebuild_cap
# A busy Mac stretches the gap (2026-11-09: four deploys an hour, each a full build of the web app
# and five compiled files, took this Mac's load to 200 to 400 with an iOS build and a test run, and
# messages to sessions waited on the server's queue lock): once a build may begin (DQ_PREBUILD before
# the gap's end, 125 s after the restart), it waits while the Mac's 1-minute load stays over
# WALNUT_DEPLOY_BUSY_LOAD per CPU (4) with little of its CPU idle (dq_busy_load), until
# WALNUT_DEPLOY_BUSY_GAP_SECS (180) after the last restart, or 55 s after the oldest commit waiting, whichever is later; then it goes whatever the load, so the
# commits waiting go out together in one build. It counts from the restart, so it must stay past
# DQ_GAP - DQ_PREBUILD or it holds nothing (2026-11-26 to 11-30 the gap had outgrown it, unseen:
# tests/scripts/deploy-queue-gaps.test.ts).
# 720 until 2026-12-23: the build waited 9 minutes beside a gap it could have used, 16 times on 12-22 and
# 12-23 (166 minutes), most of them to the end with the load no lower. The build runs under the server's
# priority (build-priority.sh) and takes its web app and type check from another machine, and the
# restart itself still keeps the whole gap. 360 until that evening: a build takes about 5 minutes, so one
# begun at 6 was not ready when the gap ended. 300 for a few hours: the load never fell in those two minutes.
DQ_BUSY_GAP="${WALNUT_DEPLOY_BUSY_GAP_SECS:-180}"
[[ "$DQ_BUSY_GAP" =~ ^[0-9]+$ ]] || DQ_BUSY_GAP=180
# The build starts as late as the last five builds allow (2026-12-24: one was ready 2 minutes before its gap
# ended, and the commits landed in those 2 minutes waited a whole deploy more): the slowest of them and 100 s
# (45, and the 55 a busy Mac may add) before the gap's end, never earlier than DQ_PREBUILD, never under 240 s. Under three on record: DQ_PREBUILD.
# dq_hold_gap writes down how long each took to be ready ($q/build-secs). The busy stretch keeps its 55 s.
DQ_PREBUILD_MOST=$DQ_PREBUILD; DQ_BUSY_GAP_LEAST=$DQ_BUSY_GAP
dq_build_took() { # $1 = now: the deploy the runner began is ready to restart
  local q at; q="$(dq_dir)"
  { read -r _ at _ < "$q/current"; } 2>/dev/null || return 0
  [[ "${at:-}" =~ ^[0-9]+$ ]] && (( $1 >= at )) || return 0
  { { tail -n 4 "$q/build-secs" 2>/dev/null || true; echo $(( $1 - at )); } > "$q/build-secs.$$" && mv -f "$q/build-secs.$$" "$q/build-secs"; } 2>/dev/null || true
}
dq_prebuild_fit() { # for the gap the runner picked
  local n=0 most=0 v
  DQ_PREBUILD=$DQ_PREBUILD_MOST; DQ_BUSY_GAP=$DQ_BUSY_GAP_LEAST; dq_prebuild_cap
  [[ -z "${WALNUT_DEPLOY_PREBUILD_SECS-}" ]] || return 0
  while read -r v; do if [[ "$v" =~ ^[0-9]+$ ]]; then n=$(( n + 1 )); (( v <= most )) || most=$v; fi; done < <(cat "$(dq_dir)/build-secs" 2>/dev/null || true)
  (( n >= 3 )) || return 0
  most=$(( most + 100 )); (( most >= 240 )) || most=240
  (( most >= DQ_PREBUILD )) || DQ_PREBUILD=$most
  if [[ -z "${WALNUT_DEPLOY_BUSY_GAP_SECS-}" ]] && (( DQ_GAP - DQ_PREBUILD + 55 > DQ_BUSY_GAP )); then DQ_BUSY_GAP=$(( DQ_GAP - DQ_PREBUILD + 55 )); fi
}
# Tight memory (critical pressure, dq_busy_mem) waits up to WALNUT_DEPLOY_MEM_GAP_SECS (720) after the
# restart, two minutes past the gap, or two minutes past a later commit: a build then costs the user's
# own apps. Why warn and a full swap hold nothing: dq_busy_mem.
DQ_MEM_GAP="${WALNUT_DEPLOY_MEM_GAP_SECS:-720}"
[[ "$DQ_MEM_GAP" =~ ^[0-9]+$ ]] || DQ_MEM_GAP=720
# While a person uses Walnut, at most one restart per DQ_USE_GAP (dq_in_use, dq_urgent, dq_hold_in_use).
# A copy of this file alone (a test fixture) has none of it: nobody is ever in use there.
if [[ -f "$(dirname "${BASH_SOURCE[0]}")/deploy-in-use.sh" ]]; then
  # shellcheck source=deploy-in-use.sh
  . "$(dirname "${BASH_SOURCE[0]}")/deploy-in-use.sh"
else
  DQ_USE_GAP=0; DQ_USE_GAP_ANY=0; DQ_USE_IDLE=0; DQ_USE_SETTLE=0; DQ_USE_FLOOR=0; DQ_USE_MAX=0; DQ_QUIET=0; DQ_QUIET_MAX=0; DQ_QUIET_SETTLE=0
  dq_in_use() { :; }; dq_use_read() { DQ_USE_NOW=; DQ_USE_MAC=0; }; dq_urgent() { :; }; dq_asked() { return 1; }; dq_left_before() { return 1; }; dq_hold_in_use() { :; }; dq_wait_quiet() { :; }; dq_quiet_recheck() { :; }; dq_quiet_back() { return 1; }
fi
DQ_BUSY_LOAD="${WALNUT_DEPLOY_BUSY_LOAD:-4}"
[[ "$DQ_BUSY_LOAD" =~ ^[0-9]+(\.[0-9]+)?$ ]] || DQ_BUSY_LOAD=4
# A Mac with this much of its CPU idle (percent, read over a second) is not busy, whatever its load.
DQ_BUSY_IDLE="${WALNUT_DEPLOY_BUSY_IDLE:-20}"
[[ "$DQ_BUSY_IDLE" =~ ^[0-9]+$ ]] || DQ_BUSY_IDLE=20
# macOS counts every runnable thread as load, and one booted simulator holds over a hundred of them
# (2026-12-23: load 405 with 40% of the CPU idle, 147 with 35%). Nothing when it cannot be read.
# WALNUT_DEPLOY_IDLE_TEST stands in for it; a test's own load has no idle of the machine beside it.
dq_cpu_idle() {
  local i="${WALNUT_DEPLOY_IDLE_TEST:-}"
  if [[ -z "$i" && -z "${WALNUT_DEPLOY_LOAD_TEST:-}" && "$(uname -s)" == Darwin ]]; then
    i="$(iostat -n0 -c 2 -w 1 2>/dev/null | awk 'END { print $3 }')"
  fi
  [[ "$i" =~ ^[0-9]+$ ]] && (( 10#$i <= 100 )) && printf '%s' "$(( 10#$i ))"
  return 0
}
# The 1-minute load when it is over the busy line and the CPU has little idle, else nothing. WALNUT_DEPLOY_LOAD_TEST stands in
# for the machine's load in tests (a path: the load written in that file, read each time).
dq_busy_load() {
  local l c i line="${1:-$DQ_BUSY_LOAD}"
  l="${WALNUT_DEPLOY_LOAD_TEST:-}"
  [[ "$l" != /* ]] || l="$(cat "$l" 2>/dev/null)"
  [[ -n "$l" ]] || l="$(sysctl -n vm.loadavg 2>/dev/null | awk '{print $2}')"
  [[ -n "$l" ]] || l="$(awk '{print $1}' /proc/loadavg 2>/dev/null)"
  c="$(sysctl -n hw.ncpu 2>/dev/null || nproc 2>/dev/null || echo 1)"
  l="$(awk -v l="$l" -v c="$c" -v m="$line" 'BEGIN { if (c < 1) c = 1; if (l != "" && l / c > m) print l }')"
  [[ -n "$l" ]] || return 0
  i="$(dq_cpu_idle)"
  if [[ -n "$i" ]] && (( i >= DQ_BUSY_IDLE )); then return 0; fi
  printf '%s\n' "$l"
}

# Right before production is stopped (dev-prod.sh, after the build and the smoke boot): the stop
# waits while the Mac's 1-minute load is over WALNUT_DEPLOY_STOP_BUSY_LOAD (3) per CPU, at most
# WALNUT_DEPLOY_STOP_BUSY_SECS (0: it does not wait) from the start of that wait, and goes once it eases. Lower than
# the build's line (DQ_BUSY_LOAD, 4): the server warns at 2 per CPU, and 8 of those 9 starts were
# over 3. Read after the wait for a pause in the input, the last long wait before the stop. The build's own wait for a busy Mac ends when the
# build starts; the restart came minutes later at whatever load the Mac then had. A new server
# refills its caches and catches up every window, and the deploy checks it in Chromium, beside what
# loads the Mac: 2026-12-18 17:00Z to 12-19 07:36Z, 9 of 21 server starts logged "machine heavily
# overloaded at server start" (load 34 to 112 on 14 cores), and after the one at 19:33:11Z (load
# 86) 110 of the user's 143 keys in Chrome took over 50 ms for four minutes. A Deploy-Urgent commit
# waits for nothing. WALNUT_DEPLOY_STOP_BUSY_POLL_SECS (10) is how often it looks.
# One cap over every wait between a ready build and the stop: a pause in the input, the Mac's load, a
# dictation, and the looks repeated after them. dev-prod.sh starts it once the gap since the
# last restart is over (dq_stop_clock); each wait then lasts at most what is left (dq_stop_left).
# 2026-12-23: a build was ready at 00:54:54Z and production stopped at 01:32Z, after 18 minutes for a
# pause, 15 for the load, 1 for a pause again and a dictation that could have held 30 more, each within
# its own bound. A dictation cut by the restart goes on after it (the recorder keeps the clip and sends
# it again). Not under it, and none of its time counts: a task move (one that takes 15 minutes would be
# cut by every restart; it keeps DQ_MOVE_HOLD), a freeze (a person set it) and a sleeping Mac (it cannot
# restart). A pause in his input, a dictation included (dq_input_age), may take longer: until DQ_QUIET_GAP
# after the last restart (dq_quiet_left, deploy-in-use.sh); the others then hold no more. WALNUT_DEPLOY_STOP_MAX_SECS (180). Guard: tests/scripts/deploy-stop-cap.test.ts.
DQ_STOP_MAX="${WALNUT_DEPLOY_STOP_MAX_SECS:-180}"
[[ "$DQ_STOP_MAX" =~ ^[0-9]+$ ]] && DQ_STOP_MAX=$(( 10#$DQ_STOP_MAX )) || DQ_STOP_MAX=180
DQ_STOP_BY=""
# Started again after a freeze or a sleeping Mac held the stop: the waits before it count no more.
dq_stop_clock() { DQ_STOP_BY=$(( $(date +%s) + DQ_STOP_MAX )); DQ_QUIET_WAITED=0; DQ_TAKE_FIRST=""; DQ_TAKE_SEEN=""; }
# How long a wait with a bound of its own of $1 s may still last: all of it before dq_stop_clock ran.
dq_stop_left() {
  local left by="$DQ_STOP_BY" wake
  [[ -n "$by" ]] || { printf '%s' "$1"; return 0; }
  # A Mac that slept inside a wait: the cap counts from its wake, or production stops as the user returns.
  wake="$(dq_last_wake)"
  [[ "$wake" =~ ^[0-9]+$ ]] && (( wake + DQ_STOP_MAX > by )) && by=$(( wake + DQ_STOP_MAX ))
  left=$(( by - $(date +%s) ))
  (( left > 0 )) || left=0
  (( left < $1 )) || left=$1
  printf '%s' "$left"
}

# Off (0) since 2026-12-23: 4 of its last 5 waits ran to their end, the load no lower (80 before, 157 after).
DQ_STOP_BUSY="${WALNUT_DEPLOY_STOP_BUSY_SECS:-0}"
[[ "$DQ_STOP_BUSY" =~ ^[0-9]+$ ]] && DQ_STOP_BUSY=$(( 10#$DQ_STOP_BUSY )) || DQ_STOP_BUSY=0
DQ_STOP_LOAD="${WALNUT_DEPLOY_STOP_BUSY_LOAD:-3}"
[[ "$DQ_STOP_LOAD" =~ ^[0-9]+(\.[0-9]+)?$ ]] || DQ_STOP_LOAD=3
dq_hold_busy() {
  local l start now left max poll="${WALNUT_DEPLOY_STOP_BUSY_POLL_SECS:-10}"
  [[ "$poll" =~ ^[0-9]+$ ]] && (( 10#$poll > 0 )) && poll=$(( 10#$poll )) || poll=10
  DQ_BUSY_HELD=0
  [[ -z "${WALNUT_DEPLOY_URGENT:-}" ]] || return 0
  (( DQ_STOP_BUSY > 0 )) || return 0
  # A rehearsal (scripts/release-rehearsal/) reads no real load: it has no production to spare.
  if dq_rehearsal && [[ -z "${WALNUT_DEPLOY_LOAD_TEST:-}" ]]; then return 0; fi
  l="$(dq_busy_load "$DQ_STOP_LOAD")"
  [[ -n "$l" ]] || return 0
  max="$(dq_stop_left "$DQ_STOP_BUSY")"
  if (( max == 0 )); then dq_log "the Mac is busy (load $l), but the restart has waited $(( DQ_STOP_MAX / 60 )) min already: it goes now"; return 0; fi
  start="$(date +%s)"; DQ_BUSY_HELD=1
  dq_log "the Mac is busy (load $l, over $DQ_STOP_LOAD per CPU): stopping production waits for it to ease, until $(dq_clock "$(( start + max ))") at the latest"
  dq_hold_set "for the Mac's load to ease (load $l, over $DQ_STOP_LOAD per CPU), until $(dq_utc "$(( start + max ))") at the latest; a new server started now catches up beside it"
  while :; do
    now="$(date +%s)"; left=$(( start + max - now ))
    (( left > 0 )) || left=1
    sleep "$(( poll < left ? poll : left ))"
    l="$(dq_busy_load "$DQ_STOP_LOAD")"
    if [[ -z "$l" ]]; then dq_log "the Mac's load eased: the deploy goes on"; dq_hold_clear; return 0; fi
    now="$(date +%s)"
    if (( now - start >= max )); then
      dq_log "the Mac is still busy (load $l) at the end of its ${max}s hold: the deploy goes on"
      dq_hold_clear; return 0
    fi
  done
}

# When this machine last woke, in epoch seconds, else nothing (macOS kern.waketime; Linux has no
# such reading). WALNUT_DEPLOY_WAKE_TEST stands in for it in tests ("0" = no wake).
DQ_WAKE_SETTLE="${WALNUT_DEPLOY_WAKE_SETTLE_SECS:-300}"
[[ "$DQ_WAKE_SETTLE" =~ ^[0-9]+$ ]] || DQ_WAKE_SETTLE=300
# After any wake a busy Mac holds the build for up to this long, however old the waiting commit:
# the time it slept used no busy budget (2026-12-12 06:13Z: the Mac woke after a night's sleep,
# the busy bound counted from the 03:47Z commit had run out at 05:07Z, and the build began five
# minutes after the wake at a load of 282 on 14 cores while the user waited 30 s for the app).
# Bounded per wake, so wakes every few minutes on a closed lid hold nothing once it stays open.
# The same window follows the end of every other hold of the build (a freeze, Walnut in use, a move,
# a full disk: held_at in dq_runner), whose time spent no busy budget either.
DQ_WAKE_BUSY="${WALNUT_DEPLOY_WAKE_BUSY_SECS:-120}"
[[ "$DQ_WAKE_BUSY" =~ ^[0-9]+$ ]] || DQ_WAKE_BUSY=120
(( DQ_WAKE_BUSY <= DQ_BUSY_GAP )) || DQ_WAKE_BUSY=$DQ_BUSY_GAP
dq_last_wake() {
  local w="${WALNUT_DEPLOY_WAKE_TEST-}"
  [[ -n "$w" ]] || w="$(sysctl -n kern.waketime 2>/dev/null | sed -n 's/^{ sec = \([0-9][0-9]*\),.*/\1/p')"
  [[ "$w" =~ ^[0-9]+$ ]] && (( w > 0 )) && echo "$w"
  return 0
}

# Memory tight, in words, else nothing (2026-11-11: a deploy's web build adds about 1.4 GB): macOS
# memory pressure at critical (4); on Linux under 5% of memory available. It waits like a busy load,
# with its own bound, DQ_MEM_GAP. Pressure at warn (2) and a swap over 90% used hold nothing
# (2026-11-24: this Mac sat at warn with its swap 96% used for hours; all 7 deploys that waited
# for it to ease waited their whole 10 minutes, then built at the same memory, so the wait only
# made every land 5 minutes later). WALNUT_DEPLOY_MEM_TEST stands in for the reading in tests
# ("" = read the machine).
dq_busy_mem() {
  local t="${WALNUT_DEPLOY_MEM_TEST-}" pl
  if [[ -n "$t" ]]; then [[ "$t" == ok ]] || echo "$t"; return 0; fi
  pl="$(sysctl -n kern.memorystatus_vm_pressure_level 2>/dev/null)"
  if [[ "$pl" =~ ^[0-9]+$ ]]; then
    (( pl >= 4 )) && echo "memory pressure level $pl"
    return 0
  fi
  awk '/^MemTotal:/ {t=$2} /^MemAvailable:/ {a=$2} END { if (t > 0 && a * 100 < t * 5) printf "%d MB of memory available\n", a / 1024 }' /proc/meminfo 2>/dev/null || true
}

# A nearly full data disk holds the deploy, at most WALNUT_DEPLOY_DISK_HOLD_SECS (1800). A deploy writes
# 4 to 5 GB on the volume it builds on while it runs (2026-11-24 on the Mac: the clean clone 1.6 GB, the
# stage 1.9 GB, the previous build 0.8 GB), and Walnut refuses every write once its data disk has 5 GiB
# or less free (src/core/disk-watermark.ts: CRITICAL_MIN_AVAIL_BYTES with 90% used, left 0.5 GiB above). 2026-11-24 08:16
# to 08:34Z: with swap steady, the Mac's free space fell from 12.7 to 5.1 GB around a deploy (3.6 GB in
# its build's minute) and every Walnut write answered 507. So while the build's volume IS the data
# disk's (production's data home) and has under WALNUT_DEPLOY_MIN_FREE_GB GiB (11: the build's 5 above
# the 5.5 at which writes resume, rounded up) free, the deploy waits. A build on another volume (a Linux /tmp on tmpfs)
# cannot fill the data disk and holds nothing. The bound keeps a disk that stays low from stopping
# deploys for good (a fix that frees room ships too); the disk alarm's clean-up runs meanwhile. A forced
# deploy (WALNUT_DEVPROD_FORCE=1) skips the queue and this hold.
DQ_MIN_FREE_GB="${WALNUT_DEPLOY_MIN_FREE_GB:-11}"
[[ "$DQ_MIN_FREE_GB" =~ ^[0-9]+$ ]] && DQ_MIN_FREE_GB=$(( 10#$DQ_MIN_FREE_GB )) || DQ_MIN_FREE_GB=11
DQ_DISK_HOLD="${WALNUT_DEPLOY_DISK_HOLD_SECS:-1800}"
[[ "$DQ_DISK_HOLD" =~ ^[0-9]+$ ]] && DQ_DISK_HOLD=$(( 10#$DQ_DISK_HOLD )) || DQ_DISK_HOLD=1800
# Production's data home (a rehearsal's own); WALNUT_DEPLOY_DATA_DIR_TEST stands in for it in tests.
dq_data_dir() {
  if [[ -n "${WALNUT_DEPLOY_DATA_DIR_TEST:-}" ]]; then printf '%s' "$WALNUT_DEPLOY_DATA_DIR_TEST"
  elif dq_rehearsal && [[ -n "${OPEN_WALNUT_HOME:-}" ]]; then printf '%s' "${OPEN_WALNUT_HOME%/}"
  else printf '%s' "$HOME/.open-walnut"; fi
}
# "<n> GiB free" when the deploy's temp dir sits on the data disk's volume and that has under the line,
# else nothing; a volume it cannot read holds nothing. WALNUT_DEPLOY_FREE_GB_TEST stands in for the
# reading in tests (the same volume assumed): a number of GiB, or a file holding one, so a test can
# give room back while the runner waits.
dq_low_disk() {
  local t="${WALNUT_DEPLOY_FREE_GB_TEST-}" kb build data
  if [[ -n "$t" ]]; then
    [[ -f "$t" ]] && t="$(tr -d '[:space:]' < "$t" 2>/dev/null || true)"
    [[ "$t" =~ ^[0-9]+$ ]] || return 0
    kb=$(( 10#$t * 1048576 ))
  else
    build="$(df -Pk "$(dq_devprod_tmp)" 2>/dev/null | awk 'NR == 2 { print $1, $4 }' || true)"
    data="$(df -Pk "$(dq_data_dir)" 2>/dev/null | awk 'NR == 2 { print $1, $4 }' || true)"
    [[ -n "$build" && "${build%% *}" == "${data%% *}" ]] || return 0
    kb="${build##* }"
    [[ "$kb" =~ ^[0-9]+$ ]] || return 0
  fi
  (( kb < DQ_MIN_FREE_GB * 1048576 )) && awk -v k="$kb" 'BEGIN { printf "%.1f GiB free\n", k / 1048576 }'
  return 0
}

# A task move running on production holds the deploy too (2026-11-12: a move to a remote host
# uploads at about 20 KB/s, so a big one takes 10 to 15 minutes, deploys came every 10 to 20
# minutes, and each one cut the move under way). While production runs an engine switch it keeps a
# marker, one per task, "<server pid> <start epoch> <task id> <run token> <what>", in
# <data home>/local/running-switches/ (src/core/sessions/running-switches.ts). A marker
# whose pid is alive and that is younger than WALNUT_DEPLOY_MOVE_HOLD_SECS (1800) holds the deploy,
# at most that long after the deploy would otherwise go; a dead pid or an older marker holds
# nothing. A move cut anyway (a forced deploy, a crash) runs again by itself after the boot.
DQ_MOVE_HOLD="${WALNUT_DEPLOY_MOVE_HOLD_SECS:-1800}"
[[ "$DQ_MOVE_HOLD" =~ ^[0-9]+$ ]] || DQ_MOVE_HOLD=1800
# "task <id> (<what>)" of a switch production runs now, else nothing; a move before a dictation, whose
# hold is the shorter one (dq_is_take); with "take", a dictation alone, a move beside it or not. The data home is
# production's (an OPEN_WALNUT_HOME a caller's shell leaked never stands in for it), a rehearsal's
# own; WALNUT_DEPLOY_MOVES_DIR_TEST stands in for the folder in tests.
dq_moving() {
  local dir f pid at task token what now take=""
  if [[ -n "${WALNUT_DEPLOY_MOVES_DIR_TEST:-}" ]]; then dir="$WALNUT_DEPLOY_MOVES_DIR_TEST"
  elif dq_rehearsal && [[ -n "${OPEN_WALNUT_HOME:-}" ]]; then dir="${OPEN_WALNUT_HOME%/}/local/running-switches"
  else dir="$HOME/.open-walnut/local/running-switches"; fi
  [[ -d "$dir" ]] || return 0
  now="$(date +%s)"
  for f in "$dir"/*; do
    [[ -f "$f" ]] || continue
    pid=; at=; task=; token=; what=
    { read -r pid at task token what; } 2>/dev/null < "$f" || true
    [[ "$pid" =~ ^[0-9]+$ && "$at" =~ ^[0-9]+$ ]] || continue
    (( pid > 1 && now - at < DQ_MOVE_HOLD )) || continue
    kill -0 "$pid" 2>/dev/null || continue
    what="task ${task:-unknown} (${what:-a switch})"
    if dq_is_take "$what"; then take="$what"; continue; fi
    [[ "${1:-}" != take ]] || continue
    printf '%s' "$what"
    return 0
  done
  printf '%s' "$take"
}
# Whether that is a dictation (its marker is named stt-take-<id>, src/core/stt/take-ahead.ts), no move.
dq_is_take() { [[ "$1" == "task stt-take-"* ]]; }

# Right before production is stopped (dev-prod.sh, after its build and smoke boot): a move that
# started while those ran holds the stop too (2026-11-12: a build took 28 minutes at a load of 70,
# a move began 18 minutes in, and the restart cut it). Waits while dq_moving names one, at most
# DQ_MOVE_HOLD from the start of this wait (a dictation: what is left of the cap, dq_stop_left, which a
# move's time does not use up), and says which task. WALNUT_DEPLOY_MOVE_POLL_SECS (5)
# is how often it looks. Portable to bash 3.2.
dq_hold_moves() {
  local moving start now was by kind said="" poll="${WALNUT_DEPLOY_MOVE_POLL_SECS:-5}"
  [[ "$poll" =~ ^[0-9]+$ ]] && (( poll > 0 )) || poll=5
  moving="$(dq_moving)"
  [[ -n "$moving" ]] || return 0
  DQ_QUIET_SINCE=""   # a dictation is input: the pause is timed from its end (dq_quiet_watch)
  start="$(date +%s)"; now=$start
  while :; do
    kind=move; by=$(( start + DQ_MOVE_HOLD ))
    if dq_is_take "$moving"; then kind=take; by=$(( now + $(dq_stop_left "$(( by - now ))") )); fi
    # An urgent commit waits for no dictation (dq_wait_quiet_for).
    if [[ "$kind" == take && -n "${WALNUT_DEPLOY_URGENT-}${DQ_QUIET_URGENT-}" ]]; then dq_log "Deploy-Urgent: the restart does not wait for $moving"; dq_hold_clear; return 0; fi
    if (( now >= by )); then
      # A dictation's longer wait is the one for a pause (dq_wait_quiet, dq_quiet_recheck), which reads it too.
      if [[ "$kind" == take ]]; then dq_log "a dictation still runs ($moving) and the $(( DQ_STOP_MAX / 60 )) min for it are used up: only the wait for a pause and for its end may hold the restart longer"
      elif [[ -z "$said" ]]; then dq_log "production runs a move ($moving), but the restart has waited $(( DQ_STOP_MAX / 60 )) min already: production stops, and the move runs again after the restart"
      else dq_log "the move ($moving) still runs at the end of its $(( by - start ))s hold: production stops, and the move runs again after the restart"; fi
      dq_hold_clear; return 0
    fi
    # Said again when a move follows a dictation, or the other way: the bound is another one.
    if [[ "$said" != "$kind" ]]; then
      said=$kind
      dq_log "production runs a move ($moving): stopping it waits for the move to end, until $(dq_clock "$by") at the latest"
      dq_hold_set "for a move production runs ($moving) to end, until $(dq_utc "$by") at the latest"
    fi
    sleep "$(( by - now < poll ? by - now : poll ))"
    was=$now; now="$(date +%s)"
    [[ "$kind" == take || -z "$DQ_STOP_BY" ]] || DQ_STOP_BY=$(( DQ_STOP_BY + now - was ))
    moving="$(dq_moving)"
    if [[ -z "$moving" ]]; then dq_log "the move ended: production stops now"; dq_hold_clear; return 0; fi
  done
}

# Right before production is stopped (dev-prod.sh, after its build and smoke boot): a build the
# runner started before its gap ended (DQ_PREBUILD) stops the old server only at the gap's end, the
# time the runner wrote to stop-at. A time already past, or one further off than a whole gap (a
# stale file), holds nothing. WALNUT_DEPLOY_GAP_POLL_SECS (5) is how often it looks. Portable to
# bash 3.2.
# The stop time `$1` moved past a server start that came after it was written (`$2` is now): a
# planned stop or a start of the running server (a crash the launcher restarted).
dq_planned_stop_at() {
  local p; p="$(dq_last_start "$2")"
  if (( p > 0 && p <= $2 && p + DQ_GAP > $1 )); then printf '%s' "$(( p + DQ_GAP ))"; else printf '%s' "$1"; fi
}
dq_hold_gap() {
  local at now later start=$SECONDS poll="${WALNUT_DEPLOY_GAP_POLL_SECS:-5}"
  [[ "$poll" =~ ^[0-9]+$ ]] && (( poll > 0 )) || poll=5
  at="$(dq_num "$(dq_dir)/stop-at")"
  # Begun with nobody there (the runner's note): the last restart asks for the shorter gap here too.
  [[ ! -f "$(dq_dir)/stop-away" ]] || dq_gap_pick "$(dq_num "$(dq_dir)/stop-away")"
  now="$(date +%s)"
  dq_build_took "$now"
  # A restart since the runner wrote stop-at (the Mac app's update during the build) moves it later.
  (( at > 0 )) && at="$(dq_planned_stop_at "$at" "$now")"
  (( at > now && at - now <= DQ_GAP )) || return 0
  local per="at most one restart per $(( DQ_GAP / 60 )) min"
  [[ ! -f "$(dq_dir)/stop-in-use" ]] || per="at most one restart per $(( DQ_USE_GAP / 60 )) min while Walnut is in use"
  [[ ! -f "$(dq_dir)/stop-away" ]] || per="at most one restart per $(( DQ_GAP / 60 )) min while nobody uses Walnut"
  dq_log "the build is ready: production stops at $(dq_clock "$at"), once the gap since the last restart is over ($per)"
  dq_hold_set "for the gap since the last restart to end at $(dq_utc "$at") ($per)"
  # Never longer than a gap by this shell's own clock, whatever the wall clock does meanwhile.
  while (( now < at && SECONDS - start < DQ_GAP )); do
    sleep $(( at - now < poll ? at - now : poll ))
    now="$(date +%s)"
    ! declare -F dq_quiet_watch >/dev/null || (( at - now > DQ_QUIET_SETTLE + 15 )) || dq_quiet_watch
    later="$(dq_planned_stop_at "$at" "$now")"
    if (( later != at )); then at=$later; dq_hold_set "for the gap since the last restart to end at $(dq_utc "$at") ($per)"; fi
  done
  dq_hold_clear
}

# ── What a started deploy waits on, where its readers look (2026-12-04) ──────
# Once the runner logs "deploying <commit>", a wait inside dev-prod.sh (the gap above, a move, the
# Mac asleep: wait_for_full_wake) was written only to that deploy's own log, so runner.log and
# every caller's line said "deploying" for as long as it lasted. 2026-12-04: the Mac slept with its
# lid closed from 02:57Z to 05:09Z, the deploy of 8f2d04cecc waited for it to wake as it must (a
# restart in a dark wake left :3456 dark on 11-21), and two agents read the queue as stalled. Each
# such wait calls dq_hold_set before it waits and dq_hold_clear when it goes on: the reason goes to
# runner.log and to $(dq_dir)/holding ("<since> <pid> <reason>"), which dq_hold_note reads for a
# caller (dq_request) and for `walnut-cloud live`. Guard: tests/scripts/deploy-hold-note.test.ts.
dq_utc() { date -u -r "$1" '+%H:%MZ' 2>/dev/null || date -u -d "@$1" '+%H:%MZ' 2>/dev/null || printf '%s' "$1"; }
dq_hold_set() {
  local q; q="$(dq_dir)"
  mkdir -p "$q" 2>/dev/null || return 0
  { printf '%s %s %s\n' "$(date +%s)" "$$" "$1" > "$q/holding.$$" && mv -f "$q/holding.$$" "$q/holding"; } 2>/dev/null || true
  dq_log "the deploy's build is ready; it waits $1" >> "$q/runner.log" 2>/dev/null || true
}
dq_hold_clear() {
  local q since pid; q="$(dq_dir)"
  [[ -f "$q/holding" ]] || return 0
  # Only this deploy's own (a deploy run by hand beside the runner's leaves the runner's note).
  read -r since pid _ < "$q/holding" 2>/dev/null || true
  [[ "${pid:-}" == "$$" ]] || return 0
  rm -f "$q/holding"
  dq_log "the deploy goes on" >> "$q/runner.log" 2>/dev/null || true
}
# "waits <reason> (since HH:MMZ)" while a live deploy waits ($1 = the queue dir); nothing otherwise
# (no wait, or the deploy that wrote it has ended: its pid gone, or reused by another program after
# a power loss left the file; DQ_HOLD_PROC is the command it must be, dev-prod.sh's in a deploy).
dq_hold_note() {
  local q="${1:-$(dq_dir)}" since pid why
  [[ -f "$q/holding" ]] || return 0
  read -r since pid why < "$q/holding" 2>/dev/null || return 0
  [[ "$since" =~ ^[0-9]+$ && "$pid" =~ ^[0-9]+$ ]] || return 0
  kill -0 "$pid" 2>/dev/null || return 0
  case "$(ps -o command= -p "$pid" 2>/dev/null || true)" in
    *"${DQ_HOLD_PROC:-dev-prod}"*) ;;
    *) return 0 ;;
  esac
  printf 'waits %s (since %s)' "$why" "$(dq_utc "$since")"
}

# The deploy ceiling: the commit `git config walnut.deployCeiling` names in SERVE_ROOT; nothing
# when it is not set (deploys follow HEAD); `-` when it is set but names no commit on HEAD's line
# (then nothing deploys: a broken ceiling never lets an untested commit through).
dq_ceiling() {
  local ref sha
  ref="$(git -C "$SERVE_ROOT" config --get walnut.deployCeiling 2>/dev/null || true)"
  [[ -n "$ref" ]] || return 0
  sha="$(git -C "$SERVE_ROOT" rev-parse --verify --quiet "$ref^{commit}" 2>/dev/null || true)"
  if [[ -n "$sha" ]] && git -C "$SERVE_ROOT" merge-base --is-ancestor "$sha" HEAD 2>/dev/null; then printf '%s' "$sha"; else printf -- '-'; fi
  return 0
}

dq_rehearsal() {
  [[ "${WALNUT_DEVPROD_REHEARSAL:-0}" == "1" && "${WALNUT_DEVPROD_REHEARSAL_DIR:-}" == /* && -d "${WALNUT_DEVPROD_REHEARSAL_DIR:-}" ]]
}

dq_dir() {
  if [[ -n "${WALNUT_DEPLOY_QUEUE_DIR:-}" ]]; then printf '%s' "$WALNUT_DEPLOY_QUEUE_DIR"
  elif dq_rehearsal; then printf '%s' "${WALNUT_DEVPROD_REHEARSAL_DIR%/}/rehearsal-state/deploy-queue"
  else printf '%s' "${XDG_STATE_HOME:-$HOME/.local/state}/open-walnut/deploy-queue"
  fi
}

# A freeze holds every deploy until a time: something runs beside production that a restart would
# spoil, and it cannot run again (2026-12-04: a leader-switch drill on the Mac, about 30 minutes, which
# compares production's process every minute and counts once). The file <queue dir>/freeze holds
# "<until epoch> <why>" (scripts/deploy-freeze.sh writes and removes it). A time past, one further
# than WALNUT_DEPLOY_FREEZE_MAX_SECS (3600) from when the file was written, or a line that is not
# one holds nothing and the file goes. A forced deploy (WALNUT_DEVPROD_FORCE=1) passes it, as it
# passes every other hold. Prints "<until> <why>" while it holds, else nothing.
DQ_FREEZE_MAX="${WALNUT_DEPLOY_FREEZE_MAX_SECS:-3600}"
[[ "$DQ_FREEZE_MAX" =~ ^[0-9]+$ ]] || DQ_FREEZE_MAX=3600
dq_frozen() {
  local f till why now written
  f="$(dq_dir)/freeze"
  [[ -f "$f" ]] || return 0
  till=; why=
  { read -r till why; } 2>/dev/null < "$f" || true
  now="$(date +%s)"; written="$(dq_mtime "$f")"
  if [[ "$till" =~ ^[0-9]+$ ]] && (( till > now && till - written <= DQ_FREEZE_MAX )); then
    printf "%s %s" "$till" "${why:-a freeze}"; return 0
  fi
  rm -f "$f"
  return 0
}

# Right before production is stopped (dev-prod.sh): a freeze set while the build ran holds the stop
# until its time, then it goes. WALNUT_DEPLOY_MOVE_POLL_SECS (5) is how often it looks.
dq_hold_freeze() {
  local frozen poll="${WALNUT_DEPLOY_MOVE_POLL_SECS:-5}"
  [[ "$poll" =~ ^[0-9]+$ ]] && (( poll > 0 )) || poll=5
  frozen="$(dq_frozen)"
  [[ -n "$frozen" ]] || return 0
  dq_log "deploys are frozen (${frozen#* }): stopping production waits until $(dq_clock "${frozen%% *}")"
  dq_hold_set "for a freeze (${frozen#* }) to end at $(dq_utc "${frozen%% *}")"
  while [[ -n "$(dq_frozen)" ]]; do sleep "$poll"; done
  dq_log "the freeze ended: production stops now"
  dq_hold_clear
  dq_stop_clock
}

# Where dev-prod.sh keeps its stamps (its default_tmpdir, or a rehearsal's state dir).
dq_devprod_tmp() {
  if dq_rehearsal; then printf '%s' "${WALNUT_DEVPROD_REHEARSAL_DIR%/}/rehearsal-state"; return; fi
  if [[ -n "${TMPDIR:-}" ]]; then printf '%s' "${TMPDIR%/}"; return; fi
  local d=""
  if [[ "$(uname -s)" == "Darwin" ]]; then d="$(getconf DARWIN_USER_TEMP_DIR 2>/dev/null || true)"; fi
  d="${d%/}"
  if [[ -n "$d" && -d "$d" ]]; then printf '%s' "$d"; else printf '/tmp'; fi
}

dq_config_url() {
  if dq_rehearsal && [[ -z "${WALNUT_DEPLOY_CONFIG_URL:-}" ]]; then
    printf 'http://127.0.0.1:%s/api/config' "${WALNUT_DEVPROD_PORT:-0}"
  else
    printf '%s' "${WALNUT_DEPLOY_CONFIG_URL:-http://127.0.0.1:3456/api/config}"
  fi
}

# "<commit> <built-at epoch> <web id>" of the clean build an /api/config answer (arg 1) names, or
# nothing. The web id names the web app it serves: its entry bundle (webAssets.bundle), then
# "@<commit>" when a web-only deploy swapped it in (scripts/web-swap.mjs leaves that marker in the
# served dir); "-" when the server names none.
dq_config_line() {
  "${JS_RUN[@]}" "$1" <<'JS' 2>/dev/null || true
const fs = require('fs')
const path = require('path')
try {
  const c = JSON.parse(process.argv[2] || '{}')
  const b = c.build || {}
  if (b.dirty === false && /^[0-9a-f]{7,40}$/.test(b.commit || '')) {
    const at = Date.parse(b.builtAt || '')
    const w = c.webAssets || {}
    let id = typeof w.bundle === 'string' && /^[A-Za-z0-9_-]+$/.test(w.bundle) ? w.bundle : '-'
    if (id !== '-' && typeof w.staticDir === 'string') {
      let m = ''
      try { m = fs.readFileSync(path.join(w.staticDir, '.walnut-web-swap'), 'utf8').trim() } catch {}
      if (/^[0-9a-f]{7,40}$/.test(m)) id += '@' + m
    }
    console.log(b.commit + ' ' + (Number.isFinite(at) ? Math.floor(at / 1000) : 0) + ' ' + id)
  }
} catch {}
JS
}

# "<full sha> <built-at epoch>" of the clean build production serves, or nothing. The sha is the
# newest commit production runs the code of (dq_runtime_same), checked against the web app it
# serves now.
dq_served() {
  local line sha at web
  line="$(dq_config_line "$(curl -H 'x-walnut-caller: script:deploy' -s -m 3 "$(dq_config_url)" 2>/dev/null || true)")"
  [[ -n "$line" ]] || return 0
  read -r sha at web <<< "$line"
  [[ "$web" != "-" ]] || web=""
  sha="$(git -C "$SERVE_ROOT" rev-parse --verify --quiet "${sha}^{commit}" 2>/dev/null || true)"
  [[ -n "$sha" ]] && printf '%s %s' "$(dq_runtime_same "$sha" "$web")" "$at"
  return 0
}

# The newest commit production runs the code of while it serves `sha` (arg 1) with the web app arg 2
# names (its web id, dq_config_line; empty when unknown). A deploy that changed nothing production
# runs skipped its restart and wrote "<commit> <served> [<web id>]" to runtime-same
# (deploy-committed.sh, 2026-11-25); one that changed only the web app swapped it under the running
# server and wrote "<commit> <served> <web id>" (2026-11-27). A record that names a web id stands
# only while production serves that web app: a tree unpacked again from the file, or a rollback to
# a copy of it, serves the file's own (no marker), and the commit is not live then.
# Of the records for `sha`, the one that holds every other and `sha` itself, on the checkout's
# HEAD (a record off main never stands for production); else `sha`.
dq_runtime_same() {
  local best="$1" c b
  [[ -n "$1" ]] || return 0
  while read -r c b; do
    [[ "$c" =~ ^[0-9a-f]{40}$ ]] || continue
    [[ -z "$b" || "$b" == "${2:-}" ]] || continue
    git -C "$SERVE_ROOT" merge-base --is-ancestor "$best" "$c" 2>/dev/null || continue
    git -C "$SERVE_ROOT" merge-base --is-ancestor "$c" HEAD 2>/dev/null || continue
    best="$c"
  done < <(awk -v s="$1" '$2 == s { print $1, $3 }' "$(dq_dir)/runtime-same" 2>/dev/null || true)
  printf '%s' "$best"
}

# Record that production serving `served` (arg 2) runs the code of `commit` (arg 1), while it
# serves the web app arg 3 names (its web id: a web-only deploy's, or the one it served when the
# record was made; empty: any). One writer at a time (two lands' deploys skip at once, outside the queue's runner):
# a lock dir, waited for up to 10 s, then taken over (its maker died). The last 200 records are kept.
dq_runtime_record() {
  local f lock i
  f="$(dq_dir)/runtime-same"; lock="$f.lock"
  mkdir -p "$(dirname "$f")" || return 1
  for (( i = 0; i < 100; i++ )); do mkdir "$lock" 2>/dev/null && break; sleep 0.1; done
  (( i < 100 )) || { rm -rf "$lock"; mkdir "$lock" 2>/dev/null || return 1; }
  { tail -n 199 "$f" 2>/dev/null; printf '%s %s%s\n' "$1" "$2" "${3:+ $3}"; } > "$f.tmp.$$" && mv "$f.tmp.$$" "$f"
  rmdir "$lock" 2>/dev/null || true
}

# What a deploy of `sha` (arg 2) changes in production, which runs the code of `base` (arg 1,
# dq_runtime_same's answer): "none" (tests, docs, the iOS app, CI, or no change at all: no
# restart), "web" (the web app under web/ and nothing else production runs: swapped under the
# running server, no restart, 2026-11-27: 22% of the deploys that restarted), or "full" (anything
# else, src/ included: src/data ships inside the build). A path no rule names restarts, so a new
# kind of file is safe until someone says otherwise (tests/scripts/deploy-change-kind.test.ts).
DQ_NONRUNTIME_RE='^(tests/|docs/|ios-native/|\.github/|site/|infra/|[^/]+\.md$|([^/]+/)*AGENTS\.md$|vitest[^/]*\.config\.[^/]+$|playwright[^/]*\.config\.[^/]+$)'
DQ_WEB_RE='^web/'
dq_change_kind() {
  local changed runtime
  [[ -n "$1" && -n "$2" ]] || { printf 'full'; return 0; }
  changed="$(git -C "$SERVE_ROOT" diff --name-only "$1" "$2" 2>/dev/null)" || { printf 'full'; return 0; }
  runtime="$(printf '%s\n' "$changed" | { grep -v '^$' || true; } | { grep -vE "$DQ_NONRUNTIME_RE" || true; })"
  if [[ -z "$runtime" ]]; then printf 'none'
  elif [[ -z "$(printf '%s\n' "$runtime" | { grep -vE "$DQ_WEB_RE" || true; })" ]]; then printf 'web'
  else printf 'full'; fi
}

dq_num() { local v; v="$(cat "$1" 2>/dev/null || true)"; [[ "$v" =~ ^[0-9]+$ ]] && printf '%s' "$v" || printf '0'; }
# When the last server took a planned stop (its stop: a deploy's, or the Mac app's update, which
# restarts it with no deploy: desktop/apply-update.sh), in epoch seconds, from the record that server
# wrote (src/core/planned-restart.ts lastPlannedStopFile: {"takenAt": <ms>}); 0 when there is none.
# The gap counts from it too, read again while a deploy waits (dq_hold_gap) (2026-12-04: an app update restarted production 5.7 minutes after a deploy,
# and the next deploy went 15.1 minutes after the update: last-restart knew only deploys).
dq_last_planned_stop() {
  local ms
  # A queue of a test's own (WALNUT_DEPLOY_QUEUE_DIR) reads no production record unless it names one.
  if [[ -n "${WALNUT_DEPLOY_QUEUE_DIR:-}" && -z "${WALNUT_DEPLOY_DATA_DIR_TEST:-}" ]]; then printf '0'; return 0; fi
  ms="$(sed -n 's/.*"takenAt":[[:space:]]*\([0-9][0-9]*\).*/\1/p' "$(dq_data_dir)/local/last-planned-stop.json" 2>/dev/null | sed -n 1p)"
  [[ "$ms" =~ ^[0-9]{10,16}$ ]] && printf '%s' "$(( ms / 1000 ))" || printf '0'
}
# When the server listening on production's port now started, in epoch seconds (its age from ps), or
# 0 when none listens or no probe is here. Every start counts, not only planned ones: a crash the
# launcher restarts writes no record (2026-12-05: SIGBUS at 00:33Z and 05:09Z, and a deploy restarted
# production again 2.5 and 3.5 minutes later, as the gap counted only from deploys and planned stops).
# The port is dev-prod.sh's (WALNUT_DEVPROD_PORT for a rehearsal, else 3456). A test's own queue or
# data dir reads only the port it names (WALNUT_DEPLOY_PORT_TEST). Inside dev-prod.sh its
# listener_pids (lsof, ss or fuser) is used; elsewhere lsof, else ss.
dq_server_started() {
  local port pid etime d=0 h=0 m=0 sec=0
  if [[ -n "${WALNUT_DEPLOY_QUEUE_DIR:-}${WALNUT_DEPLOY_DATA_DIR_TEST:-}" ]]; then port="${WALNUT_DEPLOY_PORT_TEST:-}"
  else port="${WALNUT_DEVPROD_PORT:-3456}"; fi
  [[ "$port" =~ ^[0-9]+$ ]] || { printf '0'; return 0; }
  if declare -F listener_pids >/dev/null && [[ "${PORT:-}" == "$port" ]]; then pid="$(listener_pids | sort -n | sed -n 1p)"
  elif command -v lsof >/dev/null 2>&1; then pid="$(lsof -tiTCP:"$port" -sTCP:LISTEN 2>/dev/null | sort -n | sed -n 1p)"
  elif command -v ss >/dev/null 2>&1; then pid="$(ss -ltnp "sport = :$port" 2>/dev/null | grep -o 'pid=[0-9]*' | cut -d= -f2 | sort -n | sed -n 1p)"
  fi
  [[ "$pid" =~ ^[0-9]+$ ]] || { printf '0'; return 0; }
  etime="$(ps -o etime= -p "$pid" 2>/dev/null | tr -d '[:space:]')"
  # [[DD-]HH:]MM:SS, or SS alone
  if [[ "$etime" =~ ^(([0-9]+)-)?(([0-9]+):)?([0-9]+):([0-9]+)$ ]]; then
    d="${BASH_REMATCH[2]:-0}"; h="${BASH_REMATCH[4]:-0}"; m="${BASH_REMATCH[5]}"; sec="${BASH_REMATCH[6]}"
  elif [[ "$etime" =~ ^[0-9]+$ ]]; then sec="$etime"
  else printf '0'; return 0; fi
  printf '%s' "$(( $(date +%s) - (10#$d * 86400 + 10#$h * 3600 + 10#$m * 60 + 10#$sec) ))"
}
# The latest server start at or before `$1` (now) that the gap counts from besides last-restart: a
# planned stop's record or the running server's own start. A start of the running server holds deploys
# for one gap at most from when it first did (start-hold-since): a server that crashes every few
# minutes would otherwise hold every deploy, the one with its fix too. A deploy clears it.
dq_last_start() {
  local now="$1" a b since f
  f="$(dq_dir)/start-hold-since"
  a="$(dq_last_planned_stop)"; (( a <= now )) || a=0
  b="$(dq_server_started)"; (( b <= now )) || b=0
  if (( b > a && b + DQ_GAP > now )); then
    since="$(dq_num "$f")"
    if (( since == 0 || since > now )); then dq_put "$f" "$now"; since=$now; fi
    (( now - since < DQ_GAP )) && { printf '%s' "$b"; return 0; }
  else
    rm -f "$f" 2>/dev/null || true
  fi
  printf '%s' "$a"
}
dq_clock() { date -r "$1" '+%H:%M:%S' 2>/dev/null || date -d "@$1" '+%H:%M:%S' 2>/dev/null || printf '%s' "$1"; }

# The runner holding the lock, alive and still this script (a reused pid is not), or nothing.
dq_runner_pid() {
  local q="$1" pid
  pid="$(cat "$q/runner.lock/pid" 2>/dev/null || true)"
  [[ "$pid" =~ ^[0-9]+$ ]] || return 0
  kill -0 "$pid" 2>/dev/null || return 0
  case "$(ps -o command= -p "$pid" 2>/dev/null || true)" in
    *deploy-committed*) printf '%s' "$pid" ;;
  esac
  return 0
}

# The disk note ("<runner pid> <reading>") of the runner that runs now, else nothing: a note an
# earlier runner left (killed outright, or read before the new one cleared it) is no reading of now.
dq_disk_note() {
  local q="$1" pid note
  note="$(cat "$q/disk" 2>/dev/null || true)"
  pid="${note%% *}"
  [[ -n "$pid" && "$pid" == "$(dq_runner_pid "$q")" ]] || return 0
  printf '%s' "${note#* }"
}

# Writes a file whole (a reader never sees it half written): a temp name, then mv.
dq_put() {
  local f="$1" t; shift
  t="$(dirname "$f")/.tmp.$$.$RANDOM"
  printf '%s\n' "$*" > "$t" && mv -f "$t" "$f"
}

dq_mtime() { stat -c %Y "$1" 2>/dev/null || stat -f %m "$1" 2>/dev/null || printf '0'; }

# $1 = the folder, $2 = a tree: its web app is there, whole or as a part whose base is (web-prebuilt.sh).
dq_web_built() {
  local f base
  [[ -f "$1/$2.tgz" ]] && return 0
  for f in "$1/$2.from."*.part.tgz; do
    base="${f##*.from.}"
    [[ -f "$f" && -f "$1/${base%.part.tgz}.tgz" ]] && return 0
  done
  return 1
}

# The newest commit after the one production serves (arg 2), up to `head` (arg 1), that another machine has
# already type-checked (tsc-done.sh) and built the web app of (web-prebuilt.sh), when it holds `oldest` (arg 3),
# the commit that waited longest; else nothing. 2026-12-23: a commit reached main every two minutes and that
# work takes a few, so the newest one never had it: its deploy type-checked web/ here for 4.5 minutes and built
# the web app too, about 7 of its 13 minutes. What came later goes with the next deploy, but for a revert:
# with one among it nothing is named, and the newest commit goes. dq_runner asks only while the last deploy
# worked: after a failed one the fix may be the newest commit.
# WALNUT_DEPLOY_READY=0 turns it off.
dq_ready() {
  local head="$1" served="$2" oldest="$3" c t cache="${XDG_CACHE_HOME:-$HOME/.cache}/open-walnut" tsc web
  tsc="${WALNUT_TSC_DONE_DIR:-$cache/tsc-done}"; web="${WALNUT_WEB_PREBUILT_DIR:-$cache/web-bundles}"
  [[ "${WALNUT_DEPLOY_READY:-1}" == "1" && -n "$served" && -n "$oldest" && -d "$tsc" && -d "$web" ]] || return 0
  while read -r c t; do
    if [[ ! -f "$tsc/$c" ]] || ! dq_web_built "$web" "$t"; then
      git -C "$SERVE_ROOT" log -1 --format=%B "$c" 2>/dev/null | grep -c '^This reverts commit ' > /dev/null && return 0
      continue
    fi
    # An older one holds no more of what waits than this one.
    if git -C "$SERVE_ROOT" merge-base --is-ancestor "$oldest" "$c" 2>/dev/null; then printf '%s\n' "$c"; fi
    return 0
  done < <(git -C "$SERVE_ROOT" log --first-parent --max-count=100 --format='%H %T' "$served..$head" 2>/dev/null)
}

# Whether `target` (arg 1) carries commit `sha` (arg 2): it contains it, or every
# change of it under another id (a rebase moved it, git cherry).
dq_covers() {
  [[ -n "${1:-}" && -n "${2:-}" ]] || return 1
  git -C "$SERVE_ROOT" merge-base --is-ancestor "$2" "$1" 2>/dev/null && return 0
  local out
  out="$(git -C "$SERVE_ROOT" cherry "$1" "$2" 2>/dev/null)" || return 1
  [[ -n "$out" ]] && ! grep -q '^+' <<<"$out"
}

# The runner lock: this process holds it (0) or not (1). A lock no live runner
# holds is taken over only once it is 10 s old: its maker may not have written its pid yet.
dq_lock() {
  local q="$1"
  if mkdir "$q/runner.lock" 2>/dev/null; then dq_put "$q/runner.lock/pid" "$$"; return 0; fi
  [[ -n "$(dq_runner_pid "$q")" ]] && return 1
  (( $(date +%s) - $(dq_mtime "$q/runner.lock") >= 10 )) || return 1
  rm -f "$q/runner.lock/pid"
  rmdir "$q/runner.lock" 2>/dev/null || return 1
  mkdir "$q/runner.lock" 2>/dev/null || return 1
  dq_put "$q/runner.lock/pid" "$$"
}
dq_unlock() {
  local q="$1"
  [[ "$(cat "$q/runner.lock/pid" 2>/dev/null || true)" == "$$" ]] || return 0
  rm -f "$q/current" "$q/next-at" "$q/disk" "$q/holding" "$q/runner.lock/pid"
  rmdir "$q/runner.lock" 2>/dev/null || true
}

# The knobs a caller may set for its own deploy; the queue's runner never takes them
# from whoever happened to start it (a rehearsal's own settings excepted).
dq_caller_knobs() {
  env | sed -n 's/^\(WALNUT_DEVPROD_[A-Z0-9_]*\)=.*/\1/p' \
    | grep -vE '^WALNUT_DEVPROD_(REHEARSAL|REHEARSAL_DIR|PORT|REHEARSAL_FAIL_[A-Z_]*|FORCE|DRY_RUN)$' || true
}

dq_start_runner() {
  local q="$1" name
  [[ -n "$(dq_runner_pid "$q")" ]] && return 0
  local drop=()
  for name in $(dq_caller_knobs); do drop+=(-u "$name"); done
  # Forked twice: its parent exits at once, so the runner belongs to init, never to
  # the caller. Claude Code ends a timed-out command by killing its whole tree (by
  # parent pid), which would otherwise take the runner and its deploy with it.
  env ${drop[@]+"${drop[@]}"} WALNUT_DEPLOY_RUNNER_LOOP=1 nohup perl -e \
    'use POSIX qw(setsid); my $p = fork; die "fork: $!" unless defined $p; exit 0 if $p; setsid(); exec @ARGV or die "exec: $!"' \
    bash "$DQ_SCRIPT" >> "$q/runner.log" 2>&1 < /dev/null &
  wait $! 2>/dev/null || true
}

dq_log() { printf '%s %s\n' "$(date -u '+%Y-%m-%dT%H:%M:%SZ')" "$*"; }

# A runner lives as long as anything waits, on the code it loaded at its start (2026-12-23: one started two
# hours before a change of these files landed kept the old gap of an hour). Between two rounds, with no
# deploy running, it starts again as the changed scripts, in the same environment; the requests stay. A
# file that does not parse or load (main being written) is left until it changes again. One process a round.
dq_reload() {
  local q="$1" f code
  [[ -n "${DQ_LOADED:-}" ]] || return 0
  code="$(cksum "${DQ_CODE[@]}" 2>/dev/null)" || return 0
  [[ "$code" != "$DQ_LOADED" && "$code" != "${DQ_UNPARSED:-}" ]] || return 0
  for f in "${DQ_CODE[@]}"; do
    bash -n "$f" 2>/dev/null || { DQ_UNPARSED="$code"; return 0; }
  done
  # And one that parses but fails as it loads would end this runner with requests waiting.
  bash -c 'set -euo pipefail; . "$1"' _ "$DQ_LIB" > /dev/null 2>&1 < /dev/null || { DQ_UNPARSED="$code"; return 0; }
  dq_log "runner $$: the deploy scripts changed since it started; it starts again with them, and what waits stays"
  dq_unlock "$q"
  WALNUT_DEPLOY_RUNNER_LOOP=1 exec bash "$DQ_SCRIPT"
}

# ── The runner ───────────────────────────────────────────────────────────────
# The rest of a wait that only time, a new request or the user leaving ends: at most `$2` s and at most
# WALNUT_DEPLOY_REST_SECS (60), over at once when a request came. A full look of the runner starts about a hundred
# processes, and one every 10 s was the busiest starter on a Mac whose user worked at it: the hour's wait
# is exactly then. DQ_RESTED: how long it was.
dq_rest() {
  local q="$1" most="${WALNUT_DEPLOY_REST_SECS:-60}" from=$SECONDS left was f
  [[ "$most" =~ ^[0-9]+$ ]] && (( 10#$most > 0 )) && most=$(( 10#$most )) || most=60
  (( $2 >= most )) || most=$2
  was=" "; for f in "$q"/requests/*; do was="$was$f "; done
  while left=$(( most - (SECONDS - from) )); (( left > 0 )); do
    sleep $(( left < 10 ? left : 10 ))
    for f in "$q"/requests/*; do [[ "$was" == *" $f "* ]] || break 2; done
  done
  DQ_RESTED=$(( SECONDS - from ))
}
dq_runner() {
  local q; q="$(dq_dir)"
  mkdir -p "$q/requests" "$q/results" "$q/logs"
  cd "$SERVE_ROOT"
  dq_lock "$q" || return 0
  # A disk note a runner killed outright (SIGKILL, power loss) left behind is no reading of now.
  rm -f "$q/disk" "$q/holding" "$q/frozen" "$q/in-use" "$q/stop-in-use" "$q/stop-away"
  trap 'dq_unlock "'"$q"'"' EXIT
  dq_log "runner $$ started (gap ${DQ_GAP}s, ${DQ_USE_GAP}s while Walnut is in use)"
  local served served_sha built id sha pending last now at wait head target log code before refused ceiling carried moving lim low poll hold_since="" hold_said="" disk_since="" nogap web web_refused="" frozen frozen_said="" inuse=0 urgent="" use="" use_said="" urgent_said="" stop use_until use_end use_seen=0 use_where="" req_at urgent_now held_at=0 use_go="" wmem bfrom mfrom early ready failed=0 away=0 was_sha=""
  while :; do
    served="$(dq_served)"; served_sha="${served%% *}"; built="${served##* }"
    # Requests production already carries are answered.
    pending=""
    for id in $(ls "$q/requests" 2>/dev/null | sort); do
      sha="$(cat "$q/requests/$id" 2>/dev/null || true)"
      [[ -n "$sha" ]] || { rm -f "$q/requests/$id"; continue; }
      if dq_covers "$served_sha" "$sha"; then
        dq_put "$q/results/$id" "ok $served_sha - 0"; rm -f "$q/requests/$id"
      else
        pending="$pending $id"
      fi
    done
    if [[ -z "$pending" ]]; then
      # Nothing waits. A request filed while it was ending is taken up again.
      dq_unlock "$q"
      if [[ -n "$(ls "$q/requests" 2>/dev/null)" ]] && dq_lock "$q"; then continue; fi
      break
    fi
    dq_reload "$q"
    # A freeze holds every deploy, a web swap too, until its time (dq_frozen).
    frozen="$(dq_frozen)"
    if [[ -n "$frozen" ]]; then
      [[ "$frozen_said" == "$frozen" ]] || { frozen_said="$frozen"; dq_log "deploys are frozen (${frozen#* }): the deploy waits until $(dq_clock "${frozen%% *}")"; }
      dq_put "$q/next-at" "${frozen%% *}"; dq_put "$q/frozen" "$frozen"
      held_at=$(( $(date +%s) + 5 ))
      sleep 5
      continue
    fi
    [[ -z "$frozen_said" ]] || { dq_log "the freeze ended: the deploy goes on"; frozen_said=""; rm -f "$q/frozen"; }
    # A deploy that changes only the web app swaps it under the running server (deploy-web.sh): no
    # restart, so none of the waits for one (the gap, a busy Mac, a move). Judged on the newest
    # commit; once a swap is refused under a build, every target restarts until production serves
    # another one.
    nogap="${WALNUT_DEPLOY_NO_GAP:-0}"; web=0
    if [[ "$nogap" != "1" ]]; then
      head="$(dq_ceiling)"; [[ -n "$head" ]] || head="$(git -C "$SERVE_ROOT" rev-parse HEAD)"
      if [[ "$head" != "-" && "$served_sha" != "$web_refused" && "$(dq_change_kind "$served_sha" "$head")" == web ]]; then
        nogap=1; web=1
      fi
    fi
    # The gap since the last restart, and since the last attempt (dev-prod.sh's cooldown).
    last="$(dq_num "$q/last-restart")"
    at="$(dq_last_start "$(date +%s)")"; (( at > last )) && last=$at
    at="$(dq_num "$(dq_devprod_tmp)/open-walnut-dev-prod.last-success")"; (( at > last )) && last=$at
    [[ "$built" =~ ^[0-9]+$ ]] && (( built > last )) && last=$built
    at="$(dq_num "$(dq_devprod_tmp)/open-walnut-dev-prod.last-attempt")"
    now="$(date +%s)"
    # Nobody has used Walnut for DQ_USE_IDLE, by readings that lasted DQ_USE_SETTLE: the shorter gap.
    # A commit they wait for in a chat waits shorter than the batch does (DQ_ASKED, dq_use_read).
    # Production that is down says no commit: the last one it said stands in, or a fix for it would wait as any other.
    if [[ -n "$served_sha" ]]; then was_sha="$served_sha"; dq_put "$q/last-served" "$served_sha"
    else was_sha="$(cat "$q/last-served" 2>/dev/null || true)"; fi
    DQ_ASKED=0; urgent=""; [[ "$nogap" == "1" && "$web" == 0 ]] || urgent="$(dq_urgent "$was_sha" "$head")"
    ! dq_asked "$urgent" || DQ_ASKED=1
    dq_use_read; use="$DQ_USE_NOW"; [[ -z "$use" || "$DQ_USE_MAC" == 1 ]] || { use_seen=$now; use_where="${use%%,*}"; }   # this Mac's own idle time needs no settling
    away=0; [[ -n "$use" ]] || (( ${use_seen:-0} + DQ_USE_SETTLE > now )) || away=1
    (( away == 0 )) || ! dq_left_before "$last" || away=2
    [[ -z "$urgent" || "$DQ_ASKED" == 1 ]] || away=1   # one of a named kind: the shortest gap, whoever is there
    dq_gap_pick "$away"
    dq_prebuild_fit
    wait=$(( last + DQ_GAP - DQ_PREBUILD - now ))
    (( at + DQ_ATTEMPT_GAP - now > wait )) && wait=$(( at + DQ_ATTEMPT_GAP - now ))
    if [[ "$nogap" != "1" ]] && (( wait > 0 )); then
      dq_put "$q/next-at" "$(( now + wait ))"
      dq_rest "$q" "$wait"
      # The longer gap of a user who left before it ends past the memory's hold (DQ_MEM_GAP): held_at gives that its window.
      (( away != 2 )) || held_at=$(( now + DQ_RESTED ))
      # no held_at: with anyone else this wait ends inside the busy stretch (DQ_BUSY_GAP), counted from the same restart
      continue
    fi
    # Someone uses Walnut (dq_in_use): the restart waits for the in-use gap, unless nobody has used it
    # for DQ_USE_IDLE by then or a commit waiting is urgent (dq_urgent). The build starts DQ_PREBUILD
    # before the in-use gap's end, and its stop waits for that end (stop-at below). A build that starts
    # with nobody in use has its stop checked again (WALNUT_DEPLOY_IN_USE_UNTIL, dq_hold_in_use).
    # One idle reading is not enough after an in-use one (a day file folded past 1 MB reads idle until
    # the next post, 30 s later): idle counts once no reading was in use for DQ_USE_SETTLE seconds.
    inuse=0; urgent=""
    use_end=$(( last + DQ_USE_GAP ))
    # At this Mac a swap of the web app waits too, and counts as the hour's deploy (its build costs the same).
    if (( DQ_USE_MAC == 1 && DQ_ASKED == 0 )); then at="$(dq_num "$q/last-swap")"; (( at <= now && at + DQ_USE_GAP > use_end )) && use_end=$(( at + DQ_USE_GAP )); fi
    # The oldest request (ids start with their epoch): no commit waits over DQ_USE_MAX for the hour, so
    # restarts the launcher makes (a crash) never hold it for good; but never inside the least gap in use,
    # however old that request (dq_last_start bounds a server that keeps crashing). A busy Mac at the end of
    # this wait holds the build up to DQ_WAKE_BUSY more (held_at below); production then restarts once
    # the build is done and the input pauses (dev-prod.sh), the in-use gap being over by then.
    req_at="${pending# }"; req_at="${req_at%% *}"; req_at="${req_at%%-*}"
    [[ "$req_at" =~ ^[0-9]+$ ]] && (( req_at + DQ_USE_MAX < use_end )) && use_end=$(( req_at + DQ_USE_MAX ))
    (( use_end >= last + DQ_USE_GAP_ANY )) || use_end=$(( last + DQ_USE_GAP_ANY ))
    # And at least DQ_USE_FLOOR from that commit: counted from the restart alone, a commit that came
    # long after it restarted production at once while the user was at it (2026-12-10 20:01Z: two
    # hours after the last restart, in the middle of his work). Not the whole gap: each commit then
    # waited the gap from itself (12-10, half an hour), however long ago the last restart was.
    [[ "$req_at" =~ ^[0-9]+$ ]] && (( req_at + DQ_USE_FLOOR > use_end )) && use_end=$(( req_at + DQ_USE_FLOOR ))
    if [[ "$nogap" != "1" ]] || (( web == 1 && DQ_USE_MAC == 1 )) && (( use_end > now )); then
      urgent="$(dq_urgent "$was_sha" "$head")"
      # Asked: a swap (no restart) goes now, a restart once the least gap in use is over.
      use=""; [[ -n "$urgent" ]] && (( DQ_ASKED == 0 || web == 1 )) || use="$DQ_USE_NOW"
      if [[ -n "$use" ]]; then (( DQ_USE_MAC == 1 )) || { use_seen=$now; use_where="${use%%,*}"; }
      elif [[ -z "$urgent" ]] || (( DQ_ASKED == 1 && web == 0 )) && (( ${use_seen:-0} + DQ_USE_SETTLE > now )); then use="${use_where:-input}, moments ago"; fi
      # A swap has no stop to hold, so its build waits for the whole gap.
      early=$DQ_PREBUILD; (( web == 0 )) || early=0
      if [[ -n "$use" ]] && (( use_end - early > now )); then
        [[ "${use_said:-}" == "$DQ_USE_GAP" ]] || dq_log "Walnut is in use ($use): the deploy waits for nobody to use it for $(( DQ_USE_IDLE / 60 )) min, until $(dq_clock "$use_end") at the latest (at most one restart per $(( DQ_USE_GAP / 60 )) min while it is in use)"
        use_said=$DQ_USE_GAP
        # Where, not how long ago: a caller is told again only when its line changes.
        dq_put "$q/next-at" "$use_end"; dq_put "$q/in-use" "${use%%,*}"
        dq_rest "$q" $(( use_end - early - now ))
        held_at=$(( now + DQ_RESTED ))
        continue
      fi
      [[ -z "$use" || "$web" == 1 ]] || { inuse=1; away=0; dq_gap_pick 0; }
      [[ -z "$urgent" || "${urgent_said:-}" == "$urgent" ]] || { urgent_said=$urgent; dq_log "${urgent%% *} is urgent (${urgent#* }): the deploy does not wait for Walnut to be out of use$( [[ -z "$use" ]] || echo ", only for $(( DQ_USE_GAP / 60 )) min since the last restart")"; }
    fi
    # The in-use wait is over: said once the busy hold below lets the build go too (a busy Mac holds
    # it first and says so), in the words of that moment.
    [[ -z "${use_said:-}" ]] || use_go=1
    use_said=; rm -f "$q/in-use"
    # The busy stretches count from the last restart or from the oldest commit waiting, whichever
    # is later: counted from the restart alone, a commit that came long after it built at once
    # whatever the load (2026-12-10 19:58Z: two hours after the last restart, a deploy built its
    # files at a load of 86 with 379 MB of memory free, during the user's call).
    # The load's stretch counts the commit as come when a build may first begin (DQ_GAP - DQ_PREBUILD
    # past the restart), the memory one as come at the gap's end.
    bfrom=$last; mfrom=$last; early=$(( DQ_GAP - DQ_PREBUILD ))
    if [[ "$req_at" =~ ^[0-9]+$ ]]; then
      (( req_at - early > bfrom )) && bfrom=$(( req_at - early ))
      (( req_at - DQ_GAP > mfrom )) && mfrom=$(( req_at - DQ_GAP ))
    fi
    # And from the Mac's last wake (a gap before it, as for a commit), at most DQ_BUSY_GAP past the oldest commit (wakes come every
    # few minutes on a closed lid, and must not hold a deploy for good; DQ_WAKE_BUSY below gives each
    # wake its own window too, however old the commit): the bound ran out while it
    # slept, and the deploy of 2026-12-10 19:50 PT began in a dark wake, slept with the lid, and ran
    # its build when the lid opened at 20:49, into the wake's own rush (load 179, swap 5.8 of 7 GB,
    # the vite build at 2.9 GB beside the server catching up every window).
    wake="$(dq_last_wake)"
    if [[ "$wake" =~ ^[0-9]+$ ]]; then
      at=$(( wake - early )); [[ "$req_at" =~ ^[0-9]+$ ]] && (( at > req_at + DQ_BUSY_GAP )) && at=$(( req_at + DQ_BUSY_GAP ))
      (( at > bfrom )) && bfrom=$at
      at=$(( wake - DQ_GAP )); [[ "$req_at" =~ ^[0-9]+$ ]] && (( at > req_at + DQ_MEM_GAP )) && at=$(( req_at + DQ_MEM_GAP ))
      (( at > mfrom )) && mfrom=$at
    fi
    # A Deploy-Urgent commit (a security or data fix) waits for no busy Mac either: counted from the
    # commit, a busy Mac could otherwise hold it 40 minutes (the review of 2026-12-10).
    [[ -n "$urgent" || "$nogap" == "1" ]] || urgent="$(dq_urgent "$was_sha" "$head")"
    # Right after a wake the 1-minute load and the memory reading still show the sleep (the load takes
    # about a minute to climb, 179 that evening), and a dark wake lasts seconds: for DQ_WAKE_SETTLE
    # after any wake the Mac counts as busy whatever they say, so no build begins in a dark wake or
    # in the first minutes after the lid opens.
    if [[ "$nogap" != "1" && -z "$urgent" && "$wake" =~ ^[0-9]+$ ]] && (( wake + DQ_WAKE_SETTLE > now )); then
      [[ "${woke_said:-}" == "$wake" ]] || dq_log "the Mac woke at $(dq_clock "$wake"): the deploy waits for the wake's rush to pass, until $(dq_clock "$(( wake + DQ_WAKE_SETTLE ))")"
      woke_said=$wake
      dq_put "$q/next-at" "$(( wake + DQ_WAKE_SETTLE ))"; dq_put "$q/busy" "the Mac just woke"
      wait=$(( wake + DQ_WAKE_SETTLE - now ))
      # no held_at: a wake has its own busy window
      sleep $(( wait < 10 ? wait : 10 ))
      continue
    fi
    # Each bound runs to the later of its gap past bfrom and DQ_WAKE_BUSY (the memory one: the shorter
    # of it and DQ_MEM_GAP) past the last wake, and past the last time another hold held this build
    # (held_at: a freeze, Walnut in use, a move, a full disk). Those holds run while the busy stretch
    # counts, so without this one that outlasts it leaves a busy Mac nothing: 2026-12-18 the commit of
    # 18:08:17Z waited for Walnut to be out of use until 19:01Z, its busy bound had run out at 18:48Z,
    # and the build began at a load of 100 on 14 cores with memory at warn; it took 10 minutes, not 5,
    # and the load went to 311 while the user worked in Chrome.
    bend=$(( bfrom + DQ_BUSY_GAP )); mend=$(( mfrom + DQ_MEM_GAP ))
    wmem=$(( DQ_WAKE_BUSY < DQ_MEM_GAP ? DQ_WAKE_BUSY : DQ_MEM_GAP ))
    if [[ "$wake" =~ ^[0-9]+$ ]]; then
      (( wake + DQ_WAKE_BUSY > bend )) && bend=$(( wake + DQ_WAKE_BUSY ))
      (( wake + wmem > mend )) && mend=$(( wake + wmem ))
    fi
    if (( held_at > 0 )); then
      (( held_at + DQ_WAKE_BUSY > bend )) && bend=$(( held_at + DQ_WAKE_BUSY ))
      (( held_at + wmem > mend )) && mend=$(( held_at + wmem ))
    fi
    if [[ "$nogap" != "1" && -z "$urgent" ]] && (( bend > now || mend > now )); then
      busy=; (( bend <= now )) || busy="$(dq_busy_load)"
      bwhy="load $busy, over $DQ_BUSY_LOAD per CPU"; [[ -z "$busy" ]] || busy="load $busy"
      lim=$bend
      if [[ -z "$busy" ]] && (( mend > now )); then busy="$(dq_busy_mem)"; bwhy="$busy"; lim=$mend; fi
      if [[ -n "$busy" ]]; then
        # Said again when the bound moves (memory tight, then a busy load, or the other way).
        [[ "${busy_said:-}" == "$lim" ]] || dq_log "the Mac is busy ($bwhy): the deploy waits for it to ease, until $(dq_clock "$lim") at the latest"
        busy_said=$lim
        dq_put "$q/next-at" "$lim"; dq_put "$q/busy" "$busy"
        wait=$(( lim - now ))
        # no held_at: the busy hold itself
        sleep $(( wait < 10 ? wait : 10 ))
        continue
      fi
    fi
    busy_said=; rm -f "$q/busy"
    if [[ -n "$use_go" ]]; then
      if (( inuse == 1 )); then dq_log "Walnut is still in use: the build goes now, and production stops at the in-use gap's end, $(dq_clock "$use_end")"
      elif (( use_end <= now )); then dq_log "the in-use gap since the last restart is over: the deploy goes"
      elif [[ -z "$urgent" ]]; then dq_log "nobody has used Walnut for $(( DQ_USE_IDLE / 60 )) min: the deploy goes"; fi
      use_go=
    fi
    # A move production runs now: the build waits for it, at most DQ_MOVE_HOLD from now. A dictation holds
    # only the stop (dq_hold_moves), which cuts it, never the build before it (2026-12-23: two minutes a deploy).
    if [[ "$nogap" != "1" ]]; then
      moving="$(dq_moving)"
      if [[ -n "$moving" ]] && ! dq_is_take "$moving"; then
        [[ -n "${hold_since:-}" ]] || hold_since="$now"
        if (( now < hold_since + DQ_MOVE_HOLD )); then
          [[ -n "${hold_said:-}" ]] || { hold_said=1; dq_log "production runs a move ($moving): the deploy waits for it to end, until $(dq_clock "$(( hold_since + DQ_MOVE_HOLD ))") at the latest"; }
          dq_put "$q/next-at" "$(( hold_since + DQ_MOVE_HOLD ))"; dq_put "$q/moving" "$moving"
          held_at=$(( now + 5 ))
          sleep 5
          continue
        fi
        dq_log "the move ($moving) still runs at the end of its ${DQ_MOVE_HOLD}s hold: the deploy goes, and the move runs again after the restart"
      elif [[ -n "${hold_since:-}" ]]; then
        dq_log "the move ended (or its marker is past ${DQ_MOVE_HOLD} s): the deploy goes"
      fi
    fi
    hold_since=; hold_said=; rm -f "$q/moving"
    rm -f "$q/next-at"
    # The newest commit of now. A waiting commit it does not carry goes alone, in
    # turn, unless that would take production back past the build it serves (a
    # commit a rebase replaced: its change is in HEAD under another id, or not).
    head="$(git -C "$SERVE_ROOT" rev-parse HEAD)"
    ceiling="$(dq_ceiling)"; carried=0
    [[ -z "$ceiling" ]] || head="$ceiling"
    [[ "$ceiling" != "-" ]] || head=0000000000000000000000000000000000000000   # carries nothing
    target="$head"; refused=0
    for id in $pending; do
      sha="$(cat "$q/requests/$id" 2>/dev/null || true)"
      [[ -n "$sha" ]] || continue
      dq_covers "$head" "$sha" && { carried=1; continue; }
      if [[ -n "$ceiling" ]]; then
        # Past the ceiling (or a ceiling that names nothing): not tested yet. Held, never deployed alone.
        dq_put "$q/results/$id" "held $sha $ceiling 0"; rm -f "$q/requests/$id"; refused=1
        continue
      fi
      if [[ -n "$served_sha" ]] && ! git -C "$SERVE_ROOT" merge-base --is-ancestor "$served_sha" "$sha" 2>/dev/null; then
        dq_put "$q/results/$id" "refused $sha $served_sha 0"; rm -f "$q/requests/$id"; refused=1
        continue
      fi
      target="$sha"; break
    done
    (( refused == 0 )) || [[ -n "$ceiling" && $carried == 1 ]] || continue
    # A target that goes alone (a commit the newest does not carry) is never swapped: it restarts,
    # after the gap.
    if (( web == 1 )) && [[ "$target" != "$head" ]]; then
      web_refused="$served_sha"; continue
    fi
    if (( web == 0 )) && [[ "$target" == "$head" && -z "$ceiling" && -z "$urgent" && "$failed" == 0 ]]; then
      sha="${pending# }"; sha="$(cat "$q/requests/${sha%% *}" 2>/dev/null || true)"
      ready="$(dq_ready "$head" "$served_sha" "$sha")"
      if [[ -n "$ready" && "$ready" != "$head" ]]; then
        dq_log "the newest commit ${head:0:12} has no type check and web app from another machine yet; ${ready:0:12}, $(git -C "$SERVE_ROOT" rev-list --count "$ready..$head") behind it, has both and goes now"
        target="$ready"
      fi
    fi
    # A target whose dev-prod.sh does not hold its stop for the gap (a commit from before
    # dq_hold_gap) builds only once the gap is over, as before.
    now="$(date +%s)"
    if [[ "$nogap" != "1" ]] && (( last + DQ_GAP > now )) \
      && ! git -C "$SERVE_ROOT" grep -q -F dq_hold_gap "$target" -- scripts/dev-prod.sh 2>/dev/null; then
      dq_put "$q/next-at" "$(( last + DQ_GAP ))"
      # no held_at: a commit from before the stop's own hold (2026-11-23); the busy stretch had its time
      wait=$(( last + DQ_GAP - now )); sleep $(( wait < 10 ? wait : 10 ))
      continue
    fi
    # Room for this build on the data disk (dq_low_disk): it waits, at most DQ_DISK_HOLD, and says so
    # once. Checked only once a build is due, so held and refused requests are answered at once.
    low="$(dq_low_disk)"
    if [[ -n "$low" ]]; then
      now="$(date +%s)"
      [[ -n "$disk_since" ]] || { disk_since=$now; dq_log "the data disk is nearly full ($low, under $DQ_MIN_FREE_GB GiB): the deploy waits for room, since its build would pause every Walnut write, until $(dq_clock "$(( now + DQ_DISK_HOLD ))") at the latest"; }
      if (( now < disk_since + DQ_DISK_HOLD )); then
        dq_put "$q/disk" "$$ $low"; dq_put "$q/next-at" "$(( disk_since + DQ_DISK_HOLD ))"
        poll="${WALNUT_DEPLOY_DISK_POLL_SECS:-30}"; [[ "$poll" =~ ^[0-9]+$ ]] && (( 10#$poll > 0 )) && poll=$(( 10#$poll )) || poll=30
        held_at=$(( now + poll ))
        sleep "$poll"
        continue
      fi
      dq_log "the data disk is still nearly full ($low) at the end of its ${DQ_DISK_HOLD}s hold: the deploy goes, and Walnut may pause writes while it builds"
    elif [[ -n "$disk_since" ]]; then
      dq_log "the data disk has room again: the deploy goes"
    fi
    disk_since=; rm -f "$q/disk"
    rm -f "$q/next-at"
    log="$q/logs/$(date +%Y%m%dT%H%M%S)-${target:0:12}.log"
    # The build goes now; the stop waits for the gap's end (dq_hold_gap).
    rm -f "$q/stop-at"
    stop=$(( last + DQ_GAP )); (( inuse == 0 || use_end <= stop )) || stop=$use_end
    rm -f "$q/stop-in-use" "$q/stop-away"; (( inuse == 0 )) || dq_put "$q/stop-in-use" "1"
    (( away == 0 || inuse == 1 )) || dq_put "$q/stop-away" "$away"
    [[ "$nogap" == "1" ]] || (( stop <= $(date +%s) )) || dq_put "$q/stop-at" "$stop"
    # Nobody used Walnut as the build began (and nothing urgent waits), or the gap of its use was over:
    # who is at it by its stop is read again there (dq_hold_in_use), and a person back at this Mac has the
    # hour (a key pressed 10 min 5 s after the last one, or by who was on the phone as the build began).
    # Not for a build begun with them at this Mac: its hour, or the commit's longest wait, was over then.
    use_until=0; [[ "$nogap" == "1" || "$DQ_USE_MAC" == 1 ]] || [[ -n "$urgent" && "$DQ_ASKED" == 0 ]] || use_until=$use_end
    # The shorter gap was for nobody there: whoever comes back has the whole one from the last restart.
    (( use_until == 0 || last + DQ_USE_GAP <= use_until )) || use_until=$(( last + DQ_USE_GAP ))
    dq_put "$q/current" "$target $(date +%s) $log"
    if (( web == 1 )); then dq_log "deploying ${target:0:12} for$pending: it changes only the web app, which is swapped under the running server, no restart (log $log)"
    else dq_log "deploying ${target:0:12} for$pending (log $log)"; fi
    before="$built"
    code=0
    # A Deploy-Urgent commit's stop waits for no pause in the input either (dq_wait_quiet).
    # One the user waits for in a chat (Deploy-Urgent: asked <the message's id>) goes now too, but never into
    # what they are typing or dictating.
    urgent_now="$(dq_urgent "$was_sha" "$target")"
    ! dq_asked "$urgent_now" || urgent_now=""
    # What the pause compares with HEAD for an urgent commit that lands meanwhile: only a build the next one
    # would follow with HEAD (under a ceiling it would build the same again, and wait again).
    on_head="$target"; [[ -z "$(dq_ceiling)" ]] && git -C "$SERVE_ROOT" merge-base --is-ancestor "$target" HEAD 2>/dev/null || on_head=""
    WALNUT_DEPLOY_RUNNER=1 WALNUT_DEPLOY_WEB="$web" WALNUT_DEPLOY_IN_USE_UNTIL="$use_until" WALNUT_DEPLOY_LAST_RESTART="$last" WALNUT_DEPLOY_TARGET="$on_head" WALNUT_DEPLOY_URGENT="$urgent_now" WALNUT_DEPLOY_ASKED="$DQ_ASKED" bash "$DQ_SCRIPT" "$target" > "$log" 2>&1 < /dev/null || code=$?
    rm -f "$q/current" "$q/stop-at" "$q/stop-in-use" "$q/stop-away" "$q/holding"
    if (( code == 76 )) && grep -q '^Deploy deferred: Walnut came into use' "$log"; then
      # Someone began using Walnut while it built (dq_hold_in_use): nothing went out, and the waits above
      # hold the next build, with the newest commit then.
      dq_log "Walnut came into use while ${target:0:12} built: no restart now; it builds again once nobody has used it for $(( DQ_USE_IDLE / 60 )) min, or once the gap of a Walnut in use is over"
      # A hold too (the build it threw away ran meanwhile): a busy Mac holds the next build after it.
      held_at=$(date +%s)
      continue
    fi
    if (( code == 76 )) && grep -q '^Deploy deferred: an urgent commit' "$log"; then
      dq_log "an urgent commit landed while ${target:0:12} waited for a pause in the input: no restart with that build; it builds again with the urgent one now"
      continue
    fi
    if (( code == 75 )); then
      # The web app could not be swapped (deploy-web.sh says why): this target restarts, after the gap.
      dq_log "the web app of ${target:0:12} could not be swapped under the running server ($(grep -m1 '^Web swap refused' "$log" 2>/dev/null || echo 'see its log')); it deploys with a restart, after the gap"
      # No swap again under this build: the next goes out with the restart.
      web_refused="$served_sha"
      continue
    fi
    if (( code == 0 )) && grep -q '^Deploy skipped: last deploy' "$log"; then
      # dev-prod.sh's own cooldown answered (a deploy outside this queue): nothing went out, ask again.
      dq_log "deploy of ${target:0:12} met dev-prod.sh's cooldown; trying again"
      continue
    fi
    served="$(dq_served)"; served_sha="${served%% *}"; built="${served##* }"
    # A clean exit with production answering another build is no deploy of it.
    if (( code == 0 )) && [[ -n "$served_sha" ]] && ! dq_covers "$served_sha" "$target"; then
      echo "The deploy exited 0, but production serves ${served_sha:0:12}, which does not include ${target:0:12}." >> "$log"
      code=70
    fi
    failed=$code
    if (( code == 0 )); then
      # A restart is a new build (its built-at); a skip that changed nothing production runs is none.
      [[ "$built" != "$before" ]] && { dq_put "$q/last-restart" "$(date +%s)"; rm -f "$q/start-hold-since"; }
      (( web == 0 )) || dq_put "$q/last-swap" "$(date +%s)"
      dq_log "deployed ${target:0:12} (production serves ${served_sha:0:12})"
    else
      dq_log "deploy of ${target:0:12} failed (exit $code)"
    fi
    for id in $pending; do
      sha="$(cat "$q/requests/$id" 2>/dev/null || true)"
      [[ -n "$sha" ]] && dq_covers "$target" "$sha" || continue
      if (( code == 0 )); then dq_put "$q/results/$id" "ok $target $log 0"
      else dq_put "$q/results/$id" "failed $target $log $code"; fi
      rm -f "$q/requests/$id"
    done
    # Old deploy logs and answers nobody read.
    ls -t "$q/logs" 2>/dev/null | tail -n +31 | while read -r f; do rm -f "$q/logs/$f"; done
    find "$q/results" -type f -mmin +1440 -exec rm -f {} + 2>/dev/null || true
  done
  dq_log "runner $$ done: nothing waits"
}

# ── A caller ─────────────────────────────────────────────────────────────────
# Prints the answer filed for request `id` (arg 2) and returns its exit code:
# 0 live, 1 failed or refused, 4 held past the deploy ceiling; 2 when there is none yet.
dq_answer() {
  local q="$1" id="$2" sha="$3" kind target log code
  [[ -f "$q/results/$id" ]] || return 2
  read -r kind target log code < "$q/results/$id" || true
  rm -f "$q/results/$id"
  case "$kind" in
    ok)
      if [[ "$target" == "$sha" ]]; then echo "Deployed ${sha:0:12}: production serves it now."
      else echo "Deployed: production serves ${target:0:12}, which includes your commit ${sha:0:12}."; fi
      if [[ "$log" != "-" && -f "$log" ]]; then
        echo "Deploy log: $log"
        # A part of the deploy that failed while the server went live (dev-prod.sh).
        grep -h '^Deploy incomplete: ' "$log" >&2 || true
      fi
      return 0 ;;
    held)
      if [[ "$log" == "-" ]]; then echo "Not deployed: git config walnut.deployCeiling names no commit on the checkout's HEAD line, so nothing deploys until a test of main passes and moves it." >&2
      else echo "Not deployed yet: production goes only to commits a test of main passed (git config walnut.deployCeiling, now at ${log:0:12}), and ${sha:0:12} is past it. It goes live with the deploy after that test passes on a main that holds it." >&2; fi
      return 4 ;;
    refused)
      echo "Not deployed: your commit ${sha:0:12} is not on the checkout's HEAD (a rebase replaced it, or it is on another branch), and production serves ${log:0:12}, which deploying it alone would take back. Deploy the commit that carries it now (usually HEAD)." >&2
      return 1 ;;
    *)
      echo "Deploy failed: the deploy of ${target:0:12}, which includes your commit ${sha:0:12}, exited $code; nothing of it is live. Log: $log" >&2
      tail -n 30 "$log" >&2 2>/dev/null || true
      return 1 ;;
  esac
}

# What the queue's state files say now, into DQ_STATE. Shell builtins only: it starts no process.
# Why Walnut is in use, busy or short of disk is written again at each of the runner's looks: only that
# the file is there counts, or every waiting call would take the full look each minute.
dq_state() {
  local f l
  DQ_STATE=""
  for f in current next-at frozen moving in-use busy disk holding runner.lock/pid; do
    l=""
    case $f in
      in-use|busy|disk) [[ ! -f "$1/$f" ]] || l=1 ;;
      *) [[ ! -f "$1/$f" ]] || { read -r l < "$1/$f"; } 2>/dev/null || true ;;
    esac
    DQ_STATE="$DQ_STATE|$l"
  done
}
# Between two full looks of a waiting call. Looks every 3 s in the call's first minute, then every 10 s,
# whether request `$2` was answered or the queue's state changed since the caller's dq_state, or no
# runner lives (the full look starts one), and returns then; else after `$3` s, at most
# WALNUT_DEPLOY_LOOK_SECS (120: the full look also finds a runner whose pid another program took). A
# look here starts one process, its sleep; the full look starts ten or more. Every land leaves such a
# call waiting for up to an hour, so they pile up: fifteen of them started 12 processes a second when
# they looked every 3 s, in full every 30 s.
dq_wait_change() {
  local q="$1" id="$2" most="$3" was pid start=$SECONDS look="${WALNUT_DEPLOY_LOOK_SECS:-120}" nap left
  [[ "$look" =~ ^[0-9]+$ ]] && (( 10#$look > 0 )) && look=$(( 10#$look )) || look=120
  (( most < look )) && look=$most
  was="$DQ_STATE"
  while :; do
    nap=10; (( SECONDS >= 60 )) || nap=3
    left=$(( look - (SECONDS - start) )); (( nap <= left )) || nap=$left
    sleep "$nap"
    [[ -f "$q/requests/$id" && ! -f "$q/results/$id" ]] || return 0
    dq_state "$q"
    [[ "$DQ_STATE" == "$was" ]] || return 0
    pid="${DQ_STATE##*|}" # runner.lock/pid, the last file dq_state reads
    [[ "$pid" =~ ^[0-9]+$ ]] && kill -0 "$pid" 2>/dev/null || return 0
    (( SECONDS - start < look )) || return 0
  done
}

# Files SHA, makes sure a runner runs, and waits for the answer. Exit code: 0 live,
# 1 its deploy failed or was refused, 3 still waiting at the cap (the runner goes on), 4 held
# past the deploy ceiling (walnut.deployCeiling).
dq_request() {
  local sha="$1" q id served served_sha said="" line now deadline target log next rc knobs disk hold wfor
  q="$(dq_dir)"
  mkdir -p "$q/requests" "$q/results" "$q/logs"
  knobs="$(dq_caller_knobs | tr '\n' ' ')"
  if [[ -n "$knobs" ]]; then
    echo "Note: a queued deploy runs with the queue's settings, so ${knobs}does not apply to it; WALNUT_DEVPROD_FORCE=1 deploys now with it." >&2
  fi
  id="$(date +%s)-$$-$RANDOM"
  dq_put "$q/requests/$id" "$sha"
  dq_start_runner "$q"
  if [[ "${WALNUT_DEPLOY_NO_WAIT:-0}" == "1" ]]; then
    echo "Deploy queued: ${sha:0:12} goes out with the next deploy (at most one restart per gap); not waiting. State: $q"
    return 0
  fi
  # The default wait covers a busy Mac's longer gap, a move's hold and the wait for a pause in the
  # input too (a commit that comes just after a deploy started waits for that build, the busy gap, a
  # move, its own build and dq_wait_quiet).
  wfor=${WALNUT_DEPLOY_WAIT_SECS:-$(( 2400 + (DQ_MEM_GAP > DQ_BUSY_GAP ? DQ_MEM_GAP : DQ_BUSY_GAP) + DQ_MOVE_HOLD + (${DQ_QUIET_GAP:-0} > ${DQ_QUIET_MAX:-0} ? ${DQ_QUIET_GAP:-0} : ${DQ_QUIET_MAX:-0}) + DQ_STOP_BUSY + DQ_MOVE_HOLD ))}
  now="$(date +%s)"; deadline=$(( now + wfor ))
  while :; do
    # Read before the look below, so a change during it ends the wait at once.
    dq_state "$q"
    rc=0; dq_answer "$q" "$id" "$sha" || rc=$?
    (( rc == 2 )) || return "$rc"
    if [[ ! -f "$q/requests/$id" ]]; then
      # Answered between the two looks, or never: read once more before saying so.
      rc=0; dq_answer "$q" "$id" "$sha" || rc=$?
      (( rc == 2 )) || return "$rc"
      served="$(dq_served)"; served_sha="${served%% *}"
      if dq_covers "$served_sha" "$sha"; then echo "Deployed: production serves ${served_sha:0:12}, which includes your commit ${sha:0:12}."; return 0; fi
      echo "Deploy request for ${sha:0:12} was removed without an answer (state $q); run the deploy again." >&2
      return 1
    fi
    # No runner (it ended, a reboot, a kill): another one takes the queue over.
    [[ -n "$(dq_runner_pid "$q")" ]] || dq_start_runner "$q"
    line=""
    if [[ -f "$q/current" ]]; then
      read -r target _ log < "$q/current" || true
      if dq_covers "${target:-}" "$sha"; then
        line="Deploying ${target:0:12}, which includes your commit ${sha:0:12} (log $log)."
      else
        line="Deploying ${target:0:12}; your commit ${sha:0:12} goes with the next one."
      fi
      hold="$(dq_hold_note "$q")"
      [[ -z "$hold" ]] || line="$line Its build is ready and $hold; production keeps serving meanwhile."
    elif [[ -f "$q/next-at" && -f "$q/frozen" ]]; then
      next="$(dq_num "$q/next-at")"
      line="Deploy queued: deploys are frozen ($(cut -d' ' -f2- "$q/frozen" 2>/dev/null)); the next deploy goes at $(dq_clock "$next"), with the newest commit then, which includes ${sha:0:12}."
    elif [[ -f "$q/next-at" && -f "$q/moving" ]]; then
      next="$(dq_num "$q/next-at")"
      line="Deploy queued: production runs a move ($(cat "$q/moving" 2>/dev/null)); the next deploy goes once it ends, at $(dq_clock "$next") at the latest, with the newest commit then, which includes ${sha:0:12}."
    elif [[ -f "$q/next-at" && -f "$q/in-use" ]]; then
      next="$(dq_num "$q/next-at")"
      line="Deploy queued: Walnut is in use ($(cat "$q/in-use" 2>/dev/null)), and while it is production restarts at most once per $(( DQ_USE_GAP / 60 )) min; the next deploy goes once nobody has used it for $(( DQ_USE_IDLE / 60 )) min, at $(dq_clock "$next") at the latest, with the newest commit then, which includes ${sha:0:12}."
    elif [[ -f "$q/next-at" && -f "$q/busy" ]]; then
      next="$(dq_num "$q/next-at")"
      line="Deploy queued: this Mac is busy ($(cat "$q/busy" 2>/dev/null)); the next deploy goes once it eases, at $(dq_clock "$next") at the latest, with the newest commit then, which includes ${sha:0:12}."
    elif [[ -f "$q/next-at" ]] && disk="$(dq_disk_note "$q")" && [[ -n "$disk" ]]; then
      next="$(dq_num "$q/next-at")"
      line="Deploy queued: the data disk is nearly full ($disk, under $DQ_MIN_FREE_GB GiB) and a build would pause every Walnut write; the next deploy goes once there is room, at $(dq_clock "$next") at the latest, with the newest commit then, which includes ${sha:0:12}."
    elif [[ -f "$q/next-at" ]]; then
      next="$(dq_num "$q/next-at")"
      line="Deploy queued: production restarted recently, and restarts at most once per gap; the next deploy builds from $(dq_clock "$next") with the newest commit then, which includes ${sha:0:12}, and goes live once that gap is over."
    fi
    if [[ -n "$line" && "$line" != "$said" ]]; then echo "$line"; said="$line"; fi
    now="$(date +%s)"
    if (( now >= deadline )); then
      hold="$(dq_hold_note "$q")"
      echo "Still waiting after ${wfor}s${hold:+: the deploy $hold}; the queue goes on without this call (state $q). Run the deploy again to wait for it." >&2
      return 3
    fi
    dq_wait_change "$q" "$id" "$(( deadline - now ))"
  done
}
