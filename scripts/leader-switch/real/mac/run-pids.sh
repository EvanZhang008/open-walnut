#!/bin/sh
# Rehearsal (b) on a Mac, step C0 (before the cleanup removes the root): the pids of the run, for the sandbox-denials count of C2.
#
#   sh run-pids.sh <root> <out file>     the file lists one pid a line (sorted), and is the pid list sandbox-denials.sh reads
#
# The pids the run recorded itself (<root>/run/pids.jsonl: the agent, every daemon, server and CLI it started, each with its start
# second `tick`) and every process below one of them right now, followed only from a recorded pid that is still the process
# recorded (the same start second from ps, as cleanup-recorded.sh checks): a pid that ended and was taken by another process is
# listed (its earlier log lines are the run's) but its new children are not. A grandchild that already ended is not in it:
# sandbox-denials.sh counts the run-shaped denials no pid list holds apart.
set -u
R=${1:-}
OUT=${2:-}
[ -f "$R/run/pids.jsonl" ] && [ -n "$OUT" ] || { echo "run-pids: no $R/run/pids.jsonl or no output file"; exit 2; }
export LC_ALL=C
# `<pid> <tick>` of each record (`-` when it has no tick, or a null one: listed, never followed). macOS: the tick is the start second.
awk '{ p = ""; t = "-"
  if (match($0, /"pid":[0-9]+/)) p = substr($0, RSTART + 6, RLENGTH - 6)
  if (match($0, /"tick":[0-9]+/)) t = substr($0, RSTART + 7, RLENGTH - 7)
  if (p != "") print p, t }' "$R/run/pids.jsonl" | sort -u > "$OUT.rec"
# `<pid> <ppid> <start second>` of every process now (ps's lstart, as the local time cleanup-recorded.sh reads).
ps -ax -o pid= -o ppid= -o lstart= | perl -MTime::Local -ne '
  %m = (Jan,0,Feb,1,Mar,2,Apr,3,May,4,Jun,5,Jul,6,Aug,7,Sep,8,Oct,9,Nov,10,Dec,11);
  if (/^\s*(\d+)\s+(\d+)\s+\w+ (\w+)\s+(\d+) (\d+):(\d+):(\d+) (\d+)/) { print "$1 $2 ", timelocal($7,$6,$5,$4,$m{$3},$8), "\n" }' > "$OUT.ps"
awk 'NR == FNR { rec[$1] = 1; tick[$1] = $2; next } { par[$1] = $2; st[$1] = $3 }
  END {
    for (p in rec) if ((p in st) && tick[p] != "-" && st[p] == tick[p]) want[p] = 1; else stale++
    do { n = 0; for (p in par) if (!(p in want) && (par[p] in want)) { want[p] = 1; n++ } } while (n)
    for (p in rec) print p
    for (p in want) print p
    printf "%d\n", stale > "/dev/stderr"
  }' "$OUT.rec" "$OUT.ps" 2> "$OUT.stale" | sort -un > "$OUT"
stale=$(cat "$OUT.stale")
nrec=$(grep -c . "$OUT.rec")
rm -f "$OUT.rec" "$OUT.ps" "$OUT.stale"
echo "run-pids: $(wc -l < "$OUT" | tr -d ' ') pid(s) of the run in $OUT ($nrec recorded, $stale of them ended or no longer the process recorded: listed, not followed)"
exit 0
