#!/usr/bin/env bash
set -euo pipefail
# In an agent's session kill asks whose a process is (src/providers/kill-guard-core.ts): this script checks each itself.
export WALNUT_KILL_OWN_CHECK='this script checks each process it stops by its own record'

# What runs: the compiled walnut file (`bun scripts/build-binary.mjs`,
# docs/plan/walnut-single-binary.md), built for this machine plus the Linux
# targets host servers take, staged on the temp volume and started as
# `<stage>/dist-bin/walnut-<target> web --port 3456`; its runtime tree (the web
# app, data files) is unpacked into `<stage>/runtime/`. The way back from a bad
# file is the last-known-good file (rollback_to_lkg), never another runtime:
# Walnut runs on bun only. The `bun run web:build` dist is built first: the
# walnut CLI on this machine runs the op registry from it (see the publish step
# at the end), and the file reuses its web assets, so both name the same hashed
# bundles.

# Dry run: execute every guard, then stop before the first mutating step (build,
# server kill, launchd submit). CI runs this on Linux so a macOS-only assumption
# in the deploy path fails a push instead of an actual deploy — the class of bug
# behind issue #11. The port override is honoured ONLY in dry-run and in a
# rehearsal (below): a real deploy on another port would put a second server on
# the production data dir, which is a task-deletion shape here.
DRY_RUN="${WALNUT_DEVPROD_DRY_RUN:-0}"
REHEARSAL="${WALNUT_DEVPROD_REHEARSAL:-0}"
PORT=3456
if [[ "$DRY_RUN" == "1" ]]; then
  PORT="${WALNUT_DEVPROD_PORT:-$PORT}"
fi
# Plain /tmp, not /private/tmp: on macOS /tmp is a symlink to /private/tmp so this
# is the same inode as before (existing log, existing fds, unchanged), while Linux
# — where /private/tmp does not exist — can finally write it. The old hardcoded
# macOS path made a Linux deploy kill the running server and then fail to start
# its replacement, leaving prod down (issue #11, Unraid x64).
SERVER_LOG="${WALNUT_SERVER_LOG:-/tmp/open-walnut-launchd.log}"
LAUNCH_LABEL=com.open-walnut.dev-prod

# ── Temp dir ────────────────────────────────────────────────────────────────
# The stages, the LKG, the lock and the stamps live in TMPDIR. A deploy over ssh
# often has none, and /tmp may be swept by a periodic cleaner that would take a
# live stage with it, so on macOS the per-user temp dir (what a GUI login sets
# TMPDIR to) stands in. Elsewhere /tmp stays the fallback.
default_tmpdir() {
  local d=""
  if [[ "$(uname -s)" == "Darwin" ]]; then d="$(getconf DARWIN_USER_TEMP_DIR 2>/dev/null || true)"; fi
  d="${d%/}"
  if [[ -n "$d" && -d "$d" ]]; then printf '%s' "$d"; else printf '/tmp'; fi
}
if [[ -z "${TMPDIR:-}" ]]; then TMPDIR="$(default_tmpdir)"; fi
export TMPDIR

