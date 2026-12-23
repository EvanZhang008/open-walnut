#!/bin/sh
# Rehearsal (b) on a Mac: the emergency cleanup, for when the root's own bun or code is gone (cleanup.ts needs them). It ends
# only the pids the agent recorded in <root>/run/pids.jsonl, and only while each is still the process recorded (the same start
# second from ps), with no terminal; it never signals by name or command line and never a group. It removes nothing: the
# operator removes the root once `ps` shows nothing of the run is left.
#
#   sh cleanup-recorded.sh <root>
set -u
# In an agent's session kill asks whose a process is (src/providers/kill-guard-core.ts): this script checks each itself.
export WALNUT_KILL_OWN_CHECK='this script checks each process it stops by its own record'
ROOT=${1:-}
case "$ROOT" in /private/tmp/wrb-*) ;; *) echo "cleanup-recorded: refusing root '$ROOT'"; exit 2 ;; esac
[ -f "$ROOT/run/pids.jsonl" ] || { echo "cleanup-recorded: no $ROOT/run/pids.jsonl"; exit 2; }
export LC_ALL=C
epoch() { perl -MTime::Local -e '
  %m=(Jan,0,Feb,1,Mar,2,Apr,3,May,4,Jun,5,Jul,6,Aug,7,Sep,8,Oct,9,Nov,10,Dec,11);
  $_ = join(" ", @ARGV); if (/\w+ (\w+)\s+(\d+) (\d+):(\d+):(\d+) (\d+)/) { print timelocal($5,$4,$3,$2,$m{$1},$6) }' "$@"; }
sed -n 's/.*"pid":\([0-9][0-9]*\),"tick":\([0-9][0-9]*\).*/\1:\2/p' "$ROOT/run/pids.jsonl" | sort -u | while IFS=: read -r pid tick; do
  l=$(ps -o lstart= -o tty= -p "$pid" 2>/dev/null) || continue
  [ -n "$l" ] || continue
  tty=$(echo "$l" | awk '{print $NF}')
  now=$(epoch $(echo "$l" | awk '{print $1,$2,$3,$4,$5}'))
  if [ "$now" = "$tick" ] && [ "$tty" = "??" ]; then
    echo "TERM pid $pid (recorded start $tick)"
    kill -TERM "$pid" 2>/dev/null
  else
    echo "LEFT ALONE pid $pid: not the recorded process (start $now, recorded $tick, tty $tty)"
  fi
done
sleep 5
sed -n 's/.*"pid":\([0-9][0-9]*\),"tick":\([0-9][0-9]*\).*/\1:\2/p' "$ROOT/run/pids.jsonl" | sort -u | while IFS=: read -r pid tick; do
  l=$(ps -o lstart= -p "$pid" 2>/dev/null) || continue
  [ -n "$l" ] || continue
  now=$(epoch $(echo "$l" | awk '{print $1,$2,$3,$4,$5}'))
  if [ "$now" = "$tick" ]; then echo "KILL pid $pid"; kill -KILL "$pid" 2>/dev/null; fi
done
exit 0
