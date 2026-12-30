/**
 * With the experiment `new_hosts_keep_no_notes` on, a host added from now on keeps no copy of the user's
 * data unless the person turns it on: no notes and no pictures in them (Settings > Remote Hosts,
 * "Notes"), and no Walnut of its own there, which would hold a copy of the tasks, conversations, inbox
 * and search index (`hosts.<name>.server.enabled`, "Run Walnut on"). Memory and skills are copied as
 * before: a session needs the user's rules. A session there asks the leader for the rest; notes it asks of
 * the cloud companion while the leader is away (providers/follower-gateway-core.ts askElsewhere).
 *
 * The rule is read, never a matter of who made the row: `settleNewHosts` (at start, and at each config
 * change) records the ADDRESSES of the hosts there when the experiment came on (`hosts_found.kept_as_before`).
 * A machine none of whose rows is at one of them is new, and what its rows leave unsaid is off
 * (`newHostUnsaid`): written by hand, joined with a link, or with no row at all. An address, not a name: a
 * rename or a second alias is the same machine, and another machine under a known name is not. So a host
 * whose address changes counts as new: its copy is taken again only when the person says so.
 *
 * Only the notes choice is also written on the row, so Settings shows it: by every place that makes a row
 * (config-manager.ts updateConfig, found-hosts-store.ts answerFoundHost, net/net-rows.ts), and by the settle
 * for any other. "Run Walnut on" shows what is in force and stays the person's own word (follower-default.ts).
 * With the experiment off nothing here applies, and the list goes.
 */
import { experimentalEnabled, type ExperimentalFlags } from '../experimental.js'
import type { Config } from '../types.js'
import { log } from '../../logging/index.js'
import { normalizeHostKey } from '../host-key.js'
import { foundHostUnadopted, foundHostWaits, sameAddress } from './found-hosts.js'
import { rowsOfOneMachine, type TwinRows } from './daemon-twins.js'

type Row = Record<string, unknown>
type RuleConfig = Pick<Config, 'experimental' | 'hosts_found' | 'hosts'>
const LOCAL = normalizeHostKey(undefined)
const on = (flags: unknown): boolean => experimentalEnabled(flags as ExperimentalFlags | undefined, 'new_hosts_keep_no_notes')
const isRow = (v: unknown): v is Row => typeof v === 'object' && v !== null && !Array.isArray(v)
/** What a row says of one choice; anything but a boolean (`notes:`, `notes: no`) says nothing. */
const said = (row: unknown, of: 'notes' | 'server'): boolean | undefined => {
  const part = isRow(row) ? (of === 'notes' ? row.keep : row.server) : undefined
  const v = isRow(part) ? (of === 'notes' ? part.notes : part.enabled) : undefined
  return typeof v === 'boolean' ? v : undefined
}

/** A new host's row, set to keep no notes when it says nothing of them. */
export function newHostRow<T extends object>(row: T, flags: unknown): T {
  if (!on(flags) || said(row, 'notes') !== undefined) return row
  const keep = (row as { keep?: unknown }).keep
  return { ...row, keep: { ...(isRow(keep) ? keep : {}), notes: false } }
}

const listOf = (found: unknown): Row[] | null => {
  const at = isRow(found) ? found.kept_as_before : undefined
  return Array.isArray(at) ? at.filter(isRow) : null
}

/** Where a row connects, as the list keeps it. */
export function addressOf(row: Row): Row {
  return Object.fromEntries(['hostname', 'port', 'user', 'endpoint'].flatMap((k) => (row[k] === undefined || row[k] === null ? [] : [[k, row[k]]])))
}

/**
 * What the machine `alias` names has of `of`, where the row it goes by says nothing: what another row of
 * the same machine says, else off for a new machine, else undefined (the default of a host from before).
 * Undefined too while the experiment is off. This machine is no host.
 */
