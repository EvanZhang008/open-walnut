# shellcheck shell=bash
# What remote-run.sh asks of the Mac it runs on before it takes anything there, kept apart so a
# test can run it off a Mac. Source it; it only defines functions.

# fleet_call_apps: reads `pmset -g assertions` on stdin and prints the apps holding a call, comma
# separated (nothing when none). A call app keeps the display awake for as long as a call runs,
# which macOS lists as a power assertion; any process may hold a WebRTC call (a browser, a chat
# app's huddle), matched by the assertion's name. Walnut's call detection uses the same rule
# (src/core/time-tracking/calls.ts, isCallAssertion): keep the two in step.
FLEET_CALL_APPS='zoom.us|microsoft teams|msteams|teams|webex|cisco webex meetings|webexmta|facetime'
fleet_call_apps() {
  awk -v apps="$FLEET_CALL_APPS" '
    BEGIN { n = split(apps, a, "|"); for (i = 1; i <= n; i++) callapp[a[i]] = 1 }
    /^[ \t]*pid [0-9]+\(/ {
      s = $0; s = substr(s, index(s, "(") + 1)
      j = index(s, "): ["); if (!j) next
      app = substr(s, 1, j - 1); s = substr(s, j + 4)
      k = index(s, "] "); if (!k) next
      s = substr(s, k + 2)
      if (s !~ /^[0-9]+:[0-9][0-9]:[0-9][0-9] [^ ]+ named: "/) next
      split(s, f, " "); split(f[1], t, ":"); type = f[2]
      age = (t[1] * 60 + t[2]) * 60 + t[3]
      name = tolower(substr(s, index(s, "named: \"") + 8)); sub(/"[ \t]*$/, "", name)
      if (name ~ /update|download|install|backup|sync|video wake lock|playing (audio|video)/) next
      if (age > 12 * 3600) next   # a stuck assertion, not a call
      disp = (type == "NoDisplaySleepAssertion" || type == "PreventUserIdleDisplaySleep")
      if (tolower(app) in callapp) ok = disp
      else ok = (disp || type == "PreventUserIdleSystemSleep" || type == "NoIdleSleepAssertion") && name ~ /webrtc|peerconnection/
      if (ok && !(app in seen)) { seen[app] = 1; out = out (out == "" ? "" : ", ") app }
    }
    END { if (out != "") print out }'
}

# fleet_call_now: the apps holding a call on this Mac now. A pmset that has not answered in 5 s
# is stopped and counts as no call (the load check before it covers a busy Mac). FLEET_PMSET
# names another pmset (tests).
fleet_call_now() {
  local f pid k
  f=$(mktemp "${TMPDIR:-/tmp}/fleet-pmset.XXXXXX") || return 0
  "${FLEET_PMSET:-/usr/bin/pmset}" -g assertions >"$f" 2>/dev/null </dev/null & pid=$!
  # Its own output goes nowhere: a sleep holding the caller's $(...) pipe would hold the answer.
  ( sleep 5; kill "$pid" 2>/dev/null ) >/dev/null 2>&1 </dev/null & k=$!
  wait "$pid" 2>/dev/null; kill "$k" 2>/dev/null; wait "$k" 2>/dev/null
  fleet_call_apps < "$f"; rm -f "$f"
}

# fleet_deploy_now: the commit a Walnut production deploy is building on this Mac now, from the
# deploy queue's own record (scripts/lib/deploy-queue.sh: `current`, written while its runner, whose
# pid is in runner.lock/pid, deploys), else nothing. A record its runner left behind is no deploy.
# 2026-11-09: a deploy build, a fleet build with its simulator and a test run together took this
# Mac to a load of 411, and every message to a session waited on the server's queue lock.
# WALNUT_DEPLOY_QUEUE_DIR names another queue (tests, a rehearsal).
fleet_deploy_now() {
  local q=${WALNUT_DEPLOY_QUEUE_DIR:-${XDG_STATE_HOME:-$HOME/.local/state}/open-walnut/deploy-queue} c p
  [ -f "$q/current" ] || return 0
  p=$(cat "$q/runner.lock/pid" 2>/dev/null) || return 0
  case $p in ''|*[!0-9]*|0|1) return 0 ;; esac
  kill -0 "$p" 2>/dev/null || return 0
  # A pid the system gave to another process since (a runner that was killed) is no deploy.
  case $(ps -o command= -p "$p" 2>/dev/null) in *deploy-committed*) ;; *) return 0 ;; esac
  c=$(awk 'NR == 1 { print substr($1, 1, 12) }' "$q/current" 2>/dev/null)
  echo "${c:-a commit}"
}

