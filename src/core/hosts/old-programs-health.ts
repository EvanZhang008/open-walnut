/**
 * A machine that still runs what an earlier setup left on it says so by itself: each connected machine's own Walnut
 * server looks (providers/old-programs-core.ts, `host.oldPrograms`), and what it finds is one Walnut Health item per
 * machine (audience.ts: no needsYou, never a popup) and the card's `daemon.oldPrograms` (host_get).
 *
 * Asked by the minute sweep over the hosts (host-down-gauge.ts), this machine included: once when a machine's Walnut
 * server is first seen, then every LOOK_EVERY_MS. A find younger than SETTLED_MS is a version change under way, or
 * one just done: it is looked at again when it would be that old, and told only then. A look that finds nothing
 * recovers the item. A look that failed, or a machine away, changes nothing, and the card says what was not looked at:
 * never read as a clean machine.
 */
import type { NewNotification } from '../notifications/store.js'
import { healthConditions, hostLabel } from '../notifications/health-items.js'
import { LEAVING_DUTIES } from '../../providers/daemon-leave.js'
import type { OldProgram, OldProgramsAnswer } from '../../providers/old-programs-core.js'
import { log } from '../../logging/index.js'

export const OLD_PROGRAMS_CAPABILITY = 'old-programs-v1'
export const LOOK_EVERY_MS = 30 * 60_000
export const SETTLED_MS = 10 * 60_000
/** A look that failed is tried again after this. */
const RETRY_MS = 5 * 60_000
const ASK_TIMEOUT_MS = 20_000

/** host_get's `daemon.oldPrograms`: the last look, or why there is none. */
export type OldProgramsView =
  | { lookedAt: number; found: string[]; otherWalnuts?: string[] }
  | { notLooked: string }

export interface AskedHost {
  connected: boolean
  hasCapability(cap: string): boolean
  send(cmd: string, params: Record<string, unknown>, timeoutMs?: number): Promise<Record<string, unknown>>
  readonly daemonInstanceId: string | null
}

const conditions = healthConditions('old-programs')
interface Seen { instance: string | null; nextAt: number; at?: number; answer?: OldProgramsAnswer; failed?: string; logged?: string; looking?: Promise<void> }
const hosts = new Map<string, Seen>()

export function oldProgramsKey(hostKey: string): string { return `old-programs:${hostKey}` }

const day = (ms: number | null): string => (ms === null ? '' : `, started ${new Date(ms).toISOString().slice(0, 16).replace('T', ' ')} UTC`)

/** One find in words. */
export function oldProgramWords(f: OldProgram): string {
  const which = `process ${f.pid}${day(f.startedAt)}, files in ${f.dir}`
  if (f.kind === 'program') return `an old Walnut server program of this Walnut still runs (${which})`
  const still = f.duty === 'net' ? 'this Walnut\'s host network' : f.duty ? LEAVING_DUTIES[f.duty].still : 'something of this Walnut\'s'
  return `another Walnut's server there still has ${still} on (${which})`
}

export function oldProgramsItem(hostKey: string, label: string, found: readonly OldProgram[]): NewNotification {
  const own = found.some((f) => f.kind === 'program')
  const acts = found.some((f) => f.kind === 'duty')
  return {
    kind: 'operation-error',
    severity: 'warning',
    title: own ? `${label} still runs an old Walnut server program` : `Another Walnut's server on ${label} still works for this Walnut`,
    body: `${label} needs one Walnut server for this Walnut, and something of an earlier setup is left: ${found.map(oldProgramWords).join('; ')}.`
      + (own ? ' Look at which sessions the old program still holds before it is stopped.' : '')
      + (acts ? ' That server is the other Walnut\'s and keeps running: only what it does for this Walnut is to be turned off.' : ''),
    detail: `left over on ${hostKey}: ${JSON.stringify(found)}`,
    dedupKey: oldProgramsKey(hostKey),
    recoveryKey: oldProgramsKey(hostKey),
    category: 'Sessions',
    host: hostKey,
  }
}

const settled = (a: OldProgramsAnswer): OldProgram[] => (a.checked ? a.found.filter((f) => f.togetherMs >= SETTLED_MS) : [])