export function newHostUnsaid(config: RuleConfig, alias: string, of: 'notes' | 'server'): boolean | undefined {
  if (normalizeHostKey(alias) === LOCAL || !on(config.experimental)) return undefined
  const before = listOf(config.hosts_found)
  if (!before) return undefined
  const rows = (config.hosts ?? {}) as TwinRows
  const machine = rowsOfOneMachine(alias, rows).map((a) => (Object.hasOwn(rows, a) ? rows[a] : undefined))
  for (const row of machine) {
    const v = said(row, of)
    if (v !== undefined) return v
  }
  return machine.some((row) => before.some((at) => sameAddress(at, row))) ? undefined : false
}

/**
 * `doc` with the rule settled: the list made (of `hosts`, every host now) or taken away with the
 * experiment, and the notes choice written on each new host's row that lacks it. Mutates; whether it changed.
 */
export function settleNewHostRows(doc: Row, hosts: Record<string, unknown>): boolean {
  const found = isRow(doc.hosts_found) ? doc.hosts_found : {}
  const before = listOf(found)
  if (!on(doc.experimental)) {
    if (!before) return false
    const { kept_as_before: _gone, ...rest } = found
    if (Object.keys(rest).length) doc.hosts_found = rest
    else delete doc.hosts_found
    return true
  }
  if (!before) {
    // A found host that still waits for its yes never held a copy.
    const known = Object.values(hosts).filter((r): r is Row => isRow(r) && !r.cloud_box && !!r.hostname && !foundHostWaits(r))
    doc.hosts_found = { ...found, kept_as_before: known.map(addressOf) }
    return true
  }
  const rows = isRow(doc.hosts) ? doc.hosts : {}
  let out: Row | null = null
  for (const [alias, row] of Object.entries(rows)) {
    if (!isRow(row) || !row.hostname || foundHostUnadopted(row) || said(row, 'notes') !== undefined) continue
    const notes = newHostUnsaid(doc as RuleConfig, alias, 'notes')
    if (notes === undefined) continue
    out ??= { ...rows }
    out[alias] = { ...row, keep: { ...(isRow(row.keep) ? row.keep : {}), notes } }
  }
  if (out) doc.hosts = out
  return out !== null
}

/** The settle as the server runs it: at start before anything dials a host, and at each config change. */
export async function settleNewHosts(): Promise<boolean> {
  const { getConfig, migrateStoredConfig } = await import('../config-manager.js')
  const config = await getConfig()
  const wanted = on(config.experimental)
  if (!wanted && !listOf(config.hosts_found)) return false
  let changed = false
  await migrateStoredConfig((doc) => (changed = settleNewHostRows(doc, config.hosts ?? {})))
  if (changed) log.session.info('hosts: the copy rule of new machines settled', { on: wanted })
  return changed
}

/**
 * `hosts` with every host `before` did not hold set to keep no notes, when its row says nothing of
 * them. A row that names the address of one `before` held is that machine under a new name (a rename, a
 * second alias), not a new one: it keeps what that row says, on when it says nothing. A rename also takes
 * along the person's word on the Walnut there, which the editor that renames does not send.
 */
export function newHostsKeepNoNotes(hosts: Record<string, unknown>, before: Record<string, unknown> | undefined, flags: unknown): Record<string, unknown> {
  if (!on(flags)) return hosts
  const was = before ?? {}
  let out: Record<string, unknown> | null = null
  for (const [alias, row] of Object.entries(hosts)) {
    // A row with no address connects to nothing: not a host yet.
    if (Object.hasOwn(was, alias) || !isRow(row) || !row.hostname) continue
    const old = Object.entries(was).find((e): e is [string, Row] => isRow(e[1]) && sameAddress(e[1], row))
    const next = old ? renamedRow(row, old[1], !Object.hasOwn(hosts, old[0])) : newHostRow(row, flags)
    if (next === row) continue
    out ??= { ...hosts }
    out[alias] = next
  }
  return out ?? hosts
}

function renamedRow(row: Row, old: Row, oldGone: boolean): Row {
  const keep = old.keep !== undefined && row.keep === undefined
  const server = oldGone && old.server !== undefined && row.server === undefined
  return keep || server ? { ...row, ...(keep ? { keep: old.keep } : {}), ...(server ? { server: old.server } : {}) } : row
}
