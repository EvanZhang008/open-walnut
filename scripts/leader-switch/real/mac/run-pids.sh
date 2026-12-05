#!/bin/sh
# Rehearsal (b) on a Mac, step C0 (before the cleanup removes the root): the pids of the run, for the sandbox-denials count of C2.
#
#   sh run-pids.sh <root> <out file>     the file lists one pid a line (sorted), and is the pid list sandbox-denials.sh reads
#
# The pids the run recorded itself (<root>/run/pids.jsonl: the agent, every daemon, server and CLI it started) and every process
# below one of them right now. A grandchild that already ended is not in it: the count of C2 says it counts these processes only.
set -u
R=${1:-}
OUT=${2:-}
[ -f "$R/run/pids.jsonl" ] && [ -n "$OUT" ] || { echo "run-pids: no $R/run/pids.jsonl or no output file"; exit 2; }
grep -o '"pid":[0-9]*' "$R/run/pids.jsonl" | cut -d: -f2 | sort -u > "$OUT.rec"
ps -ax -o pid= -o ppid= > "$OUT.ps"
awk 'NR == FNR { want[$1] = 1; next } { par[$1] = $2 } END { do { n = 0; for (p in par) if (!(p in want) && (par[p] in want)) { want[p] = 1; n++ } } while (n); for (p in want) print p }' "$OUT.rec" "$OUT.ps" | sort -un > "$OUT"
rm -f "$OUT.rec" "$OUT.ps"
echo "run-pids: $(wc -l < "$OUT" | tr -d ' ') pid(s) of the run in $OUT"
exit 0
