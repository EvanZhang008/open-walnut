/**
 * A thread its reply's card line spoke for is not asked about by the status question of that turn
 * (experiment threads_reply_tag; src/core/sessions/status-thread-carded.ts, status-threads.ts
 * threadQuestionFor): that question's model pass is what the line saves. Every thread with no line
 * is still asked, so a line left out loses nothing; with the switch off the record is never read.
 */
import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'
import { withTimersStopped } from '../../helpers/wall-clock-cures.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-status-thread-carded'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { cardedNow, cardsWritten, CARD_WRITE_HOLD_MS, CARDS_WAIT_MAX_MS, noteCarded, queueCardWrite, resetCarded, SPOKEN_SHOWN_MAX, spokenPart } from '../../../src/core/sessions/status-thread-carded.js'
import { threadQuestionFor } from '../../../src/core/sessions/status-threads.js'
import { setThreadsKept } from '../../../src/core/org/threads-kept.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'

const FENCE = 'th-feec0de1'
const SEEDS = 'th-feec0de2'
const TASK = { id: 'lead-carded-1', org_role: 'lead' as const }
/** A task that keeps Threads: its question offers a new subject (FOR_USER_THREAD_NEW), a node's never does. */
const WORKER = { id: 'task-carded-2', threads_on: true }
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()

function fixture(): OrgThread[] {
  return [
    { id: FENCE, title: 'Orchard fence', titled: true, state: 'working', reply: 'Posts are in; the rails come Friday.', replyAt: ago(30), createdAt: ago(40), updatedAt: ago(30), by: `task:${TASK.id}`,
      messages: [{ id: 'tm-feec0de1', at: ago(40), text: 'How tall should the orchard fence be?', via: 'chat', answer: { text: 'Two metres keeps the deer out.', at: ago(30) } }] },
    { id: SEEDS, title: 'Spring seed order', titled: true, state: 'working', reply: 'Comparing two suppliers.', replyAt: ago(9), createdAt: ago(10), updatedAt: ago(9), by: `task:${TASK.id}`,
      messages: [{ id: 'tm-feec0de2', at: ago(10), text: 'ok, now order the seeds for spring', via: 'chat', answer: { text: 'On it: I compare two suppliers.', at: ago(9) } }] },
  ] as OrgThread[]
}

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  const dir = path.join(WALNUT_HOME, 'org', 'threads')
  await fs.mkdir(dir, { recursive: true })
  await fs.writeFile(path.join(dir, `${TASK.id}.json`), JSON.stringify({ version: 1, taskId: TASK.id, threads: fixture() }))
  await fs.writeFile(path.join(dir, `${WORKER.id}.json`), JSON.stringify({ version: 1, taskId: WORKER.id, threads: fixture().map((t) => ({ ...t, by: `task:${WORKER.id}` })) }))
})
afterAll(async () => { await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })
afterEach(() => { resetCarded(); setReplyTag(false); setThreadsKept(false) })

describe('the record of what a turn\'s card lines spoke for', () => {
  const threads = [{ id: FENCE, messages: [{ id: 'tm-1' }, { id: 'tm-2' }] }, { id: SEEDS, messages: [] }]

  it('a thread is spoken for while it holds nothing of his newer than the line saw', () => {
    noteCarded('t-1', [{ id: FENCE, upTo: 'tm-2' }, { id: SEEDS, upTo: '' }])
    expect([...cardedNow('t-1', threads)].sort()).toEqual([FENCE, SEEDS].sort())
    // He wrote in the fence thread since.
    expect([...cardedNow('t-1', [{ id: FENCE, messages: [{ id: 'tm-1' }, { id: 'tm-2' }, { id: 'tm-3' }] }, threads[1]])]).toEqual([SEEDS])
    // The line saw only the first message.
    noteCarded('t-1', [{ id: FENCE, upTo: 'tm-1' }])
    expect([...cardedNow('t-1', threads)]).toEqual([])
  })

  it('the next turn\'s end replaces it; a turn with no line clears it; another task has none', () => {
    noteCarded('t-1', [{ id: FENCE, upTo: 'tm-2' }])
    expect(cardedNow('t-2', threads).size).toBe(0)
    noteCarded('t-1', [{ id: SEEDS, upTo: '' }])
    expect([...cardedNow('t-1', threads)]).toEqual([SEEDS])
    noteCarded('t-1', [])
    expect(cardedNow('t-1', threads).size).toBe(0)
  })
})

