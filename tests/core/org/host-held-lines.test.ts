/**
 * His lines a host still holds for a session it runs (src/core/org/host-held-lines.ts): the
 * leader's ledger of the rows it handed, the copy each host turn end takes of it, and every way it
 * fails closed. Real sessions.sqlite in a test home; the host's facts are emitted on the bus as the
 * leader's channel says them (source 'host-channel'). Invented bakery data.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-host-held-lines'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { bus, EventNames } from '../../../src/core/event-bus.js'
import { closeDb, getDb } from '../../../src/core/session-db.js'
import { composeHinted, renderHintBlock } from '../../../src/core/hints/hint-format.js'
import { noteHostJudged, _resetJudgeOfForTesting } from '../../../src/core/sessions/judge-of.js'
import { _resetSessionTrackerForTesting, createSessionRecord, updateSessionRecord } from '../../../src/core/session-tracker.js'
import { ALL_THREADS, HELD_KEEP_MS, fencedWholeForTesting, forgetHeldOnHost, heldOnHost, noteHeldOnHost, noteHostReportsLines, resetHostHeldForTesting, startHostHeldLines } from '../../../src/core/org/host-held-lines.js'
import { noteLinesTold, resetLinesTold } from '../../../src/core/org/lines-told.js'
import { queuedLines, queuedUnread } from '../../../src/core/org/reply-queued.js'

const SID = 'a11ce000-0000-4000-8000-00000000b4c1'
const HOST = 'oven-box'
const OVEN = 'th-0000000000a1'
const RYE = 'th-0000000000b2'
let n = 0
const row = (thread: string, words: string) => ({
  id: `qm-1796400000000-${String(++n).padStart(6, '0')}`,
  message: composeHinted(words, { before: [renderHintBlock('threads', `filed under thread ${thread} "Oven plan"`)], after: [] }),
  enqueuedAt: new Date(Date.UTC(2026, 11, 5, 9, 0, n)).toISOString(),
})
const fact = (name: string, data: Record<string, unknown>, late = false) => bus.emit(name, { sessionId: SID, ...data }, ['*'], { source: 'host-channel', ...(late ? { late: true } : {}) })
/** The host's turn end: its event's trace, as the hook payload carries it. */
function turnEnd(late = false): string {
  let trace = ''
  bus.subscribe('test-trace', (e) => { trace = e.traceId }, { global: true, interest: [EventNames.SESSION_RESULT] })
  fact(EventNames.SESSION_RESULT, { result: 'done', isError: false }, late)
  bus.unsubscribe('test-trace')
  return trace
}
const ids = (m: Map<string, { id: string }[]>, thread: string) => (m.get(thread) ?? []).map((l) => l.id)
/** The rows held (gone marks left out: held-gone.test.ts). */
const stored = () => (getDb()!.prepare('SELECT id FROM session_host_held WHERE gone IS NULL ORDER BY id').all() as Array<{ id: string }>).map((r) => r.id)
let stop: () => void = () => {}

beforeEach(async () => {
  closeDb()
  _resetSessionTrackerForTesting()
  _resetJudgeOfForTesting()
  resetHostHeldForTesting()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  getDb()
  noteHostJudged(SID, HOST)
  noteHostReportsLines(HOST, true)
  stop = startHostHeldLines()
})
afterEach(() => { stop(); resetHostHeldForTesting(); closeDb() })

