#!/bin/sh
# Rehearsal (b) on a Mac, step C0 (before the cleanup removes the root): the pids of the run, for the sandbox-denials count of C2.
#
#   sh run-pids.sh <root> <out file> [--spare=<pid of the ssh master>]
#
# The file lists one pid a line (sorted), after two count lines `# recorded <n>` and `# cwd <n>`, and is the pid list sandbox-denials.sh
# reads (it prints both counts; the judge takes no recorded pid as an empty list, whatever the cwd count).
#
# The pids the run recorded itself (<root>/run/pids.jsonl: the agent, every daemon, server and CLI it started, each with its start
# second `tick`) and every process below one of them right now, followed only from a recorded pid that is still the process
# recorded (the same start second from ps, as cleanup-recorded.sh checks): a pid that ended and was taken by another process is
# listed (its earlier log lines are the run's) but its new children are not. A process whose cwd is in the root now (lsof) is the
# run's too, and what runs below it (S5's prepare before the agent recorded anything: run 31b55c had 0 records), but for the
# processes that are not sandboxed and live in <root>/run: the ssh master (--spare, the pid C1 spares) and the ps broker (its pid file
# <root>/run/ps-broker.pid), with their parents (their host_exec job wrappers) and their children (the broker's ps runs). Each is
# left out only when it is what it claims now: its command is the broker's (`.../ps-broker.ts <root>`) or the master's
# (`ssh -M ... -S <root>/run/c ...`), and it did not start before <root>/run/started. The pid file is writable from the sandbox and
# outlives a broker killed hard: a pid that fails either test is counted as usual, and a line says so.
# Nothing else is: a process that is not recorded, not below a recorded one and not with the root as its cwd is never listed (run
# 31b55c listed all 798 of the Mac's: with an empty record file, awk's `NR == FNR` took every ps row for a record). A grandchild
# that already ended is not in it: sandbox-denials.sh counts the run-shaped denials no pid list holds apart.
set -u
R=${1:-}
OUT=${2:-}
SPARE=
case "${3:-}" in --spare=*) SPARE=${3#--spare=} ;; "") ;; *) echo "run-pids: unknown argument '$3'"; exit 2 ;; esac
case "$SPARE" in *[!0-9]*) echo "run-pids: --spare must be a pid, not '$SPARE'"; exit 2 ;; esac
BROKER=$(cat "$R/run/ps-broker.pid" 2>/dev/null | tr -cd 0-9)
STARTED=$(cat "$R/run/started" 2>/dev/null | tr -cd 0-9)
[ -f "$R/run/pids.jsonl" ] && [ -n "$OUT" ] || { echo "run-pids: no $R/run/pids.jsonl or no output file"; exit 2; }
export LC_ALL=C
# `<pid> <tick>` of each record (`-` when it has no tick, or a null one: listed, never followed). macOS: the tick is the start second.
awk '{ p = ""; t = "-"
  if (match($0, /"pid":[0-9]+/)) p = substr($0, RSTART + 6, RLENGTH - 6)
  if (match($0, /"tick":[0-9]+/)) t = substr($0, RSTART + 7, RLENGTH - 7)
  if (p != "") print p, t }' "$R/run/pids.jsonl" | sort -u > "$OUT.rec"
# `<pid> <ppid> <start second> <command>` of every process now (ps's lstart, as the local time cleanup-recorded.sh reads).
ps -axww -o pid= -o ppid= -o lstart= -o command= | perl -MTime::Local -ne '
  %m = (Jan,0,Feb,1,Mar,2,Apr,3,May,4,Jun,5,Jul,6,Aug,7,Sep,8,Oct,9,Nov,10,Dec,11);
  if (/^\s*(\d+)\s+(\d+)\s+\w+ (\w+)\s+(\d+) (\d+):(\d+):(\d+) (\d+)\s*(.*)$/) { print "$1 $2 ", timelocal($7,$6,$5,$4,$m{$3},$8), " $9\n" }' > "$OUT.ps"
