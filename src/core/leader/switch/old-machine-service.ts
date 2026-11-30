/**
 * Before a switch starts: would the new leader turn off the host service its handover leaves on this machine?
 * The switch's preflight asks it (the old leader's begin, web/routes/leader-switch.ts, through handover-host-steps.ts
 * beforeHandoverRefusal), beside host-follow-ready.ts, so the switch is refused before anything changes.
 *
 * The handover sets this machine up as the new leader's host: its own daemon runs this Walnut's host service under the
 * new leader's data dir (host-follow.ts configureOldMachineHostService). The new leader's host-server manager manages
 * that home there, from the row its config holds for this machine (this config as the switch copies it, the row
 * machine-facts.ts keeps: the one for this machine's network id, else the one under its host key). A row whose server
 * that manager reads as off (the person's `server.enabled: false`, or the host turned off) has it stop that service
 * seconds after the commit (host-server/manager.ts offNow), its leader relay socket with it: no switch could start from
 * this machine again (only from the new leader) and its sessions never reach the new leader. The row is the person's
 * own setting, so the switch does not change it: it says so, and how to turn the service on.
 *
 * No row (the switch writes one, on by default), a row on, or an older config with no `server` field: no refusal.
 */
import { clause } from '../../../utils/format.js'
import { withCapability } from '../../host-server/replica-run.js'

export interface OldMachineService {
  /** This machine, as leader_switch.machines names it. */
  machine: string
  /** The machine the lead goes to. */
  to: string
  /** The row the new leader will hold for this machine, by its key (null: none, the switch writes one). */
  rowKey: string | null
  /** That row, as the config holds it. */
  row: unknown
  /** Does the new leader's manager read that row's server as on (host-server/index.ts hostServerSettingsOf)? */
  serverOn: boolean
}

/** Why the switch is refused (this machine would be left with its Walnut service turned off), else null. */
export function oldMachineServiceLine(o: OldMachineService): string | null {
  if (o.rowKey === null || o.serverOn) return null
  const row = (o.row && typeof o.row === 'object' ? o.row : {}) as { enabled?: unknown; server?: { enabled?: unknown } | null }
  // The person's own switch first (the row's Walnut service), then the host itself turned off; else the row is off by
  // default (a found host still waiting for a yes).
  const [what, fix] = row.server?.enabled === false
    ? [`turns its Walnut service off (hosts.${o.rowKey}.server.enabled: false)`, `turn on its Walnut service in Settings > Remote Hosts, the ${o.rowKey} row`]
    : row.enabled === false
      ? [`turns the host off (hosts.${o.rowKey}.enabled: false)`, `turn the ${o.rowKey} host on in Settings > Remote Hosts`]
      : ['runs no Walnut service there by default', `turn on its Walnut service in Settings > Remote Hosts, the ${o.rowKey} row`]
  const why = `${o.to}'s row for it, ${o.rowKey}, ${what}, and ${o.to} would stop the host service this switch leaves there seconds after the commit`
  return `${o.machine} would be left with its Walnut service turned off under ${o.to}: ${clause(why)}. `
    + `So ${o.machine} could not switch back from there or reach its sessions, and the switch leaves the row as it is: ${fix} before you switch`
}

/** oldMachineServiceLine for a switch from `machine` (its host key `hostKey`) to `to`, read on this server now. */
export async function oldMachineServiceNow(o: { machine: string; hostKey: string; to: string }): Promise<string | null> {
  const [{ getConfig }, { oldMachineRow }, { hostServerSettingsOf }, { ownNetEndpoint }] = await Promise.all([
    import('../../config-manager.js'), import('./machine-facts.js'), import('../../host-server/index.js'), import('./old-machine-reach.js'),
  ])
  const config = await getConfig()
  const hosts = (config.hosts ?? {}) as Record<string, unknown>
  const found = oldMachineRow(hosts, o.hostKey, await ownNetEndpoint())
  const rowKey = found?.key ?? null
  return oldMachineServiceLine({
    machine: o.machine, to: o.to, rowKey, row: rowKey ? hosts[rowKey] : undefined,
    // The tunnel provider not registered yet: the manager leaves such a host as it is, so it stops nothing.
    serverOn: !rowKey || (() => { const s = hostServerSettingsOf(rowKey, config); return !s || s.enabled || !!s.keepAsConfigured })(),
  })
}

/**
 * The env of the host service a switch leaves on this machine (host-follow.ts oldMachineHostServiceSpec), with this
 * machine's witness door kept (capability witness-door, capabilities/witness-door.ts). After the switch the old
 * leader's console takes this server's port from the standby (leader-switch-console.md), and with it the witness door
 * that port served: the service opens the same door, over the same witness root (machine-id.ts witnessRoot, beside
 * WALNUT_MACHINE_ID_FILE when this server's env sets it). This server without the door: the env as it is.
 */
export function withMachineWitnessDoor(env: Record<string, string>, o: { door: boolean; idFile?: string }): Record<string, string> {
  if (!o.door) return env
  return { ...withCapability(env, 'witness-door'), ...(o.idFile ? { WALNUT_MACHINE_ID_FILE: o.idFile } : {}) }
}
