/**
 * What closing.ts asks of a pod and of the hosts its repositories come from before a pod's disk is
 * deleted. Each is one POSIX sh script run over the host's link (host-script.ts) that changes
 * nothing but remote-tracking refs, prints tab-separated records and ends with `done`: an output
 * without its `done`, or a record `bad`, is an answer that is not known, and keeps the pod.
 */

/** Commits read per repository, newest first; a history longer than this must be proven by its newest ones. */
export const COMMITS_MAX = 300
export const REPOS_MAX = 60
/** How far back a commit landed under another hash is looked for. */
export const TWIN_DAYS = 60

/** git free of what a host's own settings change in an answer or in a patch (its id must be the same everywhere). */
const GIT_HEAD = `set -u
export LC_ALL=C GIT_OPTIONAL_LOCKS=0 GIT_TERMINAL_PROMPT=0 GIT_ASKPASS= SSH_ASKPASS_REQUIRE=never
export GIT_SSH_COMMAND='ssh -o BatchMode=yes -o ConnectTimeout=20'
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_COMMON_DIR GIT_OBJECT_DIRECTORY SSH_ASKPASS
unset -f git 2>/dev/null || :
W=$(mktemp -d) || exit 3
trap 'rm -rf "$W"' EXIT
written() {
  # $1 the repository, then what git log lists: "written <commit> <time> <title>" of each.
  r_=$1; shift
  git -C "$r_" -c core.quotePath=false -c log.showSignature=false -c i18n.logOutputEncoding=UTF-8 log --no-merges --format='written%x09%H%x09%at%x09%s' "$@"
}
changes() {
  # $1 the repository, then the files, or none for all. Of each commit in $W/listed, for each file it changed, "part <commit> <exact> <own>":
  # the id of that file's change with the three lines around it, and the id of the lines it added and removed
  # alone, which a land beside an edit made meanwhile keeps (-: none).
  r_=$1; shift
  [ -s "$W/listed" ] || return 0
  for u_ in 3 0; do
    git --literal-pathspecs -C "$r_" -c core.quotePath=false -c log.showSignature=false log --no-merges --format='commit %H' -p --binary --full-index -U$u_ \\
      --submodule=short --ignore-submodules=none --diff-algorithm=myers --src-prefix=a/ --dst-prefix=b/ --no-renames --no-color --no-ext-diff --no-textconv --no-walk=unsorted --stdin -- "$@" < "$W/listed" > "$W/patch" || return 1
    # Each file's change as a commit of its own to patch-id, under a number as long as a commit's name. No line of a file's text starts a line here.
    : > "$W/of"
    awk -v of="$W/of" '/^commit [0-9a-f]+$/ { c = $2; next } /^diff --git / { k = sprintf("%0" length(c) "d", ++n); print "commit " k; print k, c > of } { print }' "$W/patch" > "$W/each" || return 1
    git -C "$r_" patch-id --verbatim < "$W/each" > "$W/ids" || return 1
    awk 'f == 1 { id[$2] = $1; next } { print $2 "\\t" (($1 in id) ? id[$1] : "-") }' f=1 "$W/ids" f=2 "$W/of" > "$W/u$u_" || return 1
  done
  cut -f1 "$W/u3" > "$W/c3"; cut -f1 "$W/u0" | cmp -s "$W/c3" - || return 1
  cut -f2 "$W/u0" | paste "$W/u3" - | sed 's/^/part	/'
}
`

/**
 * Every git repository under the home: what only its working copy holds, and its newest commits.
 *   home <path> | repo <path> | remote <url> | dirty <n> | stash <n> | op <name> | hidden <n>
 *   tip <sha> | commit <sha> [parents] | more | written <sha> <time> <title> | bare <path>
 *   bad <why> | end | done
 */
