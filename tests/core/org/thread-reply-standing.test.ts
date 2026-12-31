/**
 * The one rule for "his last message has no reply" (src/core/org/thread-reply-standing.ts).
 * 2026-11-30: a working thread whose node rewrote its summary hours after his five follow-ups (in
 * turns he did not start, so no answer was filed under any of them) was still read as unanswered:
 * reminded every 30 minutes for good, the notice aging "his last message" by the node's own last
 * write, and thread_get counting all five as having no answer.
 */
import { describe, it, expect } from 'vitest'
import { hisLastUnanswered, replyStanding, summaryBehindHim } from '../../../src/core/org/thread-reply-standing.js'
import { owedQuestions } from '../../../src/core/org/thread-owed.js'
import { overdueLine, REPLY_DUE_MS, shownToHim, summaryUnread, threadOverdue } from '../../../src/core/org/thread-view.js'
import { threadRecheckBody, threadsDueRecheck } from '../../../src/core/org/thread-recheck.js'
import { mergeThreads, normalizeThreads, stampLegacyReplyAt, type OrgThread } from '../../../src/core/org/threads-model.js'
import { listForQuestion } from '../../../src/core/sessions/status-thread-question.js'
import { releaseThreadsReader } from '../../helpers/release-threads-reader.js'

const T0 = Date.parse('2026-11-30T04:00:00Z')
const MIN = 60_000
const HOUR = 60 * MIN
const iso = (ms: number) => new Date(T0 + ms).toISOString()
const NONE: ReadonlySet<string> = new Set()

const msg = (i: number, at: number, extra: Record<string, unknown> = {}) => ({
  id: `tm-00000000000${i}`, at: iso(at), text: `and the seedlings, part ${i}?`, via: 'follow-up', ...extra,
})

/** The reported shape: five follow-ups with no filed answer, the node's summary written four hours after the last. */
function reported(over: Partial<OrgThread> = {}): OrgThread {
  return {
    id: 'th-0a0a0a0a0a01', title: 'Repot the seedlings', state: 'working', createdAt: iso(-5 * HOUR),
    messages: [msg(1, -4 * HOUR), msg(2, -3 * HOUR), msg(3, -2 * HOUR), msg(4, -HOUR), msg(5, 0)],
    reply: 'Repotting is half done; the trays wait for the compost delivery.', replyAt: iso(4 * HOUR), reply_by: 'task:gardener',
    updatedAt: iso(4 * HOUR), by: 'task:gardener',
    ...over,
  } as OrgThread
}

describe('his last message answered by a summary written after it (the reported shape)', () => {
  it('is answered, and no message counts as having no answer', () => {
    const t = reported()
    expect(replyStanding(t)).toEqual({ hisAt: iso(0), repliedAt: iso(4 * HOUR), summaryRepliedAt: iso(4 * HOUR), summaryBehind: false, unanswered: false })
    expect(hisLastUnanswered(t)).toBe(false)
    expect(summaryBehindHim(t)).toBe(false)
    // The work goes on: the summary of a working card says so, and his questions wait with it (thread-status5.ts unansweredOf). Once it is answered they do not.
    expect(owedQuestions(t).length).toBe(5)
    expect(owedQuestions(reported({ state: 'answered' })).length).toBe(0)
  })

  it('is quiet: overdue without "no reply", not shown to him, and its card line says nothing new', () => {
    const t = reported()
    const now = T0 + 4 * HOUR + REPLY_DUE_MS + 31 * MIN
    const o = threadOverdue(t, now)!
    expect(o).toMatchObject({ why: 'reply', unanswered: false, since: iso(4 * HOUR) })
    expect(o.hisAt).toBeUndefined()
    expect(shownToHim(t, NONE, now)).toBe(false)
    expect(overdueLine(t, 'Gardener', now)).toMatch(/^Nothing new from Gardener/)
    // The node called it answered: nothing of his waits, so it is never woken for it. At work the summary only tells how it goes: his questions wait, and it is told.
    for (const later of [0, 8 * HOUR, 48 * HOUR]) expect(threadsDueRecheck([reported({ state: 'answered' })], now + later)).toEqual([])
    expect(threadsDueRecheck([t], now)).toHaveLength(1)
  })
})