describe('a host that says each line\'s rows: the turn end fences only the rows it still held', () => {
  it('q1 running, q2 and q3 queued: at q1\'s end only q2 and q3 are held, at q2\'s only q3', async () => {
    const [q1, q2, q3] = [row(OVEN, 'How many loaves?'), row(OVEN, 'And rolls?'), row(OVEN, 'Seeded mix in?')]
    await noteHeldOnHost(SID, [q1, q2, q3])
    fact(EventNames.SESSION_USER_LINE, { uuid: 'u1', rowIds: [q1.id] })
    const t1 = turnEnd()
    // The next line starts in the same batch, after the end: the end's copy still holds q2.
    fact(EventNames.SESSION_USER_LINE, { uuid: 'u2', rowIds: [q2.id] })
    const t2 = turnEnd()
    expect(ids(heldOnHost(SID, HOST, t1), OVEN)).toEqual([q2.id, q3.id])
    expect(ids(heldOnHost(SID, HOST, t2), OVEN)).toEqual([q3.id])
    expect(heldOnHost(SID, HOST, t1).has(ALL_THREADS)).toBe(false)
    // The leader's own reader merges them, by the trace the hook hands it.
    expect(ids(await queuedLines(SID, { trace: t1 }), OVEN)).toEqual([q2.id, q3.id])
    expect(fencedWholeForTesting()).toEqual({ no_copy: 0, unreadable: 0, no_host: 0, no_line_rows: 0 })
  })

  // After a cut link the next turn's answer can be stored before this end's words are filed: the question then had an answer, and this end took it for its own.
  it('a row held at an end was not read by that turn, even once a later turn answered its message; one it let go was', async () => {
    const [q1, q2] = [row(OVEN, 'Rye or wheat?'), row(OVEN, 'How long does it bake?')]
    noteHeldOnHost(SID, [q1, q2])
    fact(EventNames.SESSION_USER_LINE, { uuid: 'u1', rowIds: [q1.id] })
    const t1 = turnEnd()
    fact(EventNames.SESSION_USER_LINE, { uuid: 'u2', rowIds: [q2.id] })
    const t2 = turnEnd()
    const messages = [q1, q2].map((q, i) => ({ id: q.id, key: q.id, text: q.message, at: q.enqueuedAt, via: 'chat', answer: { at: new Date(Date.UTC(2026, 11, 5, 9, 5, i)).toISOString(), text: 'Forty minutes.' } }))
    const unread = async (trace?: string) => { const lines = await queuedLines(SID, trace ? { trace } : {}); return messages.map((m) => queuedUnread({ id: OVEN, messages } as never, lines, m as never)) }
    expect(await unread(t1)).toEqual([false, true])
    expect(await unread(t2)).toEqual([false, false])
    expect(await unread()).toEqual([false, false])
  })

  it('words of a held line shown to the next turn were not in the turn that ended, though its end is filed after them; shown before that end, they were', async () => {
    const q = row(OVEN, 'How long does it bake?')
    noteHeldOnHost(SID, [q])
    const trace = turnEnd()
    const m = { id: q.id, key: q.id, text: q.message, at: q.enqueuedAt, via: 'chat', answer: { at: new Date().toISOString(), text: 'Forty minutes.' } }
    noteLinesTold(SID, [m as never])
    const unread = async (endedAt: number) => queuedUnread({ id: OVEN, messages: [m] } as never, await queuedLines(SID, { trace, endedAt: new Date(endedAt).toISOString() }), m as never)
    expect(await unread(Date.now() - 60_000)).toBe(true)
    // Shown again by a later turn, the first time is the one that counts.
    noteLinesTold(SID, [m as never])
    expect(await unread(Date.now() + 1000)).toBe(false)
    resetLinesTold()
  })

  it('a row leaves when it left the host\'s queue another way, never when it was only parked', async () => {
    const [a, b, c] = [row(OVEN, 'a'), row(OVEN, 'b'), row(RYE, 'c')]
    await noteHeldOnHost(SID, [a, b, c])
    fact(EventNames.SESSION_QUEUE_LEFT, { messageIds: [a.id, b.id], exits: { [a.id]: { step: 'removed' }, [b.id]: { step: 'parked', why: 'folder gone' } } })
    fact(EventNames.SESSION_QUEUED_CANCELLED, { messageIds: [c.id] })
    expect(ids(heldOnHost(SID, HOST), OVEN)).toEqual([b.id])
    expect(heldOnHost(SID, HOST).has(RYE)).toBe(false)
  })

  it('his message held as chat is named by its row id; a host that does not say its rows names none', async () => {
    const chat = { ...row(OVEN, 'x'), message: composeHinted('How long should the dough rest?', { before: [renderHintBlock('threads', 'his message (#4) is chat until a thread takes it.')], after: [] }) }
    await noteHeldOnHost(SID, [chat])
    expect([...heldOnHost(SID, HOST).values()].flat().map((l) => l.id)).toEqual([chat.id])
    const t1 = turnEnd()
    expect([...heldOnHost(SID, HOST, t1).values()].flat().map((l) => l.id)).toEqual([chat.id])
    fact(EventNames.SESSION_USER_LINE, { uuid: 'u1', rowIds: [chat.id] })
    expect(heldOnHost(SID, HOST).size).toBe(0)
    noteHostReportsLines(HOST, false)
    const other = { ...chat, id: 'qm-1796400000000-dough2' }
    await noteHeldOnHost(SID, [other])
    expect(heldOnHost(SID, HOST).size).toBe(0)
  })

  it('a row with no thread of his is not kept', async () => {
    await noteHeldOnHost(SID, [{ id: 'qm-1796400000000-plain1', message: 'a peer note', enqueuedAt: new Date().toISOString() }])
    expect(heldOnHost(SID, HOST).size).toBe(0)
    expect(stored()).toEqual([])
  })
})