export const SCAN_SCRIPT = `${GIT_HEAD}
N=$1; MAXR=$2
H=$(cd "$HOME" && pwd -P) || exit 3
printf 'home\\t%s\\n' "$H"
walk() {
  find "$H" \\( -name node_modules -o -path "$H/.cache" -o -path "$H/.bun" -o -path "$H/.npm" -o -path "$H/lost+found" -o -path "$H/.walnut-pod" -o -path "$H/.walnut-pod.moved-*" \\) -prune -o "$@"
}
walk -name .git -print -prune > "$W/git" 2> "$W/err" || printf 'bad\\tthe home could not be searched whole: %s\\n' "$(head -n 1 "$W/err" | tr '\\t' ' ')"
walk -name .git -prune -o -type f -name HEAD -print > "$W/heads" 2>/dev/null || printf 'bad\\tthe home could not be searched whole\\n'
while IFS= read -r h; do
  d=\${h%/HEAD}
  if [ -d "$d/objects" ] && [ -d "$d/refs" ] && [ -n "$(git -C "$d" for-each-ref --count=1 2>/dev/null || echo unreadable)" ]; then printf 'bare\\t%s\\n' "$d"; fi
done < "$W/heads"
n=$(wc -l < "$W/git"); if [ "$n" -gt "$MAXR" ]; then printf 'bad\\tmore than %s repositories\\n' "$MAXR"; echo done; exit 0; fi
one() {
  r=$1
  [ "$(git -C "$r" rev-parse --is-inside-work-tree 2>/dev/null)" = true ] || { echo 'bad	git cannot read it'; return; }
  git -C "$r" config --get-regexp '^remote\\..*\\.url$' 2>/dev/null | while read -r k u; do printf 'remote\\t%s\\n' "$u"; done
  for o in rebase-merge rebase-apply MERGE_AUTOSTASH MERGE_HEAD CHERRY_PICK_HEAD REVERT_HEAD sequencer; do
    p=$(git -C "$r" rev-parse --git-path "$o") || { echo 'bad	git cannot read it'; return; }
    case "$p" in /*) ;; *) p=$r/$p ;; esac
    if [ -e "$p" ] || [ -L "$p" ]; then printf 'op\\t%s\\n' "$o"; fi
  done
  git -C "$r" status --porcelain -z --untracked-files=normal --ignore-submodules=none > "$W/st" 2>/dev/null || { echo 'bad	its status could not be read'; return; }
  c=0
  tr '\\0' '\\n' < "$W/st" > "$W/st2"
  while IFS= read -r l; do
    case "$l" in
      '') ;;
      # An untracked link holds nothing of its own.
      '?? '*) q=\${l#'?? '}; [ -L "$r/\${q%/}" ] || c=$((c + 1)) ;;
      *) c=$((c + 1)) ;;
    esac
  done < "$W/st2"
  [ "$c" = 0 ] || printf 'dirty\\t%s\\n' "$c"
  # A file git was told to overlook would hide its change from the status.
  git -C "$r" -c core.quotePath=false ls-files -v > "$W/ls" 2>/dev/null || { echo 'bad	its files could not be listed'; return; }
  grep '^[a-zS] ' "$W/ls" > "$W/ls2" || :
  c=0
  while IFS= read -r l; do case "$l" in S*) [ ! -e "$r/\${l#??}" ] || c=$((c + 1)) ;; *) c=$((c + 1)) ;; esac; done < "$W/ls2"
  [ "$c" = 0 ] || printf 'hidden\\t%s\\n' "$c"
  git -C "$r" stash list > "$W/stash" 2>/dev/null || { echo 'bad	its stash could not be read'; return; }
  [ ! -s "$W/stash" ] || printf 'stash\\t%s\\n' "$(wc -l < "$W/stash" | tr -d ' ')"
  git -C "$r" for-each-ref --format='%(objectname)' refs/heads > "$W/tips" || { echo 'bad	its branches could not be listed'; return; }
  git -C "$r" rev-parse --verify -q 'HEAD^{commit}' >> "$W/tips" || :
  sort -u "$W/tips" > "$W/tips2"
  # A commit only a tag names is as much its own as one on a branch: each such tag's, with its parents.
  git -C "$r" for-each-ref --format='%(objectname) %(*objectname)' refs/tags | tr ' ' '\\n' | sort -u > "$W/tn" || { echo 'bad	its tags could not be listed'; return; }
  if [ -s "$W/tn" ]; then
    git -C "$r" rev-list --parents --tags --not $(cat "$W/tips2") > "$W/tt" || { echo 'bad	its tags could not be read'; return; }
    awk 'NR == FNR { t[$1]; next } $1 in t' "$W/tn" "$W/tt" > "$W/tc"
    [ "$(wc -l < "$W/tc")" -le 1000 ] || { echo 'bad	more than 1000 tags'; return; }
    sed 's/ .*//;s/^/tip	/' "$W/tc"; sed 's/ /	/;s/^/commit	/' "$W/tc"
    sed 's/ .*//' "$W/tc" > "$W/listed"
    [ ! -s "$W/listed" ] || written "$r" --no-walk=unsorted --stdin < "$W/listed" || { echo 'bad	its tags could not be read'; return; }
  fi
  [ -s "$W/tips2" ] || return
  [ "$(wc -l < "$W/tips2")" -le 100 ] || { echo 'bad	more than 100 branches'; return; }
  sed 's/^/tip	/' "$W/tips2"
  git -C "$r" rev-list --parents --topo-order --max-count=$((N + 1)) --stdin < "$W/tips2" > "$W/revs" || { echo 'bad	its commits could not be listed'; return; }
  head -n "$N" "$W/revs" | sed 's/ /	/;s/^/commit	/'
  [ "$(wc -l < "$W/revs")" -le "$N" ] || echo more
  head -n "$N" "$W/revs" | sed 's/ .*//' > "$W/listed"
  written "$r" --no-walk=unsorted --stdin < "$W/listed" || { echo 'bad	its commits could not be read'; return; }
}
while IFS= read -r g; do
  case "$g" in *'	'*) printf 'bad\\ta folder name with a tab\\n'; continue ;; esac
  printf 'repo\\t%s\\n' "\${g%/.git}"
  one "\${g%/.git}"
  echo end
done < "$W/git"
echo done
`

