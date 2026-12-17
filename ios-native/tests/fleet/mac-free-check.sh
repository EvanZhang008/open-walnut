#!/bin/bash
# A Walnut trigger check (the walnut-trigger skill's contract) for a task that waits for this Mac
# to take a fleet iOS run: it fires once when a run would start here now and stays quiet while a
# run would be refused busy. It asks remote-run.sh --can-start, the very refusals a run meets,
# never a copy of part of them (2026-12-17: a check that read only the load and memory fired 23
# times in 12 hours, and each run it woke a session for was refused busy by a deploy building,
# the lane's queue or memory).
#
#   bash <checkout>/ios-native/tests/fleet/mac-free-check.sh [--min-idle P] [--max-load N] [--queue-name NAME]
#
# One fire per free spell. The item id holds when this Mac was first seen free (kept in the
# trigger's state, cleared by a busy check) and when a run was last sent away busy here
# (remote-run.sh writes it), so a Mac that stays free is told once, and a session whose run was
# refused all the same is told again the next time a check finds the Mac free.
# A run that could not start for a fault waiting does not clear (no Xcode, a bad fleet.env, no
# disk room) is a check error: Walnut reports it to the session, and five in a row stop the trigger.
set -uo pipefail
stdin=$(cat 2>/dev/null || true)
since=""
[[ $stdin =~ \"since\"[[:space:]]*:[[:space:]]*\"([0-9]+)\" ]] && since=${BASH_REMATCH[1]}
out=$(bash "$(dirname "${BASH_SOURCE[0]}")/remote-run.sh" --can-start "$@" 2>&1 </dev/null); rc=$?
line=$(printf '%s\n' "$out" | grep '^CAN_START ' | tail -n 1)
case $rc in
  0) ;;
  75) echo "busy: ${line#CAN_START busy }"; echo '{"fire":false,"state":{}}'; exit 0 ;;
  *) printf 'mac-free-check: a run could not start here (exit %s): %s\n' "$rc" "${line:-$out}" >&2; exit "$rc" ;;
esac
[ -n "$since" ] || since=$(date +%s)
busy=$(tr -cd '0-9' < "$HOME/Library/Caches/walnut-fleet/last-busy" 2>/dev/null)
host=$(hostname -s 2>/dev/null | tr -cd 'A-Za-z0-9._-')
printf '{"fire":true,"items":[{"id":"mac-free-%s-%s","title":"%s would start a fleet iOS run now"}],"input":"%s would start a fleet iOS run now: remote-run.sh --can-start met no refusal (hold, night, load, memory, free CPU, Simulator, deploy, call, disk, another run, the lane queue).","state":{"since":"%s"}}\n' \
  "$since" "${busy:-0}" "${host:-this Mac}" "${host:-this Mac}" "$since"