# The pids of this account whose cwd is the root or below it, now (lsof's cwd entries: `p<pid>` then `n<path>`). lsof is in /usr/sbin
# on macOS and on many Linux boxes, which a short PATH lacks: looked for there too, and its absence is said, never a silent 0.
LSOF=$(command -v lsof 2>/dev/null) || LSOF=
[ -n "$LSOF" ] || for c in /usr/sbin/lsof /usr/bin/lsof /sbin/lsof; do [ -x "$c" ] && { LSOF=$c; break; }; done
[ -n "$LSOF" ] || echo "run-pids: no lsof here: the processes with the root as their cwd are not listed"
{ [ -n "$LSOF" ] && "$LSOF" -a -u "$(id -u)" -d cwd -Fpn 2>/dev/null; } | awk -v r="${R%/}" '/^p/ { p = substr($0, 2) } /^n/ { n = substr($0, 2); if (n == r || index(n, r "/") == 1) print p }' | sort -u > "$OUT.cwd"
# Each file by its name, never by NR == FNR (an empty first file makes that true for the second file's rows).
awk -v recf="$OUT.rec" -v cwdf="$OUT.cwd" -v spare="$SPARE" -v broker="$BROKER" -v started="$STARTED" -v r="${R%/}" -v notef="$OUT.note" '
  FILENAME == recf { rec[$1] = 1; tick[$1] = $2; next } FILENAME == cwdf { cwd[$1] = 1; next }
  { par[$1] = $2; st[$1] = $3; c = $0; sub(/^[0-9]+ [0-9]+ [0-9]+ ?/, "", c); cmd[$1] = c }
  # Whether pid p is the process it claims now: its command fits (why: what it must be) and it started at or after the root.
  function claims(p, what, fits) {
    if (p == "") return 0
    if (!(p in st)) { printf "run-pids: the %s pid %s is not running: nothing left out for it\n", what, p > notef; return 0 }
    if (!fits) { printf "run-pids: pid %s is not the %s (its command: %s): counted as usual, not left out\n", p, what, substr(cmd[p], 1, 200) > notef; return 0 }
    if (started == "" || st[p] < started) { printf "run-pids: pid %s started before the root (%s, run/started %s): not the %s of this run: counted as usual, not left out\n", p, st[p], (started == "" ? "missing" : started), what > notef; return 0 }
    return 1
  }
  END {
    stale = 0
    # Left out: the master and the broker (each only when it is what it claims), every parent of theirs (up to pid 1) and every
    # child (followed down).
    bsuf = "/ps-broker.ts " r
    if (claims(spare, "ssh master", index(cmd[spare], "ssh -M ") > 0 && index(cmd[spare] " ", " -S " r "/run/c ") > 0)) { out[spare] = 1; spareok = spare }
    if (claims(broker, "ps broker", length(cmd[broker]) >= length(bsuf) && substr(cmd[broker], length(cmd[broker]) - length(bsuf) + 1) == bsuf)) { out[broker] = 1; brokerok = broker }
    for (p in out) for (a = par[p]; a != "" && a > 1 && !(a in up); a = par[a]) up[a] = 1
    do { n = 0; for (p in par) if (!(p in out) && (par[p] in out)) { out[p] = 1; n++ } } while (n)
    for (p in up) out[p] = 1
    for (p in rec) if ((p in st) && tick[p] != "-" && st[p] == tick[p]) want[p] = 1; else stale++
    ncwd = 0
    for (p in cwd) if ((p in st) && !(p in out) && !(p in rec)) { want[p] = 1; ncwd++ }
    do { n = 0; for (p in par) if (!(p in want) && !(p in out) && (par[p] in want)) { want[p] = 1; n++ } } while (n)
    nout = 0; for (p in out) nout++
    for (p in rec) print p
    for (p in want) print p
    printf "%d %d %d %s %s\n", stale, ncwd, nout, (spareok == "" ? "-" : spareok), (brokerok == "" ? "-" : brokerok) > "/dev/stderr"
  }' "$OUT.rec" "$OUT.cwd" "$OUT.ps" 2> "$OUT.stale" | sort -un > "$OUT.list"
read -r stale ncwd nout spareok brokerok < "$OUT.stale"
[ "$spareok" = - ] && spareok="not named"
[ "$brokerok" = - ] && brokerok=none
nrec=$(grep -c . "$OUT.rec")
{ echo "# recorded $nrec"; echo "# cwd $ncwd"; cat "$OUT.list"; } > "$OUT"
[ -f "$OUT.note" ] && cat "$OUT.note"
rm -f "$OUT.rec" "$OUT.ps" "$OUT.stale" "$OUT.cwd" "$OUT.list" "$OUT.note"
echo "run-pids: $(grep -c '^[0-9]' "$OUT") pid(s) of the run in $OUT ($nrec recorded, $stale of them ended or no longer the process recorded: listed, not followed; $ncwd more with the root as cwd; left out, not sandboxed: the ssh master ${spareok}, the ps broker ${brokerok} and their $nout process(es) with parents and children)"
exit 0
