/**
 * The Threads benchmark's counts of who merged, of threads a session opened from chat, and of chat
 * joins that leave no record (src/core/org/thread-benchmark-rules.ts dayCounts), and how rows written
 * before these counts read: pure, on made-up threads of a bakery's order desk, shaped as the store
 * writes them (thread-merged-record.ts mergedRecord, thread-explicit-open.ts openForChat,
 * threads-model.ts mergeThreads with `record: false` as thread-chat-first.ts joinTurn calls it).
 */
import { describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

// The benchmark's modules import the constants (its store's folder): a temp home, never the real one (tests/AGENTS.md).
vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-benchmark-writers'))

import type { OrgThread, ThreadMessage, ThreadWriter } from '../../../src/core/org/threads-model.js'
import { addCounts, chatJoinsIn, dayCounts, dayWindow, zeroCounts, type BenchCounts } from '../../../src/core/org/thread-benchmark-rules.js'
import { normalizeBench, totalsOf } from '../../../src/core/org/thread-benchmark-store.js'
import { emptyDay } from '../../../src/core/org/thread-benchmark.js'

const DAY = '2026-12-18'
const NODE = 't-bakery'
const at = (hhmm: string, day = DAY) => `${day}T${hhmm}:00.000Z`
let seq = 0
const msg = (text: string, when: string, extra: Partial<ThreadMessage> = {}): ThreadMessage => ({ id: `tm-${(++seq).toString(16).padStart(6, '0')}`, at: when, text, via: 'chat', ...extra })
const thread = (id: string, when: string, messages: ThreadMessage[], extra: Partial<OrgThread> = {}): OrgThread =>
  ({ id: `th-${id.padStart(6, '0')}`, title: messages[0]?.text.slice(0, 30) ?? 'a title', state: 'answered', messages, createdAt: when, updatedAt: when, ...extra })
/** A merged thread's record by `by`, opened by a message of his. */
const record = (id: string, made: string, mergedAt: string, by: ThreadWriter): OrgThread =>
  thread(id, made, [], { closed: { how: 'dropped', at: mergedAt, by, told: true }, mergedInto: { id: 'th-0000aa', title: 'Rye order', at: mergedAt, by }, opened: { by: 'him', at: made } } as Partial<OrgThread>)

describe('the merges of a day by who wrote them', () => {
  it('tells Walnut\'s own merges from a session\'s, and keeps his apart', () => {
    const threads = [
      record('m1', at('09:00'), at('09:01'), 'agent'),
      record('m2', at('09:10'), at('09:12'), 'agent'),
      record('m3', at('10:00'), at('10:05'), `task:${NODE}`),
      record('m4', at('10:30'), at('10:31'), 'task:t-other-node'),
      record('m5', at('11:00'), at('11:30'), 'human'),
      // Merged the day after: not this day's.
      record('m6', at('23:50'), at('00:10', '2026-12-19'), 'agent'),
    ]
    const c = dayCounts(threads, DAY)
    expect(c).toMatchObject({ hisMerges: 1, agentMerges: 4, walnutMerges: 2, sessionMerges: 2 })
    expect(dayCounts(threads, '2026-12-19')).toMatchObject({ hisMerges: 0, agentMerges: 1, walnutMerges: 1, sessionMerges: 0 })
  })
})

describe('threads a session opened from chat', () => {
  it('counts a thread his message opened that thread_create from "chat" took, and never a node\'s own open', () => {
    const threads = [
      // thread_create from "chat" took his held message: the thread holds it and says who made it a thread.
      thread('c1', at('09:00'), [msg('the rye loaves came out flat', at('09:00'))], { titled: true, chatOpenedBy: `task:${NODE}`, description: 'Flat rye loaves: check the starter.' }),
      // Opened by his message the ordinary way.
      thread('c2', at('09:30'), [msg('order more flour', at('09:30'))]),
      // thread_create from "chat" with no message of his to take: its first post is the description, as any node's own open.
      thread('c3', at('10:00'), [], { titled: true, description: 'Weekend rota', opener: { text: 'Weekend rota', at: at('10:00'), from: 'node', by: `task:${NODE}` } }),
    ]
    const c = dayCounts(threads, DAY)
    expect(c).toMatchObject({ messages: 2, opened: 2, chatOpened: 1, nodeOpened: 1 })
  })
})

describe('chat joins that leave no record', () => {
  const w = dayWindow(DAY)
  /** The thread his chat-only thread `from` joined (record: false): its id in `was` and `wasBy`, his messages marked with it. */
  const target = (from: string, by: ThreadWriter, when: string, moved: ThreadMessage[], extra: Partial<OrgThread> = {}): OrgThread =>
    thread('aa', at('08:00'), [msg('when does the rye ship', at('08:00')), ...moved.map((m) => ({ ...m, mergedFrom: from }))], { was: [from], wasBy: { [from]: { by, at: when } }, ...extra })

  it('counts a join of the node\'s own session whose thread is gone, once', () => {
    const into = target('th-00cc01', `task:${NODE}`, at('09:05'), [msg('and by van please', at('09:04'))])
    // The same id on a second thread (a later merge of the target copied its wasBy) is one join.
    const again = thread('bb', at('08:30'), [], { was: ['th-00cc01'], wasBy: { 'th-00cc01': { by: `task:${NODE}`, at: at('09:05') } }, opener: { text: 'a post', at: at('08:30'), from: 'node', by: 'agent' } })
    expect(chatJoinsIn([into, again], w, NODE)).toBe(1)
    const c = dayCounts([into], DAY, [], NODE)
    // His joined message is counted where it is now, on the target.
    expect(c).toMatchObject({ chatJoins: 1, messages: 2, agentMerges: 0 })
  })

  it('leaves out a merge that kept its record, one on another day, another node\'s merge across the tree, and a moved message that is no chat message', () => {
    const recorded = [target('th-00dd01', `task:${NODE}`, at('09:00'), [msg('thanks', at('08:59'))]), record('dd01', at('08:59'), at('09:00'), `task:${NODE}`)]
    expect(chatJoinsIn(recorded, w, NODE)).toBe(0)
    expect(chatJoinsIn([target('th-00dd02', `task:${NODE}`, at('09:00', '2026-12-17'), [msg('yes', at('08:59', '2026-12-17'))])], w, NODE)).toBe(0)
    expect(chatJoinsIn([target('th-00dd03', 'task:t-lead', at('09:00'), [msg('see below', at('08:59'))])], w, NODE)).toBe(0)
    expect(chatJoinsIn([target('th-00dd04', 'human', at('09:00'), [msg('these are one', at('08:59'))])], w, NODE)).toBe(0)
    expect(chatJoinsIn([target('th-00dd05', `task:${NODE}`, at('09:00'), [msg('a follow up', at('08:59'), { via: 'follow-up' })])], w, NODE)).toBe(0)
  })

  it('without the node\'s id, counts a join by any session', () => {
    const into = target('th-00ee01', 'task:t-anyone', at('09:00'), [msg('ok go', at('08:59'))])
    expect(chatJoinsIn([into], w)).toBe(1)
    expect(chatJoinsIn([into], w, NODE)).toBe(0)
  })

  it('makes a day with only a join no empty day', () => {
    expect(emptyDay({ ...zeroCounts(), chatJoins: 1 })).toBe(false)
  })
})

describe('his messages after chat first', () => {
  it('counts every way his chat message of the day lands: kept as chat, held, taken by an open, joined with no record', () => {
    // 2026-12-18 on: a message no thread takes stays chat (thread-chat-kept.ts), one still held keeps its
    // chat-only thread, one a session opened from chat is on that thread, one joined is on the target.
    const held = thread('h1', at('10:00'), [msg('is the oven fixed', at('10:00'))], { forNow: at('10:00'), chatOnly: at('10:00') })
    const opened = thread('h2', at('11:00'), [msg('plan the weekend bake', at('11:00'))], { titled: true, chatOpenedBy: `task:${NODE}` })
    const into = thread('h3', at('08:00'), [msg('when does the rye ship', at('08:00')), { ...msg('by van', at('12:00')), mergedFrom: 'th-00ff01' }], { was: ['th-00ff01'], wasBy: { 'th-00ff01': { by: `task:${NODE}`, at: at('12:02') } } })
    const kept = [{ id: 'tm-0kept01', at: at('13:00') }, { id: 'tm-0kept02', at: at('13:05') }]
    const c = dayCounts([held, opened, into], DAY, kept, NODE)
    // Held 1, opened 1, on the target 2 (one of them joined), kept as chat 2.
    expect(c).toMatchObject({ messages: 6, chat: 2, chatOpened: 1, chatJoins: 1 })
    // The day after counts none of them.
    expect(dayCounts([held, opened, into], '2026-12-19', kept, NODE).messages).toBe(0)
  })
})

describe('rows written before these counts', () => {
  const older = { at: at('12:00'), counts: { messages: 6, opened: 4, merged: 2, hisMerges: 1, agentMerges: 2 }, verdict: 'reasonable' }

  it('read the new counts as 0 and keep the old ones', () => {
    const row = normalizeBench({ days: { [DAY]: { [NODE]: older } } }).days[DAY][NODE]
    expect(row.counts).toMatchObject({ messages: 6, agentMerges: 2, hisMerges: 1, walnutMerges: 0, sessionMerges: 0, chatOpened: 0, chatJoins: 0 })
  })

  it('add with a new row, a field an object in memory lacks read as 0', () => {
    const now: BenchCounts = { ...zeroCounts(), messages: 3, agentMerges: 2, walnutMerges: 1, sessionMerges: 1, chatOpened: 1, chatJoins: 2 }
    const bare = { ...older.counts, closed: {} } as unknown as BenchCounts
    expect(addCounts(bare, now)).toMatchObject({ messages: 9, agentMerges: 4, walnutMerges: 1, sessionMerges: 1, chatOpened: 1, chatJoins: 2, chat: 0 })
    const read = normalizeBench({ days: { [DAY]: { [NODE]: older } } }).days[DAY][NODE]
    expect(totalsOf([read, { ...read, counts: now }]).counts).toMatchObject({ messages: 9, walnutMerges: 1, sessionMerges: 1, chatJoins: 2 })
  })
})
