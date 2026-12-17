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
# Arm it with "timeoutSeconds": 60 (a check takes about 5 to 15 s; past FREE_CHECK_SECS, 40, it
# counts as busy and stays quiet), pass the --min-idle and --max-load your runs pass, and delete
# the trigger once nothing is left to run: each free spell after a run of yours fires again.
#
# One fire per free spell. A spell starts when two checks in a row find the Mac free (a Mac at the
# edge of its load line, free one check and busy the next, would otherwise fire on every swing),
# and ends at the next busy check. The item id holds when the spell began and when a run was last
# sent away busy here (remote-run.sh writes it), so a Mac that stays free is told once, and a
# session whose run was refused all the same is told again the next time a check finds it free.
# No disk room is waited out like busy. A fault waiting does not clear (no Xcode, a bad
# fleet.env) is a check error: Walnut reports it to the session, and five in a row stop the trigger.
set -uo pipefail
stdin=$(cat 2>/dev/null || true)
since=""; seen=""
[[ $stdin =~ \"since\"[[:space:]]*:[[:space:]]*\"([0-9]+)\" ]] && since=${BASH_REMATCH[1]}
[[ $stdin =~ \"seen\"[[:space:]]*:[[:space:]]*\"([0-9]+)\" ]] && seen=${BASH_REMATCH[1]}
# A deadline of its own, inside the trigger's limit: a Mac too loaded to answer in time is busy.
out=$(perl -e 'alarm shift; exec @ARGV or exit 127' "${FREE_CHECK_SECS:-40}" \
  bash "$(dirname "${BASH_SOURCE[0]}")/remote-run.sh" --can-start "$@" 2>&1 </dev/null); rc=$?
line=$(printf '%s\n' "$out" | grep '^CAN_START ' | tail -n 1)
quiet() { echo "busy: $1"; echo '{"fire":false,"state":{}}'; exit 0; }
case $rc in
  0) ;;
  75) quiet "${line#CAN_START busy }" ;;
  70) quiet "${line#CAN_START no-room }" ;;
  142) quiet "the Mac did not answer within ${FREE_CHECK_SECS:-40} s" ;;
  *) printf 'mac-free-check: a run could not start here (exit %s): %s\n' "$rc" "${line:-$out}" >&2; exit "$rc" ;;
esac
now=$(date +%s)
# The first free check of a spell only notes it; the second in a row fires.
if [ -z "$since" ]; then
  [ -n "$seen" ] || { echo "free once: firing if the next check finds it free too"; printf '{"fire":false,"state":{"seen":"%s"}}\n' "$now"; exit 0; }
  since=$seen
fi
busy=""
[ -f "$HOME/Library/Caches/walnut-fleet/last-busy" ] && busy=$(tr -cd '0-9' < "$HOME/Library/Caches/walnut-fleet/last-busy" 2>/dev/null)
host=$(hostname -s 2>/dev/null | tr -cd 'A-Za-z0-9._-')
printf '{"fire":true,"items":[{"id":"mac-free-%s-%s","title":"%s would start a fleet iOS run now"}],"input":"%s would start a fleet iOS run now: remote-run.sh --can-start met no refusal (hold, night, load, memory, free CPU, Simulator, deploy, call, disk, another run, the lane queue).","state":{"since":"%s"}}\n' \
  "$since" "${busy:-0}" "${host:-this Mac}" "${host:-this Mac}" "$since"