describe('the status question after the turn', () => {
  it('asks about every open thread when no line spoke', async () => {
    setThreadsKept(true)
    setReplyTag(true)
    const { block, refs } = await threadQuestionFor(TASK)
    expect(block).toContain('"Orchard fence"')
    expect(block).toContain('"Spring seed order"')
    expect([...refs.values()].map((r) => r.id).sort()).toEqual([FENCE, SEEDS].sort())
  })

  it('leaves out the thread a line spoke for, and still asks the other', async () => {
    setThreadsKept(true)
    setReplyTag(true)
    noteCarded(TASK.id, [{ id: FENCE, upTo: 'tm-feec0de1' }])
    const { block, refs } = await threadQuestionFor(TASK)
    expect(block).not.toContain('"Orchard fence"')
    expect(block).toContain('"Spring seed order"')
    expect([...refs.values()].map((r) => r.id)).toEqual([SEEDS])
  })

  // 2026-11-26, a live trial: a job's thread had its working line in the reply, the question listed
  // the other threads and offered a new subject "none of these threads covers", and the session
  // opened a second thread for the same job.
  // The status answer opens no new subject at all now (explicit open: only thread_create opens one).
  it('a task is told which threads its reply already keeps, and is offered no new subject', async () => {
    setThreadsKept(true)
    setReplyTag(true)
    noteCarded(WORKER.id, [{ id: FENCE, upTo: 'tm-feec0de1' }])
    const { block, refs } = await threadQuestionFor(WORKER)
    expect([...refs.values()].map((r) => r.id)).toEqual([SEEDS])
    const kept = block.indexOf('Open threads your reply\'s card lines already keep (no line here): "Orchard fence".')
    expect(kept).toBeGreaterThan(-1)
    expect(block).not.toContain('FOR_USER_THREAD_NEW')
    // Named, never listed: it has no ref, so no line can be written for it here.
    expect(block).not.toMatch(/t\d+ "Orchard fence"/)
    expect(spokenPart([], (t) => t)).toBe('')
    const many = Array.from({ length: SPOKEN_SHOWN_MAX + 2 }, (_, i) => ({ id: `th-${i}`, title: `Bed ${i}` }))
    expect(spokenPart(many, (t) => t)).toMatch(new RegExp(`"Bed ${SPOKEN_SHOWN_MAX - 1}"; and 2 more\\.$`))
  })

  it('holds no thread block at all when a line spoke for every open thread', async () => {
    setThreadsKept(true)
    setReplyTag(true)
    noteCarded(TASK.id, [{ id: FENCE, upTo: 'tm-feec0de1' }, { id: SEEDS, upTo: 'tm-feec0de2' }])
    // No block, no thread asked about, and no refused line to tell on a row (toldRows, status-question.ts).
    expect(await threadQuestionFor(TASK)).toEqual({ block: '', refs: new Map(), toldRows: [] })
  })

  it('asks again about a thread whose line did not see his newest message', async () => {
    setThreadsKept(true)
    setReplyTag(true)
    noteCarded(TASK.id, [{ id: FENCE, upTo: 'tm-older' }, { id: SEEDS, upTo: 'tm-feec0de2' }])
    const { refs } = await threadQuestionFor(TASK)
    expect([...refs.values()].map((r) => r.id)).toEqual([FENCE])
  })

  it('switch off: the record is not read, and the question is as it was', async () => {
    setThreadsKept(true)
    const before = await threadQuestionFor(TASK)
    noteCarded(TASK.id, [{ id: FENCE, upTo: 'tm-feec0de1' }, { id: SEEDS, upTo: 'tm-feec0de2' }])
    const after = await threadQuestionFor(TASK)
    expect(after.block).toBe(before.block)
    expect([...after.refs.values()].map((r) => r.id).sort()).toEqual([FENCE, SEEDS].sort())
  })
})

