/**
 * His follow-up on a matter an open thread holds joins that thread (experiment threads_followup_joins,
 * src/core/org/thread-followup-joins.ts), on a real threads store, each door that would hang his
 * message's thread under an open one: a card line's under= in the turn answering him (joinLines; the
 * whole turn end and thread_update branch_of: tests/e2e/thread-followup-joins.test.ts). A separate
 * piece of work the session names, a parent waiting on his decision, a later turn, his own move and
 * another writer still branch; with the switch off every door is as before. Walnut's own reads (the
 * turn end's judge reading BRANCH, its read of a new thread) are no door: they never merge (2026-12-15).
 * Invented garden data.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-followup-joins'))

import { WALNUT_HOME } from '../../../src/constants.js'
import '../../../src/core/config-manager.js'
import { setExperimentConfigReader } from '../../../src/core/experimental-cache.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { emptyThreads, fileMessage, type OrgThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { patchThread, readThreads, writeThreadsFor } from '../../../src/core/org/threads-store.js'
import { setOneMatter } from '../../../src/core/org/thread-one-matter.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { setThreadsLayers } from '../../../src/core/org/thread-layers-switch.js'
import { apartOf, settleForNow } from '../../../src/core/org/thread-for-now.js'
import { setAuditReadOverride } from '../../../src/core/org/thread-audit-call.js'
import { fileUnderOpen, resetLayersAutoForTests } from '../../../src/core/org/thread-layers-auto.js'
import { FOLLOW_UP_JOINED_LOG, followUpJoinTarget, followUpThread, joinLines, namesSeparateWork, sessionBranchJoins, takeJoinedBranch } from '../../../src/core/org/thread-followup-joins.js'
import { readCardTags } from '../../../src/lib/card-tag.js'
import { ridingLine } from '../../../src/core/sessions/status-riding.js'
import { log } from '../../../src/logging/index.js'

const SID = 'sess-garden-followup'
const T0 = Date.parse('2026-12-10T09:00:00.000Z')
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const turn = { sid: SID, after: at(30), upTo: at(50) }
let n = 0
let switches: Record<string, boolean> = {}

/**
 * A chat message no reply line takes gets no for-now mark of its own now (threads_chat_first graduated):
 * the mark these doors read is built here as old data, as a store written before still holds it.
 */
const forNowOld = (r: ReturnType<typeof fileMessage>, mark: string): ReturnType<typeof fileMessage> => {
  expect(r.thread.forNow).toBeUndefined()
  const thread = { ...r.thread, forNow: mark }
  return { ...r, thread, file: { ...r.file, threads: r.file.threads.map((t) => (t.id === thread.id ? thread : t)) } }
}

/** A node with his answered thread on the hedge, and his follow-up that opened a thread this turn (minute 40). `hedge` patches the hedge thread. */
async function node(hedge: Partial<OrgThread> = {}): Promise<{ taskId: string; hedge: string; fresh: string }> {
  n += 1
  const taskId = `garden-followup-${n}`
  const one = fileMessage(emptyThreads(taskId), { text: 'When should the beech hedge be trimmed?', via: 'chat', sid: SID, at: at(0) })
  const f1: ThreadsFile = { ...one.file, threads: one.file.threads.map((t) => ({ ...t, state: 'answered' as const, forNow: undefined, ...hedge })) }
  const two = forNowOld(fileMessage(f1, { text: 'And how low can the beech go in spring?', via: 'chat', sid: SID, at: at(40) }), at(40))
  await writeThreadsFor(taskId, () => ({ file: two.file, out: undefined }))
  return { taskId, hedge: one.thread.id, fresh: two.thread.id }
}
const threadOf = async (taskId: string, id: string): Promise<OrgThread> => (await readThreads(taskId)).threads.find((t) => t.id === id)!
const joinedRows = (taskId: string) => vi.mocked(log.task.info).mock.calls.filter(([m, d]) => m === FOLLOW_UP_JOINED_LOG && (d as { taskId?: string }).taskId === taskId).map(([, d]) => d as Record<string, unknown>)
const line = (id: string, under: string) => `The beech takes a hard cut to a foot in early spring.\n\n<walnut-card thread="${id}" state="answered" title="Beech height" under="${under}"/>`
const BY = (taskId: string) => `task:${taskId}` as const
/** The session's answer already written on thread `id` (as thread_update reply writes it), before any join. */
const answerOn = (taskId: string, id: string, reply: string, min: number) => writeThreadsFor(taskId, (cur) => ({ file: { ...cur, threads: cur.threads.map((t) => (t.id === id ? { ...t, reply, replyAt: at(min), reply_by: BY(taskId) } : t)) }, out: undefined }))
const HEDGE_ANSWER = { reply: 'Trim the beech hedge in late August.', replyAt: at(5) } as Partial<OrgThread>
/**
 * Thread `id` as one the node opened with words of its own, no for-now mark on any: Walnut's file read places
 * only such threads (threads_agent_files, always on since 2026-12-19: a thread holding his message is the agent's to place).
 */
