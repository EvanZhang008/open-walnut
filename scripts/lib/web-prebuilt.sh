# shellcheck shell=bash
# A web bundle (the output of `vite build` in web/) another machine already built of the exact tree
# this checkout holds: a land check on a build host runs that very build of the tree it lands, with
# the same bun, and its output is byte for byte what the deploy would build (2026-12-18: all 872
# files of 2d6c828702 alike). The deploy takes it instead of building again: the build costs the
# machine that serves production 5.4 to 5.7 GB of memory and 3 to 5 minutes of CPU.
#
# A bundle is WALNUT_WEB_PREBUILT_DIR/<tree>.tgz (default ~/.cache/open-walnut/web-bundles), a
# gzipped tar of the build's output folder holding one more file, .walnut-web-prebuilt, with the
# lines `tree <tree id>` and `bun <version>`. It is taken only while every one of these holds;
# anything else builds as before:
#   - the checkout is its HEAD unchanged (no change, no new file that is not ignored), and the
#     tree of HEAD is the bundle's;
#   - the bun that would run the build is the bundle's version;
#   - every entry is a plain file or folder at a relative path inside the output folder.
#
# Two builds share about three quarters of their bytes, so a bundle also comes as what changed since
# another whole one in the folder (2026-12-23: 80 whole ones of 23 MB in ten hours, 1.8 GB written):
# <tree>.from.<base tree>.part.tgz, the changed files, the same .walnut-web-prebuilt, and
# .walnut-web-files with the hash and path of every file of the whole. The base is never a part itself,
# and the folder made of the two is taken only when it holds exactly those files.
walnut_web_prebuilt_dir() { printf '%s\n' "${WALNUT_WEB_PREBUILT_DIR:-${XDG_CACHE_HOME:-$HOME/.cache}/open-walnut/web-bundles}"; }

# The bundle of tree $2 in folder $1: the whole one, else a part whose base is there; else nothing.
walnut_web_prebuilt_file() {
  local f base
  if [[ -f "$1/$2.tgz" && ! -L "$1/$2.tgz" ]]; then printf '%s\n' "$1/$2.tgz"; return 0; fi
  for f in "$1/$2.from."*.part.tgz; do
    base="${f##*.from.}"; base="${base%.part.tgz}"
    [[ -f "$f" && ! -L "$f" && "$base" =~ ^[0-9a-f]{40}$ && -f "$1/$base.tgz" && ! -L "$1/$base.tgz" ]] || continue
    printf '%s\n' "$f"; return 0
  done
  return 1
}

# "<hash> <path>" of every file under $1 but the two notes, sorted.
walnut_web_files() {
  (
    cd "$1" || exit 1
    names=$(find . -type f ! -path ./.walnut-web-prebuilt ! -path ./.walnut-web-files | LC_ALL=C sort)
    # Whole paths: inside a checkout, where the deploy unpacks, git reads the ones on stdin from its top.
    hashes=$(while IFS= read -r n; do printf '%s\n' "$PWD/${n#./}"; done <<<"$names" | git hash-object --no-filters --stdin-paths) || exit 1
    paste -d ' ' <(printf '%s\n' "$hashes") <(printf '%s\n' "$names") | LC_ALL=C sort
  )
}

# $1 = a whole bundle, $2 = the whole one it is told from (<tree>.tgz, its name says which), $3 = the
# part to write. 1 when it could not.
walnut_web_part_make() {
  local base tmp rc=0
  base="${2##*/}"; base="${base%.tgz}"
  [[ "$base" =~ ^[0-9a-f]{40}$ ]] || return 1
  tmp=$(mktemp -d "$3.XXXXXX") || return 1
  mkdir "$tmp/new" "$tmp/old" && tar -xzf "$1" -C "$tmp/new" && tar -xzf "$2" -C "$tmp/old" \
    && walnut_web_files "$tmp/new" > "$tmp/new.files" && walnut_web_files "$tmp/old" > "$tmp/old.files" \
    && LC_ALL=C comm -23 "$tmp/new.files" "$tmp/old.files" | cut -d ' ' -f 2- > "$tmp/changed" \
    && [[ -f "$tmp/new/.walnut-web-prebuilt" ]] && cp "$tmp/new.files" "$tmp/new/.walnut-web-files" \
    && printf '%s\n' ./.walnut-web-prebuilt ./.walnut-web-files >> "$tmp/changed" \
    && tar -czf "$tmp/part" -C "$tmp/new" -T "$tmp/changed" && mv -f "$tmp/part" "$3" || rc=1
  rm -rf "$tmp"
  return $rc
}

