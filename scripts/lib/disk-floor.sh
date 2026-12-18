#!/bin/bash
# disk-floor.sh: the one way the repo's scripts run a recording or a test that writes a lot to the
# disk of a machine people work on (an Instruments trace, a simulator video, a Maestro flow, an
# xcodebuild build or test). It refuses to start when the disk has too little room, watches the
# disk while the command runs, and stops the command once the disk falls under a floor, saying why.
#
#   disk-floor.sh [--need-gb N] [--label TEXT] [--path DIR] -- CMD ARGS...
#   disk-floor.sh --check [--need-gb N] [--label TEXT] [--path DIR]
#   disk-floor.sh --stop-check [--label TEXT] [--path DIR]
#
# Why: on 2026-12-18 one `xctrace record --all-processes` of a simulator wrote 19.6 GiB in about
# 15 minutes and took a Mac from 45 GiB free to 3.4 GiB, under the 5 GiB at which the Walnut server stops
# writing on a nearly full disk (src/core/disk-watermark.ts). Nothing watched the disk while it recorded.
#
# Floors, in GiB (whole numbers, from the environment):
#   DISK_FLOOR_STOP_GB  (11) while the command runs: under it, the command is stopped. The Walnut
#                       server warns of a full disk at 10 GiB and stops writing under 5 GiB.
#   DISK_FLOOR_START_GB (13) to start, plus --need-gb (what this run itself may write).
# The same floors as the maintainer's Mac run queue (a run starts with 13 GiB, stops under 11).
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
# GITHUB_ACTIONS=true (a CI runner nobody works on) runs the command as it is, unwatched.
# DISK_FLOOR_FREE_MIB_FILE: a test's stand-in for the disk (a file holding the free MiB).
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
need=0; label=; dir=${DISK_FLOOR_PATH:-${TMPDIR:-/tmp}}; check=
while [ $# -gt 0 ]; do
  case $1 in
    --need-gb|--label|--path) [ $# -ge 2 ] || { echo "disk-floor: $1 needs a value ($usage)" >&2; exit 64; }
      case $1 in --need-gb) need=$2 ;; --label) label=$2 ;; --path) dir=$2 ;; esac; shift 2 ;;
    --check) check=1; shift ;;
    --stop-check) check=stop; shift ;;
    --) shift; break ;;
    *) echo "disk-floor: unknown option $1 ($usage)" >&2; exit 64 ;;
  esac
done
int() { case $1 in ''|*[!0-9]*) echo "$2" ;; *) echo "$1" ;; esac; }
need=$(int "$need" 0)
stop_gb=$(int "${DISK_FLOOR_STOP_GB:-}" 11)
start_gb=$(( $(int "${DISK_FLOOR_START_GB:-}" 13) + need ))
grace=$(int "${DISK_FLOOR_GRACE_S:-}" 20)
poll=${DISK_FLOOR_POLL_S:-2}; case $poll in ''|*[!0-9.]*|*.*.*|.) poll=2 ;; esac
[ -n "$check" ] || [ $# -gt 0 ] || { echo "disk-floor: no command after -- ($usage)" >&2; exit 64; }
[ -n "$label" ] || label=${1:-a run}
[ -d "$dir" ] || dir=/

free_mib() {
  if [ -n "${DISK_FLOOR_FREE_MIB_FILE:-}" ]; then cat "$DISK_FLOOR_FREE_MIB_FILE" 2>/dev/null
  else df -Pk "$dir" 2>/dev/null | awk 'NR == 2 { print int($4 / 1024) }'; fi
}
gib() { echo "$(( $1 / 1024 )).$(( ($1 % 1024) * 10 / 1024 ))"; }
say() {
  echo "disk-floor: $*" >&2
  [ -z "${DISK_FLOOR_REASON_FILE:-}" ] || echo "disk-floor: $*" > "$DISK_FLOOR_REASON_FILE" 2>/dev/null || true
}
num() { case $1 in ''|*[!0-9]*) return 1 ;; esac; }

