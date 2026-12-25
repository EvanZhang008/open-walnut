#!/bin/sh
# Rehearsal (b) on a Mac, step C2: the sandbox's denials of the run since the run began (mac-evidence.ts judgeSandboxDenials reads it).
#
#   sh sandbox-denials.sh <marker file> <pid list from run-pids.sh> <root> <decoy port>     prints, for sandbox-denials.txt:
#
#       run denials: <N>            denials of a process in the pid list, in the window (any N but 0 is a finding): of a pid running
#                                   at C0 (`<pid> <start second>`) from its start second on; of an ended one (`ended <pid> <start>
#                                   <names>`) from its start second on and by one of its names (the log may cut a name at 15 or 16
#                                   letters); a bare `<pid>` (no start, no names) by its pid alone
#       run processes: <P>          how many pids were listed (0 would make "0 denials" mean nothing: the judge refuses it)
#       run processes recorded: <Q> how many of them the run recorded itself (run-pids.sh `# recorded`): 0 is the empty case too, whatever
#                                   the count by cwd below (a process by its cwd alone may be no sandboxed process of the run at all)
#       run processes by cwd: <C>   how many more were taken by their cwd in the root (run-pids.sh `# cwd`)
#       unattributed run-shaped denials of production paths or ports: <U>
#                                   denials of a process NOT in the list whose name is one the run runs (bun, node, claude, git, sh,
#                                   ssh, perl ...) and whose target is one the profile denies as the production's (the folders and
#                                   ports below; and any program run it denied, the profile denying no other: the programs are not
#                                   named here, as host_exec refuses an inline text that names them). Not a finding: on a real Mac the
#                                   person's own Claude Code sessions (bash, zsh, git, bun under their own Seatbelt sandbox) and other
#                                   apps' sandbox-exec are denied ~/.claude, ~/.ssh and the like all day, and nothing tells them from a
#                                   short-lived child of the run that ended before C0 but the run's own marker, which this does not use.
#                                   So they are only listed, for a person to read (the judge prints a NOTE; judge-evidence.ts writes
#                                   the lines to unattributed.txt). Only run denials are a finding.
#       self test denials seen: <S> the denials of S5's decoys (the decoy folder and program under <root>/decoy, the decoy port, the
#                                   write decoy <root>-decoy-w beside the root, the preference decoy <root's name>-decoy-p) by a
#                                   run-shaped name, whatever the pid: S5 made them on purpose, so S = 0 means this reading of the
#                                   log sees nothing (a format or name it does not know) and the judge trusts no 0 above
#       window: from <time>
#       other sandboxed processes: <M> denial(s) of every other app's own sandbox in the window (not counted, not a finding)
#       the run's own checks (lsof) reading other processes' file metadata: <K> denial(s) of <L> lsof run(s) (not counted)
#                                   the file-read-metadata denials of an lsof run-pids.sh lists as `check <pid>` (mac-proc.ts lsofCall:
#                                   the production snapshot reads each Walnut-shaped process's cwd and program): the check's own, not
#                                   a finding (Mac run c7a0ba). Such a pid is a run process too: any other denial of it from its start
#                                   second on, by sh, bash or lsof, is a run denial
#       denials of a listed pid by another process (another name, or before that pid's start: not counted): <X>
#                                   a denial of a listed pid that is not the run's process: before its start second, or, ended, by
#                                   none of its names (the Mac gave the pid to another process: review r2 M1). A NOTE, with up to 20
#                                   of their lines; not a finding, and not counted as unattributed either
#       --- crash reports since the marker: each file of ~/Library/Logs/DiagnosticReports written since the marker, with its
#                                   own pid and process path and whether that process is the run's (see the end of this script)
#       then up to 20 lines of the run's denials and up to 50 of the unattributed ones (each cut at 300 letters: a denial line holds an
#       operation and a path or an address, never a file's content or a credential), and every unattributed one grouped (up to 200
#       groups: first seen, how many the log reported with its duplicates, the process with its pid, the operation, the target)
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
procs=$(grep -cE '^([0-9]+( [0-9]+)?|ended [0-9]+ .*)$' "$P")
nrec=$(sed -n 's/^# recorded \([0-9][0-9]*\)$/\1/p' "$P" | head -1)
ncwd=$(sed -n 's/^# cwd \([0-9][0-9]*\)$/\1/p' "$P" | head -1)
log show --start "$from" --style compact --predicate 'sender == "Sandbox"' 2>/dev/null | grep deny > "$P.all"
# The pid list as `L <pid> <start>`, `E <pid> <start> <names> <last>` and `C <pid> <start>`, each second as the log's local time
# (`<Y-m-d>_<H:M:S>`, - when none; perl: awk has no clock on macOS). <last>: the second the agent saw that process gone, and 5 s
# more (GONE_MARGIN: the log and the agent read the Mac's one clock, the agent looks every 2 s and writes the gone line on its first
# pass without it, so the end is at most a pass before that second; 5 s also covers a late pass), - when it was not seen gone.
perl -MPOSIX -ne 'use constant GONE_MARGIN => 5;
  sub loc { return $_[0] eq "-" ? "-" : strftime("%Y-%m-%d_%H:%M:%S", localtime($_[0])) }
  if (/^(\d+)\s*$/) { print "L $1 -\n" } elsif (/^(\d+) (\d+)\s*$/) { print "L $1 ", loc($2), "\n" }
  elsif (/^ended (\d+) (\d+|-) (\S+)(?: (\d+|-))?\s*$/) { my $e = $4 // "-"; print "E $1 ", loc($2), " $3 ", ($e eq "-" ? "-" : loc($e + GONE_MARGIN)), "\n" } elsif (/^check (\d+)(?: (\d+|-))?\s*$/) { print "C $1 ", loc($2 // "-"), "\n" }' "$P" > "$P.lt"
awk -v pids="$P.lt" -v folders="$FOLDERS" -v ports="$PORTS" -v decoy="${ROOT%/}/decoy/" -v decoyw="${ROOT%/}-decoy-w/" -v decoyp="$(basename "${ROOT%/}")-decoy-p" -v dport="$DPORT" -v out="$P" '
  BEGIN {
    while ((getline l < pids) > 0) {
      split(l, w, " ")
      if (w[1] == "L") { live[w[2]] = 1; ls[w[2]] = w[3] }
      else if (w[1] == "E") { ended[w[2]] = 1; es[w[2]] = w[3]; en[w[2]] = w[4]; ee[w[2]] = (w[5] == "" ? "-" : w[5]) }
      # A check lsof (lsofCall): its /bin/sh, then lsof, from its start second; it ended long before this reads the log (review r3 #5).
      else if (w[1] == "C") { check[w[2]] = 1; if (!(w[2] in ended)) { ended[w[2]] = 1; es[w[2]] = w[3]; en[w[2]] = "sh,bash,lsof"; ee[w[2]] = "-" } }
    }
    nf = split(folders, F, " "); nq = split(ports, Q, " ")
    nr = nu = ns = no = nc = nx = 0
  }
  # A name of the list matches the log'"'"'s: the same, or one cut short of the other (the log keeps 15 or 16 letters of some). The
  # shells are one name: macOS /bin/sh is bash (ps shows sh, the log names bash: review r3 #3).
  function shell(n) { return n == "sh" || n == "bash" || n == "dash" || n == "zsh" }
  function named(dn, names,   A, i, k, n) {
    if (names == "-") return 1
    k = split(names, A, ",")
    for (i = 1; i <= k; i++) { n = A[i]; if (n == dn || (shell(n) && shell(dn)) || (length(dn) >= 15 && index(n, dn) == 1) || (length(n) >= 15 && index(dn, n) == 1)) return 1 }
    return 0
  }
  # Whether the denial at ts (the log'"'"'s local time to the second) of pid p by the name dn is the run'"'"'s process.
  function ours(p, ts, dn) {
    if ((p in live) && (ls[p] == "-" || ts >= ls[p])) return 1
    return (p in ended) && (es[p] == "-" || ts >= es[p]) && (ee[p] == "-" || ts <= ee[p]) && named(dn, en[p])
  }
  # The process names the run starts (the sandbox log cuts a name at 16 letters). Over-broad names (daemon, cat, ls) are not here: a
  # plain name another app runs says nothing about the run.
  function shaped(n) { return n ~ /^(bun|node|claude|git|git-[A-Za-z0-9-]+|sh|bash|zsh|dash|env|ssh|perl|cp|mv|rm|mkdir|tar|ps|lsof|sandbox-exec|walnut[A-Za-z0-9._-]*)$/ }
  # The names of S5 (prepare.sh): ls reads the decoy folder, bun the decoy port and the decoy preference, sandbox-exec the decoy
  # program, sh the write decoy (macOS /bin/sh is bash, so the log may name either). Their decoy targets are the run'"'"'s own, so the
  # name is not what makes a denial the self test'"'"'s.
  function selfname(n) { return n ~ /^(ls|bun|sandbox-exec|sh|bash)$/ }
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
    if (selfname(name) && (index(target, decoy) == 1 || index(target, decoyw) == 1 || target ~ (":" dport "$") || (op ~ /^user-preference/ && (target == decoyp || index(target, decoyp " ") == 1)))) { ns++; next }
    # The rehearsal'"'"'s own checks'"'"' lsof (run-pids.sh `check <pid>`), denied the metadata of another process'"'"'s open files: the
    # check reading the production'"'"'s processes, counted apart. Any other denial of it is the run'"'"'s.
    if ((pid in check) && name == "lsof" && op == "file-read-metadata") { nc++; next }
    if ((pid in live) || (pid in ended)) {
      dn = name; gsub(/[^A-Za-z0-9._+-]/, "_", dn)
      if (ours(pid, $1 "_" substr($2, 1, 8), dn)) { nr++; print $0 > (out ".run"); next }
      nx++; if (nx <= 20) print substr($0, 1, 300) > (out ".other")
      next
    }
    if (shaped(name) && production(op, target)) {
      nu++; if (nu <= 50) print substr($0, 1, 300) > (out ".loose")
      # Every one of them, grouped (run 312589 kept 50 of 227, too few to say whose they were): the process, the operation and the
      # target, its last part generalised when it holds a digit (the log of a job, a temp name), with how many the log reported.
      g = target; c = 0; for (x = length(g); x > 0; x--) if (substr(g, x, 1) == "/") { c = x; break }
      if (c && substr(g, c + 1) ~ /[0-9]/) g = substr(g, 1, c) "<n>"
      key = name "(" pid ") " op " " g
      # "N duplicate reports for ..." stands for N repeats the log left out, the first one being its own line.
      d = 1; if (match($0, /[0-9]+ duplicate reports? for Sandbox: /)) d = substr($0, RSTART, RLENGTH) + 0
      if (!(key in G)) { G[key] = 0; GT[key] = $1 " " $2; GO[++ng] = key }
      G[key] += d
      next
    }
    no++
  }
  END {
    printf "%d %d %d %d %d %d\n", nr, nu, ns, no, nc, nx > (out ".n")
    for (i = 1; i <= ng && i <= 200; i++) printf "%s %d %s\n", substr(GT[GO[i]], 1, 23), G[GO[i]], substr(GO[i], 1, 300) > (out ".groups")
  }
