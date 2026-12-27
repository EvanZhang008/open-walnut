# Sourced by run-ui-tests.sh: before EVERY xcodebuild and boot on a test lane's simulator, wait for a calm
# machine, the way the simulator queue's sim-maestro.sh does before each round. A lease covers a
# whole session of runs, and the queue's gate only judged its start: on 2026-11-07 the XCUITest runs
# of one held lane were 22.7% of the runnable threads in the Mac's over-limit samples (mean load 88
# with that lane up against 53 without).
#
# The gate is the machine's own script (it prints CALM ... or WAIT <why>, exit 0 or 1), found as
#   WALNUT_MACHINE_GATE, else machine-gate.sh beside WALNUT_SIM_QUEUE_SCRIPT,
# either of which ~/.config/walnut/machine-gate.env may set (KEY=value lines). It applies when the
# simulator is a test lane's: SIM_LANE=b, or the UDID is WALNUT_MACHINE_GATE_UDID. No gate script:
# nothing waits (a machine without a simulator queue).
# Knobs: WALNUT_UITEST_GATE_WAIT (seconds, default 600), WALNUT_UITEST_GATE_POLL (default 30).
# A wait that runs out exits the run with 6, as sim-maestro.sh does: give the lease back and queue again.
# A gate that exits 5 (the lane's daily budget on this machine is spent: waiting changes nothing)
# exits the run with 6 at once.

uitest_gate_env() { # $1 = key: its value from the env, else ~/.config/walnut/machine-gate.env
  local v=${!1:-} f=${WALNUT_MACHINE_GATE_ENV:-$HOME/.config/walnut/machine-gate.env}
  if [ -z "$v" ] && [ -f "$f" ]; then v=$(sed -n "s/^$1=//p" "$f" | tail -1); fi
  printf '%s' "$v"
}

# uitest_machine_gate <udid> <what>: returns once the machine is calm; exits 6 after the wait.
uitest_machine_gate() {
  local udid=$1 what=$2 gate lane_udid out end said= rc
  gate=$(uitest_gate_env WALNUT_MACHINE_GATE)
  if [ -z "$gate" ]; then
    local q; q=$(uitest_gate_env WALNUT_SIM_QUEUE_SCRIPT)
    [ -z "$q" ] || gate="$(dirname "$q")/machine-gate.sh"
  fi
  [ -n "$gate" ] && [ -f "$gate" ] || return 0
  lane_udid=$(uitest_gate_env WALNUT_MACHINE_GATE_UDID)
  if [ "${SIM_LANE:-}" != b ] && { [ -z "$lane_udid" ] || [ "$(printf '%s' "$udid" | tr a-f A-F)" != "$(printf '%s' "$lane_udid" | tr a-f A-F)" ]; }; then
    return 0
  fi
  end=$(( $(date +%s) + ${WALNUT_UITEST_GATE_WAIT:-600} ))
  while :; do
    rc=0; out=$(bash "$gate" --exclude "$udid" 2>&1) || rc=$?
    [ "$rc" = 0 ] && break
    if [ "$rc" = 5 ]; then
      printf '\n!! %s\n' "the lane's daily budget on this machine is spent: $what does not run today (${out#WAIT }); give the simulator back" >&2
      exit 6
    fi
    if [ "$(date +%s)" -ge "$end" ]; then
      printf '\n!! %s\n' "the machine stayed busy for ${WALNUT_UITEST_GATE_WAIT:-600}s before $what (${out#WAIT }); give the simulator back and queue again" >&2
      exit 6
    fi
    [ -n "$said" ] || { printf '==> waiting for a calm machine before %s: %s\n' "$what" "${out#WAIT }"; said=1; }
    sleep "${WALNUT_UITEST_GATE_POLL:-30}"
  done
  [ -z "$said" ] || printf '==> %s goes on: %s\n' "$what" "$out"
  return 0
}

# uitest_fresh_sim_settle <udid>: on a GitHub runner, wait until the simulator's first-boot work is over.
# A runner boots a simulator nothing ran on before, and `bootstatus -b` returns while its services
# still build their caches. A test started then shares three cores with them: on 2026-12-26 (run
# 51964015510, UI shard 7) the shard's first test ran 27 s after that boot, the app's main thread
# hung 10 s in the font parser, then held a 2.5 s long press until its end was 9.7 s late, so the
# press was a tap. The wait ends once two reads in a row find half of the CPU idle; when it runs out the
# tests start as before. Each read prints the busiest processes, so a slow start says what held it.
# The simulator's push service (apsd) is stopped first: it stayed among the busiest processes for as long
# as we looked (2026-12-27, run 52034450984, UI shard 3: 0% idle after 4 min, apsd 30%, the log service
# diagnosticd 43% and 27%). No UI test gets a real push. A runner where it cannot be stopped is as slow
# as before.
# Knobs: WALNUT_UITEST_SETTLE_WAIT (seconds, default 240), WALNUT_UITEST_SETTLE_POLL (default 10).
uitest_fresh_sim_settle() {
  [ "${GITHUB_ACTIONS:-}" = true ] || return 0
  if xcrun simctl spawn "$1" launchctl bootout system/com.apple.apsd; then printf '==> the simulator'"'"'s push service is stopped\n'
  else printf '==> the simulator'"'"'s push service could not be stopped\n'; fi
  local start end now out idle busy calm=0
  start=$(date +%s); end=$(( start + ${WALNUT_UITEST_SETTLE_WAIT:-240} ))
  while :; do
    # The second sample: the first counts since boot.
    out=$(top -l 2 -s 3 -n 5 -o cpu -stats cpu,command 2>/dev/null | awk '/^Processes:/{n++} n==2')
    idle=$(printf '%s\n' "$out" | sed -n 's/^CPU usage:.* \([0-9]*\)[.0-9]*% idle.*/\1/p')
    busy=$(printf '%s\n' "$out" | awk 'f && NF>1 {c=$1; $1=""; printf "%s%s %s%%", (n++ ? "," : ""), $0, c} /^%CPU/{f=1}')
    now=$(date +%s)
    [ -n "$idle" ] || { printf '==> the CPU could not be read: the tests start now\n'; return 0; }
    printf '==> simulator settling, %ss: %s%% idle;%s\n' "$(( now - start ))" "$idle" "$busy"
    if [ "$idle" -ge 50 ]; then calm=$(( calm + 1 )); else calm=0; fi
    [ "$calm" -lt 2 ] || { printf '==> the simulator settled after %ss\n' "$(( now - start ))"; return 0; }
    [ "$now" -lt "$end" ] || { printf '==> still busy after %ss: the tests start now\n' "$(( now - start ))"; return 0; }
    sleep "${WALNUT_UITEST_SETTLE_POLL:-10}"
  done
}
