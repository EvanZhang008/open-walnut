/**
 * What a leader switch running from this home needs of the host rows (docs/reference/leader-switch-hosts.md, "While a
 * switch runs"): the host it moves the main Walnut to, and every host that keeps one of its witnesses (by the witness's
 * `host`, its machine, or its door's address). While the switch runs, a write that could cut one of their links (an
 * edit of the host, turning it or its Walnut off, removing it) is refused with 409 switch_needs_host, and the row's
 * menu says why (GET /api/leader-hosts `switchNeeds`). With the experiment off, or no switch under way, nothing is
 * needed and nothing is refused.
 */
import { machineOfHost } from '../../hosts/own-host-row.js'
import { isRemoteWitness, type LeaderSwitchSettings } from './settings.js'

/** What a switch needs of one host row: it goes there, and/or the host keeps these witnesses (their ids). */
export interface HostNeed { target?: true; witnesses: string[] }
export type HostNeeds = Record<string, HostNeed>

/** The switch under way and what it needs: `to` its machine (null while its record is not written yet), `toHost` its row. */
export interface SwitchNeedsNow { to: string | null; toHost: string | null; needs: HostNeeds }

/** The code of the refusal, the same on every route that refuses. */
export const SWITCH_NEEDS_HOST = 'switch_needs_host'

type HostRows = Record<string, { hostname?: unknown } | null | undefined>

/** The witness's door host, lower case, or null (no door, or not a URL). */
function doorHostOf(url: string | undefined): string | null {
  if (!url) return null
  try { return new URL(url).hostname.toLowerCase() } catch { return null }
}

/**
 * Each host row the switch needs: the one whose machine is `to`, and each that keeps a remote witness. A witness's
 * relay is a witness of its own, so the relaying host is named too.
 */
export function hostNeedsOf(o: { settings: LeaderSwitchSettings | null; to: string | null; hosts: HostRows }): HostNeeds {
  const out: HostNeeds = {}
  const need = (alias: string) => (out[alias] ??= { witnesses: [] })
  const machines = new Map(Object.keys(o.hosts).map((alias) => [alias, machineOfHost(o.settings, alias)]))
  if (o.to) for (const [alias, machine] of machines) if (machine === o.to) need(alias).target = true
  for (const w of o.settings?.witnesses ?? []) {
    if (!isRemoteWitness(w)) continue
    const door = doorHostOf(w.url)
    for (const [alias, row] of Object.entries(o.hosts)) {
      const machine = machines.get(alias)
      const hostname = typeof row?.hostname === 'string' ? row.hostname.toLowerCase() : null
      const keeps = w.host === alias || (!!machine && (w.host === machine || w.machine === machine)) || (!!door && hostname === door)
      if (keeps && !need(alias).witnesses.includes(w.id)) need(alias).witnesses.push(w.id)
    }
  }
  return out
}

/** A witness as a person reads it: `w3` is "witness 3" (setup-plan.ts names them w1, w2, ...). */
export function witnessWords(id: string): string {
  const n = /^w(\d+)$/.exec(id)
  return `witness ${n ? n[1] : id}`
}

function listWords(items: string[]): string {
  return items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`
}

/** Why the switch needs this host, as the end of a sentence ("spare-box keeps witness 3, which the switch needs"). */
export function needWords(alias: string, need: HostNeed): string {
  const kept = need.witnesses.length ? `${alias} keeps ${listWords(need.witnesses.map(witnessWords))}, which the switch needs` : ''
  if (need.target) return kept ? `the switch is moving your main Walnut to ${alias}, and ${kept}` : `the switch is moving your main Walnut to ${alias}`
  return kept
}

/** The refusal's sentence for a write that would cut this host's link while the switch runs. */
export function switchNeedsRefusal(now: SwitchNeedsNow, alias: string): string | null {
  const need = now.needs[alias]
  if (!need) return null
  const to = now.toHost ? ` to ${now.toHost}` : ''
  return `${alias} waits for the switch${to} to end: ${needWords(alias, need)}.`
}

/**
 * The switch running from `home` now and what it needs of `hosts`, or null: the experiment off, or no switch under way
 * (readiness-deps.ts switchUnderWayAt: its lock held by a live process, or its record mid-way).
 */
export async function switchHostNeedsNow(home: string, hosts: HostRows, experimental: unknown): Promise<SwitchNeedsNow | null> {
  const { experimentalEnabled } = await import('../../experimental.js')
  if (!experimentalEnabled(experimental as Parameters<typeof experimentalEnabled>[0], 'switchable_leader')) return null
  const [{ switchUnderWayAt }, { readSwitchState }, { readHomeSwitchConfig }, { hostOfMachine }] = await Promise.all([
    import('./readiness-deps.js'), import('./flow.js'), import('./settings.js'), import('./switch-facts.js'),
  ])
  if (switchUnderWayAt(home) === null) return null
  const settings = readHomeSwitchConfig(home).settings
  const to = readSwitchState(home)?.to ?? null
  // The paired Cloud companion's row (getConfig adds it, no page writes it) is never Remote Hosts' to change.
  const { withoutCloudBoxHost } = await import('../../hosts/cloud-box-host.js')
  return { to, toHost: to ? hostOfMachine(settings, to) : null, needs: hostNeedsOf({ settings, to, hosts: withoutCloudBoxHost(hosts) ?? {} }) }
}

/** Key order and absent fields aside, whether two host rows are the same write. */
export function sameHostRow(a: unknown, b: unknown): boolean {
  return stable(a) === stable(b)
}

function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`
  if (v && typeof v === 'object') {
    return `{${Object.entries(v as Record<string, unknown>).filter(([, x]) => x !== undefined).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, x]) => `${JSON.stringify(k)}:${stable(x)}`).join(',')}}`
  }
  return JSON.stringify(v ?? null)
}
