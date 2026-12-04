/**
 * Which host rows are this machine: the one rule, for every part that asks.
 *
 * After a leader switch the new leader runs on a copy of the old leader's config, where its own machine is a host row:
 * `hosts.<its host_key>` (else `hosts.<its id>`), the row the next switch back needs (final-stop.ts beginRefusal: the
 * new leader reaches the old machine's daemon by it). Such a row is this machine, never a remote host: Settings >
 * Remote Hosts folds it into This Mac (GET /api/leader-hosts `here.host`, web/.../leader/own-host-fold.ts) and the
 * hosts-write guard keeps it (web/routes/switch-host-guard.ts); a part that dials hosts asks `isOwnHostRow` before it
 * dials one.
 *
 * A row is this machine when `leader_switch.machines` names this machine (its id, `permitHolderId()`) with the row's
 * key as its host_key or its id. With the experiment switchable_leader off no row is, unless the caller asks
 * `withFlagOff` (a leader_switch section left in a config whose flag was turned off still names this machine).
 */
import { experimentalEnabled, type ExperimentalFlags } from '../../experimental.js'
import { permitHolderId } from '../../machine-id.js'
import { machineRowsOf, type MachineRow } from './machine-rows.js'

/** What the rule reads of the switch's settings: the machines' ids and host_keys (a full LeaderSwitchSettings is one). */
export interface MachineRows { machines: readonly MachineRow[] }

/** Every key of `hosts` that names `machine`: its host_key first, then its id. */
export function ownHostRows(settings: MachineRows | null, machine: string | null, hosts: Record<string, unknown> | undefined): string[] {
  const m = machine ? settings?.machines.find((x) => x.id === machine) : undefined
  if (!m) return []
  return [...new Set([m.hostKey, m.id])].filter((h): h is string => !!h && !!hosts?.[h])
}

/** This machine's own host row, the one the page folds and the guard keeps: its host_key's, else its id's; or null. */
export function ownHostRow(settings: MachineRows | null, machine: string | null, hosts: Record<string, unknown> | undefined): string | null {
  return ownHostRows(settings, machine, hosts)[0] ?? null
}

/** A host row's machine: a machine whose id or host_key is that alias (the beginRefusal rule, final-stop.ts). */
export function machineOfHost(settings: MachineRows | null, alias: string): string | undefined {
  return settings?.machines.find((m) => m.id === alias || m.hostKey === alias)?.id
}

/** A config already read (getConfig(), a raw config.yaml): only the parts this rule reads. */
export interface OwnRowConfig { experimental?: unknown; leader_switch?: unknown; hosts?: Record<string, unknown> | null }

/** The rows of `config.hosts` that are this machine. No file is read but the machine id (`machine` gives it instead). */
export function ownHostRowsOf(config: OwnRowConfig, o: { machine?: string | null; withFlagOff?: boolean } = {}): string[] {
  if (!o.withFlagOff && !experimentalEnabled(config.experimental as ExperimentalFlags | undefined, 'switchable_leader')) return []
  const machine = o.machine === undefined ? permitHolderId() : o.machine
  // The machines alone (machine-rows.ts), not the whole section: one wrong witness must not hide this machine's own row.
  return ownHostRows({ machines: machineRowsOf(config.leader_switch) }, machine, config.hosts ?? undefined)
}

/** Whether host row `alias` is this machine (ownHostRowsOf): not a remote host to dial. */
export function isOwnHostRow(config: OwnRowConfig, alias: string, o: { machine?: string | null; withFlagOff?: boolean } = {}): boolean {
  return ownHostRowsOf(config, o).includes(alias)
}

/** The longest name a window is given: a label is free text, and the name rides every config answer and copy. */
export const OWN_MACHINE_NAME_MAX = 60

/** A machine id (machine-id.ts: 32 hex characters) names no machine a person knows. */
const MACHINE_ID_KEY = /^[0-9a-f]{32}$/i

/**
 * This machine's name as the leader set's config knows it, for a window that is not on it: its own host row's label,
 * else that row's key, else (a key that is a machine id) its hostname's first part (an IP address whole); null when
 * no row is this machine (the experiment off, or no row names it) or nothing names it. At most OWN_MACHINE_NAME_MAX
 * characters. The one source of that name: GET /api/config `serverMachine` (web/server-machine.ts), GET
 * /api/leader-hosts `here.label` and a replica's `leader_name` (replication/config-allowlist.ts) all read it.
 */
export function ownMachineLabelOf(config: OwnRowConfig, o: { machine?: string | null } = {}): string | null {
  const key = ownHostRowsOf(config, o)[0]
  if (!key) return null
  const row = config.hosts?.[key] as { label?: unknown; hostname?: unknown } | undefined
  const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null)
  const host = text(row?.hostname)
  const fromHost = host && (/^[\d.]+$/.test(host) || host.includes(':') ? host : host.split('.')[0])
  const name = text(row?.label) ?? (MACHINE_ID_KEY.test(key) ? fromHost || null : key)
  return name ? name.slice(0, OWN_MACHINE_NAME_MAX).trimEnd() : null
}