describe('his last message with no reply', () => {
  it('a summary older than his message: unanswered, the plain clock, the notice ages his message', () => {
    // His last message at T0; the summary 10 minutes before it; a title write of the node's at T0+3h20m.
    const t = reported({ replyAt: iso(-10 * MIN), updatedAt: iso(3 * HOUR + 20 * MIN), title: 'Repot the seedlings (trays)' })
    expect(replyStanding(t)).toMatchObject({ hisAt: iso(0), unanswered: true, summaryBehind: true })
    expect(owedQuestions(t).length).toBe(5)
    expect(owedQuestions({ ...t, state: 'answered' }).map((q) => q.id)).toEqual([t.messages[4]!.id])
    const now = T0 + 4 * HOUR
    const o = threadOverdue(t, now)!
    expect(o).toMatchObject({ unanswered: true, hisAt: iso(0), since: iso(3 * HOUR + 20 * MIN) })
    expect(threadsDueRecheck([t], now)).toHaveLength(1)
    const body = threadRecheckBody([{ thread: t, overdue: o }], now)
    expect(body).toContain('his last message (4 hours ago) has no reply on this thread')
    expect(body).not.toContain('40 minutes ago')
    expect(overdueLine(t, 'Gardener', now + REPLY_DUE_MS)).toMatch(/^No reply from Gardener/)
    expect(shownToHim(t, NONE, now + REPLY_DUE_MS)).toBe(true)
  })

  it('a thread with no summary at all: unanswered on the plain 30 minute clock', () => {
    const t = reported({ reply: undefined, replyAt: undefined, reply_by: undefined, updatedAt: iso(0), by: 'human' })
    expect(hisLastUnanswered(t)).toBe(true)
    expect(owedQuestions(t).length).toBe(5)
    expect(threadOverdue(t, T0 + REPLY_DUE_MS - MIN)).toBeNull()
    expect(threadOverdue(t, T0 + REPLY_DUE_MS)).toMatchObject({ unanswered: true, hisAt: iso(0) })
  })

  it('a filed answer newer than his message answers it', () => {
    const messages = [msg(1, -HOUR), msg(2, 0, { answer: { at: iso(2 * MIN), text: 'The trays are in.' } })]
    const t = reported({ messages, reply: undefined, replyAt: undefined, reply_by: undefined } as Partial<OrgThread>)
    expect(replyStanding(t)).toMatchObject({ unanswered: false, repliedAt: iso(2 * MIN), summaryBehind: true })
    // At work, the one before it still waits; handed back, that answer stands for both.
    expect(owedQuestions(t).map((q) => q.id)).toEqual([messages[0]!.id])
    expect(owedQuestions({ ...t, state: 'answered' }).length).toBe(0)
  })

  it('a node write that did not touch the summary after his message leaves it unanswered', () => {
    // Its state and title moved at T0+2h (updatedAt); the summary kept its time from before him.
    const t = reported({ replyAt: iso(-2 * HOUR), updatedAt: iso(2 * HOUR), state: 'working' })
    expect(hisLastUnanswered(t)).toBe(true)
    expect(threadOverdue(t, T0 + 2 * HOUR + REPLY_DUE_MS)).toMatchObject({ unanswered: true, hisAt: iso(0) })
  })

  it('his own edit never counts: a summary he wrote, or a write of his', () => {
    expect(hisLastUnanswered(reported({ reply_by: 'human', by: 'human' }))).toBe(true)
    expect(summaryBehindHim(reported({ reply_by: 'human' }))).toBe(true)
    // A summary from before `replyAt` existed whose last change was his: no time for it at all.
    expect(hisLastUnanswered(reported({ replyAt: undefined, reply_by: undefined, by: 'human' }))).toBe(true)
  })

  it('a thread he never wrote in has no message of his to answer', () => {
    const t = reported({ messages: [] })
    expect(replyStanding(t)).toMatchObject({ hisAt: '', unanswered: false, summaryBehind: false })
    expect(owedQuestions(t).length).toBe(0)
  })
})