# ── Rehearsal: the whole real deploy, away from production ──────────────────
# WALNUT_DEVPROD_REHEARSAL=1 runs every step for real (build, smoke, kill and
# launch, readiness, last-known-good, rollback) on a private port, data dir,
# daemon dir and temp dir, under its own launchd label, so the deploy path itself
# can be proven end to end. It refuses :3456 and :3457, the production data dir
# and the production daemon dirs, it stops only a listener that runs from its own
# stages or LKG, and everything it writes lives in the directories it is given.
# Required:
#   WALNUT_DEVPROD_PORT          the port (not 3456, production; not 3457, the
#                                Playwright fixture server)
#   WALNUT_DEVPROD_REHEARSAL_DIR an existing directory: its rehearsal-state/ subdir,
#                                made here, becomes TMPDIR (lock, stamps, stages,
#                                smoke, LKG, log), so no state file can ever be a
#                                production one, whatever the caller's TMPDIR is
#   OPEN_WALNUT_HOME             the data dir (never ~/.open-walnut, never named open-walnut-*)
#   WALNUT_DAEMON_DIR            the daemon dir (never /tmp/open-walnut or ~/.cache/open-walnut;
#                                the daemon also keeps <daemon dir>-streams beside it)
# Optional knobs for the failure paths: WALNUT_DEVPROD_REHEARSAL_FAIL_LAUNCH=1
# starts the new server unable to serve the web app (the post-kill rollback to
# the last-known-good build runs); WALNUT_DEVPROD_REHEARSAL_FAIL_SMOKE=1 makes
# the smoke boot fail (nothing is killed).
REHEARSAL_HOME=""
REHEARSAL_DAEMON_DIR=""
REHEARSAL_ROOT=""
if [[ "$REHEARSAL" == "1" ]]; then
  PORT="${WALNUT_DEVPROD_PORT:-}"
  if [[ ! "$PORT" =~ ^[0-9]+$ ]] || (( 10#$PORT < 1024 || 10#$PORT > 65535 )) || (( 10#$PORT == 3456 || 10#$PORT == 3457 )); then
    echo "Rehearsal refused: WALNUT_DEVPROD_PORT='$PORT' must be a port from 1024 to 65535 other than 3456 (production) and 3457 (the Playwright fixture server)." >&2
    exit 1
  fi
  PORT=$(( 10#$PORT ))
  rehearsal_dir="${WALNUT_DEVPROD_REHEARSAL_DIR:-}"
  if [[ "$rehearsal_dir" != /* || ! -d "$rehearsal_dir" ]]; then
    echo "Rehearsal refused: WALNUT_DEVPROD_REHEARSAL_DIR must be an existing absolute directory." >&2
    exit 1
  fi
  # The physical path of a dir that need not exist yet (its parent must): every
  # check runs on it BEFORE anything is created, so a refused run makes nothing.
  canon_dir() {
    if [[ -d "$1" ]]; then (cd "$1" && pwd -P); return; fi
    local parent
    parent="$(dirname "$1")"
    [[ -d "$parent" ]] || return 1
    printf '%s/%s' "$(cd "$parent" && pwd -P)" "$(basename "$1")"
  }
  REHEARSAL_HOME="${OPEN_WALNUT_HOME:-}"
  REHEARSAL_DAEMON_DIR="${WALNUT_DAEMON_DIR:-}"
  if [[ "$REHEARSAL_HOME" != /* || "$REHEARSAL_DAEMON_DIR" != /* ]]; then
    echo "Rehearsal refused: set OPEN_WALNUT_HOME and WALNUT_DAEMON_DIR to absolute private paths." >&2
    exit 1
  fi
  if ! REHEARSAL_HOME="$(canon_dir "$REHEARSAL_HOME")" || ! REHEARSAL_DAEMON_DIR="$(canon_dir "$REHEARSAL_DAEMON_DIR")"; then
    echo "Rehearsal refused: the parents of OPEN_WALNUT_HOME and WALNUT_DAEMON_DIR must exist." >&2
    exit 1
  fi
  prod_home="$(canon_dir "$HOME/.open-walnut" || printf '%s' "$HOME/.open-walnut")"
  case "$REHEARSAL_HOME/" in
    "$prod_home/"*)
      echo "Rehearsal refused: OPEN_WALNUT_HOME is the production data dir (or inside it): $REHEARSAL_HOME" >&2
      exit 1 ;;
  esac
  # resolveOpenWalnutHome() (src/constants.ts) reverts a temp-dir home named
  # open-walnut-* to ~/.open-walnut for any process that is not an ephemeral child.
  if [[ "$(basename "$REHEARSAL_HOME")" == open-walnut* ]]; then
    echo "Rehearsal refused: a data dir named open-walnut* can be read as a leaked ephemeral dir and swapped for the production one." >&2
    exit 1
  fi
  # /tmp is a symlink on macOS: compare with both spellings of the production dirs.
  # ~/.cache/open-walnut is where a host's daemon goes when /tmp cannot take it, and
  # a daemon there treats itself as production (daemon-standalone.ts IS_PROD_DAEMON_DIR).
  tmp_real="$(cd /tmp && pwd -P)"
  prod_cache_daemon="$(canon_dir "$HOME/.cache/open-walnut" || printf '%s' "$HOME/.cache/open-walnut")"
  for prod_daemon in /tmp/open-walnut "$tmp_real/open-walnut" "$HOME/.cache/open-walnut" "$prod_cache_daemon"; do
    case "$REHEARSAL_DAEMON_DIR/" in
      "$prod_daemon/"*)
        echo "Rehearsal refused: WALNUT_DAEMON_DIR is a production daemon dir (or inside one): $REHEARSAL_DAEMON_DIR" >&2
        exit 1 ;;
    esac
  done
  # Its own state dir, never the caller's TMPDIR itself: a deploy's lock, cooldown
  # stamps and LKG are named files in TMPDIR, so a rehearsal handed the same dir as
  # production would take production's lock, arm its cooldown and replace its
  # rollback build.
  REHEARSAL_ROOT="$(cd "$rehearsal_dir" && pwd -P)"
  TMPDIR="$REHEARSAL_ROOT/rehearsal-state"
  export TMPDIR
  LAUNCH_LABEL="com.open-walnut.dev-prod-rehearsal.$PORT"
  # Never the production server log.
  SERVER_LOG="${WALNUT_SERVER_LOG:-$TMPDIR/open-walnut-launchd.log}"
  if [[ "$SERVER_LOG" == /tmp/open-walnut-launchd.log* || "$SERVER_LOG" == "$tmp_real"/open-walnut-launchd.log* ]]; then
    echo "Rehearsal refused: WALNUT_SERVER_LOG is the production server log." >&2
    exit 1
  fi
  # The rollback snapshot is replaced whole on success: a rehearsal keeps its own
  # in its state dir, never one it is pointed at.
  if [[ -n "${WALNUT_DEVPROD_LKG_DIR:-}" ]]; then
    echo "Rehearsal refused: a rehearsal keeps its LKG in $TMPDIR; unset WALNUT_DEVPROD_LKG_DIR." >&2
    exit 1
  fi
  mkdir -p "$TMPDIR" "$REHEARSAL_HOME" "$REHEARSAL_DAEMON_DIR"
  echo "Rehearsal: the real deploy path on :$PORT (data $REHEARSAL_HOME, daemon $REHEARSAL_DAEMON_DIR, temp $TMPDIR, label $LAUNCH_LABEL)."
fi

LOCK_DIR="${TMPDIR:-/tmp}/open-walnut-dev-prod.lock"
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
# The checkout the server RUNS AS: its working directory, the node_modules the
# staged dist resolves from, and the source repo it reports ("Fix Walnut" works
# there). REPO_ROOT is what gets type-checked and built. They differ only when
# scripts/deploy-committed.sh builds the committed HEAD in a clean clone, so a
# shared working tree's uncommitted files never ship, while the server keeps
# running as the real checkout.
SERVE_ROOT="${WALNUT_DEVPROD_SERVE_ROOT:-$REPO_ROOT}"
if [[ ! -f "$SERVE_ROOT/package.json" || ! -d "$SERVE_ROOT/node_modules" ]]; then
  echo "WALNUT_DEVPROD_SERVE_ROOT is not a Walnut checkout with node_modules: $SERVE_ROOT" >&2
  exit 1
fi
SERVE_ROOT="$(cd "$SERVE_ROOT" && pwd -P)"
SUCCESS_STAMP="${TMPDIR:-/tmp}/open-walnut-dev-prod.last-success"
ATTEMPT_STAMP="${TMPDIR:-/tmp}/open-walnut-dev-prod.last-attempt"
# Rollback source: a snapshot of the build that passed readiness (snapshot_lkg).
# It is kept off the temp dir (2026-10-25: a restart emptied /tmp, and the first
# deploy after a reboot had nothing to roll back to); rollback_to_lkg stages a
# copy on the temp volume before it boots one, for the scanner reason at
# STAGE_ROOT. The old temp location is still read until the first snapshot lands
# here. A rehearsal keeps its own in its state dir: ~/.local/state is production's.
if [[ "$REHEARSAL" == "1" ]]; then
  LKG_DIR="$TMPDIR/open-walnut-lkg"
else
  LKG_DIR="${WALNUT_DEVPROD_LKG_DIR:-${XDG_STATE_HOME:-$HOME/.local/state}/open-walnut/open-walnut-lkg}"
fi
LKG_LEGACY_DIR="${TMPDIR:-/tmp}"
LKG_LEGACY_DIR="${LKG_LEGACY_DIR%/}/open-walnut-lkg"
COOLDOWN_SECS=120
SERVER_LOG_MAX_BYTES=$(( 256 * 1024 * 1024 ))

# Prove the log is appendable BEFORE anything destructive. The redirect that
# actually starts the server happens AFTER the old one is killed, so an
# unwritable log surfaced as "prod is down and won't come back" instead of a
# failed deploy. Fail here, with the old server still serving.
if ! ( : >> "$SERVER_LOG" ) 2>/dev/null; then
  echo "Cannot append to server log: $SERVER_LOG" >&2
  echo "Set WALNUT_SERVER_LOG to a writable path and retry." >&2
  exit 1
fi

# ── Portable listener detection ─────────────────────────────────────────────
# Every guard below asks "is something listening on :$PORT". macOS always has
# lsof; a minimal Linux box may ship only ss (iproute2) or fuser (psmisc). With
# none of them a bare `lsof` call returns empty, so each guard would FAIL OPEN
# and happily start a second server against the same data dir — the exact shape
# behind the stale-cache task-deletion incidents. So: hard failure.
# BusyBox (Alpine) ships applets under these names that take none of the options
# used here: its lsof ignores them and lists every open file of the box, its
# fuser has no -n, its ps no -p. A probe that misreads is worse than none, so an
# applet does not count. Captured, not piped: under pipefail a `| grep -q` that
# matches early fails the pipeline with SIGPIPE.
is_busybox() {
  local out
  command -v "$1" >/dev/null 2>&1 || return 1
  out="$("$1" --help </dev/null 2>&1 || true)"
  [[ "$out" == *BusyBox* ]]
}
PORT_PROBE=""
for probe in lsof ss fuser; do
  if command -v "$probe" >/dev/null 2>&1 && ! is_busybox "$probe"; then PORT_PROBE="$probe"; break; fi
done
if [[ -z "$PORT_PROBE" ]]; then
  echo "Need one of lsof / ss / fuser (not BusyBox's) to tell whether :$PORT is already served." >&2
  echo "Install one (e.g. iproute2 for ss) and retry." >&2
  exit 1
fi
if is_busybox ps; then
  echo "ps here is BusyBox's, which cannot look up one process (-p); every server check needs that." >&2
  echo "Install procps and retry." >&2
  exit 1
fi

# Prints one PID per line (empty when nothing listens). Always exits 0 — a
# non-zero status inside `x="$(listener_pids)"` would abort the deploy under set -e.
listener_pids() {
  case "$PORT_PROBE" in
    lsof)  lsof -tiTCP:"$PORT" -sTCP:LISTEN 2>/dev/null || true ;;
    # No -H: older iproute2 rejects it. The header line carries no "pid=" so
    # grep drops it anyway.
    ss)    ss -ltnp "sport = :$PORT" 2>/dev/null | grep -o 'pid=[0-9]*' | cut -d= -f2 | sort -u || true ;;
    fuser) fuser -n tcp "$PORT" 2>/dev/null | tr -s '[:space:]' '\n' | grep -E '^[0-9]+$' || true ;;
  esac
}

# ── A rehearsal stops only what it started ──────────────────────────────────
# Its port is any free one the caller picked, so whatever else listens there (a
# test fixture server, a demo, another agent's server) is not its to stop: every
# listener must run from one of this rehearsal's stages or its LKG, which its
# command line names. Checked here, before anything is built, and again right
# before the kill.
rehearsal_owns_pid() {
  local cmd
  cmd="$(ps -o command= -p "$1" 2>/dev/null || true)"
  [[ -n "$cmd" ]] || return 1
  [[ "$cmd" == *"$TMPDIR/open-walnut-stage."* || "$cmd" == *"$LKG_DIR/"* ]]
}
rehearsal_refuse_foreign_listeners() {
  [[ "$REHEARSAL" == "1" ]] || return 0
  local lpid
  for lpid in $(listener_pids); do
    if ! rehearsal_owns_pid "$lpid"; then
      echo "Rehearsal refused: :$PORT is served by PID $lpid, which this rehearsal did not start:" >&2
      echo "  $(ps -o command= -p "$lpid" 2>/dev/null || echo '(gone)')" >&2
      echo "Pick a free port." >&2
      rm -f "${PLANNED_RESTART_FILE:-}" 2>/dev/null || true
      exit 1
    fi
  done
}
rehearsal_refuse_foreign_listeners

# ── An ended login session (macOS) ──────────────────────────────────────────
# 2026-11-03: WindowServer crashed and macOS logged the user out; a deploy that
# ran in those seconds could not load its launchd job, fell back to nohup, and
# its server lived on in the ended session for hours: no user lookup (ssh: "No
# user exists for uid 503"), no DNS configuration, and the build clone it ran in
# was deleted. A process in such a session cannot start anything into the user's
# new one, so the deploy refuses here, before anything is built or stopped, and
# the server that runs keeps serving. src/core/login-session.ts reads the same
# signals for a running server; LOGIN_SESSION_PROBE_SCRIPT there is this probe.
# A dry run or a rehearsal may name its own probe (WALNUT_DEVPROD_LOGIN_PROBE_CMD).
login_session_problems() {
  [[ "$(uname -s)" == "Darwin" || -n "${WALNUT_DEVPROD_LOGIN_PROBE_CMD:-}" ]] || return 0
  local probe="echo '--walnut-id--'; /usr/bin/id -un 2>&1; echo '--walnut-dns--'; if [ -x /usr/sbin/scutil ]; then /usr/sbin/scutil --dns 2>&1 | /usr/bin/head -3; fi"
  if [[ -n "${WALNUT_DEVPROD_LOGIN_PROBE_CMD:-}" ]] && [[ "${WALNUT_DEVPROD_DRY_RUN:-0}" == "1" || "$REHEARSAL" == "1" ]]; then
    probe="$WALNUT_DEVPROD_LOGIN_PROBE_CMD"
  fi
  local out id_part dns_part
  out="$(/bin/sh -c "$probe" 2>/dev/null || true)"
  [[ "$out" == *--walnut-id--* ]] || return 0
  out="${out##*--walnut-id--}"
  id_part="${out%%--walnut-dns--*}"
  id_part="$(printf '%s' "$id_part" | tr -d '[:space:]')"
  dns_part=""
  [[ "$out" == *--walnut-dns--* ]] && dns_part="${out#*--walnut-dns--}"
  if [[ -n "$id_part" && ( "$id_part" == "$(id -u)" || "$id_part" == *"nosuchuser"* ) ]]; then
    printf 'user_lookup '
  fi
  if [[ "$dns_part" == *"No DNS configuration available"* ]]; then
    printf 'dns_config '
  fi
}
ended_session="$(login_session_problems)"
if [[ -n "$ended_session" ]]; then
  echo "Deploy refused: this shell runs in a macOS login session that has ended (${ended_session% }: the user was logged out since it started)." >&2
  echo "A server started from here could not look up its user or resolve names, and would not run in the user's current session." >&2
  echo "The running server keeps serving. Deploy from a new Terminal window, or open the Walnut app, which restarts such a server in the current session." >&2
  exit 1
fi

# ── Redeploy-storm breaker ──────────────────────────────────────────────────
# 2026-07-25 incident: an agent wrapped this script in `launchctl submit`,
# whose implicit KeepAlive re-runs the job every time it exits — the "deploy"
# became a loop that killed a 10s-old prod server 7 times in a row (and one
# window race killed a healthy mid-compaction CLI session). Two guards:
#   1. Cooldown: if the last successful deploy was < COOLDOWN_SECS ago, exit 0
#      (success, no-op) — any KeepAlive loop degrades to harmless churn.
#   2. Young-server guard: refuse to kill a listener younger than COOLDOWN_SECS
#      even without a stamp (covers a stamp lost to /tmp cleanup).
#   3. Attempt cooldown: the same window keyed on *attempts*, not successes. A
#      deploy that dies before writing SUCCESS_STAMP (readiness timeout, failed
#      build, killed mid-flight) used to leave the cooldown permanently disarmed,
#      so a KeepAlive loop re-killed the server every ~10s forever. Rate-limiting
#      attempts makes the breaker hold even when every deploy fails.
# Override all with WALNUT_DEVPROD_FORCE=1 for intentional rapid redeploys.
if [[ "${WALNUT_DEVPROD_FORCE:-0}" != "1" ]]; then
  for stamp_file in "$SUCCESS_STAMP" "$ATTEMPT_STAMP"; do
    [[ -f "$stamp_file" ]] || continue
    last_deploy="$(cat "$stamp_file" 2>/dev/null || echo 0)"
    now_epoch="$(date +%s)"
    if [[ "$last_deploy" =~ ^[0-9]+$ ]] && (( now_epoch - last_deploy < COOLDOWN_SECS )); then
      kind="deploy"; [[ "$stamp_file" == "$ATTEMPT_STAMP" ]] && kind="deploy attempt"
      echo "Deploy skipped: last $kind was $(( now_epoch - last_deploy ))s ago (< ${COOLDOWN_SECS}s cooldown)."
      echo "Nothing was deployed: :$PORT still serves the build it had. scripts/deploy-committed.sh waits its turn instead; WALNUT_DEVPROD_FORCE=1 overrides."
      exit 0
    fi
  done
  listener_pid="$(listener_pids | sed -n 1p)"
  if [[ -n "$listener_pid" ]]; then
    etime="$(ps -o etime= -p "$listener_pid" 2>/dev/null | tr -d '[:space:]')"
    # etime formats: SS / MM:SS / HH:MM:SS / DD-HH:MM:SS — only the colon-less
    # and MM:SS-under-cooldown shapes can be "young".
    # Zero-padded fields ("00:09", "08") MUST be forced to base 10: bash treats a
    # leading zero as octal, so `$(( 09 ))` aborts with "value too great for base"
    # and `set -e` kills the script — the very guard meant to stop a redeploy loop
    # became the thing that let one through (2026-07-25: 69 kills in ~7h).
    uptime_secs=""
    if [[ "$etime" =~ ^([0-9]+):([0-9]{2})$ ]]; then
      uptime_secs=$(( 10#${BASH_REMATCH[1]} * 60 + 10#${BASH_REMATCH[2]} ))
    elif [[ "$etime" =~ ^[0-9]+$ ]]; then
      uptime_secs=$(( 10#$etime ))
    fi
    if [[ -n "$uptime_secs" ]] && (( uptime_secs < COOLDOWN_SECS )); then
      echo "Refusing to kill server PID $listener_pid: only ${uptime_secs}s old (< ${COOLDOWN_SECS}s)." >&2
      echo "This looks like a redeploy loop. Set WALNUT_DEVPROD_FORCE=1 if intentional." >&2
      exit 1
    fi
  fi
fi

# Deploys can be launched from thin-PATH contexts (launchd, cron, background
# agent shells) that lack user install prefixes: bun/ffmpeg/git then fail
# mid-deploy and the retry loop stretches the port-swap downtime from seconds
# to minutes. Append the well-known prefixes (caller's explicit PATH still
# wins); the server inherits this via the PATH="$PATH" passed to launchctl.
for extra_dir in "$HOME/.bun/bin" /opt/homebrew/bin /usr/local/bin "$HOME/.local/bin"; do
  case ":$PATH:" in
    *":$extra_dir:"*) ;;
    *) PATH="$PATH:$extra_dir" ;;
  esac
done
export PATH

# ── Runtime and tools ───────────────────────────────────────────────────────
# Decided before anything is touched, so a missing tool fails the deploy (and
# the dry run) with the old server still serving.
# The deploy serves the compiled file only. WALNUT_DEVPROD_RUNTIME=node was the
# way back to the Node build for one release; Walnut no longer runs on Node, so
# an old habit fails here, before anything is built, instead of deploying a
# server that cannot start. A bad file rolls back to the last good file by itself.
RUNTIME="${WALNUT_DEVPROD_RUNTIME:-file}"
if [[ "$RUNTIME" != "file" ]]; then
  echo "WALNUT_DEVPROD_RUNTIME='$RUNTIME' is not supported: the deploy serves only the compiled walnut file." >&2
  echo "Unset it. A build that fails after the switch rolls back to the last-known-good file on its own." >&2
  exit 1
fi

# A bun of the pinned version or newer (scripts/lib/find-bun.sh, shared by the
# repo's scripts): the compiled file carries the runtime of the bun that built
# it, so an older bun would ship an older runtime than the code was written for.
# Sets BUN_BIN, BUN_VERSION, BUN_PIN and BUN_SEEN.
# shellcheck source=lib/find-bun.sh
. "$REPO_ROOT/scripts/lib/find-bun.sh"

# The release target of THIS machine (scripts/build-binary.mjs TARGETS), or
# nothing when no compiled file is built for it. A shell under Rosetta reports
# x86_64 on an arm64 Mac: the native file is the one to run there.
self_target() {
  local os arch out loader
  case "$(uname -s)" in
    Darwin) os=darwin ;;
    Linux) os=linux ;;
    *) return 0 ;;
  esac
  case "$(uname -m)" in
    arm64|aarch64) arch=arm64 ;;
    x86_64|amd64) arch=x64 ;;
    *) return 0 ;;
  esac
  if [[ "$os" == darwin && "$arch" == x64 && "$(sysctl -n sysctl.proc_translated 2>/dev/null || true)" == 1 ]]; then
    arch=arm64
  fi
  if [[ "$os" == linux ]]; then
    # ldd first, as install.sh's libc_of: a glibc box may carry musl's loader too (Debian's musl package).
    out="$(ldd --version 2>&1 || true)"
    if [[ "$out" != *musl* && "$out" != *GNU* && "$out" != *GLIBC* && "$out" != *glibc* ]]; then
      for loader in /lib/ld-musl-*; do
        if [[ -e "$loader" ]]; then out="musl"; fi
      done
    fi
    if [[ "$out" == *musl* ]]; then
      printf '%s-%s-musl' "$os" "$arch"
      return 0
    fi
  fi
  printf '%s-%s' "$os" "$arch"
}

walnut_find_bun "$REPO_ROOT" || true
# This machine's target: the file this deploy builds and serves, and the one a
# rollback starts from the last-known-good build.
MACHINE_TARGET="$(self_target)"
# The last good file for this machine, or nothing. An LKG an older deploy left
# as a Node build (dist/cli.js) is not one: it resolved its packages from the
# serve root's node_modules, which no longer holds what it needs, and Walnut
# does not run on Node any more. The next good deploy replaces it.
# The old temp location (LKG_LEGACY_DIR) is read until the first snapshot lands
# in LKG_DIR.
lkg_file() {
  [[ -n "$MACHINE_TARGET" ]] || return 0
  local legacy="${LKG_LEGACY_DIR:-}"
  if [[ -x "$LKG_DIR/dist-bin/walnut-$MACHINE_TARGET" ]]; then
    printf '%s' "$LKG_DIR/dist-bin/walnut-$MACHINE_TARGET"
  elif [[ -z "${WALNUT_DEVPROD_LKG_DIR:-}" && -n "$legacy" && -x "$legacy/dist-bin/walnut-$MACHINE_TARGET" ]]; then
    printf '%s' "$legacy/dist-bin/walnut-$MACHINE_TARGET"
  fi
  return 0
}
# The same in words, for the dry run.
lkg_file_desc() {
  local f
  f="$(lkg_file)"
  if [[ -n "$f" ]]; then printf '%s' "$f"
  elif [[ -f "$LKG_DIR/dist/cli.js" ]]; then printf 'none (%s holds a Node build, which Walnut can no longer run)' "$LKG_DIR"
  else printf 'none yet (%s)' "$LKG_DIR"
  fi
}

if [[ -z "$BUN_BIN" ]]; then
  echo "Building the compiled walnut file needs bun $BUN_PIN or newer (package.json packageManager)." >&2
  if [[ -n "$BUN_SEEN" ]]; then echo "Found only: $BUN_SEEN." >&2; fi
  echo "Put a newer bun first on PATH or set WALNUT_BUN to it (install: curl -fsSL https://bun.sh/install | bash)." >&2
  exit 1
fi
SELF_TARGET="$MACHINE_TARGET"
if [[ -z "$SELF_TARGET" ]]; then
  echo "No compiled walnut file is built for $(uname -s) $(uname -m), so this machine cannot be deployed to." >&2
  exit 1
fi
# Runs the repo's own helper scripts (the type-check, both render checks, the
# publish). Playwright's own runner inside the render check is the one tool that
# may still pick a node: it names one in its shebang, and finds bun's otherwise.
JS_BIN="$BUN_BIN"
# The build's own work (web/'s type check, the dist, the compiled files) runs at nice 10: several
# deploys and lands run at once on the Mac and each took cores at normal priority beside the app the
# user types in (2026-11-16, task 9bceb9f2: load 45 on 14 cores). Only those children: this shell
# and the server it starts stay at nice 0 (the checks above and below refuse a niced one).
BUILD_NICE="${WALNUT_BUILD_NICE:-10}"
if ! [[ "$BUILD_NICE" =~ ^[0-9]+$ ]]; then
  echo "dev-prod: WALNUT_BUILD_NICE must be a whole number from 0 to 20, got '$BUILD_NICE'" >&2
  exit 1
fi
# The build's children run behind "${BUILD_LOW[@]}": on macOS the utility QoS clamp as well as nice,
# since nice alone leaves them in the server's own band (scripts/lib/build-priority.sh).
. "$REPO_ROOT/scripts/lib/build-priority.sh"
walnut_build_low "$BUILD_NICE" || exit 1
# The extra targets built beside this machine's file, from the same build, for
# host servers (src/core/host-server/). WALNUT_DEVPROD_FILE_TARGETS="" builds none. Only the
# targets hosts run (2026-12-11: every host update of 12-10 and 12-11 asked linux-x64 or linux-arm64,
# none a musl one, while the two musl files wrote 328 MB of the 820 MB each of about 45 deploys a
# day wrote). A host on another target gets its file built for it when it asks, about a minute,
# once per build (src/core/host-server/host-file.ts).
FILE_TARGETS="${WALNUT_DEVPROD_FILE_TARGETS-linux-x64 linux-arm64}"
for t in $FILE_TARGETS; do
  if [[ ! "$t" =~ ^(darwin|linux)-(x64|arm64)(-musl)?$ ]]; then
    echo "WALNUT_DEVPROD_FILE_TARGETS: unknown target '$t'." >&2
    exit 1
  fi
done

# `launchctl submit` jobs are implicitly KeepAlive: launchd re-runs them every
# time they exit. This script is a ONE-SHOT deploy, so being submitted that way
# turns it into an infinite kill-the-server loop (2026-07-25: 916 runs, 69 kills).
# launchd exports XPC_SERVICE_NAME for every job it spawns — but GUI terminals
# (iTerm, Terminal.app) are launchd jobs too and their shells inherit
# "application.<bundle-id>.…", so match only the non-application labels a
# `launchctl submit` / LaunchAgent deploy would carry. "0" is launchd's
# not-a-service sentinel.
xpc_label="${XPC_SERVICE_NAME:-}"
if [[ -n "$xpc_label" && "$xpc_label" != "0" && "$xpc_label" != application.* ]]; then
  echo "Refusing to deploy from launchd job '${xpc_label}'." >&2
  echo "launchctl submit implies KeepAlive — this one-shot script would be re-run forever." >&2
  echo "Kill the loop:  launchctl remove ${xpc_label}" >&2
  echo "Deploy instead from a normal terminal:  bun run dev:prod" >&2
  exit 1
fi

current_nice="$(ps -o ni= -p $$ 2>/dev/null | tr -d '[:space:]')"
if [[ "$current_nice" =~ ^-?[0-9]+$ ]] && (( current_nice > 0 )); then
  echo "Refusing to deploy from a niced shell (nice=$current_nice)." >&2
  echo "Run bun run dev:prod from a normal-priority terminal." >&2
  exit 1
fi

acquire_lock() {
  if mkdir "$LOCK_DIR" 2>/dev/null; then
    printf '%s\n' "$$" > "$LOCK_DIR/pid"
    return
  fi

  local holder=""
  holder="$(cat "$LOCK_DIR/pid" 2>/dev/null || true)"
  if [[ "$holder" =~ ^[0-9]+$ ]] && kill -0 "$holder" 2>/dev/null; then
    echo "Another dev:prod deployment is already running (PID: $holder)." >&2
    exit 1
  fi

  # Reclaim only the exact lock shape created by this script.
  rm -f "$LOCK_DIR/pid"
  if ! rmdir "$LOCK_DIR" 2>/dev/null || ! mkdir "$LOCK_DIR" 2>/dev/null; then
    echo "Could not reclaim stale dev:prod lock: $LOCK_DIR" >&2
    exit 1
  fi
  printf '%s\n' "$$" > "$LOCK_DIR/pid"
}

release_lock() {
  local holder=""
  holder="$(cat "$LOCK_DIR/pid" 2>/dev/null || true)"
  if [[ "$holder" == "$$" ]]; then
    rm -f "$LOCK_DIR/pid"
    rmdir "$LOCK_DIR" 2>/dev/null || true
  fi
}

acquire_lock
trap release_lock EXIT

# How long each part took, said in the log as it ends: a deploy of 12 minutes on 2026-12-23 was 4 of
# build and 8 of checks, and only the files' times could tell.
STEP_FROM=$SECONDS
step_took() {
  echo "Time: $1 took $(( SECONDS - STEP_FROM )) s."
  STEP_FROM=$SECONDS
}

# Arm the attempt cooldown BEFORE anything destructive. Written here (not after a
# successful deploy) so a run that dies mid-flight still rate-limits its retry.
# A dry run deploys nothing, so it must not consume a real deploy's cooldown.
[[ "$DRY_RUN" == "1" ]] || date +%s > "$ATTEMPT_STAMP"

# $SERVER_LOG is append-only across every deploy and had no bound — it reached
# 545 MB (2026-07-25), which is both a disk risk and a real cost for the log
# toolkit (every grep/jq scans it). Keep one generation at deploy time.
if [[ -f "$SERVER_LOG" ]]; then
  log_bytes="$(wc -c < "$SERVER_LOG" 2>/dev/null | tr -d '[:space:]' || echo 0)"
  if [[ "$log_bytes" =~ ^[0-9]+$ ]] && (( 10#$log_bytes > SERVER_LOG_MAX_BYTES )); then
    # Copy-then-truncate, NOT mv: the outgoing server still holds an append fd on
    # this inode, and renaming would leave it writing into the .1 archive while the
    # live path stayed empty. Truncating in place keeps every fd pointed at the
    # right file.
    cp -f "$SERVER_LOG" "$SERVER_LOG.1" 2>/dev/null || true
    : > "$SERVER_LOG"
    echo "Rotated $SERVER_LOG ($(( 10#$log_bytes / 1024 / 1024 )) MB) → $SERVER_LOG.1"
  fi
fi

# ── Deploy drain: never SIGTERM the server mid Personal-AI turn ─────────────
# A kill landing inside a lane turn strands the answer. The `claude` CLI is owned
# by the daemon, so it survives the deploy, finishes and durably writes the reply
# — but the code that persists it into the conversation lived in the process we
# just killed, and re-attach skips replay by design. Measured cost: 2 of 14
# relayed phone turns over two days, every one matching a mid-turn SIGTERM.
#
# So ask the running server how many turns are in flight and WAIT for quiet,
# bounded. On timeout, or when the server can't answer, proceed exactly as
# before: a deploy must never hang, and the boot-time reconciler
# (core/sessions/lane-orphan-recovery.ts) is the backstop for whatever we do cut.
DRAIN_SECS="${WALNUT_DEVPROD_DRAIN_SECS:-90}"
# Non-numeric budget → default, loudly. `$(( DRAIN_SECS * 2 ))` treats an
# identifier-shaped value ("abc", "off", "none", "true") as an UNSET variable, so
# under `set -u` a typo'd knob aborted the deploy — after the full build and
# smoke boot, with an error message that never named the knob.
if [[ ! "$DRAIN_SECS" =~ ^[0-9]+$ ]]; then
  echo "WALNUT_DEVPROD_DRAIN_SECS='$DRAIN_SECS' is not a whole number of seconds; using 90." >&2
  DRAIN_SECS=90
fi
# How long the outgoing server may take to exit after SIGTERM before SIGKILL
# (see the kill below). Its own bail is 4s; the rest is slack for a loaded Mac.
STOP_GRACE_SECS="${WALNUT_DEVPROD_STOP_GRACE_SECS:-8}"
if [[ ! "$STOP_GRACE_SECS" =~ ^[0-9]+$ ]]; then
  echo "WALNUT_DEVPROD_STOP_GRACE_SECS='$STOP_GRACE_SECS' is not a whole number of seconds; using 8." >&2
  STOP_GRACE_SECS=8
fi

# Echoes the in-flight turn count, or NOTHING when the server does not answer.
# No jq: a deploy must not depend on it, and the endpoint answers one flat
# object. Always exits 0 — a non-zero status inside `n="$(active_turn_count)"`
# would abort the deploy under `set -e`.
active_turn_count() {
  local body
  body="$(curl -H 'x-walnut-caller: script:dev-prod' --connect-timeout 1 --max-time 3 -sf \
    "http://localhost:$PORT/api/deploy/active-turns" 2>/dev/null || true)"
  [[ -n "$body" ]] || return 0
  printf '%s' "$body" \
    | sed -n 's/.*"activeTurns"[[:space:]]*:[[:space:]]*\([0-9][0-9]*\).*/\1/p' \
    | sed -n 1p
  return 0
}

drain_active_turns() {
  if [[ "${WALNUT_DEVPROD_SKIP_DRAIN:-0}" == "1" ]]; then
    echo "Drain skipped (WALNUT_DEVPROD_SKIP_DRAIN=1) — a mid-turn kill can strand an answer."
    return 0
  fi
  local n halves=0 max_halves=$(( DRAIN_SECS * 2 ))
  n="$(active_turn_count)"
  if [[ -z "$n" ]]; then
    echo "Drain: :$PORT did not answer the active-turn probe — proceeding (old behavior)."
    return 0
  fi
  if [[ "$n" == "0" ]]; then
    echo "Drain: no Personal AI turn in flight on :$PORT."
    return 0
  fi
  echo "Drain: $n Personal AI turn(s) in flight on :$PORT — waiting up to ${DRAIN_SECS}s before the kill."
  while (( halves < max_halves )); do
    sleep 0.5
    halves=$(( halves + 1 ))
    n="$(active_turn_count)"
    if [[ -z "$n" ]]; then
      echo "Drain: probe stopped answering after $(( halves / 2 ))s — proceeding."
      return 0
    fi
    if [[ "$n" == "0" ]]; then
      echo "Drain: turns finished after $(( halves / 2 ))s — safe to kill."
      return 0
    fi
  done
  echo "Drain TIMEOUT: $n turn(s) still in flight after ${DRAIN_SECS}s — killing anyway." >&2
  echo "Any answer cut off here is adopted by the boot-time lane reconciler." >&2
  return 0
}

# ── Planned-restart marker ──────────────────────────────────────────────────
# The outgoing server reads (and removes) this when it stops, so its feature-node
# connection journal says "deploy" instead of a bare SIGTERM
# (src/core/planned-restart.ts). Called only after every guard has passed, right
# before the stop. Best effort: a deploy never fails on it. In the data home's
# local/ (never git-synced); the same home rule as PLUGINS_DIR below.
PLANNED_RESTART_FILE="${REHEARSAL_HOME:-$HOME/.open-walnut}/local/planned-restart.json"
write_planned_restart() {
  local home build tmp
  home="$(dirname "$(dirname "$PLANNED_RESTART_FILE")")"
  [[ -d "$home" ]] || return 0
  mkdir -p "$(dirname "$PLANNED_RESTART_FILE")" 2>/dev/null || return 0
  build="$(git -C "$REPO_ROOT" rev-parse --short=9 HEAD 2>/dev/null || true)"
  [[ "$build" =~ ^[0-9a-f]{4,40}$ ]] || build=""
  tmp="$PLANNED_RESTART_FILE.$$.tmp"
  if printf '{"at":"%s","reason":"deploy","build":"%s"}\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$build" > "$tmp" 2>/dev/null \
    && mv -f "$tmp" "$PLANNED_RESTART_FILE" 2>/dev/null; then
    return 0
  fi
  rm -f "$tmp" 2>/dev/null || true
  return 0
}

# Every stop of a serving server goes through here: a switch, a rollback, the old stop, a listener
# the deploy did not start. The server that stops takes the marker once, so each stop needs a fresh
# one; without it the server tells its hosts the stop is no restart (a rollback after the checks
# failed did). `planned_stop <command...>`; tests/scripts/dev-prod-planned-restart.test.ts lists every stop.
planned_stop() { write_planned_restart; "$@"; }

# What this deploy runs, in words, for the dry run and the log.
RUNTIME_DESC="the compiled file walnut-$SELF_TARGET (bun $BUN_VERSION at $BUN_BIN)"

if [[ "$DRY_RUN" == "1" ]]; then
  # Exercise the drain end to end without ever waiting: a dry run deploys
  # nothing, so a zero budget still proves the probe + parse + both proceed
  # branches run on this OS. WALNUT_DEVPROD_PORT normally points at a free port,
  # so this takes the "did not answer → proceed" arm.
  DRAIN_SECS=0
  drain_active_turns
  echo "[dry-run] every guard passed on $(uname -s) (probe: $PORT_PROBE, log: $SERVER_LOG)."
  echo "[dry-run] would run $RUNTIME_DESC${FILE_TARGETS:+, with $FILE_TARGETS beside it}."
  echo "[dry-run] helper scripts (type-check, render checks, publish) run on $JS_BIN; temp dir $TMPDIR."
  echo "[dry-run] rollback file: $(lkg_file_desc)."
  echo "[dry-run] stopping before build, server kill and launch — nothing was deployed."
  exit 0
fi
echo "Deploying $RUNTIME_DESC on :$PORT."

# ── Build clones an interrupted deploy left ─────────────────────────────────
# scripts/deploy-committed.sh builds in <TMPDIR>/open-walnut-build.<sha>.<pid> and
# removes it on exit; one it never got to remove (a killed run) holds about
# 1.2 GB. Swept beside this run's own clone (or in TMPDIR): only a dir of that
# exact name, owned by this user, older than this deploy's lock (a clone made
# after it belongs to a deploy waiting for the lock), whose deploy-committed pid
# is gone and that no process runs from. A rehearsal sweeps only inside its own dir.
sweep_build_clones() {
  local parent clone
  command -v pgrep >/dev/null 2>&1 || return 0
  if [[ "$(basename "$REPO_ROOT")" == open-walnut-build.* ]]; then
    parent="$(dirname "$REPO_ROOT")"
  else
    parent="${TMPDIR%/}"
  fi
  parent="$(cd "$parent" 2>/dev/null && pwd -P)" || return 0
  if [[ "$REHEARSAL" == "1" ]]; then
    case "$parent/" in
      "$REHEARSAL_ROOT/"*) ;;
      *) return 0 ;;
    esac
  fi
  local parents=("$parent") tmp_parent
  # The kept build clone (open-walnut-build.reuse) sits in TMPDIR beside the fresh clones, unless
  # WALNUT_DEPLOY_BUILD_DIR put it elsewhere: then the fresh ones are still in TMPDIR, swept there.
  if [[ "$REHEARSAL" != "1" && "$(basename "$REPO_ROOT")" == open-walnut-build.reuse ]] \
    && tmp_parent="$(cd "${TMPDIR%/}" 2>/dev/null && pwd -P)" && [[ "$tmp_parent" != "$parent" ]]; then
    parents+=("$tmp_parent")
  fi
  for parent in "${parents[@]}"; do
    for clone in "$parent"/open-walnut-build.*; do
      [[ -d "$clone" && ! -L "$clone" && -O "$clone" && "$clone" != "$REPO_ROOT" ]] || continue
      [[ "$(basename "$clone")" =~ ^open-walnut-build\.[0-9a-f]{12}\.([0-9]+)$ ]] || continue
      if kill -0 "${BASH_REMATCH[1]}" 2>/dev/null; then continue; fi
      [[ "$clone" -ot "$LOCK_DIR" ]] || continue
      if pgrep -f "$clone/" >/dev/null 2>&1; then continue; fi
      rm -rf "$clone" 2>/dev/null || true
      echo "Removed a build clone an interrupted deploy left: $clone"
    done
  done
  return 0
}
sweep_build_clones

# ── Type-check the SPA before building it ───────────────────────────────────
# 2026-09-02: a deploy built the shared working tree while another agent was
# mid-refactor in a component (state variable deleted, a useMemo deps array
# still naming it). vite does not type-check, the smoke boot only asks for
# /api/config, so the bundle shipped and crashed on the first paint of `/` in
# every browser. `tsc --noEmit` on web/ names exactly that class of defect
# (`Cannot find name 'groupBy'`) in under a minute. A failure here is usually
# someone else's unfinished edit: wait for them or coordinate, and only reach
# for WALNUT_DEVPROD_SKIP_TSC=1 when the error is provably unrelated to `/`.
# tsc runs under a working node when this machine has one, else on $JS_BIN (bun; its
# own `#!/usr/bin/env node` line would need a node): the same check peaked at 8.3 GB
# under bun and 3.7 GB under node (scripts/lib/tsc-runtime.sh). A commit whose web/ another tool
# already type-checked, unchanged here, is not checked twice (scripts/lib/tsc-done.sh).
# While that other check still runs, a build in a clone of its own (deploy-committed.sh's) goes on beside it, and
# its result is read before the smoke boot. A build in the checkout that serves writes the live dist, which the
# CLI and the Mac app read, so it waits for the result first.
# shellcheck source=lib/tsc-done.sh
. "$REPO_ROOT/scripts/lib/tsc-done.sh"
web_typecheck() { # $1 = before | early | after
  walnut_web_typecheck "$1" "$REPO_ROOT" "$JS_BIN" "${BUILD_LOW[@]}" && return 0
  echo "web/ type-check FAILED — deploy aborted, production server on :$PORT untouched." >&2
  echo "A half-edited component ships as a first-paint crash; fix (or wait for the" >&2
  echo "author of) the errors above, or WALNUT_DEVPROD_SKIP_TSC=1 if provably unrelated." >&2
  exit 1
}
if [[ "$REPO_ROOT" != "$SERVE_ROOT" ]]; then web_typecheck early; else web_typecheck before; fi

# ── Build ───────────────────────────────────────────────────────────────────
# The dist first: the server bundle, web assets, data files and daemon
# binaries. Its bun goes first on PATH for the build only, so every script under
# it (build-daemon.sh, bun run) uses the same bun, and --bun runs the build
# tools that name node in their shebang (tsup, vite) on that bun too, so the
# build does not change with whether this machine also has a node.
# WALNUT_WEB_PREBUILT=1: its vite step takes a build another machine made of this exact tree
# with the same bun, when there is one (scripts/lib/web-prebuilt.sh: the build costs this
# machine 5.4 to 5.7 GB and minutes of CPU); WALNUT_DEVPROD_WEB_PREBUILT=0 always builds here.
# WALNUT_TSUP_SOURCEMAP=0: the dist's bundles carry no source map (tsup.config.ts: they cost
# the build about 1.7 GB at its peak). The server this deploy runs is the compiled file, which
# has none either, and bun never reads a linked map for a stack, so the Mac app's own
# `bun dist/cli.js web` reads the same stacks as before; WALNUT_DEVPROD_TSUP_SOURCEMAP=1 keeps them.
(cd "$REPO_ROOT" && WALNUT_WEB_PREBUILT="${WALNUT_DEVPROD_WEB_PREBUILT:-1}" WALNUT_TSUP_SOURCEMAP="${WALNUT_DEVPROD_TSUP_SOURCEMAP:-0}" PATH="$(dirname "$BUN_BIN"):$PATH" "${BUILD_LOW[@]}" "$BUN_BIN" --bun run web:build)

# Then the compiled files from that dist's web assets
# (--reuse-web: the file and the dist name the same hashed bundles, so the
# web-asset mirror, src/web/static-mirror.ts, sees one build either way). This
# machine's target and the Linux ones come from ONE build-binary run, so every
# file names the same commit. A sibling is optional: when the run fails, this
# machine's file alone is built again, and a deploy without it aborts.
# --deploy: no size report, and the archive packed fast.
build_files() {
  local -a args=(--deploy --reuse-web --target "$SELF_TARGET")
  local t
  for t in "$@"; do
    if [[ "$t" != "$SELF_TARGET" ]]; then args+=(--target "$t"); fi
  done
  (cd "$REPO_ROOT" && PATH="$(dirname "$BUN_BIN"):$PATH" "${BUILD_LOW[@]}" "$BUN_BIN" "$REPO_ROOT/scripts/build-binary.mjs" "${args[@]}")
}
BUILT_TARGETS=""
build_marker=""
SELFTEST_TMP=""
# Scratch this deploy makes before the smoke boot; also removed on any exit.
scratch_cleanup() {
  if [[ -n "${build_marker:-}" ]]; then rm -f "$build_marker" 2>/dev/null || true; fi
  if [[ -n "${SELFTEST_TMP:-}" ]]; then rm -rf "$SELFTEST_TMP" 2>/dev/null || true; fi
}
trap 'scratch_cleanup; release_lock' EXIT
build_marker="${TMPDIR:-/tmp}/open-walnut-dev-prod.build.$$"
: > "$build_marker"
# shellcheck disable=SC2086
if build_files $FILE_TARGETS; then
  BUILT_TARGETS="$SELF_TARGET $FILE_TARGETS"
elif [[ -n "$FILE_TARGETS" ]]; then
  echo "Building the files for $FILE_TARGETS failed; building walnut-$SELF_TARGET alone (host servers then fetch their own file)." >&2
  if ! build_files; then
    rm -f "$build_marker"
    echo "Building the compiled file failed: deploy aborted, production server on :$PORT untouched." >&2
    exit 1
  fi
  BUILT_TARGETS="$SELF_TARGET"
else
  rm -f "$build_marker"
  echo "Building the compiled file failed: deploy aborted, production server on :$PORT untouched." >&2
  exit 1
fi

web_typecheck after

# ── Stage the build on the temp volume before ANY boot ──────────────────────
# 2026-08-27: four consecutive deploys burned their whole readiness window and
# rolled back — a byte-identical cli.js booted in ~1s from the LKG copy under
# /var/folders but produced not one log line in 6+ minutes when launched from
# the repo path under /Users. Cause: on-access endpoint scanners hold the
# first open of every freshly written file, and a deploy always boots a
# freshly built dist at the exact moment the machine (and the scan queue) is
# busiest. The temp volume is outside the scan scope, so EVERY boot this
# script performs (smoke AND prod) runs from a staged copy there, never from
# the repo path. Staging itself is clonefile (metadata-only, no content
# reads), so it cannot stall on the scanner either. The compiled file's
# runtime tree is unpacked there too (<stage>/runtime), not into the data home.
STAGE_ROOT="${TMPDIR:-/tmp}"
STAGE_DIR="$STAGE_ROOT/open-walnut-stage.$(date +%s).$$"
# The service launcher, when it keeps the server (WALNUT_DEVPROD_LAUNCHER, scripts/lib/devprod-launcher.sh).
# shellcheck source=scripts/lib/devprod-launcher.sh
source "$REPO_ROOT/scripts/lib/devprod-launcher.sh"
svc_init
case "$SVC_MODE" in
  launcher) echo "The service launcher keeps the server ($SVC_PLIST): this deploy asks it to switch." ;;
  install) echo "Installing the service launcher with this deploy ($SVC_PLIST)." ;;
  remove) echo "Taking the service launcher away with this deploy (WALNUT_DEVPROD_LAUNCHER=0)." ;;
