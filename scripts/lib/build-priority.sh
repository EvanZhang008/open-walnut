# shellcheck shell=bash
# The priority a deploy's build runs at, below the production server it shares the machine with.
# Source it, then call walnut_build_low <nice>: it sets the array BUILD_LOW, the words a build child
# runs behind ("${BUILD_LOW[@]}" <command> ...). Used by scripts/dev-prod.sh and scripts/deploy-web.sh.
#
# On macOS the build runs under the utility QoS clamp (taskpolicy -c utility, inherited by every
# process it starts) as well as nice: nice alone does not lower a macOS process's scheduling
# priority (measured 2026-12-04: a shell under nice 10 still ran at priority 31, the production
# server's own Interactive band; under the clamp, 20). While a deploy built, the server's sqlite
# transactions took 355 to 470 ms of wall time for 2 ms of CPU and its routes timed out (12-01 to
# 12-04: 36 of 40 hub_timeouts not near a sleep fell inside a build, which is 28% of the awake time).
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
