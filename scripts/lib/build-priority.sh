# shellcheck shell=bash
# The priority a deploy's build runs at, below the production server it shares the machine with.
# Source it, then call walnut_build_low <nice>: it sets the array BUILD_LOW, the words a build child
# runs behind ("${BUILD_LOW[@]}" <command> ...). Used by scripts/dev-prod.sh and scripts/deploy-web.sh.
#
# On macOS the build runs under the utility QoS clamp (taskpolicy -c utility, inherited by every
# process it starts) as well as nice: nice alone does not lower a macOS process's scheduling
# priority (measured 2026-12-04: a shell under nice 10 started from a terminal or an agent's shell
# still ran at priority 31, the production server's own Interactive band; under the clamp, 20).
# A deploy the queue runs is already in launchd's utility band (its runner and builds measured at
# priority 20 the same day), so the clamp changes only a deploy started by hand; it keeps both at
# the same priority. The routes that timed out during queued builds (12-01 to 12-04: 36 of 40
# awake hub_timeouts) were starved by something other than the build's priority: ledger O26.
# WALNUT_BUILD_QOS picks the clamp (utility, background, maintenance) or none; elsewhere only nice
# applies. Guard: tests/scripts/dev-prod-build-priority.test.ts.
walnut_build_low() {
  local qos="${WALNUT_BUILD_QOS:-utility}"
  case "$qos" in
    utility|background|maintenance|none) ;;
    *) echo "WALNUT_BUILD_QOS must be utility, background, maintenance or none, got '$qos'" >&2; return 1 ;;
  esac
  BUILD_LOW=(nice -n "$1")
  if [[ "$(uname -s)" == Darwin && "$qos" != none && -x /usr/sbin/taskpolicy ]]; then
    BUILD_LOW=(/usr/sbin/taskpolicy -c "$qos" nice -n "$1")
  fi
}
