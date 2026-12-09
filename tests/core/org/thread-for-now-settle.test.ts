/**
 * The turn end's settle of the threads his chat messages opened (src/core/org/thread-for-now.ts
 * settleForNow), on a real threads store. Invented garden data.
 *
 * 2026-12-09, production: a session answered the Stop check's hold with the apart line in a message
 * after the one it held; its placement must be read from every message of the turn, the newest
 * reason winning over a plain line, and never lost to a later plain one. And a thread whose message
 * of his the ending turn never read (still in the session's queue, or filed after the end) keeps its
 * mark for the turn that reads it: an end that never saw it does not judge or clear it.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-for-now-settle'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { emptyThreads, fileMessage, type OrgThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { readThreads, writeThreadsFor } from '../../../src/core/org/threads-store.js'
import { setOneMatter } from '../../../src/core/org/thread-one-matter.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { apartIn, settleForNow, unreadByTurn } from '../../../src/core/org/thread-for-now.js'
import { setAuditReadOverride } from '../../../src/core/org/thread-audit-call.js'
import type { CardTag } from '../../../src/lib/card-tag.js'
import { log } from '../../../src/logging/index.js'

const SID = 'sess-garden-settle'
const T0 = Date.parse('2026-12-09T09:00:00.000Z')
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
let n = 0

/** A node with his answered question on the hedge, and his new message that opened a thread this turn (at minute 40). */
async function node(): Promise<{ taskId: string; hedge: string; fresh: string }> {
  n += 1
  const taskId = `garden-settle-${n}`
  const one = fileMessage(emptyThreads(taskId), { text: 'When should the beech hedge be trimmed?', via: 'chat', sid: SID, at: at(0) })
  const f1: ThreadsFile = { ...one.file, threads: one.file.threads.map((t) => ({ ...t, state: 'answered' as const, forNow: undefined })) }
  const two = fileMessage(f1, { text: 'Which compost suits the tomato beds?', via: 'chat', sid: SID, at: at(40) })
  expect(two.thread.forNow).toBe(at(40))
  await writeThreadsFor(taskId, () => ({ file: two.file, out: undefined }))
  return { taskId, hedge: one.thread.id, fresh: two.thread.id }
}
const threadOf = async (taskId: string, id: string): Promise<OrgThread> => (await readThreads(taskId)).threads.find((t) => t.id === id)!
const rows = (taskId: string) => vi.mocked(log.task.info).mock.calls.filter(([m, d]) => m === 'one matter: placed' && (d as { taskId?: string }).taskId === taskId).map(([, d]) => d as Record<string, unknown>)
const plain = (id: string) => `Well-rotted garden compost, dug in a month before.\n\n<walnut-card thread="${id}" state="answered" title="Tomato compost"/>`
const apartLine = (id: string) => `<walnut-card thread="${id}" state="answered" title="Tomato compost" apart="the soil of the tomato beds, not the hedge"/>`
/** The turn that read his message: it started at minute 30 and ended at minute 50. */
const turn = { sid: SID, after: at(30), upTo: at(50) }

