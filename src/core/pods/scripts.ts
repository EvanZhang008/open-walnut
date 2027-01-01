/**
 * The scripts the leader runs on a pod and on the machine its code comes from (POSIX sh, run by
 * hosts/host-script.ts). Nothing here writes to the source checkout: the commits a pod lacks
 * leave it as a pack, with no ref made.
 */

/**
 * On the source host. $1 its checkout, $2 the ref of its newest main ('' : none known), $3 the
 * commit the pod already has ('' : none). Prints `sha=<commit>` and, when the pod lacks commits,
 * `pack=<file>`; `full=<words>` instead when the pack would be the whole history and the disk has no
 * room for one more copy of it (5 GB, or a tenth of a smaller disk, stays free). The commit: the newest main, or the checkout's own HEAD when that branch has
 * commits of its own from the last 14 days (a feature branch, a lead's copy).
 *
 * `objects_kb`: the KB of an object folder ($1, $2 how deep) and the ones it borrows from, five deep as
 * git follows them: its packs, and its loose files by 16 of their 256 folders, whose names are even
 * hashes. A count of every loose file took minutes on a big pile (integrations/git-loose-space.ts). A
 * size that cannot be read ends the script; it is never taken for no size.
 */
export const PICK_BASE = `
set -eu
objects_kb() (
  cd "$1" || exit 1
  n=1
  if [ -d pack ]; then n=$((n + $(du -sk pack | cut -f1))); fi
  for d in [0-9a-f]7; do if [ -d "$d" ]; then n=$((n + 16 * $(du -sk "$d" | cut -f1))); fi; done
  if [ -f info/alternates ] && [ "$2" -lt 5 ]; then
    while IFS= read -r a; do
      case "$a" in ''|'#'*) continue ;; esac
      if [ -d "$a" ]; then n=$((n + $(objects_kb "$a" $(($2 + 1))))); fi
    done < info/alternates
  fi
  echo "$n"
)
cd "$1"
top=$(git rev-parse --show-toplevel); cd "$top"
head=$(git rev-parse HEAD)
main=''
if [ -n "$2" ]; then main=$(git rev-parse -q --verify "$2^{commit}" || true); fi
sha=$head
if [ -n "$main" ]; then
  if git merge-base --is-ancestor "$head" "$main" 2>/dev/null; then sha=$main
  else
    age=$(( $(date +%s) - $(git log -1 --format=%ct "$head") ))
    if [ "$age" -gt 1209600 ]; then sha=$main; fi
  fi
fi
echo "sha=$sha"
have=''
if [ -n "$3" ] && git cat-file -e "$3^{commit}" 2>/dev/null; then have=$3; fi
if [ -n "$3" ] && [ -z "$have" ]; then echo "unknown=$3"; exit 0; fi
if [ "$sha" = "$have" ]; then exit 0; fi
if [ -z "$have" ]; then
  need=$(objects_kb "$(git rev-parse --git-path objects)" 0)
  if ! df -Pk "$HOME" | awk -v need="$need" 'NR==2 { keep=$2/10; if (keep>5242880) keep=5242880; ok=($4-need>=keep) } END { exit !ok }'; then
    echo "full=its disk has no room for a copy of the history ($((need / 1024)) MB)"; exit 0
  fi
fi
d=$(mktemp -d "\${HOME}/.walnut-pod-pack.XXXXXX")
trap 'rm -rf "$d"' EXIT
if [ -n "$have" ]; then printf '%s\\n^%s\\n' "$sha" "$have"; else printf '%s\\n' "$sha"; fi | git pack-objects --revs --thin --stdout -q > "$d/base.pack"
trap - EXIT
echo "pack=$d/base.pack"
`

/** On the source host, afterwards: drop the pack file ($1), only one this script's sibling made. */
export const DROP_PACK = `
case "$1" in "$HOME"/.walnut-pod-pack.*/base.pack) rm -f "$1"; rmdir "$(dirname "$1")" ;; esac
`

/** On a pod: the commit its image's checkout ~/repos/$1 is at, or nothing. */
export const SEED_HEAD = `git -C "$HOME/repos/$1" rev-parse -q --verify HEAD 2>/dev/null || true`

