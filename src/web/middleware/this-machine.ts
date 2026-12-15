/**
 * Who a request comes from, for a key that only this machine may press: a caller on this machine (the person or a
 * session it runs), or the person alone. Read from the request's headers and socket only (request-origin.ts), so the
 * server's routes (expose.ts re-exports these) and the handed-over standby's bare listener (handed-over.ts) use one rule.
 */
import type { IncomingHttpHeaders } from 'node:http'
import { isFollower } from '../../core/server-role.js'
import { isLocalOrigin } from '../../lib/caller-origin.js'
import { requestOrigin } from './request-origin.js'
import { CALLER_KIND_HEADER } from '../../lib/cli-sender.js'
import { ambientAutomatedClient } from '../../core/sessions/automated-client.js'
import { isPersonCaller } from '../routes/person-caller.js'

interface CallerLike {
  socket?: { remoteAddress?: string; localPort?: number }
  headers: IncomingHttpHeaders
}

/**
 * A caller on this machine, the person or a session it runs: for a button that changes no setting and grants nothing,
 * only redoes what the person chose (a Retry). A paired device, a session on another host and a replica stay out.
 */
export function isOnThisMachine(req: CallerLike): boolean {
  if (isFollower()) return false
  return isLocalOrigin(requestOrigin(req))
}

/**
 * The person at this machine, not a paired device and not a session acting for one: on this machine and the
 * person by the one rule (routes/person-caller.ts isPersonCaller: no session, no caller mark, no browser under
 * automation, and a proof of his own client), so a session's bare `curl localhost` is not him (2026-12-15: this
 * read only the session header, and a bare local call passed every gate built on it).
 */
export function isPersonAtThisMachine(req: CallerLike): boolean {
  return isOnThisMachine(req) && isPersonCaller(req)
}

/**
 * The person at another machine of the leader set, through that machine's console (the old leader's window after a
 * switch, docs/reference/leader-switch-console.md): the request authenticated as a device the handover minted as that
 * machine's console (DeviceRecord.console, set only by leader/switch/console-credential.ts; auth.ts carries it as
 * `deviceConsole`), of a machine in `leader_switch.machines` other than this server's own, with no session and no
 * automation mark. The console's door attaches that device only to a request its own machine's leader trusted as local
 * (a loopback caller, no foreign Origin), so this is the trust that machine gave its own window, no wider. A device
 * merely named `console-...` never counts. Only with the experiment switchable_leader on, and never on a follower.
 */
export async function isPersonAtLeaderConsole(req: CallerLike): Promise<boolean> {
  if (req.headers['x-walnut-caller-sid'] || req.headers[CALLER_KIND_HEADER] || ambientAutomatedClient() || isFollower()) return false
  const r = req as CallerLike & { deviceName?: unknown; deviceConsole?: unknown }
  const machine = r.deviceConsole
  if (typeof machine !== 'string' || !machine || typeof r.deviceName !== 'string') return false
  const [{ getConfig }, { experimentalEnabled }, { consoleDeviceName }, { permitHolderId }] = await Promise.all([
    import('../../core/config-manager.js'), import('../../core/experimental.js'), import('../../core/leader/switch/console-credential.js'),
    import('../../core/machine-id.js'),
  ])
  if (r.deviceName !== consoleDeviceName(machine)) return false
  // This server's own machine needs no console: its window is local here.
  if (machine === permitHolderId()) return false
  const config = await getConfig()
  if (!experimentalEnabled(config.experimental, 'switchable_leader')) return false
  const machines = (config as { leader_switch?: { machines?: unknown } }).leader_switch?.machines
  return Array.isArray(machines) && machines.some((m) => !!m && (m as { id?: unknown }).id === machine)
}

/** The person at a machine of the leader set: at this one, or at another through its console (isPersonAtLeaderConsole). */
export async function isPersonAtLeaderMachine(req: CallerLike): Promise<boolean> {
  return isPersonAtThisMachine(req) || await isPersonAtLeaderConsole(req)
}

/** A caller on this machine (the person or a session), or the person at another machine of the leader set through its console. */
export async function isOnLeaderMachine(req: CallerLike): Promise<boolean> {
  return isOnThisMachine(req) || await isPersonAtLeaderConsole(req)
}