describe('a message a merge brought under a summary written before it came (review of 2026-11-30)', () => {
  const file = (fromMsg: Record<string, unknown>) => normalizeThreads({
    version: 1, taskId: 'task-garden', threads: [
      { id: 'th-0b0b0b0b0b01', title: 'Greenhouse vents', titled: true, state: 'working', createdAt: iso(-3 * HOUR), updatedAt: iso(HOUR), by: 'task:gardener',
        messages: [{ id: 'tm-0b0b0b0b0b01', at: iso(-3 * HOUR), text: 'are the vents open?', via: 'chat', sid: 'sid-garden' }],
        reply: 'Both vents open at 25 degrees.', replyAt: iso(HOUR), reply_by: 'task:gardener' },
      { id: 'th-0b0b0b0b0b02', title: 'Vent motor', titled: true, state: 'working', createdAt: iso(0), updatedAt: iso(0), by: 'human',
        messages: [{ id: 'tm-0b0b0b0b0b02', at: iso(0), text: 'which motor do the vents use?', via: 'chat', sid: 'sid-garden', ...fromMsg }] },
    ],
  }, 'task-garden')
  const merged = (f: ReturnType<typeof file>, opts: Parameters<typeof mergeThreads>[5] = {}) =>
    mergeThreads(f, 'th-0b0b0b0b0b02', 'th-0b0b0b0b0b01', 'task:gardener', iso(2 * HOUR), opts).thread

  it('reads unanswered: the summary was written before the message reached the thread', () => {
    const t = merged(file({}))
    expect(t.messages.find((m) => m.id === 'tm-0b0b0b0b0b02')?.arrivedAt).toBe(iso(2 * HOUR))
    expect(replyStanding(t)).toMatchObject({ unanswered: true, summaryBehind: true, hisAt: iso(0) })
    expect(owedQuestions({ ...t, state: 'answered' }).map((q) => q.id)).toEqual(['tm-0b0b0b0b0b02'])
  })

  it('a message that carried its own filed answer in is unchanged', () => {
    const t = merged(file({ answer: { at: iso(10 * MIN), text: 'The small one.' } }))
    expect(t.messages.find((m) => m.id === 'tm-0b0b0b0b0b02')?.arrivedAt).toBeUndefined()
    expect(hisLastUnanswered(t)).toBe(false)
  })

  it('a merge written by the reply that answers it (its turn) leaves it answered', () => {
    const turn = { sid: 'sid-garden', upTo: iso(2 * HOUR), after: iso(-MIN) }
    const t = merged(file({}), { replyTurn: turn })
    expect(t.messages.find((m) => m.id === 'tm-0b0b0b0b0b02')?.arrivedAt).toBeUndefined()
    expect(hisLastUnanswered(t)).toBe(false)
  })
})

describe('a summary from before replyAt existed', () => {
  it('is never his reply, and the stamp does not fix a later state write in as one', () => {
    const raw = reported({ replyAt: undefined, reply_by: undefined, updatedAt: iso(HOUR), by: 'task:gardener' })
    expect(hisLastUnanswered(raw)).toBe(true)
    const stamped = stampLegacyReplyAt({ version: 1, taskId: 'task-garden', threads: [raw] } as never).threads[0]
    expect(stamped.replyAt! < iso(0)).toBe(true)
    expect(hisLastUnanswered(stamped)).toBe(true)
    // Older than his last message, the node's last change still stands in.
    const before = reported({ replyAt: undefined, reply_by: undefined, updatedAt: iso(-30 * MIN), by: 'task:gardener' })
    expect(stampLegacyReplyAt({ version: 1, taskId: 'task-garden', threads: [before] } as never).threads[0].replyAt).toBe(iso(-30 * MIN))
  })
})

describe('a summary with no time gets one at the next write on its node', () => {
  const stamp = (over: Partial<OrgThread>) => {
    const was = reported({ replyAt: undefined, reply_by: undefined, by: undefined, ...over })
    return { was, is: stampLegacyReplyAt({ version: 1, taskId: 'task-garden', threads: [was] } as never).threads[0] }
  }
  it('stays read where he wrote after it: the time is no news', () => {
    const { was, is } = stamp({ createdAt: iso(-2 * HOUR), messages: [msg(1, -HOUR)] as never })
    expect([summaryUnread(was), summaryUnread(is)]).toEqual([false, false])
    expect(is.entriesRead?.description).toBe(is.replyAt)
    // The node writes a new one: that is news.
    expect(summaryUnread({ ...is, reply: 'The hedge is cut.', replyAt: iso(HOUR) })).toBe(true)
  })
  it('with no word of his after it nothing says he read it, and it gets no mark', () => {
    const { is } = stamp({ createdAt: iso(-HOUR), messages: [msg(1, -HOUR)] as never })
    expect(is.entriesRead).toBeUndefined()
    expect(summaryUnread(is)).toBe(true)
  })
})

