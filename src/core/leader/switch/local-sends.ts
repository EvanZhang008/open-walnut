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
 * a switch. The leader's own doors are counted here only for a plugin it once placed on another
 * machine (outward-send.ts withOutwardSend, under the same op ids, so a send that machine made just
 * before its report was lost is never made again here); its own mail send and every plugin never
 * placed are not: nothing is written for a person who never placed a plugin elsewhere (the ledger is
 * opened by the first counted send of a placed plugin, never at boot). Because the leader's other
 * doors are not counted, a plugin's handover on a solo leader never overlaps (integration-loader.ts
 * pluginBackendHandoverStrict): the leader's copy and the host's copy are never both running.
 *
 * The file is `cache/solo-send-ledger.json` in the data home: leader data, so the standby copy
 * carries it and a new leader in a switch picks it up. How it is kept and read back after damage
 * (a last good copy written right after each write, ids scraped from a torn file, fail closed) is
 * local-sends-file.ts. When the leader switch is set up later, the permit runtime's start reads the
 * file (only when it exists, and without writing) and takes every op in it into the witnesses'
 * record through OpBook's own register-and-report path (solo-adopt.ts), then sets the file aside as
 * `.adopted-<time>`, so any machine that leads afterwards reads them and no later start does it
 * again. When the switch is turned off again, this ledger starts afresh and takes in what the
 * permit left: outcomes in the data and ops listed with no outcome (open).
 *
 * An outcome (sent, not-sent) is kept 30 days, as the permit's data keeps it (records.ts): a
 * plugin must never retry an op id older than that. An op with no outcome is kept for good.
 *
 * Older Walnut: a file an older version does not know is never read by it, and a leader that goes
 * back to an older version has no placed plugins there (the experiment did not exist), so nothing
 * of this ledger is asked of it; the file only waits in cache/.
 *
 * Every write is async (never a sync fs call on a route's path).
 */
import fsp from 'node:fs/promises'
import path from 'node:path'
import { parsePluginSendOpId } from '../../../lib/plugin-backend-names.js'
import { log } from '../../../logging/index.js'
import type { OpEntry } from '../permit/types.js'
import type { OpStatus } from '../permit/ops.js'
import { doorRefusal, type KnownOpState, type OutwardDoorKind } from './doors.js'
import { loadSoloLedger, SoloLedgerUnreadable, writeSoloLedger, type SoloOp, type SoloOpState, type SoloReset } from './local-sends-file.js'
import { isMailPlugin, pluginOfOp, tellLedgerBlocked, tellLedgerReadable, tellLedgerRecovered, tellLedgerReset, tellLedgerUnreadable, tellUnknownSends } from './local-sends-notices.js'

export { soloLedgerFile, SoloLedgerUnreadable, type SoloOp, type SoloOpState } from './local-sends-file.js'

/** Which plugin and machine a send is for: only the words that tell the person need them. */
export interface SendMeta { pluginId?: string; host?: string }

/** What a counting runtime offers the routes: the permit runtime's own methods (runtime.ts PermitRuntime), or this ledger's. */
export interface SendCounter {
  beginSend(kind: OutwardDoorKind, opId: string, meta?: SendMeta): Promise<void>
  reportSend(opId: string, outcome: 'sent' | 'not-sent' | 'unknown'): void
  sendStatus(opId: string): OpStatus
}

/** An outcome is kept this long, as the permit's data keeps it (records.ts); an op with no outcome is kept for good. */
const OUTCOME_KEEP_MS = 30 * 24 * 3_600_000

/** Ids the permit's own files hold of placed plugins' sends: outcomes in the data, and ops it listed with no outcome. */
async function permitKnowledge(home: string): Promise<{ outcomes: Map<string, 'sent' | 'not-sent'>; unresolved: string[] }> {
  const outcomes = new Map<string, 'sent' | 'not-sent'>()
  const unresolved: string[] = []
  const read = async (...rel: string[]): Promise<unknown> => {
    try { return JSON.parse(await fsp.readFile(path.join(home, ...rel), 'utf8')) } catch { return null }
  }
  const list = await read('cache', 'leader-op-outcomes.json') as Array<{ id?: unknown; state?: unknown }> | null
  for (const o of Array.isArray(list) ? list : []) if (typeof o?.id === 'string' && parsePluginSendOpId(o.id) && (o.state === 'sent' || o.state === 'not-sent')) outcomes.set(o.id, o.state)
  const open = await read('local', 'leader-switch', 'unresolved-ops.json') as { ops?: Array<{ id?: unknown }> } | null
  for (const o of Array.isArray(open?.ops) ? open!.ops : []) if (typeof o?.id === 'string' && parsePluginSendOpId(o.id)) unresolved.push(o.id)
  return { outcomes, unresolved }
}

export interface SoloLedgerDeps {
  now?: () => number
  /** Ops that became unknown (default: a Walnut Health item each). */
  onUnknown?: (ops: SoloOp[]) => void | Promise<void>
}

export class SoloSendLedger implements SendCounter {
  private chain: Promise<void> = Promise.resolve()
  private resets: SoloReset[] = []
  private blockedWhy: string | null = null
  /** `damaged`: the person checks, then starts again; `error`: the file could not be read just now (the next ask reads it again). */
  private blockedCause: 'damaged' | 'error' | null = null
  /** The server is stopping: no begin is taken any more, so no second ledger can be opened beside this one's last writes. */
  private closed = false

  private constructor(private readonly home: string, private readonly ops: Map<string, SoloOp>, private readonly deps: SoloLedgerDeps) {}

  /**
   * Read the file (as local-sends-file.ts says), take what the permit left over it, and make every op still
   * `sending` unknown (the process that began it is gone). Nothing is written when nothing changed.
   */
  static async open(home: string, deps: SoloLedgerDeps = {}): Promise<SoloSendLedger> {
    const now = deps.now ?? Date.now
    const stamp = new Date(now()).toISOString()
    const load = await loadSoloLedger(home, stamp)
    const ledger = new SoloSendLedger(home, new Map(load.kind === 'blocked' ? [] : load.ops.map((o) => [o.id, o])), deps)
    ledger.resets = load.resets
    let changed = load.kind === 'recovered'
    if (load.kind === 'blocked') {
      ledger.blockedWhy = load.why
      ledger.blockedCause = load.cause
      if (load.cause === 'damaged') {
        log.web.error('solo send ledger: it could not be read back, so no send from another machine is counted until the person checks', { why: load.why })
        void tellLedgerBlocked(load.why).catch(() => {})
      } else {
        log.web.warn('solo send ledger: it could not be read just now, so no send from another machine is counted until it can', { why: load.why })
        void tellLedgerUnreadable(load.why).catch(() => {})
      }
    } else {
      void tellLedgerReadable().catch(() => {})
    }
    if (load.kind !== 'blocked') changed = ledger.takeInPermit(await permitKnowledge(home), stamp) || changed
    const becameUnknown: SoloOp[] = []
    for (const o of ledger.ops.values()) {
      if (o.state !== 'sending') continue
      o.state = 'unknown'
      o.at = stamp
      becameUnknown.push(o)
      changed = true
    }
    if (load.kind === 'recovered') {
      log.web.warn('solo send ledger: the file was damaged and is read back as far as it could be; nothing it knew is sent again', { ops: load.ops.length, fromBackup: load.fromPrev, scraped: load.scraped })
      void tellLedgerRecovered({ count: ledger.ops.size, fromBackup: load.fromPrev, scraped: load.scraped }).catch(() => {})
    }
    if (changed && !ledger.blockedWhy) await ledger.write()
    if (becameUnknown.length) {
      log.web.warn('solo send ledger: sends begun before this start have no known outcome; they are never sent again', { ops: becameUnknown.length })
      void ledger.tell(becameUnknown)
    }
    return ledger
  }

  /** What the permit's data and unresolved list hold beats a free id here (a switch set up, then taken away). True when it changed something. */
  private takeInPermit(k: { outcomes: Map<string, 'sent' | 'not-sent'>; unresolved: string[] }, stamp: string): boolean {
    let changed = false
    for (const [id, state] of k.outcomes) {
      const e = this.ops.get(id)
      if (e && (e.state === 'sent' || e.state === state)) continue
      this.ops.set(id, { id, state, at: stamp })
      changed = true
    }
    for (const id of k.unresolved) {
      if (this.ops.has(id)) continue
      this.ops.set(id, { id, state: 'unknown', at: stamp })
      changed = true
    }
    return changed
  }

  /** Why every begin is refused (the file could not be read back), or null. */
  blocked(): string | null {
    return this.blockedWhy
  }

  /** Whether the block is damage (the person checks) or a read that failed just now (read again, never kept). */
  blockedBy(): 'damaged' | 'error' | null {
    return this.blockedCause
  }

  /** Every op, for the permit's takeover (solo-adopt.ts). */
  entries(): SoloOp[] {
    return [...this.ops.values()]
  }

  async beginSend(_kind: OutwardDoorKind, opId: string, meta: SendMeta = {}): Promise<void> {
    if (this.closed) throw doorRefusal('this Walnut is stopping: no send from another machine begins now, try again when it is back')
    if (this.blockedWhy) {
      throw doorRefusal(this.blockedCause === 'error'
        ? `the send ledger could not be read just now (${this.blockedWhy}); try again`
        : `the send ledger is damaged and cannot be read (${this.blockedWhy}); no send of a plugin that ran on another machine is counted until you check it in Walnut Health`)
    }
    const known = this.ops.get(opId)
    if (known) throw doorRefusal(`op ${opId} is ${known.state} already: never sent again`, known.state as KnownOpState)
    this.ops.set(opId, {
      id: opId, state: 'sending', at: new Date((this.deps.now ?? Date.now)()).toISOString(),
      ...(meta.pluginId ? { plugin: meta.pluginId } : {}), ...(meta.host ? { host: meta.host } : {}),
    })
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
      // Left as it is: never sent again, listed now, not only after a restart. A mail plugin tells the person itself; the others are told here.
      if (e?.state !== 'sending') return
      this.set(opId, 'unknown')
      if (!isMailPlugin(pluginOfOp(e))) void this.tell([this.ops.get(opId)!])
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

  /**
   * The person checked and starts the record again (a blocked ledger only: a good one is never wiped). The file is read
   * again first: when it reads now (or is recovered from its copy or its ids) everything it holds stays and only the block
   * goes; the ops are cleared only when the file is still damaged and nothing can be read from it. A file that cannot be
   * read at all just now is not reset (`SoloLedgerUnreadable`). `by` is kept in the file. What the permit left (its outcomes
   * in the data, its unresolved list) is taken in again.
   * @returns `kept`: the file read and its ops stand; `cleared`: it was damaged to the end and the record starts empty.
   */
  async reset(by: string): Promise<'kept' | 'cleared'> {
    if (!this.blockedWhy) throw new Error('the send ledger is not blocked: there is nothing to start again')
    const stamp = new Date((this.deps.now ?? Date.now)()).toISOString()
    const again = await loadSoloLedger(this.home, stamp)
    if (again.kind === 'blocked' && again.cause === 'error') throw new SoloLedgerUnreadable(again.why)
    this.ops.clear()
    if (again.kind !== 'blocked') for (const o of again.ops) this.ops.set(o.id, o.state === 'sending' ? { ...o, state: 'unknown', at: stamp } : o)
    this.takeInPermit(await permitKnowledge(this.home), stamp)
    this.resets = [...(again.kind === 'blocked' ? [] : again.resets), { by, at: stamp }]
    await this.write()
    this.blockedWhy = null
    this.blockedCause = null
    log.web.warn('solo send ledger: started again after the person checked', { by, kept: again.kind !== 'blocked' })
    await tellLedgerReset().catch(() => {})
    return again.kind === 'blocked' ? 'cleared' : 'kept'
  }

  /** The server stops: no begin is taken from now on, and the writes asked so far end (boot.ts closeSoloSendLedgers). */
  async close(): Promise<void> {
    this.closed = true
    await this.chain
  }

  /** Every write asked so far has ended (tests, a stop). */
  async settled(): Promise<void> {
    await this.chain
  }

  private set(opId: string, state: SoloOpState): void {
    const e = this.ops.get(opId)
    this.ops.set(opId, { ...(e ?? { id: opId }), id: opId, state, at: new Date((this.deps.now ?? Date.now)()).toISOString() })
    // A report no write keeps leaves the op `sending` on disk, which a restart reads as unknown: never sent again.
    void this.write().catch((err: unknown) => log.web.warn('solo send ledger: an outcome could not be written', { opId, error: (err as Error).message }))
  }

  /** Writes go one at a time, each of the ledger as it is when its turn comes. `onFail` runs before the next one starts. */
  private write(onFail?: () => void): Promise<void> {
    const run = this.chain.then(async () => {
      await writeSoloLedger(this.home, this.snapshot())
    })
    this.chain = run.then(() => {}, () => { onFail?.() })
    return run
  }

  private snapshot(): { version: 1; ops: SoloOp[]; resets?: SoloReset[] } {
    const cutoff = (this.deps.now ?? Date.now)() - OUTCOME_KEEP_MS
    for (const [id, o] of this.ops) if ((o.state === 'sent' || o.state === 'not-sent') && Date.parse(o.at) < cutoff) this.ops.delete(id)
    return { version: 1, ops: [...this.ops.values()].sort((a, b) => (a.id < b.id ? -1 : 1)), ...(this.resets.length ? { resets: this.resets } : {}) }
  }

  private async tell(ops: SoloOp[]): Promise<void> {
    try { await (this.deps.onUnknown ?? tellUnknownSends)(ops) } catch (err) {
      log.web.warn('solo send ledger: the person could not be told of sends with no known outcome', { ops: ops.length, error: (err as Error).message })
    }
  }
}
