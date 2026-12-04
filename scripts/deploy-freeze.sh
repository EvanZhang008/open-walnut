#!/usr/bin/env bash
# Freeze the Mac's production deploys for a while: nothing restarts it until the freeze ends
# (scripts/lib/deploy-queue.sh, dq_frozen). For something that runs beside production and is spoiled
# by a restart, and cannot run again (a leader-switch drill). Lands still write main; the deploy
# that waits goes with the newest commit once the freeze ends.
#
#   bash scripts/deploy-freeze.sh start <minutes> "<why>"   # at most 60 minutes; ends by itself
#   bash scripts/deploy-freeze.sh end                       # ends it now
#   bash scripts/deploy-freeze.sh status                    # "frozen until HH:MM:SSZ (why)" or "not frozen"
#
# A deploy already past its build waits before it stops production; a forced deploy
# (WALNUT_DEVPROD_FORCE=1) passes the freeze, as it passes every other hold.
set -euo pipefail
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
# shellcheck source=lib/deploy-queue.sh
. "$REPO_ROOT/scripts/lib/deploy-queue.sh"
q="$(dq_dir)"; f="$q/freeze"
case "${1:-status}" in
  start)
    mins="${2:-}"; why="${3:-}"
    [[ "$mins" =~ ^[0-9]+$ ]] && (( mins > 0 && mins * 60 <= DQ_FREEZE_MAX )) || { echo "deploy-freeze: minutes must be 1 to $(( DQ_FREEZE_MAX / 60 ))" >&2; exit 2; }
    [[ -n "$why" ]] || { echo "deploy-freeze: say why (shown in every deploy's wait line)" >&2; exit 2; }
    why="$(printf '%s' "$why" | tr '\n' ' ' | cut -c1-160)"
    mkdir -p "$q"
    till=$(( $(date +%s) + mins * 60 ))
    printf '%s %s\n' "$till" "$why" > "$f.tmp.$$" && mv -f "$f.tmp.$$" "$f"
    echo "frozen until $(dq_utc "$till") ($why)" ;;
  end)
    rm -f "$f"; echo "not frozen" ;;
  status)
    frozen="$(dq_frozen)"
    if [[ -n "$frozen" ]]; then echo "frozen until $(dq_utc "${frozen%% *}") (${frozen#* })"; else echo "not frozen"; fi ;;
  *) echo "usage: deploy-freeze.sh start <minutes> \"<why>\" | end | status" >&2; exit 2 ;;
esac
