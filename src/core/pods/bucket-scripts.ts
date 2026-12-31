/**
 * The scripts on a pod for its copy outside the cluster (bucket.ts): POSIX sh, run over the pod's link.
 * The copy is two files: `talk` (the conversations) and `work` (for each repository in the task
 * directories, and each of the image's own in ~/repos something was done in: the commits a new clone of it would not bring, the stashes, what is not committed, and
 * the files git neither tracks nor ignores; and the task directories' files outside any repository).
 * Never the packages, the caches, or anything of Walnut's own data.
 *
 * A part is named only when it was packed whole and reads back whole: a full disk or a tar that failed
 * must never replace a good copy with a cut one.
 */

const SKIP = '\\( -name node_modules -o -name .cache -o -name __pycache__ -o -name .venv \\) -prune'
/** The same files give the same archive, so a part that did not change is not sent again. */
const TAR = 'tar --sort=name --mtime=@0 --owner=0 --group=0 --numeric-owner'

/**
 * $1 the most bytes of either part. Prints `dir=`, then for each part `talk=<sha256> <bytes>` or
 * `badtalk=<why>`, and the same for `work`. A part with nothing in it is not named. `shortwork=<what, and why>`:
 * named, and without that.
 */
export const SAVE_BUILD = `set -u
export LC_ALL=C GIT_OPTIONAL_LOCKS=0
MAX=$1
H=$(cd "$HOME" && pwd -P) || exit 3
T=.local/state/open-walnut/tasks
# What a run that was cut off left.
rm -rf "$H"/.walnut-save.*
D=$(mktemp -d "$H/.walnut-save.XXXXXX") || exit 3
echo "dir=$D"
cd "$H" || exit 3
part() {
  # $1 its name; $D/$1.tar was made with exit code $2.
  if [ "$2" != 0 ]; then echo "bad$1=it could not be packed whole"; rm -f "$D/$1.tar"; return; fi
  n=$(wc -c < "$D/$1.tar" | tr -d ' ')
  if [ "$n" -gt "$MAX" ]; then echo "bad$1=it is $((n / 1048576)) MB, more than is copied"; rm -f "$D/$1.tar"; return; fi
  if gzip -n < "$D/$1.tar" > "$D/$1.tgz" && gzip -t "$D/$1.tgz" 2>/dev/null; then
    echo "$1=$(sha256sum < "$D/$1.tgz" | cut -d' ' -f1) $(wc -c < "$D/$1.tgz" | tr -d ' ')"
  else echo "bad$1=it could not be packed whole"; fi
  rm -f "$D/$1.tar"
}
set --
for p in .claude/projects .codex/sessions; do [ ! -d "$p" ] || set -- "$@" "$p"; done
if [ $# -gt 0 ]; then
  # 1: a conversation grew while it was read. Its lines so far are whole or are read as cut.
  ${TAR} -cf "$D/talk.tar" "$@" 2>/dev/null; c=$?; [ "$c" != 1 ] || c=0
  part talk "$c"
fi
[ -d "$T" ] || exit 0
S="$D/work"; mkdir -p "$S/repos"; bad=0; short=''; broke=''; ask=60
export GIT_TERMINAL_PROMPT=0 GIT_SSH_COMMAND='ssh -o BatchMode=yes -o ConnectTimeout=20'
fits() {
  # What $D/revs names, of $r: at most half of what a part may be, and on the disk three times before it
  # goes: the pack, the part that holds it, and that part zipped. A git too old to say the size, or a file
  # missing, is left to the packing itself.
  need=$(git -C "$r" rev-list --objects --disk-usage --stdin < "$D/revs" 2>/dev/null) || need=0
  [ "$need" -le $((MAX / 2)) ] && df -Pk "$HOME" | awk -v need="$need" 'NR==2 { ok=($4>=3*need/1024) } END { exit !ok }'
}
# The commit an image's own checkout came with, which a new pod's image has: where its HEAD was when this home
# was filled, else the first it was ever at. With no log of it, nothing: too much is copied, never too little.
image() {
  git -C "$1" log -g --date=unix --format='%H %gd' HEAD 2>/dev/null | awk -v at="$(stat -c %Y .walnut-seeded 2>/dev/null || echo 0)" \
    '{ t = $2; gsub(/[^0-9]/, "", t); last = $1; if (!got && t + 0 <= at + 0) got = $1 } END { print got ? got : last }'
}
# The image's checkout that $1, a task's own copy or another worktree of it, was made from.
imaged() { g=$(git -C "$1" rev-parse --path-format=absolute --git-common-dir 2>/dev/null); echo "repos/$(basename "\${g%/.git}")"; }
came() (
  # The tags the image's own checkout $1 came with: as they are since this home was filled.
  [ -f .walnut-seeded ] && cd "$1/.git" 2>/dev/null || exit 0
  [ ! -f packed-refs ] || [ -n "$(find packed-refs -newer "$H/.walnut-seeded")" ] || grep ' refs/tags/' packed-refs
  find refs/tags -type f ! -newer "$H/.walnut-seeded" 2>/dev/null | while read -r f; do echo "$(cat "$f") $f"; done
)
tags() {
  # $D/tags: the tags made here, of $r, wherever they point; not those its image had, nor those its address has as
  # they are here. An address is asked once, and all of them for a minute; one that cannot be asked about counts
  # as made here. One whose own commit is gone here names nothing.
  : > "$D/tags"
  git -C "$r" for-each-ref --format='%(objectname) %(refname)' refs/tags > "$D/tags.all" 2>/dev/null; [ -s "$D/tags.all" ] || return 0
  sed 's/ .*/^{}/' "$D/tags.all" | git -C "$r" cat-file --batch-check 2>/dev/null | paste -d' ' - "$D/tags.all" | awk '$2 != "missing" { print $(NF-1), $NF }' | sort > "$D/tags.here"
  image_at=''; case "$r" in repos/*) image_at=$r ;; *) [ -z "$(git -C "$r" config --get walnut.base)" ] || image_at=$(imaged "$r") ;; esac
  if [ -n "$image_at" ]; then came "$image_at" | sort > "$D/tags.came"; comm -23 "$D/tags.here" "$D/tags.came" > "$D/tags.mine"; mv "$D/tags.mine" "$D/tags.here"; fi
  [ -s "$D/tags.here" ] || return 0
  there="$D/tags.$(printf %s "$URL" | cksum | tr ' ' -)"
  if [ ! -f "$there" ]; then
    : > "$there"; t=$(date +%s)
    if [ -n "$URL" ] && [ "$ask" -gt 0 ]; then timeout "$([ "$ask" -lt 30 ] && echo "$ask" || echo 30)" git ls-remote --tags "$URL" 2>/dev/null | tr '\\t' ' ' | sort > "$there"; fi
    ask=$((ask - $(date +%s) + t))
  fi
  comm -23 "$D/tags.here" "$there" > "$D/tags"
}
pack() {
  # What $D/names names of $r, as its bundle, when there is something. 1: it is too much. 2: it cannot be read whole
  # here. 3: git could not write it.
  git -C "$r" rev-list -n 1 --stdin < "$D/names" > "$D/any" 2>/dev/null || return 2
  # Or no commit, and a tag's own words.
  [ -s "$D/any" ] || { [ -s "$D/tags" ] && [ -n "$(git -C "$r" rev-list --objects --stdin < "$D/names" 2>/dev/null | head -n 1)" ]; } || return 0
  cp "$D/names" "$D/revs"; fits || return 1
  git -C "$r" bundle create -q "$o/commits.bundle" --stdin < "$D/names" 2>/dev/null || { rm -f "$o/commits.bundle"; return 3; }
}
without() { if [ "$1" = 1 ]; then short="$short$2, "; else broke="$broke$2, "; fi; }
real() { case "$1" in /*|.*|'~'*|file:*) return 1 ;; https://*|http://*|ssh://*|*@*:*) return 0 ;; *) return 1 ;; esac; }
from() {
  # $1 a repository. URL: where a new pod clones it from, by the remote NAME. HELD: the commits that clone has
  # for sure, of those here: the main branch there (any other can be gone by then, and a second remote is never
  # asked), and for a task's own copy the commit it began at, as far as the image's checkout has it. A clone of
  # a folder of this disk is followed to where that one came from. With no main branch known here, the remote
  # is asked what it has now: else a big repository's whole history would be sent each time.
  q=$1; URL=''; NAME=origin; HELD=''; k=0; all=''
  while [ -n "$q" ] && [ "$k" -lt 6 ]; do
    # A folder as written (x/., x/.git, ../x) is that checkout's own: its name finds the image's.
    k=$((k + 1)); q=$(git -C "$q" rev-parse --show-toplevel 2>/dev/null || (cd "\${q%/.git}" 2>/dev/null && pwd -P) || echo "$q")
    base=$(git -C "$q" config --get walnut.base 2>/dev/null || true)
    if [ -n "$base" ]; then
      # With no such checkout nothing says a new pod has it: a lead's commit is on no main branch.
      at=$(imaged "$q"); seed=$(image "$at"); [ -n "$seed" ] || seed=$(git -C "$at" rev-parse -q --verify refs/remotes/origin/HEAD 2>/dev/null || true)
      if [ -n "$seed" ]; then base=$(git -C "$q" merge-base "$base" "$seed" 2>/dev/null || true); else base=''; fi
      all="$all $base"
    fi
    case "$q" in "$H"/repos/*) all="$all $(image "$q")" ;; esac
    m=origin; u=$(git -C "$q" config --get remote.origin.url 2>/dev/null || true)
    if [ -z "$u" ]; then m=$(git -C "$q" remote 2>/dev/null | head -n 1); u=$(git -C "$q" config --get "remote.$m.url" 2>/dev/null || true); fi
    [ "$k" != 1 ] || [ -z "$m" ] || NAME=$m
    if real "$u"; then
      URL=$u; tips=''
      for b in HEAD main master; do tips="$tips $(git -C "$q" rev-parse -q --verify "refs/remotes/$m/$b^{commit}" 2>/dev/null || true)"; done
      [ -n "$(echo $tips)$base" ] || tips=$(timeout 30 git ls-remote --heads "$u" 2>/dev/null | cut -f1)
      all="$all $tips"
      break
    fi
    case "$u" in '') q='' ;; file:///*) q=\${u#file://} ;; /*) q=$u ;; '~/'*) q=$H/\${u#'~/'} ;; *) q=$q/$u ;; esac
  done
  for c in $all; do if git -C "$1" cat-file -e "$c^{commit}" 2>/dev/null; then HELD="$HELD $c"; fi; done
}
find "$T" ${SKIP} -o -name .git -print -prune > "$D/git" 2>/dev/null
for r in repos/*/.git; do [ ! -e "$r" ] || printf '%s\\n' "$r" >> "$D/git"; done
i=0
while IFS= read -r g; do
  r=\${g%/.git}; i=$((i + 1)); o="$S/repos/$i"; mkdir "$o"
  printf '%s\\n' "$r" > "$o/path"
  from "$r"; was=$(git -C "$r" config --get "remote.$NAME.url" 2>/dev/null || true)
  [ "$NAME" = origin ] || printf '%s\\n' "$NAME" > "$o/remote"
  [ -z "$URL" ] || printf '%s\\n' "$URL" > "$o/url"
  [ "$was" = "$URL" ] || printf '%s\\n' "$was" > "$o/origin"
  # Where its own commits begin: what is handed over from it starts after that.
  git -C "$r" config --get walnut.base > "$o/base" 2>/dev/null || rm -f "$o/base"
  git -C "$r" symbolic-ref -q HEAD 2>/dev/null | sed 's,^refs/heads/,,' > "$o/branch"; [ -s "$o/branch" ] || rm -f "$o/branch"
  # A bundle names no branch whose commits a clone brings.
  git -C "$r" for-each-ref --format='%(objectname) %(refname)' refs/heads > "$D/heads" 2>/dev/null || true
  # Walnut's own marks in the image's checkout, one for each copy made from it.
  case "$r" in repos/*) grep -v ' refs/heads/walnut-base-' "$D/heads" > "$o/heads" || true ;; *) mv "$D/heads" "$o/heads" ;; esac
  tags
  if git -C "$r" rev-parse -q --verify HEAD > "$o/head" 2>/dev/null; then at=HEAD
  else
    # On a branch with no commit yet: its files are told from the commit it was at before, when that is in the copy
    # or in a new clone, else from nothing.
    rm -f "$o/head"; at=$(tail -n 1 "$(git -C "$r" rev-parse --absolute-git-dir)/logs/HEAD" 2>/dev/null | cut -d' ' -f2)
    { [ -n "$at" ] && git -C "$r" rev-list -n 1 "$at" --not --exclude='walnut-base-*' --branches $HELD > "$D/any" 2>/dev/null && [ ! -s "$D/any" ]; } || at=$(git -C "$r" hash-object -t tree /dev/null)
    printf '%s\\n' "$at" > "$o/against"
  fi
  { [ "$at" != HEAD ] || echo HEAD; cut -d' ' -f2- "$o/heads" "$D/tags"; for c in $HELD; do echo "^$c"; done; } > "$D/names"
  pack; c=$?
  # Its tags go first: fetched ones count while an address does not answer, and one may stand on what is gone here.
  if [ "$c" != 0 ] && [ -s "$D/tags" ]; then
    without "$c" "the tags of $r"; grep -v '^refs/tags/' "$D/names" > "$D/revs"; mv "$D/revs" "$D/names"; : > "$D/tags"
    pack; c=$?
  fi
  # One repository goes without its commits, said now, and every other one is copied.
  case "$c" in 0) ;; 1) without 1 "the commits of $r ($((need / 1048576)) MB)" ;; 2) without 2 "the commits of $r" ;; *) bad=1 ;; esac
  # A bundle leaves out a tag at a commit the clone brings: each is named here, as the branches are.
  [ ! -s "$D/tags" ] || cp "$D/tags" "$o/tags"
  # Newest first, as its log keeps them. A pack of their own, over the branches the bundle brings: a
  # bundle holds only what a branch names.
  # One that cannot be packed is said when it is missed: it must not keep every later commit out of the copy.
  git -C "$r" log -g --format='%H %gs' refs/stash > "$o/stashes" 2>/dev/null || true
  if [ -s "$o/stashes" ]; then
    { cut -d' ' -f1 "$o/stashes"; sed 's/^[^^]/^&/' "$D/names"; } > "$D/revs"
    if fits; then
      git -C "$r" -c pack.threads=1 pack-objects --revs --stdout -q < "$D/revs" > "$o/stashes.pack" 2>/dev/null || rm -f "$o/stashes.pack"
    fi
  else rm -f "$o/stashes"; fi
  git -C "$r" diff --binary "$at" > "$o/changes.patch" 2>/dev/null || bad=1
  [ -s "$o/changes.patch" ] || rm -f "$o/changes.patch"
  # What of it is staged, so the new checkout's index says the same.
  [ -n "$(git -C "$r" ls-files -u)" ] || git -C "$r" diff --cached --binary "$at" > "$o/staged.patch" 2>/dev/null || bad=1
  [ -s "$o/staged.patch" ] || rm -f "$o/staged.patch"
  # The same twice is packed once.
  ! cmp -s "$o/changes.patch" "$o/staged.patch" || ln -f "$o/changes.patch" "$o/staged.patch"
  git -C "$r" ls-files -o --exclude-standard -z > "$D/new" 2>/dev/null || bad=1
  if [ -s "$D/new" ]; then tar -C "$r" --null -T "$D/new" -cf "$o/new.tar" 2>/dev/null || bad=1; fi
  # An image's own checkout nothing was done in: every pod has it.
  case "$r" in repos/*) [ -n "$(cd "$o" && ls | grep -E '^(commits.bundle|tags|stashes|changes.patch|staged.patch|new.tar)$')" ] || case "$short$broke" in *"the commits of $r ("*|*"the commits of $r,"*) ;; *) rm -rf "$o" ;; esac ;; esac
done < "$D/git"
# Not the marks of this pod's own start: on the next one they would say that all is back already.
find "$T" ${SKIP} -o -type d -exec test -e '{}/.git' \\; -prune -o -type f ! -regex "$T/[^/]*/\\.\\(copying\\|work-back\\(\\.lock\\|\\.tmp\\)?\\)" -print0 > "$D/files" 2>/dev/null
if [ -s "$D/files" ]; then tar --null -T "$D/files" -cf "$S/files.tar" 2>/dev/null || bad=1; fi
if [ "$bad" = 0 ]; then ${TAR} -C "$S" -cf "$D/work.tar" . 2>/dev/null; bad=$?; fi
rm -rf "$S"
part work "$bad"
why=''; [ -z "$short" ] || why="\${short%, }: too large to copy"
[ -z "$broke" ] || why="$why\${why:+; }\${broke%, }: it cannot be read whole there"
[ -z "$why" ] || echo "shortwork=$why"
`

