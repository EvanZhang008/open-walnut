#!/bin/bash
# disk-floor.sh: the one way the repo's scripts run a recording or a test that writes a lot to the
# disk of a machine people work on (an Instruments trace, a simulator video, a Maestro flow, an
# xcodebuild build or test). It refuses to start when the disk has too little room, watches the
# disk while the command runs, and stops the command once the disk falls under a floor, saying why.
#
#   disk-floor.sh [--need-gb N] [--label TEXT] [--path DIR] -- CMD ARGS...
#   disk-floor.sh --check [--need-gb N] [--label TEXT] [--path DIR]
#   disk-floor.sh --stop-check [--label TEXT] [--path DIR]
#   disk-floor.sh --hold --need-gb N --pid PID [--label TEXT] [--path DIR]
#
# Why: on 2026-12-18 one `xctrace record --all-processes` of a simulator wrote 19.6 GiB in about
# 15 minutes and took a Mac from 45 GiB free to 3.4 GiB, under the 5 GiB at which the Walnut server stops
# writing on a nearly full disk (src/core/disk-watermark.ts). Nothing watched the disk while it recorded.
#
# Memory too: that recorder held 33 to 50 GB at 08:17 to 08:19Z (the load watchdog's top
# MEM), macOS's own memory pressure went to warn and swap grew 2.9 to 8.8 GB in seven minutes. A run
# whose own process group holds DISK_FLOOR_MEM_GB (default a quarter of the machine's memory; 0
# turns the memory floor off) while macOS reports memory pressure warn or critical
# (kern.memorystatus_vm_pressure_level 2 or 4) for DISK_FLOOR_MEM_HOLD_S (20) seconds is stopped
# the same way, with DISK_FLOOR_MEM_GRACE_S (60) before its SIGTERM (a big recorder saves slowly
# under pressure): the machine pages for it. What the group holds: resident pages from ps first (it
# counts shared and clean mapped pages, so it reads high), confirmed by top's MEM (the footprint)
# when the hold begins and when it ends. A pressure that is not the run's (its group small) stops
# nothing. No reading (Linux): no memory floor. Processes outside the group (a browser Playwright
# starts detached, apps under the simulator's launchd) are not counted.
#
# Floors, in GiB (whole numbers, from the environment):
#   DISK_FLOOR_STOP_GB  (11) while the command runs: under it, the command is stopped. The Walnut
#                       server warns of a full disk at 10 GiB and stops writing under 5 GiB.
#   DISK_FLOOR_START_GB (13) to start, plus --need-gb (what this run itself may write).
# A machine may set a line of its own for both, in one file every test and recording on it reads:
# ~/.config/walnut/disk-floor.env (WALNUT_DISK_FLOOR_ENV names another), with lines
# DISK_FLOOR_START_GB=N and DISK_FLOOR_STOP_GB=N. Order: the environment, that file, the default.
# It is read, never sourced; a line that is no whole number is as if it were not there.
# The defaults are the same floors as the maintainer's Mac run queue has without that file, and
# as src/core/disk-reserve.ts, which Walnut's own heavy temporary writers go through (a restore
# drill, a test server on a copy of the data dir).
# The ledger (shared with src/core/disk-reserve.ts): a run writes one line, its pid and its
# --need-gb, into WALNUT_DISK_RESERVE_DIR (default ~/.local/state/walnut-disk-floor) while it runs,
# and a start counts what the other running writers on the same volume reserved and have not
# written yet (their need minus what the disk lost since they started) as taken. A line whose
# process is gone is skipped and removed.
# The free space is read where --path (default DISK_FLOOR_PATH, else TMPDIR) is: pass the run's
# output directory when it may sit on another volume.
# The stop: one SIGINT to the command's own process group (a recorder saves what it has; Playwright
# and xcodebuild tear down), SIGTERM DISK_FLOOR_GRACE_S (20) seconds later, SIGKILL 10 s after
# that; what the command leaves running in its group when it ends gets SIGTERM, then SIGKILL. A
# refusal or a stop exits 75 with one line on stderr, `disk-floor: ...` (and that line in
# DISK_FLOOR_REASON_FILE when it is set); otherwise the command's own exit status (127: no such
# command). A SIGINT, SIGTERM or SIGHUP to this script goes on to the command's group, with the
# same escalation, and this script then ends by that signal. Only a SIGKILL of this script leaves
# the command unwatched.
# --check only answers: 0 room to start, 75 no room (the reason on stderr). --stop-check answers
# for a run already going that watches itself (a recorder in a script's own process,
# scripts/lib/disk-floor.mjs): 0 it may go on, 75 it must stop (the reason on stderr).
# --hold refuses nothing: it writes a ledger line for PID (a writer that must not be held back, a
# deploy) so other writers count its need; the line goes once PID is gone. Exit 0 always.
# GITHUB_ACTIONS=true (a CI runner nobody works on) runs the command as it is, unwatched.
# DISK_FLOOR_FREE_MIB_FILE: a test's stand-in for the disk (a file holding the free MiB);
# DISK_FLOOR_PRESSURE_FILE and DISK_FLOOR_GROUP_MIB_FILE: for the pressure level and what the group
# holds (MiB); DISK_FLOOR_MEM_MIB: the memory floor in MiB, over DISK_FLOOR_MEM_GB (a test's small floor).
# Ratchet: tests/scripts/disk-floor-ratchet.test.ts (every recording or heavy test in the repo's
# scripts runs through this file).
set -u
# Started as a background job (`disk-floor.sh ... &`), bash ignores SIGINT for this script and it
# could neither trap nor pass it on (a signal ignored at entry stays ignored): start again with
# SIGINT and SIGQUIT at their defaults, once.
if [ -z "${_DISK_FLOOR_REEXEC:-}" ] && command -v perl >/dev/null 2>&1; then
  _DISK_FLOOR_REEXEC=1 exec perl -e '$SIG{INT} = $SIG{QUIT} = "DEFAULT"; exec { $ARGV[0] } @ARGV; exit 127' /bin/bash "$0" "$@"
