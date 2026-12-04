/**
 * GET /api/config `serverMachine`: the name of the machine this server runs on, for a window that is not on it, after
 * a leader switch left this machine a host row in the config (core/leader/switch/own-host-row.ts ownMachineLabelOf).
 * The window then names `__local__` by it instead of "This Mac" or "This computer" (web/src/utils/host-display-label.ts).
 * A follower (the companion, a host replica) gives the leader's name its config copy carries (`leader_name`, made by
 * the leader, replication/config-allowlist.ts), never one of its own: its `__local__` is the leader's machine.
 * Absent with the experiment off, with no such row (the Mac leading as always), and for a window on this machine:
 * their answer is unchanged.
 */
import type { OwnRowConfig } from '../core/leader/switch/own-host-row.js'
import { experimentalEnabled, type ExperimentalFlags } from '../core/experimental.js'
import { isFollower } from '../core/server-role.js'
import { isOnThisMachine } from './middleware/this-machine.js'

export async function serverMachineFact(req: Parameters<typeof isOnThisMachine>[0], config: OwnRowConfig & { leader_name?: unknown }): Promise<{ serverMachine?: string }> {
  if (isFollower()) return typeof config.leader_name === 'string' && config.leader_name.trim() ? { serverMachine: config.leader_name.trim() } : {}
  // The switch's code is reached only with its experiment on (tests/core/leader/switch/flag-off-imports.test.ts).
  if (!experimentalEnabled(config.experimental as ExperimentalFlags | undefined, 'switchable_leader') || isOnThisMachine(req)) return {}
  const { ownMachineLabelOf } = await import('../core/leader/switch/own-host-row.js')
  const name = ownMachineLabelOf(config)
  return name ? { serverMachine: name } : {}
}