describe('the status question lists a thread whose newest message is still in the session\'s queue', () => {
  it('fenced at the newest message the turn read, so its line writes no summary over the unread one', () => {
    const t = reported({ messages: [msg(1, -HOUR, { answer: { at: iso(-50 * MIN), text: 'Soon.' } }), msg(2, 0)] } as Partial<OrgThread>)
    const f = { version: 1, taskId: 'task-garden', threads: [t] } as never
    expect(listForQuestion(f, [t]).listed[0].upTo).toBe('tm-000000000002')
    // His second message still waits in the queue (its row, by its words): the turn read up to the first.
    const queued = (text: string) => new Map([[t.id, [{ id: 'qm-row', sid: 'sess-garden', text, at: iso(0) }]]])
    expect(listForQuestion(f, [t], new Map(), new Set(), queued('and the seedlings, part 2?')).listed[0].upTo).toBe('tm-000000000001')
    // A row it cannot place: the newest answered message, as the thread-wide fence read.
    expect(listForQuestion(f, [t], new Map(), new Set(), queued('words filed nowhere here')).listed[0].upTo).toBe('tm-000000000001')
  })

  it('two unanswered messages, only the second still queued: fenced at the first, which the turn read', () => {
    const t = reported({ messages: [msg(1, -HOUR, { answer: { at: iso(-50 * MIN), text: 'Soon.' } }), msg(2, -10 * MIN), msg(3, 0)] } as Partial<OrgThread>)
    const f = { version: 1, taskId: 'task-garden', threads: [t] } as never
    const queued = new Map([[t.id, [{ id: 'qm-row', sid: 'sess-garden', text: 'and the seedlings, part 3?', at: iso(0) }]]])
    expect(listForQuestion(f, [t], new Map(), new Set(), queued).listed[0].upTo).toBe('tm-000000000002')
  })
})

describe('arrivedAt, back and forth with the last release', () => {
  const reader = releaseThreadsReader('arrivedAt')
  /** A thread whose second message a merge brought in an hour after he wrote it. */
  const written = () => ({ version: 1, taskId: 'task-garden', threads: [reported({ messages: [msg(1, -HOUR), msg(2, 0, { arrivedAt: iso(HOUR) })] } as Partial<OrgThread>)] })

  it('the new reader keeps it and drops a malformed one', () => {
    const back = normalizeThreads(JSON.parse(JSON.stringify(written())), 'task-garden')
    expect(back.threads[0].messages[1].arrivedAt).toBe(iso(HOUR))
    const bad = written()
    ;(bad.threads[0].messages[1] as { arrivedAt?: unknown }).arrivedAt = 5
    expect(normalizeThreads(JSON.parse(JSON.stringify(bad)), 'task-garden').threads[0].messages[1].arrivedAt).toBeUndefined()
  })

  it.skipIf(!reader)('the release opens the new file with every message as it was, and what it writes back reads the same', async () => {
    const old = await import(reader!) as { normalizeThreads: (raw: unknown, taskId: string) => { threads: OrgThread[] } }
    const f = written()
    const read = old.normalizeThreads(JSON.parse(JSON.stringify(f)), 'task-garden')
    expect(read.threads[0].messages.map((m) => m.id)).toEqual(f.threads[0].messages.map((m) => m.id))
    expect(read.threads[0].reply).toBe(f.threads[0].reply)
    const again = normalizeThreads(JSON.parse(JSON.stringify(read)), 'task-garden')
    expect(again.threads[0].messages[1].arrivedAt).toBe(iso(HOUR))
    expect(hisLastUnanswered(again.threads[0])).toBe(hisLastUnanswered(f.threads[0] as OrgThread))
  })
})