# fleet_lent_lane <file>: a Mac owner who runs a simulator queue (the protocol in
# scripts/lib/sim-device.sh) lends fleet runs one of its test lanes, instead of each run making a
# simulator of its own there, with two lines in that file (remote-run.sh reads
# ~/.config/walnut/fleet.env):
#   WALNUT_FLEET_SIM_QUEUE_SCRIPT=/absolute/path/to/the/queue/script
#   WALNUT_FLEET_SIM_LANE=<a test lane, never a>
# (read as text, never run: an `export ` in front and quotes around the value are allowed).
# Sets FLEET_LENT_QUEUE and FLEET_LENT_LANE (both empty: nothing lent, or no file). Returns 1 with
# FLEET_LENT_ERROR set when the file names only one of them, or one that cannot be used.
fleet_env_value() {
  sed -nE "s/^[[:space:]]*(export[[:space:]]+)?$2=//p" "$1" | tail -n 1 \
    | sed -E 's/[[:space:]]+$//; s/^"(.*)"$/\1/; s/^'"'"'(.*)'"'"'$/\1/'
}
fleet_lent_lane() {
  FLEET_LENT_QUEUE=""; FLEET_LENT_LANE=""; FLEET_LENT_ERROR=""
  [ -f "$1" ] || return 0
  FLEET_LENT_QUEUE=$(fleet_env_value "$1" WALNUT_FLEET_SIM_QUEUE_SCRIPT)
  FLEET_LENT_LANE=$(fleet_env_value "$1" WALNUT_FLEET_SIM_LANE)
  [ -n "$FLEET_LENT_QUEUE$FLEET_LENT_LANE" ] || return 0
  if [ -z "$FLEET_LENT_QUEUE" ] || [ -z "$FLEET_LENT_LANE" ]; then
    FLEET_LENT_ERROR="$1 names only one of WALNUT_FLEET_SIM_QUEUE_SCRIPT and WALNUT_FLEET_SIM_LANE"
  elif [ ! -f "$FLEET_LENT_QUEUE" ]; then
    FLEET_LENT_ERROR="$1: WALNUT_FLEET_SIM_QUEUE_SCRIPT is not a file: $FLEET_LENT_QUEUE"
  elif ! [[ "$FLEET_LENT_LANE" =~ ^[A-Za-z0-9]+$ ]] || [ "$FLEET_LENT_LANE" = a ]; then
    FLEET_LENT_ERROR="$1: WALNUT_FLEET_SIM_LANE must name a test lane, not a (the owner's own): $FLEET_LENT_LANE"
  else
    return 0
  fi
  FLEET_LENT_QUEUE=""; FLEET_LENT_LANE=""
  return 1
}

# fleet_take_lent <run name> <lock dir>: take the lent lane's simulator through the queue
# (sim-device.sh must be sourced), leased to this shell ($$). The lease is named in
# <lock dir>/lease ("<pid>\n<queue script>\n<lane>") BEFORE the queue is asked, so watchdog.py
# gives it back even when the run is killed while the queue boots the simulator (a release by a
# pid that holds nothing is a no-op). The queue's words go to stderr. Returns:
#   0  WALNUT_SIM_DEVICE holds it until fleet_give_back;
#   1  the queue lends nothing now (someone holds the lane or is next, or the Mac must wait);
#   2  anything else (the queue failed, booted another lane, a protected device): a setup fault.
# walnut_sim_resolve sets its own EXIT trap: the caller sets its own again afterwards, either way.
fleet_queue_name() { printf 'fleet-%s' "$(printf '%s' "$1" | tr -c 'A-Za-z0-9._-' '-')"; }