# Every entry of tar $1 is relative, inside the folder, and a plain file or folder: no link, device or ../.
walnut_web_tar_plain() {
  local f=$1 list line
  list=$(tar -tvzf "$f" 2>/dev/null) || { echo "web bundle: $f does not read as a tar; building here." >&2; return 1; }
  while IFS= read -r line; do
    case ${line:0:1} in -|d) ;; *) echo "web bundle: $f holds an entry that is not a file or folder; building here." >&2; return 1 ;; esac
  done <<<"$list"
  while IFS= read -r line; do
    case $line in
      /*|..|../*|*/../*|*/..) echo "web bundle: $f holds a path outside its folder ($line); building here." >&2; return 1 ;;
    esac
  done < <(tar -tzf "$f")
}

# The part $1 unpacked over its base $2 in $3: the files of the base the whole one lacks go, and what
# is left must be the whole one's files exactly.
walnut_web_part_unpack() {
  local line
  tar -xzf "$2" -C "$3" 2>/dev/null && rm -f "$3/.walnut-web-prebuilt" "$3/.walnut-web-files" \
    && tar -xzf "$1" -C "$3" 2>/dev/null && [[ -f "$3/.walnut-web-files" ]] || return 1
  while IFS= read -r line; do rm -f "$3/${line#* }"; done < <(walnut_web_files "$3" | LC_ALL=C comm -23 - "$3/.walnut-web-files")
  [[ "$(walnut_web_files "$3")" == "$(cat "$3/.walnut-web-files")" ]] || return 1
  find "$3" -mindepth 1 -type d -empty -delete 2>/dev/null || true
  rm -f "$3/.walnut-web-files"
}

# A fetch of the bundle of tree $1 still on its way is marked by <tree>.pending in the same folder
# (the tool that fetches it writes the mark first and removes it once the .tgz is in place or it
# gave up). Waits while that mark is there and younger than WALNUT_WEB_PREBUILT_PENDING_MAX_SECS
# (1500), at most WALNUT_WEB_PREBUILT_WAIT (20 s): time for a copy on its last yards, no more. A deploy starts
# minutes after its land since 2026-12-23, before that build is done: one waited the whole 300 s of then for
# nothing and built here in 74 s, as the seven deploys before it had (1 to 3 minutes each).
walnut_web_prebuilt_wait() {
  local tree=$1 d pend at now start=$SECONDS wait="${WALNUT_WEB_PREBUILT_WAIT:-20}" max="${WALNUT_WEB_PREBUILT_PENDING_MAX_SECS:-1500}" poll="${WALNUT_WEB_PREBUILT_POLL_SECS:-5}"
  [[ "$wait" =~ ^[0-9]+$ ]] || wait=20
  [[ "$max" =~ ^[0-9]+$ ]] || max=1500
  [[ "$poll" =~ ^[0-9]+$ ]] && (( poll > 0 )) || poll=5
  d=$(walnut_web_prebuilt_dir); pend="$d/$tree.pending"
  [[ -f "$pend" ]] && ! walnut_web_prebuilt_file "$d" "$tree" > /dev/null || return 0
  at=$(stat -c %Y "$pend" 2>/dev/null || stat -f %m "$pend" 2>/dev/null || echo 0)
  now=$(date +%s)
  (( now - at < max )) || return 0
  echo "web bundle: the build of tree ${tree:0:12} made on another machine is on its way; waiting for it (at most ${wait}s)." >&2
  while (( SECONDS - start < wait )) && [[ -f "$pend" ]] && ! walnut_web_prebuilt_file "$d" "$tree" > /dev/null; do sleep "$poll"; done
  walnut_web_prebuilt_file "$d" "$tree" > /dev/null || echo "web bundle: it did not come; building here." >&2
}

