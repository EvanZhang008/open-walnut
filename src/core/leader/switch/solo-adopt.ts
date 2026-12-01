/**
 * The leader switch is set up on a leader that counted placed plugins' sends with no switch (local-sends.ts): the
 * permit runtime takes every op of that ledger into the witnesses' record, through OpBook's own path (register it
 * with a majority, begin it, report its outcome), so any machine that leads after this one reads it back:
 *
 *   sent, not-sent   registered, begun, reported: the next renew carries the outcome (and the data keeps it, records.ts);
 *   unknown          registered and begun, never reported: a later holder reads "registered, no outcome" and never sends it.
 *
 * Only a ledger that exists is looked at (the file or its `.bak`), and it is only read: a leader with the switch that never
 * placed a plugin elsewhere writes nothing and waits for nothing here. When every op is in the record and the witnesses took
 * what was reported, the ledger is set aside as `.adopted-<time>` (local-sends-file.ts retireSoloLedger), so no later start
 * registers the ops again; a start before that takes in the same ops again, harmlessly.
 *
 * Until an op is in the record, a begin of its id is refused with its own state here (and `sendStatus` says it), so nothing
 * slips through while the permission is not yet held. A ledger that could not be read back (blocked) refuses the counted
 * begins of plugins placed on other machines (not the leader's own doors, plugins or routines) until the person checks
 * (reset) or, when the file only could not be read just now, until it reads again (every begin reads it again).
 */
import type { OpEntry } from '../permit/types.js'
import { MAX_OP_ID_LENGTH, type OpStatus } from '../permit/ops.js'
import type { KnownOpState } from './doors.js'
import { loadSoloLedger, retireSoloLedger, SoloLedgerUnreadable, soloLedgerExists, type SoloOp } from './local-sends-file.js'
import { tellLedgerBlocked, tellLedgerReadable, tellLedgerRecovered, tellLedgerReset, tellLedgerUnreadable } from './local-sends-notices.js'
import { recordOpOutcomes } from './records.js'
import { proposeAndWait, type PermitHandle } from './permit-ops.js'

const BATCH = 100

export interface SoloAdoptionDeps {
  home: string
  handle: PermitHandle
  /** This runtime holds the permission now. */
  leading(): boolean
  /** The runtime's one proposal queue. */
  serial<T>(fn: () => Promise<T>, label: string): Promise<T>
  /** An op taken in with no outcome: list it for the person now. */
  listUnknown(entry: OpEntry): void
  /** An op the witnesses hold as registered with no outcome while the ledger knows how it ended: report that (runtime.settleUnknownOp). */
  settleUnknown(opId: string, sent: boolean): boolean
  log(level: 'info' | 'warn', msg: string, data?: Record<string, unknown>): void
}

export interface SoloAdoption {
  /** Read the ledger, when there is one, and set what it holds as waiting to be registered. Never throws, never writes: what cannot be read blocks. */
  load(): Promise<void>
  /**
   * Why a begin of `opId` is refused because of the ledger, or null. `counted`: the begin comes from a plugin placed on another
   * machine (the only begins a blocked ledger refuses). `state`: the op is known, never sent again.
   */
  refusal(opId: string, o?: { counted?: boolean }): { why: string; state?: KnownOpState } | null
  /** Where an op the record does not hold yet stands, or null. */
  statusOf(opId: string): OpStatus | null
  /** The person checked: a blocked ledger starts again, and counted begins pass. 'none' when it was not blocked. */
  reset(by: string): Promise<'kept' | 'cleared' | 'none'>
  /** Ask for a step soon (while ops wait to be registered, or the ledger waits to be set aside). */
  kick(): void
  /** Register what waits, if this runtime leads now; set the ledger aside once every op is in. Ends with the ops it could not place still waiting. */
  step(): Promise<void>
  waiting(): number
}

