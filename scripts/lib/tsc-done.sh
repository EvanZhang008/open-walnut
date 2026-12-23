# shellcheck shell=bash
# A web/ type check another tool already ran on an exact commit (a land check on another machine
# runs `tsc --noEmit` on web/ of the very tree it lands) is recorded as an empty file named after
# that commit in WALNUT_TSC_DONE_DIR (default ~/.cache/open-walnut/tsc-done). dev-prod.sh then skips
# its own web/ type check for that commit only, and only while the tree it builds is that commit
# unchanged: any other tree, or a record that is missing, is checked as before. The check costs a
# deploy 3 to 4 GB of memory and a minute of CPU on the machine that serves production.
walnut_tsc_done_dir() { printf '%s\n' "${WALNUT_TSC_DONE_DIR:-${XDG_CACHE_HOME:-$HOME/.cache}/open-walnut/tsc-done}"; }
walnut_tsc_done() { # $1 = the repo root; 0 when web/ of its HEAD, unchanged, passed already
  local root=$1 head
  head=$(git -C "$root" rev-parse HEAD 2>/dev/null) || return 1
  [[ "$head" =~ ^[0-9a-f]{40}$ ]] || return 1
  [[ -f "$(walnut_tsc_done_dir)/$head" ]] || return 1
  walnut_tsc_web_clean "$root"
}
walnut_tsc_web_clean() { # $1 = the repo root; 0 when web/ is HEAD's, with no change and no new file
  git -C "$1" diff --quiet HEAD -- web 2>/dev/null || return 1
  [[ -z "$(git -C "$1" ls-files --others --exclude-standard -- web 2>/dev/null)" ]]
}
# Prints the mark of a check another machine is still running on HEAD, while it is believed; else 1.
walnut_tsc_pending() { # $1 = the repo root
  local head pend at max="${WALNUT_TSC_PENDING_MAX_SECS:-1800}"
  [[ "$max" =~ ^[0-9]+$ ]] || max=1800
  head=$(git -C "$1" rev-parse HEAD 2>/dev/null) || return 1
  [[ "$head" =~ ^[0-9a-f]{40}$ ]] || return 1
  pend="$(walnut_tsc_done_dir)/pending/$head"
  [[ -f "$pend" ]] || return 1
  at=$(stat -c %Y "$pend" 2>/dev/null || stat -f %m "$pend" 2>/dev/null || echo 0)
  (( $(date +%s) - at < max )) || return 1
  printf '%s\n' "$pend"
}
# A check another tool is still running on that exact commit is marked by a file of the same name in
# pending/ (2026-11-23: a main written by a land on top of another gets its web/ check on another
# machine a few minutes after it lands, and the deploy that began meanwhile ran its own, 10 minutes
# at a load of 40). walnut_tsc_wait waits for that check's record, at most WALNUT_TSC_DONE_WAIT_SECS
# (600, about what this check takes on a busy Mac): 0 once the record is there (skip), 1 when
# nothing is pending for the commit, the pending mark goes (that check failed or was given up) or
# the wait runs out (check here as before). A pending mark older than WALNUT_TSC_PENDING_MAX_SECS
# (1800) is no longer believed. 2026-11-23: at a load of 70 the other machine's result came 8
# minutes into the deploy, after a 300 s wait had given up.
walnut_tsc_wait() { # $1 = the repo root
  local root=$1 head pend start=$SECONDS wait="${WALNUT_TSC_DONE_WAIT_SECS:-600}" poll="${WALNUT_TSC_DONE_POLL_SECS:-5}"
  [[ "$wait" =~ ^[0-9]+$ ]] || wait=600
  [[ "$poll" =~ ^[0-9]+$ ]] && (( poll > 0 )) || poll=5
  pend=$(walnut_tsc_pending "$root") || return 1
  head=${pend##*/}
  echo "web/ type-check: another machine is checking commit ${head:0:10}; waiting for its result (at most ${wait}s)."
  while (( SECONDS - start < wait )); do
    if walnut_tsc_done "$root"; then return 0; fi
    [[ -f "$pend" ]] || { echo "web/ type-check: that check gave no pass for ${head:0:10}; checking here."; return 1; }
    sleep "$poll"
  done
  walnut_tsc_done "$root" && return 0
  echo "web/ type-check: no result for ${head:0:10} after ${wait}s; checking here."
  return 1
}
# The web/ type check of a deploy, in two calls around its build. `before` skips a commit that passed
# already, waits for another machine's running check of it, or checks here. `early` is `before` for a build
# in a clone of its own: while that other check runs, the build starts at once; `after`, called before
# anything of the build is started, copied or swapped in, then takes its result, or checks here when none
# came. 2026-12-23: three of five deploys waited for that result first, one of them over six minutes, and
# built after it. Only an unchanged web/ of that commit is built early, and `after` believes the result only
# while the clone is still at that commit with web/ unchanged. Returns 1 when the check failed: the caller stops.
WALNUT_TSC_LATER=''
walnut_web_typecheck() { # $1 = before | early | after, $2 = the repo root, $3 = bun, for a machine with no node, $4... = a prefix (nice)
  local when=$1 root=$2 bun=$3 later=$WALNUT_TSC_LATER passed=0 WEB_TSC; shift 3
  [[ "${WALNUT_DEVPROD_SKIP_TSC:-0}" != "1" ]] || return 0
  [[ "$when" != after || -n "$later" ]] || return 0
  WALNUT_TSC_LATER=''
  if [[ "$when" == after && "$later" != "$(git -C "$root" rev-parse HEAD 2>/dev/null)" ]]; then
    echo "web/ type-check: the build was made from ${later:0:10}, which is no longer checked out here." >&2
    return 1
  fi
  if walnut_tsc_done "$root"; then passed=1
  elif [[ "$when" == early ]] && walnut_tsc_web_clean "$root" && walnut_tsc_pending "$root" > /dev/null; then
    WALNUT_TSC_LATER=$(git -C "$root" rev-parse HEAD)
    echo "web/ type-check: another machine is checking commit ${WALNUT_TSC_LATER:0:10}; the build starts now, and its result is read before anything of it runs."
    return 0
  elif walnut_tsc_wait "$root"; then passed=1; fi
  if [[ "$passed" == 1 ]]; then
    echo "web/ type-check skipped: commit $(git -C "$root" rev-parse --short HEAD) passed it already ($(walnut_tsc_done_dir))."
    return 0
  fi
  WEB_TSC="$root/web/node_modules/.bin/tsc"
  [[ -x "$WEB_TSC" ]] || WEB_TSC="$root/node_modules/.bin/tsc"
  if [[ ! -x "$WEB_TSC" ]]; then
    echo "web/ type-check skipped: no tsc binary found under web/ or the repo root." >&2
    return 0
  fi
  # shellcheck source=tsc-runtime.sh
  . "$(dirname "${BASH_SOURCE[0]}")/../../scripts/lib/tsc-runtime.sh"
  walnut_tsc_runtime "$bun"
  echo "Type-checking web/ (WALNUT_DEVPROD_SKIP_TSC=1 skips)."
  (cd "$root/web" && "$@" "$TSC_RUNTIME" "$WEB_TSC" --noEmit -p tsconfig.json)
}