# $1 = the repo root: prints the bundle of its tree and returns 0, or returns 1 (and says why on
# stderr when there is a bundle it will not take).
walnut_web_prebuilt_find() {
  local root=$1 tree f
  tree=$(git -C "$root" rev-parse -q --verify 'HEAD^{tree}' 2>/dev/null) || return 1
  [[ "$tree" =~ ^[0-9a-f]{40}$ ]] || return 1
  walnut_web_prebuilt_wait "$tree"
  f=$(walnut_web_prebuilt_file "$(walnut_web_prebuilt_dir)" "$tree") || return 1
  if [[ -n "$(git -C "$root" status --porcelain 2>/dev/null)" ]] || ! git -C "$root" diff --quiet HEAD 2>/dev/null; then
    echo "web bundle: the checkout is not its HEAD unchanged; building here." >&2
    return 1
  fi
  printf '%s\n' "$f"
}

# $1 = the bundle, $2 = the repo root, $3 = the output folder, $4 = the bun that would build:
# unpacks it into a fresh output folder; 0 done, 1 not taken (the folder is left as it was).
walnut_web_prebuilt_take() {
  local f=$1 root=$2 out=$3 bun=${4:-bun} tree want_bun have_bun stage base=
  tree=$(git -C "$root" rev-parse -q --verify 'HEAD^{tree}' 2>/dev/null) || return 1
  have_bun=$("$bun" --version 2>/dev/null) || { echo "web bundle: cannot read the bun version; building here." >&2; return 1; }
  case $f in *.part.tgz) base="${f##*.from.}"; base="$(dirname "$f")/${base%.part.tgz}.tgz" ;; esac
  # A part that fails goes with its base: kept, a bad base would fail every later part told from it.
  walnut_web_tar_plain "$f" && { [[ -z "$base" ]] || walnut_web_tar_plain "$base"; } || { [[ -z "$base" ]] || rm -f "$f" "$base"; return 1; }
  mkdir -p "$(dirname "$out")" && stage=$(mktemp -d "${out%/}.prebuilt.XXXXXX") || return 1
  if [[ -n "$base" ]] && ! walnut_web_part_unpack "$f" "$base" "$stage"; then
    rm -rf "$stage"; rm -f "$f" "$base"; echo "web bundle: $f and its base did not make the whole build; building here." >&2; return 1
  fi
  if { [[ -z "$base" ]] && ! tar -xzf "$f" -C "$stage" 2>/dev/null; } || [[ ! -f "$stage/.walnut-web-prebuilt" ]]; then
    rm -rf "$stage"; echo "web bundle: $f did not unpack whole; building here." >&2; return 1
  fi
  want_bun=$(awk '$1 == "bun" { print $2 }' "$stage/.walnut-web-prebuilt")
  if [[ "$(awk '$1 == "tree" { print $2 }' "$stage/.walnut-web-prebuilt")" != "$tree" ]]; then
    rm -rf "$stage"; echo "web bundle: $f names another tree; building here." >&2; return 1
  fi
  if [[ "$want_bun" != "$have_bun" ]]; then
    rm -rf "$stage"; echo "web bundle: built with bun $want_bun, this build runs bun $have_bun; building here." >&2; return 1
  fi
  if [[ ! -f "$stage/index.html" ]]; then
    rm -rf "$stage"; echo "web bundle: $f holds no index.html; building here." >&2; return 1
  fi
  rm -f "$stage/.walnut-web-prebuilt"; chmod -R u+rwX,go+rX "$stage"
  rm -rf "$out" && mv "$stage" "$out" || { rm -rf "$stage"; return 1; }
  echo "web bundle: took the build of tree ${tree:0:12} made on another machine ($f); vite build skipped."
}