/**
 * What these commits of a repository changed. Args: <repository> <shas...>
 *   part <sha> <exact> <own> | file <sha> <path> | bad <why> | done
 */
export const CHANGES_SCRIPT = `${GIT_HEAD}
R=$1; shift
printf '%s\\n' "$@" > "$W/listed"
changes "$R" || { echo 'bad	its changes could not be read'; exit 0; }
git -C "$R" -c core.quotePath=false -c log.showSignature=false log --no-merges --no-renames --ignore-submodules=none --format='commit %H' --name-only --no-walk=unsorted --stdin < "$W/listed" > "$W/names" || { echo 'bad	its changes could not be read'; exit 0; }
awk '/^commit [0-9a-f]+$/ { s = $2; next } NF { print "file\\t" s "\\t" $0 }' "$W/names"
echo done
`

/**
 * Which of these commits a branch of another host's checkout holds, and what the commits changed that landed
 * on it lately and were written in one of these seconds, or else that touch one of these files (in those files).
 * Args: <checkout> <ref> <days> <n> <n shas> <m> <m times> <paths...>
 *   held <sha> | part <sha> <exact> <own> | written <sha> <time> <title> | done
 */
export const SOURCE_SCRIPT = `${GIT_HEAD}
R=$1; REF=$2; DAYS=$3; n=$4; shift 4
: > "$W/want"
while [ "$n" -gt 0 ]; do printf '%s\\n' "$1" >> "$W/want"; shift; n=$((n - 1)); done
git -C "$R" rev-parse --verify -q "$REF^{commit}" > /dev/null || { echo 'bad	the branch is not there'; exit 0; }
git -C "$R" rev-list "$REF" > "$W/all" || { echo 'bad	its commits could not be listed'; exit 0; }
grep -Fx -f "$W/want" "$W/all" | sed 's/^/held	/' || :
n=$1; shift; : > "$W/times"
while [ "$n" -gt 0 ]; do printf '%s\\n' "$1" >> "$W/times"; shift; n=$((n - 1)); done
if [ -s "$W/times" ]; then
  written "$R" --since="$DAYS days ago" "$REF" > "$W/log" || { echo 'bad	its changes could not be read'; exit 0; }
  awk -F '\\t' 'NR == FNR { want[$0]; next } $3 in want' "$W/times" "$W/log" > "$W/written"
elif [ $# -gt 0 ]; then
  # With the files named to git, this walk takes minutes: it lists what each commit touched, and they are picked here.
  printf '%s\\n' "$@" > "$W/files"
  written "$R" --name-only --no-renames --since="$DAYS days ago" "$REF" > "$W/log" || { echo 'bad	its changes could not be read'; exit 0; }
  awk 'NR == FNR { want[$0]; next } /^written\\t/ { w = $0; next } w != "" && ($0 in want) { print w; w = "" }' "$W/files" "$W/log" > "$W/written"
else echo done; exit 0; fi
cut -f2 "$W/written" > "$W/listed"
changes "$R" "$@" || { echo 'bad	its changes could not be read'; exit 0; }
cat "$W/written"
echo done
`