beforeAll(async () => { closeThreadsDb(); await fs.rm(WALNUT_HOME, { recursive: true, force: true }); setOneMatter(true); setReplyTag(true); vi.spyOn(log.task, 'info') })
afterEach(() => { vi.mocked(log.task.info).mockClear() })
afterAll(async () => { setOneMatter(false); setReplyTag(false); vi.restoreAllMocks(); _resetThreadsBackendForTesting(undefined); closeThreadsDb(); await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

describe('the placement is read from every message of the turn', () => {
  it('the held reply had a plain line, its answer to the hold the apart line: kept apart, the mark gone, one row', async () => {
    const { taskId, hedge, fresh } = await node()
    await settleForNow({ taskId, sessionId: SID, reply: apartLine(fresh), replies: [plain(fresh), apartLine(fresh)], stopRan: true, after: at(30), turn, judge: true })
    const t = await threadOf(taskId, fresh)
    expect(t.forNow).toBeUndefined()
    expect(t.apart).toMatchObject({ reason: 'the soil of the tomato beds, not the hedge', from: [hedge] })
    expect(rows(taskId)).toEqual([expect.objectContaining({ provisional: fresh, by: 'session', how: 'apart' })])
  })

  it('the apart line in an earlier message and a plain line for it last: the reason stands', async () => {
    const { taskId, fresh } = await node()
    const last = plain(fresh)
    await settleForNow({ taskId, sessionId: SID, reply: last, replies: [apartLine(fresh), last], stopRan: true, after: at(30), turn, judge: false })
    const t = await threadOf(taskId, fresh)
    expect(t.forNow).toBeUndefined()
    expect(t.apart?.reason).toBe('the soil of the tomato beds, not the hedge')
    expect(rows(taskId)).toEqual([expect.objectContaining({ provisional: fresh, by: 'session', how: 'apart' })])
  })

  it('a mark that reads as an earlier turn\'s still takes the apart line this turn gave', async () => {
    const { taskId, fresh } = await node()
    await settleForNow({ taskId, sessionId: SID, reply: apartLine(fresh), stopRan: true, after: at(40), turn: { sid: SID, after: at(40), upTo: at(50) }, judge: true })
    expect((await threadOf(taskId, fresh)).apart?.reason).toBe('the soil of the tomato beds, not the hedge')
    expect(rows(taskId).map((r) => [r.by, r.how])).toEqual([['session', 'apart']])
  })

  it('an older apart reason never wins over a newer merge line for it that the store refused', async () => {
    const { taskId, hedge, fresh } = await node()
    const merge = `<walnut-card thread="${fresh}" merge="${hedge}"/>`
    await settleForNow({ taskId, sessionId: SID, reply: merge, replies: [apartLine(fresh), merge], stopRan: true, after: at(30), turn, judge: false })
    const t = await threadOf(taskId, fresh)
    expect(t.apart).toBeUndefined()
    expect(rows(taskId).map((r) => r.how)).toEqual(['interrupted'])
  })

  it('the walk back stops at the newest line that joins or puts it under another', () => {
    const id = 'th-tomato'
    const why = { thread: id, apart: 'the soil of the tomato beds, not the hedge' } as CardTag
    expect(apartIn([why], id)).toBe(why.apart)
    expect(apartIn([why, { thread: id, merge: 'th-hedge' } as CardTag], id)).toBeNull()
    expect(apartIn([why, { thread: id, under: 'th-hedge' } as CardTag], id)).toBeNull()
    expect(apartIn([{ thread: id, merge: 'th-hedge' } as CardTag, why], id)).toBe(why.apart)
    expect(apartIn([why, { thread: 'th-other', merge: 'th-hedge' } as CardTag], id)).toBe(why.apart)
  })
})

describe('a thread whose judge an earlier end started is that end\'s until the verdict is written or dropped', () => {
  let release!: () => void
  let calls = 0
  beforeEach(() => {
    calls = 0
    const gate = new Promise<void>((r) => { release = r })
    process.env.WALNUT_FOR_NOW_JUDGE_MS = '60000'
    // The judge stays out until the test lets it answer; it answers nothing (no_answer: the thread stays its own).
    setAuditReadOverride('join', async () => { calls += 1; await gate; return '' })
  })
  afterEach(() => { release(); setAuditReadOverride('join', null); delete process.env.WALNUT_FOR_NOW_JUDGE_MS })

  it('a second end, whether its mark reads as this turn\'s or an earlier one\'s: no second judge, no clear, one row', async () => {
    const { taskId, fresh } = await node()
    await settleForNow({ taskId, sessionId: SID, reply: plain(fresh), stopRan: false, after: at(30), turn, judge: true })
    await vi.waitFor(() => expect(calls).toBe(1))
    // Called before the first end's write ran (the same `after`), then after it (the mark reads stale).
    await settleForNow({ taskId, sessionId: SID, reply: 'The helper finished its notes.', stopRan: false, after: at(30), turn, judge: true })
    await settleForNow({ taskId, sessionId: SID, reply: 'The helper finished its notes.', stopRan: false, after: at(40), turn: { sid: SID, after: at(40), upTo: at(55) }, judge: true })
    expect(calls).toBe(1)
    expect((await threadOf(taskId, fresh)).forNow).toBe(at(40))
    expect(rows(taskId)).toEqual([])
    release()
    await vi.waitFor(async () => expect((await threadOf(taskId, fresh)).forNow).toBeUndefined())
    expect(rows(taskId)).toEqual([expect.objectContaining({ provisional: fresh, by: 'walnut', verdict: 'no_answer', how: 'own' })])
    expect(calls).toBe(1)
  })

  it('a second end gives the apart line meanwhile: the session\'s reason is written in the verdict\'s place, one row', async () => {
    const { taskId, hedge, fresh } = await node()
    await settleForNow({ taskId, sessionId: SID, reply: plain(fresh), stopRan: false, after: at(30), turn, judge: true })
    await settleForNow({ taskId, sessionId: SID, reply: apartLine(fresh), stopRan: true, after: at(40), turn: { sid: SID, after: at(40), upTo: at(55) }, judge: true })
    expect((await threadOf(taskId, fresh)).forNow).toBe(at(40))
    release()
    await vi.waitFor(async () => expect((await threadOf(taskId, fresh)).forNow).toBeUndefined())
    expect((await threadOf(taskId, fresh)).apart).toMatchObject({ reason: 'the soil of the tomato beds, not the hedge', from: [hedge] })
    expect(rows(taskId)).toEqual([expect.objectContaining({ provisional: fresh, by: 'session', how: 'apart' })])
    expect(calls).toBe(1)
  })

  it('once the verdict is written, the next end settles it again as usual', async () => {
    const { taskId, fresh } = await node()
    await settleForNow({ taskId, sessionId: SID, reply: plain(fresh), stopRan: false, after: at(30), turn, judge: true })
    release()
    await vi.waitFor(() => expect(rows(taskId)).toHaveLength(1))
    // A mark set again on it (a newer message of his there) is the next end's to settle.
    await writeThreadsFor(taskId, (cur) => ({ file: { ...cur, threads: cur.threads.map((t) => (t.id === fresh ? { ...t, forNow: at(40) } : t)) }, out: undefined }))
    await settleForNow({ taskId, sessionId: SID, reply: 'The helper finished its notes.', stopRan: false, after: at(45), turn: { sid: SID, after: at(45), upTo: at(55) }, judge: true })
    expect((await threadOf(taskId, fresh)).forNow).toBeUndefined()
    expect(rows(taskId).map((r) => r.how)).toEqual(['own', 'stale'])
  })
})

describe('a thread whose message the ending turn never read keeps its mark for the turn that reads it', () => {
  it('his message still in the session\'s queue: no judge, no clear, one row', async () => {
    const { taskId, fresh } = await node()
    const msg = (await threadOf(taskId, fresh)).messages[0]!
    await settleForNow({ taskId, sessionId: SID, reply: 'The helper finished its notes.', stopRan: false, after: at(30), turn: { ...turn, queued: [msg.id] }, judge: false })
    expect((await threadOf(taskId, fresh)).forNow).toBe(at(40))
    expect(rows(taskId)).toEqual([expect.objectContaining({ provisional: fresh, by: 'none', how: 'unread' })])
  })

  it('his message filed after the turn ended: kept for the next turn', async () => {
    const { taskId, fresh } = await node()
    await settleForNow({ taskId, sessionId: SID, reply: 'The helper finished its notes.', stopRan: false, after: at(30), turn: { sid: SID, after: at(30), upTo: at(35) }, judge: false })
    expect((await threadOf(taskId, fresh)).forNow).toBe(at(40))
    expect(rows(taskId).map((r) => r.how)).toEqual(['unread'])
  })

  it('the session answered the hold with apart while his message still counts as queued: placed all the same', async () => {
    const { taskId, fresh } = await node()
    const msg = (await threadOf(taskId, fresh)).messages[0]!
    await settleForNow({ taskId, sessionId: SID, reply: apartLine(fresh), replies: [plain(fresh), apartLine(fresh)], stopRan: true, after: at(30), turn: { ...turn, queued: [msg.id] }, judge: true })
    expect((await threadOf(taskId, fresh)).apart?.reason).toBe('the soil of the tomato beds, not the hedge')
    expect((await threadOf(taskId, fresh)).forNow).toBeUndefined()
    expect(rows(taskId).map((r) => [r.by, r.how])).toEqual([['session', 'apart']])
  })

  it('the same with the whole turn fenced (queuedAll): placed all the same', async () => {
    const { taskId, fresh } = await node()
    await settleForNow({ taskId, sessionId: SID, reply: apartLine(fresh), stopRan: true, after: at(30), turn: { ...turn, queuedAll: true }, judge: true })
    expect((await threadOf(taskId, fresh)).apart?.reason).toBe('the soil of the tomato beds, not the hedge')
    expect(rows(taskId).map((r) => [r.by, r.how])).toEqual([['session', 'apart']])
  })

  it('the rule: read when any message of his there was read; a thread with none of his is never "unread"', () => {
    const m = (id: string, min: number) => ({ id, at: at(min), sid: SID, text: 'x', via: 'chat' as const })
    expect(unreadByTurn({ messages: [m('tm-a', 40)] }, { sid: SID, upTo: at(50) })).toBe(false)
    expect(unreadByTurn({ messages: [m('tm-a', 40)] }, { sid: SID, upTo: at(50), queued: ['tm-a'] })).toBe(true)
    expect(unreadByTurn({ messages: [m('tm-a', 40), m('tm-b', 45)] }, { sid: SID, upTo: at(50), queued: ['tm-b'] })).toBe(false)
    expect(unreadByTurn({ messages: [m('tm-a', 40)] }, { sid: SID, upTo: at(50), queuedAll: true })).toBe(true)
    expect(unreadByTurn({ messages: [m('tm-a', 55)] }, { sid: SID, upTo: at(50) })).toBe(true)
    expect(unreadByTurn({ messages: [{ ...m('tm-a', 40), sid: 'other' }] }, { sid: SID, upTo: at(50) })).toBe(false)
  })
})
