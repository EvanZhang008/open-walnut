/**
 * Will the new leader reach the old machine as a host after a switch? Said at the preflight, before
 * anything is handed over: the old leader's begin answers it (routes/leader-switch.ts), and the source
 * job prints it and keeps it in its handover line (source-job.ts).
 *
 * machine-facts.ts gives the old machine a door row when it is on no host network and the config has
 * no row of the person's own for it, and its host service dials the new leader's door only when the
 * new leader opens one (host-follow.ts newLeaderOpensItsDoor), decided once, at the handover. A door
 * row with no door to dial is a host nothing reaches, and stays one: nothing later tells its service to
 * dial (it keeps no config copy, and a restart reads the same settings). It is still not told to dial a
 * door that is closed now (it would send the credential every minute to a door that lets nobody in), so
 * the switch says it in plain words instead, with what to do: open the door first, or afterwards give
 * the new leader a row it can dial for that machine.
 */
import { reachedOnlyThroughDoor } from '../../hosts/host-transports.js'
import { clause } from '../../../utils/format.js'
import type { LeaderSwitchSettings } from './settings.js'

/** This machine's own host-network id while the network is on (net-mac.ts netState), else null. */
export async function ownNetEndpoint(): Promise<string | null> {
  try {
    const s = (await import('../../net/net-mac.js')).netState()
    return s.enabled && s.macId ? s.macId : null
  } catch { return null }
}

export interface OldMachineReach {
  /** The old machine's host key (the new leader's row for it). */
  hostKey: string
  /** The new leader's machine id. */
  to: string
  /** The old machine's host-network id, when it is on one: it then gets a network row the new leader dials. */
  netId: string | null
  /** The config's row under hostKey, when it has one (a row of the person's own is kept as it is). */
  row: unknown
  /** Will its host service dial the new leader's door (host-follow.ts newLeaderOpensItsDoor, the handover's own decision)? */
  dialsDoor: boolean
  /** Does the new leader name doors (leader_switch.machines[to].doors)? Says why it will not dial. */
  doors: boolean
}

/** The line the preflight says when the old machine becomes a host nothing reaches, else null. */
export function oldMachineReachLine(o: OldMachineReach): string | null {
  if (o.netId) return null
  if (o.row && typeof o.row === 'object' && !reachedOnlyThroughDoor(o.row as { transport?: unknown; hostname?: unknown })) return null
  if (o.dialsDoor) return null
  const why = !o.doors
    ? `leader_switch.machines names no doors for ${o.to}`
    : `${o.to} keeps its door closed while no host runs sessions ("Each computer runs its own sessions" is off, and no host turns it on)`
  // What happens later is said too (old-machine-door.test.ts proves it): the word to dial is given once, at the handover.
  return `the old machine becomes a host Walnut cannot reach: ${o.to} would reach ${o.hostKey} only through its door (it is on no host network), and its host service will not dial one, since ${clause(why)}. `
    + `It does not connect later by itself, not when the door opens and not when its service starts again: open the door before the switch, `
    + `or afterwards replace ${o.hostKey}'s door row on Remote Hosts with one ${o.to} can dial (SSH or the host network)`
}

/** oldMachineReachLine for a switch from `machine` to `to` over a link of `peerKind`, read on this server now. */
export async function oldMachineReachNow(o: { settings: LeaderSwitchSettings; machine: string; to: string; peerKind: string }): Promise<string | null> {
  const self = o.settings.machines.find((m) => m.id === o.machine)
  const target = o.settings.machines.find((m) => m.id === o.to)
  // Only over a daemon link with a host key does the old machine become one of the new leader's hosts (the ticket's reverseStandbyHost).
  if (o.peerKind !== 'daemon' || !self?.hostKey) return null
  const [{ getConfig }, { newLeaderOpensItsDoor }] = await Promise.all([import('../../config-manager.js'), import('./host-follow.js')])
  const hosts = (await getConfig().catch(() => null))?.hosts
  return oldMachineReachLine({
    hostKey: self.hostKey, to: o.to, netId: await ownNetEndpoint(),
    row: hosts && Object.hasOwn(hosts, self.hostKey) ? hosts[self.hostKey] : undefined,
    dialsDoor: await newLeaderOpensItsDoor(target?.doors), doors: !!target?.doors?.length,
  })
}
