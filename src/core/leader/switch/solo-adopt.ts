/**
 * The leader switch is set up on a leader that counted placed plugins' sends with no switch (local-sends.ts): the
 * permit runtime takes every op of that ledger into the witnesses' record, through OpBook's own path (register it
 * with a majority, begin it, report its outcome), so any machine that leads after this one reads it back:
 *
 *   sent, not-sent   registered, begun, reported: the next renew carries the outcome (and the data keeps it, records.ts);
 *   unknown          registered and begun, never reported: a later holder reads "registered, no outcome" and never sends it.
 *
 * Until an op is in the record, a begin of its id is refused with its own state here (and `sendStatus` says it), so
 * nothing slips through while the permission is not yet held. A ledger that could not be read back (blocked) refuses
 * every begin until the person checks (resetSoloLedger): the permit never starts counting on a book it could not read.
 */
import type { OpEntry } from '../permit/types.js'
import { MAX_OP_ID_LENGTH, type OpStatus } from '../permit/ops.js'
import type { KnownOpState } from './doors.js'
import { SoloSendLedger, type SoloOp } from './local-sends.js'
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
  log(level: 'info' | 'warn', msg: string, data?: Record<string, unknown>): void
}

export interface SoloAdoption {
  /** Read the ledger and set what it holds as waiting to be registered. Never throws: what cannot be read blocks. */
  load(): Promise<void>
  /** Why a begin of `opId` is refused because of the ledger, or null. `state`: the op is known, never sent again. */
  refusal(opId: string): { why: string; state?: KnownOpState } | null
  /** Where an op the record does not hold yet stands, or null. */
  statusOf(opId: string): OpStatus | null
  /** The person checked: a blocked ledger starts again, and counted begins pass. False when it was not blocked. */
  reset(by: string): Promise<boolean>
  /** Ask for a step soon (while ops wait to be registered). */
  kick(): void
  /** Register what waits, if this runtime leads now. Ends with the ops it could not place still waiting. */
  step(): Promise<void>
  waiting(): number
}

export function soloAdoption(d: SoloAdoptionDeps): SoloAdoption {
  const pending = new Map<string, SoloOp>()
  /** Ids too long for a record: they stay known here for good. */
  const held = new Map<string, SoloOp>()
  let blockedWhy: string | null = null
  let ledger: SoloSendLedger | null = null
  let running = false
  const asState = (o: SoloOp): KnownOpState => (o.state === 'sent' || o.state === 'not-sent' ? o.state : 'unknown')

  const settle = (id: string, o: SoloOp): void => {
    if (o.state === 'sent' || o.state === 'not-sent') d.handle.client.reportOutcome(id, o.state === 'sent')
    else d.listUnknown({ id, state: 'registered', by: 'solo-send-ledger', nonce: 'solo' })
    pending.delete(id)
  }

  async function step(): Promise<void> {
    if (!pending.size || !d.leading()) return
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
        else if (st !== 'free' && st !== 'pending') pending.delete(id)
      }
    } catch (err) {
      // No permission now (a lease running out, a handover): the next lead tries again.
      d.log('info', 'leader permit: taking in the solo send ledger waits', { waiting: pending.size, error: (err as Error).message })
    }
    if (!pending.size) d.log('info', 'leader permit: every send the solo ledger counted is in the witnesses\' record')
  }

  return {
    async load() {
      ledger = await SoloSendLedger.open(d.home)
      blockedWhy = ledger.blocked()
      if (blockedWhy) { d.log('warn', 'leader permit: the solo send ledger could not be read back, so no counted send begins until the person checks', { why: blockedWhy }); return }
      const entries = ledger.entries()
      const outcomes = entries.filter((o) => o.state === 'sent' || o.state === 'not-sent').map((o): OpEntry => ({ id: o.id, state: o.state as 'sent' | 'not-sent', by: 'solo-send-ledger', nonce: 'solo' }))
      if (outcomes.length) recordOpOutcomes(d.home, outcomes)
      for (const o of entries) {
        if (o.id.length > MAX_OP_ID_LENGTH) held.set(o.id, o)
        else pending.set(o.id, o)
        if (o.state !== 'sent' && o.state !== 'not-sent') d.listUnknown({ id: o.id, state: 'registered', by: 'solo-send-ledger', nonce: 'solo' })
      }
    },
    refusal(opId) {
      if (blockedWhy) return { why: `the solo send ledger could not be read back (${blockedWhy}): no send is counted until you check it in Walnut Health` }
      const o = pending.get(opId) ?? held.get(opId)
      return o ? { why: `op ${opId} is ${asState(o)} already (the sends counted before the leader switch were set up say so): never sent again`, state: asState(o) } : null
    },
    statusOf(opId) {
      const o = pending.get(opId) ?? held.get(opId)
      return o ? asState(o) : null
    },
    kick() {
      if (!pending.size || running) return
      running = true
      void d.serial(step, 'solo ledger').catch(() => {}).finally(() => { running = false })
    },
    async reset(by) {
      if (!ledger || !blockedWhy) return false
      await ledger.reset(by)
      blockedWhy = null
      return true
    },
    step,
    waiting: () => pending.size,
  }
}
