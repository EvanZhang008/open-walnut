/**
 * The scripts on a pod for its copy outside the cluster (bucket.ts): POSIX sh, run over the pod's link.
 * The copy is two files: `talk` (the conversations) and `work` (for each repository in the task
 * directories: the commits on no remote, what is not committed, and the files git does not track nor
 * ignore; and the task directories' files outside any repository). Never the packages, the caches, or
 * anything of Walnut's own data.
 */

const ARCHIVE = 'tar --sort=name --mtime=@0 --owner=0 --group=0 --numeric-owner'

/** Builds both into a new folder. Prints `dir=`, then `talk=<sha256> <bytes>` and `work=<sha256> <bytes>` for each made; `bad=<why>` when the work is over $1 bytes. */
export const SAVE_BUILD = `set -u
export LC_ALL=C GIT_OPTIONAL_LOCKS=0
H=$(cd "$HOME" && pwd -P) || exit 3
T="$H/.local/state/open-walnut/tasks"
sum() { sha256sum < "$1" | cut -d' ' -f1; }
D=$(mktemp -d "$H/.walnut-save.XXXXXX") || exit 3
echo "dir=$D"
cd "$H"
set --  "$1"; MAX=$1
talk=''
for p in .claude/projects .codex/sessions; do [ -d "$p" ] && talk="$talk $p"; done
if [ -n "$talk" ]; then
  ${ARCHIVE} -cf - $talk 2>/dev/null | gzip -n > "$D/talk.tgz"
  echo "talk=$(sum "$D/talk.tgz") $(wc -c < "$D/talk.tgz" | tr -d ' ')"
fi
S="$D/work"; mkdir -p "$S/repos"
if [ -d "$T" ]; then
  find "$T" \\( -name node_modules -o -name .cache -o -name __pycache__ -o -name .venv \\) -prune -o -name .git -print -prune > "$D/git" 2>/dev/null
  while IFS= read -r g; do
    r=\${g%/.git}; rel=\${r#"$H"/}; o="$S/repos/$rel"; mkdir -p "$o"
    base=$(git -C "$r" config --get walnut.base 2>/dev/null || true)
    git -C "$r" rev-parse HEAD > "$o/head" 2>/dev/null || { rm -rf "$o"; continue; }
    git -C "$r" symbolic-ref -q --short HEAD > "$o/branch" 2>/dev/null || true
    git -C "$r" bundle create -q "$o/commits.bundle" --branches --tags --not --remotes $base 2>/dev/null || rm -f "$o/commits.bundle"
    git -C "$r" diff --binary HEAD > "$o/changes.patch" 2>/dev/null; [ -s "$o/changes.patch" ] || rm -f "$o/changes.patch"
    git -C "$r" ls-files -o --exclude-standard -z > "$o/untracked" 2>/dev/null
    if [ -s "$o/untracked" ]; then tar -C "$r" --null -T "$o/untracked" -cf "$o/untracked.tar" 2>/dev/null; fi
    rm -f "$o/untracked"
  done < "$D/git"
  find "$T" \\( -name node_modules -o -name .cache -o -name __pycache__ -o -name .venv \\) -prune -o -type d -exec test -e '{}/.git' \\; -prune -o -type f -print 2>/dev/null | sed "s|^$H/||" > "$D/files"
  if [ -s "$D/files" ]; then tar -C "$H" -T "$D/files" -cf "$S/files.tar" 2>/dev/null; fi
fi
n=$(du -sb "$S" | cut -f1)
if [ "$n" -gt "$MAX" ]; then echo "bad=its work to keep is $((n / 1048576)) MB"; exit 0; fi
${ARCHIVE} -C "$S" -cf - . | gzip -n > "$D/work.tgz"
echo "work=$(sum "$D/work.tgz") $(wc -c < "$D/work.tgz" | tr -d ' ')"
`

/** $1 the file, $2 the address it goes to. */
export const SAVE_PUT = `set -u
curl -fsS --retry 2 --max-time 900 -o /dev/null -T "$1" "$2"
`

/** $1 a folder SAVE_BUILD made: gone. */
export const SAVE_DROP = `case "$1" in "$HOME"/.walnut-save.*) rm -rf "$1" ;; esac`

/**
 * On a new pod: $1 talk's address, $2 work's, $3 the new checkout (its repository is put back on top
 * of it), $4 the task's branch. What is already there is kept. Prints `talk=1` and `work=<repositories>`
 * for what came back, `none` for a copy that is not there.
 */
export const RESTORE = `set -u
export LC_ALL=C
H=$(cd "$HOME" && pwd -P) || exit 3
D=$(mktemp -d "$H/.walnut-restore.XXXXXX") || exit 3
trap 'rm -rf "$D"' EXIT
# 404 (or a file address with no file, in tests): there is no copy. Anything else is an error.
get() { curl -fsS --retry 2 --max-time 900 -o "$2" "$1" 2>"$D/err" || { grep -qE ' 404|\(37\)' "$D/err" && return 1; cat "$D/err" >&2; exit 4; }; }
if get "$1" "$D/talk.tgz"; then tar -C "$H" --skip-old-files -xzf "$D/talk.tgz" && echo "talk=1"; else echo "none=talk"; fi
get "$2" "$D/work.tgz" || { echo "none=work"; exit 0; }
mkdir "$D/w"; tar -C "$D/w" -xzf "$D/work.tgz"
[ ! -f "$D/w/files.tar" ] || tar -C "$H" --skip-old-files -xf "$D/w/files.tar"
n=0
for o in $(cd "$D/w/repos" 2>/dev/null && find . -name head -type f | sed 's|^\\./||; s|/head$||'); do
  r="$H/$o"; s="$D/w/repos/$o"
  if [ ! -d "$r/.git" ]; then
    [ -f "$s/commits.bundle" ] || continue
    git clone -q "$s/commits.bundle" "$r" || continue
  elif [ -f "$s/commits.bundle" ]; then
    git -C "$r" fetch -q "$s/commits.bundle" '+refs/heads/*:refs/walnut-saved/*' || true
  fi
  head=$(cat "$s/head"); b=$(cat "$s/branch" 2>/dev/null || true)
  if git -C "$r" cat-file -e "$head^{commit}" 2>/dev/null; then
    if [ "$r" = "$3" ] && [ -z "$(git -C "$r" status --porcelain)" ]; then git -C "$r" checkout -q -B "\${b:-$4}" "$head"; fi
  fi
  [ ! -f "$s/changes.patch" ] || git -C "$r" apply --whitespace=nowarn "$s/changes.patch" 2>/dev/null || echo "patch_failed=$o"
  [ ! -f "$s/untracked.tar" ] || tar -C "$r" --skip-old-files -xf "$s/untracked.tar"
  n=$((n + 1))
done
echo "work=$n"
`
