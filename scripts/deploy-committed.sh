#!/usr/bin/env bash
# Deploy a COMMIT of this checkout to production, never its working tree.
#
#   bash scripts/deploy-committed.sh             # deploy HEAD
#   bash scripts/deploy-committed.sh <commit>    # deploy another commit
#   WALNUT_DEVPROD_DRY_RUN=1 bash scripts/deploy-committed.sh
#   WALNUT_DEPLOY_NO_WAIT=1 bash scripts/deploy-committed.sh   # queue it, do not wait
#
# Deploys queue (scripts/lib/deploy-queue.sh): production restarts at most once per
# 30 minutes (once an hour while Walnut is in use), each time with the newest commit, and every caller hears whether
# the deploy that carried its commit went out.
#
# Several agents share one checkout, and `bun run dev:prod` builds whatever is on
# disk, so a peer's half-written files ship with your commit (2026-09-26: a peer's
# JS went out without its CSS and no long session could scroll). This script
# brings a build clone of its own to the commit (a separate clone that borrows this
# repo's objects: no worktree, no stash, nothing in this checkout changes), links
# this checkout's dependencies into it, and runs the CLONE's dev-prod.sh with
# WALNUT_DEVPROD_SERVE_ROOT pointing back here, so the server still runs as this
# checkout. Every guard of dev-prod.sh applies unchanged (type-check, smoke boot
# before the kill, rollback, cooldown), and WALNUT_DEVPROD_* knobs pass through:
# the clone builds and serves the compiled walnut file for this machine (plus
# the Linux files host servers take, from the same build). The compiled files
# are staged outside the clone, so changing it never touches the running server.
# The clone is kept for the next deploy (see REUSE_ROOT); a fresh clone, made when
# that one is in use, is removed afterwards (WALNUT_DEPLOY_KEEP_BUILD=1 keeps it).
set -euo pipefail
# In an agent's session kill asks whose a process is (src/providers/kill-guard-core.ts): this script checks each itself.
export WALNUT_KILL_OWN_CHECK='this script checks each process it stops by its own record'

SERVE_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
# An inherited GIT_DIR outranks -C (git exports one while it runs hooks).
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_COMMON_DIR GIT_OBJECT_DIRECTORY \
  GIT_ALTERNATE_OBJECT_DIRECTORIES GIT_NAMESPACE GIT_PREFIX

REF="${1:-HEAD}"
if ! SHA="$(git -C "$SERVE_ROOT" rev-parse --verify --quiet "$REF^{commit}")"; then
  echo "Not a commit in $SERVE_ROOT: $REF" >&2
  exit 1
fi
BRANCH="$(git -C "$SERVE_ROOT" rev-parse --abbrev-ref HEAD)"
if [[ "$BRANCH" == "HEAD" ]]; then BRANCH=deploy; fi

# Runs the dependency-linking snippet below from stdin with bun (what the build
# uses) as `bun run -`. A bare `bun -` is NOT stdin: bun reads it as `bun add`
# and installs the arguments as packages. dev-prod.sh then checks the version.
JS_RUN=()
for cand in "${WALNUT_BUN:-}" "$(command -v bun || true)" "$HOME/.bun/bin/bun"; do
  if [[ -n "$cand" && -x "$cand" ]]; then JS_RUN=("$cand" run -); break; fi
