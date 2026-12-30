/**
 * With the experiment `new_hosts_keep_no_notes` on, a host added from now on keeps no copy of the user's
 * data unless the person turns it on: no notes and no pictures in them (Settings > Remote Hosts,
 * "Notes"), and no Walnut of its own there, which would hold a copy of the tasks, conversations, inbox
 * and search index (`hosts.<name>.server.enabled`, "Run Walnut on"). Memory and skills are copied as
 * before: a session needs the user's rules. A session there asks the leader for the rest; notes it asks of
 * the cloud companion while the leader is away (providers/follower-gateway-core.ts askElsewhere).
 *
 * The choice is written on the row when the row is made. Every place that makes a host row calls this: a
 * settings write (config-manager.ts updateConfig), the yes that connects a host found in ~/.ssh/config
 * (found-hosts-store.ts answerFoundHost), a machine that joined with a link (net/net-rows.ts).
 *
 * A row that says nothing is never read as "copy everything" because a place forgot to call this, or
 * because someone wrote the row by hand: `settleNewHosts` (at start, and at each config change) records the names
 * that were there when the experiment was turned on (`hosts_found.kept_as_before`); those keep what they
 * had. Any other row that says nothing keeps nothing at once (`unsaidKeepsNothing`), and has it written.
 * With the experiment off nothing here applies, and the list goes.
 *
 * A machine joined with a link that turns out to be a host already here goes by the row the person uses
 * (daemon-twins.ts daemonKeeperAlias), whose settings then count.
 */
import { experimentalEnabled, type ExperimentalFlags } from '../experimental.js'
import type { Config } from '../types.js'
import { log } from '../../logging/index.js'
import { normalizeHostKey } from '../host-key.js'
import { foundHostUnadopted, sameAddress } from './found-hosts.js'

type Row = Record<string, unknown>
const LOCAL = normalizeHostKey(undefined)
const on = (flags: unknown): boolean => experimentalEnabled(flags as ExperimentalFlags | undefined, 'new_hosts_keep_no_notes')
const isRow = (v: unknown): v is Row => typeof v === 'object' && v !== null && !Array.isArray(v)

/** A new host's row, set to keep no notes and to run no Walnut of its own, where it says nothing of them. */
export function newHostRow<T extends object>(row: T, flags: unknown): T {
  if (!on(flags)) return row
  const { keep, server } = row as { keep?: unknown; server?: unknown }
  const said = isRow(keep) ? keep : {}
  const own = isRow(server) ? server : {}
  if (said.notes !== undefined && own.enabled !== undefined) return row
  return {
    ...row,
    ...(own.enabled === undefined ? { server: { ...own, enabled: false } } : {}),
    ...(said.notes === undefined ? { keep: { ...said, notes: false } } : {}),
  }
}

const listOf = (found: unknown): string[] | null => {
  const names = isRow(found) ? found.kept_as_before : undefined
  return Array.isArray(names) ? names.filter((n): n is string => typeof n === 'string') : null
}

/**
 * A row of this name that says nothing keeps no copy: the experiment is on and the name is not one that
 * was there when it was turned on (a name with no row at all included). This machine is no host.
 */
export function unsaidKeepsNothing(config: Pick<Config, 'experimental' | 'hosts_found'>, alias: string): boolean {
  if (normalizeHostKey(alias) === LOCAL || !on(config.experimental)) return false
  const before = listOf(config.hosts_found)
  return before !== null && !before.includes(alias)
}

/**
 * `doc` with the rule settled: the list made (of `names`, every host now) or taken away with the
 * experiment, and each host row made since that says nothing given its choice. Mutates; whether it changed.
 */
export function settleNewHostRows(doc: Record<string, unknown>, names: readonly string[]): boolean {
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
    doc.hosts_found = { ...found, kept_as_before: [...names] }
    return true
  }
  const rows = isRow(doc.hosts) ? doc.hosts : {}
  let out: Record<string, unknown> | null = null
  for (const [alias, row] of Object.entries(rows)) {
    // A found host that waits for its yes connects to nothing; the yes writes its choice.
    if (before.includes(alias) || !isRow(row) || !row.hostname || foundHostUnadopted(row)) continue
    const next = newHostRow(row, doc.experimental)
    if (next !== row) (out ??= { ...rows })[alias] = next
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
  const names = Object.keys(config.hosts ?? {}).filter((n) => !config.hosts?.[n]?.cloud_box)
  let changed = false
  await migrateStoredConfig((doc) => (changed = settleNewHostRows(doc, names)))
  if (changed) log.session.info('hosts: the copy rule of new machines settled', { on: wanted })
  return changed
}

/**
 * `hosts` with every host `before` did not hold given a new host's row (newHostRow). A row that names the
 * address of one `before` held is that machine under a new name (a rename, a second alias), not a new
 * one: it keeps what that row says, a Walnut turned off there included, and as before when it says nothing.
 */
export function newHostsKeepNoNotes(hosts: Record<string, unknown>, before: Record<string, unknown> | undefined, flags: unknown): Record<string, unknown> {
  if (!on(flags)) return hosts
  let out: Record<string, unknown> | null = null
  for (const [alias, row] of Object.entries(hosts)) {
    // A row with no address connects to nothing: not a host yet.
    if (Object.hasOwn(before ?? {}, alias) || !isRow(row) || !row.hostname) continue
    const old = sameMachine(row, before)?.[1]
    const next = !old ? newHostRow(row, flags) : asOldRow(row, old)
    if (next === row) continue
    out ??= { ...hosts }
    out[alias] = next
  }
  return out ?? hosts
}

function sameMachine(row: Row, before: Record<string, unknown> | undefined): [string, Row] | undefined {
  return Object.entries(before ?? {}).find((e): e is [string, Row] => isRow(e[1]) && sameAddress(e[1], row))
}

function asOldRow(row: Row, old: Row): Row {
  const keep = old.keep !== undefined && row.keep === undefined ? { keep: old.keep } : {}
  const off = isRow(old.server) && old.server.enabled === false && row.server === undefined ? { server: { enabled: false } } : {}
  return Object.keys(keep).length || Object.keys(off).length ? { ...row, ...keep, ...off } : row
}

/** `found` with a host of the list under its new name on the list too (a rename, a second alias): it is not a new machine. */
export function keptAsBefore(found: unknown, hosts: Record<string, unknown>, before: Record<string, unknown> | undefined): unknown {
  const list = listOf(found)
  if (!list) return found
  const more = Object.entries(hosts).filter(([alias, row]) => {
    if (list.includes(alias) || Object.hasOwn(before ?? {}, alias) || !isRow(row)) return false
    const was = sameMachine(row, before)?.[0]
    return was !== undefined && list.includes(was)
  }).map(([alias]) => alias)
  return more.length ? { ...(found as Row), kept_as_before: [...list, ...more] } : found
}