# fleet_keep_place <run name> <run dir>: join the lent lane's queue under the run's name, so a run
# the Mac or the queue sends away (busy, someone ahead) keeps its place for its next try, and each
# try counts as the waiter asking (the queue moves a head that has not asked for 15 minutes back).
# Before 2026-12-04 a fleet run asked for the lease without joining: behind any queued name it was
# refused "QUEUED: <name> is next" at every try and never got a place, so the tasks joined by hand
# and kept a trigger asking for it. The place is written to <run dir>/queued ("<queue script>\n
# <lane>\n<name>") for fleet_leave_place, which the caller runs when the run gives up or ends
# elsewhere. Prints the queue's line (QUEUED position 2 of 3 ..., MAY ..., WAIT ...) into
# FLEET_PLACE; a queue that refuses the join leaves FLEET_PLACE empty and is no fault here (the
# lease asked for later says what is wrong). Never waits.
fleet_keep_place() {
  local n out
  FLEET_PLACE=""
  [ -n "$FLEET_LENT_QUEUE" ] && [ -n "$FLEET_LENT_LANE" ] || return 0
  n=$(fleet_queue_name "$1")
  if ! { [ "${FLEET_LOOK:-0}" = 1 ] && out=$(SIM_LANE="$FLEET_LENT_LANE" bash "$FLEET_LENT_QUEUE" join "$n" --look 2>&1 </dev/null); } \
    && ! out=$(SIM_LANE="$FLEET_LENT_LANE" bash "$FLEET_LENT_QUEUE" join "$n" 2>&1 </dev/null); then
    # An earlier try's place stays queued (a join refused now removes nothing): still name it.
    [ -f "$2/queued" ] && FLEET_PLACE="still queued as $n from an earlier try (the queue now said: $(printf '%s' "$out" | head -1))"
    return 0
  fi
  printf '%s\n%s\n%s\n' "$FLEET_LENT_QUEUE" "$FLEET_LENT_LANE" "$n" > "$2/queued"
  FLEET_PLACE=$(printf '%s' "$out" | head -1)
}
# FLEET_LOOK=1 (remote-run.sh --look): a run that checks how the app works and looks, never its speed.
# The lent queue lets it in at its look line (the person away 10 minutes, load 84 on 14 CPUs) and ends
# it when they are back; a queue that does not know --look is joined the plain way.
# fleet_away: nobody touched this Mac for 10 minutes (HIDIdleTime, no permission asked); not when unreadable.
fleet_away() {
  local s; s=$(${FLEET_IOREG:-/usr/sbin/ioreg} -c IOHIDSystem 2>/dev/null | awk '/HIDIdleTime/ { print int($NF / 1000000000); exit }')
  case $s in ''|*[!0-9]*) return 1 ;; esac
  [ "$s" -ge 600 ]
}
# fleet_stopped_why <holder pid>: why the lent lane's governor ended a look run of ours (its marker's
# second line), nothing when it did not.
fleet_stopped_why() {
  local m="${FLEET_GOVERNOR_DIR:-$HOME/.local/state/walnut-sim/governor}/disk-stop.$1" a=""
  [ -f "$m" ] || return 0
  read -r _ a _ < "$m"
  [ "$a" != look ] || sed -n 2p "$m"
}
# fleet_look_wait <pid> <holder pid>: wait for a look run's command (a child of this shell) and return its
# code. Once the governor ended the run, the lane may be another's within seconds, so the whole command
# (it and every descendant, each told by its start time) gets SIGTERM, and SIGKILL 5 s later: a script
# that would go on to its next xcodebuild does not. For any other run it is a plain wait.
fleet_look_wait() {
  local p=$1 list pid st rc=0
  while [ "${FLEET_LOOK:-0}" = 1 ] && kill -0 "$p" 2>/dev/null; do
    if [ -n "$(fleet_stopped_why "$2")" ]; then
      list=$(ps -axo pid=,ppid=,lstart= | awk -v r="$p" '{ up[$1] = $2; l = $3; for (i = 4; i <= NF; i++) l = l " " $i; at[$1] = l }
        END { for (q in up) { x = q; for (i = 0; i < 40 && x > 1; i++) { if (x == r) { print q, at[q]; break } x = up[x] } } }')
      while read -r pid st; do [ "${pid:-0}" -gt 1 ] && kill -TERM "$pid" 2>/dev/null; done <<< "$list"
      sleep 5
      while read -r pid st; do
        [ "${pid:-0}" -gt 1 ] && [ "$(ps -o lstart= -p "$pid" 2>/dev/null | awk '{ $1 = $1; print }')" = "$st" ] && kill -KILL "$pid" 2>/dev/null
      done <<< "$list"
      break
    fi
    sleep "${FLEET_LOOK_POLL:-1}"
  done
  wait "$p" || rc=$?
  return "$rc"
}
# fleet_leave_place <run dir>: take the run's name out of the queue it joined (fleet_keep_place),
# for a run that gives up or ran on another Mac. Idempotent; nothing when it joined none. The
# caller runs the same words without this file (FLEET_LEAVE_SH), so a place is given back even
# when the sent sources are gone.
FLEET_LEAVE_SH='f="$D/queued"; if [ -f "$f" ]; then { read -r q; read -r l; read -r n; } < "$f"; [ -n "$q" ] && [ -f "$q" ] && [ -n "$n" ] && SIM_LANE="$l" bash "$q" leave "$n" >/dev/null 2>&1 </dev/null; rm -f "$f"; fi'
fleet_leave_place() { local D=$1 q l n f; eval "$FLEET_LEAVE_SH"; return 0; }

fleet_take_lent() {
  local err rc=0
  WALNUT_SIM_QUEUE_SCRIPT=$FLEET_LENT_QUEUE; SIM_LANE=$FLEET_LENT_LANE
  WALNUT_SIM_QUEUE_NAME=$(fleet_queue_name "$1")
  printf '%s\n%s\n%s\n' "$$" "$FLEET_LENT_QUEUE" "$FLEET_LENT_LANE" > "$2/lease"
  err=$(mktemp "${TMPDIR:-/tmp}/fleet-lease.XXXXXX") || err=/dev/null
  walnut_sim_resolve 2>"$err" || rc=$?
  [ "$err" = /dev/null ] || { cat "$err" >&2; }
  if [ "$rc" != 0 ]; then
    rm -f "$2/lease"
    if grep -qE 'The queue said: .*(BUSY|QUEUED|WAIT)' "$err" 2>/dev/null; then rc=1; else rc=2; fi
  fi
  [ "$err" = /dev/null ] || rm -f "$err"
  return "$rc"
}
# fleet_give_back <lock dir>: give the lent simulator back and forget the lease. Idempotent.
fleet_give_back() { walnut_sim_release; rm -f "$1/lease"; }

# fleet_idle_pct: the share of this Mac's CPU idle over 5 seconds (iostat), nothing when unreadable.
fleet_idle_pct() {
  /usr/sbin/iostat -n 0 -c 2 -w "${1:-5}" 2>/dev/null | awk 'END { if ($3 ~ /^[0-9.]+$/) print $3 }'
}

# fleet_mem: "<pressure level> <swap used MB> <swap total MB> <compressor MB>", nothing when the
# pressure level cannot be read.
# With FLEET_LOOK_AWAY=1 (a look run on the lent lane with nobody at the Mac) a fifth field follows: the
# pages swapped in and out a second, when they can be read.
fleet_mem() {
  local pl sw comp a b
  pl=$(/usr/sbin/sysctl -n kern.memorystatus_vm_pressure_level 2>/dev/null)
  case $pl in ''|*[!0-9]*) return 0 ;; esac
  sw=$(/usr/sbin/sysctl -n vm.swapusage 2>/dev/null | awk '{ gsub(/M/, ""); printf "%d %d", $6, $3 }')
  comp=$(/usr/bin/vm_stat 2>/dev/null | awk '/page size of/ { for (i = 1; i <= NF; i++) if ($i == "of") ps = $(i + 1) }
    /occupied by compressor/ { v = $NF; sub(/\./, "", v); c = v } END { printf "%d", c * ps / 1048576 }')
  if [ "${FLEET_LOOK_AWAY:-0}" = 1 ]; then
    a=$(fleet_swaps); sleep 2; b=$(fleet_swaps)
    case $a/$b in /*|*/|*[!0-9/]*) ;; *) [ "$b" -lt "$a" ] || comp="${comp:-0} $(( (b - a) / 2 ))" ;; esac
  fi
  printf '%s %s %s\n' "$pl" "${sw:-0 0}" "${comp:-0}"
}
fleet_swaps() { /usr/bin/vm_stat 2>/dev/null | awk '/^Swapins|^Swapouts/ { v = $NF; sub(/\./, "", v); s += v; n++ } END { if (n == 2) printf "%.0f", s }'; }

