# While a person uses Walnut, production restarts at most once per in-use gap (sourced by
# scripts/lib/deploy-queue.sh; portable to bash 3.2).
#
# Restarts must stay rare while someone uses Walnut: each one costs every open window a reconnect
# while the new server warms up for a minute or two, which makes Walnut feel slow. So while
# someone used Walnut (a click, a key or a scroll in the web console, the Mac app or the phone app) in
# the last WALNUT_DEPLOY_IN_USE_IDLE_SECS (600), a deploy that restarts waits until
# WALNUT_DEPLOY_IN_USE_GAP_SECS (1200) after the
# last restart, and the commits that land meanwhile go out together; once nobody has used it for that
# long, the shorter gap holds (DQ_AWAY_GAP). It is the least time between two restarts while anyone uses
# Walnut, what they wait for in a chat included; only a dq_urgent of a named kind is sooner. A web-only
# change swaps with no restart and does not wait for it. A commit waits for this at least DQ_USE_FLOOR
# from its own request (0) and, for the hour at the Mac below, at most DQ_USE_MAX.
# Guard: tests/scripts/deploy-in-use.test.ts.
DQ_USE_GAP="${WALNUT_DEPLOY_IN_USE_GAP_SECS:-1200}"
[[ "$DQ_USE_GAP" =~ ^[0-9]+$ ]] || DQ_USE_GAP=1200
DQ_USE_GAP=$(( 10#$DQ_USE_GAP )) # base 10 whatever the leading zeros (0900 is no octal error)
(( DQ_USE_GAP >= ${DQ_GAP:-0} )) || DQ_USE_GAP=${DQ_GAP:-0}
DQ_USE_FLOOR="${WALNUT_DEPLOY_IN_USE_FLOOR_SECS:-0}"
[[ "$DQ_USE_FLOOR" =~ ^[0-9]+$ ]] || DQ_USE_FLOOR=0
# Caps the hour at the Mac only: the runner never lets it bring a restart inside DQ_USE_GAP_ANY.
DQ_USE_MAX="${WALNUT_DEPLOY_IN_USE_MAX_SECS:-$(( DQ_USE_GAP * 2 ))}"
[[ "$DQ_USE_MAX" =~ ^[0-9]+$ ]] || DQ_USE_MAX=$(( DQ_USE_GAP * 2 ))
DQ_USE_FLOOR=$(( 10#$DQ_USE_FLOOR )); DQ_USE_MAX=$(( 10#$DQ_USE_MAX ))
(( DQ_USE_FLOOR <= DQ_USE_MAX )) || DQ_USE_FLOOR=$DQ_USE_MAX
DQ_USE_IDLE="${WALNUT_DEPLOY_IN_USE_IDLE_SECS:-600}"
[[ "$DQ_USE_IDLE" =~ ^[0-9]+$ ]] || DQ_USE_IDLE=600
# After a reading in use, how long idle readings must last before the runner believes them.
DQ_USE_SETTLE="${WALNUT_DEPLOY_IN_USE_SETTLE_SECS:-90}"
[[ "$DQ_USE_SETTLE" =~ ^[0-9]+$ ]] || DQ_USE_SETTLE=90

# While someone works at the machine production runs on (a key or the mouse in the last DQ_USE_IDLE s, in
# any app), everything that would go live waits and goes together: one deploy per WALNUT_DEPLOY_MAC_USE_GAP_SECS
# (3600), a swap of the web app too, since its build costs that person the same. 2026-12-28: 45 starts of the
# server in 10 hours, each with a build on that machine, made it lag under its user. Away for DQ_USE_IDLE: what waited goes at once, on the gaps above. Use from a phone or a
# remote page alone keeps DQ_USE_GAP, and so does a deploy that holds the fix they wait for in a chat
# (DQ_ASKED=1: dq_asked), wherever they are. A Deploy-Urgent commit of a named kind waits for none of it.
DQ_MAC_GAP="${WALNUT_DEPLOY_MAC_USE_GAP_SECS:-3600}"
[[ "$DQ_MAC_GAP" =~ ^[0-9]+$ ]] && DQ_MAC_GAP=$(( 10#$DQ_MAC_GAP )) || DQ_MAC_GAP=3600
DQ_USE_GAP_ANY=$DQ_USE_GAP; DQ_USE_MAX_ANY=$DQ_USE_MAX
# Set by the runner each round, and handed to the deploy it starts (dev-prod.sh drops it before it starts the server).
DQ_ASKED="${WALNUT_DEPLOY_ASKED:-0}"
# Seconds since the last key or mouse move on this Mac, the system's own count (it asks for no permission and
# reads no screen), else nothing. A test's own queue, data dir or reading never sees the machine's:
# WALNUT_DEPLOY_MAC_IDLE_TEST stands in (seconds, or a file holding them).
dq_mac_idle() {
  local t="${WALNUT_DEPLOY_MAC_IDLE_TEST-}"
  if [[ -n "$t" ]]; then [[ -f "$t" ]] && t="$(cat "$t" 2>/dev/null || true)"
  elif [[ -z "${WALNUT_DEPLOY_QUEUE_DIR-}${WALNUT_DEPLOY_DATA_DIR_TEST-}${WALNUT_DEPLOY_IN_USE_TEST-}" && "$(uname -s)" == Darwin ]]; then
    t="$(ioreg -c IOHIDSystem -r -d 1 2>/dev/null | awk '/"HIDIdleTime"/ && !n++ { printf "%d", $NF / 1000000000 }' || true)"
  fi
  [[ "$t" =~ ^[0-9]+$ ]] && printf '%s' "$(( 10#$t ))"
  return 0
}
# Who is at it now (DQ_USE_NOW, as dq_in_use says it, or empty) and the gap that keeps (DQ_USE_GAP,
# DQ_USE_MAX); DQ_USE_MAC=1 for someone at this Mac. Never in $( ): it sets them.
dq_use_read() {
  local idle; idle="$(dq_mac_idle)"
  DQ_USE_GAP=$DQ_USE_GAP_ANY; DQ_USE_MAX=$DQ_USE_MAX_ANY; DQ_USE_MAC=0
  if [[ -n "$idle" ]] && (( idle <= DQ_USE_IDLE && DQ_MAC_GAP > DQ_USE_GAP )); then
    # No cap from the commit's own request: the hour counts from the last deploy (a crash's start holds one gap at most).
    DQ_USE_MAC=1
    [[ "$DQ_ASKED" == 1 ]] || { DQ_USE_GAP=$DQ_MAC_GAP; DQ_USE_MAX=$(( DQ_MAC_GAP * 2 )); }
    DQ_USE_NOW="someone works at this Mac, $(( idle / 60 )) min ago"
  else DQ_USE_NOW="$(dq_in_use)"; fi
}

# "<seconds> <source>": how long ago the newest window of a person's input in Walnut ended, else
# nothing (no such window in the files). Read from production's time tracking (<data home>/time-tracking/
# <local date>.jsonl: one line per banked window of a person's attention, where a click, key or scroll
# earns a minute and the web console posts every 30 s; src/core/time-tracking/store.ts and
# web/src/utils/time-tracking.ts): the last 256 KB of today's and yesterday's file. An agent's turn
# (kind "agent") is no person's, and a folded day's lines (at midnight, each a whole day's total) are
# no window; a window counts at most 5 minutes past its start, and one ending ahead of now (the minute
# a click earns) reads 0. The server writes it, so it reads the same while production restarts.
# WALNUT_DEPLOY_IN_USE_TEST stands in for the reading in tests: "idle" (nobody), "<seconds> <source>",
# any other text (input just now), or a file holding one of those.
# The phone and a remote page also leave the time of their last call (<data home>/local/remote-use,
# src/core/remote-use.ts): the newer of the two is read, as the phone posts its windows a minute late.
# Someone dictating is at it now, though no key moves ("0 dictation": dq_moving names its marker). Before
# (2026-12-23) a dictation held the stop within DQ_STOP_MAX alone, so a restart cut one of over 3 minutes.
dq_input_age() {
  local t="${WALNUT_DEPLOY_IN_USE_TEST-}"
  if declare -F dq_is_take >/dev/null && [[ -n "$(dq_moving take)" ]]; then printf '0 dictation\n'; return 0; fi
  if [[ -n "$t" ]]; then
    [[ -f "$t" ]] && t="$(cat "$t" 2>/dev/null || true)"
    [[ -z "$t" || "$t" == idle ]] && return 0
    if [[ "$t" =~ ^[0-9]+\ [a-z]+$ ]]; then printf '%s\n' "$t"; else printf '0 test\n'; fi
    return 0
  fi
  dq_newer_age "$(dq_tracked_age)" "$(dq_remote_age)"
}
# The newer of two "<seconds> <source>" readings; either may be nothing.
dq_newer_age() {
  if [[ -z "$1" ]] || { [[ -n "$2" ]] && (( ${2%% *} < ${1%% *} )); }; then [[ -z "$2" ]] || printf '%s\n' "$2"
  else printf '%s\n' "$1"; fi
}
dq_remote_age() {
  local at="" now
  { read -r at < "$(dq_data_dir)/local/remote-use"; } 2>/dev/null || true
  [[ "$at" =~ ^[0-9]{9,11}$ ]] || return 0
  now="$(date +%s)"; (( at <= now )) || at=$now
  printf '%s remote\n' $(( now - at ))
}
dq_tracked_age() {
  local dir today yday line ts dur src at end now
  dir="$(dq_data_dir)/time-tracking"
  [[ -d "$dir" ]] || return 0
  today="$(date +%Y-%m-%d)"
  yday="$(date -v-1d +%Y-%m-%d 2>/dev/null || date -d yesterday +%Y-%m-%d 2>/dev/null || true)"
  # The newest person's window: "<ts to the second> <durationMs> <source>".
  line="$(for f in "$dir/$yday.jsonl" "$dir/$today.jsonl"; do [[ -f "$f" ]] && tail -c 262144 "$f"; done 2>/dev/null | awk '
    /"kind":"agent"/ || /"ts":"[0-9-]*T00:00:00\.000Z"/ { next }
    match($0, /"ts":"[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9]/) {
      ts = substr($0, RSTART + 6, 19)
      if (ts <= best) next
      best = ts; dur = 0; src = "web"
      if (match($0, /"durationMs":[0-9]+/)) dur = substr($0, RSTART + 13, RLENGTH - 13)
      if (match($0, /"source":"[a-z]+"/)) src = substr($0, RSTART + 10, RLENGTH - 11)
    }
    END { if (best != "") print best, dur, src }' || true)"
  [[ -n "$line" ]] || return 0
  read -r ts dur src <<< "$line"
  at="$(date -u -j -f '%Y-%m-%dT%H:%M:%S' "$ts" +%s 2>/dev/null || date -u -d "${ts}Z" +%s 2>/dev/null || true)"
  [[ "$at" =~ ^[0-9]+$ && "$dur" =~ ^[0-9]+$ ]] || return 0
  dur=$(( dur / 1000 )); (( dur <= 300 )) || dur=300
  end=$(( at + dur ))
  now="$(date +%s)"
  (( end <= now )) || end=$now
  printf '%s %s\n' $(( now - end )) "$src"
}

# Nobody had used Walnut or this Mac for DQ_USE_IDLE when production last restarted ($1): a deploy went
# out since they left, so the next one is not the first (dq_gap_pick 2).
dq_left_before() {
  local mac age now; mac="$(dq_mac_idle)"; age="$(dq_input_age)"; age="${age%% *}"
  [[ -n "$age" ]] && { [[ -z "$mac" ]] || (( age < mac )); } || age="$mac"
  now="$(date +%s)"
  (( ${1:-0} > 0 )) && { [[ -z "$age" ]] || (( now - age + DQ_USE_IDLE <= $1 )); }
}

# Where a person's input reached Walnut in the last DQ_USE_IDLE seconds, "<where>, <n> min ago", else
# nothing (dq_input_age).
dq_input_where() { if [[ "$1" == dictation ]]; then printf 'a dictation'; elif [[ "$1" == ios ]]; then printf 'input in the phone app'; elif [[ "$1" == remote ]]; then printf 'use from a phone or a remote page'; elif [[ "$1" == test ]]; then printf 'input'; else printf 'input in the web console or the Mac app'; fi; }
dq_in_use() {
  local t="${WALNUT_DEPLOY_IN_USE_TEST-}" r age src
  if [[ -n "$t" ]]; then
    [[ -f "$t" ]] && t="$(cat "$t" 2>/dev/null || true)"
    [[ -z "$t" || "$t" == idle ]] && return 0
    # A test's free text stands for the whole reading.
    [[ "$t" =~ ^[0-9]+\ [a-z]+$ ]] || { printf '%s\n' "$t"; return 0; }
  fi
  r="$(dq_input_age)"; [[ -n "$r" ]] || return 0
  read -r age src <<< "$r"
  (( age <= DQ_USE_IDLE )) || return 0
  printf '%s, %d min ago\n' "$(dq_input_where "$src")" $(( age / 60 ))
}

# The server's event loop stalls mostly in the first minutes after a restart, so a restart in the
# middle of someone's typing is felt. The cadence above stays; the stop itself waits for a pause: no input of a
# person in Walnut (dq_input_age) for WALNUT_DEPLOY_QUIET_SECS (120) after the newest window ends,
# which is that long or up to a minute more after the last key or click (each one earns a minute),
# held for WALNUT_DEPLOY_QUIET_SETTLE_SECS (90, as the runner's DQ_USE_SETTLE: a late post or a day file
# folded past 1 MB reads idle until the next post) so a reading between two posts is not taken for a pause. It waits at most WALNUT_DEPLOY_QUIET_MAX_SECS (1200) and then restarts
# anyway, saying so (a dictation may hold it longer: dq_take_holds). A Deploy-Urgent commit (WALNUT_DEPLOY_URGENT, set by the runner) and a forced
# deploy never wait. Production keeps serving the whole time. A wait that held sets DQ_QUIET_HELD=1, and
# dev-prod.sh then reads its holds before it again (a move, a freeze, a full wake: the Mac may have
# slept meanwhile). Right before the switch, dq_quiet_recheck reads the input once more and waits again
# within what is left of the cap. It adds up to that cap to a commit's wait: see DQ_USE_MAX
# for the longest wait before it. Guard: tests/scripts/deploy-in-use.test.ts.
# The defaults are 15, 180 and 35 seconds, short so that a deploy is not held up for long: a
# window reads as ending up to a minute after its last click, so 15 is about a minute of nobody there.
DQ_QUIET="${WALNUT_DEPLOY_QUIET_SECS:-15}"; [[ "$DQ_QUIET" =~ ^[0-9]+$ ]] || DQ_QUIET=15; DQ_QUIET=$(( 10#$DQ_QUIET ))
DQ_QUIET_MAX="${WALNUT_DEPLOY_QUIET_MAX_SECS:-180}"; [[ "$DQ_QUIET_MAX" =~ ^[0-9]+$ ]] || DQ_QUIET_MAX=180; DQ_QUIET_MAX=$(( 10#$DQ_QUIET_MAX ))
DQ_QUIET_SETTLE="${WALNUT_DEPLOY_QUIET_SETTLE_SECS:-35}"; [[ "$DQ_QUIET_SETTLE" =~ ^[0-9]+$ ]] || DQ_QUIET_SETTLE=35; DQ_QUIET_SETTLE=$(( 10#$DQ_QUIET_SETTLE ))
# While someone uses Walnut, a restart waits for a pause in the input until 15 minutes after the last
# restart, the three minutes above or not: open pages hear nothing for several seconds during each
# restart, so restarts must not come close together. A longer gap would delay a landed commit too much
# before it is live. An open page does not reload at a restart. Nobody using it: nothing waits here,
# and only the shorter gap applies. WALNUT_DEPLOY_QUIET_GAP_SECS (900; 0: the three minutes alone).
DQ_QUIET_GAP="${WALNUT_DEPLOY_QUIET_GAP_SECS:-900}"; [[ "$DQ_QUIET_GAP" =~ ^[0-9]+$ ]] || DQ_QUIET_GAP=900; DQ_QUIET_GAP=$(( 10#$DQ_QUIET_GAP ))
# The newest restart at or before $1, whoever made it: a deploy, an app update's planned stop, a crash.
dq_last_restart() {
  local at last=0
  for at in "$(dq_num "$(dq_dir)/last-restart")" "$(dq_last_planned_stop)" "$(dq_server_started)"; do
    if (( at > last && at <= $1 )); then last=$at; fi
  done
  printf '%s' "$last"
}
# How long the input may still hold the stop: what is left of $1 s within the cap over every wait
# (dq_stop_left, deploy-queue.sh), or the time to DQ_QUIET_GAP after the last restart, whichever is longer.
dq_quiet_left() {
  local left last now
  left="$(dq_stop_left "$1")"; now="$(date +%s)"; last="$(dq_last_restart "$now")"
  if (( last > 0 && last + DQ_QUIET_GAP - now > left )); then left=$(( last + DQ_QUIET_GAP - now )); fi
  printf '%s' "$left"
}
# A dictation holds the stop past both of those: until it ends, and DQ_QUIET more for its last words to
# land (a restart during input is most likely to cut a dictation, since nobody can pause in the
# middle of a sentence). At the longest until WALNUT_DEPLOY_TAKE_GAP_SECS (1800; 0: as typing) after the
# last restart; when that is over as this deploy first waits for one, half of it from then (a last restart
# hours ago would leave it no time at all).
DQ_TAKE_GAP="${WALNUT_DEPLOY_TAKE_GAP_SECS:-1800}"; [[ "$DQ_TAKE_GAP" =~ ^[0-9]+$ ]] || DQ_TAKE_GAP=1800; DQ_TAKE_GAP=$(( 10#$DQ_TAKE_GAP ))
# 0 while a dictation may hold the stop longer than typing. Sets DQ_TAKE_UNTIL, that wait's end. Never in $( ).
dq_take_holds() {
  local now last
  (( DQ_TAKE_GAP > 0 )) || return 1
  if [[ -n "$(dq_moving take)" ]]; then DQ_TAKE_SEEN=$SECONDS
  elif [[ -z "${DQ_TAKE_SEEN-}" ]] || (( SECONDS - DQ_TAKE_SEEN >= DQ_QUIET )); then return 1; fi
  now="$(date +%s)"; last="$(dq_last_restart "$now")"
  [[ -n "${DQ_TAKE_FIRST-}" ]] || DQ_TAKE_FIRST=$now
  DQ_TAKE_UNTIL=$(( last + DQ_TAKE_GAP ))
  (( DQ_TAKE_UNTIL > DQ_TAKE_FIRST )) || DQ_TAKE_UNTIL=$(( DQ_TAKE_FIRST + DQ_TAKE_GAP / 2 ))
  (( now < DQ_TAKE_UNTIL ))
}
dq_span() { if (( $1 >= 60 )); then printf '%d min' $(( $1 / 60 )); else printf '%d s' "$1"; fi; }
# The gap before the restart (dq_hold_gap) reads the input too in its last minute, so a pause that already
# holds as it ends is not timed again from there: with nobody at it every deploy waited 40 s more after its
# gap (2026-12-24). Kept only from readings up to 20 s ago: any other wait between them times it afresh.
dq_quiet_watch() {
  local r age; r="$(dq_input_age)"; age="${r%% *}"
  if [[ -z "$age" ]] || (( age >= DQ_QUIET )); then
    [[ -n "${DQ_QUIET_SINCE-}" ]] && (( SECONDS - ${DQ_QUIET_SEEN:-0} <= 20 )) || DQ_QUIET_SINCE=$SECONDS
  else DQ_QUIET_SINCE=""; fi
  DQ_QUIET_SEEN=$SECONDS
}
# $1: how long it may wait (default DQ_QUIET_MAX; dq_quiet_left); DQ_QUIET_WAITED adds up every wait of
# this deploy.
dq_wait_quiet() {
  local s=$SECONDS
  DQ_QUIET_TARGET="${WALNUT_DEPLOY_TARGET:-${DQ_QUIET_TARGET-}}"; unset WALNUT_DEPLOY_TARGET
  dq_wait_quiet_for "$(dq_quiet_left "${1:-$DQ_QUIET_MAX}")" "${1:+again}"
  if dq_use_back; then
    [[ -n "${1:-}" ]] || dq_use_defer
    dq_use_wait "${1:+again}"
    dq_wait_quiet_for "$(dq_quiet_left "$DQ_QUIET_MAX")" "${1:+again}"
    DQ_QUIET_HELD=1
  fi
  # A pause that came after the cap over every wait: a dictation he paused for, and the load, have it whole.
  # None came: the cap stays used up, or a dictation still running would hold the stop a second cap.
  if (( DQ_QUIET_PAUSED == 1 )) && [[ -n "${DQ_STOP_BY-}" ]] && (( DQ_STOP_BY < $(date +%s) + DQ_STOP_MAX )); then DQ_STOP_BY=$(( $(date +%s) + DQ_STOP_MAX )); fi
  DQ_QUIET_WAITED=$(( ${DQ_QUIET_WAITED:-0} + SECONDS - s ))
}
dq_wait_quiet_for() {
  local urgent="${WALNUT_DEPLOY_URGENT-}" start=$SECONDS quiet_since="" r age src held=0 poll fix max="$1" take=0
  unset WALNUT_DEPLOY_URGENT
  DQ_QUIET_HELD=0; DQ_QUIET_PAUSED=0
  if [[ -n "${DQ_QUIET_SINCE-}" ]] && (( SECONDS - ${DQ_QUIET_SEEN:-0} <= 20 )); then quiet_since=$DQ_QUIET_SINCE; fi
  DQ_QUIET_SINCE=""
  [[ -z "$urgent" ]] || DQ_QUIET_URGENT="$urgent"
  if [[ -n "$urgent" ]]; then echo "Deploy-Urgent ($urgent): the restart does not wait for a pause in the input." >&2; return 0; fi
  (( DQ_QUIET > 0 )) || return 0
  poll="${WALNUT_DEPLOY_QUIET_POLL_SECS:-10}"; [[ "$poll" =~ ^[0-9]+$ ]] && (( 10#$poll > 0 )) && poll=$(( 10#$poll )) || poll=10
  while :; do
    r="$(dq_input_age)"; age=""; src=""
    [[ -z "$r" ]] || read -r age src <<< "$r"
    if [[ -z "$age" ]] || (( age >= DQ_QUIET )); then
      [[ -n "$quiet_since" ]] || quiet_since=$SECONDS
      if (( SECONDS - quiet_since >= DQ_QUIET_SETTLE )); then
        (( held == 0 )) || { DQ_QUIET_PAUSED=1; dq_hold_clear; echo "Nobody has typed or clicked in Walnut for $(dq_span "$DQ_QUIET"): the restart goes on, after $(( SECONDS - start )) s." >&2; }
        return 0
      fi
    else
      quiet_since=""
      if (( held == 0 && max > 0 )); then
        held=1; DQ_QUIET_HELD=1
        echo "Someone is using Walnut ($(dq_input_where "$src"), ${age} s ago): the restart waits for a pause of $(dq_span "$DQ_QUIET") in the input, $(dq_span "$max") at most; the running server keeps serving." >&2
        dq_hold_set "for a pause in the input: someone is typing, clicking or dictating in Walnut, and the restart goes once nobody has for $(dq_span "$DQ_QUIET"), $(dq_span "$max") at most; the running server keeps serving"
      fi
    fi
    # An urgent commit that landed since this build began: the queue builds again with it at once (exit 76,
    # as dq_hold_in_use), or, right before the switch, this restart waits no more.
    if (( held == 1 )) && [[ -n "${DQ_QUIET_TARGET-}" ]] && fix="$(dq_urgent "$DQ_QUIET_TARGET" HEAD)" && [[ -n "$fix" ]] && ! { [[ -n "${2-}" ]] && dq_asked "$fix"; }; then
      dq_hold_clear
      if [[ -n "${2-}" ]]; then echo "An urgent commit waits (${fix}): the restart goes now." >&2; return 0; fi
      echo "Deploy deferred: an urgent commit landed while the restart waited for a pause (${fix}); the queue builds again with it now." >&2
      exit 76
    fi
    if (( SECONDS - start >= max )) && dq_take_holds; then
      if (( take == 0 )); then
        take=1; held=1; DQ_QUIET_HELD=1
        echo "A dictation is running: the restart waits for it to end, until $(dq_clock "$DQ_TAKE_UNTIL") at the latest; the running server keeps serving." >&2
        dq_hold_set "for a dictation to end, until $(dq_utc "$DQ_TAKE_UNTIL") at the latest; the running server keeps serving"
      fi
    elif (( SECONDS - start >= max )); then
      dq_hold_clear
      if (( take == 1 )); then
        if [[ -n "$(dq_moving take)" ]]; then echo "The dictation still runs after $(dq_span "$(( SECONDS - start ))"), as long as one may hold a restart: it goes now." >&2
        else echo "The dictation ended: the restart goes on, after $(dq_span "$(( SECONDS - start ))")." >&2; fi
        return 0
      fi
      echo "No pause of $(dq_span "$DQ_QUIET") in the input came in $(dq_span "$max") of waiting: the restart goes now." >&2
      return 0
    fi
    sleep "$poll"
  done
}

# Right before the stop (dev-prod.sh, after the publish and the sweeps that follow dq_wait_quiet):
# someone who came back to Walnut since the wait let the restart go holds it again, within what is
# left of DQ_QUIET_MAX: input can resume between the end of the wait and the switch, and a request
# sent then is slow while the new server warms up. Sets DQ_QUIET_HELD as dq_wait_quiet does.
# dq_quiet_seen: someone's input is younger than DQ_QUIET, on a deploy that waits for one (not
# urgent); DQ_QUIET_BACK holds "<age> <source>". dq_quiet_back: and dq_quiet_recheck would wait for
# it, so dev-prod.sh first puts the CLI's dist back on the build the running server serves.
dq_quiet_seen() {
  local r age src
  DQ_QUIET_BACK=""
  [[ -z "${DQ_QUIET_URGENT-}" ]] || return 1
  (( DQ_QUIET > 0 )) || return 1
  r="$(dq_input_age)"; [[ -n "$r" ]] || return 1
  read -r age src <<< "$r"
  [[ "$age" =~ ^[0-9]+$ ]] && (( age < DQ_QUIET )) || return 1
  DQ_QUIET_BACK="$age $src"
}
dq_quiet_back() { dq_use_back || { dq_quiet_seen && { (( $(dq_quiet_left "$(( DQ_QUIET_MAX - ${DQ_QUIET_WAITED:-0} ))") > 0 )) || dq_take_holds; }; }; }
dq_quiet_recheck() {
  local age src left
  DQ_QUIET_HELD=0
  if dq_use_back; then dq_use_wait again; dq_wait_quiet "$DQ_QUIET_MAX"; DQ_QUIET_HELD=1; return 0; fi
  dq_quiet_seen || return 0
  read -r age src <<< "$DQ_QUIET_BACK"
  left="$(dq_quiet_left "$(( DQ_QUIET_MAX - ${DQ_QUIET_WAITED:-0} ))")"
  if (( left <= 0 )) && ! dq_take_holds; then
    echo "Someone is using Walnut again ($(dq_input_where "$src"), ${age} s ago), but the restart has waited as long as it may already: it goes now." >&2
    return 0
  fi
  if (( left <= 0 )); then left=0
  else echo "Someone came back to Walnut ($(dq_input_where "$src"), ${age} s ago) just before the restart: it waits for a pause again, $(dq_span "$left") at most." >&2; fi
  dq_wait_quiet "$left"
}

# "<short commit> <why>" of the first commit in $1..$2 whose Deploy-Urgent trailer counts now, else nothing.
# The lander writes the kind, and each believes its own bug urgent (a wrong card was called broken), so what a kind
# lets through is decided from records, never from its words:
# - "broken: <why>" waits for nothing, and only while production does not answer or has just crashed (dq_down). One that answers can be
#   used: the fix goes with the batch, or as asked.
# - "data: <why>" (words or data are being lost) and "security: <why>" wait for nothing once per DQ_URGENT_GAP
#   ($q/last-urgent, the last restart one of them let through); the next in that time ("again: <kind>: <why>") waits as asked does.
# - "asked <message id>" (the user waits for it in a chat) waits for DQ_USE_GAP while they use Walnut and for a
#   pause in what they type.
# Any other why is no kind and goes with the batch.
# One message lets one deploy through: a commit asked by a message that production ($1) already holds a commit for
# goes with the batch, as any follow-up does, and so does one that names no message (else each commit of one message would restart it).
DQ_ASKED_BACK=600
DQ_URGENT_GAP="${WALNUT_DEPLOY_URGENT_GAP_SECS:-3600}"
[[ "$DQ_URGENT_GAP" =~ ^[0-9]+$ ]] && DQ_URGENT_GAP=$(( 10#$DQ_URGENT_GAP )) || DQ_URGENT_GAP=3600
# Production answers nothing, three times in a row (one missed answer is a busy moment), or its server started in the
# last 15 minutes with no planned stop before it: one that crashes and comes back answers most looks.
dq_down() {
  local i at now; now="$(date +%s)"; at="$(dq_server_started)"
  if (( at > 0 && now - at < 900 && at > $(dq_last_planned_stop) + 300 )); then return 0; fi
  for i in 1 2 3; do
    [[ -z "$(curl -H 'x-walnut-caller: script:deploy' -s -m 5 "$(dq_config_url)" 2>/dev/null || true)" ]] || return 1
    (( i == 3 )) || sleep "${WALNUT_DEPLOY_DOWN_POLL_SECS:-2}"
  done
}
dq_urgent() {
  [[ -n "${1:-}" && -n "${2:-}" ]] || return 0
  local t='%x1F%(trailers:key=Deploy-Urgent,valueonly,separator=%x1F)' down=0 again=0 at
  if [[ -n "$(git -C "$SERVE_ROOT" log --format='%(trailers:key=Deploy-Urgent,valueonly)' "$1..$2" 2>/dev/null | grep -E '^broken:' || true)" ]] && dq_down; then down=1; fi
  at="$(dq_num "$(dq_dir)/last-urgent")"; (( at + DQ_URGENT_GAP <= $(date +%s) )) || again=1
  { git -C "$SERVE_ROOT" log -n "$DQ_ASKED_BACK" --format="served$t" "$1"; git -C "$SERVE_ROOT" log --format="%h$t" "$1..$2"; } 2>/dev/null \
    | awk -F "$(printf '\037')" -v down="$down" -v again="$again" '{ for (i = 2; i <= NF; i++) {
        split($i, w, " ")
        if (w[1] == "") continue
        if ($1 == "served") { if (w[1] == "asked") had[w[2]] = 1; continue }
        if (w[2] != "" && (w[1] == "broken:" ? down : w[1] ~ /^(data|security):$/ && !again)) { print $1 " " $i; f = 1; exit }
        if (w[2] != "" && w[1] ~ /^(data|security):$/ && !a) a = $1 " again: " $i
        if (w[1] == "asked" && w[2] != "" && !(w[2] in had) && !a) a = $1 " " $i
      } } END { if (!f && a) print a }' || true
}
# $1, as dq_urgent says it, waits for the least gap in use: a fix the user waits for in a chat, or the second data or
# security fix in DQ_URGENT_GAP. A restart that lacks it does not hurry for it.
dq_asked() { [[ "${1#* }" == asked || "${1#* }" == asked\ * || "${1#* }" == again:* ]]; }

# Right before the stop (dev-prod.sh), for a build the runner began while nobody used Walnut
# (WALNUT_DEPLOY_IN_USE_UNTIL, the in-use gap's end): someone who began using it since defers the
# restart with exit 76, production keeps serving, and the runner builds again, with the newest commit
# then, once nobody has used it for DQ_USE_IDLE or the in-use gap is over. The setting never reaches
# the server dev-prod.sh starts. With DQ_USE_KEEP or less of the gap left the ready build waits for its
# end instead: a new one, about 5 minutes, would only go later (2026-12-24, when the gap of an idle
# Walnut became half of this one). Read again after the wait for a pause and right before the switch
# (dq_wait_quiet, dq_quiet_recheck): who comes back during those has the whole gap too.
DQ_USE_KEEP="${WALNUT_DEPLOY_IN_USE_KEEP_SECS:-300}"
[[ "$DQ_USE_KEEP" =~ ^[0-9]+$ ]] && DQ_USE_KEEP=$(( 10#$DQ_USE_KEEP )) || DQ_USE_KEEP=300
# 0 while someone uses Walnut (DQ_USE_WHO) before DQ_USE_UNTIL, the in-use gap's end for a build begun
# with nobody there (0: no such build). A start of the server since moves that end (dq_last_start).
dq_use_back() {
  local now last
  (( ${DQ_USE_UNTIL:-0} > 0 )) || return 1
  dq_gap_pick 0   # a crash's restart counts for the whole gap (dq_last_start), not the shorter one
  dq_use_read
  now="$(date +%s)"; last="$(dq_last_start "$now")"
  (( ${DQ_USE_FROM:-0} <= last )) || last=$DQ_USE_FROM   # the restart the runner counted from
  (( last == 0 || last + DQ_USE_GAP <= DQ_USE_UNTIL )) || DQ_USE_UNTIL=$(( last + DQ_USE_GAP ))
  (( DQ_USE_UNTIL > now )) || return 1
  DQ_USE_WHO="$DQ_USE_NOW"
  [[ -n "$DQ_USE_WHO" ]]
}
# Waits that end out. $1 = again: right before the switch, where an urgent commit lets this restart go
# at once (before it, the queue builds again with that commit: exit 76).
dq_use_wait() {
  local start=$SECONDS target="${WALNUT_DEPLOY_TARGET:-${DQ_QUIET_TARGET-}}" fix poll="${WALNUT_DEPLOY_GAP_POLL_SECS:-5}"
  [[ "$poll" =~ ^[0-9]+$ ]] && (( 10#$poll > 0 )) || poll=5
  DQ_USE_HELD=1
  echo "Walnut came into use while it built ($DQ_USE_WHO): the restart waits until $(dq_clock "$DQ_USE_UNTIL"), $(( DQ_USE_GAP / 60 )) min after the last one; the running server keeps serving." >&2
  dq_hold_set "for the gap of a Walnut in use to end at $(dq_utc "$DQ_USE_UNTIL") (at most one restart per $(( DQ_USE_GAP / 60 )) min while Walnut is in use)"
  while (( SECONDS - start < DQ_USE_GAP )) && dq_use_back; do
    if [[ -n "$target" ]] && fix="$(dq_urgent "$target" HEAD)" && [[ -n "$fix" ]] && ! { [[ -n "${1-}" ]] && dq_asked "$fix"; }; then
      dq_hold_clear
      if [[ -n "${1-}" ]]; then DQ_USE_UNTIL=0; echo "An urgent commit waits (${fix}): the restart goes now." >&2; return 0; fi
      echo "Deploy deferred: an urgent commit landed while the restart waited for the gap (${fix}); the queue builds again with it now." >&2
      exit 76
    fi
    sleep "$poll"
  done
  dq_hold_clear; dq_stop_clock
}
dq_hold_in_use() {
  DQ_USE_UNTIL="${WALNUT_DEPLOY_IN_USE_UNTIL:-0}"; DQ_USE_HELD=0
  DQ_USE_FROM="${WALNUT_DEPLOY_LAST_RESTART:-0}"; [[ "$DQ_USE_FROM" =~ ^[0-9]+$ ]] || DQ_USE_FROM=0
  unset WALNUT_DEPLOY_IN_USE_UNTIL WALNUT_DEPLOY_LAST_RESTART
  [[ "$DQ_USE_UNTIL" =~ ^[0-9]+$ ]] || DQ_USE_UNTIL=0
  dq_use_back || return 0
  dq_use_defer; dq_use_wait
}
# More than DQ_USE_KEEP of the gap left: the restart is off (exit 76), so the runner is free for what lands.
dq_use_defer() {
  (( DQ_USE_UNTIL - $(date +%s) > DQ_USE_KEEP )) || return 0
  echo "Deploy deferred: Walnut came into use while it built ($DQ_USE_WHO). While it is in use production restarts at most once per $(( DQ_USE_GAP / 60 )) min, so it keeps serving; the queue builds again, with the newest commit then, once nobody has used it for $(( DQ_USE_IDLE / 60 )) min, at $(dq_clock "$DQ_USE_UNTIL") at the latest." >&2
  exit 76
}
