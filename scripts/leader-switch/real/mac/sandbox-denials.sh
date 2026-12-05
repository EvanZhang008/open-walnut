#!/bin/sh
# Rehearsal (b) on a Mac, step C2: the sandbox's denials of the run's OWN processes since the run began (real/mac/judge-evidence.ts reads it).
#
#   sh sandbox-denials.sh <marker file> <pid list from run-pids.sh>     prints, for sandbox-denials.txt:
#
#       run denials: <N>            denials of a process in the pid list, in the window (any N but 0 is a finding)
#       run processes: <P>          how many pids were listed (0 would make "0 denials" mean nothing: the judge refuses it)
#       window: from <time>
#       other sandboxed processes: <M> denial(s) of every other app's own sandbox in the window (not counted, not a finding)
#       then up to 20 of the run's own denial lines
#
# The unified log's `Sandbox: <name>(<pid>) deny(1) <operation> <target>` lines. The first real run counted `--last 2h` of every
# sandboxed app of the Mac (19085) and so could never be zero.
set -u
M=${1:-}
P=${2:-}
[ -e "$M" ] && [ -f "$P" ] || { echo "sandbox-denials: no marker ($M) or no pid list ($P)"; exit 2; }
# The marker's own modification time as the log's local time (perl: the same on macOS and in the tests).
from=$(perl -MPOSIX -e 'print strftime("%Y-%m-%d %H:%M:%S", localtime((stat $ARGV[0])[9]))' "$M")
procs=$(grep -c . "$P")
pat=$(paste -sd'|' "$P")
log show --start "$from" --style compact --predicate 'sender == "Sandbox"' 2>/dev/null | grep deny > "$P.all"
if [ -n "$pat" ]; then grep -E "Sandbox: [^ ]*\\(($pat)\\) deny" "$P.all" > "$P.run"; else : > "$P.run"; fi
echo "run denials: $(grep -c . "$P.run")"
echo "run processes: $procs"
echo "window: from $from"
echo "other sandboxed processes: $(( $(grep -c . "$P.all") - $(grep -c . "$P.run") )) denial(s) (not counted)"
head -20 "$P.run"
rm -f "$P.all" "$P.run"
exit 0