const nodeOpened = (taskId: string, id: string) => writeThreadsFor(taskId, (cur) => ({
  file: { ...cur, threads: cur.threads.map((t) => (t.id === id
    ? { ...t, forNow: undefined, by: BY(taskId), messages: [], opener: { text: t.messages[0]?.text ?? t.title, at: t.createdAt, from: 'node' as const, by: BY(taskId) } }
    : { ...t, forNow: undefined })) },
  out: undefined,
}))

beforeAll(async () => {
  closeThreadsDb(); await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  setOneMatter(true); setReplyTag(true); setThreadsLayers(true)
  setExperimentConfigReader(async () => ({ experimental: switches }))
  vi.spyOn(log.task, 'info')
})
// Threads on (inferred from its parts) turns on every part in its set: agent_files is held off here, as Walnut's reads place threads of his words only with it off.
beforeEach(() => { switches = { threads_layers: true, threads_followup_joins: true, threads_layers_auto: true, threads_agent_files: false } })
afterEach(() => { vi.mocked(log.task.info).mockClear(); setAuditReadOverride('join', null); setAuditReadOverride('file', null); resetLayersAutoForTests() })
afterAll(async () => { setOneMatter(false); setReplyTag(false); setThreadsLayers(false); vi.restoreAllMocks(); _resetThreadsBackendForTesting(undefined); closeThreadsDb(); await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

describe('which threads join (pure)', () => {
  it('his message thread under an open thread he may join: that thread; a decision, a named parent, a node\'s own thread or one with sub-threads: none', async () => {
    const { taskId, hedge, fresh } = await node()
    const file = await readThreads(taskId)
    expect(followUpJoinTarget(file, fresh, hedge)?.id).toBe(hedge)
    expect(followUpJoinTarget(file, fresh, 'tp-hedgework')).toBeNull()
    const decision = { ...file, threads: file.threads.map((t) => (t.id === hedge ? { ...t, state: 'needs' as const, options: ['Trim in May', 'Trim in August'] } : t)) }
    expect(followUpJoinTarget(decision, fresh, hedge)).toBeNull()
    const opened = { ...file, threads: file.threads.map((t) => (t.id === fresh ? { ...t, opener: { text: 'Mulch plan', at: at(40), by: BY(taskId) } } : t)) } as ThreadsFile
    expect(followUpThread(opened, opened.threads.find((t) => t.id === fresh))).toBe(false)
    const parent = { ...file, threads: [...file.threads, { ...file.threads.find((t) => t.id === hedge)!, id: 'th-0a1b2c3d4e5f', branchOf: { id: fresh, by: BY(taskId), at: at(41), via: 'said' as const } }] }
    expect(followUpJoinTarget(parent, fresh, hedge)).toBeNull()
  })

  it('a thread the node kept apart never joins, on every door\'s reader (2026-12-15)', async () => {
    const { taskId, hedge, fresh } = await node()
    const file = await readThreads(taskId)
    const kept: ThreadsFile = { ...file, threads: file.threads.map((t) => (t.id === fresh ? { ...t, apart: { reason: 'the beech height, not the trim date', at: at(41), by: BY(taskId), from: [hedge] } } : t)) }
    expect(followUpThread(kept, kept.threads.find((t) => t.id === fresh))).toBe(false)
    expect(followUpJoinTarget(kept, fresh, hedge)).toBeNull()
    expect(sessionBranchJoins(kept, { taskId, threadId: fresh, under: hedge, by: BY(taskId), separate: false })).toBeNull()
    // The judge's DIFFERENT is Walnut's read, no word of the node's: the node's own later under= still joins it.
    const judged: ThreadsFile = { ...file, threads: file.threads.map((t) => (t.id === fresh ? { ...t, apart: { reason: 'another plant', at: at(41), by: 'agent' as const, from: [hedge] } } : t)) }
    expect(followUpThread(judged, judged.threads.find((t) => t.id === fresh))).toBe(true)
    expect(sessionBranchJoins(judged, { taskId, threadId: fresh, under: hedge, by: BY(taskId), separate: false })?.id).toBe(hedge)
  })

  // QA r23 (child, switch on): a decision must stay one decision with its buttons. Every door reads its
  // join through followUpJoinTarget (doors 1 and 2 through sessionBranchJoins): a thread in needs, one
  // with choices up, or one Walnut opened as a decision never joins, and nothing joins into one.
  it('a decision never joins and is never joined into, on every door\'s reader', async () => {
    const { taskId, hedge, fresh } = await node()
    const file = await readThreads(taskId)
    const ask = { taskId, threadId: fresh, under: hedge, by: BY(taskId), separate: false }
    expect(sessionBranchJoins(file, ask)?.id).toBe(hedge)
    const as = (id: string, patch: Partial<OrgThread>): ThreadsFile => ({ ...file, threads: file.threads.map((t) => (t.id === id ? { ...t, ...patch } : t)) })
    const decisions: Array<[string, Partial<OrgThread>]> = [
      ['in needs', { state: 'needs', ask: 'Cut the beech to a foot?' }],
      ['with its choices up', { options: [{ label: 'Cut to a foot', recommended: true }, { label: 'Cut to two feet' }] }],
      ['opened as a decision', { state: 'needs', ask: 'Cut the beech to a foot?', opener: { text: 'Cut the beech to a foot?', at: at(40), by: BY(taskId) }, options: [{ label: 'Cut to a foot' }] }],
    ]
    for (const [name, patch] of decisions) {
      for (const [side, f] of [['his thread', as(fresh, patch)], ['the thread it would join', as(hedge, patch)]] as const) {
        expect(followUpJoinTarget(f, fresh, hedge), `${side} ${name}`).toBeNull()
        expect(sessionBranchJoins(f, ask), `${side} ${name}`).toBeNull()
      }
    }
  })
})

describe('a card split out is its own matter; one rule for a separate piece of work on both doors (pure)', () => {
  it('a thread split out never joins; separate_reason and apart= keep a branch on the same words', async () => {
    const { taskId, hedge, fresh } = await node()
    const file = await readThreads(taskId)
    const split = { ...file, threads: file.threads.map((t) => (t.id === fresh ? { ...t, splitOut: at(41) } : t)) }
    expect(followUpJoinTarget(split, fresh, hedge)).toBeNull()
    for (const why of ['another separate thing', 'a different subject', '<why> of it all', 'short']) {
      expect(namesSeparateWork(why), why).toBe(false)
      expect(apartOf({ apart: why }), why).toBeNull()
    }
    for (const why of ['ordering new beech whips for the gap', 'the compost bin rebuild']) {
      expect(namesSeparateWork(why), why).toBe(true)
      expect(apartOf({ apart: why }), why).toBe(why)
    }
  })
})

describe('who may be joined: the session\'s branch in the turn answering him (pure)', () => {
  it('the node\'s own session, this turn, nothing separate named: the parent; any other writer, a later turn, a named piece of work or no mark: none', async () => {
    const { taskId, hedge, fresh } = await node()
    const file = await readThreads(taskId)
    const ask = { taskId, threadId: fresh, under: hedge, by: BY(taskId), after: at(30), separate: false }
    expect(sessionBranchJoins(file, ask)?.id).toBe(hedge)
    // A restart knows no last end: any mark is this turn's.
    expect(sessionBranchJoins(file, { ...ask, after: undefined })?.id).toBe(hedge)
    expect(sessionBranchJoins(file, { ...ask, separate: true })).toBeNull()
    for (const by of ['human', 'agent', 'task:garden-other'] as const) expect(sessionBranchJoins(file, { ...ask, by }), by).toBeNull()
    // The mark was set before the last turn's end: a later turn re-placing it.
    expect(sessionBranchJoins(file, { ...ask, after: at(45) })).toBeNull()
    const placed = { ...file, threads: file.threads.map((t) => (t.id === fresh ? { ...t, forNow: undefined } : t)) }
    expect(sessionBranchJoins(placed, ask)).toBeNull()
  })
})

describe('a line names a separate piece of work under a thread (under= with apart=)', () => {
  it('read only while the switch is on; off, the line is refused as before', () => {
    const tag = '<walnut-card thread="th-0a0a0a0a0a01" state="answered" under="th-0a0a0a0a0a02" apart="ordering new beech whips for the gap"/>'
    expect(readCardTags(tag, { under: true }).errors).toEqual([expect.stringContaining('not both')])
    expect(readCardTags(tag, { under: true, underApart: true }).cards).toEqual([expect.objectContaining({ under: 'th-0a0a0a0a0a02', apart: 'ordering new beech whips for the gap' })])
  })
})

describe('door 1: a card line\'s under= in the turn answering him', () => {
  const lines = (text: string) => { const cards = readCardTags(text, { under: true }).cards; expect(cards.every((c) => c.under)).toBe(true); return cards }
  it('joins the hedge thread as the turn\'s merge: one card, his words on it, the session told once with the split', async () => {
    const { taskId, hedge, fresh } = await node()
    const words = (await threadOf(taskId, fresh)).messages[0]!.id
    const seen: string[] = []
    const joined = await joinLines(taskId, lines(line(fresh, hedge)), turn, SID, (id) => seen.push(id))
    expect([...joined]).toEqual([fresh])
    expect(seen).toEqual([fresh])
    expect((await threadOf(taskId, fresh)).mergedInto?.id).toBe(hedge)
    expect((await threadOf(taskId, hedge)).messages.map((m) => m.id)).toContain(words)
    expect(joinedRows(taskId)).toEqual([expect.objectContaining({ threadId: fresh, into: hedge, door: 'session', writer: BY(taskId) })])
    expect(ridingLine(SID, `thread-followup-joins:${fresh}`)).toContain('thread_split')
  })

  it('under= with apart="<why>" is a separate piece of work: its branch stands', async () => {
    const { taskId, hedge, fresh } = await node()
    const apart = line(fresh, hedge).replace('/>', ' apart="ordering new beech whips for the gap"/>')
    expect([...await joinLines(taskId, lines(apart), turn, SID, () => {})]).toEqual([])
    expect((await threadOf(taskId, fresh)).mergedInto).toBeUndefined()
    expect(joinedRows(taskId)).toEqual([])
  })

  it('under a thread waiting on his decision, on a later turn, after his own move, or with the switch off: nothing joined', async () => {
    const decision = await node({ state: 'needs', options: ['Trim in May', 'Trim in August'], ask: 'When do we trim?' } as Partial<OrgThread>)
    expect([...await joinLines(decision.taskId, lines(line(decision.fresh, decision.hedge)), turn, SID, () => {})]).toEqual([])
    const later = await node()
    expect([...await joinLines(later.taskId, lines(line(later.fresh, later.hedge)), { ...turn, after: at(45) }, SID, () => {})]).toEqual([])
    // He moved it himself in the turn (under another card of his): his move takes the mark off, and stands.
    const moved = await node()
    const other = fileMessage(await readThreads(moved.taskId), { text: 'Is the yew hedge done yet?', via: 'chat', sid: SID, at: at(42) })
    await writeThreadsFor(moved.taskId, () => ({ file: { ...other.file, threads: other.file.threads.map((t) => (t.id === other.thread.id ? { ...t, forNow: undefined } : t)) }, out: undefined }))
    await patchThread(moved.taskId, moved.fresh, { branch_of: other.thread.id }, 'human')
    expect((await threadOf(moved.taskId, moved.fresh)).forNow).toBeUndefined()
    expect([...await joinLines(moved.taskId, lines(line(moved.fresh, moved.hedge)), turn, SID, () => {})]).toEqual([])
    expect((await threadOf(moved.taskId, moved.fresh)).branchOf?.id).toBe(other.thread.id)
    switches = { threads_layers: true, threads_followup_joins: false }
    const off = await node()
    expect([...await joinLines(off.taskId, lines(line(off.fresh, off.hedge)), turn, SID, () => {})]).toEqual([])
    for (const x of [decision, later, moved, off]) expect((await threadOf(x.taskId, x.fresh)).mergedInto, x.taskId).toBeUndefined()
    expect(vi.mocked(log.task.info).mock.calls.filter(([m]) => m === FOLLOW_UP_JOINED_LOG)).toEqual([])
  })

  it('a decision or a close line with under= keeps today\'s path: never joined, the decision is not refused as gone', async () => {
    const { taskId, hedge, fresh } = await node()
    const needs = `<walnut-card thread="${fresh}" under="${hedge}" state="needs" ask="Cut the beech to a foot?" options="Cut to a foot;Cut to two feet"/>`
    const done = `<walnut-card thread="${fresh}" under="${hedge}" state="done" needs="nothing"/>`
    for (const text of [needs, done]) {
      expect([...await joinLines(taskId, lines(text), turn, SID, () => {})], text).toEqual([])
      expect((await threadOf(taskId, fresh)).mergedInto).toBeUndefined()
    }
    expect(joinedRows(taskId)).toEqual([])
  })

  it('a thread the reply also merges with a merge line keeps the session\'s own merge: its under= joins nothing', async () => {
    const { taskId, hedge, fresh } = await node()
    const other = fileMessage(await readThreads(taskId), { text: 'Is the yew hedge done yet?', via: 'chat', sid: SID, at: at(20) })
    await writeThreadsFor(taskId, () => ({ file: { ...other.file, threads: other.file.threads.map((t) => (t.id === other.thread.id ? { ...t, state: 'answered' as const, forNow: undefined } : t)) }, out: undefined }))
    const cards = [...readCardTags(`<walnut-card thread="${fresh}" merge="${other.thread.id}"/>`).cards, ...lines(line(fresh, hedge))]
    expect(cards.map((c) => c.merge ?? c.under)).toEqual([other.thread.id, hedge])
    expect([...await joinLines(taskId, cards, turn, SID, () => {})]).toEqual([])
    expect((await threadOf(taskId, fresh)).mergedInto).toBeUndefined()
    expect(joinedRows(taskId)).toEqual([])
  })

  it('a line with words when the reply gives the parent its own words: kept under (his answer is not dropped), and told why; a wordless parent line still joins', async () => {
    const reply = (id: string, hedge: string, parentWords: boolean) => readCardTags(
      `A foot above the ground is fine for beech.\n\n<walnut-card thread="${id}" state="answered" under="${hedge}"/>\n\n`
      + `${parentWords ? 'The hedge trim itself is booked for May.\n\n' : ''}<walnut-card thread="${hedge}" state="working"/>`,
      { under: true, reply: true },
    ).cards
    const kept = await node()
    const both = reply(kept.fresh, kept.hedge, true)
    expect(both.map((c) => !!c.part?.trim())).toEqual([true, true])
    expect([...await joinLines(kept.taskId, both, turn, SID, () => {})]).toEqual([])
    expect((await threadOf(kept.taskId, kept.fresh)).mergedInto).toBeUndefined()
    expect(ridingLine(SID, `thread-followup-joins:${kept.fresh}`)).toContain(`left ${kept.fresh} under ${kept.hedge}`)
    expect(joinedRows(kept.taskId)).toEqual([])

    // His follow-up's line has words (its summary), the parent's line none: nothing is dropped, so it joins.
    const joins = await node()
    const one = lines(`<walnut-card thread="${joins.fresh}" state="answered" summary="A foot above the ground is fine" under="${joins.hedge}"/>`)
    one.push(...readCardTags(`<walnut-card thread="${joins.hedge}" state="working"/>`).cards)
    expect([...await joinLines(joins.taskId, one, turn, SID, () => {})]).toEqual([joins.fresh])
    expect((await threadOf(joins.taskId, joins.fresh)).mergedInto?.id).toBe(joins.hedge)
  })

  it('each line is read against the file the earlier lines left: A under the hedge and B under A in one reply, B joins the hedge too', async () => {
    const { taskId, hedge, fresh } = await node()
    const b = forNowOld(fileMessage(await readThreads(taskId), { text: 'Will the cut beech leaf out by June?', via: 'chat', sid: SID, at: at(44) }), at(44))
    expect(b.thread.id).not.toBe(fresh)
    await writeThreadsFor(taskId, () => ({ file: b.file, out: undefined }))
    const two = lines(`${line(fresh, hedge)}\n\n<walnut-card thread="${b.thread.id}" state="answered" under="${fresh}"/>`)
    expect([...await joinLines(taskId, two, turn, SID, () => {})]).toEqual([fresh, b.thread.id])
    expect((await threadOf(taskId, fresh)).mergedInto?.id).toBe(hedge)
    expect((await threadOf(taskId, b.thread.id)).mergedInto?.id).toBe(hedge)
    expect((await threadOf(taskId, b.thread.id)).branchOf).toBeUndefined()
    expect(joinedRows(taskId).map((r) => r.into)).toEqual([hedge, hedge])
  })

  it('a line given while an earlier end\'s judge still reads the thread: the line joins nothing, and the judge\'s BRANCH merges nothing either', async () => {
    let answer: (text: string) => void = () => {}
    setAuditReadOverride('join', () => new Promise<string>((r) => { answer = r }))
    const { taskId, hedge, fresh } = await node()
    const plain = `A foot above the ground.\n\n<walnut-card thread="${fresh}" state="answered" title="Beech height"/>`
    await settleForNow({ taskId, sessionId: SID, reply: plain, stopRan: true, after: at(30), turn, judge: true })
    // The next turn (it began after the first one's end, minute 50) puts it under the hedge thread.
    expect([...await joinLines(taskId, lines(line(fresh, hedge)), { sid: SID, after: at(50), upTo: at(60) }, SID, () => {})]).toEqual([])
    // The judge may not read at all now (Walnut files none of his messages): when it does, its BRANCH merges nothing.
    answer('1. BRANCH: another question of the hedge work')
    await vi.waitFor(async () => expect((await threadOf(taskId, fresh)).forNow).toBeUndefined())
    expect((await threadOf(taskId, fresh)).mergedInto).toBeUndefined()
    expect(joinedRows(taskId)).toEqual([])
  })
})

describe('Walnut\'s own reads are no door: they never merge his message\'s thread (2026-12-15)', () => {
  const plain = (id: string) => `A foot above the ground.\n\n<walnut-card thread="${id}" state="answered" title="Beech height"/>`
  it('the judge reading BRANCH, switch on or off: his thread stays its own card, its answer with it, and no join row', async () => {
    setAuditReadOverride('join', async () => '1. BRANCH: another question of the hedge work')
    for (const joins of [true, false]) {
      switches = { threads_layers: true, threads_followup_joins: joins }
      const x = await node(HEDGE_ANSWER)
      await answerOn(x.taskId, x.fresh, 'A foot above the ground is fine for beech.', 41)
      await settleForNow({ taskId: x.taskId, sessionId: SID, reply: plain(x.fresh), stopRan: true, after: at(30), turn, judge: true })
      await vi.waitFor(async () => expect((await threadOf(x.taskId, x.fresh)).forNow).toBeUndefined())
      const t = await threadOf(x.taskId, x.fresh)
      expect(t.mergedInto, `joins ${joins}`).toBeUndefined()
      expect(t.reply).toBe('A foot above the ground is fine for beech.')
      expect(JSON.stringify(await threadOf(x.taskId, x.hedge))).not.toContain('A foot above the ground is fine for beech.')
      expect(joinedRows(x.taskId)).toEqual([])
    }
  })

  it('Walnut\'s read of a new thread, switch on or off: it hangs under the thread it was read under, never merged into it', async () => {
    for (const joins of [true, false]) {
      switches = { threads_layers: true, threads_layers_auto: true, threads_followup_joins: joins, threads_agent_files: false }
      const x = await node()
      await nodeOpened(x.taskId, x.fresh)
      setAuditReadOverride('file', async () => '{"under":1,"why":"a question of the hedge work"}')
      expect(await fileUnderOpen(x.taskId, x.fresh)).toBe('placed')
      const t = await threadOf(x.taskId, x.fresh)
      expect(t.branchOf, `joins ${joins}`).toMatchObject({ id: x.hedge, via: 'walnut' })
      expect(t.mergedInto).toBeUndefined()
      expect(joinedRows(x.taskId)).toEqual([])
      resetLayersAutoForTests()
    }
  })

  it('the node\'s later apart on a thread Walnut placed after its turn takes the placement off and keeps the no', async () => {
    const x = await node()
    await nodeOpened(x.taskId, x.fresh)
    setAuditReadOverride('file', async () => '{"under":1,"why":"a question of the hedge work"}')
    expect(await fileUnderOpen(x.taskId, x.fresh)).toBe('placed')
    expect((await threadOf(x.taskId, x.fresh)).branchOf?.via).toBe('walnut')
    const apart = `It goes to a foot.\n\n<walnut-card thread="${x.fresh}" state="answered" apart="how low the beech is cut, not when to trim it"/>`
    await settleForNow({ taskId: x.taskId, sessionId: SID, reply: apart, stopRan: true, after: at(50), turn: { sid: SID, after: at(50), upTo: at(60) }, judge: true })
    const t = await threadOf(x.taskId, x.fresh)
    expect(t.branchOf).toBeUndefined()
    expect(t.apart).toMatchObject({ reason: 'how low the beech is cut, not when to trim it', by: BY(x.taskId), from: [x.hedge] })
    expect(t.branchRefused?.apart).toContain(x.hedge)
    // A placement of the session's own is its word: a later apart line leaves it alone.
    const y = await node()
    await patchThread(y.taskId, y.fresh, { branch_of: y.hedge, separate_reason: 'the height is its own question' }, BY(y.taskId))
    await writeThreadsFor(y.taskId, (cur) => ({ file: { ...cur, threads: cur.threads.map((t) => ({ ...t, forNow: undefined })) }, out: undefined }))
    await settleForNow({ taskId: y.taskId, sessionId: SID, reply: apart.replace(x.fresh, y.fresh), stopRan: true, after: at(50), turn: { sid: SID, after: at(50), upTo: at(60) }, judge: true })
    expect((await threadOf(y.taskId, y.fresh)).branchOf?.id).toBe(y.hedge)
  })

  it('a placement that already carries his reply keeps every message and the reply when the apart takes it off', async () => {
    const x = await node()
    await nodeOpened(x.taskId, x.fresh)
    await answerOn(x.taskId, x.fresh, 'Cut the beech to a foot in March.', 42)
    setAuditReadOverride('file', async () => '{"under":1,"why":"a question of the hedge work"}')
    expect(await fileUnderOpen(x.taskId, x.fresh)).toBe('placed')
    const before = await threadOf(x.taskId, x.fresh)
    const apart = `It goes to a foot.\n\n<walnut-card thread="${x.fresh}" state="answered" apart="how low the beech is cut, not when to trim it"/>`
    await settleForNow({ taskId: x.taskId, sessionId: SID, reply: apart, stopRan: true, after: at(50), turn: { sid: SID, after: at(50), upTo: at(60) }, judge: true })
    const t = await threadOf(x.taskId, x.fresh)
    expect(t.branchOf).toBeUndefined()
    expect(t.messages.map((m) => m.id)).toEqual(before.messages.map((m) => m.id))
    expect(t.reply).toBe('Cut the beech to a foot in March.')
  })

  it('the apart written while Walnut\'s file read is still out: the read places nothing (checked again inside its write)', async () => {
    const x = await node()
    await writeThreadsFor(x.taskId, (cur) => ({ file: { ...cur, threads: cur.threads.map((t) => ({ ...t, forNow: undefined })) }, out: undefined }))
    // The node's apart lands between the read's start and its write.
    const reasonNow = async () => { await writeThreadsFor(x.taskId, (cur) => ({ file: { ...cur, threads: cur.threads.map((t) => (t.id === x.fresh ? { ...t, apart: { reason: 'how low the beech is cut', at: at(51), by: BY(x.taskId), from: [x.hedge] } } : t)) }, out: undefined })) }
    let raced = false
    setAuditReadOverride('file', async () => { if (!raced) { raced = true; await reasonNow() } return '{"under":1,"why":"a question of the hedge work"}' })
    expect(await fileUnderOpen(x.taskId, x.fresh)).not.toBe('placed')
    expect((await threadOf(x.taskId, x.fresh)).branchOf).toBeUndefined()
    // And with the apart already there, the read does not run at all.
    resetLayersAutoForTests()
    expect(await fileUnderOpen(x.taskId, x.fresh)).toBe('skipped')
  })
})

describe('door 2\'s patch: the branch leaves it, separate_reason stays with the rest of the call (pure)', () => {
  it('a needs call keeps separate_reason for its checks; the fallback keeps branch_name; separate_reason alone goes', () => {
    const needs = { state: 'needs', ask: 'Cut the beech to a foot?', branch_of: 'th-0a0a0a0a0a02', branch_name: 'Hedge work', separate_reason: 'another separate question' }
    expect(takeJoinedBranch(needs)).toEqual({ branch_of: 'th-0a0a0a0a0a02', branch_name: 'Hedge work' })
    expect(needs).toEqual({ state: 'needs', ask: 'Cut the beech to a foot?', separate_reason: 'another separate question' })
    const alone = { branch_of: 'th-0a0a0a0a0a02', separate_reason: 'another separate question' }
    expect(takeJoinedBranch(alone)).toEqual({ branch_of: 'th-0a0a0a0a0a02' })
    expect(alone).toEqual({})
  })
})