/**
 * On a pod. $1 repository name, $2 its URL, $3 the commit to work from ('' : the remote's default
 * branch), $4 a pack with it ('' : none), $5 the task's folder, $6 its branch.
 * Idempotent: a copy already there is kept as it is, and one still at work (asked twice, its answer lost
 * with the link) is waited for: `.copying` is held by this shell alone. Prints `cwd=` and `sha=`.
 */
export const MAKE_COPY = `
set -eu
seed="$HOME/repos/$1"; dest="$5/$1"
mkdir -p "$5" "$HOME/repos"
exec 9>"$5/.copying"; if command -v flock >/dev/null; then flock 9; fi
copy() {
if [ ! -d "$dest/.git" ]; then
  if [ ! -d "$seed/.git" ]; then git clone -q "$2" "$seed"; fi
  sha=$3
  if [ -n "$4" ]; then git -C "$seed" index-pack --stdin --fix-thin < "$4" >/dev/null; rm -f "$4"; fi
  if [ -z "$sha" ] || ! git -C "$seed" cat-file -e "$sha^{commit}" 2>/dev/null; then
    git -C "$seed" fetch -q origin
    sha=$(git -C "$seed" rev-parse -q --verify origin/HEAD 2>/dev/null || git -C "$seed" rev-parse FETCH_HEAD)
  fi
  # A branch for it: a later cleanup of the seed never drops what the copies borrow from it, and a
  # clone of a seed with a cut history, which git copies instead of sharing, takes branches only.
  git -C "$seed" update-ref "refs/heads/walnut-base-$sha" "$sha"
  rm -rf "$dest.tmp"
  git clone -q --shared --no-checkout "$seed" "$dest.tmp"
  git -C "$dest.tmp" remote remove origin
  git -C "$dest.tmp" remote add origin "$2"
  git -C "$dest.tmp" checkout -q -b "$6" "$sha"
  # Where its own commits begin: what a hand-over of them (a bundle) starts after.
  git -C "$dest.tmp" config walnut.base "$sha"
  mv "$dest.tmp" "$dest"
fi
}
copy "$@" 9>&-
echo "cwd=$dest"
echo "sha=$(git -C "$dest" rev-parse HEAD)"
`

/** Where a copy's setup keeps its output and, once it ended, its exit code. */
export const SETUP_DIR = '.git/walnut-setup'
const SETUP_MAX_S = 600

/**
 * On a pod. $1 the copy, $2 its setup command, which goes on after this ends: an install takes longer
 * than all the rest of an open, and a session reads and plans before it runs anything. Asked again, one
 * at work or ended is left alone, and one that was cut off (its lock is free, it never ended) runs again.
 */
export const START_SETUP = `
set -eu
cd "$1"; mkdir -p ${SETUP_DIR}
limit=''; if command -v timeout >/dev/null; then limit='timeout ${SETUP_MAX_S}'; fi
# A session of its own where there is setsid: this shell's group may be ended with this shell.
$(command -v setsid || true) sh -c '
  exec 8>"$2/lock"; if command -v flock >/dev/null; then flock -n 8 || exit 0; fi
  [ ! -e "$2/ended" ] || exit 0
  code=0; $3 bash -lc "$1" > "$2/log" 2>&1 || code=$?
  echo "$code" > "$2/code"; mv "$2/code" "$2/ended"
' sh "$2" ${SETUP_DIR} "$limit" > /dev/null 2>&1 < /dev/null &
`

/** In the copy: until its setup ended, or has had its time. At once where none runs. */
export const SETUP_WAIT = `for i in $(seq ${SETUP_MAX_S}); do [ -d ${SETUP_DIR} ] && [ ! -e ${SETUP_DIR}/ended ] || break; sleep 1; done`

export { WHAT_RUNS } from '../../providers/pod-what-runs.js'
/** Why a pod is busy (manager.ts busyReason) when the answer is over by itself: its Walnut server is being updated, or is just replaced. */
export const BUSY_UPDATING = 'its own Walnut server is being updated'
export const BUSY_UNSAID = 'it did not say what runs in it'

/** The `key=value` lines of a script's output. */
export function linesOf(stdout: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const l of stdout.split('\n')) { const m = /^([a-z]+)=(.*)$/.exec(l.trim()); if (m) out[m[1]] = m[2] }
  return out
}