esac
STAGE_IN_USE=0

# Copy one file or tree: clonefile on macOS (APFS: metadata only), plain cp elsewhere.
clone_copy() {
  if [[ "$(uname -s)" == "Darwin" ]] && cp -Rc "$1" "$2" 2>/dev/null; then
    return 0
  fi
  rm -rf "$2" 2>/dev/null || true
  cp -R "$1" "$2"
}

# macOS empties the temp volume of old files every night at 03:35 (com.apple.bsd.dirhelper): each file
# created AND last read more than 3 days ago goes. A clone keeps its source's times, and reads do not
# move the access time here, so a stage made minutes before was old already. 2026-12-23: the package
# pool lost 48,639 of its 48,647 files (every deploy after it failed its plugin check), and the running
# server's stage 3,758 source files and most of its runtime tree. So what a deploy leaves on the temp
# volume gets an access time years ahead: the file times that caches compare (modification) stay.
# Running a program or mapping a library sets the access time back to now, so those stay 3 days past their
# last start. Stages and pools are removed by this script.
spare_from_temp_cleaner() {
  find "$@" ! -type d -exec touch -h -a -t "$(( $(date +%Y) + 2 ))01010000" {} + 2>/dev/null || true
}

# WALNUT_INSTALL_DIR (constants.ts) walks up from the bundle looking for a .git
# next to a package.json, which a stage never has: since staging landed, the
# server believed it was an npm install, so "Fix Walnut" hid and "Ask AI to
# fix" would have cloned upstream instead of repairing THIS checkout. The
# marker hands it the repo the stage was built from (the file's walk starts in
# <stage>/runtime/<build>/dist and reaches the stage dir the same way).
stage_source_root() {
  printf '%s\n' "$SERVE_ROOT" > "$STAGE_DIR/.walnut-source-root" || return 1
  stage_plugin_source "$STAGE_DIR"
}

# External plugins import Walnut's own modules from source (plugin-source-tree.ts), and
# the npm packages that source and the plugins import from the node_modules beside it.
# From the serve root they read whatever is on disk there, other agents' half-written
# files included (2026-10-30: a plugin check refused a deploy because the checkout's
# engine-switch.ts imported a module not written yet; a restart in that minute would
# have loaded no external plugin), and a node_modules another task reinstalls at any
# time (2026-11-17 22:39 UTC: a plugin store update reloaded an external tracker plugin
# while the checkout ran an install, chalk was missing, and the whole update rolled
# back). So every deploy stages its own copy: the built src/ (and the packages/ src/
# imports from), its package.json (a bundle's `#ws` import and the version resolve
# through it), and a snapshot of the build's own node_modules (clone_deps), and names it
# in .walnut-plugin-source. Nothing in it links back to a working directory. Best effort:
# without it plugins read the serve root as before.
PLUGIN_SOURCE_DIRS="src packages"
stage_plugin_source() {
  local dir="$1"
  [[ -d "$REPO_ROOT/src/integrations" && -d "$REPO_ROOT/node_modules" ]] || return 0
  rm -rf "$dir/plugin-source" "$dir/.walnut-plugin-source" 2>/dev/null || true
  local part ok=1
  mkdir -p "$dir/plugin-source" || ok=0
  # Every top-level dir src/ imports from (the guard in dev-prod-lkg-stages.test.ts
  # reads src/ and fails when a new one is not listed here).
  for part in $PLUGIN_SOURCE_DIRS; do
    [[ "$ok" == 1 ]] || break
    clone_copy "$REPO_ROOT/$part" "$dir/plugin-source/$part" || ok=0
  done
  if [[ "$ok" == 1 ]] \
    && cp "$REPO_ROOT/package.json" "$dir/plugin-source/package.json" \
    && { pool_plugin_deps "$REPO_ROOT/node_modules" "$REPO_ROOT/packages" "$dir/plugin-source" \
      || clone_deps "$REPO_ROOT/node_modules" "$dir/plugin-source/node_modules" "$REPO_ROOT/packages"; } \
    && printf '%s\n' "$dir/plugin-source" > "$dir/.walnut-plugin-source"; then
    return 0
  fi
  rm -rf "$dir/plugin-source" "$dir/.walnut-plugin-source" 2>/dev/null || true
  echo "Warning: could not stage the built source and dependencies for plugins; they read $SERVE_ROOT/src and its node_modules." >&2
  return 0
}

# A copy of the node_modules $1 at $2 that nothing else changes. Each top-level entry is
# followed to the real package (a committed deploy's node_modules links into its
# dependency mirror, which scripts/deploy-committed.sh prunes), except a workspace
# package of $3 (packages/), which links to the staged packages/ beside it: one copy, the
# one src/ imports by relative path. Copy-on-write on APFS (about 20 s for 48k files on
# the maintainer's Mac) and where Linux can reflink, hard links elsewhere on one volume
# (an install unlinks and rewrites files, never edits them in place), else a full copy.
clone_deps() {
  local src="$1" dst="$2" pkgs up="${4:-}" e name real
  pkgs="$(cd -P "$3" 2>/dev/null && pwd -P || printf '%s' "$3")"
  mkdir "$dst" || return 1
  for e in "$src"/* "$src"/.bin; do
    [[ -d "$e" ]] || continue   # a broken link, a stray file, an empty glob
    name="${e##*/}"
    if [[ "$name" == @* && ! -L "$e" ]]; then
      clone_deps "$e" "$dst/$name" "$pkgs" "../$up" || return 1
      continue
    fi
    real="$(cd -P "$e" && pwd -P)" || return 1
    if [[ "$real" == "$pkgs"/* ]]; then
      ln -s "../${up}packages/${real#"$pkgs"/}" "$dst/$name" || return 1
    else
      clone_dir "$real" "$dst/$name" || return 1
    fi
  done
}

clone_dir() {
  if [[ "${CLONE_OS:=$(uname -s)}" == "Darwin" ]]; then
    cp -Rc "$1" "$2" 2>/dev/null && return 0
    rm -rf "$2"; cp -R "$1" "$2"; return
  fi
  cp -a --reflink=always "$1" "$2" 2>/dev/null && return 0
  rm -rf "$2"
  cp -al "$1" "$2" 2>/dev/null && return 0
  rm -rf "$2"; cp -a "$1" "$2"
}

# ── Shared plugin dependencies ──────────────────────────────────────────────
# Each deploy staged its own copy of the build's node_modules three times (the stage, the service
# launcher's clone in versions/, the LKG): about 54,000 new files each, 160,000 a deploy, while the
# install had not changed. On the Mac every burst of new files raised fseventsd's memory a step that
# never came back while a program that subscribed to file events read none (2026-12-05: 32 MB to
# 8.3 GB in twelve hours, about 230 MB more in each ten minutes that held a restart). Now one copy of
# an install, a pool keyed by what it holds, serves every stage: a stage's node_modules is a dir of
# links, one per package, into the pool, and its workspace packages still link to its own packages/
# (the one copy src/ imports by path; an npm package that imports a workspace package would not find
# it from the pool, and none does). The pool holds no workspace package and nothing else changes
# it; the plugin-source dir names its pool in .walnut-plugin-deps, and a pool no stage, version or
# LKG names, unused for two hours, goes (sweep_plugin_deps). Stages use the pool on the temp volume
# (see STAGE_ROOT); the launcher's versions and the LKG, which outlive a reboot that empties it, use
# a kept copy of the same pool beside the LKG. WALNUT_DEVPROD_PLUGIN_DEPS=0 copies per stage as before.
PLUGIN_DEPS_TMP=""
PLUGIN_DEPS_KEEP=""
PLUGIN_DEPS_BUN="${BUN_VERSION:-unknown}"
export PLUGIN_DEPS_BUN
if [[ "${WALNUT_DEVPROD_PLUGIN_DEPS:-1}" != "0" ]]; then
  PLUGIN_DEPS_TMP="${STAGE_ROOT%/}/open-walnut-plugin-deps"
  PLUGIN_DEPS_KEEP="$(dirname "${LKG_DIR%/}")/open-walnut-plugin-deps"
fi

# The key of the install at node_modules $1 (workspace packages of $2 left out): every package's
# name, real path and the times of its dir and package.json, and the repo's patches ($3).
plugin_deps_key() {
  /usr/bin/env perl -MCwd=abs_path -MDigest::SHA=sha256_hex -e '
    my ($nm, $pkgs, $patches) = @ARGV;
    my $ws = abs_path($pkgs) // "";
    my @lines;
    my $entry = sub {
      my ($name, $p) = @_;
      my $real = abs_path($p) // return;
      return unless -d $real;
      # A workspace package is not in the pool, but which ones the stage links to is part of the key.
      if ($ws ne "" && index($real, "$ws/") == 0) { push @lines, join("\t", "workspace", $name, substr($real, length($ws) + 1)); return }
      # A nested install (foo/node_modules/bar upgraded in place) moves the nested dir, not foo.
      my @d = stat($real); my @j = stat("$real/package.json"); my @n = stat("$real/node_modules");
      push @lines, join("\t", $name, $real, $d[9] // "", $j[9] // "", $n[9] // "");
    };
    opendir(my $dh, $nm) or exit 1;
    for my $e (sort grep { $_ ne "." && $_ ne ".." } readdir($dh)) {
      next if $e =~ /^\./ && $e ne ".bin";
      if ($e =~ /^@/ && ! -l "$nm/$e") {
        opendir(my $sh, "$nm/$e") or next;
        $entry->("$e/$_", "$nm/$e/$_") for sort grep { $_ ne "." && $_ ne ".." } readdir($sh);
      } else { $entry->($e, "$nm/$e") }
    }
    for my $lock (@ARGV[3 .. $#ARGV]) {
      open(my $fh, "<", $lock) or next; local $/; push @lines, "lock\t$lock\t" . sha256_hex(<$fh> // "");
    }
    push @lines, "bun\t" . ($ENV{PLUGIN_DEPS_BUN} // "");
    if (opendir(my $ph, $patches)) {
      for my $f (sort grep { -f "$patches/$_" } readdir($ph)) {
        open(my $fh, "<", "$patches/$f") or next; local $/; push @lines, "patch\t$f\t" . sha256_hex(<$fh> // "");
      }
    }
    exit 1 unless @lines;
    print substr(sha256_hex(join("\n", @lines)), 0, 16);
  ' "$1" "$2" "${3:-}" "$(dirname "$1")/bun.lock"
}

# The dir of links $2 into the packages of node_modules $1: a package dir becomes a link to it (by
# real path), a scope dir is made and filled the same way, and a link is copied as it reads, with a
# target under $3 moved under $4 (a pool and its kept copy). A link left as it reads is a workspace
# package's relative link (../packages/x), which lands in the packages/ beside $2.
plugin_deps_tree() {
  mkdir "$2" || return 1
  /usr/bin/env perl -MCwd=abs_path -e '
    my ($src, $dst, $from, $to) = @ARGV;
    # Links are written by real path (/private/var/... where TMPDIR reads /var/...): so is the prefix.
    if ($from ne "") { $from =~ s{/+$}{}; $from = (abs_path($from) // $from) . "/"; $to =~ s{/+$}{}; $to .= "/" }
    sub walk {
      my ($s, $d, $depth) = @_;
      opendir(my $dh, $s) or die "cannot read $s\n";
      for my $e (grep { $_ ne "." && $_ ne ".." } readdir($dh)) {
        my ($sp, $dp) = ("$s/$e", "$d/$e");
        if (-l $sp) {
          my $t = readlink($sp);
          $t = $to . substr($t, length($from)) if $from ne "" && index($t, $from) == 0;
          symlink($t, $dp) or die "cannot link $dp\n";
        } elsif (-d $sp && $depth == 0 && $e =~ /^@/) {
          mkdir($dp) or die "cannot make $dp\n";
          walk($sp, $dp, 1);
        } elsif (-d $sp) {
          symlink(abs_path($sp), $dp) or die "cannot link $dp\n";
        }
      }
    }
    walk($src, $dst, 0);
  ' "$1" "$2" "${3:-}" "${4:-}"
}

# Put the finished copy $1 in place as pool $2, or drop it when another deploy put one there first.
plugin_deps_place() {
  if [[ -d "$2/node_modules" ]]; then rm -rf "$1"; return 0; fi
  rm -rf "$2"
  mv "$1" "$2" || { rm -rf "$1"; return 1; }
  # A pool made in between: mv put ours inside it.
  rm -rf "$2/${1##*/}"
}

# Whether pool dir $2 still holds every package of node_modules $1 (a workspace package is a link there).
plugin_deps_whole() {
  [[ -d "$2" ]] || return 1
  local e name
  for e in "$1"/* "$1"/@*/*; do
    name="${e#"$1"/}"
    [[ -f "$e/package.json" && ! -L "$2/$name" ]] || continue
    [[ -f "$2/$name/package.json" ]] || return 1
  done
}