# fleet_cpu_busy IDLE LOAD1 CPUS MIN_IDLE MAX_LOAD [MEM]: prints why the Mac is too busy for a run,
# nothing when it has room. The rule of lane B's machine-gate.sh (2026-11-08, the Operations VP: free
# CPU is only an extra condition, never a replacement for the load line; at a backstop of 4 per CPU a
# lease booted at load 48 and the load went to 377): the load at most MAX_LOAD per CPU (2, 28 on 14
# cores) first, then memory not tight (MEM, fleet_mem's reading: pressure level warn or worse, the
# compressor at 14 GB, or swap 80% full with the compressor at 10 GB), then MIN_IDLE percent of the
# CPU idle. An idle share or a memory reading that could not be read (empty) does not block.
fleet_cpu_busy() {
  awk -v i="$1" -v l="$2" -v c="$3" -v mi="$4" -v ml="$5" -v m="${6:-}" 'BEGIN {
    if (c < 1) c = 1
    if (l / c > ml) { printf "load %s on %d CPUs is over %s per CPU\n", l, c, ml; exit }
    n = split(m, x, " ")
    # Nobody here: the pressure level and paging, never the size of the compressor or how full the swap file
    # is, since cold pages of idle apps sit in both for days. machine-gate.sh lets the run in and ends it by
    # the same rule (2026-12-28: a run went back after its boot at pressure level 1 with nothing paging).
    if (n == 5 && x[1] < 2 && x[5] >= 1000) { printf "memory is tight (%d pages are swapped a second)\n", x[5]; exit }
    if ((n == 5 && x[1] >= 2) || n == 4 && (x[1] >= 2 || x[4] >= 14336 || (x[3] > 0 && x[2] * 100 >= 80 * x[3] && x[4] >= 10240))) {
      printf "memory is tight (pressure level %d, swap %d/%dMB, compressor %dMB)\n", x[1], x[2], x[3], x[4]; exit }
    if (i != "" && i + 0 < mi + 0) printf "only %d%% of the CPU is idle (%.1f of %d cores), under %s%%\n", i, i * c / 100, c, mi
  }'
}

