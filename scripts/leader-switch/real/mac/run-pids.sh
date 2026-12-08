#!/bin/sh
# Rehearsal (b) on a Mac, step C0 (before the cleanup removes the root): the pids of the run, for the sandbox-denials count of C2.
#
#   sh run-pids.sh <root> <out file> [--spare=<pid of the ssh master>]
#
# The file lists, after three count lines `# recorded <n>`, `# cwd <n>` and `# walnut programs <n>`: each pid running now as the run's
# process, `<pid> <start second>`; each record that ended or is no longer the process recorded, and each walnut program's pid not
# running now, `ended <pid> <start second or -> <names or -> <second the agent saw it gone or ->`; then the `check <pid>` lines of the run's own lsof checks. It is the
# pid list sandbox-denials.sh reads (it prints both counts; the judge takes no recorded pid as an empty list, whatever the cwd
# count), which counts a denial as the run's only while its pid is the run's process: from its start second, and for an ended one
# by one of its names, as the agent recorded them from ps (machine-ops.ts recordDescendants: a descendant's own, a record's `seen`
# line), with its recorded parent's (a fork has its parent's name until its exec). A pid the Mac gave another process later is
# then not the run's (review r2 M1).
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
# A walnut program's own line (machine-ops.ts walnutProgram: its pid, no start second): listed, but no record (a record without a
# start second reads as one that ended, and would make that count mean nothing).
grep '"what":"walnut-program"' "$R/run/pids.jsonl" | sed -n 's/.*"pid":\([0-9][0-9]*\).*/\1/p' | sort -un > "$OUT.prog"
nprog=$(grep -c . "$OUT.prog")
grep -v '"what":"walnut-program"' "$R/run/pids.jsonl" | grep -v '"what":"gone"' | awk '{ p = ""; t = "-"
  if (match($0, /"pid":[0-9]+/)) p = substr($0, RSTART + 6, RLENGTH - 6)
  if (match($0, /"tick":[0-9]+/)) t = substr($0, RSTART + 7, RLENGTH - 7)
  if (p != "") print p, t }' | sort -u > "$OUT.rec"
# `n <pid> <name>` of each name a line holds (only the letters [A-Za-z0-9._+-], comma-joined), `a <pid> <ppid>` of each
# descendant's parent, and `g <pid> <start> <end second>` of each gone line (the agent saw that process gone then: review r3 #6).
awk '{ p = ""; if (match($0, /"pid":[0-9]+/)) p = substr($0, RSTART + 6, RLENGTH - 6); if (p == "") next
  if (index($0, "\"what\":\"gone\"") && match($0, /"end":[0-9]+/)) { e = substr($0, RSTART + 6, RLENGTH - 6); t = "-"; if (match($0, /"tick":[0-9]+/)) t = substr($0, RSTART + 7, RLENGTH - 7); print "g", p, t, e; next }
  if (match($0, /"name":"[A-Za-z0-9._+,-]+"/)) { n = split(substr($0, RSTART + 8, RLENGTH - 9), N, ","); for (i = 1; i <= n; i++) if (N[i] != "") print "n", p, N[i] }
  if (match($0, /"ppid":[0-9]+/)) print "a", p, substr($0, RSTART + 7, RLENGTH - 7) }' "$R/run/pids.jsonl" | sort -u > "$OUT.nm"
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
awk -v recf="$OUT.rec" -v cwdf="$OUT.cwd" -v nmf="$OUT.nm" -v progf="$OUT.prog" -v spare="$SPARE" -v broker="$BROKER" -v started="$STARTED" -v r="${R%/}" -v notef="$OUT.note" '
  FILENAME == recf { rec[$1] = 1; tick[$1] = $2; next } FILENAME == cwdf { cwd[$1] = 1; next } FILENAME == progf { prog[$1] = 1; next }
  # if/else, not a ?: inside a concatenation: mawk and macOS awk read that one as a comma before the first name (review r3 #2).
  FILENAME == nmf { if ($1 == "n") { if ($2 in nm) nm[$2] = nm[$2] "," $3; else nm[$2] = $3 } else if ($1 == "g") gone[$2 " " $3] = $4; else rpar[$2] = $3; next }
  { par[$1] = $2; st[$1] = $3; c = $0; sub(/^[0-9]+ [0-9]+ [0-9]+ ?/, "", c); cmd[$1] = c }
  # Whether pid p is the process it claims now: its command fits (why: what it must be) and it started at or after the root.
  function claims(p, what, fits) {
    if (p == "") return 0
    if (!(p in st)) { printf "run-pids: the %s pid %s is not running: nothing left out for it\n", what, p > notef; return 0 }
    if (!fits) { printf "run-pids: pid %s is not the %s (its command: %s): counted as usual, not left out\n", p, what, substr(cmd[p], 1, 200) > notef; return 0 }
    if (started == "" || st[p] < started) { printf "run-pids: pid %s started before the root (%s, run/started %s): not the %s of this run: counted as usual, not left out\n", p, st[p], (started == "" ? "missing" : started), what > notef; return 0 }
    return 1
  }
  # The names of pid p: its own, then its recorded parent'"'"'s (a fork has its parent'"'"'s until its exec), each once; - for none.
  function names(p,   s, q, A, i, k) {
    s = ""; if (p in nm) s = nm[p]; q = ""; if (p in rpar) q = rpar[p]
    if (q != "" && (q in nm)) { k = split(nm[q], A, ","); for (i = 1; i <= k; i++) if (index("," s ",", "," A[i] ",") == 0) { if (s == "") s = A[i]; else s = s "," A[i] } }
    return s == "" ? "-" : s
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
    for (p in rec) if ((p in st) && tick[p] != "-" && st[p] == tick[p]) want[p] = 1; else { stale++; ended[p] = 1 }
    ncwd = 0
    for (p in cwd) if ((p in st) && !(p in out) && !(p in rec)) { want[p] = 1; ncwd++ }
    do { n = 0; for (p in par) if (!(p in want) && !(p in out) && (par[p] in want)) { want[p] = 1; n++ } } while (n)
    nout = 0; for (p in out) nout++
    for (p in want) print p, st[p]
    for (p in ended) { e = "-"; if ((p " " tick[p]) in gone) e = gone[p " " tick[p]]; print "ended", p, tick[p], names(p), e }
    for (p in prog) if (!(p in want) && !(p in ended)) print "ended", p, "-", names(p), "-"
    printf "%d %d %d %s %s\n", stale, ncwd, nout, (spareok == "" ? "-" : spareok), (brokerok == "" ? "-" : brokerok) > "/dev/stderr"
  }' "$OUT.rec" "$OUT.cwd" "$OUT.nm" "$OUT.prog" "$OUT.ps" 2> "$OUT.stale" > "$OUT.list"
