/**
 * The count of trigger checks that failed because their host could run no command at all (fault
 * host_shell, providers/trigger-check-core.ts hostShellFailure), for the health monitor's "A host
 * cannot run commands" alarm. Such a failure tells none of the triggers' tasks for its first 6 hours
 * (trigger-apply.ts MACHINE_FAULT_QUIET_MAX_MS), so this alarm is who hears of the broken host, once for
 * the host (2026-12-22: 22 triggers failed on one).
 */
import { count } from '../observability/metrics.js'

export const HOST_SHELL_BROKEN_METRIC = 'host.shell_broken'

export function countHostShellBroken(host: string): void {
  count(HOST_SHELL_BROKEN_METRIC, 1, { host })
}