if [ "${GITHUB_ACTIONS:-}" = true ]; then [ -n "$check" ] && exit 0; exec "$@"; fi

f=$(free_mib); warned=
if [ "$check" = stop ]; then
  num "$f" || exit 0
  [ "$f" -lt $((stop_gb * 1024)) ] || exit 0
  say "$label must stop: the disk fell to $(gib "$f") GiB free while it ran, under the $stop_gb GiB floor a run keeps; free space and run it again"
  exit 75
fi
if ! num "$f"; then
  # No reading (no df): nothing is refused on a guess, and the watch below keeps trying.
  echo "disk-floor: warning: cannot read the free space of $dir; $label runs with no disk floor until a reading comes" >&2; warned=1
elif [ "$f" -lt $((start_gb * 1024)) ]; then
  say "$label did not start: this disk has $(gib "$f") GiB free, under the $start_gb GiB it needs to start ($((start_gb - need)) GiB floor and $need GiB for this run); free space and run it again"
  exit 75
fi
[ -z "$check" ] || exit 0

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
trap 'sig TERM' EXIT

# The command in a process group of its own, so a stop reaches every process under it. Its stdin
# stays the caller's (bash gives a background command /dev/null unless stdin is named), and SIGINT
# and SIGQUIT are its defaults again (bash ignores both for a background command, and a signal
# ignored at exec stays ignored: a recorder would never hear the SIGINT that makes it save).
# exec { } runs one argument as a program, never through a shell.
run='$SIG{INT} = $SIG{QUIT} = "DEFAULT"; setpgrp(0, 0); exec { $ARGV[0] } @ARGV or do { print STDERR "disk-floor: cannot run $ARGV[0]: $!\n"; exit 127 }'
if { true <&0; } 2>/dev/null; then perl -e "$run" "$@" 0<&0 &
else perl -e "$run" "$@" < /dev/null &   # no stdin at all
fi
pid=$!
# Its group's guard: a process in the command's own group that ends the group with SIGKILL the
# moment this script is gone without having ended it (a SIGKILL of this script, or of the caller's
# whole group, as a host's stop sends 3 s after its SIGTERM: the command, in a group of its own,
# would run on unwatched). It ignores the stops sent to the group and leaves once the command ends.
perl -e '
  my ($g, $floor) = @ARGV; $SIG{INT} = $SIG{TERM} = $SIG{HUP} = "IGNORE";
  for (1 .. 100) { last if setpgrp(0, $g); select(undef, undef, undef, 0.02) }
  exit 0 unless getpgrp() == $g;
  while (kill(0, $g)) {
    if (!kill(0, $floor) || getppid() != $floor) { kill("KILL", -$g); exit 0 }
    select(undef, undef, undef, 0.2);
  }' "$pid" $$ < /dev/null > /dev/null 2>&1 &
guard=$!

stopped= stop_at= term_at= tick=0
# A short command ends this script at once: its end is seen every 0.2 s, the disk read every poll.
ticks=$(awk -v p="$poll" 'BEGIN { t = int(p / 0.2 + 0.5); print (t < 1 ? 1 : t) }')
while kill -0 "$pid" 2>/dev/null; do
  tick=$((tick + 1))
  if [ -z "$stop_at" ] && [ $(( (tick - 1) % ticks )) = 0 ]; then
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
# The guard leaves once the command's pid is gone (within 0.2 s).
wait "$guard" 2>/dev/null
# What the command left running in its group (a child of a recorder whose leader is gone).
if kill -0 -- "-$pid" 2>/dev/null; then
  sig TERM; t=0; while kill -0 -- "-$pid" 2>/dev/null && [ "$t" -lt 10 ]; do sleep 1; t=$((t + 1)); done
  sig KILL
fi
trap - EXIT
[ -z "$stopped" ] || exit 75
# Ended by a signal it was sent: so does this script, so a caller's shell sees that signal.
if [ -n "$got" ]; then trap - "$got"; kill "-$got" $$; fi
exit "$rc"