read -r stale ncwd nout spareok brokerok < "$OUT.stale"
[ "$spareok" = - ] && spareok="not named"
[ "$brokerok" = - ] && brokerok=none
nrec=$(grep -c . "$OUT.rec")
# The pids of the rehearsal's own checks' lsof runs (mac-proc.ts lsofCall: <root>/run/check-pids, `<pid> <start second>` a line), as
# `check <pid> <start second or ->`: sandbox-denials.sh counts their reads of other processes' file metadata apart (Mac run
# c7a0ba), their other denials as the run's, from that second on and by the names of lsofCall's process (review r3 #5).
nchk=0
[ -f "$R/run/check-pids" ] && grep -E '^[0-9]+( [0-9]+)?$' "$R/run/check-pids" | awk '{ if (!($1 in s)) { o[++n] = $1; s[$1] = "-" } if (NF > 1 && s[$1] == "-") s[$1] = $2 } END { for (i = 1; i <= n; i++) print o[i], s[o[i]] }' | sort -n -k1,1 > "$OUT.chk" && nchk=$(grep -c . "$OUT.chk")
{ echo "# recorded $nrec"; echo "# cwd $ncwd"; echo "# walnut programs $nprog"; grep '^[0-9]' "$OUT.list" | sort -n -u; grep '^ended ' "$OUT.list" | sort -k2,2n -u; [ -f "$OUT.chk" ] && sed 's/^/check /' "$OUT.chk"; } > "$OUT"
[ -f "$OUT.note" ] && cat "$OUT.note"
rm -f "$OUT.rec" "$OUT.ps" "$OUT.stale" "$OUT.cwd" "$OUT.list" "$OUT.note" "$OUT.chk" "$OUT.prog" "$OUT.nm"
echo "run-pids: $(grep -cE '^([0-9]|ended )' "$OUT") pid(s) of the run in $OUT ($nrec recorded, $stale of them ended or no longer the process recorded: listed, not followed; $nprog walnut program call(s), listed; $ncwd more with the root as cwd; left out, not sandboxed: the ssh master ${spareok}, the ps broker ${brokerok} and their $nout process(es) with parents and children; $nchk lsof run(s) of the run's own checks)"
exit 0