export function soloAdoption(d: SoloAdoptionDeps): SoloAdoption {
  const pending = new Map<string, SoloOp>()
  /** Ids too long for a record: they stay known here for good (and the file stays). */
  const held = new Map<string, SoloOp>()
  let blockedWhy: string | null = null
  let blockedCause: 'damaged' | 'error' | null = null
  /** A ledger file (or its copy) was read and is not yet set aside. */
  let hasFile = false
  let running = false
  const asState = (o: SoloOp): KnownOpState => (o.state === 'sent' || o.state === 'not-sent' ? o.state : 'unknown')
  const unknownEntry = (id: string): OpEntry => ({ id, state: 'registered', by: 'solo-send-ledger', nonce: 'solo' })

  const settle = (id: string, o: SoloOp): void => {
    if (o.state === 'sent' || o.state === 'not-sent') d.handle.client.reportOutcome(id, o.state === 'sent')
    else d.listUnknown(unknownEntry(id))
    pending.delete(id)
  }

  const take = (ops: readonly SoloOp[]): void => {
    pending.clear()
    held.clear()
    const outcomes = ops.filter((o) => o.state === 'sent' || o.state === 'not-sent').map((o): OpEntry => ({ id: o.id, state: o.state as 'sent' | 'not-sent', by: 'solo-send-ledger', nonce: 'solo' }))
    if (outcomes.length) recordOpOutcomes(d.home, outcomes)
    for (const o of ops) {
      if (o.id.length > MAX_OP_ID_LENGTH) held.set(o.id, o)
      else pending.set(o.id, o)
      if (o.state !== 'sent' && o.state !== 'not-sent') d.listUnknown(unknownEntry(o.id))
    }
  }

  async function load(): Promise<void> {
    blockedWhy = null
    blockedCause = null
    if (!(await soloLedgerExists(d.home))) { hasFile = false; pending.clear(); held.clear(); return }
    const load = await loadSoloLedger(d.home, new Date().toISOString(), { readOnly: true })
    if (load.kind === 'blocked') {
      blockedWhy = load.why
      blockedCause = load.cause
      hasFile = true
      if (load.cause === 'damaged') {
        d.log('warn', 'leader permit: the solo send ledger could not be read back, so no send of a plugin placed on another machine begins until the person checks', { why: load.why })
        void tellLedgerBlocked(load.why).catch(() => {})
      } else {
        d.log('warn', 'leader permit: the solo send ledger could not be read just now; it is read again at the next send', { why: load.why })
        void tellLedgerUnreadable(load.why).catch(() => {})
      }
      return
    }
    void tellLedgerReadable().catch(() => {})
    hasFile = true
    if (load.kind === 'recovered') {
      d.log('warn', 'leader permit: the solo send ledger was damaged and is read back as far as it could be; nothing it knew is sent again', { ops: load.ops.length, fromBackup: load.fromPrev, scraped: load.scraped })
      void tellLedgerRecovered({ count: load.ops.length, fromBackup: load.fromPrev, scraped: load.scraped }).catch(() => {})
    }
    take(load.ops)
  }

  /** Every op is in the record and the witnesses took what was reported: the ledger is set aside. */
  async function finish(): Promise<void> {
    if (!hasFile || blockedWhy || pending.size || held.size || d.handle.client.opsWaiting()) return
    await retireSoloLedger(d.home)
    hasFile = false
    d.log('info', 'leader permit: every send the solo ledger counted is in the witnesses\' record; the ledger is set aside')
  }

  async function step(): Promise<void> {
    if (blockedCause === 'error') await load()
    if (!d.leading()) return
    if (pending.size) {
      const client = d.handle.client
      const ids = [...pending.keys()]
      try {
        const free = ids.filter((id) => { const st = client.opStatus(id); return st === 'free' || st === 'pending' })
        for (let i = 0; i < free.length; i += BATCH) {
          const r = await proposeAndWait(d.handle, (c) => c.registerOps(free.slice(i, i + BATCH)).record, 5_000)
          if (r && r.outcome !== 'chosen') return
        }
        for (const id of ids) {
          const o = pending.get(id)!
          const st = client.opStatus(id)
          if (st === 'registered') { client.beginSend(id); settle(id, o) }
          else if (st === 'sending') settle(id, o)
          // Registered at the witnesses by an earlier start of this machine that died before it reported: the ledger knows how it ended.
          else if (st === 'unknown') {
            if (o.state === 'sent' || o.state === 'not-sent') d.settleUnknown(id, o.state === 'sent')
            pending.delete(id)
          } else if (st !== 'free' && st !== 'pending') pending.delete(id)
        }
      } catch (err) {
        // No permission now (a lease running out, a handover): the next lead tries again.
        d.log('info', 'leader permit: taking in the solo send ledger waits', { waiting: pending.size, error: (err as Error).message })
      }
    }
    await finish()
  }

  return {
    load,
    refusal(opId, o = {}) {
      const known = pending.get(opId) ?? held.get(opId)
      if (known) return { why: `op ${opId} is ${asState(known)} already (the sends counted before the leader switch was set up say so): never sent again`, state: asState(known) }
      if (!blockedWhy || !o.counted) return null
      return {
        why: blockedCause === 'error'
          ? `the solo send ledger could not be read just now (${blockedWhy}): no send from another machine begins until it can be, try again`
          : `the solo send ledger could not be read back (${blockedWhy}): no send from another machine is counted until you check it in Walnut Health`,
      }
    },
    statusOf(opId) {
      const o = pending.get(opId) ?? held.get(opId)
      return o ? asState(o) : null
    },
    kick() {
      if ((!pending.size && !hasFile) || running) return
      running = true
      void d.serial(step, 'solo ledger').catch(() => {}).finally(() => { running = false })
    },
    async reset(by) {
      if (!blockedWhy) return 'none'
      const again = await loadSoloLedger(d.home, new Date().toISOString())
      if (again.kind === 'blocked' && again.cause === 'error') throw new SoloLedgerUnreadable(again.why)
      blockedWhy = null
      blockedCause = null
      if (again.kind === 'blocked') {
        // Still damaged to the end, and the person checked: the record starts empty, the damaged file is set aside.
        pending.clear()
        held.clear()
        await retireSoloLedger(d.home)
        hasFile = false
      } else {
        take(again.ops)
      }
      d.log('warn', 'leader permit: the solo send ledger was started again after the person checked', { by, kept: again.kind !== 'blocked' })
      await tellLedgerReset().catch(() => {})
      return again.kind === 'blocked' ? 'cleared' : 'kept'
    },
    step,
    waiting: () => pending.size,
  }
}