done
if (( ${#JS_RUN[@]} == 0 )); then
  echo "No bun found (WALNUT_BUN, PATH, ~/.bun/bin): install it with curl -fsSL https://bun.sh/install | bash" >&2
  exit 1
fi

# The deploy queue (scripts/lib/deploy-queue.sh): at most one restart per gap, each
# shipping the newest commit of then. Its runner is this script, detached.
DQ_SCRIPT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)/$(basename "${BASH_SOURCE[0]}")"
DQ_LIB="$(dirname "$DQ_SCRIPT")/lib/deploy-queue.sh"
# The queue's own deploy of a target: never passed on to dev-prod.sh, whose server
# and sessions would inherit it and skip the queue.
DQ_IS_RUNNER="${WALNUT_DEPLOY_RUNNER:-0}"
unset WALNUT_DEPLOY_RUNNER
if [[ "${WALNUT_DEPLOY_RUNNER_LOOP:-0}" == "1" ]]; then
  # Its own deploys are plain runs of this script.
  unset WALNUT_DEPLOY_RUNNER_LOOP
  # What the runner runs, read before it is loaded: once it changes, the runner starts again on it (dq_reload).
  DQ_CODE=("$DQ_SCRIPT" "$(dirname "$DQ_SCRIPT")"/lib/deploy-*.sh)
  DQ_LOADED="$(cksum "${DQ_CODE[@]}" 2>/dev/null)" || DQ_LOADED=""
  # shellcheck source=lib/deploy-queue.sh
  source "$DQ_LIB"
  dq_runner || true
  exit 0
fi

# Nothing new to serve: production already runs this commit, or a later one that
# contains it (a peer deployed after it landed), from a clean build. Each deploy
# restarts the server, which costs every open window a few seconds of timeouts,
# and on 2026-10-28 prod restarted up to 76 times a day. WALNUT_DEVPROD_FORCE=1
# deploys anyway; a dry run, a rehearsal or a server that does not answer always
# goes on. WALNUT_DEPLOY_CONFIG_URL: the config to read (tests).
change_kind=full; served_sha=""; served_bundle=""; runs_sha=""
if [[ "${WALNUT_DEVPROD_FORCE:-0}" != "1" && "${WALNUT_DEVPROD_DRY_RUN:-0}" != "1" && "${WALNUT_DEVPROD_REHEARSAL:-0}" != "1" ]]; then
  served_json="$(curl -H 'x-walnut-caller: script:deploy' -s -m 3 "${WALNUT_DEPLOY_CONFIG_URL:-http://127.0.0.1:3456/api/config}" 2>/dev/null || true)"
  # "<commit> <built-at> <web id>" (dq_config_line): what production serves, and its web app.
  served=""; served_bundle=""
  if [[ -f "$DQ_LIB" ]]; then
    # shellcheck source=lib/deploy-queue.sh
    source "$DQ_LIB"
    read -r served _ served_bundle <<< "$(dq_config_line "$served_json")" || true
    [[ "$served_bundle" != "-" ]] || served_bundle=""
  fi
  served_sha=""
  [[ -n "$served" ]] && served_sha="$(git -C "$SERVE_ROOT" rev-parse --verify --quiet "$served^{commit}" 2>/dev/null || true)"
  # What production runs the code of: the newest commit a skipped deploy recorded for what it serves.
  runs_sha="$served_sha"
  if [[ -n "$served_sha" && -f "$DQ_LIB" ]]; then
    runs_sha="$(dq_runtime_same "$served_sha" "$served_bundle")"
  fi
  if [[ -n "$runs_sha" ]] && git -C "$SERVE_ROOT" merge-base --is-ancestor "$SHA" "$runs_sha"; then
    echo "Deploy skipped: production already serves ${runs_sha:0:12}, which contains ${SHA:0:12} (WALNUT_DEVPROD_FORCE=1 deploys anyway)."
    exit 0
  fi
  # Nothing production runs changed since the code it runs (tests, docs, the iOS app, CI, or no
  # change at all, as a revert of such a commit): no restart (2026-11-25: 84 restarts in a day, 14
  # of them for such commits). Only the web app changed: the queue's runner swaps it under the
  # running server (deploy-web.sh), no restart either (2026-11-27: 22% of the deploys that
  # restarted). The pair is recorded as "<commit> <served> <bundle>" (dq_runtime_record), so a
  # reader of what production holds (the queue, walnut-cloud live) counts the commit as live while
  # production still serves <served> with that web bundle. Anything else restarts (dq_change_kind),
  # src/ included (src/data ships inside the build). Only a commit on the checkout's HEAD, and
  # inside the deploy ceiling when one is set.
  ceil_ref="$(git -C "$SERVE_ROOT" config --get walnut.deployCeiling 2>/dev/null || true)"
  if [[ -n "$runs_sha" && -f "$DQ_LIB" ]] && git -C "$SERVE_ROOT" merge-base --is-ancestor "$runs_sha" "$SHA" \
    && git -C "$SERVE_ROOT" merge-base --is-ancestor "$SHA" HEAD \
    && { [[ -z "$ceil_ref" ]] || git -C "$SERVE_ROOT" merge-base --is-ancestor "$SHA" "$ceil_ref" 2>/dev/null; }; then
    change_kind="$(dq_change_kind "$runs_sha" "$SHA")"
    if [[ "$change_kind" == none ]]; then
      changed_n="$(git -C "$SERVE_ROOT" diff --name-only "$runs_sha" "$SHA" | grep -c . || true)"
      dq_runtime_record "$SHA" "$served_sha" "$served_bundle" || echo "Could not record that production runs ${SHA:0:12}'s code (in $(dq_dir)); it reads live with the next deploy." >&2
      echo "Deploy skipped: ${SHA:0:12} changes nothing production runs since ${runs_sha:0:12} ($changed_n file(s): tests, docs or the like); no restart (WALNUT_DEVPROD_FORCE=1 deploys anyway)."
      exit 0
    fi
  fi
fi
# The queue's runner judged this target as one that changes only the web app (it skipped the gap):
# when that no longer holds, it must not restart now. Exit 75 sends it back to the runner, which
# deploys it with a restart after the gap.
if [[ "$DQ_IS_RUNNER" == "1" && "${WALNUT_DEPLOY_WEB:-0}" == "1" && "$change_kind" != web ]]; then
  echo "Web swap refused: ${SHA:0:12} changes more than the web app since what production runs (${runs_sha:0:12}); it deploys with a restart."
  exit 75
fi

# The deploy ceiling (`git config walnut.deployCeiling <ref>`, set where a test of main gates
# production): only a commit that ref holds deploys, forced or queued, at once, before any wait.
# A dry run and a rehearsal deploy nothing; WALNUT_DEPLOY_PAST_CEILING=1 deploys past it, at once
# (the queue's runner keeps to the ceiling).
if [[ "${WALNUT_DEVPROD_DRY_RUN:-0}" != "1" && "${WALNUT_DEVPROD_REHEARSAL:-0}" != "1" && "${WALNUT_DEPLOY_PAST_CEILING:-0}" != "1" ]]; then
  ceil_ref="$(git -C "$SERVE_ROOT" config --get walnut.deployCeiling 2>/dev/null || true)"
  if [[ -n "$ceil_ref" ]]; then
    ceil="$(git -C "$SERVE_ROOT" rev-parse --verify --quiet "$ceil_ref^{commit}" 2>/dev/null || true)"
    if [[ -z "$ceil" ]] || ! git -C "$SERVE_ROOT" merge-base --is-ancestor "$SHA" "$ceil"; then
      echo "Not deployed yet: production goes only to commits a test of main passed (git config walnut.deployCeiling = $ceil_ref, $([[ -n "$ceil" ]] && echo "now at ${ceil:0:12}" || echo "which names no commit")), and ${SHA:0:12} is not in it yet. It goes live with the deploy after that test passes on a main that holds it. This is not a failure; WALNUT_DEPLOY_PAST_CEILING=1 deploys it anyway." >&2
      exit 4
    fi
  fi
fi

# Every other caller waits its turn in the queue; the runner's own deploy, a forced (or past-ceiling)
# one and a dry run go straight on. WALNUT_DEPLOY_QUEUE=0 turns the queue off.
if [[ "$DQ_IS_RUNNER" != "1" && "${WALNUT_DEVPROD_FORCE:-0}" != "1" && "${WALNUT_DEVPROD_DRY_RUN:-0}" != "1" \
  && "${WALNUT_DEPLOY_QUEUE:-1}" != "0" && "${WALNUT_DEPLOY_PAST_CEILING:-0}" != "1" ]]; then
  if [[ -f "$DQ_LIB" ]]; then
    # shellcheck source=lib/deploy-queue.sh
    source "$DQ_LIB"
    dq_code=0
    dq_request "$SHA" || dq_code=$?
    exit "$dq_code"
  fi
  echo "No deploy queue at $DQ_LIB; deploying at once." >&2
fi

# A deploy holds about 3 GiB for a few minutes (its build, a new stage, the last dist kept for a
# rollback, the service's copy; measured on a Mac 2026-12-19: 1.7 GiB came back within three
# minutes of a restart). Its line in the disk floor's ledger (scripts/lib/disk-floor.sh --hold)
# keeps a restore drill or a test server on a copy of the data from starting into that room. It
# never holds a deploy back, and the line goes once this script has ended.
[[ "${WALNUT_DEVPROD_DRY_RUN:-0}" == "1" ]] || bash "$(dirname "$DQ_SCRIPT")/lib/disk-floor.sh" --hold --need-gb "${WALNUT_DEPLOY_HOLD_GB:-3}" --pid $$ --label "a deploy of ${SHA:0:9}" >/dev/null 2>&1 || true

BUILD="${TMPDIR:-/tmp}"
# A rehearsal (scripts/dev-prod.sh) writes everything into the dir it is given,
# its clone included. A dir it would refuse is left to it to refuse.
rehearsal_dir="${WALNUT_DEVPROD_REHEARSAL_DIR:-}"
if [[ "${WALNUT_DEVPROD_REHEARSAL:-0}" == "1" && "$rehearsal_dir" == /* && -d "$rehearsal_dir" ]]; then
  BUILD="$rehearsal_dir"
fi
BUILD="${BUILD%/}/open-walnut-build.${SHA:0:12}.$$"
# One build clone kept between deploys, brought to the commit in place: git writes only the files
# that changed since the last deploy, and a clean removes every untracked file (the last build's
# output, its links to dependencies), so the build reads what a fresh clone would. A fresh clone
# writes the whole tree, about 18,000 files, and on the Mac each deploy's burst of new files
# raised fseventsd's memory a step that never came back (2026-12-05: 32 MB to 1.1 GB in 80
# minutes, one step per deploy; only a restart of fseventsd, with sudo, gave it back). A deploy
# that finds the kept clone in use (a forced or dry run beside the queue's), a rehearsal, or
# WALNUT_DEPLOY_REUSE_BUILD=0 or WALNUT_DEPLOY_KEEP_BUILD=1 builds in a fresh clone as before.
# It stays in TMPDIR, where the fresh clones were, for the reason dev-prod.sh gives at STAGE_ROOT.
# One that TMPDIR's cleaner took away (or part of it) is mended or cloned again.
REUSE_ROOT="${WALNUT_DEPLOY_BUILD_DIR:-${TMPDIR:-/tmp}}"
REUSE_ROOT="${REUSE_ROOT%/}"
REUSE_LOCK="$REUSE_ROOT/open-walnut-build.reuse.lock"
reuse_held=0
reuse_why=""
reuse_holder_live() { # the lock's deploy still runs: its pid is alive and is a deploy-committed.sh
  local pid
  pid="$(cat "$REUSE_LOCK/pid" 2>/dev/null || true)"
  if [[ ! "$pid" =~ ^[0-9]+$ ]]; then
    # A lock made a moment ago may not hold its pid yet; one left empty for ten minutes is no deploy's.
    [[ -z "$(find "$REUSE_LOCK" -maxdepth 0 -mmin +10 2>/dev/null)" ]]
    return
  fi
  kill -0 "$pid" 2>/dev/null || return 1
  # A pid the system gave to another program since: no deploy. One ps cannot read counts as live.
  local cmd
  cmd="$(ps -p "$pid" -o command= 2>/dev/null)" || return 0
  [[ "$cmd" == *deploy-committed* ]]
}
reuse_take() { # take the kept clone's lock (one whose deploy is gone is taken over), or fail saying why
  mkdir -p "$REUSE_ROOT" 2>/dev/null || { reuse_why="cannot make $REUSE_ROOT"; return 1; }
  if ! mkdir "$REUSE_LOCK" 2>/dev/null; then
    if reuse_holder_live; then reuse_why="another deploy ($(cat "$REUSE_LOCK/pid" 2>/dev/null || echo starting)) builds there"; return 1; fi
    # Only one deploy takes a dead lock over: two that both saw it dead would each remove the
    # other's new lock. The takeover's own mark is left only by a deploy killed in these lines.
    if ! mkdir "$REUSE_LOCK.takeover" 2>/dev/null; then
      [[ -n "$(find "$REUSE_LOCK.takeover" -maxdepth 0 -mmin +10 2>/dev/null)" ]] && rmdir "$REUSE_LOCK.takeover" 2>/dev/null
      reuse_why="another deploy takes its lock over now"; return 1
    fi
    if reuse_holder_live; then rmdir "$REUSE_LOCK.takeover"; reuse_why="another deploy builds there"; return 1; fi
    rm -rf "$REUSE_LOCK"
    if ! mkdir "$REUSE_LOCK" 2>/dev/null; then rmdir "$REUSE_LOCK.takeover"; reuse_why="its lock could not be taken"; return 1; fi
    rmdir "$REUSE_LOCK.takeover" 2>/dev/null || true
  fi
  echo "$$" > "$REUSE_LOCK/pid" || { rm -rf "$REUSE_LOCK"; reuse_why="its lock could not be written"; return 1; }
  reuse_held=1
}
reuse_release() { # only our own lock: a deploy that took over a lock it thought dead holds its own
  if (( reuse_held )) && [[ "$(cat "$REUSE_LOCK/pid" 2>/dev/null)" == "$$" ]]; then rm -rf "$REUSE_LOCK"; fi
  reuse_held=0
}
reuse_ready() { # bring the kept clone $BUILD to $SHA in place, or fail (the caller clones afresh)
  local out
  [[ -d "$BUILD/.git" ]] || return 1
  [[ "$(git -C "$BUILD" rev-parse --show-toplevel 2>/dev/null)" == "$(cd "$BUILD" && pwd -P)" ]] || return 1
  git -C "$BUILD" cat-file -e "$SHA^{commit}" 2>/dev/null || return 1
  # The last deploy's links to dependencies (rm never follows a link), and an install it kept here.
  rm -rf "$BUILD/node_modules" "$BUILD/web/node_modules" || return 1
  # Clean first too: an untracked dir the last build left where this commit tracks a file stops a checkout.
  git -C "$BUILD" clean -ffdxq || return 1
  git -C "$BUILD" checkout --quiet --force -B "$BRANCH" "$SHA" || return 1
  git -C "$BUILD" clean -ffdxq || return 1
  out="$(git -C "$BUILD" status --porcelain --ignored)" || return 1
  [[ -z "$out" ]]
}
FRESH_BUILD="$BUILD"
if [[ "${WALNUT_DEVPROD_REHEARSAL:-0}" != "1" && "${WALNUT_DEPLOY_REUSE_BUILD:-1}" != "0" && "${WALNUT_DEPLOY_KEEP_BUILD:-0}" != "1" ]]; then
  if reuse_take; then
    BUILD="$REUSE_ROOT/open-walnut-build.reuse"
  else
    echo "Not building in the kept build clone ($reuse_why): a fresh clone this time."
  fi
fi
cleanup() {
  if [[ "$BUILD" == "$REUSE_ROOT/open-walnut-build.reuse" ]]; then
    reuse_release
  elif [[ "${WALNUT_DEPLOY_KEEP_BUILD:-0}" == "1" ]]; then
    echo "Build clone kept: $BUILD"
  elif [[ "$BUILD" == */open-walnut-build.* && -d "$BUILD" ]]; then
    rm -rf "$BUILD"
  fi
}
trap cleanup EXIT

if (( reuse_held )) && reuse_ready; then
  echo "Deploying commit ${SHA:0:12} ($BRANCH) from the kept build clone, brought to it in place: $BUILD"
else
  # The kept clone could not be brought to the commit: cloned again in its place, or, when it cannot
  # even be removed (a file the last build left read-only), set aside for a fresh clone of this deploy.
  if (( reuse_held )) && ! rm -rf "$BUILD" 2>/dev/null; then
    echo "The kept build clone could not be removed ($BUILD); building in a fresh clone this time." >&2
    reuse_release; BUILD="$FRESH_BUILD"
  fi
  echo "Deploying commit ${SHA:0:12} ($BRANCH) from a clean clone: $BUILD"
  git clone --quiet --shared --no-checkout "$SERVE_ROOT" "$BUILD"
  git -C "$BUILD" checkout --quiet -B "$BRANCH" "$SHA"
fi

# A commit from before the serve-root knob would run the server inside the clone,
# which is deleted on exit.
if ! grep -q 'WALNUT_DEVPROD_SERVE_ROOT' "$BUILD/scripts/dev-prod.sh"; then
  echo "Commit ${SHA:0:12} predates WALNUT_DEVPROD_SERVE_ROOT; deploy it with bun run dev:prod from a clean tree." >&2
  exit 1
fi

# Dependencies come from the deploy's own copy-on-write mirror of this checkout's
# node_modules, never from links into the checkout: bun and esbuild resolve a linked
# package to its real path and read every package.json above it, so the checkout's own
# package.json joined every build, and one left mid-merge (conflict markers) failed every
# deploy (2026-11-10). The mirror is copied again only when the checkout's install changed,
# and older ones go once unused for two hours. Where the volume cannot clone files, or
# WALNUT_DEPLOY_DEPS_MIRROR=0, the build links the checkout's node_modules as before.
deps_src="$SERVE_ROOT"
deps_root="${WALNUT_DEPLOY_DEPS_DIR:-${XDG_CACHE_HOME:-$HOME/.cache}/open-walnut-deploy-deps}"
if [[ "$BUILD" == "${rehearsal_dir%/}"/open-walnut-build.* ]]; then deps_root="${rehearsal_dir%/}/deploy-deps"; fi
deps_key() { # what this checkout has installed, as a short hash
  (cd "$BUILD" && "${JS_RUN[@]}" "$SERVE_ROOT" <<'JS'
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const [root] = process.argv.slice(2)
const h = crypto.createHash('sha256')
const list = (d) => { try { return fs.readdirSync(d).sort() } catch { return [] } }
const at = (p) => { try { return String(fs.statSync(p).mtimeMs) } catch { return '' } }
for (const nm of ['node_modules', 'web/node_modules']) {
  const dir = path.join(root, nm)
  // Dot entries are tool caches and temp files (vite writes .vite-temp on every run), not
  // the install, except .bin.
  for (const n of list(dir).filter((n) => !n.startsWith('.') || n === '.bin')) {
    for (const e of n.startsWith('@') ? list(path.join(dir, n)).map((c) => `${n}/${c}`) : [n]) {
      // The package's directory too: an install that replaces or adds files moves it.
      h.update(`${nm}/${e} ${at(path.join(dir, e))} ${at(path.join(dir, e, 'package.json'))}\n`)
    }
  }
}
for (const f of ['bun.lock', 'web/bun.lock']) { try { h.update(fs.readFileSync(path.join(root, f))) } catch {} }
// Patched dependencies change files inside a package, not its package.json.
for (const f of list(path.join(root, 'patches'))) { try { h.update(fs.readFileSync(path.join(root, 'patches', f))) } catch {} }
process.stdout.write(h.digest('hex').slice(0, 16))
JS
  )
}
dev_of() { if [[ "$(uname -s)" == Darwin ]]; then stat -f %d "$1"; else stat -c %d "$1"; fi; }
clone_one() { if [[ "$(uname -s)" == Darwin ]]; then cp -c -R "$1" "$2"; else cp -a --reflink=always "$1" "$2"; fi; }
clone_tree() { # copy-on-write copy of a node_modules dir without its dot caches (.bin kept), or fail
  local e
  mkdir "$2" || return 1
  for e in "$1"/* "$1"/.bin; do
    [[ -e "$e" || -L "$e" ]] || continue
    clone_one "$e" "$2/${e##*/}" || return 1
  done
}
mirror_deps() {
  local key dir tmp old pid probe
  [[ -d "$SERVE_ROOT/node_modules" ]] || return 1
  mkdir -p "$deps_root" || return 1
  # Only a clone on the same volume costs no disk: macOS cp -c copies in full across volumes,
  # and a volume that cannot clone would copy 2 GB. One small file proves it can.
  [[ "$(dev_of "$deps_root")" == "$(dev_of "$SERVE_ROOT/node_modules")" ]] || return 1
  probe="$deps_root/.probe.$$"
  if [[ "$(uname -s)" != Darwin ]]; then
    cp --reflink=always "$SERVE_ROOT/package.json" "$probe" 2>/dev/null || { rm -f "$probe"; return 1; }
    rm -f "$probe"
  fi
  key="$(deps_key)" && [[ "$key" =~ ^[0-9a-f]{16}$ ]] || return 1
  dir="$deps_root/$key"
  for old in "$deps_root"/.copy.*; do   # a copy a killed deploy left
    pid="${old##*.copy.}"
    [[ -d "$old" && "$pid" =~ ^[0-9]+$ ]] && ! kill -0 "$pid" 2>/dev/null && rm -rf "$old"
  done
  if [[ ! -d "$dir/node_modules" ]]; then
    tmp="$deps_root/.copy.$$"; rm -rf "$tmp"; mkdir -p "$tmp/web"
    echo "Copying this checkout's node_modules into the deploy's own mirror (copy-on-write, once per install): $dir"
    if ! clone_tree "$SERVE_ROOT/node_modules" "$tmp/node_modules" 2>/dev/null \
      || { [[ -d "$SERVE_ROOT/web/node_modules" ]] && ! clone_tree "$SERVE_ROOT/web/node_modules" "$tmp/web/node_modules" 2>/dev/null; } \
      || [[ "$(deps_key)" != "$key" ]]; then   # it failed, or an install ran during the copy
      rm -rf "$tmp"; return 1
    fi
    printf '{"private":true}\n' > "$tmp/package.json" && printf '{"private":true}\n' > "$tmp/web/package.json" \
      && [[ -s "$tmp/package.json" && -s "$tmp/web/package.json" ]] || { rm -rf "$tmp"; return 1; }
    if [[ -e "$dir" ]]; then rm -rf "$tmp"; else mv "$tmp" "$dir" || { rm -rf "$tmp"; return 1; }; fi
    rm -rf "$dir/.copy.$$"   # another deploy made the same mirror first: mv put ours inside it
  fi
  touch "$dir"
  # Older mirrors go once nothing has used them for two hours: a deploy that bypasses the
  # queue (a dry run, WALNUT_DEVPROD_FORCE) may still be building from one. Kept installs
  # (lock-*) have their own rule: prune_kept_installs, once this deploy knows which it links.
  for old in "$deps_root"/*; do
    [[ "$old" != "$dir" && -d "$old" && "${old##*/}" =~ ^[0-9a-f]{16}$ ]] || continue
    [[ -n "$(find "$old" -maxdepth 0 -mmin +120 2>/dev/null)" ]] && rm -rf "$old"
  done
  deps_src="$dir"
}
if [[ "${WALNUT_DEPLOY_DEPS_MIRROR:-1}" != 0 ]] && ! mirror_deps; then
  echo "No copy-on-write mirror of node_modules here; linking the checkout's node_modules (a package.json there that does not parse fails the build)."
