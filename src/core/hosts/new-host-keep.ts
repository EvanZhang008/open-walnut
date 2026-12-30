/**
 * With the experiment `new_hosts_keep_no_notes` on, a host added from now on keeps no copy of the notes
 * unless the person turns it on (Settings > Remote Hosts, "Notes"): the notes are plain files, and a session there reads them from the leader,
 * or from the cloud companion while the leader is away (providers/follower-gateway-core.ts
 * askElsewhere). The choice is written on the row when the row is made, so a host added before this
 * rule, whose row says nothing, keeps its copy as before (host-replica.ts hostKeepFor).
 *
 * Every place that makes a host row calls this: a settings write (config-manager.ts updateConfig),
 * the yes that connects a host found in ~/.ssh/config (found-hosts-store.ts answerFoundHost), a machine
 * that joined with a link (net/net-rows.ts). `flags` is the config's `experimental`.
 *
 * A machine joined with a link that turns out to be a host already here goes by the row the person uses
 * (daemon-twins.ts daemonKeeperAlias), whose settings then count.
 */
import { experimentalEnabled, type ExperimentalFlags } from '../experimental.js'
import { sameAddress } from './found-hosts.js'

type Row = Record<string, unknown>
const on = (flags: unknown): boolean => experimentalEnabled(flags as ExperimentalFlags | undefined, 'new_hosts_keep_no_notes')
const isRow = (v: unknown): v is Row => typeof v === 'object' && v !== null && !Array.isArray(v)

/** A new host's row, set to keep no notes when it says nothing of them. */
export function newHostRow<T extends object>(row: T, flags: unknown): T {
  if (!on(flags)) return row
  const keep = (row as { keep?: unknown }).keep
  const said = isRow(keep) ? keep : {}
  return said.notes === undefined ? { ...row, keep: { ...said, notes: false } } : row
}

/**
 * `hosts` with every host `before` did not hold set to keep no notes, when its row says nothing of
 * them. A row that names the address of one `before` held is that machine under a new name (a rename, a
 * second alias), not a new one: it keeps what that row says, on when it says nothing.
 */
export function newHostsKeepNoNotes(hosts: Record<string, unknown>, before: Record<string, unknown> | undefined, flags: unknown): Record<string, unknown> {
  if (!on(flags)) return hosts
  const was = before ?? {}
  let out: Record<string, unknown> | null = null
  for (const [alias, row] of Object.entries(hosts)) {
    // A row with no address connects to nothing: not a host yet.
    if (Object.hasOwn(was, alias) || !isRow(row) || !row.hostname) continue
    const old = Object.values(was).find((r) => isRow(r) && sameAddress(r, row)) as Row | undefined
    const next = !old ? newHostRow(row, flags) : old.keep !== undefined && row.keep === undefined ? { ...row, keep: old.keep } : row
    if (next === row) continue
    out ??= { ...hosts }
    out[alias] = next
  }
  return out ?? hosts
}
