#!/bin/sh
# Rehearsal (b) on a Mac, after the cleanup: the files (not folders) this account wrote since the run began, in named folders
# only, for the evidence (mac-judge.ts, sortWritten): one line per file, `<type> <path>`.
#
#   sh written-since.sh <marker file>     the marker is a file the operator made with `touch` at the start, outside the root
#
# Never walks the home: macOS guards ~/Desktop, ~/Documents, ~/Downloads, ~/Movies, ~/Music, ~/Pictures, ~/Library and more
# (a dialog on the person's screen, and the host refuses such a walk). It lists the home's top level (no recursion), and these
# named folders: ~/.config ~/.local ~/.cache ~/.bun ~/.npm ~/.ssh ~/bin, /private/tmp, /private/var/tmp, and the account's
# user temp folder. Pruned: ~/.open-walnut, ~/.local/state/open-walnut, ~/.local/share/open-walnut and /private/tmp/open-walnut
# (the production's own, and the host_exec job records the product keeps); ~/.claude is not walked (the person's live sessions):
# for these places the proof is the sandbox (sandbox-denials.txt), not this list. Each walk is bounded to 60 s; a folder that took
# longer says its list is partial.
set -u
M=${1:-}
[ -n "$M" ] && [ -e "$M" ] || { echo "written-since: no marker ($M)"; exit 2; }
H=$(cd "$HOME" && pwd -P)
T=$(getconf DARWIN_USER_TEMP_DIR 2>/dev/null)
walk() {
  # $1 folder, then find's own arguments. find writes to a file named after the marker (so the final filter drops it), and its own
  # status is read there: a pipe would hide the alarm's 142.
  d=$1; shift
  [ -d "$d" ] || return 0
  out="$M.walk"
  perl -e 'alarm 60; exec @ARGV' find "$d" "$@" ! -type d -newer "$M" -print > "$out" 2>/dev/null
  rc=$?
  while IFS= read -r f; do
    if [ -L "$f" ]; then echo "l $f"; elif [ -f "$f" ]; then echo "f $f"; else echo "o $f"; fi
  done < "$out"
  rm -f "$out"
  [ "$rc" -eq 142 ] && echo "written-since: $d timed out after 60 s: the list of $d is partial"
  return 0
}
{
  walk "$H" -maxdepth 1
  for sub in .config .local .cache .bun .npm .ssh bin; do
    walk "$H/$sub" \( -path "$H/.local/state/open-walnut" -o -path "$H/.local/share/open-walnut" \) -prune -o
  done
  walk /private/tmp \( -path /private/tmp/open-walnut \) -prune -o
  walk /private/var/tmp
  [ -n "$T" ] && walk "${T%/}"
} | sort -u | grep -v -F "$M"
exit 0