describe('fail closed', () => {
  // Review M2 round 1, P3 (F3): a Claude CLI's delivery is its write into a CLI that may be busy.
  it('a host whose service does not say line rows: each thread with a row fenced whole, a delivery takes none, its line start does; one log row per turn end', async () => {
    noteHostReportsLines(HOST, false)
    const [q1, q2] = [row(OVEN, 'How many loaves?'), row(OVEN, 'And rolls?')]
    await noteHeldOnHost(SID, [q1, q2])
    fact(EventNames.SESSION_MESSAGES_DELIVERED, { count: 1, messageIds: [q1.id] })
    fact(EventNames.SESSION_MESSAGES_DELIVERED, { count: 1, messageIds: [q2.id] })
    const t = turnEnd()
    const at = heldOnHost(SID, HOST, t)
    expect(ids(at, OVEN)).toEqual([q1.id, q2.id, ''])
    expect(at.has(ALL_THREADS)).toBe(false)
    heldOnHost(SID, HOST, t); heldOnHost(SID, HOST, t)
    expect(fencedWholeForTesting().no_line_rows).toBe(1)
    fact(EventNames.SESSION_USER_LINE, { uuid: 'u1', rowIds: [q1.id, q2.id] })
    expect(heldOnHost(SID, HOST).size).toBe(0)
    // With nothing held, a turn end fences nothing and logs nothing.
    heldOnHost(SID, HOST, turnEnd())
    expect(fencedWholeForTesting().no_line_rows).toBe(1)
  })

  // Review M2 round 1, P1 (F2): the host's report reads not-running for a moment while a line is written.
  it('a report that flickers while a busy CLI is written to: the line written mid-turn is still held at that turn\'s end', async () => {
    const [q1, q2] = [row(OVEN, 'How many loaves?'), row(OVEN, 'And rolls?')]
    await noteHeldOnHost(SID, [q1, q2])
    fact(EventNames.SESSION_USER_LINE, { uuid: 'u1', rowIds: [q1.id] })
    noteHostReportsLines(HOST, false)
    fact(EventNames.SESSION_MESSAGES_DELIVERED, { count: 1, messageIds: [q2.id] })
    noteHostReportsLines(HOST, true)
    expect(ids(heldOnHost(SID, HOST, turnEnd()), OVEN)).toEqual([q2.id])
  })

  // Review M2 round 1, P2 (F1): the host takes an id once, so a row it said it started is never held again.
  it('a row the host said it started, handed again (its send put back and sent once more): not kept again', async () => {
    const q1 = row(OVEN, 'How many loaves?')
    await noteHeldOnHost(SID, [q1])
    fact(EventNames.SESSION_USER_LINE, { uuid: 'u1', rowIds: [q1.id] })
    forgetHeldOnHost(SID, [q1.id])
    await noteHeldOnHost(SID, [q1])
    const [t1, t2] = [turnEnd(), turnEnd()]
    expect(ids(heldOnHost(SID, HOST, t1), OVEN)).toEqual([])
    expect(ids(heldOnHost(SID, HOST, t2), OVEN)).toEqual([])
    expect(stored()).toEqual([])
    // A row the host let go (cancelled, left its queue) the same.
    const q2 = row(OVEN, 'And rolls?')
    await noteHeldOnHost(SID, [q2])
    fact(EventNames.SESSION_QUEUED_CANCELLED, { messageIds: [q2.id] })
    await noteHeldOnHost(SID, [q2])
    expect(heldOnHost(SID, HOST).size).toBe(0)
  })

  it('one turn\'s end said twice, the second after the next line started: each copy is what its own event saw', async () => {
    const [q1, q2] = [row(OVEN, 'How many loaves?'), row(OVEN, 'And rolls?')]
    await noteHeldOnHost(SID, [q1, q2])
    fact(EventNames.SESSION_USER_LINE, { uuid: 'u1', rowIds: [q1.id] })
    const first = turnEnd()
    fact(EventNames.SESSION_USER_LINE, { uuid: 'u2', rowIds: [q2.id] })
    const again = turnEnd()
    expect(ids(heldOnHost(SID, HOST, first), OVEN)).toEqual([q2.id])
    // The second says nothing of q2 any more: the card lines of a turn end heard again read none of
    // its words (session-hooks/derive/session.ts heardBefore), so nothing is filed from it.
    expect(ids(heldOnHost(SID, HOST, again), OVEN)).toEqual([])
  })

  it('a session of an engine with no line lifecycle (ACP): the same', async () => {
    await createSessionRecord(SID, 'task-oven', 'Bakery', WALNUT_HOME)
    await updateSessionRecord(SID, { engine: 'codex' } as never)
    const q1 = row(OVEN, 'How many loaves?')
    await noteHeldOnHost(SID, [q1])
    expect(heldOnHost(SID, HOST, turnEnd()).get(OVEN)!.some((l) => l.id === '')).toBe(true)
    // Its rows go as they are delivered: one still held at the end went to no turn before it.
    expect(heldOnHost(SID, HOST, turnEnd()).get(OVEN)!.filter((l) => l.later).map((l) => l.id)).toEqual([q1.id])
    fact(EventNames.SESSION_MESSAGES_DELIVERED, { count: 1, messageIds: [q1.id] })
    expect(heldOnHost(SID, HOST).size).toBe(0)
  })

  it('a Claude CLI\'s delivery (its write) never takes a row: only its line start does', async () => {
    const q1 = row(OVEN, 'How many loaves?')
    await noteHeldOnHost(SID, [q1])
    fact(EventNames.SESSION_MESSAGES_DELIVERED, { count: 1, messageIds: [q1.id] })
    expect(ids(heldOnHost(SID, HOST), OVEN)).toEqual([q1.id])
  })

  it('a late turn end is copied like a live one; one whose copy is gone fences every thread, logged with why', async () => {
    const q1 = row(OVEN, 'a')
    await noteHeldOnHost(SID, [q1])
    // Read back late, its facts still come in the host's order: its copy holds the row it held then.
    const late = heldOnHost(SID, HOST, turnEnd(true))
    expect(late.has(ALL_THREADS)).toBe(false)
    expect(ids(late, OVEN)).toEqual([q1.id])
    expect(heldOnHost(SID, HOST, 'no-such-trace').has(ALL_THREADS)).toBe(true)
    expect(fencedWholeForTesting()).toEqual({ no_copy: 1, unreadable: 0, no_host: 0, no_line_rows: 0 })
  })
})