# The reasons a person's Mac sends a fleet run away busy (exit 75), in one place: a run asks them
# before it takes anything (remote-run.sh) and so does a check that waits for a Mac to be free
# (remote-run.sh --can-start, mac-free-check.sh), so the two do not disagree. 2026-12-17: a trigger
# that read only the load and memory said "a Mac can take the iOS tests now" 23 times in 12 hours,
# and the run it started was refused each time (a deploy building, the lane's queue, memory).
# A new reason goes here, never only in the run (tests/scripts/ios-fleet-test.test.ts holds it).

# fleet_held_why [HOLD_DIR]: why no run starts here at all now, nothing when none: a hold
# (~/.config/walnut/hold, or HOLD beside the lent queue; its first line says why), or the quiet
# night from 22:00 to 08:00 Pacific (night-quiet, or NIGHT-QUIET there). FLEET_TEST_PACIFIC_HOUR
# stands for the clock in tests.
fleet_held_why() {
  local hf
  for hf in "$HOME/.config/walnut/hold" ${1:+"$1/HOLD"}; do
    [ -f "$hf" ] && { echo "this Mac is on hold ($(head -1 "$hf" 2>/dev/null)); try another Mac"; return 0; }
  done
  if [ -f "$HOME/.config/walnut/night-quiet" ] || { [ -n "${1:-}" ] && [ -f "$1/NIGHT-QUIET" ]; }; then
    case ${FLEET_TEST_PACIFIC_HOUR:-$(TZ=America/Los_Angeles date +%H)} in
      22|23|00|01|02|03|04|05|06|07) echo "this Mac runs nothing from 22:00 to 08:00 Pacific; try another Mac or later" ;;
    esac
  fi
  return 0
}

# fleet_busy_why MIN_IDLE MAX_LOAD LOAD CPUS [LOAD_NOTE]: why the Mac is too busy for a run now,
# nothing when it has room: the load line, memory and free CPU (fleet_cpu_busy; LOAD is our own
# share, LOAD_NOTE how it was counted), Simulator open (a device booted now would open its
# window), a production deploy building, a call.
fleet_busy_why() {
  local why
  why=$(fleet_cpu_busy "$(fleet_idle_pct 5)" "$3" "$4" "$1" "$2" "$(fleet_mem)")
  [ -z "$why" ] || { echo "$why${5:+ ($5)}; try another Mac or later"; return 0; }
  if pgrep -x Simulator >/dev/null 2>&1; then echo "Simulator is open on this Mac; try another Mac or later"; return 0; fi
  why=$(fleet_deploy_now)
  [ -z "$why" ] || { echo "a Walnut production deploy of $why is building on this Mac; try another Mac or later"; return 0; }
  why=$(fleet_call_now)
  [ -z "$why" ] || { echo "a call is on this Mac ($why); try another Mac or later"; return 0; }
  return 0
}