# Stage the dependencies of plugin-source $3 from the build's node_modules $1 (workspace packages in
# $2) through the pool on the temp volume, made once per install. Fails (the caller copies as before)
# with the pool off or anything amiss, leaving no node_modules behind.
pool_plugin_deps() {
  [[ -n "${PLUGIN_DEPS_TMP:-}" ]] || return 1
  local nm="$1" pkgs="$2" ps="$3" key root pool tmp
  key="$(plugin_deps_key "$nm" "$pkgs" "$(dirname "$nm")/patches" 2>/dev/null)" && [[ "$key" =~ ^[0-9a-f]{16}$ ]] || return 1
  mkdir -p "$PLUGIN_DEPS_TMP" || return 1
  root="$(cd -P "$PLUGIN_DEPS_TMP" && pwd -P)" || return 1
  # A pool on the temp volume serves one UTC day: the volume's cleaner takes files nothing read for
  # days, and a pool many stages share would otherwise outlive what it holds.
  pool="$root/$key.$(date -u +%Y%m%d)"
  if ! plugin_deps_whole "$nm" "$pool/node_modules"; then
    tmp="$root/.make.$key.$$"
    rm -rf "$tmp"; mkdir -p "$tmp" || return 1
    # The same copy a stage made for itself before; dropped when an install ran meanwhile.
    if ! clone_deps "$nm" "$tmp/node_modules" "$pkgs" \
      || [[ "$(plugin_deps_key "$nm" "$pkgs" "$(dirname "$nm")/patches" 2>/dev/null)" != "$key" ]]; then
      rm -rf "$tmp"; return 1
    fi
    spare_from_temp_cleaner "$tmp"
    # The cleaner may have run between the copy and the line above.
    plugin_deps_whole "$nm" "$tmp/node_modules" || { rm -rf "$tmp"; return 1; }
    # A pool that lost files makes way for the whole one at the same path, where running stages link.
    if [[ -d "$pool" ]]; then
      echo "The shared plugin dependencies at $pool lost files; made again." >&2
      mv "$pool" "$tmp.damaged" 2>/dev/null || { rm -rf "$tmp"; return 1; }
    fi
    plugin_deps_place "$tmp" "$pool" || return 1
    rm -rf "$tmp.damaged"
  fi
  touch "$pool"
  rm -rf "$ps/node_modules"
  if plugin_deps_tree "$pool/node_modules" "$ps/node_modules" && printf '%s\n' "$pool" > "$ps/.walnut-plugin-deps"; then
    return 0
  fi
  rm -rf "$ps/node_modules" "$ps/.walnut-plugin-deps"
  return 1
}

# The kept copy (beside the LKG) of pool $1, made from it when missing; prints its dir.
plugin_deps_keep() {
  [[ -n "${PLUGIN_DEPS_KEEP:-}" && -d "$1/node_modules" ]] || return 1
  local key keep tmp root src
  key="$(basename "$1")"; key="${key%%.*}"; [[ "$key" =~ ^[0-9a-f]{16}$ ]] || return 1
  mkdir -p "$PLUGIN_DEPS_KEEP" || return 1
  root="$(cd -P "$PLUGIN_DEPS_KEEP" && pwd -P)" || return 1
  src="$(cd -P "$1" && pwd -P)" || return 1
  keep="$root/$key"
  if [[ "$src" != "$keep" && ! -d "$keep/node_modules" ]]; then
    tmp="$root/.make.$key.$$"
    rm -rf "$tmp"
    clone_copy "$src" "$tmp" || { rm -rf "$tmp"; return 1; }
    plugin_deps_place "$tmp" "$keep" || return 1
  fi
  touch "$keep"
  printf '%s' "$keep"
}

# Point plugin-source $2 (a copy of $1's, its node_modules not yet carried) at the kept copy of $1's
# pool. Fails, leaving $2 without node_modules, when $1 has no pool or the kept copy cannot be made.
keep_plugin_deps() {
  local pool keep
  pool="$(cat "$1/.walnut-plugin-deps" 2>/dev/null)" && [[ -d "$pool/node_modules" ]] || return 1
  pool="$(cd -P "$pool" && pwd -P)" || return 1
  keep="$(plugin_deps_keep "$pool")" || return 1
  rm -rf "$2/node_modules" "$2/.walnut-plugin-deps"
  if plugin_deps_tree "$1/node_modules" "$2/node_modules" "$pool/" "$keep/" && printf '%s\n' "$keep" > "$2/.walnut-plugin-deps"; then
    return 0
  fi
  rm -rf "$2/node_modules" "$2/.walnut-plugin-deps"
  return 1
}

# Pools that no stage, version of the service launcher or LKG names any more, and that nothing used
# for two hours (a deploy beside this one may be staging from one), go; so do copies cut short.
sweep_plugin_deps() {
  local root pool named="" m
  for m in "$STAGE_ROOT"/open-walnut-stage.*/plugin-source/.walnut-plugin-deps \
    "${SVC_DIR:-/nonexistent}"/versions/*/plugin-source/.walnut-plugin-deps \
    "${LKG_DIR%/}"/plugin-source/.walnut-plugin-deps "${LKG_DIR%/}.tmp"/plugin-source/.walnut-plugin-deps; do
    [[ -f "$m" ]] && named="$named
$(cat "$m" 2>/dev/null)"
  done
  for root in "$PLUGIN_DEPS_TMP" "$PLUGIN_DEPS_KEEP"; do
    [[ -n "$root" && -d "$root" ]] || continue
    root="$(cd -P "$root" && pwd -P)" || continue
    for pool in "$root"/* "$root"/.make.*; do
      [[ -d "$pool" && ! -L "$pool" ]] || continue
      case "${pool##*/}" in .make.*) ;; *) [[ "${pool##*/}" =~ ^[0-9a-f]{16}(\.[0-9]{8})?$ ]] || continue ;; esac
      grep -qxF "$pool" <<<"$named" && continue
      [[ -n "$(find "$pool" -maxdepth 0 -mmin +120 2>/dev/null)" ]] || continue
      rm -rf "$pool" 2>/dev/null || true
    done
  done
  return 0
}

# The staged plugin source of $1 (a stage or the LKG) carried into $2, renamed to $3 (or
# $2). Its dependencies are copied again (clone_deps), so the copy outlives $1; with
# $4 = borrow they are linked instead: a rollback stage, made while production is down,
# borrows the LKG's, and snapshot_lkg gives it its own before replacing the LKG (unborrow_lkg_deps).
carry_plugin_source() {
  [[ -d "$1/plugin-source/src" ]] || return 0
  local from="$1/plugin-source" to="$2/plugin-source" e ok=1
  mkdir -p "$to" || ok=0
  for e in "$from"/*; do
    [[ "$ok" == 1 ]] || break
    [[ "${e##*/}" == node_modules ]] && continue
    clone_copy "$e" "$to/${e##*/}" || ok=0
  done
  # No dependencies (an old stage's link whose checkout is gone): no marker either, so the
  # loader reads the serve root instead of a copy that resolves no package.
  [[ -d "$from/node_modules" ]] || ok=0
  if [[ "$ok" == 1 ]]; then
    if [[ "${4:-}" == borrow ]]; then
      ln -s "$from/node_modules" "$to/node_modules" || ok=0
    elif [[ -f "$from/.walnut-plugin-deps" ]] && keep_plugin_deps "$from" "$to"; then
      :
    else
      rm -f "$to/.walnut-plugin-deps"
      clone_deps "$from/node_modules" "$to/node_modules" "$from/packages" || ok=0
    fi
  fi
  if [[ "$ok" == 1 ]] && printf '%s\n' "${3:-$2}/plugin-source" > "$2/.walnut-plugin-source"; then
    return 0
  fi
  rm -rf "$to" "$2/.walnut-plugin-source" 2>/dev/null || true
  return 0
}

# A rollback stage borrows the LKG's plugin dependencies (carry_plugin_source borrow,
# only stage_lkg_for_rollback does). Before the LKG is replaced, each such stage that
# something still runs from (its server, or the daemon and session children it left,
# which can live for days) gets its own copy in place of the link.
unborrow_lkg_deps() {
  local s link lkg_nm
  lkg_nm="$(cd -P "$LKG_DIR/plugin-source/node_modules" 2>/dev/null && pwd -P)" || return 0
  for s in "$STAGE_ROOT"/open-walnut-stage.rollback.*; do
    link="$s/plugin-source/node_modules"
    [[ -L "$link" && "$(cd -P "$link" 2>/dev/null && pwd -P)" == "$lkg_nm" ]] || continue
    stage_has_live_process "$s" >/dev/null || continue   # nothing runs: the reaper takes it
    rm -rf "$link.new"
    if [[ -f "$LKG_DIR/plugin-source/.walnut-plugin-deps" ]] && plugin_deps_tree "$link" "$link.new" \
      && cp "$LKG_DIR/plugin-source/.walnut-plugin-deps" "$s/plugin-source/.walnut-plugin-deps" \
      && rm "$link" && mv "$link.new" "$link"; then
      spare_from_temp_cleaner "$link"
      continue
    fi
    rm -f "$s/plugin-source/.walnut-plugin-deps"
    rm -rf "$link.new"
    if clone_deps "$link" "$link.new" "$LKG_DIR/plugin-source/packages" && rm "$link" && mv "$link.new" "$link"; then
      spare_from_temp_cleaner "$link"
      continue
    fi
    rm -rf "$link.new"
    return 1
  done
}

# The compiled files this deploy built (only those newer than the build's
# marker: a dist-bin/ of an earlier build may still hold other targets).
stage_files() {
  mkdir -p "$STAGE_DIR/dist-bin" || return 1
  local t src
  for t in $BUILT_TARGETS; do
    src="$REPO_ROOT/dist-bin/walnut-$t"
    if [[ ! -f "$src" || ! "$src" -nt "$build_marker" ]]; then
      if [[ "$t" == "$SELF_TARGET" ]]; then
        echo "The build left no fresh $src." >&2
        return 1
      fi
      echo "Warning: no fresh walnut-$t from this build; it is not staged." >&2
      continue
    fi
    clone_copy "$src" "$STAGE_DIR/dist-bin/walnut-$t" || return 1
  done
  stage_source_root || return 1
}

# A stage that never became the running server is trash on exit (smoke failure,
# staging failure, aborted deploy). One that DID launch stays: the server reads
# web assets from it per-request for its whole lifetime.
stage_cleanup() {
  if [[ -n "${STAGE_DIR:-}" && "$STAGE_IN_USE" != "1" ]]; then
    rm -rf "$STAGE_DIR" 2>/dev/null || true
    # The launcher's copy of it (svc_copy_version), whole or cut short: no state or request names it yet.
    if [[ -n "${SVC_DIR:-}" && "${STAGE_DIR##*/}" == open-walnut-stage.* ]]; then
      rm -rf "$SVC_DIR/versions/${STAGE_DIR##*/}" 2>/dev/null || true
    fi
  fi
}

trap 'scratch_cleanup; stage_cleanup; release_lock' EXIT
staged_ok=1
stage_files || staged_ok=0
if (( ! staged_ok )); then
  # Pre-kill: the old server is still serving. A staging failure usually means
  # the disk is full — this deploy would only get worse past this point.
  rm -rf "$STAGE_DIR" 2>/dev/null || true
  echo "Failed to stage the build at $STAGE_DIR (disk full?); deploy aborted, prod untouched." >&2
  exit 1
fi
SERVER_FILE="$STAGE_DIR/dist-bin/walnut-$SELF_TARGET"
echo "Staged the compiled files for boot: $(cd "$STAGE_DIR/dist-bin" && ls | tr '\n' ' ')in $STAGE_DIR/dist-bin"

# Pre-kill: a darwin file must carry Walnut's fixed Mach-O UUID and signing
# identifier (scripts/lib/macho-identity.mjs). macOS keys the user's Local
# Network choice for an unbundled program on its path and UUID, so a build that
# lost them would be asked about again wherever it runs on its own.
if [[ "$SELF_TARGET" == darwin-* ]] && ! why="$("$BUN_BIN" "$REPO_ROOT/scripts/lib/macho-identity.mjs" check "$SERVER_FILE" "walnut-$SELF_TARGET" 2>&1)"; then
  echo "walnut-$SELF_TARGET does not carry Walnut's macOS identity: $why" >&2
  echo "Deploy aborted before the kill, prod untouched." >&2
  exit 1
fi

# The server program for a build: the compiled file, whose runtime tree lives
# in the runtime/ dir beside its dist-bin/ (WALNUT_RUNTIME_DIR names that
# parent, src/binary/runtime-tree.ts). Sets the global array server_argv;
# `web --port N` follows it, after `env` and its -u options. A rehearsal adds its
# private data and daemon dirs, and makes that daemon dir a persistent one as production's is
# (WALNUT_DAEMON_PERSISTENT, local-daemon.ts: no parent watchdog, its sessions outlive the
# daemon; a named dir reaps them otherwise), so its deploys show what production's do to sessions.
# The engine settings the file asked for (ask_engine_env) go before it.
set_server_argv() {
  local engine=()
  if [[ "${engine_env_file:-}" == "$1" ]]; then engine=(${engine_env[@]+"${engine_env[@]}"}); fi
  server_argv=(WALNUT_RUNTIME_DIR="$(dirname "$(dirname "$1")")/runtime" ${engine[@]+"${engine[@]}"} "$1")
  if [[ "$REHEARSAL" == "1" ]]; then
    server_argv=(OPEN_WALNUT_HOME="$REHEARSAL_HOME" WALNUT_DAEMON_DIR="$REHEARSAL_DAEMON_DIR" WALNUT_DAEMON_PERSISTENT=1 "${server_argv[@]}")
  fi
  if [[ "$REHEARSAL" == "1" && "${WALNUT_DEVPROD_REHEARSAL_FAIL_LAUNCH:-0}" == "1" && "${rehearsal_fail_armed:-0}" == "1" ]]; then
    # The new server (the real build) answers /api/config but cannot serve the
    # web app: its static root and the asset mirror point at nothing, so the
    # check after readiness fails and the deploy rolls back to the LKG.
    server_argv=(WALNUT_WEB_STATIC_DIR="$TMPDIR/rehearsal-no-static" WALNUT_WEB_STATIC_MIRROR="$TMPDIR/rehearsal-no-mirror/none" "${server_argv[@]}")
  fi
}

# The engine settings a server of `$1` starts with (`walnut __engine-env`, src/lib/server-engine-env.ts):
# the file says them itself, as an engine that does not know one refuses to start. Asked once, of the
# new build, while the old server still serves; the smoke boot starts with them too. A rollback never
# waits on this: any other file starts without them, as every build did before.
ask_engine_env() {
  engine_env_file="$1"
  engine_env=()
  local line
  while IFS= read -r line; do
    if [[ "$line" =~ ^BUN_JSC_[A-Za-z]+=[A-Za-z0-9._]+$ ]]; then engine_env+=("$line"); fi
  # runs-plain: it starts itself once for its version and ends; it opens no connection.
  done < <(env -u BUN_BE_BUN WALNUT_RUNTIME_DIR="$(dirname "$(dirname "$1")")/runtime" "$1" __engine-env </dev/null 2>/dev/null || true)
}

