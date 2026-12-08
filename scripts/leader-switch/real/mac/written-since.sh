#!/bin/sh
# Rehearsal (b) on a Mac, after the cleanup: the files (not folders) this account wrote since the run began, in named folders
# only, for the evidence (mac-evidence.ts, sortWritten): one line per file, `f|l <mtime> <path>` (a file or a link, its modification
# time in epoch seconds, so a person can match a file of unknown source with other work at that time) or `o <path>` (gone, or not a
# file, by the time it was read).
#
#   sh written-since.sh <marker file>     the marker is a file the operator made with `touch` at the start, outside the root
#
# Never walks the home: macOS guards ~/Desktop, ~/Documents, ~/Downloads, ~/Movies, ~/Music, ~/Pictures, ~/Library and more
# (a dialog on the person's screen, and the host refuses such a walk). It lists the home's top level (no recursion), and these
# named folders: ~/.config ~/.local ~/.cache ~/.bun ~/.npm ~/.ssh ~/bin, /private/tmp, /private/var/tmp, and the account's
# user temp folder. Of ~/Library only the top level of two folders a system service writes for a process, names and mtimes, never
# a file's content: ~/Library/Logs/DiagnosticReports (ReportCrash: a crash report of the run's bun or daemon) and
# ~/Library/Preferences (cfprefsd: a preference written for a process), so a crash of the run is seen (mac-evidence.ts). Pruned: ~/.open-walnut, ~/.local/state/open-walnut, ~/.local/share/open-walnut and /private/tmp/open-walnut
# (the production's own, and the host_exec job records the product keeps); ~/.claude is not walked (the person's live sessions):
# for these places the proof is the sandbox (sandbox-denials.txt), not this list. The checkout of the Mac's land and deploy tool,
# ~/.cache/walnut-cloud/land/push-repo, is pruned and counted (`k <folder> <files>`); every other file of the tool is listed. Each walk and
# the count are bounded to 60 s; one that took longer says its list (or count) is partial.
set -u
M=${1:-}
[ -n "$M" ] && [ -e "$M" ] || { echo "written-since: no marker ($M)"; exit 2; }
H=$(cd "$HOME" && pwd -P)
T=$(getconf DARWIN_USER_TEMP_DIR 2>/dev/null)
# The bound of each walk and count, in seconds (60; the tests make it short).
S=${WRITTEN_SINCE_SECONDS:-60}
case "$S" in ""|*[!0-9]*) S=60 ;; esac
walk() {
  # $1 folder, then find's own arguments. find writes to a file named after the marker (so the final filter drops it), and its own
  # status is read there: a pipe would hide the alarm's 142.
  d=$1; shift
  [ -d "$d" ] || return 0
  out="$M.walk"
  perl -e "alarm $S; exec @ARGV" find "$d" "$@" ! -type d -newer "$M" -print > "$out" 2>/dev/null
  rc=$?
  # One lstat a file: its type and its mtime on the same line (a second line per file would double a list the host cuts when long).
  perl -ne 'chomp; my @s = lstat $_; my $t = !@s ? "o" : -l _ ? "l" : -f _ ? "f" : "o"; print $t eq "o" ? "o $_\n" : "$t $s[9] $_\n"' "$out"
  rm -f "$out"
  [ "$rc" -eq 142 ] && echo "written-since: $d timed out after $S s: the list of $d is partial"
  return 0
}
# The Mac's own land and deploy tool (walnut-cloud) keeps a whole checkout of the repo in ~/.cache/walnut-cloud/land/push-repo: hundreds
# of files per land, more than the host returns of one answer (the first real run's list was cut). That one folder is counted, one
# `k <folder> <files>` line, never listed; its logs (land/pick.log, land/landed.tsv, deploy, follow, gate) are listed as every other file,
# and the judge takes the count only beside a land's own log written in the same window (mac-written.ts). The run's processes cannot
# write there at all: the sandbox denies ~/.cache/walnut-cloud (mac-sandbox.ts denyFolders).
count() {
  d=$1
  [ -d "$d" ] || return 0
  out="$M.count"
  perl -e "alarm $S; exec @ARGV" find "$d" ! -type d -newer "$M" -print > "$out" 2>/dev/null
  rc=$?
  n=$(grep -c . "$out")
  rm -f "$out"
  [ "$n" -gt 0 ] && echo "k $d $n"
  [ "$rc" -eq 142 ] && echo "written-since: $d timed out after $S s: the count of $d is partial"
  return 0
}
{
  walk "$H" -maxdepth 1
  for sub in .config .local .cache .bun .npm .ssh bin; do
    walk "$H/$sub" \( -path "$H/.local/state/open-walnut" -o -path "$H/.local/share/open-walnut" -o -path "$H/.cache/walnut-cloud/land/push-repo" \) -prune -o
  done
  count "$H/.cache/walnut-cloud/land/push-repo"
  walk /private/tmp \( -path /private/tmp/open-walnut \) -prune -o
  walk /private/var/tmp
  [ -n "$T" ] && walk "${T%/}"
  walk "$H/Library/Logs/DiagnosticReports" -maxdepth 1
  walk "$H/Library/Preferences" -maxdepth 1
} | sort -u | grep -v -F "$M"
exit 0
