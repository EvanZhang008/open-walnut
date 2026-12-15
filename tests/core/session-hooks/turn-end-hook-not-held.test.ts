/**
 * The turn-end filing hook (session-hooks/builtins.ts turnCompleteTriageHook) never holds its dispatch
 * on work that waits in a line of its own: a late end's transcript read (LATE_READS_AT_ONCE per host,
 * org/turn-lines-durable.ts) and a card write (its session's queue, sessions/status-thread-carded.ts).
 * It starts that work, detaches it (session-hooks/detached-turn-work.ts) and returns.
 *
 * 2026-12-15 02:07:53Z, production: a host link came back with 31 late turn ends of 23 sessions in
 * two seconds; the hook awaited each end's place in the read line, and 47 of them were logged as
 * `hook "turn-complete-triage" failed on onTurnComplete` (its 30 s bound) while their filings went on
 * and were all written by 02:08:52Z. Here every read and every write is held: each way an end the
 * hook detaches arrives (a late result, a late settle, a withheld end) must still return, and once
 * they are let go every end is written and a late session's writes go in the order its ends happened.
 * A branch that awaits held work fails. Invented garden data.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-turn-end-hook-not-held'))

/** Every card write the hook makes: the session and the end's words, each held until let go. */
const writes: Array<{ sid: string; reply: string | undefined }> = []
let letWritesGo!: () => void
let writesHeld = new Promise<void>((r) => { letWritesGo = r })
vi.mock('../../../src/core/org/reply-card.js', async (orig) => ({
  ...(await orig<typeof import('../../../src/core/org/reply-card.js')>()),
  turnEndedWith: vi.fn(async (given: { sessionId: string; reply: string | undefined }) => {
    await writesHeld
    writes.push({ sid: given.sessionId, reply: given.reply })
    return undefined
  }),
}))

import { EventNames } from '../../../src/core/event-bus.js'
import { turnCompleteTriageHook } from '../../../src/core/session-hooks/builtins.js'
import { detachedTurnWorkRunning, detachedTurnWorkSettled } from '../../../src/core/session-hooks/detached-turn-work.js'
import { resetTurnEnds } from '../../../src/core/sessions/turn-ends.js'
import { resetTurnEndsHeard } from '../../../src/core/org/turn-end-late.js'
import { _setTranscriptReadForTesting } from '../../../src/core/org/turn-lines-durable.js'
import type { Task } from '../../../src/core/types.js'

const task = { id: 'garden-held', title: 'Water the beds', status: 'todo', phase: 'IN_PROGRESS', threads_on: true } as Task
const sid = (k: number) => `5e55104a-0000-4000-8000-${String(k).padStart(12, '0')}`
const T0 = Date.UTC(2026, 11, 15, 1, 0)
const words = (k: number, n: number) => `Bed ${n} of row ${k} is watered.\n\n<walnut-card thread="th-00000000${String(k).padStart(2, '0')}c${n}" state="answered" latest="Bed ${n}: watered"/>`

/** Every transcript read is held until let go (a slow link). */
let reads = 0
let letReadsGo!: () => void
let readsHeld = new Promise<void>((r) => { letReadsGo = r })

type Way = { name: string; payload: (k: number, n: number) => Record<string, unknown> }
const base = (k: number, n: number) => ({ taskId: task.id, task, sessionId: sid(k), session: undefined, result: words(k, n), turnIndex: n, isPlanSession: false, traceId: `trace-${k}-${n}` })
/** Each way an end arrives whose work the hook detaches. */
const WAYS: Way[] = [
  { name: 'a late result', payload: (k, n) => ({ ...base(k, n), late: true, event: EventNames.SESSION_RESULT, timestamp: new Date(T0 + n * 60_000).toISOString() }) },
  { name: 'a late settle', payload: (k, n) => ({ ...base(k, n), late: true, event: EventNames.SESSION_STATUS_CHANGED, settledBy: 'settle', timestamp: new Date(T0 + n * 60_000).toISOString() }) },
  { name: 'a withheld end', payload: (k, n) => ({ ...base(k, n), withheld: true, event: EventNames.SESSION_RESULT, settledBy: 'followup-result', timestamp: new Date(T0 + n * 60_000).toISOString() }) },
]

beforeEach(() => {
  writes.length = 0; reads = 0
  // Each case's ends are judged on their own, never against the ends a case before recorded.
  resetTurnEnds(); resetTurnEndsHeard()
  writesHeld = new Promise<void>((r) => { letWritesGo = r })
  readsHeld = new Promise<void>((r) => { letReadsGo = r })
  _setTranscriptReadForTesting({ read: async () => { reads += 1; await readsHeld; return null }, hostOf: () => 'clouddev' })
})
afterEach(async () => { letReadsGo(); letWritesGo(); await detachedTurnWorkSettled() })
afterAll(() => { _setTranscriptReadForTesting(null) })

/** Whether `p` settles within `ms` of real time (its reads and writes held all along). */
async function settlesWithin(p: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const out = await Promise.race([p.then(() => true), new Promise<boolean>((r) => { timer = setTimeout(() => r(false), ms) })])
  clearTimeout(timer)
  return out
}

describe('the turn-end filing hook detaches queued work', () => {
  for (const way of WAYS) {
    it(`${way.name}: 31 ends of 23 sessions return while every read and write is held`, async () => {
      const ends = [...Array.from({ length: 23 }, (_, k) => ({ k, n: 1 })), ...Array.from({ length: 8 }, (_, k) => ({ k, n: 2 }))]
      const hooks = Promise.all(ends.map(({ k, n }) => turnCompleteTriageHook.handler!(way.payload(k, n) as never)))
      // A hook that waits for held work never settles: the bound is only how long a loaded worker may take.
      expect(await settlesWithin(hooks, 20_000), 'the hook waited for held work').toBe(true)
      // The work itself was started and detached, not dropped.
      expect(detachedTurnWorkRunning()).toBe(ends.length)
      expect(writes).toEqual([])
      letReadsGo(); letWritesGo()
      await detachedTurnWorkSettled()
      expect(writes.length).toBe(ends.length)
      // A late session's ends are written in the order they ended (inEndOrder; a withheld end's order is its card queue's, not this mock's).
      if (way.name !== 'a withheld end') for (let k = 0; k < 8; k++) {
        const mine = writes.filter((w) => w.sid === sid(k)).map((w) => w.reply)
        expect(mine).toEqual([words(k, 1), words(k, 2)])
      }
    }, 60_000)
  }

  it('a late end does read its transcript (the held read is the one the hook no longer waits for)', async () => {
    await turnCompleteTriageHook.handler!(WAYS[0]!.payload(40, 1) as never)
    await vi.waitFor(() => { expect(reads).toBeGreaterThan(0) }, { timeout: 2_000 })
  })
})