# fleet_gate_why <budget|all>: the lent lane's machine gate, the one ios-native/tests/ui/machine-gate-wait.sh
# asks before each xcodebuild on that lane (WALNUT_MACHINE_GATE, from the env or
# ~/.config/walnut/machine-gate.env, else machine-gate.sh beside the lent queue), asked with the lane's
# simulator (WALNUT_MACHINE_GATE_UDID) as the run will ask it. Its exit 5 is the lane's daily budget
# spent: no wait clears that today, and a run that took the lane anyway was refused at its build
# (2026-12-18, exit 6 after the lease, while --can-start had said ready). `budget` prints only that;
# `all` (--can-start) any wait the gate says. Nothing with no lent lane or no gate. Run plain, the
# gate writes nothing (its state file only when the caller names one).
fleet_gate_why() {
  [ -n "${FLEET_LENT_LANE:-}" ] || return 0
  local env=${WALNUT_MACHINE_GATE_ENV:-$HOME/.config/walnut/machine-gate.env} gate udid out rc=0
  gate=${WALNUT_MACHINE_GATE:-}
  [ -n "$gate" ] || [ ! -f "$env" ] || gate=$(fleet_env_value "$env" WALNUT_MACHINE_GATE)
  [ -n "$gate" ] || gate=${FLEET_LENT_QUEUE:+$(dirname "$FLEET_LENT_QUEUE")/machine-gate.sh}
  [ -n "$gate" ] && [ -f "$gate" ] || return 0
  udid=${WALNUT_MACHINE_GATE_UDID:-}
  [ -n "$udid" ] || [ ! -f "$env" ] || udid=$(fleet_env_value "$env" WALNUT_MACHINE_GATE_UDID)
  # A look run asks at its own line; any other leaves it to the lease the gate reads itself.
  out=$([ "${FLEET_LOOK:-0}" != 1 ] || export GATE_LOOK=1; SIM_LANE="$FLEET_LENT_LANE" bash "$gate" ${udid:+--exclude "$udid"} 2>/dev/null </dev/null) || rc=$?
  out=$(printf '%s\n' "$out" | tail -n 1); out=${out#WAIT }
  case $rc/$1 in
    0/*) ;;
    5/*) echo "lane $FLEET_LENT_LANE's daily test budget on this Mac is spent (${out:-its machine gate said so}); try another Mac or later" ;;
    */all) echo "this Mac's machine gate for lane $FLEET_LENT_LANE says wait (${out:-exit $rc}); try another Mac or later" ;;
  esac
  return 0
}

# fleet_lock_why LOCK_DIR: "another fleet iOS run (pid N) is using this Mac's test simulator" while
# a live run holds the lock a run takes (remote-run.sh takes it itself; --can-start only asks).
fleet_lock_why() {
  local owner
  [ -d "$1" ] || return 0
  owner=$(cat "$1/pid" 2>/dev/null || true)
  case $owner in ''|*[!0-9]*|0|1) ;; *) kill -0 "$owner" 2>/dev/null && echo "another fleet iOS run (pid $owner) is using this Mac's test simulator" ;; esac
  return 0
}

# fleet_lane_may <name>: whether the lent lane's queue (fleet_lent_lane) would let <name> take the
# lane now, asked with its `peek`, which answers as its `may` would and writes nothing (`may`
# itself notes the ask, yields a stale head and starts the head's turn clock: a probe every few
# minutes through it moved other tasks' places, a review found on 2026-12-17). A queue with no
# peek is read with `show`: a free lease and nobody queued. Prints the queue's line; returns 0
# only on MAY.
fleet_lane_may() {
  local out rc=0
  out=$(SIM_LANE="$FLEET_LENT_LANE" bash "$FLEET_LENT_QUEUE" peek "$(fleet_queue_name "$1")" $([ "${FLEET_LOOK:-0}" != 1 ] || echo --look) 2>/dev/null </dev/null) || rc=$?
  case $out in
    usage:*|*$'\n'usage:*)
      out=$(SIM_LANE="$FLEET_LENT_LANE" bash "$FLEET_LENT_QUEUE" show 2>/dev/null </dev/null) || true
      case $out in
        *'lease: free'*'queue: empty'*) echo "MAY (the queue has no peek: its lease is free and nobody is queued)"; return 0 ;;
        *) printf 'the queue has no peek, and its show says: %s\n' "$(printf '%s' "$out" | tr '\n' ' ')"; return 1 ;;
      esac ;;
  esac
  out=$(printf '%s\n' "$out" | tail -n 1)
  printf '%s\n' "${out:-the queue said nothing (exit $rc)}"
  [ "$rc" = 0 ] && case $out in MAY*) return 0 ;; esac
  return 1
}