fi

# Dependencies: every top-level entry of this checkout's node_modules is linked,
# except the workspace packages, which must be the COMMITTED ones in the
# clone (this checkout's links point at its own, possibly edited, packages/).
# It prints each dependency the commit declares that the checkout has not
# installed (a commit that adds one lands before anyone runs bun install here;
# 2026-11-03: the web type-check then failed on a missing module).
link_deps() { # link $1/node_modules (and $1/web) into the clone; prints what the commit declares that it lacks
  # $2: the tree whose package.json says which patches that install carries (the checkout's; a kept
  # install was made from the commit's own, so it carries no patch the commit dropped).
  (cd "$BUILD" && "${JS_RUN[@]}" "$1/node_modules" "$BUILD/node_modules" "$BUILD" "${2:-$SERVE_ROOT}" <<'JS'
const fs = require('fs')
const path = require('path')
const [src, dst, build, checkout] = process.argv.slice(2)
const pkg = JSON.parse(fs.readFileSync(path.join(build, 'package.json'), 'utf8'))
const workspaces = new Map()
for (const dir of pkg.workspaces ?? []) {
  const name = JSON.parse(fs.readFileSync(path.join(build, dir, 'package.json'), 'utf8')).name
  workspaces.set(name, path.join(build, dir))
}
const scopes = new Set([...workspaces.keys()].filter((n) => n.startsWith('@')).map((n) => n.split('/')[0]))
fs.mkdirSync(dst, { recursive: true })
for (const entry of fs.readdirSync(src)) {
  if (scopes.has(entry)) {
    fs.mkdirSync(path.join(dst, entry), { recursive: true })
    for (const child of fs.readdirSync(path.join(src, entry))) {
      const name = `${entry}/${child}`
      if (!workspaces.has(name)) fs.symlinkSync(path.join(src, entry, child), path.join(dst, entry, child))
    }
  } else if (!workspaces.has(entry)) {
    fs.symlinkSync(path.join(src, entry), path.join(dst, entry))
  }
}
for (const [name, dir] of workspaces) {
  fs.mkdirSync(path.dirname(path.join(dst, name)), { recursive: true })
  fs.symlinkSync(dir, path.join(dst, name))
}
const declared = (p) => Object.keys({ ...(p.dependencies ?? {}), ...(p.devDependencies ?? {}) })
const lacks = (pkgDir, nm) => declared(JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf8')))
  .filter((n) => !workspaces.has(n) && !fs.existsSync(path.join(nm, n, 'package.json')))
const webDir = path.join(build, 'web')
const webNm = path.join(path.dirname(src), 'web', 'node_modules')
const out = [...lacks(build, src).map((n) => `root ${n}`)]
if (fs.existsSync(path.join(webDir, 'package.json'))) out.push(...lacks(webDir, webNm).map((n) => `web ${n}`))
// A dependency the commit patches, installed here with an older patch or none: the install
// copies the patched files once, so a commit that only changes patches/ deployed the old
// files (2026-11-10: the Codex catalog fix reached production unpatched). Each hunk of the
// patch, as it reads once applied (its context and added lines in order), must appear whole
// in the installed file, and a package the checkout patched must still be patched here.
// No apostrophes in this block: bash 3.2 pairs quotes inside a heredoc within $(...).
const hunksOf = (text) => {
  const files = []
  let file = null
  let hunk = null
  for (const line of text.split('\n')) {
    const head = /^\+\+\+ b\/(.+)$/.exec(line)
    if (head) { file = { name: head[1], hunks: [] }; files.push(file); hunk = null; continue }
    if (!file) continue
    if (line.startsWith('@@')) { hunk = []; file.hunks.push(hunk); continue }
    if (!hunk) continue
    if (line.startsWith('+') || line.startsWith(' ')) hunk.push(line.slice(1))
    else if (line === '') hunk.push('')
  }
  return files
}
const stalePatch = (dir, text) => {
  for (const file of hunksOf(text)) {
    let have
    try { have = fs.readFileSync(path.join(dir, file.name), 'utf8') } catch { return true }
    for (const hunk of file.hunks) {
      while (hunk.length && hunk[hunk.length - 1] === '') hunk.pop()
      if (hunk.length && !have.includes(hunk.join('\n'))) return true
    }
  }
  return false
}
const nameOf = (spec) => spec.replace(/@[^@/]+$/, '')
const patched = pkg.patchedDependencies ?? {}
for (const [spec, rel] of Object.entries(patched)) {
  const dir = path.join(src, nameOf(spec))
  let text
  try { text = fs.readFileSync(path.join(build, rel), 'utf8') } catch { continue }
  if (fs.existsSync(path.join(dir, 'package.json')) && stalePatch(dir, text)) out.push(`root patched ${nameOf(spec)}`)
}
let before = {}
try { before = JSON.parse(fs.readFileSync(path.join(checkout, 'package.json'), 'utf8')).patchedDependencies ?? {} } catch {}
for (const spec of Object.keys(before)) if (!(spec in patched)) out.push(`root unpatched ${nameOf(spec)}`)
process.stdout.write(out.join('\n'))
JS
  ) || return 1
  if [[ -d "$1/web/node_modules" ]]; then ln -s "$1/web/node_modules" "$BUILD/web/node_modules"; fi
}
missing="$(link_deps "$deps_src")"
# A dependency the commit needs and the checkout lacks, or one it patches that the checkout
# installed with an older patch: install the commit's own lockfile into the clone instead of
# linking, never into the shared checkout.
#
# Such an install is kept (keep_install), under the key of what it installed from (lock_key), and
# the next deploy of a commit that installs the same links it as it links a mirror: one install per
# change of the lockfiles or patches, never one per deploy. 2026-12-04, the Mac: the checkout's
# install lagged a patch change, so 29 of 30 deploys installed in their clone, and each install's
# burst of file writes held every file call of the running server (all 14 of Bun's file threads
# in open()) from 7 to 40 s after the deploy began: 88% of the day's slow Threads reads (11 to
# 15 s, the browser's 15 s timeout) and 87% of its held file pools came in those minutes.
lock_key() { # the commit's install inputs, as a short hash: manifests, lockfiles, patches, bun's config and version
  local bun_version
  bun_version="$("${JS_RUN[0]}" --version 2>/dev/null || echo unknown)"
  (cd "$BUILD" && "${JS_RUN[@]}" "$bun_version" <<'JS'
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const h = crypto.createHash('sha256')
h.update('bun ' + process.argv[2] + '\n')
const list = (d) => { try { return fs.readdirSync(d).sort() } catch { return [] } }
const files = ['package.json', 'bun.lock', 'bunfig.toml', '.npmrc', 'web/package.json', 'web/bun.lock', 'web/bunfig.toml', 'web/.npmrc', 'scripts/postinstall.mjs']
for (const p of list('packages')) files.push(path.join('packages', p, 'package.json'))
for (const d of ['patches', 'web/patches']) for (const p of list(d)) files.push(path.join(d, p))
for (const f of files) {
  let body = ''
  try { body = fs.readFileSync(f, 'utf8') } catch { body = '(none)' }
  h.update(f + '\n' + body.length + '\n' + body + '\n')
}
process.stdout.write(h.digest('hex').slice(0, 16))
JS
  )
}
# An install a deploy kept (lock-*, keep_install below) stays a day: a quiet night must not cost
# the morning's first deploy a fresh install. Unlike a mirror it is a real install (1.6 GB of its
# own), so while the disk is under 30 GB free it goes after two hours unused, like the mirrors
# (2026-12-09: three kept installs held 4.8 GB on a Mac at 23 GB free). $1: the one this deploy links.
prune_kept_installs() {
  local old keep_min=1440 free_gb
  [[ -d "$deps_root" ]] || return 0
  free_gb=$(df -kP "$deps_root" 2>/dev/null | awk 'NR==2 {print int($4 / 1048576)}') || free_gb=""  # a failed probe never stops a deploy
  [[ "$free_gb" =~ ^[0-9]+$ ]] && (( free_gb < ${WALNUT_DEPLOY_KEEP_INSTALL_MIN_FREE_GB:-30} )) && keep_min=120
  for old in "$deps_root"/lock-*; do
    [[ "$old" != "${1:-}" && -d "$old" && "${old##*/}" =~ ^lock-[0-9a-f]{16}$ ]] || continue
    [[ -n "$(find "$old" -maxdepth 0 -mmin +"$keep_min" 2>/dev/null)" ]] && rm -rf "$old"
  done
  return 0
}
keep_install() { # move the clone's fresh install to $1 (a rename, never a copy) and link it from there
  local tmp="$deps_root/.copy.$$"
  [[ -d "$BUILD/node_modules" && ! -L "$BUILD/node_modules" ]] || return 1
  mkdir -p "$deps_root" || return 1
  # A move across volumes would copy the whole install: the very burst this keeps away.
  [[ "$(dev_of "$deps_root")" == "$(dev_of "$BUILD/node_modules")" ]] || return 1
  rm -rf "$tmp"; mkdir -p "$tmp/web" || return 1
  # A step that fails puts the install back where the build reads it.
  back() { mv "$tmp/node_modules" "$BUILD/node_modules" 2>/dev/null; [[ -d "$tmp/web/node_modules" ]] && mv "$tmp/web/node_modules" "$BUILD/web/node_modules"; rm -rf "$tmp"; return 1; }
  mv "$BUILD/node_modules" "$tmp/node_modules" || { rm -rf "$tmp"; return 1; }
  if [[ -d "$BUILD/web/node_modules" && ! -L "$BUILD/web/node_modules" ]]; then
    mv "$BUILD/web/node_modules" "$tmp/web/node_modules" || { back; return 1; }
  fi
  { printf '{"private":true}\n' > "$tmp/package.json" && printf '{"private":true}\n' > "$tmp/web/package.json"; } || { back; return 1; }
  # One kept before that holds no install (a removal cut short) is not one.
  if [[ -e "$1" && ! -d "$1/node_modules" ]]; then rm -rf "$1"; fi
  # Another deploy kept the same install first: its copy serves, and ours goes.
  if [[ -e "$1" ]]; then rm -rf "$tmp"; else mv "$tmp" "$1" || { back; return 1; }; fi
  rm -rf "$1/.copy.$$"   # it was kept in between: mv put ours inside it
  touch "$1"
}
kept=""
if [[ -n "$missing" && "${WALNUT_DEPLOY_DEPS_MIRROR:-1}" != 0 ]] && key="$(lock_key)" && [[ "$key" =~ ^[0-9a-f]{16}$ ]]; then
  kept="$deps_root/lock-$key"
  if [[ -d "$kept/node_modules" ]]; then
    touch "$kept"   # in use from here: a parallel deploy's prune_kept_installs leaves it
    rm -rf "$BUILD/node_modules"; rm -f "$BUILD/web/node_modules"
    again="$(link_deps "$kept" "$kept")" || again="unreadable"
    if [[ -z "$again" ]]; then
      echo "Linking the install kept for this commit's lockfile and patches: $kept"
      touch "$kept"
      missing=""
    else
      # Not what it was kept as (cut short, or a patch check the key does not cover): it goes, and
      # the fresh install below is kept in its place.
      echo "The install kept at $kept fails the check ($(echo "$again" | tr '\n' ' ')); it goes, and the commit's lockfile is installed afresh."
      rm -rf "$BUILD/node_modules"; rm -f "$BUILD/web/node_modules"; rm -rf "$kept"
      missing="$(link_deps "$deps_src")"
    fi
  fi
fi
[[ "${WALNUT_DEPLOY_DEPS_MIRROR:-1}" == 0 ]] || prune_kept_installs "$kept"
if [[ -n "$missing" ]]; then
  echo "The checkout's node_modules lacks what this commit declares ($(echo "$missing" | tr '\n' ' ')); installing the commit's lockfile in the clone."
  bun_bin="${JS_RUN[0]}"
  rm -f "$BUILD/web/node_modules"
  if grep -q '^root ' <<<"$missing"; then
    # The root install's postinstall installs web/ too (scripts/postinstall.mjs).
    rm -rf "$BUILD/node_modules"
    (cd "$BUILD" && "$bun_bin" install --frozen-lockfile)
    if [[ -n "$kept" ]] && keep_install "$kept"; then
      rm -f "$BUILD/web/node_modules"
      linked="$(link_deps "$kept" "$kept")" || { echo "The install kept at $kept could not be linked; the deploy stops." >&2; exit 1; }
      echo "Kept this install for the next deploy of the same lockfile and patches: $kept${linked:+ (it still lacks: $(echo "$linked" | tr '\n' ' '))}"
    elif [[ -n "$kept" && ! -d "$BUILD/node_modules" ]]; then
      echo "The install could not be kept or put back; the deploy stops." >&2
      exit 1
    fi
  elif [[ -f "$BUILD/web/package.json" ]]; then
    (cd "$BUILD/web" && "$bun_bin" install --frozen-lockfile)
  fi
fi

# Built inputs the checkout keeps out of git: copied, so a deploy never fetches them again
# (2026-11-03: a deploy failed when the SQLite site's name did not resolve). The macOS build
# links a pinned SQLite; scripts/build-sqlite-dylib.mjs uses the copy only when its stamp
# matches the pins and rebuilds otherwise. A real copy, never a link (the build writes there),
# and one that differs from the checkout after copying (a rebuild there mid-copy can pair an
# old library with a new stamp) is dropped, so the build makes its own as before.
VENDOR_BUILT=(vendor/sqlite)
for dir in "${VENDOR_BUILT[@]}"; do
  if [[ -d "$SERVE_ROOT/$dir" && ! -e "$BUILD/$dir" ]]; then
    mkdir -p "$(dirname "$BUILD/$dir")"
    if ! cp -RL "$SERVE_ROOT/$dir" "$BUILD/$dir" || ! diff -rq "$SERVE_ROOT/$dir" "$BUILD/$dir" >/dev/null 2>&1; then
      echo "Could not copy $dir from the checkout; the build makes its own." >&2
      rm -rf "$BUILD/$dir"
    fi
  fi
done

cd "$BUILD"
# Only the web app changed, and the queue's runner sent it as such (or the queue is off): build it
# and swap it under the running server (deploy-web.sh refuses with 75 when it cannot, and the runner
# then deploys it with a restart after the gap, WALNUT_DEPLOY_WEB=0). Anyone else waited its turn
# in the queue above.
if [[ "$DQ_IS_RUNNER" == "1" && "${WALNUT_DEPLOY_WEB:-0}" == "1" && ! -f "$BUILD/scripts/deploy-web.sh" ]]; then
  echo "Web swap refused: ${SHA:0:12} has no scripts/deploy-web.sh; it deploys with a restart."
  exit 75
fi
if [[ "$change_kind" == web && -f "$BUILD/scripts/deploy-web.sh" ]] \
  && { [[ "$DQ_IS_RUNNER" == "1" && "${WALNUT_DEPLOY_WEB:-0}" == "1" ]] \
    || [[ "$DQ_IS_RUNNER" != "1" && "${WALNUT_DEPLOY_QUEUE:-1}" == "0" ]]; }; then
  web_code=0
  WALNUT_DEVPROD_SERVE_ROOT="$SERVE_ROOT" WALNUT_DEPLOY_SERVED_COMMIT="$served_sha" bash "$BUILD/scripts/deploy-web.sh" || web_code=$?
  if (( web_code == 0 )); then
    new_bundle="$(cat "$BUILD/.walnut-web-swap-bundle" 2>/dev/null || true)"
    if [[ ! "$new_bundle" =~ ^[A-Za-z0-9_-]+(@[0-9a-f]{7,40})?$ ]] || ! dq_runtime_record "$SHA" "$served_sha" "$new_bundle"; then
      echo "The web app of ${SHA:0:12} is live, but could not be recorded (in $(dq_dir)); it reads live with the next deploy." >&2
    fi
    echo "Deployed ${SHA:0:12}: production serves its web app (${new_bundle:-unknown}) on ${served_sha:0:12}'s server, no restart."
    exit 0
  fi
  if (( web_code == 75 )) && [[ "$DQ_IS_RUNNER" == "1" ]]; then exit 75; fi
  if (( web_code != 75 )); then exit "$web_code"; fi
  echo "The web app could not be swapped; deploying with a restart." >&2
fi
WALNUT_DEVPROD_SERVE_ROOT="$SERVE_ROOT" bash "$BUILD/scripts/dev-prod.sh"
