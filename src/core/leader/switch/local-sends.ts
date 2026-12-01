/**
 * The solo send ledger: how a leader with no leader switch counts the sends of a plugin placed on
 * another machine (the experiment plugin_backend_on_host; plugins/backend-leader-sends.ts). It has
 * the permit runtime's send interface (beginSend, reportSend, sendStatus) and OpBook's meaning
 * (permit/ops.ts), so the routes do not know which one is behind them, and the counting rules stay
 * in one place:
 *
 *   - beginSend writes the op as `sending` durably (temp file, fsync, rename) and only then lets
 *     the send be made; one op id is begun once, whatever became of it;
 *   - `sent` is final: a later `not-sent` changes nothing;
 *   - an op still `sending` when a process starts again has no known outcome: it is `unknown`,
 *     never sent again, and told to the person (a Walnut Health item) to check by hand, as an op an
 *     earlier holder registered under the permit and never reported is.
 *
 * Whose it is. There is one writer (this leader), so no witnesses are asked. What this guards is a
 * retry after a lost answer and a plugin's handover between machines, which happen with or without
 * a switch. The doors of the leader itself (its own mail send, its own plugins) are NOT counted
 * here: nothing is written for a person who never placed a plugin elsewhere (the ledger is opened
 * by the first counted send of a placed plugin, never at boot).
 *
 * The file is `cache/solo-send-ledger.json` in the data home: leader data, so the standby copy
 * carries it and a new leader in a switch picks it up. When the leader switch is set up later, the
 * permit runtime's start reads it (adoptSoloLedger): sent and not-sent become outcomes in the data
 * (cache/leader-op-outcomes.json, which a begin reads first), and an op with no outcome becomes an
 * unknown op of the permit's book, so nothing is sent again. The file stays as it is.
 *
 * Older Walnut: a file an older version does not know is never read by it, and a leader that goes
 * back to an older version has no placed plugins there (the experiment did not exist), so nothing
 * of this ledger is asked of it; the file only waits in cache/, which no older version reads or
 * clears for it.
 *
 * Every write is async (never a sync fs call on a route's path). A file that does not parse is
 * moved aside to `<file>.corrupt-<time>` and logged, as deferred-door-work.ts does, and the ledger
 * goes on from empty; one of a newer shape is read as far as it is understood.
 */
import fsp from 'node:fs/promises'
import path from 'node:path'
import { parsePluginSendOpId } from '../../../lib/plugin-backend-names.js'
import { log } from '../../../logging/index.js'
import { writeJsonFile } from '../../../utils/fs.js'
import type { OpEntry } from '../permit/types.js'
import type { OpStatus } from '../permit/ops.js'
import { doorRefusal, type KnownOpState, type OutwardDoorKind } from './doors.js'

/** What a counting runtime offers the routes: the permit runtime's own methods (runtime.ts PermitRuntime), or this ledger's. */
export interface SendCounter {
  beginSend(kind: OutwardDoorKind, opId: string): Promise<void>
  reportSend(opId: string, outcome: 'sent' | 'not-sent' | 'unknown'): void
  sendStatus(opId: string): OpStatus
}

export type SoloOpState = 'sending' | 'sent' | 'not-sent' | 'unknown'

export interface SoloOp {
  id: string
  state: SoloOpState
  /** When it last changed (ISO). */
  at: string
}

interface SoloFile { version: 1; ops: SoloOp[] }

/** The ledger's file, in the leader's data (home-nested-entries.ts `cache.solo-send-ledger`). */
export function soloLedgerFile(home: string): string {
  return path.join(home, 'cache', 'solo-send-ledger.json')
}

/** An outcome is kept this long, as the permit's data keeps it (records.ts); an op with no outcome is kept for good. */
const OUTCOME_KEEP_MS = 30 * 24 * 3_600_000

const STATES: ReadonlySet<string> = new Set<SoloOpState>(['sending', 'sent', 'not-sent', 'unknown'])
const goodOp = (o: unknown): o is SoloOp => {
  const e = o as SoloOp
  return !!e && typeof e === 'object' && typeof e.id === 'string' && e.id.length > 0 && STATES.has(e.state) && typeof e.at === 'string'
}

/**
 * The outcomes the permit's data holds (records.ts OpOutcome) of placed plugins' sends: the permit counted such an op once
 * (a switch that was set up, then taken away again), and its word stands here.
 */