// 2026-11-25, a real session: the line was in the reply and the question asked about its thread
// anyway, because the write came after something slower. The question now waits for the write.
describe('the question waits for the turn\'s card write', () => {
  const SID = 'sess-carded-1'
  const later = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

  it('a write on its way is waited for, and what it notes is read: the thread is left out', async () => {
    setThreadsKept(true)
    setReplyTag(true)
    void queueCardWrite(SID, async () => { await later(300); noteCarded(TASK.id, [{ id: FENCE, upTo: 'tm-feec0de1' }]) })
    const started = Date.now()
    const { refs } = await threadQuestionFor(TASK, undefined, { sessionId: SID })
    expect(Date.now() - started).toBeGreaterThanOrEqual(280)
    expect([...refs.values()].map((r) => r.id)).toEqual([SEEDS])
    // Done: the next question waits for nothing.
    expect(await cardsWritten(SID, 5)).toBe(true)
  })

  it('writes of one session run one after another, and the wait covers them all', async () => {
    const order: string[] = []
    void queueCardWrite(SID, async () => { await later(120); order.push('first') })
    void queueCardWrite(SID, async () => { order.push('second') })
    expect(await cardsWritten(SID)).toBe(true)
    expect(order).toEqual(['first', 'second'])
  })

  it('a write that fails is over: nothing waits for it, and the next one still runs', async () => {
    void queueCardWrite(SID, async () => { throw new Error('store busy') })
    let ran = false
    await queueCardWrite(SID, async () => { ran = true })
    expect(ran).toBe(true)
    expect(await cardsWritten(SID, 5)).toBe(true)
  })

  // Review 2026-11-25: one hung write held every later write of its session, with no bound.
  it('a write that hangs holds the next one at most its bound (the question\'s own wait), then the next one runs', async () => {
    expect(CARD_WRITE_HOLD_MS).toBe(CARDS_WAIT_MAX_MS)
    let finish = () => {}
    void queueCardWrite(SID, () => new Promise<void>((r) => { finish = r }), 60)
    let ran = false
    const next = queueCardWrite(SID, async () => { ran = true })
    await Promise.race([next, later(3_000)])
    expect(ran).toBe(true)
    // The hung write still runs: the question does not read it as written (2026-12-01).
    expect(await cardsWritten(SID, 5)).toBe(false)
    finish()
    await vi.waitFor(async () => expect(await cardsWritten(SID, 5)).toBe(true))
  })

  // 2026-12-01, production: the write held its chain its bound, the chain went on, and the question
  // read the write as done while its decision line was still being read; what the write then refused
  // reached the session only on a next message that never came.
  it('a write past its hold bound is still waited for; the question that goes on without it leaves a mark the write reads once', async () => {
    let finish = () => {}
    let heard: boolean[] = []
    void queueCardWrite(SID, async (wentOn) => {
      await new Promise<void>((r) => { finish = r })
      heard = [wentOn(), wentOn()]
    }, 20)
    await later(60)
    // Past its hold bound, still running: not written, and the mark is set.
    expect(await cardsWritten(SID, 20)).toBe(false)
    finish()
    await vi.waitFor(() => expect(heard).toEqual([true, false]))
    expect(await cardsWritten(SID, 5)).toBe(true)
  })

  // Review 2026-12-01: the mark was kept per session, so another turn's write that ended first read
  // the mark left for the slow one, and the slow one then heard nothing.
  it('the mark is the write\'s own: a later write the question never went on without reads none, the slow one still reads its own', async () => {
    let finish = () => {}
    const heard: Record<string, boolean> = {}
    void queueCardWrite(SID, async (wentOn) => {
      await new Promise<void>((r) => { finish = r })
      heard.slow = wentOn()
    }, 20)
    expect(await cardsWritten(SID, 30)).toBe(false)
    // The next turn's write, queued after that question went on: it runs once the slow one's hold ends, and ends first.
    await queueCardWrite(SID, async (wentOn) => { heard.next = wentOn() })
    expect(heard).toEqual({ next: false })
    finish()
    await vi.waitFor(() => expect(heard).toEqual({ next: false, slow: true }))
  })

  it('a write the question waited for to its end has no mark, and no write means no wait', async () => {
    let heard: boolean | undefined
    void queueCardWrite(SID, async (wentOn) => { await later(30); heard = wentOn() })
    expect(await cardsWritten(SID)).toBe(true)
    expect(heard).toBe(false)
    expect(await cardsWritten('sess-none', 5)).toBe(true)
  })

  it('a write that hangs is waited for at most its hung bound: a later question does not wait for it, and its mark goes', async () => {
    let finish!: () => void
    let heard: boolean | undefined
    void queueCardWrite(SID, async (wentOn) => {
      await new Promise<void>((r) => { finish = r })
      heard = wentOn()
    }, 20, 80)
    // Still running: this question goes on without it and leaves its mark.
    expect(await cardsWritten(SID, 40)).toBe(false)
    await later(120)
    // Past its hung bound: nothing waits for it any more. The write is still held and the bound
    // given is ten minutes, so a question that waited for it would never return.
    expect(await cardsWritten(SID, 600_000)).toBe(true)
    // When it ends at last, long after its turn, it tells nothing late: what it refused rides as before.
    finish()
    await vi.waitFor(() => expect(heard).toBe(false))
  })

  it('no write, another session\'s write, or no session named: no wait', async () => {
    // The other session's write is held until these questions have returned, and no timer fires
    // while they run: a question that waited for it, or for any bound, would never return.
    let finish!: () => void
    void queueCardWrite('sess-other', () => new Promise<void>((r) => { finish = r }))
    await withTimersStopped(async () => {
      expect(await cardsWritten(SID)).toBe(true)
      expect(await cardsWritten(undefined)).toBe(true)
      await threadQuestionFor(TASK)
    })
    finish()
  })

  it('at the bound the wait ends, and the question leaves no thread out: what an earlier turn noted is not trusted', async () => {
    setThreadsKept(true)
    setReplyTag(true)
    expect(CARDS_WAIT_MAX_MS).toBe(10_000)
    // The turn before spoke for both; this turn's write hangs.
    noteCarded(TASK.id, [{ id: FENCE, upTo: 'tm-feec0de1' }, { id: SEEDS, upTo: 'tm-feec0de2' }])
    let finish = () => {}
    void queueCardWrite(SID, () => new Promise<void>((r) => { finish = r }))
    expect(await cardsWritten(SID, 40)).toBe(false)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const asked = threadQuestionFor(TASK, undefined, { sessionId: SID })
      await vi.advanceTimersByTimeAsync(CARDS_WAIT_MAX_MS + 10)
      vi.useRealTimers()
      const { refs } = await asked
      expect([...refs.values()].map((r) => r.id).sort()).toEqual([FENCE, SEEDS].sort())
    } finally {
      vi.useRealTimers()
      finish()
    }
    // The write ended: what it noted counts again.
    await vi.waitFor(async () => expect((await threadQuestionFor(TASK, undefined, { sessionId: SID })).refs.size).toBe(0))
  })

  it('switch off: nothing queues a write, and a question with a session named is as it was', async () => {
    setThreadsKept(true)
    const before = await threadQuestionFor(TASK)
    expect(await threadQuestionFor(TASK, undefined, { sessionId: SID })).toEqual(before)
  })
})