describe('the ledger survives a restart and stays bounded', () => {
  it('a restart reads the rows back from the store', async () => {
    const [q1, q2] = [row(OVEN, 'a'), row(OVEN, 'b')]
    await noteHeldOnHost(SID, [q1, q2])
    resetHostHeldForTesting(); noteHostReportsLines(HOST, true)
    fact(EventNames.SESSION_USER_LINE, { uuid: 'u1', rowIds: [q1.id] })
    expect(ids(heldOnHost(SID, HOST, turnEnd()), OVEN)).toEqual([q2.id])
  })

  it('the same line handed again after a restart is one row, not two', async () => {
    const q1 = row(OVEN, 'a')
    await noteHeldOnHost(SID, [q1])
    resetHostHeldForTesting(); noteHostReportsLines(HOST, true)
    await noteHeldOnHost(SID, [q1])
    expect(stored()).toEqual([q1.id])
    expect(ids(heldOnHost(SID, HOST), OVEN)).toEqual([q1.id])
  })

  it('a send that failed: the rows went back to this queue and leave the ledger (memory and store)', async () => {
    const q1 = row(OVEN, 'a')
    await noteHeldOnHost(SID, [q1])
    forgetHeldOnHost(SID, [q1.id])
    expect(heldOnHost(SID, HOST).size).toBe(0)
    await vi.waitFor(() => { expect(stored()).toEqual([]) })
  })

  it('a deleted session\'s rows leave; a session moved to another host keeps them, fenced whole until that host says line rows', async () => {
    const q1 = row(OVEN, 'a')
    await noteHeldOnHost(SID, [q1])
    noteHostJudged(SID, 'other-box')
    expect(heldOnHost(SID, 'other-box', turnEnd()).get(OVEN)!.some((l) => l.id === '')).toBe(true)
    bus.emit(EventNames.SESSION_DELETED, { sessionIds: [SID] }, ['*'], { source: 'api' })
    expect(heldOnHost(SID, 'other-box').size).toBe(0)
    await vi.waitFor(() => { expect(stored()).toEqual([]) })
  })

  it('one store write per hand-over, measured beside the hand-over record the same send already writes', async () => {
    const { noteLinesHanded } = await import('../../../src/core/session-channel/handed-sessions.js')
    const rows = Array.from({ length: 200 }, (_, i) => row(OVEN, `step ${i}`))
    const t0 = performance.now()
    for (const r of rows.slice(0, 100)) await noteHeldOnHost(SID, [r])
    const held = (performance.now() - t0) / 100
    const t1 = performance.now()
    for (const r of rows.slice(100)) await noteLinesHanded(SID, [r.id])
    const handed = (performance.now() - t1) / 100
    expect(stored()).toHaveLength(100)
    console.log(`[host-held-lines] per hand-over: held ${held.toFixed(2)} ms, handed ${handed.toFixed(2)} ms`)
  })

  it('rows a day old are swept on the first read after a start, 10,000 of them included', async () => {
    const old = Date.now() - HELD_KEEP_MS - 1000
    const put = getDb()!.prepare('INSERT INTO session_host_held (id, sid, thread, at, kept) VALUES (?, ?, ?, ?, ?)')
    getDb()!.transaction(() => { for (let i = 0; i < 10_000; i++) put.run(`qm-old-${i}`, SID, OVEN, new Date(old).toISOString(), old) })()
    const fresh = row(RYE, 'b')
    put.run(fresh.id, SID, RYE, fresh.enqueuedAt, Date.now())
    resetHostHeldForTesting(); noteHostReportsLines(HOST, true)
    const t0 = performance.now()
    const now = heldOnHost(SID, HOST)
    const readMs = performance.now() - t0
    expect(now.has(OVEN)).toBe(false)
    expect(ids(now, RYE)).toEqual([fresh.id])
    await vi.waitFor(() => { expect(stored()).toEqual([fresh.id]) })
    console.log(`[host-held-lines] first read with 10,000 stale rows: ${readMs.toFixed(1)} ms`)
  })
})
