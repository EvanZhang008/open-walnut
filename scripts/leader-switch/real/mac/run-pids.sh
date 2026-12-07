#!/bin/sh
# Rehearsal (b) on a Mac, step C0 (before the cleanup removes the root): the pids of the run, for the sandbox-denials count of C2.
#
#   sh run-pids.sh <root> <out file>     the file lists one pid a line (sorted), and is the pid list sandbox-denials.sh reads
#
# The pids the run recorded itself (<root>/run/pids.jsonl: the agent, every daemon, server and CLI it started, each with its start
# second `tick`) and every process below one of them right now, followed only from a recorded pid that is still the process
# recorded (the same start second from ps, as cleanup-recorded.sh checks): a pid that ended and was taken by another process is
# listed (its earlier log lines are the run's) but its new children are not. A process whose cwd is in the root now (lsof) is the
# run's too, and what runs below it (S4b's ps broker, S5's prepare before the agent recorded anything: run 31b55c had 0 records).
# Nothing else is: a process that is not recorded, not below a recorded one and not with the root as its cwd is never listed (run
# 31b55c listed all 798 of the Mac's: with an empty record file, awk's `NR == FNR` took every ps row for a record). A grandchild
# that already ended is not in it: sandbox-denials.sh counts the run-shaped denials no pid list holds apart.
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
# The pids of this account whose cwd is the root or below it, now (lsof's cwd entries: `p<pid>` then `n<path>`). lsof is in /usr/sbin
# on macOS and on many Linux boxes, which a short PATH lacks: looked for there too, and its absence is said, never a silent 0.
LSOF=$(command -v lsof 2>/dev/null) || LSOF=
[ -n "$LSOF" ] || for c in /usr/sbin/lsof /usr/bin/lsof /sbin/lsof; do [ -x "$c" ] && { LSOF=$c; break; }; done
[ -n "$LSOF" ] || echo "run-pids: no lsof here: the processes with the root as their cwd are not listed"
{ [ -n "$LSOF" ] && "$LSOF" -a -u "$(id -u)" -d cwd -Fpn 2>/dev/null; } | awk -v r="${R%/}" '/^p/ { p = substr($0, 2) } /^n/ { n = substr($0, 2); if (n == r || index(n, r "/") == 1) print p }' | sort -u > "$OUT.cwd"
# Each file by its name, never by NR == FNR (an empty first file makes that true for the second file's rows).
awk -v recf="$OUT.rec" -v cwdf="$OUT.cwd" 'FILENAME == recf { rec[$1] = 1; tick[$1] = $2; next } FILENAME == cwdf { cwd[$1] = 1; next } { par[$1] = $2; st[$1] = $3 }
  END {
    stale = 0
    for (p in rec) if ((p in st) && tick[p] != "-" && st[p] == tick[p]) want[p] = 1; else stale++
    for (p in cwd) if (p in st) want[p] = 1
    do { n = 0; for (p in par) if (!(p in want) && (par[p] in want)) { want[p] = 1; n++ } } while (n)
    for (p in rec) print p
    for (p in want) print p
    printf "%d\n", stale > "/dev/stderr"
  }' "$OUT.rec" "$OUT.cwd" "$OUT.ps" 2> "$OUT.stale" | sort -un > "$OUT"
stale=$(cat "$OUT.stale")
nrec=$(grep -c . "$OUT.rec")
ncwd=$(grep -c . "$OUT.cwd")
rm -f "$OUT.rec" "$OUT.ps" "$OUT.stale" "$OUT.cwd"
echo "run-pids: $(wc -l < "$OUT" | tr -d ' ') pid(s) of the run in $OUT ($nrec recorded, $stale of them ended or no longer the process recorded: listed, not followed; $ncwd with the root as cwd)"
exit 0