function take(hostKey: string, seen: Seen, answer: OldProgramsAnswer, now: number): void {
  seen.at = now
  seen.answer = answer
  delete seen.failed
  seen.nextAt = now + LOOK_EVERY_MS
  // Asked before the link was told whose it is, say: no look yet, so it is asked again soon.
  if (!answer.checked) { seen.nextAt = now + RETRY_MS; return }
  const young = answer.found.filter((f) => f.togetherMs < SETTLED_MS)
  if (young.length) seen.nextAt = now + Math.max(60_000, Math.min(...young.map((f) => SETTLED_MS - f.togetherMs)))
  const old = settled(answer)
  if (old.length) {
    // Logged once per find. The item is counted again at every look that still sees it: Health puts an agent on what
    // keeps happening and was seen within the hour (health-investigate.ts), and a laptop can sleep through the one hour
    // after a single raise. It is one item all the same, and a write that failed is made up for at the next look.
    const tag = JSON.stringify(old.map((f) => [f.kind, f.duty, f.pid, f.dir]).sort())
    if (seen.logged !== tag) log.session.warn('a machine still runs what an earlier setup left on it', { host: hostKey, found: old })
    seen.logged = tag
    void conditions.raise(oldProgramsKey(hostKey), async () => oldProgramsItem(hostKey, await hostLabel(hostKey), old))
  } else if (!young.length) {
    delete seen.logged
    void conditions.recover(oldProgramsKey(hostKey))
  }
}

let leftChecked = false
/** Once per process: an item an earlier one raised for a host no longer listed recovers. */
async function recoverUnlisted(listed: ReadonlySet<string>): Promise<void> {
  if (leftChecked) return
  const { listNotifications } = await import('../notifications/store.js')
  const { feed } = await listNotifications()
  leftChecked = true
  for (const { dedupKey, host } of feed) {
    if (host && dedupKey === oldProgramsKey(host) && host !== '__local__' && !listed.has(host)) void conditions.recover(dedupKey)
  }
}

/** Look at every connected machine whose look is due. `listed`: the configured hosts, each machine once; one gone recovers its item. */
export async function sweepOldPrograms(listed: ReadonlySet<string>, o: { now?: number; connections?: () => Promise<Map<string, AskedHost[]>> } = {}): Promise<void> {
  const now = o.now ?? Date.now()
  try {
    const conns = await (o.connections ?? (async () => (await import('./fleet.js')).fleetConnections()))()
    await recoverUnlisted(listed)
    for (const key of hosts.keys()) {
      if (key === '__local__' || listed.has(key)) continue
      hosts.delete(key)
      void conditions.recover(oldProgramsKey(key))
    }
    await Promise.all(['__local__', ...[...listed].filter((k) => k !== '__local__')].map(async (key) => {
      const conn = conns.get(key)?.find((c) => c.connected)
      if (!conn?.hasCapability(OLD_PROGRAMS_CAPABILITY)) return
      let seen = hosts.get(key)
      if (!seen) hosts.set(key, seen = { instance: conn.daemonInstanceId, nextAt: 0 })
      else if (seen.instance !== conn.daemonInstanceId) { seen.instance = conn.daemonInstanceId; seen.nextAt = 0 }
      if (seen.looking || now < seen.nextAt) return
      const s = seen
      s.looking = conn.send('host.oldPrograms', {}, ASK_TIMEOUT_MS).then((reply) => {
        if (reply.ok === false) throw new Error(String(reply.error ?? 'no answer'))
        take(key, s, reply as unknown as OldProgramsAnswer, now)
      }).catch((err: unknown) => {
        s.failed = err instanceof Error ? err.message : String(err)
        s.nextAt = now + RETRY_MS
        log.session.warn('old programs: a machine was not looked at', { host: key, error: s.failed })
      }).finally(() => { delete s.looking })
      await s.looking
    }))
  } catch (err) {
    log.session.warn('old programs: the sweep failed', { error: err instanceof Error ? err.message : String(err) })
  }
}

/** What the card says of a machine: the last look, or why there is none. */
export function oldProgramsView(hostKey: string, conn: Pick<AskedHost, 'connected' | 'hasCapability'>): OldProgramsView {
  const seen = hosts.get(hostKey)
  const a = seen?.answer
  if (a?.checked && !seen!.failed) {
    return { lookedAt: seen!.at!, found: settled(a).map(oldProgramWords), ...(a.others.length ? { otherWalnuts: a.others.map((m) => `process ${m.pid}, files in ${m.dir}`) } : {}) }
  }
  if (seen?.failed) return { notLooked: `the last look failed: ${seen.failed}` }
  if (a && !a.checked) return { notLooked: a.why }
  if (!conn.connected) return { notLooked: 'the machine is not connected' }
  if (!conn.hasCapability(OLD_PROGRAMS_CAPABILITY)) return { notLooked: 'its Walnut server is older than this look' }
  return { notLooked: 'the first look has not run yet' }
}

/** Tests only: every Health write started so far has ended. */
export const oldProgramsHealthSettled = (): Promise<void> => conditions.settled()
/** Tests only. */
export function _resetOldProgramsForTesting(): void { hosts.clear(); conditions.reset(); leftChecked = false }
