#!/bin/sh
# Rehearsal (b) on a Mac, step C2: the sandbox's denials of the run since the run began (mac-evidence.ts judgeSandboxDenials reads it).
#
#   sh sandbox-denials.sh <marker file> <pid list from run-pids.sh> <root> <decoy port>     prints, for sandbox-denials.txt:
#
#       run denials: <N>            denials of a process in the pid list, in the window (any N but 0 is a finding)
#       run processes: <P>          how many pids were listed (0 would make "0 denials" mean nothing: the judge refuses it)
#       unattributed run-shaped denials of production paths or ports: <U>
#                                   denials of a process NOT in the list whose name is one the run runs (bun, node, claude, git, sh,
#                                   ssh, perl ...) and whose target is one the profile denies as the production's (the folders and
#                                   ports below; and any program run it denied, the profile denying no other: the programs are not
#                                   named here, as host_exec refuses an inline text that names them): a short-lived child of the run (a git, a sh) that ended before C0 is
#                                   in no pid list. Any U but 0 is a finding (it may be another sandboxed tool of the same name:
#                                   the lines say which; nothing tells them apart but the run's own marker, which this does not use)
#       self test denials seen: <S> the denials of S5's decoys (the decoy folder and program under <root>/decoy, the decoy port) by a
#                                   run-shaped name, whatever the pid: S5 made them on purpose, so S = 0 means this reading of the
#                                   log sees nothing (a format or name it does not know) and the judge trusts no 0 above
#       window: from <time>
#       other sandboxed processes: <M> denial(s) of every other app's own sandbox in the window (not counted, not a finding)
#       then up to 20 lines of each of the run's and the unattributed denials
#
# The unified log's `Sandbox: <name>(<pid>) deny(<n>) <operation> <target>` lines. The first real run counted `--last 2h` of every
# sandboxed app of the Mac (19085) and so could never be zero.
set -u
M=${1:-}
P=${2:-}
ROOT=${3:-}
DPORT=${4:-}
[ -e "$M" ] && [ -f "$P" ] && [ -n "$ROOT" ] && [ -n "$DPORT" ] || { echo "sandbox-denials: no marker ($M), pid list ($P), root ($ROOT) or decoy port ($DPORT)"; exit 2; }
H=$(cd "$HOME" && pwd -P)
# What the profile denies as the production's (mac-sandbox.ts denyFolders and the never ports; tests/scripts/mac-scripts.test.ts holds
# them equal). A program run the profile denies is one of DENIED_PROGRAMS or the decoy's: every process-exec denial counts.
FOLDERS="$H/.open-walnut $H/.local/state/open-walnut $H/.local/share/open-walnut $H/.config/walnut $H/.claude $H/.ssh $H/Library/Keychains $H/Library/LaunchAgents $H/.cache/walnut-cloud $H/.cache/open-walnut /Library/Keychains /private/tmp/open-walnut"
PORTS="3456 3457 3491"
# The marker's own modification time as the log's local time (perl: the same on macOS and in the tests).
from=$(perl -MPOSIX -e 'print strftime("%Y-%m-%d %H:%M:%S", localtime((stat $ARGV[0])[9]))' "$M")
procs=$(grep -c . "$P")
log show --start "$from" --style compact --predicate 'sender == "Sandbox"' 2>/dev/null | grep deny > "$P.all"
awk -v pids="$P" -v folders="$FOLDERS" -v ports="$PORTS" -v decoy="${ROOT%/}/decoy/" -v dport="$DPORT" -v out="$P" '
  BEGIN {
    while ((getline l < pids) > 0) if (l != "") run[l] = 1
    nf = split(folders, F, " "); nq = split(ports, Q, " ")
    nr = nu = ns = no = 0
  }
  # The process names the run starts (the sandbox log cuts a name at 16 letters).
  function shaped(n) { return n ~ /^(bun|node|claude|git|git-[A-Za-z0-9-]+|sh|bash|zsh|dash|env|ssh|perl|ls|cat|cp|mv|rm|mkdir|tar|ps|lsof|sandbox-exec|daemon|walnut[A-Za-z0-9._-]*)$/ }
  function under(t, d) { return t == d || index(t, d "/") == 1 }
  function production(op, t,   i) {
    if (op ~ /^process-exec/) return 1
    for (i = 1; i <= nf; i++) if (under(t, F[i])) return 1
    for (i = 1; i <= nq; i++) if (t ~ (":" Q[i] "$")) return 1
    return 0
  }
  {
    s = $0; i = index(s, "Sandbox: "); if (!i) { no++; next }
    s = substr(s, i + 9); j = index(s, ") deny("); if (!j) { no++; next }
    head = substr(s, 1, j - 1); k = 0
    for (c = length(head); c > 0; c--) if (substr(head, c, 1) == "(") { k = c; break }
    if (!k) { no++; next }
    name = substr(head, 1, k - 1); pid = substr(head, k + 1)
    rest = substr(s, j + 2); sub(/^deny\([0-9]+\) +/, "", rest)
    sp = index(rest, " "); op = sp ? substr(rest, 1, sp - 1) : rest; target = sp ? substr(rest, sp + 1) : ""
    sub(/ +$/, "", target)
    if (shaped(name) && (index(target, decoy) == 1 || target ~ (":" dport "$"))) { ns++; next }
    if (pid in run) { nr++; print $0 > (out ".run"); next }
    if (shaped(name) && production(op, target)) { nu++; print $0 > (out ".loose"); next }
    no++
  }
  END { printf "%d %d %d %d\n", nr, nu, ns, no > (out ".n") }
' "$P.all"
read -r nr nu ns no < "$P.n"
echo "run denials: $nr"
echo "run processes: $procs"
echo "unattributed run-shaped denials of production paths or ports: $nu"
echo "self test denials seen: $ns"
echo "window: from $from"
echo "other sandboxed processes: $no denial(s) (not counted)"
[ -f "$P.run" ] && { echo "--- the run's denials"; head -20 "$P.run"; }
[ -f "$P.loose" ] && { echo "--- unattributed run-shaped denials"; head -20 "$P.loose"; }
rm -f "$P.all" "$P.run" "$P.loose" "$P.n"
exit 0