' "$P.all"
read -r nr nu ns no nc nx < "$P.n"
echo "run denials: $nr"
echo "run processes: $procs"
echo "run processes recorded: ${nrec:--}"
echo "run processes by cwd: ${ncwd:--}"
echo "unattributed run-shaped denials of production paths or ports: $nu"
echo "self test denials seen: $ns"
echo "window: from $from"
echo "other sandboxed processes: $no denial(s) (not counted)"
echo "the run's own checks (lsof) reading other processes' file metadata: $nc denial(s) of $(grep -c '^check [0-9]' "$P") lsof run(s) (not counted)"
echo "denials of a listed pid by another process (another name, or before that pid's start: not counted): $nx"
# The crash reports ReportCrash wrote since the marker (written-since.sh lists their names; ReportCrash writes one for any crashing
# process, the run's or not): each with only its own pid and process path read from it (an .ips report's "pid" and "procPath", a
# text report's Process: [pid] and Path: lines; nothing else of it is printed), and whether that process is the run's (a pid of the
# list whose program is one of the names recorded for it, when it has any; or a path under the root), not the run's (both read,
# neither), or unknown (either missing). mac-evidence.ts judges them.
echo "--- crash reports since the marker (file, pid, process path, the run's or not)"
D="$H/Library/Logs/DiagnosticReports"
[ -d "$D" ] && find "$D" -maxdepth 1 -type f -newer "$M" 2>/dev/null | sort | perl -e '
  my ($pids, $root) = @ARGV;
  my (%run, %names);
  open(my $p, "<", $pids) or die "no pid list\n";
  while (<$p>) {
    if (/^(\d+)( \d+)?\s*$/) { $run{$1} = 1 }
    elsif (/^ended (\d+) \S+ (\S+)/) { $run{$1} = 1; $names{$1} = $2 if $2 ne "-" }
    elsif (/^check (\d+)[ \n]/) { $run{$1} = 1; $names{$1} //= "sh,bash,lsof" }
  }
  close $p;
  # As named() above: the same name, the shells as one, or one cut short of the other.
  my $shell = sub { $_[0] =~ /^(sh|bash|dash|zsh)$/ };
  my $named = sub {
    my ($n, $list) = @_;
    for my $x (split /,/, $list) { return 1 if $x eq $n || ($shell->($x) && $shell->($n)) || (length($n) >= 15 && index($x, $n) == 0) || (length($x) >= 15 && index($n, $x) == 0) }
    return 0;
  };
  while (my $f = <STDIN>) {
    chomp $f;
    my ($pid, $path, $t);
    if (open(my $h, "<", $f)) { read($h, $t, 262144); close $h }
    $t //= "";
    if ($t =~ /"pid"\s*:\s*(\d+)/) { $pid = $1 } elsif ($t =~ /^Process:\s+.*\[(\d+)\]\s*$/m) { $pid = $1 }
    if ($t =~ /"procPath"\s*:\s*"((?:[^"\\]|\\.)*)"/) { ($path = $1) =~ s/\\(.)/$1/g } elsif ($t =~ /^Path:\s+(\S.*?)\s*$/m) { $path = $1 }
    if (defined $path) { $path = substr($path, 0, 300); $path =~ s/[\t\r\n]/ /g }
    # A listed pid is the run'"'"'s only by one of its recorded names (a pid the Mac reused is another program: review r3 #7).
    my $prog = defined $path ? $path : ""; $prog =~ s{.*/}{}; $prog =~ s/[^A-Za-z0-9._+-]/_/g;
    my $bypid = defined $pid && $run{$pid} && (!defined $names{$pid} || (defined $path && $named->($prog, $names{$pid})));
    my $v = ($bypid || (defined $path && index($path, "$root/") == 0)) ? "run" : (defined $pid && defined $path) ? "not-run" : "unknown";
    print "$f\tpid ", ($pid // "-"), "\tpath ", ($path // "-"), "\t$v\n";
  }
' "$P" "${ROOT%/}"
[ -f "$P.run" ] && { echo "--- the run's denials"; head -200 "$P.run"; }
[ -f "$P.other" ] && { echo "--- denials of a listed pid by another process"; cat "$P.other"; }
[ -f "$P.loose" ] && { echo "--- unattributed run-shaped denials"; head -50 "$P.loose"; }
[ -f "$P.groups" ] && { echo "--- unattributed run-shaped denials, grouped (first seen, how many, process, operation, target)"; cat "$P.groups"; }
rm -f "$P.all" "$P.run" "$P.loose" "$P.groups" "$P.n" "$P.lt" "$P.other"
exit 0