async function permitOutcomes(home: string): Promise<Map<string, 'sent' | 'not-sent'>> {
  const out = new Map<string, 'sent' | 'not-sent'>()
  try {
    const list = JSON.parse(await fsp.readFile(path.join(home, 'cache', 'leader-op-outcomes.json'), 'utf8')) as Array<{ id?: unknown; state?: unknown }>
    for (const o of Array.isArray(list) ? list : []) if (typeof o?.id === 'string' && parsePluginSendOpId(o.id) && (o.state === 'sent' || o.state === 'not-sent')) out.set(o.id, o.state)
  } catch { /* none, or not readable: the ledger's own word stands */ }
  return out
}

/**
 * The ops on disk. [] when there is no file; a file that does not parse is moved aside and logged,
 * and the ledger goes on from empty. Any other read error throws: nothing is begun on a ledger that
 * cannot be read.
 */
export async function readSoloLedger(home: string): Promise<SoloOp[]> {
  const file = soloLedgerFile(home)
  let text: string
  try {
    text = await fsp.readFile(file, 'utf8')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw err
  }
  if (!text.trim()) return []
  try {
    const parsed = JSON.parse(text) as Partial<SoloFile>
    if (!Array.isArray(parsed?.ops)) throw new Error('no op list')
    return parsed.ops.filter(goodOp)
  } catch (err) {
    const aside = `${file}.corrupt-${Date.now()}`
    await fsp.rename(file, aside)
    log.web.warn('solo send ledger: the file did not parse, moved aside; sends it held are no longer known here', { file: aside, error: (err as Error).message })
    return []
  }
}

/** Tell the person about ops that are never sent again and have no known outcome: a Walnut Health item per op, once. */
async function tellUnknown(ids: readonly string[]): Promise<void> {
  const { raiseHealthItem } = await import('../../notifications/health-items.js')
  for (const id of ids) {
    await raiseHealthItem({
      kind: 'operation-error',
      severity: 'warning',
      title: 'A send from another machine has no known outcome',
      body: `Walnut began the send ${id} for a plugin that runs on another machine and never learned how it ended (a restart in between). It is never sent again; check by hand whether it went out.`,
      dedupKey: `solo-send-unknown:${id}`,
      category: 'Outward sends',
    }, 'solo-send-ledger', { once: true })
  }
}

export interface SoloLedgerDeps {
  now?: () => number
  /** Ops that became unknown (default: a Walnut Health item each). */
  onUnknown?: (ids: string[]) => void | Promise<void>
}

export class SoloSendLedger implements SendCounter {
  private chain: Promise<void> = Promise.resolve()

  private constructor(
    private readonly home: string,
    private readonly ops: Map<string, SoloOp>,
    private readonly deps: SoloLedgerDeps,
  ) {}

  /**
   * Read the file, take the permit's outcomes in the data over it, and make every op still
   * `sending` unknown (the process that began it is gone). Nothing is written when nothing changed.
   */
  static async open(home: string, deps: SoloLedgerDeps = {}): Promise<SoloSendLedger> {
    const now = deps.now ?? Date.now
    const ops = new Map<string, SoloOp>()
    for (const o of await readSoloLedger(home)) ops.set(o.id, o)
    let changed = false
    const becameUnknown: string[] = []
    const stamp = new Date(now()).toISOString()
    for (const [id, state] of await permitOutcomes(home)) {
      const e = ops.get(id)
      if (e && (e.state === 'sent' || e.state === state)) continue
      ops.set(id, { id, state, at: stamp })
      changed = true
    }
    for (const o of ops.values()) {
      if (o.state !== 'sending') continue
      o.state = 'unknown'
      o.at = stamp
      becameUnknown.push(o.id)
      changed = true
    }
    const ledger = new SoloSendLedger(home, ops, deps)
    if (changed) await ledger.write()
    if (becameUnknown.length) {
      log.web.warn('solo send ledger: sends begun before this start have no known outcome; they are never sent again', { ops: becameUnknown.length })
      void ledger.tell(becameUnknown)
    }
    return ledger
  }

