#!/usr/bin/env bash
# Host-based PRISTINE clean-room for the first-run onboarding test/recording — the
# Docker-free fallback (use when Docker is unavailable/locked down).
#
# It reproduces "fresh machine, nothing configured" WITHOUT a container by:
#   - overriding HOME → a throwaway dir, so ~/.claude and ~/.aws are EMPTY
#     (os.homedir() honors $HOME on macOS/Linux — verified)
#   - isolating OPEN_WALNUT_HOME + WALNUT_DAEMON_DIR to throwaway dirs
#   - UNSETTING every Bedrock/Anthropic credential the dev's shell carries
#   - serving on :3457 (NOT the production :3456) and disabling the embedding download
#
# Production on :3456 and the real ~/.open-walnut / ~/.claude are never touched.
#
# Runtime: bun only (`bun run web:build`, `bun dist/cli.js web`, and the Playwright
# driver on bun). The bun is one of the version package.json pins or newer, found by
# scripts/lib/find-bun.sh, and `env -i` gets it by absolute path, so the throwaway
# HOME never hides it.
#
#   scripts/onboarding-cleanroom.sh clean            # path 1/3: no creds → onboarding shows
#   scripts/onboarding-cleanroom.sh happy            # path 2: inject host cred → Personal AI ready
#   scripts/onboarding-cleanroom.sh record out.mp4   # record the clean-room onboarding
#   scripts/onboarding-cleanroom.sh stop
set -uo pipefail
# In an agent's session kill asks whose a process is (src/providers/kill-guard-core.ts): this script checks each itself.
export WALNUT_KILL_OWN_CHECK='this script checks each process it stops by its own record'

PORT=3457
URL="http://localhost:${PORT}"
HERE="$(cd "$(dirname "$0")/.." && pwd)"
ROOT="${TMPDIR:-/tmp}/walnut-cleanroom"
FAKE_HOME="$ROOT/home"
PID_FILE="$ROOT/server.pid"

cmd="${1:-help}"

# Sets BUN to a bun of the version package.json pins (packageManager) or newer
# (scripts/lib/find-bun.sh); exits naming bun when there is none.
# shellcheck source=lib/find-bun.sh
. "$HERE/scripts/lib/find-bun.sh"
need_bun() {
  if walnut_find_bun "$HERE"; then BUN="$BUN_BIN"; return 0; fi
  echo "onboarding-cleanroom: $(walnut_bun_missing)" >&2
  exit 2
}

# Env that makes the room pristine. Note: we deliberately DO NOT pass the dev's
# AWS_*/ANTHROPIC_* through (env -i style) for the clean path.
# Refuse to start on a taken port: whatever answers there is not the server this
# run starts (a leftover server, another run's Playwright fixture), and every
# command below would drive it. Named by pid only, never signalled.
refuse_busy_port() {
  local held
  held="$(lsof -ti:"$PORT" -sTCP:LISTEN 2>/dev/null | tr '\n' ' ' || true)"
  [ -z "$held" ] && return 0
  echo "REFUSING to start: :$PORT is already held by pid ${held% }. If it is this script's earlier server, 'scripts/onboarding-cleanroom.sh stop' stops it by the pid it recorded; otherwise stop that pid yourself, then run again." >&2
  exit 98
}
launch_server() {
  # $@ = extra KEY=VAL creds to inject (happy path). None = clean room.
  need_bun
  # Stop an interrupted run's server by its recorded pid BEFORE the wipe below
  # deletes the record, then refuse a port someone else still holds.
  stop_server
  refuse_busy_port
  rm -rf "$ROOT"; mkdir -p "$FAKE_HOME"
  echo "==> clean HOME=$FAKE_HOME  OPEN_WALNUT_HOME=$ROOT/.open-walnut  port=$PORT  bun=$BUN"
  # Build once. It uses the real repo node_modules, which is fine: isolation is about data, not deps.
  ( cd "$HERE" && PATH="$(dirname "$BUN"):$PATH" "$BUN" --bun run web:build >/tmp/walnut-cleanroom-build.log 2>&1 ) || { echo "build failed"; tail -15 /tmp/walnut-cleanroom-build.log; exit 1; }
  # env -i gives a truly empty environment; re-add only what's needed + any injected creds.
  env -i \
    HOME="$FAKE_HOME" \
    PATH="$(dirname "$BUN"):$PATH" \
    NODE_ENV=production \
    WALNUT_DISABLE_SEARCH=1 \
    OPEN_WALNUT_HOME="$ROOT/.open-walnut" \
    WALNUT_DAEMON_DIR="$ROOT/daemon" \
    "$@" \
    "$BUN" "$HERE/dist/cli.js" web --port "$PORT" >"$ROOT/server.log" 2>&1 &
  echo $! > "$PID_FILE"
  echo "==> server pid $(cat "$PID_FILE"), logs: $ROOT/server.log"
}