/**
 * Which of these commits a real remote (https or ssh, never a folder on this disk) does not hold,
 * after a fetch that also drops branches the remote no longer has. Args: <repository> <shas...>
 *   fetched <name> | failed <name> | left <sha> | done
 */
export const REMOTE_SCRIPT = `${GIT_HEAD}
R=$1; shift
: > "$W/not"; : > "$W/tagged"
for s in "$@"; do printf '%s\\n' "$s"; done > "$W/in"
for m in $(git -C "$R" remote); do
  u=$(git -C "$R" remote get-url "$m") || continue
  case "$u" in https://*|http://*|ssh://*) ;; /*|.*|~*|file:*) continue ;; *@*:*) ;; *) continue ;; esac
  if timeout 150 git -C "$R" fetch -q --prune --no-tags --no-recurse-submodules "$m" "+refs/heads/*:refs/remotes/$m/*" > /dev/null 2>&1; then
    printf 'fetched\\t%s\\n' "$m"; printf '%s\\n' "$m" >> "$W/not"
    # What its tags hold is there too. One that cannot be asked holds nothing here.
    timeout 60 git -C "$R" ls-remote --tags "$m" 2>/dev/null | cut -f1 | while read -r t; do if git -C "$R" cat-file -e "$t^{commit}" 2>/dev/null; then echo "^$t"; fi; done >> "$W/tagged"
  else printf 'failed\\t%s\\n' "$m"; fi
done
{ cat "$W/in" "$W/tagged"; while IFS= read -r m; do git -C "$R" for-each-ref --format='^%(objectname)' "refs/remotes/$m"; done < "$W/not"; } > "$W/q"
git -C "$R" rev-list --stdin < "$W/q" > "$W/left" || { echo 'bad	its commits could not be compared'; exit 0; }
grep -Fx -f "$W/in" "$W/left" | sed 's/^/left	/' || :
echo done
`

/**
 * The files to keep: every engine transcript with what lies beside it, everything in the task
 * directories outside git checkouts, and those of the named files (args) that exist and that git
 * does not hold. `file <sha256> <bytes> <path> | bad <why> | done`
 */
export const FILES_SCRIPT = `set -u
export LC_ALL=C
H=$(cd "$HOME" && pwd -P) || exit 3
W=$(mktemp -d) || exit 3
trap 'rm -rf "$W"' EXIT
sum() { if command -v sha256sum > /dev/null 2>&1; then sha256sum < "$1"; else shasum -a 256 < "$1"; fi; }
ALL=$1; shift
: > "$W/l"
if [ "$ALL" = all ]; then
  for d in "$H/.claude/projects" "$H/.codex/sessions"; do [ ! -d "$d" ] || find "$d" -type f -print >> "$W/l" || printf 'bad\\t%s could not be listed\\n' "$d"; done
  d="$H/.local/state/open-walnut/tasks"
  [ ! -d "$d" ] || find "$d" \\( -name node_modules -o -name .cache -o -name __pycache__ -o -name .venv \\) -prune -o -type d -exec test -e '{}/.git' \\; -prune -o -type f -print >> "$W/l" || printf 'bad\\tthe task directories could not be listed\\n'
fi
for p in "$@"; do
  [ -f "$p" ] || continue
  a=$(cd "$(dirname "$p")" && pwd -P)/$(basename "$p")
  case "$a" in "$H"/*) ;; *) continue ;; esac
  case "$a" in */node_modules/*|"$H"/.cache/*|"$H"/.bun/*|"$H"/.npm/*) continue ;; esac
  # A file git tracks is in the commits, which are judged on their own.
  if git -C "$(dirname "$a")" ls-files --error-unmatch -- "$(basename "$a")" > /dev/null 2>&1; then continue; fi
  printf '%s\\n' "$a" >> "$W/l"
done
sort -u "$W/l" > "$W/l2"
if [ "$(wc -l < "$W/l2")" -gt 8000 ]; then printf 'bad\\tmore than 8000 files to keep\\n'; echo done; exit 0; fi
while IFS= read -r p; do
  case "$p" in *'	'*) printf 'bad\\ta file name with a tab\\n'; continue ;; esac
  s=$(sum "$p" 2> /dev/null) && b=$(wc -c < "$p") || { printf 'bad\\t%s could not be read\\n' "$p"; continue; }
  printf 'file\\t%s\\t%s\\t%s\\n' "\${s%% *}" "$(echo $b)" "$p"
done < "$W/l2"
echo done
`