  async beginSend(_kind: OutwardDoorKind, opId: string): Promise<void> {
    const known = this.ops.get(opId)
    if (known) throw doorRefusal(`op ${opId} is ${known.state} already: never sent again`, known.state as KnownOpState)
    this.ops.set(opId, { id: opId, state: 'sending', at: new Date((this.deps.now ?? Date.now)()).toISOString() })
    try {
      // The send is made only after this write stood.
      await this.write(() => { this.ops.delete(opId) })
    } catch (err) {
      throw doorRefusal(`the send ledger could not be written (${(err as Error).message})`)
    }
  }

  reportSend(opId: string, outcome: 'sent' | 'not-sent' | 'unknown'): void {
    const e = this.ops.get(opId)
    if (outcome === 'unknown') {
      // Left as it is: never sent again, told to the person now, not only after a restart.
      if (e?.state !== 'sending') return
      this.set(opId, 'unknown')
      void this.tell([opId])
      return
    }
    // 'sent' is final; a later 'not-sent' for the same op changes nothing (never send twice).
    if (e?.state === 'sent' || e?.state === outcome) return
    this.set(opId, outcome)
  }

  sendStatus(opId: string): OpStatus {
    return this.ops.get(opId)?.state ?? 'free'
  }

  /** Ops with no known outcome, never sent again, for the person to check. */
  unresolved(): OpEntry[] {
    return [...this.ops.values()].filter((o) => o.state === 'unknown').map((o) => ({ id: o.id, state: 'registered' as const, by: 'solo-send-ledger', nonce: 'solo' }))
  }

  /** Every write asked so far has ended (tests, a stop). */
  async settled(): Promise<void> {
    await this.chain
  }

  private set(opId: string, state: SoloOpState): void {
    this.ops.set(opId, { id: opId, state, at: new Date((this.deps.now ?? Date.now)()).toISOString() })
    // A report no write keeps leaves the op `sending` on disk, which a restart reads as unknown: never sent again.
    void this.write().catch((err: unknown) => log.web.warn('solo send ledger: an outcome could not be written', { opId, error: (err as Error).message }))
  }

  /** Writes go one at a time, each of the ledger as it is when its turn comes. `onFail` runs before the next one starts. */
  private write(onFail?: () => void): Promise<void> {
    const run = this.chain.then(() => writeJsonFile(soloLedgerFile(this.home), this.snapshot(), { durable: true, mode: 0o600 }))
    this.chain = run.then(() => {}, () => { onFail?.() })
    return run
  }

  private snapshot(): SoloFile {
    const cutoff = (this.deps.now ?? Date.now)() - OUTCOME_KEEP_MS
    for (const [id, o] of this.ops) if ((o.state === 'sent' || o.state === 'not-sent') && Date.parse(o.at) < cutoff) this.ops.delete(id)
    return { version: 1, ops: [...this.ops.values()].sort((a, b) => (a.id < b.id ? -1 : 1)) }
  }

  private async tell(ids: string[]): Promise<void> {
    try { await (this.deps.onUnknown ?? tellUnknown)(ids) } catch (err) {
      log.web.warn('solo send ledger: the person could not be told of sends with no known outcome', { ops: ids.length, error: (err as Error).message })
    }
  }
}

/**
 * The leader switch is set up: the permit runtime reads this ledger when it starts (runtime.ts), so
 * nothing the ledger counted is sent again. Outcomes (sent, not-sent) are what `recordOutcomes`
 * takes into the data; every op with no outcome (still `sending`: its process is gone) is an unknown
 * op for `learnUnknown`, which lists it and refuses its begin.
 */
export async function adoptSoloLedger(home: string, into: {
  recordOutcomes(entries: OpEntry[]): void
  learnUnknown(entries: OpEntry[]): void
}): Promise<{ outcomes: number; unknown: number }> {
  const ops = await readSoloLedger(home)
  const entry = (o: SoloOp, state: OpEntry['state']): OpEntry => ({ id: o.id, state, by: 'solo-send-ledger', nonce: 'solo' })
  const outcomes = ops.filter((o) => o.state === 'sent' || o.state === 'not-sent').map((o) => entry(o, o.state as 'sent' | 'not-sent'))
  const unknown = ops.filter((o) => o.state === 'sending' || o.state === 'unknown').map((o) => entry(o, 'registered'))
  if (outcomes.length) into.recordOutcomes(outcomes)
  if (unknown.length) into.learnUnknown(unknown)
  return { outcomes: outcomes.length, unknown: unknown.length }
}