/** $1 the file, $2 the address it goes to. */
export const SAVE_PUT = `set -u
curl -fsS --retry 2 --max-time 840 -o /dev/null -T "$1" "$2"
`

/** $1 a folder SAVE_BUILD made: gone. */
export const SAVE_DROP = `case "$1" in "$HOME"/.walnut-save.*) rm -rf "$1" ;; esac`

const GET = `set -u
export LC_ALL=C
H=$(cd "$HOME" && pwd -P) || exit 3
D=$(mktemp -d "$H/.walnut-restore.XXXXXX") || exit 3
trap 'rm -rf "$D"' EXIT
if command -v flock >/dev/null; then
  # Held while this runs; what one that was cut off left is held by nobody.
  exec 8>"$D/held.new"; flock 8; mv "$D/held.new" "$D/held"
  for d in "$H"/.walnut-restore.*/held; do [ "$d" = "$D/held" ] || ! flock -n "$d" true 2>/dev/null || rm -rf "\${d%/held}"; done
fi
curl -fsS --retry 2 --max-time 840 -o "$D/part.tgz" "$1" || exit 4
gzip -t "$D/part.tgz" || exit 5
`

const INTO = `into() {
  # The archive $1, in $2, but what the other words (tar's) leave out; what is there already is kept. Unpacked aside first, and each file put in its place whole:
  # cut off half way, it leaves no half file, which the next run would take for one that was there.
  from=$1; to=$2; shift 2
  rm -rf "$D/in"; mkdir "$D/in" && tar -C "$D/in" "$@" -xf "$from" || return 1
  sync -f "$D/in" 2>/dev/null || sync
  mkdir -p "$to" && { cp -rlP --update=none "$D/in/." "$to/" 2>/dev/null || cp -rlP -n "$D/in/." "$to/"; }
}
`

