/**
 * What a part that dials or manages hosts does with the leading machine's own host row.
 *
 * After a leader switch the new leader runs on the old leader's config.yaml, where its own machine is a host row
 * (`hosts.<its host_key>`, else `hosts.<its id>`): the row the next switch back needs (leader/switch/final-stop.ts
 * beginRefusal). That row stays in config, but it is this machine, never a remote host: nothing dials it over ssh, no
 * host service is set up on it, and it is never "unreachable". Work addressed to it (a project's default host, a host
 * picked in a menu, a session's, a trigger's) is not refused: the link layer reads it as `__local__` (link.ts).
 *
 * Which rows are this machine is decided in ONE place, leader/switch/own-host-row.ts (`isOwnHostRow`, `ownHostRowsOf`);
 * nothing here is a second rule, these are the shapes the callers need around it. With the experiment
 * `switchable_leader` off no row is this machine, so every caller behaves as it did before (the experiment's flag is
 * part of that rule; never pass `withFlagOff` here).
 *
 * The ratchet tests/core/hosts/link-ratchet.test.ts ("the leading machine's own host row") fails for a file that walks
 * `config.hosts` and neither asks the rule nor says why it need not.
 */
import { ownHostRowsOf, type OwnRowConfig } from '../leader/switch/own-host-row.js'

/** The pooled link every call to the own row goes to: this machine's own daemon (link.ts). */
export const OWN_ROW_LINK = '__local__'

/** The rows of `config.hosts` that are this machine (none with the experiment off). */
export function ownRowsOf(config: OwnRowConfig): string[] {
  return ownHostRowsOf(config)
}

/** The rows of `config.hosts` this server may dial or manage: every one but this machine's own. */
export function withoutOwnRows<T extends readonly [string, unknown]>(config: OwnRowConfig, entries: readonly T[]): T[] {
  const own = ownHostRowsOf(config)
  return own.length === 0 ? [...entries] : entries.filter(([alias]) => !own.includes(alias))
}

/**
 * `config.hosts` as a part that places work on a host reads it: without the leading machine's own row, so a pick of it
 * (or a pattern that matches its hostname) places nothing there and the work stays here, on this machine, with no
 * second server to wait for (the tunnel: expose/placement.ts). Undefined stays undefined.
 */
export function hostsWithoutOwn<H>(config: OwnRowConfig & { hosts?: Record<string, H> | null }): Record<string, H> | undefined {
  const hosts = config.hosts ?? undefined
  const own = hosts ? ownHostRowsOf(config) : []
  if (!hosts || own.length === 0) return hosts
  return Object.fromEntries(Object.entries(hosts).filter(([alias]) => !own.includes(alias)))
}

/** The host a piece of work addressed to `alias` runs on: `__local__` for the own row (link.ts answers it the same way), else `alias`. */
export function asLocalIfOwn(config: OwnRowConfig, alias: string): string {
  return ownHostRowsOf(config).includes(alias) ? OWN_ROW_LINK : alias
}

/**
 * The host a session starts or resumes on, by `config`: none (this machine) when `host` is the leading machine's own row,
 * else `host` as it was. A session never keeps the row's name: the daemon pool is keyed by host name, and this machine's
 * daemon is pooled as `__local__` only, so a reader asking for the row's name would find no connection (2026-12-04).
 */
export function startHostOf(config: OwnRowConfig, host: string | null | undefined): string | undefined {
  if (!host) return undefined
  return ownHostRowsOf(config).includes(host) ? undefined : host
}

/**
 * A session record as the terminal and VS Code read it: a session recorded on the own row is a session of this machine, so its
 * host is dropped (as `__local__` reads) and nothing builds an ssh target for the row. Any other record comes back as it is.
 */
export async function localIfOwnRow<T extends { host?: string | null }>(record: T): Promise<T> {
  if (!record.host || record.host === OWN_ROW_LINK) return record
  return (await isOwnRowNow(record.host)) ? { ...record, host: undefined } : record
}

/** `alias` as a part that holds no config reads it: `__local__` when it is the own row (by the config as it is now), else as given. */
export async function asLocalIfOwnRow(alias: string): Promise<string> {
  return (await isOwnRowNow(alias)) ? OWN_ROW_LINK : alias
}

/** This machine's own rows by the config as it is now (a part that holds no config). */
export async function ownRowsNow(): Promise<string[]> {
  const { getConfig } = await import('../config-manager.js')
  return ownHostRowsOf(await getConfig())
}

/** Whether host row `alias` is this machine, by the config as it is now. */
export async function isOwnRowNow(alias: string): Promise<boolean> {
  return (await ownRowsNow()).includes(alias)
}