fi
unset _DISK_FLOOR_REEXEC

usage="usage: disk-floor.sh [--need-gb N] [--label TEXT] [--path DIR] -- CMD ARGS..."
need=0; label=; dir=${DISK_FLOOR_PATH:-${TMPDIR:-/tmp}}; check=; hold_pid=
while [ $# -gt 0 ]; do
  case $1 in
    --need-gb|--label|--path) [ $# -ge 2 ] || { echo "disk-floor: $1 needs a value ($usage)" >&2; exit 64; }
      case $1 in --need-gb) need=$2 ;; --label) label=$2 ;; --path) dir=$2 ;; esac; shift 2 ;;
    --check) check=1; shift ;;
    --hold) check=hold; shift ;;
    --pid) [ $# -ge 2 ] || { echo "disk-floor: $1 needs a value ($usage)" >&2; exit 64; }; hold_pid=$2; shift 2 ;;
    --stop-check) check=stop; shift ;;
    --) shift; break ;;
    *) echo "disk-floor: unknown option $1 ($usage)" >&2; exit 64 ;;
  esac
done
int() { case $1 in ''|*[!0-9]*) echo "$2" ;; *) echo "$1" ;; esac; }
need=$(int "$need" 0)
line() { sed -n "s/^$1=\([0-9][0-9]*\)[[:space:]]*\$/\1/p" "${WALNUT_DISK_FLOOR_ENV:-${HOME:-}/.config/walnut/disk-floor.env}" 2>/dev/null | tail -1; }
stop_gb=$(int "${DISK_FLOOR_STOP_GB:-}" "$(int "$(line DISK_FLOOR_STOP_GB)" 11)")
start_gb=$(( $(int "${DISK_FLOOR_START_GB:-}" "$(int "$(line DISK_FLOOR_START_GB)" 13)") + need ))
grace=$(int "${DISK_FLOOR_GRACE_S:-}" 20)
join_s=$(int "${DISK_FLOOR_GUARD_JOIN_S:-}" 30)
phys_mib=$(( $(int "$(sysctl -n hw.memsize 2>/dev/null)" 0) / 1048576 ))
mem_mib=$(( $(int "${DISK_FLOOR_MEM_GB:-}" $(( phys_mib / 4096 ))) * 1024 ))
[ -z "${DISK_FLOOR_MEM_MIB:-}" ] || mem_mib=$(int "$DISK_FLOOR_MEM_MIB" "$mem_mib")
mem_hold=$(int "${DISK_FLOOR_MEM_HOLD_S:-}" 20)
mem_grace=$(int "${DISK_FLOOR_MEM_GRACE_S:-}" 60)
poll=${DISK_FLOOR_POLL_S:-2}; case $poll in ''|*[!0-9.]*|*.*.*|.) poll=2 ;; esac
[ -n "$check" ] || [ $# -gt 0 ] || { echo "disk-floor: no command after -- ($usage)" >&2; exit 64; }
[ -n "$label" ] || label=${1:-a run}
[ -d "$dir" ] || dir=/

free_mib() {
  if [ -n "${DISK_FLOOR_FREE_MIB_FILE:-}" ]; then cat "$DISK_FLOOR_FREE_MIB_FILE" 2>/dev/null
  else df -Pk "$dir" 2>/dev/null | awk 'NR == 2 { print int($4 / 1024) }'; fi
}
# macOS's memory pressure: 1 normal, 2 warn, 4 critical (empty: no reading).
pressure() {
  if [ -n "${DISK_FLOOR_PRESSURE_FILE:-}" ]; then cat "$DISK_FLOOR_PRESSURE_FILE" 2>/dev/null
  else sysctl -n kern.memorystatus_vm_pressure_level 2>/dev/null; fi
}
# What the command's process group holds, in MiB: `ps` resident pages (cheap, reads high), or with
# `exact` top's MEM, the footprint (about 0.6 s; ps's number when top gives none).
group_mib() {
  if [ -n "${DISK_FLOOR_GROUP_MIB_FILE:-}" ]; then cat "$DISK_FLOOR_GROUP_MIB_FILE" 2>/dev/null; return; fi
  local r t
  r=$(ps -A -o pgid= -o rss= 2>/dev/null | awk -v g="$pid" '$1 == g { k += $2 } END { print int(k / 1024) }')
  if [ "${1:-}" = exact ]; then
    t=$(top -l 1 -stats pgrp,mem 2>/dev/null | awk -v g="$pid" '
      $1 == g { v = $2; sub(/[+-]+$/, "", v); u = substr(v, length(v)); sub(/[KMGB]$/, "", v)
        if (u == "G") v *= 1024; else if (u == "K") v /= 1024; else if (u == "B") v /= 1048576
        k += v; n++ }
      END { if (n) print int(k) }')
    [ -z "$t" ] || r=$t
  fi
  echo "$r"
}
res_dir=${WALNUT_DISK_RESERVE_DIR:-${HOME:-/tmp}/.local/state/walnut-disk-floor}
res_file=
vol_id() { stat -c %d "$1" 2>/dev/null || stat -f %d "$1" 2>/dev/null || echo 0; }  # GNU first: its -f is the file system
# Process $1 still is the writer of a line written at epoch $2: it runs (another user's process
# answers kill -0 with EPERM, so ps decides), and it did not start after the line (a pid reused).
proc_holds() {
  local s t
  kill -0 "$1" 2>/dev/null || ps -p "$1" >/dev/null 2>&1 || return 1
  s=$(LC_ALL=C ps -o lstart= -p "$1" 2>/dev/null | tr -s ' ' | sed 's/^ //; s/ $//')
  [ -n "$s" ] || return 0
  t=$(LC_ALL=C date -d "$s" +%s 2>/dev/null || LC_ALL=C date -j -f '%a %b %e %T %Y' "$s" +%s 2>/dev/null) || return 0
  num "$t" || return 0
  [ "$t" -le $(( $2 + 60 )) ]
}
# The ledger's lock, a folder (as src/core/disk-reserve.ts takes it): held over the read of the
# others' lines and the write of this run's, so two runs that start together do not both see the
# room the other is about to take. One left for a minute is a killed run's; a lock not had within
# about 3 s is not waited for.
lock_held=
ledger_lock() {
  local i=0
  mkdir -p "$res_dir" 2>/dev/null || return 0
  while [ $i -lt 60 ]; do
    if mkdir "$res_dir/.lock" 2>/dev/null; then lock_held=1; return 0; fi
    if [ -n "$(find "$res_dir/.lock" -maxdepth 0 -mmin +1 2>/dev/null)" ]; then rm -rf "$res_dir/.lock"; continue; fi
    sleep 0.05; i=$((i + 1))
  done
}
ledger_unlock() { [ -z "$lock_held" ] || rmdir "$res_dir/.lock" 2>/dev/null; lock_held=; }
# What the other running writers on this volume have yet to write, into held (MiB; $1 = free MiB
# now), and their labels into held_by.
held=0 held_by=
held_mib() {
  local f p need start dev at label o lost n=0 me= now=; held=0; held_by=
  for f in "$res_dir"/*.res; do
    [ -f "$f" ] || continue
    [ -n "$now" ] || { me=$(vol_id "$dir"); now=$(date +%s); }
    p= need= start= dev= at= label=
    IFS=$'\t' read -r p need start dev at label < "$f" 2>/dev/null || [ -n "$p" ] || continue
    num "$p" && num "$need" && num "$start" && num "${at:-x}" || continue
    if ! proc_holds "$p" $(( at / 1000 )) || [ $(( now - at / 1000 )) -gt 86400 ]; then rm -f "$f"; continue; fi
    [ "$me" = 0 ] || [ "${dev:-0}" = 0 ] || [ "$dev" = "$me" ] || continue
    lost=$(( start / 1048576 - $1 )); [ "$lost" -gt 0 ] || lost=0
    o=$(( need / 1048576 - lost ))
    [ "$o" -gt 0 ] || continue
    n=$((n + o)); held_by="${held_by:+$held_by, }$label"
  done
  held=$n
}
gib() { echo "$(( $1 / 1024 )).$(( ($1 % 1024) * 10 / 1024 ))"; }
say() {
  echo "disk-floor: $*" >&2
  [ -z "${DISK_FLOOR_REASON_FILE:-}" ] || echo "disk-floor: $*" > "$DISK_FLOOR_REASON_FILE" 2>/dev/null || true
}
num() { case $1 in ''|*[!0-9]*) return 1 ;; esac; }

if [ "${GITHUB_ACTIONS:-}" = true ]; then [ -n "$check" ] && exit 0; exec "$@"; fi

# One ledger line, its fields tab-separated: pid, need and free at its start in bytes, volume, ms, label.
res_line() { # $1 = pid, $2 = free MiB at the start
  local start0=0; num "${2:-}" && start0=$(( $2 * 1048576 ))
  printf '%s\t%s\t%s\t%s\t%s\t%s\n' "$1" $((need * 1073741824)) "$start0" "$(vol_id "$dir")" "$(date +%s)000" "$(printf '%s' "$label" | tr '\t\n' '  ')"
}

f=$(free_mib); warned=
if [ "$check" = hold ]; then
  num "$hold_pid" && [ "$hold_pid" -gt 1 ] && [ "$need" -gt 0 ] || exit 0
  mkdir -p "$res_dir" 2>/dev/null && res_line "$hold_pid" "$f" > "$res_dir/$hold_pid.$RANDOM$RANDOM.res" 2>/dev/null
  exit 0
fi
if [ "$check" = stop ]; then
  num "$f" || exit 0
  [ "$f" -lt $((stop_gb * 1024)) ] || exit 0
  say "$label must stop: the disk fell to $(gib "$f") GiB free while it ran, under the $stop_gb GiB floor a run keeps; free space and run it again"
  exit 75
fi
if ! num "$f"; then
  # No reading (no df): nothing is refused on a guess, and the watch below keeps trying.
  echo "disk-floor: warning: cannot read the free space of $dir; $label runs with no disk floor until a reading comes" >&2; warned=1
else
  [ -n "$check" ] || [ "$need" -le 0 ] || ledger_lock
  held_mib "$f"
  if [ $((f - held)) -lt $((start_gb * 1024)) ]; then
    ledger_unlock
    if [ "$held" -gt 0 ]; then
      say "$label did not start: this disk has $(gib "$f") GiB free, and the runs still writing ($held_by) hold $(gib "$held") GiB of it for what they have yet to write, which leaves $(gib $((f - held))) GiB, under the $start_gb GiB it needs to start ($((start_gb - need)) GiB floor and $need GiB for this run); run it again once they end, or free space"
    else
      say "$label did not start: this disk has $(gib "$f") GiB free, under the $start_gb GiB it needs to start ($((start_gb - need)) GiB floor and $need GiB for this run); free space and run it again"
    fi
    exit 75
  fi
fi
[ -z "$check" ] || exit 0
# This run's line in the ledger, for as long as this script runs (the EXIT trap and the end remove it).
if [ "$need" -gt 0 ] && mkdir -p "$res_dir" 2>/dev/null; then
  res_file="$res_dir/$$.$RANDOM$RANDOM.res"
  res_line $$ "$f" > "$res_file" 2>/dev/null || res_file=
fi
ledger_unlock

pid= reaped= guard=
# The group once it exists, else the pid itself (before perl's setpgrp has run there is no group
# of that id), and never a pid already reaped (it may be another process by now). Never 0 or 1:
# kill -1 is every process.
sig() {
  case $pid in ''|*[!0-9]*|0|1) return ;; esac
  if kill -0 -- "-$pid" 2>/dev/null; then kill "-$1" -- "-$pid" 2>/dev/null
  elif [ -z "$reaped" ]; then kill "-$1" "$pid" 2>/dev/null; fi
}
got=   # the signal this script was sent (INT, TERM, HUP), passed on to the command
# One SIGINT goes on (a second one makes many recorders abort their save): a second is a SIGTERM.
trap 'if [ "$got" = INT ]; then got=TERM; sig TERM; term_at=$SECONDS; else got=INT; sig INT; fi' INT
trap 'got=TERM; sig TERM; term_at=$SECONDS' TERM
trap 'got=HUP; sig TERM; term_at=$SECONDS' HUP
# A run of this script that ends any other way takes the command's group with it.
trap 'sig TERM; [ -z "$res_file" ] || rm -f "$res_file"' EXIT

# The command in a process group of its own, so a stop reaches every process under it. Its stdin
# stays the caller's (bash gives a background command /dev/null unless stdin is named), and SIGINT
# and SIGQUIT are its defaults again (bash ignores both for a background command, and a signal
# ignored at exec stays ignored: a recorder would never hear the SIGINT that makes it save).
# It runs only once its group's guard (below) is in that group, which says so with SIGUSR1: on a
# loaded machine the guard joined up to 98 ms after the command had started (2026-12-22), and a
# SIGKILL of the caller's whole group in between took the guard with it and left the command
# running unwatched. Until then it waits, and leaves if this script is gone (checked again right
# before its exec). A SIGUSR1 the caller
# ignored stays ignored for the command.
# exec { } runs one argument as a program, never through a shell.
run='my $floor = shift; my $usr1 = $SIG{USR1}; my $go; $SIG{USR1} = sub { $go = 1 };
  $SIG{INT} = $SIG{QUIT} = "DEFAULT";
  setpgrp(0, 0) or do { print STDERR "disk-floor: cannot give $ARGV[0] a process group of its own: $!\n"; exit 127 };
  until ($go) { exit 0 if getppid() != $floor; select(undef, undef, undef, 0.1) }
  exit 0 if getppid() != $floor;
  $SIG{USR1} = "IGNORE" if ($usr1 || "") eq "IGNORE";
  exec { $ARGV[0] } @ARGV or do { print STDERR "disk-floor: cannot run $ARGV[0]: $!\n"; exit 127 }'
if { true <&0; } 2>/dev/null; then perl -e "$run" $$ "$@" 0<&0 &
else perl -e "$run" $$ "$@" < /dev/null &   # no stdin at all
fi
pid=$!
# Its group's guard: a process in the command's own group that ends the group with SIGKILL the
# moment this script is gone without having ended it (a SIGKILL of this script, or of the caller's
# whole group, as a host's stop sends 3 s after its SIGTERM: the command, in a group of its own,
# would run on unwatched). It joins the group once the command has made it, then lets the command
# run; it gives up only once the command or this script is gone, and this script stops the command
# when the guard is not in its group within DISK_FLOOR_GUARD_JOIN_S (30) seconds. It ignores the
# stops sent to the group and leaves once the command ends. DISK_FLOOR_GUARD_HOLD_FILE (a test's):
# before it joins, the guard writes the group's id and its own pid there and waits while this
# script runs.
perl -e '
  my ($g, $floor) = @ARGV; $SIG{INT} = $SIG{TERM} = $SIG{HUP} = "IGNORE";
  if (my $h = $ENV{DISK_FLOOR_GUARD_HOLD_FILE}) {
    if (open(my $f, ">", $h)) { print $f "$g $$\n"; close $f }
    select(undef, undef, undef, 0.05) while getppid() == $floor && kill(0, $g);
  }
  until (setpgrp(0, $g)) { exit 0 if !kill(0, $g) || getppid() != $floor; select(undef, undef, undef, 0.02) }
  if (getppid() != $floor) { kill("KILL", -$g); exit 0 }
  kill("USR1", $g);
  while (kill(0, $g)) {
    if (!kill(0, $floor) || getppid() != $floor) { kill("KILL", -$g); exit 0 }
    select(undef, undef, undef, 0.2);
  }' "$pid" $$ < /dev/null > /dev/null 2>&1 &
guard=$!

stopped= stop_at= term_at= tick=0 tight_since= joined= started=$SECONDS
# A short command ends this script at once: its end is seen every 0.2 s, the disk read every poll.
ticks=$(awk -v p="$poll" 'BEGIN { t = int(p / 0.2 + 0.5); print (t < 1 ? 1 : t) }')
while kill -0 "$pid" 2>/dev/null; do
  tick=$((tick + 1))
  # The guard's join, once seen (the command runs only after it).
  [ -n "$joined" ] || [ "$(ps -o pgid= -p "$guard" 2>/dev/null | tr -d ' ')" != "$pid" ] || joined=1
  # The guard gone while the command lives (it failed, or a SIGKILL reached it alone), or not in the
  # group within DISK_FLOOR_GUARD_JOIN_S (it cannot join, or it was stopped): a command still
  # waiting for it would wait for ever, and a running one is not covered. Stopped as for the disk.
  if [ -z "$stop_at" ] && [ -z "$got" ]; then
    if ! kill -0 "$guard" 2>/dev/null && kill -0 "$pid" 2>/dev/null; then
      stopped="$label was stopped: its group's guard ended while it ran, and without it a SIGKILL of this script would leave it unwatched; run it again"
    elif [ -z "$joined" ] && [ $((SECONDS - started)) -ge "$join_s" ]; then
      stopped="$label was stopped: its group's guard was not in its process group within $join_s s, and without it a SIGKILL of this script would leave it unwatched; run it again"
    fi
    [ -z "$stopped" ] || { say "$stopped"; sig INT; stop_at=$SECONDS; }
  fi
  if [ -z "$stop_at" ] && [ -z "$got" ] && [ $(( (tick - 1) % ticks )) = 0 ]; then
    m=$(free_mib)
    if num "$m"; then
      warned=
      if [ "$m" -lt $((stop_gb * 1024)) ]; then
        stopped="$label was stopped: the disk fell to $(gib "$m") GiB free while it ran, under the $stop_gb GiB floor a run keeps (the Walnut server stops writing under 5 GiB); free space and run it again"
        say "$stopped"; sig INT; stop_at=$SECONDS
      fi
    elif [ -z "$warned" ]; then
      echo "disk-floor: warning: cannot read the free space of $dir; $label is not watched until a reading comes" >&2; warned=1
    fi
    lv=
    [ "$mem_mib" -le 0 ] || [ -n "$stop_at" ] || [ -n "$got" ] || lv=$(pressure)
    if num "$lv" && [ "$lv" -ge 2 ] && g=$(group_mib) && num "$g" && [ "$g" -ge "$mem_mib" ]; then
      # The hold begins and ends on the footprint: resident pages alone read high.
      if [ -z "$tight_since" ] || [ $((SECONDS - tight_since)) -ge "$mem_hold" ]; then g=$(group_mib exact); fi
      if ! num "$g" || [ "$g" -lt "$mem_mib" ]; then tight_since=
      elif [ -z "$tight_since" ]; then tight_since=$SECONDS
      elif [ $((SECONDS - tight_since)) -ge "$mem_hold" ]; then
        stopped="$label was stopped for memory: it held $(gib "$g") GiB while macOS reported memory pressure $( [ "$lv" -ge 4 ] && echo critical || echo warn ) for $mem_hold s, and the machine was paging for it; run it again with less recorded or when the machine has more free memory"
        say "$stopped"; sig INT; stop_at=$SECONDS; grace=$mem_grace
      fi
    else
      tight_since=
    fi
  fi
  # A signal passed on: the same escalation as a stop for disk.
  [ -n "$stop_at" ] || [ -z "$got" ] || stop_at=$SECONDS
  if [ -n "$stop_at" ]; then
    if [ -z "$term_at" ] && [ $((SECONDS - stop_at)) -ge "$grace" ]; then sig TERM; term_at=$SECONDS
    elif [ -n "$term_at" ] && [ $((SECONDS - term_at)) -ge 10 ]; then sig KILL
    fi
  fi
  sleep 0.2 & wait $! 2>/dev/null
done
wait "$pid" 2>/dev/null; rc=$?; reaped=1
# The guard leaves once the command's pid is gone (within 0.2 s); one never seen in the group (it
# cannot join, or it was stopped) is ended here.
[ -n "$joined" ] || ! kill -0 "$guard" 2>/dev/null || kill -KILL "$guard" 2>/dev/null
wait "$guard" 2>/dev/null
# What the command left running in its group (a child of a recorder whose leader is gone).
if kill -0 -- "-$pid" 2>/dev/null; then
  sig TERM; t=0; while kill -0 -- "-$pid" 2>/dev/null && [ "$t" -lt 10 ]; do sleep 1; t=$((t + 1)); done
  sig KILL
fi
trap - EXIT
[ -z "$res_file" ] || rm -f "$res_file"
[ -z "$stopped" ] || exit 75
# Ended by a signal it was sent: so does this script, so a caller's shell sees that signal.
if [ -n "$got" ]; then trap - "$got"; kill "-$got" $$; fi
exit "$rc"