# ── Every run of a compiled file goes through Walnut.app ────────────────────
# `host_prefix_for [--once] <walnut file> [args...]` approves `<file> args...` in the session
# host's manifest and sets the global array host_prefix to (<Walnut.app executable>
# --session-host --), to go between a run's env assignments and the file. Empty
# (the file then runs as its own program) off macOS, with WALNUT_SESSION_HOST=0,
# with no Walnut.app that knows the flag, for a file too old to approve itself, or
# when the approval takes over 60 s (a Mac at a load of 150 starts the file slowly); host_why says which. host_env holds the
# VAR=value words the approval runs with (the file's runtime dir, a rehearsal's
# home), never put on the approved command.
#
# Why every run, not only the server's (2026-11-12, the user: "every day bro"): a
# darwin file macOS holds responsible for itself is its own program to Local Network
# privacy, keyed on its path, and every deploy's stage is a new path. The deploy ran
# the selftest, the smoke boot (and the daemon it starts), the plugin check and a
# rollback straight from the file. That was harmless while deploys ran inside a
# Walnut session, whose processes macOS holds Walnut.app responsible for; from the
# land queue (a launchd agent, its own responsible program) the smoke boot's daemon
# probed the cloud metadata address 169.254.169.254 and macOS asked "Allow
# walnut-darwin-arm64 to find devices on local networks?" for that stage. Under the
# host the responsible program is Walnut.app, whoever runs the deploy.
# tests/scripts/dev-prod-file-runs-under-host.test.ts fails on a run of a compiled
# file in this script that does not go through it.
host_prefix_for() {
  host_prefix=()
  host_why=""
  if [[ "$(uname -s)" != "Darwin" ]]; then host_why="not macOS"; return 0; fi
  if [[ "${WALNUT_SESSION_HOST:-1}" == "0" ]]; then host_why="WALNUT_SESSION_HOST=0"; return 0; fi
  local once=() file out="" rc=0 waited=0 apid outf errf
  # --once: a run that ends by itself, the first approval to go when the manifest is full.
  if [[ "${1:-}" == "--once" ]]; then once=(--once); shift; fi
  file="$1"
  shift
  outf="$(mktemp "${TMPDIR:-/tmp}/walnut-host-approve.XXXXXX")" || { host_why="no temp file"; return 0; }
  # Its words go to the deploy's stderr, never into the server log: the readiness
  # loop reads any new byte there as the new server's first output.
  errf="$outf.err"
  # runs-plain: the approval itself, which must run before the host can; it opens no connection and ends within 60 s.
  env -u BUN_BE_BUN -u WALNUT_RUNTIME_DIR ${host_env[@]+"${host_env[@]}"} \
    "$file" __session-host-approve ${once[@]+"${once[@]}"} -- "$file" "$@" \
    </dev/null >"$outf" 2>"$errf" &
  apid=$!
  while kill -0 "$apid" 2>/dev/null && (( waited < 120 )); do sleep 0.5; waited=$(( waited + 1 )); done
  if kill -0 "$apid" 2>/dev/null; then
    kill -9 "$apid" 2>/dev/null || true
    rc=124
  fi
  wait "$apid" 2>/dev/null || rc=$?
  out="$(head -n 1 "$outf" 2>/dev/null || true)"
  if [[ -s "$errf" ]]; then sed 's/^/  /' "$errf" | head -n 5 >&2 || true; fi
  rm -f "$outf" "$errf"
  if (( rc == 0 )) && [[ "$out" == /*/Walnut.app/Contents/MacOS/Walnut && -x "$out" ]]; then
    host_prefix=("$out" --session-host --)
  else
    host_why="session host not used, status $rc"
  fi
}

# `kill_with_children <signal> <pid>`: signal a run started through the host and the
# two generations under it (the host's disclaimed second generation, then the file),
# children first. A SIGKILL is never forwarded the way the host forwards SIGTERM,
# so a forced end of the host alone would leave the file running. Read from the
# process table by parent pid, never by name; pid <= 1 is never signalled.
kill_with_children() {
  local sig="$1" root="$2" gen kids="" next="" p
  [[ "$root" =~ ^[0-9]+$ ]] && (( 10#$root > 1 )) || return 0
  gen="$root"
  for _ in 1 2; do
    next=""
    for p in $gen; do
      next="$next $(ps -A -o pid= -o ppid= 2>/dev/null | awk -v pp="$p" '$2 == pp { print $1 }' || true)"
    done
    kids="$next $kids"
    gen="$next"
  done
  for p in $kids "$root"; do
    [[ "$p" =~ ^[0-9]+$ ]] && (( 10#$p > 1 )) || continue
    kill "-$sig" "$p" 2>/dev/null || true
  done
}

# ── Self-test of the compiled file ──────────────────────────────────────────
# `walnut __selftest` checks the parts of the file a server boot does not reach
# on a fresh machine (SQLite on bun, the worker threads, the tokenizer, the
# daemon source) and unpacks the runtime tree the server will run from, into
# the stage, so the first boot does not write it. Isolated like the smoke boot.
step_took "build"
if [[ "${WALNUT_DEVPROD_SKIP_SELFTEST:-0}" != "1" ]]; then
  SELFTEST_TMP="$(mktemp -d "${TMPDIR:-/tmp}/walnut-selftest.XXXXXX")"
  mkdir -p "$SELFTEST_TMP/home" "$SELFTEST_TMP/daemon"
  echo "Self-testing $SERVER_FILE."
  host_env=(WALNUT_RUNTIME_DIR="$STAGE_DIR/runtime")
  host_prefix_for --once "$SERVER_FILE" __selftest
  selftest_run() {
    env -u VITEST -u OPEN_WALNUT_EPHEMERAL -u WALNUT_STREAMS_DIR -u BUN_BE_BUN \
      OPEN_WALNUT_HOME="$SELFTEST_TMP/home" \
      WALNUT_DAEMON_DIR="$SELFTEST_TMP/daemon" \
      WALNUT_RUNTIME_DIR="$STAGE_DIR/runtime" \
      ${host_prefix[@]+"${host_prefix[@]}"} \
      "$SERVER_FILE" __selftest
  }
  selftest_rc=0
  selftest_run || selftest_rc=$?
  if (( selftest_rc == 125 && ${#host_prefix[@]} > 0 )); then
    # 125 is the session host's own refusal, never the self-test's verdict.
    echo "Walnut.app's session host refused the self-test (exit 125); running it directly." >&2
    host_prefix=()
    selftest_rc=0
    selftest_run || selftest_rc=$?
  fi
  if (( selftest_rc != 0 )); then
    rm -rf "$SELFTEST_TMP" "$STAGE_DIR" 2>/dev/null || true
    echo "Self-test FAILED: the compiled file is broken; deploy aborted, production server on :$PORT untouched." >&2
    exit 1
  fi
  rm -rf "$SELFTEST_TMP" 2>/dev/null || true
  SELFTEST_TMP=""
  step_took "self-test"
fi
# The stage is complete (the self-test unpacked its runtime tree), and may wait here for a quiet moment.
spare_from_temp_cleaner "$STAGE_DIR"

# ── Pre-kill plugin load check ──────────────────────────────────────────────
# 2026-10-25: a deploy came up with every external plugin failing to bundle
# ("build2 is not a function") for almost two hours; the smoke boot below runs on
# an empty data home, so it never loads one. Here the new file loads each plugin
# the running server has active, from the installed plugins dir, WITHOUT
# activating it (nothing syncs, sends or posts: src/core/plugins/plugin-load-check.ts),
# with its own temp data home, daemon dir and runtime tree; it reads plugin code
# in place and none of the user's data. A plugin active on :$PORT that fails here
# aborts the deploy; one that fails there too, or no answer from :$PORT, only
# warns. It runs beside the smoke boot and is read after it. "Could not tell"
# (its deadline) proceeds unless WALNUT_DEVPROD_PLUGIN_STRICT=1.
PLUGIN_CHECK_TMP=""
PLUGIN_CHECK_PID=""
# Bash's own list of running jobs, never kill -0: the check may have ended minutes ago, during the
# smoke boot, and its pid may be another process's by now.
plugin_check_running() {
  [[ -n "$PLUGIN_CHECK_PID" ]] || return 1
  case $'\n'"$(jobs -rp)"$'\n' in *$'\n'"$PLUGIN_CHECK_PID"$'\n'*) return 0 ;; esac
  return 1
}
plugin_check_cleanup() {
  if plugin_check_running; then
    kill_with_children 9 "$PLUGIN_CHECK_PID"
  fi
  PLUGIN_CHECK_PID=""
  if [[ -n "$PLUGIN_CHECK_TMP" ]]; then
    # Again after a moment: a process just killed can still write a last file.
    rm -rf "$PLUGIN_CHECK_TMP" 2>/dev/null || { sleep 0.5; rm -rf "$PLUGIN_CHECK_TMP" 2>/dev/null || true; }
  fi
  PLUGIN_CHECK_TMP=""
}
trap 'plugin_check_cleanup; scratch_cleanup; stage_cleanup; release_lock' EXIT

# The server's data home: a rehearsal's own, else the default the launch leaves
# (OPEN_WALNUT_HOME is unset for it, so os.homedir()/.open-walnut).
PLUGINS_DIR="${REHEARSAL_HOME:-$HOME/.open-walnut}/plugins"
if [[ "${WALNUT_DEVPROD_SKIP_PLUGIN_CHECK:-0}" != "1" && -d "$PLUGINS_DIR" ]]; then
  PLUGIN_CHECK_SECS="${WALNUT_DEVPROD_PLUGIN_CHECK_SECS:-180}"
  PLUGIN_CHECK_TMP="$(mktemp -d "${TMPDIR:-/tmp}/walnut-plugincheck.XXXXXX")"
  mkdir -p "$PLUGIN_CHECK_TMP/home" "$PLUGIN_CHECK_TMP/daemon"
  # Plugins import Walnut's own modules from the checkout the server is served as
  # (src/core/plugins/plugin-source-tree.ts); the stage's marker names it, so this
  # dir carries the same one (the file's walk up from its runtime tree finds it).
  printf '%s\n' "$SERVE_ROOT" > "$PLUGIN_CHECK_TMP/.walnut-source-root"
  # ...and the commit's own source the stage carries for them (stage_plugin_source).
  if [[ -n "${STAGE_DIR:-}" && -f "$STAGE_DIR/.walnut-plugin-source" ]]; then
    cp "$STAGE_DIR/.walnut-plugin-source" "$PLUGIN_CHECK_TMP/.walnut-plugin-source"
  fi
  plugin_prod_args=()
  if curl -H 'x-walnut-caller: script:dev-prod' --connect-timeout 2 --max-time 10 -sf "http://localhost:$PORT/api/plugin-runtime" \
    -o "$PLUGIN_CHECK_TMP/prod-plugins.json" 2>/dev/null; then
    plugin_prod_args=(--prod "$PLUGIN_CHECK_TMP/prod-plugins.json")
  else
    echo "Plugin check: no answer from :$PORT/api/plugin-runtime, so a plugin that fails here only warns." >&2
  fi
  echo "Plugin check: loading the plugins in $PLUGINS_DIR with the new build (load only, nothing activated)."
  plugin_check_args=(--dir "$PLUGINS_DIR" ${plugin_prod_args[@]+"${plugin_prod_args[@]}"}
    --deadline-ms "$(( PLUGIN_CHECK_SECS * 1000 ))")
  host_env=(WALNUT_RUNTIME_DIR="$PLUGIN_CHECK_TMP/runtime")
  host_prefix_for --once "$SERVER_FILE" __plugin-check "${plugin_check_args[@]}"
  # Kept apart: the smoke boot sets host_prefix again for its own run meanwhile.
  plugin_hosted=${#host_prefix[@]}
  plugin_check_start() {
    env -u VITEST -u OPEN_WALNUT_EPHEMERAL -u WALNUT_STREAMS_DIR -u WALNUT_RUNTIME_DIR -u BUN_BE_BUN \
      OPEN_WALNUT_HOME="$PLUGIN_CHECK_TMP/home" \
      WALNUT_DAEMON_DIR="$PLUGIN_CHECK_TMP/daemon" \
      WALNUT_RUNTIME_DIR="$PLUGIN_CHECK_TMP/runtime" \
      WALNUT_DISABLE_SEARCH=1 \
      ${host_prefix[@]+"${host_prefix[@]}"} \
      "$SERVER_FILE" __plugin-check "${plugin_check_args[@]}" \
      >"$PLUGIN_CHECK_TMP/out.log" 2>&1 &
    PLUGIN_CHECK_PID=$!
  }
  plugin_check_from=$SECONDS
  plugin_check_start
  step_took "start of the plugin check"
fi

# ── Pre-kill smoke boot ─────────────────────────────────────────────────────
# 2026-08-22/23 outages: a dist built from a broken working tree hangs in module
# init and never binds — but the old flow only discovered that AFTER killing the
# healthy prod server, so a bad build meant prod down until a human intervened.
# Boot the freshly built dist ONCE, fully isolated, BEFORE touching prod: if it
# can't serve /api/config (serveable the instant the port binds), fail the
# deploy here with the old server still serving.
# Isolation notes (each learned from source, not guessed):
#   - temp home must NOT match {tmpdir}/open-walnut-* — resolveOpenWalnutHome()
#     silently reverts such paths to ~/.open-walnut for non-ephemeral processes,
#     which would boot the smoke server ON PROD DATA.
#   - WALNUT_DAEMON_DIR must be overridden too, else the smoke server attaches
#     to (or version-bump RESTARTS) the production local daemon.
#   - the smoke server spawns a detached local daemon; reap it via daemon.pid
#     (parent-liveness heartbeat is only a ≤30s backstop, tightened via env).
SMOKE_SECS="${WALNUT_DEVPROD_SMOKE_SECS:-180}"
SMOKE_LOG="${TMPDIR:-/tmp}/open-walnut-devprod-smoke.log"
SMOKE_PID=""
SMOKE_TMP=""

smoke_cleanup() {
  if [[ -n "$SMOKE_PID" ]] && kill -0 "$SMOKE_PID" 2>/dev/null; then
    kill -15 "$SMOKE_PID" 2>/dev/null || true
    for _ in {1..10}; do
      kill -0 "$SMOKE_PID" 2>/dev/null || break
      sleep 0.5
    done
    if kill -0 "$SMOKE_PID" 2>/dev/null; then
      kill_with_children 9 "$SMOKE_PID"
    fi
  fi
  SMOKE_PID=""
  # The smoke server's local daemon detaches and outlives it; its own heartbeat
  # would reap it within seconds, this makes cleanup immediate. Input floor:
  # never signal pid <= 1, and only a process that still looks like a daemon.
  if [[ -n "$SMOKE_TMP" && -f "$SMOKE_TMP/daemon/daemon.pid" ]]; then
    dpid="$(cat "$SMOKE_TMP/daemon/daemon.pid" 2>/dev/null || true)"
    if [[ "$dpid" =~ ^[0-9]+$ ]] && (( 10#$dpid > 1 )) && kill -0 "$dpid" 2>/dev/null; then
      dcmd="$(ps -o command= -p "$dpid" 2>/dev/null || true)"
      case "$dcmd" in
        *daemon*|*open-walnut*)
          kill -15 "$dpid" 2>/dev/null || true
          for _ in {1..6}; do
            kill -0 "$dpid" 2>/dev/null || break
            sleep 0.5
          done
          if kill -0 "$dpid" 2>/dev/null; then
            kill -9 "$dpid" 2>/dev/null || true
          fi
          ;;
      esac
    fi
  fi
  if [[ -n "$SMOKE_TMP" ]]; then
    rm -rf "$SMOKE_TMP" 2>/dev/null || true
  fi
  SMOKE_TMP=""
}
trap 'plugin_check_cleanup; smoke_cleanup; scratch_cleanup; stage_cleanup; release_lock' EXIT

# Distinct from listener_pids so that function's tested contract stays untouched.
port_is_free() {
  case "$PORT_PROBE" in
    lsof)  [[ -z "$(lsof -tiTCP:"$1" -sTCP:LISTEN 2>/dev/null || true)" ]] ;;
    ss)    [[ "$(ss -ltn "sport = :$1" 2>/dev/null || true)" != *LISTEN* ]] ;;
    fuser) ! fuser -n tcp "$1" >/dev/null 2>&1 ;;
  esac
}

ask_engine_env "$SERVER_FILE"
if [[ "${WALNUT_DEVPROD_SKIP_SMOKE:-0}" != "1" ]]; then
  smoke_port=""
  for cand in $(( 20000 + $$ % 20000 )) $(( 20001 + $$ % 20000 )) $(( 20002 + $$ % 20000 )); do
    if port_is_free "$cand"; then smoke_port="$cand"; break; fi
  done
  if [[ -z "$smoke_port" ]]; then
    echo "Smoke boot skipped: no free probe port found (machine state is odd)." >&2
  else
    SMOKE_TMP="$(mktemp -d "${TMPDIR:-/tmp}/walnut-smoke.XXXXXX")"
    mkdir -p "$SMOKE_TMP/home" "$SMOKE_TMP/daemon"
    : > "$SMOKE_LOG"
    # The smoke server's program: the staged compiled file, with its own runtime
    # tree in the smoke dir (nothing it unpacks or writes reaches the stage the
    # production server will run from).
    smoke_argv=(WALNUT_RUNTIME_DIR="$SMOKE_TMP/runtime" "$SERVER_FILE")
    if [[ "$REHEARSAL" == "1" && "${WALNUT_DEVPROD_REHEARSAL_FAIL_SMOKE:-0}" == "1" ]]; then
      smoke_argv=(/bin/sh -c 'echo "rehearsal: forced smoke failure" >&2; exit 3' rehearsal-smoke)
    fi
    # Under Walnut.app like every run of the file (host_prefix_for), so the smoke
    # server and the daemon it starts are never their own program to macOS.
    host_prefix=()
    if [[ "${smoke_argv[1]:-}" == "$SERVER_FILE" ]]; then
      host_env=("${smoke_argv[0]}")
      host_prefix_for --once "$SERVER_FILE" web --port "$smoke_port"
    fi
    # WALNUT_FIRST_RUN_SETUP=0: the smoke home is a fresh install, whose first-run dialog
    # (core/first-run.ts) opens over every page. The render check's scroll probe then read
    # "li.fr-host covers the transcript" and waited out its 60 s on every deploy (25 of 25 on
    # 2026-12-08), so the smoke boot never checked scrolling at all.
    smoke_start() {
      env -u VITEST -u OPEN_WALNUT_EPHEMERAL -u WALNUT_STREAMS_DIR -u WALNUT_RUNTIME_DIR -u BUN_BE_BUN \
        OPEN_WALNUT_HOME="$SMOKE_TMP/home" \
        WALNUT_DAEMON_DIR="$SMOKE_TMP/daemon" \
        WALNUT_DISABLE_SEARCH=1 \
        WALNUT_FIRST_RUN_SETUP=0 \
        WALNUT_DAEMON_HEARTBEAT_MS=2000 \
        ${engine_env[@]+"${engine_env[@]}"} \
        "${smoke_argv[@]:0:1}" ${host_prefix[@]+"${host_prefix[@]}"} "${smoke_argv[@]:1}" web --port "$smoke_port" \
        >>"$SMOKE_LOG" 2>&1 &
      SMOKE_PID=$!
    }
    smoke_start
    smoke_ok=0
    for _ in $(seq 1 $(( SMOKE_SECS * 2 ))); do
      if ! kill -0 "$SMOKE_PID" 2>/dev/null; then
        smoke_rc=0
        wait "$SMOKE_PID" 2>/dev/null || smoke_rc=$?
        # Reaped: the pid is free for the system to reuse, so cleanup must not signal it.
        SMOKE_PID=""
        if (( smoke_rc == 125 && ${#host_prefix[@]} > 0 )); then
          # The session host's own refusal, not the build's: boot it directly.
          echo "Walnut.app's session host refused the smoke boot (exit 125); booting it directly." >&2
          host_prefix=()
          smoke_start
          continue
        fi
        break
      fi
      if curl -H 'x-walnut-caller: script:dev-prod' --connect-timeout 1 --max-time 2 -sf \
        "http://localhost:$smoke_port/api/config" >/dev/null 2>&1; then
        smoke_ok=1
        break
      fi
      sleep 0.5
    done
    # ── Smoke render: does `/` actually paint? ──────────────────────────────
    # /api/config proves the server booted; it says nothing about the SPA.
    # 2026-09-02 a dist whose bundle threw on first render passed this block and
    # took the home page down in every browser. Load `/` once in a headless
    # browser against the SAME isolated smoke server. Three-valued on purpose:
    # a definitive crash (error boundary fired / banner shown / #root empty)
    # fails the deploy with prod untouched; "could not tell" (no browser, page
    # never settled under machine load) proceeds with a warning, because a
    # deploy blocked by an overloaded Mac is its own outage. Set
    # WALNUT_DEVPROD_RENDER_STRICT=1 to fail closed on doubt too.
    smoke_render_rc=0
    if [[ "$smoke_ok" == "1" && "${WALNUT_DEVPROD_SKIP_RENDER:-0}" != "1" ]]; then
      RENDER_SECS="${WALNUT_DEVPROD_RENDER_SECS:-60}"
      "$JS_BIN" "$REPO_ROOT/scripts/devprod-render-check.mjs" \
        "http://localhost:$smoke_port/" --timeout-ms "$(( RENDER_SECS * 1000 ))" --total-ms "$(( RENDER_SECS * 2000 ))" \
        || smoke_render_rc=$?
      if [[ "$smoke_render_rc" == "2" && "${WALNUT_DEVPROD_RENDER_STRICT:-0}" != "1" ]]; then
        echo "Smoke render UNDETERMINED — proceeding (WALNUT_DEVPROD_RENDER_STRICT=1 fails closed here)." >&2
        smoke_render_rc=0
      fi
    fi
    smoke_cleanup
    if [[ "$smoke_ok" != "1" ]]; then
      echo "Smoke boot FAILED: the fresh build did not serve /api/config within ${SMOKE_SECS}s." >&2
      echo "Production server on :$PORT was NOT touched. Smoke log tail ($SMOKE_LOG):" >&2
      tail -n 25 "$SMOKE_LOG" >&2 || true
      exit 1
    fi
    if [[ "$smoke_render_rc" != "0" ]]; then
      echo "Smoke render FAILED: the fresh build serves /api/config but crashes on the first paint of /." >&2
      echo "Production server on :$PORT was NOT touched. Fix the render error above" >&2
      echo "(WALNUT_DEVPROD_SKIP_RENDER=1 skips this check for emergencies)." >&2
      exit 1
    fi
    echo "Smoke boot OK: the fresh build binds, serves, and paints /."
    step_took "smoke boot and render check"
  fi
fi

# ── The plugin check's answer ────────────────────────────────────────────────
# Started before the smoke boot, read here: both had to end before the switch anyway, and one after
# the other they were 1 to 2 minutes of every deploy on a busy Mac (2026-12-23).
if [[ -n "$PLUGIN_CHECK_TMP" ]]; then
  # Its own deadline answers 2; this bound (15 s past it) only catches a process
  # that never got as far as setting one.
  plugin_rc=124
  while :; do
    if ! plugin_check_running; then
      plugin_rc=0
      wait "$PLUGIN_CHECK_PID" || plugin_rc=$?
      PLUGIN_CHECK_PID=""
      if (( plugin_rc == 125 && plugin_hosted > 0 )); then
        echo "Walnut.app's session host refused the plugin check (exit 125); running it directly." >&2
        host_prefix=()
        plugin_hosted=0
        plugin_rc=124
        plugin_check_from=$SECONDS
        plugin_check_start
        continue
      fi
      break
    fi
    (( SECONDS - plugin_check_from < PLUGIN_CHECK_SECS + 15 )) || break
    sleep 0.5
  done
  grep '^Plugin check' "$PLUGIN_CHECK_TMP/out.log" || true
  step_took "wait for the plugin check after the smoke boot"
  if [[ "$plugin_rc" == "3" ]]; then
    echo "Plugin check FAILED: a plugin the running server loads does not load on the new build." >&2
    echo "Production server on :$PORT was NOT touched. The loader's own log:" >&2
    { grep -v '^Plugin check' "$PLUGIN_CHECK_TMP/out.log" || true; } | tail -n 25 >&2
    echo "(WALNUT_DEVPROD_SKIP_PLUGIN_CHECK=1 skips this check for emergencies)" >&2
    exit 1
  elif [[ "$plugin_rc" != "0" ]]; then
    echo "Plugin check UNDETERMINED (exit $plugin_rc). The loader's own log:" >&2
    { grep -v '^Plugin check' "$PLUGIN_CHECK_TMP/out.log" || true; } | tail -n 15 >&2
    if [[ "${WALNUT_DEVPROD_PLUGIN_STRICT:-0}" == "1" ]]; then
      echo "WALNUT_DEVPROD_PLUGIN_STRICT=1: deploy aborted, :$PORT NOT touched." >&2
      exit 1
    fi
    echo "Proceeding (WALNUT_DEVPROD_PLUGIN_STRICT=1 fails closed here)." >&2
  fi
  plugin_check_cleanup
fi

# The launcher's copy of this version, made while the old server serves and before the waits below, so the
# switch follows the pause they wait for. Failed here, it is made at the switch as before.
if [[ "$SVC_MODE" == "launcher" ]]; then
  svc_copy_version || echo "Could not copy this version ahead of the switch; it is copied at the switch." >&2
fi

# Said before the kill, while it can still change someone's mind: with no file to
# roll back to (the first file deploy after a Node one), a failure from here on
# leaves :$PORT unserved until a deploy succeeds.
if [[ -z "$(lkg_file)" ]]; then
  echo "Note: no last-known-good file at $LKG_DIR yet; if the new server fails after the switch, :$PORT stays unserved until a deploy succeeds." >&2
fi

# A task move production started while this deploy built and smoke-booted (that can take half an
# hour on a busy Mac) holds the stop, as one running before the build held the queue
# (scripts/lib/deploy-queue.sh, dq_hold_moves: bounded, and the move runs again after a restart
# anyway). A forced deploy does not wait; a dry run stopped before the build.
# shellcheck source=lib/deploy-queue.sh
. "$REPO_ROOT/scripts/lib/deploy-queue.sh"
# A build the queue started before its gap ended stops the old server only at the gap's end
# (dq_hold_gap), so restarts stay a gap apart.
if [[ "${WALNUT_DEVPROD_FORCE:-0}" != "1" ]]; then dq_hold_gap; fi
step_took "wait for the gap since the last restart"
# From here every wait before the stop shares one cap (3 minutes; a task move has its own bound).
if declare -F dq_stop_clock >/dev/null; then dq_stop_clock; fi
if [[ "${WALNUT_DEVPROD_FORCE:-0}" != "1" ]]; then dq_hold_moves; fi
if [[ "${WALNUT_DEVPROD_FORCE:-0}" != "1" ]] && declare -F dq_hold_freeze >/dev/null; then dq_hold_freeze; fi

# ── Only an awake Mac stops its server ───────────────────────────────────────
# 2026-11-21: a deploy that began before the lid closed went on in a dark wake (the few seconds
# a sleeping Mac wakes for maintenance, display and sound off), stopped the server at 07:40:45Z,
# and the Mac slept again before the new one was up: :3456 stayed dark until the lid opened at
# 08:00:22Z. `pmset -g systemstate` lists Graphics only in a full wake. An unreadable answer (no
# pmset, another system) counts as awake, so nothing waits on a probe that cannot answer.
full_wake() {
  local st
  [[ "$(uname -s)" == "Darwin" ]] || return 0
  st="$(pmset -g systemstate 2>/dev/null || true)"
  [[ "$st" == *"Capabilities are:"* ]] || return 0
  [[ "$st" == *"Capabilities are:"*Graphics* ]]
}
wait_for_full_wake() {
  local max="${WALNUT_DEVPROD_WAKE_WAIT_SECS:-43200}" start=$SECONDS
  full_wake && return 0
  echo "The Mac is asleep (a dark wake): the running server keeps serving until it is awake." >&2
  dq_hold_set "for the Mac to wake fully: it is asleep (lid closed or idle), waking only for seconds at a time (dark wakes), and production restarts only in a full wake; the running server keeps serving"
  until full_wake; do
    if (( SECONDS - start >= max )); then
      echo "The Mac was not awake within ${max}s: this deploy ends here and the running server keeps serving." >&2
      dq_hold_clear
      exit 1
    fi
    sleep "${WALNUT_DEVPROD_WAKE_POLL_SECS:-10}"
  done
  dq_hold_clear
  # The time it slept used up none of the cap (dq_hold_freeze does the same).
  if declare -F dq_stop_clock >/dev/null; then dq_stop_clock; fi
  echo "The Mac is awake: the deploy goes on." >&2
}
wait_for_full_wake
# The last wait before the stop. A build the queue began while nobody used Walnut: someone who began
# using it since (during the build or any wait above) defers the restart (exit 76, :$PORT untouched),
# at most one restart per in-use gap while it is in use (dq_hold_in_use).
if [[ "${WALNUT_DEVPROD_FORCE:-0}" != "1" ]] && declare -F dq_hold_in_use >/dev/null; then dq_hold_in_use; fi
# It waited minutes for the rest of that gap: a move or a freeze may have begun, or the Mac slept, meanwhile.
if [[ "${DQ_USE_HELD:-0}" == "1" ]]; then
  dq_hold_moves
  if declare -F dq_hold_freeze >/dev/null; then dq_hold_freeze; fi
  wait_for_full_wake
fi
unset WALNUT_DEPLOY_IN_USE_UNTIL WALNUT_DEPLOY_LAST_RESTART
# Then the stop waits for a pause: nobody typing, clicking or dictating in Walnut for about a minute, three minutes
# at most, or until 15 minutes after the last restart when that is later; a dictation holds it until it ends, 30 at most
# (dq_wait_quiet; a Deploy-Urgent commit and a forced deploy go at once).
# A wait that held (minutes) reads the holds before it again: a move or a freeze may have begun, or
# the Mac slept and woke in a dark wake, meanwhile.
if [[ "${WALNUT_DEVPROD_FORCE:-0}" != "1" ]] && declare -F dq_wait_quiet >/dev/null; then
  dq_wait_quiet
  if [[ "${DQ_QUIET_HELD:-0}" == "1" ]]; then
    dq_hold_moves
    if declare -F dq_hold_freeze >/dev/null; then dq_hold_freeze; fi
    wait_for_full_wake
  fi
fi
# And a busy Mac holds the stop until its load eases, bounded (dq_hold_busy): read after the pause,
# the last long wait, so the load is the one the new server starts beside. A move or a freeze may
# have begun meanwhile.
if [[ "${WALNUT_DEVPROD_FORCE:-0}" != "1" ]]; then
  dq_hold_busy
  if [[ "${DQ_BUSY_HELD:-0}" == "1" ]]; then
    dq_hold_moves
    if declare -F dq_hold_freeze >/dev/null; then dq_hold_freeze; fi
  fi
fi
unset WALNUT_DEPLOY_URGENT WALNUT_DEPLOY_TARGET WALNUT_DEPLOY_ASKED
step_took "waits for a pause in the input, a move and the load"

# ── The checkout's dist is the new build BEFORE the stop ─────────────────────
# The `walnut` CLI here runs $SERVE_ROOT/dist and its op registry in process, so
# op descriptions, schemas and outcomes come from that bundle, not the server. A
# deploy from a clean clone (deploy-committed.sh) never built there, so the
# serving build is published there: the dist of the same build the compiled file
# was made from (the publish leaves build-binary's staging dir out).
#
# It goes BEFORE the stop because the Mac app runs a server of its own from that
# same dist (`bun $SERVE_ROOT/dist/cli.js web`) and restarts it one second after
# it exits. 2026-11-21: the app was relaunched inside a deploy's stop window,
# started its own server from dist, and from then on brought it back after every
# deploy's stop, a second before this deploy's server could take the instance
# lock. Published last, the dist still held the build before, so each deploy
# left production one build behind ("production serves <the build before>").
# With the dist new before the stop, whoever starts the next server starts this
# build. The dist it replaces is kept for the rollback (restore_serving_dist).
#
# A failed publish fails nothing (the server comes up either way): it ends the
# deploy's output instead, because a CLI left on the old build answers with
# older op text than the server's, and a server the Mac app restarts runs it.
CLI_NOT_PUBLISHED=""
SERVE_DIST_PREV=""
if [[ "$SERVE_ROOT" != "$REPO_ROOT" ]]; then
  publish_from="$REPO_ROOT/dist"
  publish_to="$SERVE_ROOT/dist"
  # A rehearsal writes only into its own dirs: the checkout's CLI keeps its build,
  # and the publish goes to a stand-in checkout (the script wants a package.json).
  if [[ "$REHEARSAL" == "1" ]]; then
    mkdir -p "$TMPDIR/rehearsal-serve-root"
    cp "$SERVE_ROOT/package.json" "$TMPDIR/rehearsal-serve-root/package.json" || true
    publish_to="$TMPDIR/rehearsal-serve-root/dist"
  fi
  if [[ -f "$publish_to/cli.js" ]]; then
    SERVE_DIST_PREV="$STAGE_ROOT/open-walnut-prev-dist.$(date +%s).$$"
    clone_copy "$publish_to" "$SERVE_DIST_PREV" 2>/dev/null || { rm -rf "$SERVE_DIST_PREV" 2>/dev/null || true; SERVE_DIST_PREV=""; }
  fi
  if ! "$JS_BIN" "$REPO_ROOT/scripts/publish-serve-root-dist.mjs" "$publish_from" "$publish_to"; then
    CLI_NOT_PUBLISHED="$publish_to"
    echo "Warning: could not publish the serving build to $publish_to; the walnut CLI there keeps its last build." >&2
  fi
fi
step_took "publish of the new dist"
serve_dist_prev_cleanup() {
  if [[ -n "${SERVE_DIST_PREV:-}" ]]; then rm -rf "$SERVE_DIST_PREV" 2>/dev/null || true; fi
}

# While this deploy switches the server, a server Walnut.app starts on its own (it restarts the
# one it started a second after it exits, and starts one when it opens to a dark port) waits for
# this deploy's server to take the instance lock, then attaches to it (src/core/deploy-switch.ts).
# Without it the app's restart won the lock on every deploy, and production stayed the app's
# `bun dist/cli.js` server instead of the compiled file under the session host (2026-11-21).
DEPLOY_SWITCH_FILE="${REHEARSAL_HOME:-$HOME/.open-walnut}/local/deploy-switch.json"
write_deploy_switch() {
  local tmp="$DEPLOY_SWITCH_FILE.$$.tmp"
  [[ -d "$(dirname "$(dirname "$DEPLOY_SWITCH_FILE")")" ]] || return 0
  mkdir -p "$(dirname "$DEPLOY_SWITCH_FILE")" 2>/dev/null || return 0
  if printf '{"pid":%s,"at":"%s"}\n' "$$" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$tmp" 2>/dev/null \
    && mv -f "$tmp" "$DEPLOY_SWITCH_FILE" 2>/dev/null; then
    return 0
  fi
  rm -f "$tmp" 2>/dev/null || true
  return 0
}
deploy_switch_cleanup() {
  # Only this deploy's: a later deploy's marker names its own pid.
  if [[ -f "$DEPLOY_SWITCH_FILE" ]] && grep -q "\"pid\":$$," "$DEPLOY_SWITCH_FILE" 2>/dev/null; then
    rm -f "$DEPLOY_SWITCH_FILE" 2>/dev/null || true
  fi
}
# An exit before the stop (a failed step, a signal, the queue's time limit) leaves the old server
# serving: the dist it serves from goes back too, or a server the app restarts later would run a
# build that never deployed. Past the stop, the rollback (restore_serving_dist) decides.
STOP_STARTED=0
serve_dist_exit() {
  if (( ! STOP_STARTED )) && [[ -n "${SERVE_DIST_PREV:-}" && -f "$SERVE_DIST_PREV/cli.js" && -n "${publish_to:-}" ]]; then
    "$JS_BIN" "$REPO_ROOT/scripts/publish-serve-root-dist.mjs" "$SERVE_DIST_PREV" "$publish_to" >/dev/null 2>&1 \
      && echo "Put the previous build back in $publish_to (the deploy ended before the stop)." >&2 || true
  fi
  serve_dist_prev_cleanup
}
trap 'deploy_switch_cleanup; serve_dist_exit; plugin_check_cleanup; smoke_cleanup; scratch_cleanup; stage_cleanup; release_lock' EXIT

# The server Walnut.app started itself from the checkout's dist, if that is what
# listens on :$PORT: its parent is the app's own process (not the session host,
# which runs only what a deploy hands it) and it runs $SERVE_ROOT/dist/cli.js.
# The app restarts such a server a second after it exits, from that dist.
app_spawned_listener() {
  local l parent pcmd lcmd
  l="$(listener_pids | sed -n 1p)"
  [[ "$l" =~ ^[0-9]+$ ]] || return 1
  parent="$(ps -o ppid= -p "$l" 2>/dev/null | tr -d '[:space:]' || true)"
  [[ "$parent" =~ ^[0-9]+$ ]] && (( parent > 1 )) || return 1
  pcmd="$(ps -o command= -p "$parent" 2>/dev/null || true)"
  lcmd="$(ps -o command= -p "$l" 2>/dev/null || true)"
  [[ "$pcmd" == *"/Walnut.app/Contents/MacOS/Walnut" ]] || return 1
  [[ "$lcmd" == *"$SERVE_ROOT/dist/cli.js web"* ]] || return 1
  printf '%s' "$l"
}

# Undo the early publish for a rollback: the dist the deploy replaced goes back,
# and a server the Mac app restarted from the new one is stopped, so the app
# brings back the old build (and the last-known-good launch below may win the
# lock first: either way an old build serves).
restore_serving_dist() {
  local apid
  [[ -n "${SERVE_DIST_PREV:-}" && -f "$SERVE_DIST_PREV/cli.js" && -n "${publish_to:-}" ]] || return 0
  if "$JS_BIN" "$REPO_ROOT/scripts/publish-serve-root-dist.mjs" "$SERVE_DIST_PREV" "$publish_to" >/dev/null; then
    echo "Put the previous build back in $publish_to." >&2
  else
    echo "Warning: could not put the previous build back in $publish_to; it keeps this deploy's." >&2
    return 0
  fi
  apid="$(app_spawned_listener || true)"
  if [[ -n "$apid" ]]; then
    echo "The Mac app's own server (PID $apid) runs this deploy's build: stopping it, so the app restarts the previous one." >&2
    planned_stop kill -15 "$apid" 2>/dev/null || true
    local waited=0
    while kill -0 "$apid" 2>/dev/null && (( waited < 20 )); do sleep 0.5; waited=$(( waited + 1 )); done
  fi
}

# Stages of earlier deploys go before the drain and the stop, while the old server still serves: the
# liveness guard below keeps its stage (and any other a process runs from), and the pass after the new
# server serves removes it. Run after the stop, the delete of a 2 GB stage held :$PORT dark for 10 to
# 47 s in 7 of 15 deploys on 2026-11-21 (the stop and the new server's bind took about 4 s together);
# after the drain, it would let new turns start that the stop then cuts. A full temp volume is still
# found before the kill. Failed deploys leave old stages alone.
#
# "Dead" (no process runs from it) is a conclusion drawn from pgrep. On 2026-09-02 that
# conclusion was wrong and this loop deleted the stage of the LIVE :3456 server:
# node had cli.js in memory, so the API kept answering while every web asset
# 404ed (`ENOENT … /dist/web/static/index.html`) for four hours, which reached
# the user as "the Mac app is laggy". The static root is per-request state, so
# nothing recovers it — the only fix is to never delete a directory a running
# process is executing from. Ask the process table directly, per stage.
# Matched on the stage's BASENAME, never its full path: TMPDIR here ends in a
# slash, so a server's own command line reads `…/T//open-walnut-stage.X/dist/cli.js`
# (double slash) and `/private/var/…` vs `/var/…` differ by a symlink too — a
# full-path substring test looked correct and matched NOTHING, which is how this
# guard would have failed silently exactly when it was needed. The basename
# (`open-walnut-stage.<epoch>.<pid>`) is unique per deploy.
#
# Fails CLOSED. `pgrep`/`ps` can be missing or unusable (a launchd or `env -i`
# shell with a minimal PATH), and `|| true` on the probe would then read as "no
# process is alive" and delete every stage — the guard turning into the bug it
# exists to prevent. When the process table cannot be READ, keep the directory.
stage_has_live_process() {
  local stage="$1" spid cmd base pids
  base="$(basename "$stage")"
  if ! command -v pgrep >/dev/null 2>&1 || ! command -v ps >/dev/null 2>&1; then
    echo "unknown"
    return 0
  fi
  local rc=0
  pids="$(pgrep -f 'dist/cli\.js|dist-bin/walnut-' 2>/dev/null)" || rc=$?
  # pgrep exit 1 means "matched nothing", which is a real answer. Anything else
  # (usage error, no permission, killed) means the probe failed and we know nothing.
  if (( rc > 1 )); then
    echo "unknown"
    return 0
  fi
  # A Node server of an older deploy runs <stage>/dist/cli.js; the compiled file's server AND its
  # local daemon run <stage>/dist-bin/walnut-<target>, and both read the
  # runtime tree in <stage>/runtime for as long as they live.
  for spid in $pids; do
    [[ -n "$spid" ]] || continue
    cmd="$(ps -o command= -p "$spid" 2>/dev/null || true)"
    if [[ "$cmd" == *"$base/dist/cli.js"* || "$cmd" == *"$base/dist-bin/walnut-"* ]]; then
      echo "$spid"
      return 0
    fi
  done
  return 1
}

# stage_has_live_process for one exact directory whose basename is not unique
# (the LKG: a rehearsal's is named the same). Matched on the full path, in both
# spellings (/var and /private/var), with runs of slashes squeezed (TMPDIR ends
# in one). Fails closed like the stage check.
dir_has_live_process() {
  local dir phys spid cmd pids rc=0
  dir="$(printf '%s' "${1%/}" | tr -s /)"
  phys="$(cd "$1" 2>/dev/null && pwd -P || printf '%s' "$dir")"
  if ! command -v pgrep >/dev/null 2>&1 || ! command -v ps >/dev/null 2>&1; then
    echo "unknown"
    return 0
  fi
  pids="$(pgrep -f 'dist/cli\.js|dist-bin/walnut-' 2>/dev/null)" || rc=$?
  if (( rc > 1 )); then
    echo "unknown"
    return 0
  fi
  for spid in $pids; do
    [[ -n "$spid" ]] || continue
    cmd="$(ps -o command= -p "$spid" 2>/dev/null | tr -s / || true)"
    if [[ "$cmd" == *"$dir/"* || "$cmd" == *"$phys/"* ]]; then
      echo "$spid"
      return 0
    fi
  done
  return 1
}

# Whether a server (`... web`) runs from a stage, as opposed to only its daemon or
# a session's MCP child. True when the process table cannot be read.
stage_serves_web() {
  local base spid cmd pids rc=0
  base="$(basename "$1")"
  pids="$(pgrep -f 'dist/cli\.js web|dist-bin/walnut-[a-z0-9-]+ web' 2>/dev/null)" || rc=$?
  if (( rc > 1 )) || ! command -v ps >/dev/null 2>&1; then
    return 0
  fi
  for spid in $pids; do
    [[ -n "$spid" ]] || continue
    cmd="$(ps -o command= -p "$spid" 2>/dev/null || true)"
    if [[ "$cmd" == *"$base/dist/cli.js web"* || "$cmd" == *"$base/dist-bin/walnut-"*" web"* ]]; then
      return 0
    fi
  done
  return 1
}

# Removes every stage of an earlier deploy that no process runs from (a server, its local daemon, a
# session's child). It runs before the launch and again once the new server serves: the local daemon
# the new server replaces at its start still ran from the old stage the first time, and so did session
# children that ended since, and without the second pass those stages stayed until the next deploy
# (2026-11-07: nine stages of 708 MB in one day on the Mac).
sweep_old_stages() {
  local old_stage live_pid sibling
  for old_stage in "$STAGE_ROOT"/open-walnut-stage.*; do
    # The LKG lives off the temp dir, but keep it by name too: a rehearsal or a WALNUT_DEVPROD_LKG_DIR
    # may put it beside the stages.
    if [[ ! -d "$old_stage" || "$old_stage" == "$STAGE_DIR" || "${old_stage%/}" == "${LKG_DIR%/}" ]]; then
      continue
    fi
    # A version the service launcher names (current, good, asked for) stays whole, running or not.
    if svc_keeps_stage "$old_stage"; then
      continue
    fi
    live_pid="$(stage_has_live_process "$old_stage" || true)"
    if [[ "$live_pid" == "unknown" ]]; then
      echo "Keeping stage $old_stage: the process table could not be read, so nothing here is provably dead." >&2
      continue
    fi
    if [[ -n "$live_pid" ]]; then
      echo "Keeping stage $old_stage: PID $live_pid is still running from it." >&2
      # Only a serving server reads its stage's other files (host servers take them
      # from beside its own file, src/core/host-server/host-file.ts); a stage kept
      # for a daemon or a session's MCP child needs only this machine's, and the
      # Linux files (two since 2026-12-11) are most of its size.
      if ! stage_serves_web "$old_stage"; then
        for sibling in "$old_stage"/dist-bin/walnut-*; do
          [[ -f "$sibling" && "$sibling" != "$old_stage/dist-bin/walnut-$MACHINE_TARGET" ]] || continue
          rm -f "$sibling" 2>/dev/null || true
        done
      fi
      continue
    fi
    rm -rf "$old_stage" 2>/dev/null || true
  done
  # Guarded: the stage tests run this function without the pool's.
  if declare -F sweep_plugin_deps >/dev/null; then sweep_plugin_deps; fi
}
sweep_old_stages

# LAST thing before the outgoing server is stopped. Deliberately after the build
# and the smoke boot (those take minutes — draining first would just let new turns
# start), and before `launchctl remove`, which is itself a kill.
# The publish and the sweeps above take a while after the wait for a pause: someone who came back to
# Walnut meanwhile holds the stop again (dq_quiet_recheck), with the same holds read after it. While
# it waits, the checkout's dist is the build the running server serves again (the CLI's op registry
# and the Mac app's own server match the server answering), and the new one is published once more
# after it.
if [[ "${WALNUT_DEVPROD_FORCE:-0}" != "1" ]] && declare -F dq_quiet_recheck >/dev/null; then
  republish=0
  if declare -F dq_quiet_back >/dev/null && dq_quiet_back \
    && [[ -z "$CLI_NOT_PUBLISHED" && -n "${SERVE_DIST_PREV:-}" && -f "$SERVE_DIST_PREV/cli.js" && -n "${publish_to:-}" ]]; then
    if "$JS_BIN" "$REPO_ROOT/scripts/publish-serve-root-dist.mjs" "$SERVE_DIST_PREV" "$publish_to" >/dev/null; then
      republish=1
    else
      echo "Warning: could not put the serving build back in $publish_to for the wait; the walnut CLI there keeps the new build." >&2
    fi
  fi
  dq_quiet_recheck
  if [[ "${DQ_QUIET_HELD:-0}" == "1" ]]; then
    dq_hold_moves
    if declare -F dq_hold_freeze >/dev/null; then dq_hold_freeze; fi
    wait_for_full_wake
  fi
  if (( republish )) && ! "$JS_BIN" "$REPO_ROOT/scripts/publish-serve-root-dist.mjs" "$publish_from" "$publish_to"; then
    CLI_NOT_PUBLISHED="$publish_to"
    echo "Warning: could not publish the serving build to $publish_to again after the wait; the walnut CLI there keeps its last build." >&2
  fi
fi
drain_active_turns
write_planned_restart
write_deploy_switch

# ── One launchd domain for the job's whole life ─────────────────────────────
# The job is loaded with `launchctl bootstrap <domain>`, and every later look at
# it (is it loaded, which pid) and its removal name the SAME domain:
# `launchctl print|bootout <domain>/<label>`. The legacy `list`/`remove` act in
# the caller's own domain, which is not gui/<uid> in an ssh session, so mixing
# them with a gui/<uid> bootstrap could load the job in one domain and look for
# it in another. A GUI login session (managername "Aqua") is gui/<uid>, where a
# legacy `submit` from that shell also lands (checked 2026-10-03: a submitted
# probe job printed `domain = gui/<uid>`, and user/<uid> did not know it). Any
# other session (ssh: "Background") uses user/<uid>.
LAUNCHD_DOMAIN=""
LAUNCHD_BOOTOUT_WAIT_SECS="${WALNUT_DEVPROD_BOOTOUT_WAIT_SECS:-25}"
if [[ ! "$LAUNCHD_BOOTOUT_WAIT_SECS" =~ ^[0-9]+$ ]]; then
  LAUNCHD_BOOTOUT_WAIT_SECS=25
fi

launchd_domain() {
  [[ "$(uname -s)" == "Darwin" ]] || return 0
  local uid
  uid="$(id -u)"
  if [[ "$(launchctl managername 2>/dev/null || true)" == "Aqua" ]]; then
    printf 'gui/%s' "$uid"
  else
    printf 'user/%s' "$uid"
  fi
}

launchd_job_exists() {
  [[ "$(uname -s)" == "Darwin" ]] || return 1
  launchctl print "$LAUNCHD_DOMAIN/$LAUNCH_LABEL" >/dev/null 2>&1
}

# The top-level `pid = N` line of `launchctl print` output on stdin (nested
# blocks are indented deeper). Empty when the job is loaded but not running.
launchd_print_pid() {
  awk '/^\tpid = [0-9]+$/ { print $3; exit }'
}

# The job's live PID: empty when the label is loaded but has no process, or is
# not loaded at all.
launchd_job_pid() {
  [[ "$(uname -s)" == "Darwin" ]] || return 0
  launchctl print "$LAUNCHD_DOMAIN/$LAUNCH_LABEL" 2>/dev/null | launchd_print_pid || true
}

# The two per-user domains the label can be in: a deploy from a GUI login loads
# it into gui/<uid>, one over ssh into user/<uid>.
launchd_label_domains() {
  local uid
  uid="$(id -u)"
  printf '%s\n' "gui/$uid" "user/$uid"
}

# The domains that still hold the label, space separated (empty: none).
launchd_label_loaded_in() {
  [[ "$(uname -s)" == "Darwin" ]] || return 0
  local d out=""
  for d in $(launchd_label_domains); do
    if launchctl print "$d/$LAUNCH_LABEL" >/dev/null 2>&1; then
      out="${out:+$out }$d"
    fi
  done
  printf '%s' "$out"
}

# bootout returns before a slow job has exited: measured 2026-10-03, 47 ms for
# a job whose process took 3 s to exit, while `print` still showed it loaded.
# A bootstrap of the same label in that window fails (a remove followed at
# once by a bootstrap fell back to submit that way, 2026-10-03), so wait,
# bounded, until launchd has let go. launchd SIGKILLs a job that ignores SIGTERM
# about 5 s after a bootout or a remove (measured 2026-10-03: 5.3 s and 5.1 s),
# so the default 25 s wait covers that with margin. The label goes from both
# per-user domains, so a job an earlier deploy loaded from the other kind of
# session goes too. Returns 1 when the label is still loaded after the wait:
# the caller decides, since a bootstrap of that label would fail. The wait is
# on the clock ($SECONDS), not a count of rounds: each round also runs one
# `launchctl print` per domain, and on a loaded Mac those take their own time.
remove_launchd_job() {
  [[ "$(uname -s)" == "Darwin" ]] || return 0
  local d left deadline
  for d in $(launchd_label_domains); do
    launchctl bootout "$d/$LAUNCH_LABEL" >/dev/null 2>&1 || true
  done
  deadline=$(( SECONDS + LAUNCHD_BOOTOUT_WAIT_SECS ))
  while left="$(launchd_label_loaded_in)" && [[ -n "$left" ]]; do
    if (( SECONDS >= deadline )); then
      echo "launchd job '$LAUNCH_LABEL' is still loaded in $left ${LAUNCHD_BOOTOUT_WAIT_SECS}s after bootout." >&2
      return 1
    fi
    sleep 0.2
  done
  return 0
}

# The new server's command is approved now, while the old server still serves, so
# the approval (up to 60 s on a loaded Mac) adds nothing to the time :$PORT is dark.
preapproved_file=""
preapproved_prefix=()
preapproved_why=""
if [[ "$(uname -s)" == "Darwin" ]]; then
  set_server_argv "$SERVER_FILE"
  host_env=("${server_argv[@]:0:$(( ${#server_argv[@]} - 1 ))}")
  host_prefix_for "$SERVER_FILE" web --port "$PORT"
  preapproved_file="$SERVER_FILE"
  preapproved_prefix=(${host_prefix[@]+"${host_prefix[@]}"})
  preapproved_why="$host_why"
fi

# With the service launcher, the launcher stops the old server and starts this build as a trial
# (svc_deploy, below the definitions it calls): the stop and the stray sweep here are not its.
if [[ "$SVC_MODE" != "launcher" ]]; then

# From here the old server is stopped (the bootout below is itself a stop): an exit leaves the dist to the rollback.
STOP_STARTED=1
use_launchd=0
if [[ "$(uname -s)" == "Darwin" ]] && command -v launchctl >/dev/null 2>&1; then
  use_launchd=1
  LAUNCHD_DOMAIN="$(launchd_domain)"
  # The old job got its SIGTERM from the bootout, so this deploy is past the
  # point of refusing: a label launchd will not let go of cannot be loaded
  # again, and the new server starts under nohup instead.
  if ! planned_stop remove_launchd_job; then
    echo "Starting the new server with nohup; remove the stuck job later with: launchctl bootout $LAUNCHD_DOMAIN/$LAUNCH_LABEL" >&2
    use_launchd=0
  fi
fi

rehearsal_refuse_foreign_listeners
existing_pids="$(listener_pids)"
if [[ -n "$existing_pids" ]]; then
  # A listener can exit between lsof and kill (e.g. it was already shutting
  # down); a vanished PID must not abort the deploy under set -e.
  # shellcheck disable=SC2086
  planned_stop kill -15 $existing_pids 2>/dev/null || true
  for _ in {1..20}; do
    if [[ -z "$(listener_pids)" ]]; then
      break
    fi
    sleep 0.5
  done
  # Port released is NOT proof the process died — verify each PID, and SIGKILL
  # any survivor. A server that ignores SIGTERM keeps its health monitor, cron,
  # git auto-commit and plugin polling running forever (2026-08-09: 62 such
  # zombies, peak 43 concurrent, load average 94 → macOS killed the user's GUI
  # apps). The server-side fix makes SIGTERM always fatal; this is the belt to
  # that suspenders, and also covers OLD binaries still on disk.
  #
  # But the server closes its listener FIRST and only then finishes its
  # teardown (an import mid-write, embed runs, the stores), bounded by its own
  # 4s bail (src/commands/web.ts). 2026-09-30: this loop SIGKILLed the outgoing
  # server a second after the port freed, mid-teardown. So each PID gets
  # STOP_GRACE_SECS to exit on its own before the SIGKILL.
  stop_deadline=$(( SECONDS + STOP_GRACE_SECS ))
  for zpid in $existing_pids; do
    while kill -0 "$zpid" 2>/dev/null && (( SECONDS < stop_deadline )); do
      sleep 0.2
    done
    kill -0 "$zpid" 2>/dev/null || continue
    echo "Server PID $zpid did not exit ${STOP_GRACE_SECS}s after SIGTERM; sending SIGKILL." >&2
    kill -9 "$zpid" 2>/dev/null || true
  done
fi

if [[ -n "$(listener_pids)" ]]; then
  echo "Existing server did not stop; refusing to start a competing process." >&2
  restore_serving_dist
  # It still runs: the marker must not name its next, unrelated stop a deploy.
  if [[ -n "${PLANNED_RESTART_FILE:-}" ]]; then rm -f "$PLANNED_RESTART_FILE" 2>/dev/null || true; fi
  exit 1
fi

# ── Zombie sweep: servers that never reached listen() ───────────────────────
# The port check above can only see a server that BOUND the port. A server
# SIGTERMed mid-boot (before listen()) held no port, so it stayed invisible to
# every guard while still running its background loops — that is exactly how the
# 2026-08-09 pile-up went unnoticed for hours. Match this repo's own server
# command line, exclude ourselves and any --ephemeral/test server, and reap.
# macOS ships bash 3.2 — no `mapfile`/`readarray`. Plain word-splitting on a
# newline-separated pgrep result is the portable form.
# A server Walnut.app started itself (its parent is the app's own process), restarted from the
# dist published above: it waits for this deploy's server to take the lock and then leaves on its
# own (write_deploy_switch). Reaped, the app would only start another one.
started_by_mac_app() {
  local parent
  parent="$(ps -o ppid= -p "$1" 2>/dev/null | tr -d '[:space:]' || true)"
  [[ "$parent" =~ ^[0-9]+$ ]] && (( parent > 1 )) || return 1
  [[ "$(ps -o command= -p "$parent" 2>/dev/null || true)" == *"/Walnut.app/Contents/MacOS/Walnut" ]]
}
self_pid=$$
stray_pids="$(pgrep -f 'dist/cli\.js web|dist-bin/walnut-[a-z0-9-]+ web' 2>/dev/null || true)"
for spid in $stray_pids; do
  [[ -n "$spid" && "$spid" != "$self_pid" ]] || continue
  kill -0 "$spid" 2>/dev/null || continue
  cmd="$(ps -o command= -p "$spid" 2>/dev/null || true)"
  # Only OUR production server; never an ephemeral/test instance. The launch
  # shapes over time: repo dist (old deploys), staged dist (Node deploys), LKG
  # dist (Node rollback servers), and the compiled file staged, in its LKG, or
  # in a checkout's dist-bin/. A daemon (`walnut-<target> __daemon`) never matches.
  if [[ "$cmd" != *"$REPO_ROOT/dist/cli.js"* && "$cmd" != *"$SERVE_ROOT/dist/cli.js"* \
     && "$cmd" != *"open-walnut-stage."*"/dist/cli.js"* \
     && "$cmd" != *"open-walnut-lkg/dist/cli.js"* \
     && "$cmd" != *"$REPO_ROOT/dist-bin/walnut-"*" web"* && "$cmd" != *"$SERVE_ROOT/dist-bin/walnut-"*" web"* \
     && "$cmd" != *"open-walnut-stage."*"/dist-bin/walnut-"*" web"* \
     && "$cmd" != *"open-walnut-lkg/dist-bin/walnut-"*" web"* ]]; then
    continue
  fi
  # `[[ … ]] && continue` would return 1 when it does NOT match, and under
  # `set -e` that aborts the deploy — the 2026-07-25 lesson about guards that
  # kill the script they protect. Use an explicit if/continue.
  if [[ "$cmd" == *"--_ephemeral-child"* || "$cmd" == *"--ephemeral"* ]]; then
    continue
  fi
  if started_by_mac_app "$spid"; then continue; fi
  # A server started with an explicit NON-prod --port is a test instance
  # (provider-matrix harness, ad-hoc dev), not a stray prod boot — never reap
  # it. 2026-08-12: a concurrent deploy's sweep SIGKILLed the live-matrix
  # ephemeral server on :4105 mid-run, failing 10 scenarios on a dead server.
  port_arg="$(printf '%s' "$cmd" | sed -n 's/.*--port[= ]\([0-9][0-9]*\).*/\1/p')"
  if [[ -n "$port_arg" && "$port_arg" != "$PORT" ]]; then
    continue
  fi
  # A rehearsal reaps only its own: a server that names its port AND runs from one
  # of its stages or its LKG. One with no --port serves :3456, production's.
  if [[ "$REHEARSAL" == "1" ]] && { [[ "$port_arg" != "$PORT" ]] || ! rehearsal_owns_pid "$spid"; }; then
    continue
  fi
  echo "Reaping stray Walnut server PID $spid (never bound :$PORT): $cmd" >&2
  kill -15 "$spid" 2>/dev/null || true
  for _ in {1..6}; do
    kill -0 "$spid" 2>/dev/null || break
    sleep 0.5
  done
  if kill -0 "$spid" 2>/dev/null; then
    kill -9 "$spid" 2>/dev/null || true
  fi
done
fi # the old stop, not under the launcher

# One launchd job for the given cli.js. launchd gives jobs a minimal PATH
# (/usr/bin:/bin:...) — pass the caller's full PATH through so child tools
# (ffmpeg, git, ssh, brew, agent CLIs) resolve exactly as they would from the
# deploying shell.
# WALNUT_LAUNCHD_LABEL names the job to the server: a server that loses the
# instance lock removes its OWN job (after launchd confirms its pid is the job's),
# so KeepAlive cannot relaunch a duplicate forever (src/core/launchd-self-remove.ts).
#
# Scheduling: the job is loaded from a plist with ProcessType Interactive, not
# with a bare `launchctl submit`. A submitted job is launchd's Standard type
# ("spawn type = daemon"), which macOS runs in the utility band, base priority
# 20, the same band as all the agent work on a busy Mac; measured 2026-10-02,
# the server then got 1 to 30% of one core through 5 to 25 s freezes at load
# 200+. Interactive is what apps get (base priority 31). The same plist sets
# WALNUT_DAEMON_QOS_CLAMP=1, which tells the server it was raised, so it keeps
# its background children (the local daemon and every agent session, the
# git backups) in the utility band where they ran
# before (src/lib/background-qos.ts) and only the server moves. The submit
# fallback stays in the utility band, so it does not carry the flag, and a
# server started any other way leaves its children alone. No root is needed
# (the gui domain is the user's own). The plist is written to a private temp
# file and deleted once loaded: launchd keeps the definition, KeepAlive
# restarts included. Any failure falls back to submit.
#
# Every replacement below is a QUOTED variable in an UNQUOTED assignment. Bash
# 5.2 turned on `patsub_replacement`, which makes an unquoted `&` in a
# `${s//pat/rep}` replacement stand for the matched text, so `&lt;` came out as
# `<lt;` and the plist would not parse (the Linux CI runner and a Homebrew bash
# first on PATH both run 5.2); a quoted replacement is literal there. The outer
# double quotes must stay off: bash 3.2 keeps quotes nested inside a
# double-quoted `${...}` as literal characters. An assignment neither splits
# nor globs, so the bare form is safe on both.
xml_escape() {
  local s="$1" amp='&amp;' lt='&lt;' gt='&gt;' quot='&quot;'
  s=${s//&/"$amp"}; s=${s//</"$lt"}; s=${s//>/"$gt"}; s=${s//\"/"$quot"}
  printf '%s' "$s"
}

# The job's command line, shared by the plist and the submit fallback: the
# server program set_server_argv chose (the compiled file runs directly, no node).
# WALNUT_RUNTIME_DIR is dropped first: a deploy started from inside a session of
# the old server inherits that server's, which names the OLD stage. BUN_BE_BUN=1
# would make the compiled file run as the bun CLI instead of Walnut.
#
# The file runs under Walnut.app's session host when session_host_prefix found
# one (host_prefix), so macOS holds Walnut.app responsible for the server: its
# Local Network choice (and every other privacy grant) is then Walnut's one
# choice instead of one per deploy. The env assignments stay in front of the
# host, which passes the environment through.
launchd_job_argv() {
  local last=$(( ${#server_argv[@]} - 1 ))
  launchd_argv=(/bin/sh -c 'cd "$1" && shift && exec "$@"' open-walnut
    "$SERVE_ROOT" /usr/bin/env
    -u OPEN_WALNUT_EPHEMERAL
    -u OPEN_WALNUT_HOME
    -u WALNUT_DAEMON_DIR
    -u VITEST
    -u WALNUT_RUNTIME_DIR
    -u BUN_BE_BUN
    -u WALNUT_LAUNCHER
    -u WALNUT_KILL_OWN_CHECK
    PATH="$PATH"
    WALNUT_LAUNCHD_LABEL="$LAUNCH_LABEL"
    "${server_argv[@]:0:$last}"
    ${host_prefix[@]+"${host_prefix[@]}"}
    "${server_argv[$last]}" web --port "$PORT")
}

# Put Walnut.app's session host in front of the launchd job's server, `session_host_prefix
# <walnut file>`. Sets the global array host_prefix: (<Walnut.app executable> --session-host --),
# or empty when there is no Walnut.app that knows the flag, the file is too old to approve
# itself (a rollback to a build from before this), or WALNUT_SESSION_HOST=0.
#
# Why (2026-11-04, the user: "why it keep asking me"): launchd starts the file straight from the
# deploy's stage directory, so to macOS Local Network privacy the server is its own program, and
# macOS keys an unbundled program's choice on its path and Mach-O UUID (measured: an allowed path
# with the same UUID and a different binary connects, a different UUID at that path is refused).
# Every deploy's new stage path asked "Allow walnut-darwin-arm64 to find devices on local
# networks?" again. Under the host the responsible program is Walnut.app, whose one choice holds
# for every build. The file approves its own command line (`__session-host-approve`, the same
# manifest the daemon's launch uses, other approvals kept) within 60 s, or the job runs it
# directly as before. A host that refuses the command anyway (exit 125: an older Walnut
# rewrote the manifest, the app moved) is caught by the readiness loop
# (session_host_refused), which relaunches the same build directly.
session_host_prefix() {
  host_prefix=()
  [[ "$(uname -s)" == "Darwin" ]] || return 0
  if [[ "${host_plain:-0}" == "1" ]]; then
    echo "Server runs as its own program (Walnut.app's session host refused it)."
    return 0
  fi
  if [[ -n "${preapproved_file:-}" && "$1" == "$preapproved_file" ]]; then
    host_prefix=(${preapproved_prefix[@]+"${preapproved_prefix[@]}"})
    host_why="$preapproved_why"
  else
    local last=$(( ${#server_argv[@]} - 1 ))
    host_env=("${server_argv[@]:0:$last}")
    host_prefix_for "$1" web --port "$PORT"
  fi
  if (( ${#host_prefix[@]} > 0 )); then
    echo "Server runs under ${host_prefix[0]%/Contents/MacOS/Walnut}: macOS asks for Walnut.app's permissions, once."
  else
    echo "Server runs as its own program ($host_why); macOS may ask again for its local network access."
  fi
}

write_launchd_plist() {
  local out="$1" arg
  {
    printf '%s\n' '<?xml version="1.0" encoding="UTF-8"?>'
    printf '%s\n' '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">'
    printf '%s\n' '<plist version="1.0"><dict>'
    printf '<key>Label</key><string>%s</string>\n' "$(xml_escape "$LAUNCH_LABEL")"
    printf '%s\n' '<key>ProgramArguments</key><array>'
    for arg in "${launchd_argv[@]}"; do
      printf '<string>%s</string>\n' "$(xml_escape "$arg")"
    done
    printf '%s\n' '</array>'
    printf '%s\n' '<key>ProcessType</key><string>Interactive</string>'
    printf '%s\n' '<key>EnvironmentVariables</key><dict><key>WALNUT_DAEMON_QOS_CLAMP</key><string>1</string></dict>'
    printf '%s\n' '<key>KeepAlive</key><true/>'
    printf '%s\n' '<key>RunAtLoad</key><true/>'
    printf '<key>StandardOutPath</key><string>%s</string>\n' "$(xml_escape "$SERVER_LOG")"
    printf '<key>StandardErrorPath</key><string>%s</string>\n' "$(xml_escape "$SERVER_LOG")"
    printf '%s\n' '</dict></plist>'
  } > "$out"
}

# Load the job from a plist as ProcessType Interactive into $LAUNCHD_DOMAIN.
# Returns 1 (the caller then submits) when that is turned off or anything in it
# fails. The reason (plutil's or launchctl's own words) goes to the deploy's
# stderr and into the server log, so a silent fall back to the utility band can
# be told apart from a deliberate one afterwards.
bootstrap_interactive_job() {
  [[ "$(uname -s)" == "Darwin" ]] || return 1
  [[ "${WALNUT_DEVPROD_PROCESS_TYPE:-Interactive}" == "Interactive" ]] || return 1
  local plist_dir plist rc=1 why=""
  plist_dir="$(mktemp -d "${TMPDIR:-/tmp}/open-walnut-launchd.XXXXXX" 2>/dev/null)" || return 1
  plist="$plist_dir/$LAUNCH_LABEL.plist"
  if ! write_launchd_plist "$plist"; then
    why="could not write $plist"
  elif command -v plutil >/dev/null 2>&1 && ! why="$(plutil -lint -s "$plist" 2>&1)"; then
    why="plutil: ${why:-lint failed}"
  elif ! why="$(launchctl bootstrap "$LAUNCHD_DOMAIN" "$plist" 2>&1)"; then
    why="launchctl bootstrap $LAUNCHD_DOMAIN: ${why:-failed}"
  else
    rc=0
  fi
  if (( rc != 0 )); then
    why="$(printf '%s' "$why" | tr '\n' ' ')"
    echo "Could not load '$LAUNCH_LABEL' as an Interactive job ($why); using launchctl submit (utility priority)." >&2
    printf '%s dev-prod.sh: Interactive load of %s failed, using launchctl submit: %s\n' \
      "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$LAUNCH_LABEL" "$why" >> "$SERVER_LOG" 2>/dev/null || true
    # That line is the deploy's, not the server's: move the first-output
    # baseline past it, or a server that never starts would look like it wrote.
    server_log_baseline="$(wc -c < "$SERVER_LOG" 2>/dev/null | tr -d '[:space:]' || echo 0)"
  fi
  rm -rf "$plist_dir"
  return "$rc"
}

submit_launchd_job() {
  # Callers hold use_launchd=1 (Darwin-only); the guard keeps the helper inert
  # if one is ever added on another path.
  [[ "$(uname -s)" == "Darwin" ]] || return 1
  launchd_job_argv
  bootstrap_interactive_job && return 0
  # A legacy submit lands in the caller's own domain, which launchd_domain
  # picked to match; launch_server checks it really did.
  launchctl submit \
    -l "$LAUNCH_LABEL" \
    -o "$SERVER_LOG" \
    -e "$SERVER_LOG" \
    -- "${launchd_argv[@]}"
}

# Launch a server on :$PORT for a build, `launch_server <walnut file>`: launchd
# (KeepAlive, nice 0) on macOS, nohup elsewhere. Sets the global `pid` on the
# nohup path.
launch_server() {
  set_server_argv "$1" || return 1
  pid=""
  host_prefix=()
  if (( use_launchd )); then
    session_host_prefix "$1"
    if ! submit_launchd_job; then
      # Still on the use_launchd path: degrade to nohup rather than abort.
      echo "launchd submit failed outright; falling back to nohup." >&2
      use_launchd=0
    # use_launchd path: prove the submit actually registered. 2026-08-23: a
    # submit from one shell context silently created NOTHING (no job, no
    # process, zero log bytes) and the readiness window burned 180s probing a
    # server that never existed. Fall back to nohup; flipping use_launchd keeps
    # stop_new_server and the readiness death-check pointed at the right thing.
    elif ! launchd_job_exists; then
      echo "launchctl did not load '$LAUNCH_LABEL' into $LAUNCHD_DOMAIN; falling back to nohup." >&2
      # A submit that landed in some other domain would KeepAlive a second
      # server next to the nohup one: take it back out of the domain it went to
      # (the caller's own, which is what the legacy remove acts on).
      launchctl remove "$LAUNCH_LABEL" >/dev/null 2>&1 || true
      use_launchd=0
    else
      # Registered is NOT spawned. 2026-08-27 (twice, morning + evening): the
      # job existed but launchd never gave it a process — zero output, zero
      # exit-trap line, while the very next submit of the same label spawned
      # instantly. Poll for a real PID; if none appears, retry the submit once,
      # then degrade to nohup (a direct fork can't silently no-spawn).
      spawned=""
      for attempt in 1 2; do
        for _ in {1..10}; do
          spawned="$(launchd_job_pid)"
          [[ -n "$spawned" ]] && break
          sleep 0.5
        done
        if [[ -n "$spawned" ]]; then break; fi
        echo "launchd job '$LAUNCH_LABEL' registered but never spawned (attempt $attempt); resubmitting." >&2
        # Still loaded after the wait: a resubmit of the label would fail too.
        remove_launchd_job || break
        sleep 1
        if (( attempt == 2 )) || ! submit_launchd_job; then
          break
        fi
      done
      if [[ -z "$spawned" ]]; then
        echo "launchd would not spawn '$LAUNCH_LABEL'; falling back to nohup." >&2
        # A job that stays loaded has no process; the nohup server takes the port.
        remove_launchd_job || true
        use_launchd=0
      fi
    fi
  fi
  if (( ! use_launchd )); then
    # In the checkout, as the launchd job runs (launchd_job_argv): the directory
    # this script runs in may be a build clone deleted when it ends, and every
    # child of the server would inherit it (2026-11-03: the voice model's Python
    # died with FileNotFoundError in a server started here).
    # runs-plain: the path off macOS; on macOS only when launchd cannot load or keep the job (a stuck label, a failed submit), where serving comes first.
    nohup /bin/sh -c 'cd "$1" && shift && exec "$@"' open-walnut "$SERVE_ROOT" \
      env -u OPEN_WALNUT_EPHEMERAL \
      -u OPEN_WALNUT_HOME \
      -u WALNUT_DAEMON_DIR \
      -u VITEST \
      -u WALNUT_RUNTIME_DIR \
      -u BUN_BE_BUN \
      -u WALNUT_LAUNCHER \
      -u WALNUT_KILL_OWN_CHECK \
      "${server_argv[@]}" web --port "$PORT" \
      </dev/null >>"$SERVER_LOG" 2>&1 &
    pid=$!
  fi
}

# Whether the job's last run ended with the session host's own refusal
# (SESSION_HOST_REFUSAL_STATUS, 125: the command is not approved, a payload hash
# changed, the manifest is unreadable). launchd would relaunch it into the same
# refusal every ten seconds.
# Its one caller holds use_launchd=1 (macOS only).
# Captured, not piped: `launchctl print | grep -q` under pipefail reads a refusal as
# none when grep matches and quits before launchctl's last write (SIGPIPE, 141). With
# test stand-ins it did in 1 run of 3,000 for one that ends at the match, and in 200
# of 200 for one that writes more lines after it.
session_host_refused() {
  local out
  out="$(launchctl print "$LAUNCHD_DOMAIN/$LAUNCH_LABEL" 2>/dev/null || true)"
  [[ "$out" == *'last exit code = 125'* ]]
}

# Whether the job's last run ended any way but a clean exit: a non-zero status
# (the host's refusal included) or a signal. A job still in its first run has
# neither line. Its one caller holds use_launchd=1 (macOS only).
launchd_job_ended_badly() {
  local out re='last exit code = [1-9]|last terminating signal'
  out="$(launchctl print "$LAUNCHD_DOMAIN/$LAUNCH_LABEL" 2>/dev/null || true)"
  [[ "$out" =~ $re ]]
}

# Bounded /api/config poll used by the rollback path (the primary readiness
# loop below also checks the server's nice level; rollback only needs alive).
wait_for_config_ready() {
  local secs="$1"
  for _ in $(seq 1 $(( secs * 2 ))); do
    if (( ! use_launchd )) && [[ -n "$pid" ]] && ! kill -0 "$pid" 2>/dev/null; then
      return 1
    fi
    if curl -H 'x-walnut-caller: script:dev-prod' --connect-timeout 1 --max-time 2 -sf \
      "http://localhost:$PORT/api/config" >/dev/null 2>&1; then
      return 0
    fi
    sleep 0.5
  done
  return 1
}

# Best-effort snapshot of the build that just passed readiness, for rollback.
# Clonefile (cp -c) is ~instant on APFS; plain cp -R elsewhere. Taken from the
# STAGE, not the repo: it is the exact artifact that just passed readiness
# (byte-identical by construction), and the temp volume is exempt from the
# on-access scanners that stall /Users reads under load. The snapshot holds
# dist-bin/ (this machine's file and its siblings) and runtime/ (its tree). It
# replaces whatever the LKG held before, a Node build of an older deploy too.
snapshot_lkg() {
  # Rollback servers run from a stage cloned from the LKG (rollback_to_lkg), so
  # nothing runs from it here; an older deploy's rollback server, or the daemon it
  # respawned from its own path, may. Replacing the LKG then would delete their
  # executable and runtime tree from under them: keep it, and this build is not
  # snapshotted (the LKG stays an older good build).
  local live
  live="$(dir_has_live_process "$LKG_DIR" || true)"
  if [[ -n "$live" ]]; then
    echo "Keeping the last-known-good build at $LKG_DIR: process $live still runs from it, so this build is not snapshotted." >&2
    return 0
  fi
  if ! unborrow_lkg_deps; then
    echo "Keeping the last-known-good build at $LKG_DIR: a rollback stage that runs on its plugin dependencies could not get its own copy, so this build is not snapshotted." >&2
    return 0
  fi
  rm -rf "$LKG_DIR.tmp" 2>/dev/null || true
  mkdir -p "$LKG_DIR.tmp" || return 1
  clone_copy "$STAGE_DIR/dist-bin" "$LKG_DIR.tmp/dist-bin" || return 1
  # The tree the server unpacked; without it the LKG file unpacks its own at boot.
  if [[ -d "$STAGE_DIR/runtime" ]]; then
    clone_copy "$STAGE_DIR/runtime" "$LKG_DIR.tmp/runtime" || return 1
  fi
  # A rollback server keeps "Fix Walnut" pointed at this checkout (stage_source_root).
  printf '%s\n' "$SERVE_ROOT" > "$LKG_DIR.tmp/.walnut-source-root" || return 1
  carry_plugin_source "$STAGE_DIR" "$LKG_DIR.tmp" "$LKG_DIR"
  rm -rf "$LKG_DIR" 2>/dev/null || true
  mv "$LKG_DIR.tmp" "$LKG_DIR" || return 1
}

# ── Last-known-good rollback ── shared by EVERY post-kill failure exit. The
# old server is already dead by the time any of these run, so exiting without
# restoring service leaves :$PORT dark until a human notices (2026-08-23:
# 7.5 min of prod down after a readiness failure — and the process-death and
# nice-abort exits had the same hole with no rollback at all). The deploy
# still FAILS (callers exit 1); this only restores service with the last file
# that passed readiness. If the rollback server is slow, it is left running
# (launchd KeepAlive / nohup) rather than killed — availability wins.
# A rollback server never runs from the LKG itself: the next good deploy replaces
# the LKG whole, and the server (or the daemon it respawns from its own path)
# would lose its executable and runtime tree under it. It runs from a stage on
# the temp volume (see STAGE_ROOT) cloned from the LKG, which the stage reaper
# keeps while anything runs from it.
# Prints the stage, or fails (the caller then starts the LKG in place).
stage_lkg_for_rollback() {
  local src="${1:-$LKG_DIR}" dir
  dir="$STAGE_ROOT/open-walnut-stage.rollback.$(date +%s).$$"
  mkdir -p "$dir" || return 1
  # The file and its unpacked runtime tree (without it the file unpacks its own at boot).
  if ! clone_copy "$src/dist-bin" "$dir/dist-bin" \
    || { [[ -d "$src/runtime" ]] && ! clone_copy "$src/runtime" "$dir/runtime"; }; then
    rm -rf "$dir"
    return 1
  fi
  # Keeps "Fix Walnut" pointed at this checkout, as from the snapshot itself.
  printf '%s\n' "$SERVE_ROOT" > "$dir/.walnut-source-root" || { rm -rf "$dir"; return 1; }
  # Production is down here: the rollback borrows the LKG's dependencies instead of
  # copying 48k files (unborrow_lkg_deps copies them before the LKG is replaced).
  carry_plugin_source "$src" "$dir" "" borrow
  spare_from_temp_cleaner "$dir"
  printf '%s' "$dir"
}

rollback_to_lkg() {
  local lkg_path lkg from=""
  restore_serving_dist
  lkg_path="$(lkg_file)"
  if [[ -z "$lkg_path" ]]; then
    if [[ -f "$LKG_DIR/dist/cli.js" ]]; then
      echo "The last-known-good build at $LKG_DIR is a Node build, which Walnut can no longer run; :$PORT is left unserved." >&2
    else
      echo "No last-known-good file at $LKG_DIR; :$PORT is left unserved." >&2
    fi
    return 0
  fi
  if ! "$BUN_BIN" "$REPO_ROOT/scripts/lib/rollback-data-check.mjs" "$lkg_path" "${REHEARSAL_HOME:-$HOME/.open-walnut}"; then
    echo "Rollback data check failed; the last-known-good server was not started. :$PORT is left unserved." >&2
    return 0
  fi
  lkg="${lkg_path%/dist-bin/*}"
  if from="$(stage_lkg_for_rollback "$lkg")"; then
    lkg_path="$from/${lkg_path#"$lkg/"}"
  else
    echo "Could not stage the last-known-good build; starting it from $lkg itself." >&2
  fi
  echo "Rolling back to the last-known-good file: $lkg_path" >&2
  # Under Walnut.app like every run of the file (2026-11-11: a rollback that ran
  # straight from its stage asked for local network access again). A rollback
  # must serve, so a host that refuses it is left at once for the file itself.
  # A host that already refused this deploy gets no second try.
  if (( ${host_retry_done:-0} )); then host_plain=1; fi
  local rb_ready=1 rb_base rb_halves=0
  # Defaults for what the deploy sets: a rollback, the last resort, never stops on a name.
  rb_base="$(wc -c < "${SERVER_LOG:-/dev/null}" 2>/dev/null | tr -d '[:space:]' || echo 0)"
  launch_server "$lkg_path"
  host_plain=0
  if (( ${use_launchd:-0} )) && [[ -n "${host_prefix[*]+x}" ]] && (( ${#host_prefix[@]} > 0 )); then
    rb_ready=0
    for _ in $(seq 1 180); do
      rb_halves=$(( rb_halves + 1 ))
      if curl -H 'x-walnut-caller: script:dev-prod' --connect-timeout 1 --max-time 2 -sf "http://localhost:$PORT/api/config" >/dev/null 2>&1; then
        rb_ready=2
        break
      fi
      # Whatever failed this deploy may have been the host: a refusal (125), a host
      # that died some other way, or one that wrote nothing in 15 s leaves it for
      # the file itself, so a rollback still serves.
      if launchd_job_ended_badly || { (( rb_halves == ${FIRSTLOG_SECS:-15} * 2 )) \
        && [[ "$(wc -c < "$SERVER_LOG" 2>/dev/null | tr -d '[:space:]' || echo 0)" == "$rb_base" ]]; }; then
        echo "The rollback server did not come up under Walnut.app's session host; starting it directly." >&2
        remove_launchd_job || true
        host_plain=1
        launch_server "$lkg_path"
        host_plain=0
        rb_ready=1
        break
      fi
      sleep 0.5
    done
  fi
  if (( rb_ready == 2 )) || { (( rb_ready == 1 )) && wait_for_config_ready 90; }; then
    echo "Rollback server is serving on :$PORT (this deploy itself still failed)." >&2
  else
    echo "Rollback server not ready after 90s; left running in case it settles late." >&2
  fi
}

# The launcher path ends in svc_deploy (it exits): every function it calls is defined above.
if [[ "$SVC_MODE" == "launcher" ]]; then
  svc_deploy
fi

# First-output baseline: a candidate that appends NOTHING to the server log is
# a process that never started (launchctl submit registering nothing, instant
# module-init death) — judged in seconds below, not after the whole window.
server_log_baseline="$(wc -c < "$SERVER_LOG" 2>/dev/null | tr -d '[:space:]' || echo 0)"

# The old server is stopped by now. Installing the launcher: its job starts this build (exits, unless
# it could not be written or loaded: then the old way below). Taking it away: its job went with the
# stop above, its plist and mark go now, and the old way follows.
if [[ "$SVC_MODE" == "install" ]]; then
  svc_first_start || SVC_MODE=plain
elif [[ "$SVC_MODE" == "remove" ]]; then
  rm -f "$SVC_PLIST" 2>/dev/null || true
  svc_unmark
  echo "Service launcher removed: the server runs as launchd job '$LAUNCH_LABEL' again."
fi

STAGE_IN_USE=1
rehearsal_fail_armed=1
launch_server "$SERVER_FILE"
rehearsal_fail_armed=0

stop_new_server() {
  if (( use_launchd )); then
    # A label launchd will not let go of cannot be loaded again: the rollback
    # that follows starts under nohup instead (never an abort under set -e).
    planned_stop remove_launchd_job || use_launchd=0
  elif [[ -n "$pid" ]]; then
    planned_stop kill -15 "$pid" 2>/dev/null || true
    wait "$pid" 2>/dev/null || true
  fi
}


# Readiness window, default 180s (override: WALNUT_DEVPROD_READY_SECS). The old
# 60s window was SMALLER than a real boot under machine load: 2026-08-22, two
# consecutive deploys each started a healthy server, hit the 60s ceiling while
# it was still initializing (~90s at load 30-50), and killed it — prod stayed
# down not because anything failed but because the deploy gave up too early.
# The check stays bounded; it just has to outlast the slowest observed boot
# with real margin.
READY_SECS="${WALNUT_DEVPROD_READY_SECS:-180}"
# Fast-fail judge: 2026-08-27, a candidate that never existed (silent launchctl
# submit) burned the full 180s window while :$PORT stayed dark. Zero bytes of
# output this far in means zero chance of readiness — roll back in seconds.
FIRSTLOG_SECS="${WALNUT_DEVPROD_FIRSTLOG_SECS:-15}"
ready=0
elapsed_halves=0
host_retry_done=0
for _ in $(seq 1 $(( READY_SECS * 2 ))); do
  elapsed_halves=$(( elapsed_halves + 1 ))
  if (( use_launchd && ${#host_prefix[@]} > 0 && ! host_retry_done && elapsed_halves % 4 == 0 )) && session_host_refused; then
    host_retry_done=1
    echo "Walnut.app's session host refused to run the server (exit 125, see $SERVER_LOG); relaunching it directly." >&2
    remove_launchd_job || true
    host_plain=1
    server_log_baseline="$(wc -c < "$SERVER_LOG" 2>/dev/null | tr -d '[:space:]' || echo 0)"
    launch_server "$SERVER_FILE"
    host_plain=0
    elapsed_halves=0
    continue
  fi
  if (( ! use_launchd )) && ! kill -0 "$pid" 2>/dev/null; then
    wait "$pid" || true
    echo "Server process exited before becoming ready." >&2
    rollback_to_lkg
    exit 1
  fi
  if (( elapsed_halves == FIRSTLOG_SECS * 2 )); then
    server_log_now="$(wc -c < "$SERVER_LOG" 2>/dev/null | tr -d '[:space:]' || echo 0)"
    if [[ "$server_log_now" == "$server_log_baseline" ]]; then
      stop_new_server
      echo "No server output after ${FIRSTLOG_SECS}s — the process never started." >&2
      rollback_to_lkg
      exit 1
    fi
  fi
  config_json="$(curl -H 'x-walnut-caller: script:dev-prod' --connect-timeout 1 --max-time 2 -sf \
    "http://localhost:$PORT/api/config" 2>/dev/null || true)"
  if [[ -n "$config_json" ]]; then
    # processNice is a top-level key after `config` (src/web/routes/config.ts);
    # the greedy `.*` takes its LAST occurrence, so a config value spelling the
    # key cannot stand in for it. No jq and no node: neither is guaranteed here.
    process_nice="$(printf '%s' "$config_json" \
      | sed -n 's/.*"processNice"[[:space:]]*:[[:space:]]*\(-\{0,1\}[0-9][0-9]*\).*/\1/p' \
      | head -n 1 || true)"
    if [[ "$process_nice" =~ ^-?[0-9]+$ ]] && (( process_nice > 0 )); then
      stop_new_server
      echo "New server inherited nice=$process_nice; deployment aborted." >&2
      # The rollback launches from this same (niced) shell, so it may inherit
      # the nice too — degraded scheduling still beats a dark port.
      rollback_to_lkg
      exit 1
    fi
    if [[ ! "$process_nice" =~ ^-?[0-9]+$ ]]; then
      sleep 0.5
      continue
    fi
    ready=1
    break
  fi
  sleep 0.5
done

if [[ "$ready" != "1" ]]; then
  stop_new_server
  echo "Server failed its bounded readiness check." >&2
  rollback_to_lkg
  exit 1
fi

# ── Foreign supervisor: is :$PORT served by THIS deploy's job? ─────────────────
# 2026-09-25: this script killed the server the Mac app had started, the Mac app
# restarted it one second later, and that server won the instance lock. Readiness
# passed (the Mac app's server answered), while this job's own server exited as a
# duplicate and launchd KeepAlive relaunched it about every 11s for seven hours.
# New servers remove their own job when they lose the lock; this also covers an
# old dist in the job. Removes only a job PROVABLY not serving: it is loaded
# (`launchctl print` answered for the job's domain) and its PID is absent or
# differs from the listener's. A probe that answers nothing removes nothing.
# Under Walnut.app's session host (session_host_prefix) the job's PID is the
# host's first generation and the listener is its grandchild: job -> host
# (disclaimed) -> server. That chain, and only that one, is the job serving.
# Whether listener $1 is the grandchild of job PID $2 through Walnut.app's session host:
# job -> host (disclaimed) -> server.
listener_under_job_host() {
  local host_gen2
  host_gen2="$(ps -o ppid= -p "$1" 2>/dev/null | tr -d '[:space:]' || true)"
  [[ "$host_gen2" =~ ^[0-9]+$ ]] \
    && [[ "$(ps -o ppid= -p "$host_gen2" 2>/dev/null | tr -d '[:space:]' || true)" == "$2" ]] \
    && [[ "$(ps -o command= -p "$host_gen2" 2>/dev/null || true)" == *"/Walnut.app/Contents/MacOS/Walnut --session-host -- "* ]] \
    && [[ "$(ps -o command= -p "$2" 2>/dev/null || true)" == *"/Walnut.app/Contents/MacOS/Walnut --session-host -- "* ]]
}
if (( use_launchd )); then
  listener_now="$(listener_pids | sed -n 1p)"
  if [[ -n "$listener_now" ]] && job_info="$(launchctl print "$LAUNCHD_DOMAIN/$LAUNCH_LABEL" 2>/dev/null)"; then
    job_pid_now="$(printf '%s\n' "$job_info" | launchd_print_pid || true)"
    job_serves=0
    if [[ "$job_pid_now" == "$listener_now" ]]; then
      job_serves=1
    elif [[ -n "$job_pid_now" ]] && listener_under_job_host "$listener_now" "$job_pid_now"; then
      job_serves=1
    fi
    if (( ! job_serves )); then
      listener_cmd="$(ps -o command= -p "$listener_now" 2>/dev/null || true)"
      echo "Port :$PORT is served by PID $listener_now, not by launchd job '$LAUNCH_LABEL' (PID ${job_pid_now:-none})." >&2
      echo "Another supervisor (for example the Mac app) restarted the server first: ${listener_cmd:-unknown command}" >&2
      echo "Removing the redundant job so KeepAlive cannot relaunch a duplicate server." >&2
      remove_launchd_job || echo "Until it goes, KeepAlive can relaunch a duplicate: launchctl bootout $LAUNCHD_DOMAIN/$LAUNCH_LABEL" >&2
    fi
  fi
fi

# /api/config answers out of memory; it says nothing about whether the web app
# can be LOADED. 2026-09-02: the live server's staged dist was deleted under it,
# so `/` and every hashed asset 404ed while /api/config stayed green — the app
# only kept working in already-open windows, and a reload would have shown a raw
# ENOENT. Prove the SPA entry is servable, and name the static root when it is
# not (that is the whole diagnosis).
index_html="$(curl --connect-timeout 1 --max-time 5 -sf "http://localhost:$PORT/" 2>/dev/null || true)"
case "$index_html" in
  *"<script"*"assets/index-"*) ;;
  *)
    stop_new_server
    echo "Server answers /api/config but cannot serve the web app from its runtime tree under $STAGE_DIR/runtime." >&2
    echo "First 200 bytes of GET /: ${index_html:0:200}" >&2
    rollback_to_lkg
    exit 1
    ;;
esac

# ── Live render: does `/` paint against the REAL data? ─────────────────────────
# Serving the entry HTML is not painting it, and the smoke render above cannot
# answer this: it runs against a TEMP data dir, so every component that only
# mounts once there are real sessions/tasks never renders there at all.
# 2026-09-18: a bundle built while a component was half-saved (a ref deleted from
# its declaration but not from its JSX) passed the smoke render on the empty
# dataset, then crashed the live home page — error boundary, "Something went wrong
# rendering the page", for ten minutes, while /api/config and GET / both stayed
# green. This check runs the same script against :$PORT, where the real data is.
#
# Ordering matters twice: AFTER readiness (the server must be up to be loaded) and
# BEFORE snapshot_lkg, so a crashing build can never become the thing we roll back
# TO. Three-valued like the smoke render — only a definitive crash rolls back;
# "could not tell" (no browser, page never settled under load) keeps the new
# server, because a deploy blocked by a busy Mac is its own outage.
live_render_rc=0
if [[ "${WALNUT_DEVPROD_SKIP_RENDER:-0}" != "1" ]]; then
  RENDER_SECS="${WALNUT_DEVPROD_RENDER_SECS:-60}"
  "$JS_BIN" "$REPO_ROOT/scripts/devprod-render-check.mjs" \
    "http://localhost:$PORT/" --timeout-ms "$(( RENDER_SECS * 1000 ))" --total-ms "$(( RENDER_SECS * 2000 ))" \
    || live_render_rc=$?
  if [[ "$live_render_rc" == "2" && "${WALNUT_DEVPROD_RENDER_STRICT:-0}" != "1" ]]; then
    echo "Live render UNDETERMINED — keeping the new server (WALNUT_DEVPROD_RENDER_STRICT=1 fails closed here)." >&2
    live_render_rc=0
  fi
fi
if [[ "$live_render_rc" != "0" ]]; then
  stop_new_server
  echo "Live render FAILED: :$PORT serves the app but crashes on the first paint of /." >&2
  rollback_to_lkg
  exit 1
fi

if ! snapshot_lkg; then
  echo "Warning: last-known-good snapshot failed; rollback will use the previous one." >&2
fi

# The new server has replaced the old daemon by now: the stage it ran from goes, and any a session's
# child held until now.
sweep_old_stages

pid="$(listener_pids | sed -n 1p)"
date +%s > "$SUCCESS_STAMP"
echo "Server ready (PID: $pid, $RUNTIME_DESC)"
if [[ -n "$CLI_NOT_PUBLISHED" ]]; then
  echo "Deploy incomplete: the server runs the new build, but the walnut CLI in $CLI_NOT_PUBLISHED was NOT updated and keeps its last build, so its op help can be older than the server's (the publish's error is above). Deploy again with WALNUT_DEVPROD_FORCE=1 to publish it."
fi