stop_server() {
  # A signal is not a death — confirm, then escalate. A server SIGTERMed while
  # still booting holds no port, so a port lookup cannot see it; only
  # waiting on the recorded PID catches that case. Leaked boot-time servers keep
  # their health monitor / cron / git-autocommit loops running forever (2026-08-09:
  # 43 concurrent leaks starved the Mac until macOS killed the user's GUI apps).
  if [ -f "$PID_FILE" ]; then
    spid="$(cat "$PID_FILE" 2>/dev/null || true)"
    if [ -n "$spid" ]; then
      kill -15 "$spid" 2>/dev/null || true
      for _ in 1 2 3 4 5 6 7 8 9 10; do
        kill -0 "$spid" 2>/dev/null || break
        sleep 0.5
      done
      if kill -0 "$spid" 2>/dev/null; then
        echo "==> server pid $spid ignored SIGTERM — SIGKILL" >&2
        kill -9 "$spid" 2>/dev/null || true
      fi
    fi
  fi
  # Anything still on the port is not the server this run recorded (that one is
  # confirmed gone above): name it, never signal it. The port is shared with the
  # Playwright fixture and anyone's hand-started server, so a kill by port could
  # stop someone else's process.
  left="$(lsof -ti:${PORT} -sTCP:LISTEN 2>/dev/null | tr '\n' ' ' || true)"
  [ -z "$left" ] || echo "==> :${PORT} is still held by pid ${left% }, which this run did not record; left running (stop it yourself if it is yours)" >&2
  rm -f "$PID_FILE"
}

case "$cmd" in
  clean)
    launch_server
    "$BUN" "$HERE/scripts/onboarding-demo.mjs" --url "$URL"; rc=$?
    stop_server; exit $rc ;;

  happy)
    declare -a CREDS=()
    [ -n "${AWS_BEARER_TOKEN_BEDROCK:-}" ] && CREDS+=("AWS_BEARER_TOKEN_BEDROCK=${AWS_BEARER_TOKEN_BEDROCK}")
    [ -n "${AWS_REGION:-}" ] && CREDS+=("AWS_REGION=${AWS_REGION}")
    [ -n "${AWS_PROFILE:-}" ] && CREDS+=("AWS_PROFILE=${AWS_PROFILE}")
    [ -n "${AWS_ACCESS_KEY_ID:-}" ] && CREDS+=("AWS_ACCESS_KEY_ID=${AWS_ACCESS_KEY_ID}")
    [ -n "${AWS_SECRET_ACCESS_KEY:-}" ] && CREDS+=("AWS_SECRET_ACCESS_KEY=${AWS_SECRET_ACCESS_KEY}")
    if [ ${#CREDS[@]} -eq 0 ]; then
      echo "ERROR: 'happy' needs a credential in the host env (e.g. AWS_BEARER_TOKEN_BEDROCK + AWS_REGION)." >&2
      exit 2
    fi
    # NOTE: AWS_PROFILE would need ~/.aws — but FAKE_HOME is empty. Bearer token / keys work standalone.
    launch_server "${CREDS[@]}"
    "$BUN" "$HERE/scripts/onboarding-demo.mjs" --url "$URL" --expect-ready --chat "hello, are you there?"; rc=$?
    stop_server; exit $rc ;;

  record)
    out="${2:-onboarding.mp4}"
    launch_server
    "$BUN" "$HERE/scripts/onboarding-demo.mjs" --url "$URL" --record "$out"; rc=$?
    stop_server; exit $rc ;;

  stop) stop_server; echo "stopped." ;;

  *)
    echo "usage: scripts/onboarding-cleanroom.sh {clean|happy|record <file>|stop}" >&2
    exit 1 ;;
esac