/** On a new pod: $1 the address of `talk`. What is there already is kept. */
export const RESTORE_TALK = `${GET}${INTO}
into "$D/part.tgz" "$H"
`

/** $1 the address of a part, $2 the folder it is unpacked in, as it is: a full path, or one in the home. */
export const RESTORE_BESIDE = `${GET}
case "$2" in /*) to=$2 ;; *) to="$H/$2" ;; esac
mkdir -p "$to" && tar -C "$to" -xzf "$D/part.tgz"
`

/**
 * On a new pod: $1 the address of `work`, $2 the new checkout, which its repository is put back on.
 * Prints `back=<repositories>`, and `lost=<what did not come back>` when something did not. Asked again
 * (its answer was lost with the link), it waits for the first and gives that one's answer. One that was cut
 * off with its machine is done over: nothing of the task runs before this has ended, so what it left half done
 * in a checkout (a file, a lock of git's) is this script's own, and is written again.
 */
export const RESTORE_WORK = `${GET}${INTO}
mkdir -p "$(dirname "$2")"; done="$(dirname "$2")/.work-back"
again=''; [ ! -f "$done.lock" ] || again=1
exec 9>"$done.lock"; if command -v flock >/dev/null; then flock 9; fi
if [ -f "$done" ]; then cat "$done"; exit 0; fi
mkdir "$D/w"; tar -C "$D/w" -xzf "$D/part.tgz" || exit 5
export GIT_TERMINAL_PROMPT=0 GIT_SSH_COMMAND='ssh -o BatchMode=yes -o ConnectTimeout=20'
n=0; lost=''
[ ! -f "$D/w/files.tar" ] || into "$D/w/files.tar" "$H" --anchored --no-wildcards-match-slash --exclude='.local/state/open-walnut/tasks/*/.work-back' --exclude='.local/state/open-walnut/tasks/*/.work-back.lock' --exclude='.local/state/open-walnut/tasks/*/.work-back.tmp' --exclude='.local/state/open-walnut/tasks/*/.copying' || lost='files of the task outside its repositories'
bring() {
  # A bundle has no HEAD when that was at a commit the clone brings: asked for, nothing of it would come.
  set -- '+refs/heads/*:refs/walnut-saved/heads/*' '+refs/tags/*:refs/walnut-saved/tags/*'
  [ -z "$(git -C "$r" bundle list-heads "$s/commits.bundle" HEAD 2>/dev/null)" ] || set -- "$@" '+HEAD:refs/walnut-saved/HEAD'
  git -C "$r" fetch -q --no-tags "$s/commits.bundle" "$@" 2>/dev/null
}
more() {
  # What the saved commits stand on and this checkout lacks: from its address, all of it when its history
  # is cut, then from the image's checkout, which may be ahead of the address.
  set --; [ "$(git -C "$r" rev-parse --is-shallow-repository 2>/dev/null)" != true ] || set -- --unshallow
  [ -z "$url" ] || git -C "$r" fetch -q --no-tags "$@" "$url" '+refs/heads/*:refs/walnut-from/net/*' 2>/dev/null || true
  for d in "$H/repos"/*/; do
    if [ -n "$url" ] && [ "$(git -C "$d" config --get remote.origin.url 2>/dev/null)" = "$url" ]; then git -C "$r" fetch -q --no-tags "$d" '+refs/heads/*:refs/walnut-from/image/*' 2>/dev/null || true; fi
  done
}
no() { lost="$lost\${lost:+; }$1 of $p"; }
aside() {
  # The branches here (\`way\`: and the tags) that $D/refs does not name: \`all\`, or \`way\`, those in the way of one it
  # does name (x, for x/y). They are the new checkout's own, with the clone's commits alone.
  git -C "$r" for-each-ref --format='%(refname)' refs/heads $([ "$1" = all ] || echo refs/tags) | awk -v all="$1" 'side == 1 { was[$2]; next } $1 in was { next }
    { hit = all == "all"; for (w in was) if (index(w, $1 "/") == 1 || index($1, w "/") == 1) hit = 1 } hit' side=1 "$D/refs" side=2 - > "$D/aside"
  while read -r ref; do
    if [ "$ref" = "$(git -C "$r" symbolic-ref -q HEAD)" ]; then [ "$1" = way ] && git -C "$r" checkout -q --detach 2>/dev/null || continue; fi
    git -C "$r" update-ref -d "$ref"
  done < "$D/aside"
}
back() {
  # $2, a branch or tag, at $1. The checkout stands on it only when it could not be put on it: its files stay as they
  # are. One another checkout of this repository stands on moves with that one's files.
  git -C "$r" cat-file -e "$1" || return 1
  if [ "$2" = "$(git -C "$r" symbolic-ref -q HEAD)" ]; then git -C "$r" checkout -q --detach || return 1
  else
    wt=$(git -C "$r" worktree list --porcelain | awk -v ref="branch $2" '/^worktree / { at = substr($0, 10) } $0 == ref { print at }')
    if [ -n "$wt" ] && [ -d "$wt" ]; then git -C "$wt" reset -q --keep "$1"; return; fi
  fi
  git -C "$r" update-ref "$2" "$1"
}
changes() {
  # What was not committed, by way of the index, which is then as it was. Only the files it names are written, and
  # over what is there only when an earlier run was cut off: else one in the way is not this script's.
  [ -n "$again" ] || git -C "$r" apply --check --whitespace=nowarn "$1" || return 1
  tree=$(git -C "$r" write-tree) && git -C "$r" apply --cached --whitespace=nowarn "$1" || return 1
  git -C "$r" diff --cached --name-only --no-renames --diff-filter=D -z "$tree" > "$D/gone"
  # A submodule's folder that is not empty stays, as git leaves it.
  (cd "$r" && xargs -0 -r rm -fd -- < "$D/gone"; xargs -0 -r dirname -z -- < "$D/gone" | sort -zu | xargs -0 -r rmdir -p --ignore-fail-on-non-empty --) 2>/dev/null
  (cd "$r" && xargs -0 -r sh -c 'for f; do [ ! -f "$f" ] && [ ! -L "$f" ] || exit 1; done' sh < "$D/gone") &&
    git -C "$r" diff --cached --name-only --no-renames --diff-filter=d -z "$tree" > "$D/put" && git -C "$r" checkout-index -q -f -z --stdin < "$D/put"; c=$?
  git -C "$r" read-tree "$tree" && git -C "$r" update-index -q --refresh
  return "$c"
}
for s in "$D/w/repos"/*/; do
  s=\${s%/}; [ -f "$s/path" ] || continue
  p=$(cat "$s/path"); r="$H/$p"; url=$(cat "$s/url" 2>/dev/null || true); was=$(cat "$s/origin" 2>/dev/null || true); m=$(cat "$s/remote" 2>/dev/null || echo origin)
  [ -z "$again" ] || [ ! -d "$r/.git" ] || find "$r/.git" -name '*.lock' -type f -exec rm -f {} +
  if [ ! -e "$r/.git" ]; then
    # Made aside, and there at once: a clone cut off would be taken for the checkout.
    rm -rf "$D/c"
    { [ -n "$url" ] && git clone -q --no-checkout -o "$m" --reference-if-able "$H/repos/$(basename "$url" .git)" --dissociate "$url" "$D/c" 2>/dev/null; } || { rm -rf "$D/c"; git init -q "$D/c"; }
    was=\${was:-$url}
    [ -z "$was" ] || git -C "$D/c" remote set-url "$m" "$was" 2>/dev/null || git -C "$D/c" remote add "$m" "$was" 2>/dev/null || true
    : > "$D/c/.git/walnut-made"; mkdir -p "$r"; mv "$D/c/.git" "$r/.git"
  fi
  made=''; [ ! -f "$r/.git/walnut-made" ] || made=1
  if [ -f "$s/commits.bundle" ]; then
    bring || { more; bring; } || no 'the commits'
  fi
  if [ ! -f "$s/head" ] && [ ! -f "$s/against" ]; then
    # A copy from before a branch with no commit yet was kept in it.
    [ -z "$made" ] || git -C "$r" checkout -q 2>/dev/null || true
  else
    h=$(cat "$s/head" 2>/dev/null || cat "$s/against"); b=$(cat "$s/branch" 2>/dev/null || true)
    # Every branch and tag the copy names, and where it was. The bundle's word is the later one (a commit made as it
    # was packed), and the only one in a copy from before \`heads\` or \`tags\` was kept.
    { cat "$s/heads" "$s/tags" 2>/dev/null; git -C "$r" for-each-ref --format='%(objectname) %(refname)' refs/walnut-saved/heads refs/walnut-saved/tags | sed 's, refs/walnut-saved/, refs/,'; } | awk '{ at[$2] = $1 } END { for (r in at) print at[r], r }' > "$D/refs"
    if [ ! -f "$s/head" ]; then at=''
    elif [ -n "$b" ]; then at=$(awk -v ref="refs/heads/$b" '$2 == ref { print $1 }' "$D/refs"); else at=$(git -C "$r" rev-parse -q --verify refs/walnut-saved/HEAD); fi
    h=\${at:-$h}
    ! { echo "$h"; cut -d' ' -f1 "$D/refs"; } | git -C "$r" cat-file --batch-check | grep -q ' missing$' || more
    aside way
    f=''; [ -z "$again" ] || f=-f
    if [ ! -f "$s/head" ]; then
      if git -C "$r" cat-file -e "$h^{commit}" 2>/dev/null; then git -C "$r" checkout -q $f --detach "$h" 2>/dev/null
      else git -C "$r" checkout -q --detach 2>/dev/null; git -C "$r" read-tree --reset -u "$h" 2>/dev/null; fi || no "the commit its files were at, $h,"
      git -C "$r" update-ref -d "refs/heads/$b"; git -C "$r" symbolic-ref HEAD "refs/heads/$b"
    elif [ -n "$b" ]; then git -C "$r" checkout -q $f -B "$b" "$h" 2>/dev/null || no "the branch it was on, $b (at $h),"
    else git -C "$r" checkout -q $f --detach "$h" 2>/dev/null || no "the commit it was at, $h,"; fi
    # When that failed: a clone made here has no files until a checkout, and every one would read as deleted; and what
    # a run cut off left in its files and its index is written over all the same.
    if [ -f "$s/head" ] && { [ -n "$again" ] || { [ -n "$made" ] && [ ! -f "$r/.git/index" ]; }; }; then git -C "$r" checkout -q $f 2>/dev/null; fi
    # The new checkout has some of these names already, at its own start (main, its task's branch): they go back too.
    git -C "$r" for-each-ref --format='%(objectname) %(refname)' refs/heads refs/tags | awk 'side == 1 { here[$2] = $1; next } here[$2] != $1' side=1 - side=2 "$D/refs" > "$D/move"
    while read -r id ref; do
      back "$id" "$ref" 2>/dev/null || case "$ref" in "refs/heads/$b") ;; refs/heads/*) no "the branch \${ref#refs/heads/} (at $id)" ;; *) no "the tag \${ref#refs/tags/} (at $id)" ;; esac
    done < "$D/move"
    # Its own commits begin where they did, not where this new checkout does: else what it stands on (a lead's commits,
    # its own that landed under other names) would be handed over as its own.
    if [ -s "$s/base" ]; then
      c=$(cat "$s/base"); { git -C "$r" cat-file -e "$c^{commit}" && git -C "$r" config walnut.base "$c"; } 2>/dev/null || no "where its own commits begin, walnut.base $c,"
    elif git -C "$r" config --get walnut.base >/dev/null; then no 'where its own commits begin (set walnut.base before you hand them over)'; fi
    # The clone's own main branch, when there was none here: it would be sent in every copy from now on.
    [ -z "$made" ] || [ ! -f "$s/heads" ] || aside all
  fi
  if [ -f "$s/stashes" ]; then
    tac "$s/stashes" > "$D/stashes"
    { [ -f "$s/stashes.pack" ] && git -C "$r" index-pack --stdin < "$s/stashes.pack" >/dev/null 2>&1; } || { no 'the stashes'; : > "$D/stashes"; }
    while read -r id m; do
      # There already when an earlier run of this was cut off.
      if git -C "$r" log -g --format=%H refs/stash 2>/dev/null | grep -qx "$id"; then continue; fi
      { git -C "$r" rev-list --quiet --objects "$id" --not --all && git -C "$r" stash store -q -m "$m" "$id"; } 2>/dev/null || no "the stash \"$m\""
    done < "$D/stashes"
  fi
  [ ! -f "$s/changes.patch" ] || changes "$s/changes.patch" 2>/dev/null || { cp "$s/changes.patch" "$r.uncommitted.patch"; no 'the uncommitted changes (kept beside it as a .uncommitted.patch)'; }
  [ ! -f "$s/staged.patch" ] || git -C "$r" apply --cached --whitespace=nowarn "$s/staged.patch" 2>/dev/null || no 'which changes were staged'
  git -C "$r" for-each-ref --format='delete %(refname)' refs/walnut-from refs/walnut-saved | git -C "$r" update-ref --stdin 2>/dev/null || true
  [ ! -f "$s/new.tar" ] || into "$s/new.tar" "$r" || no 'the new files'
  rm -f "$r/.git/walnut-made" 2>/dev/null
  n=$((n + 1))
done
{ echo "back=$n"; [ -z "$lost" ] || echo "lost=$lost"; } > "$done.tmp"
sync -f "$H" 2>/dev/null || sync
mv "$done.tmp" "$done"; cat "$done"
`
