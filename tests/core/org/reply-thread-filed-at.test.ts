/**
 * A reply row's thread entries say when their turn's end filed its write (ReplyThread.turnAt,
 * src/core/org/reply-thread-index.ts withTurnThreads): a reply's part is filed as the answer at the
 * turn's END, which a real session reaches a second or two after the reply row's own time, and the
 * chat's card finds that answer by this time (web chat-thread-card-model.ts partAnswerOf). Placed
 * from the turn's mark on that very row: the row's `thread` and each of `wrote` carry it; a write
 * filed at the row's own time carries none, nor one whose only marks carry an op or a call (an op's
 * summary may fall in its mark's millisecond); two turns' writes on one thread each go to their own row.
 * Invented garden data.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('../../../src/core/config-manager.js', () => ({ getConfig: async () => ({ experimental: { reply_thread_line: true, reply_turn_threads: true } }) }))
vi.mock('../../../src/core/org/turn-wrote.js', async (orig) => ({
  ...(await orig<typeof import('../../../src/core/org/turn-wrote.js')>()),
  turnThreadsOn: async () => true,
}))
vi.mock('../../../src/core/org/threads-store.js', () => ({
  readThreads: async (node: string) => {
    const t = (id: string, title: string, turnWrites: Array<Record<string, unknown>>, messages: unknown[] = []) => ({ id, title, state: 'answered', messages, createdAt: iso(0), updatedAt: iso(0), turnWrites })
    return {
      version: 1, taskId: node, threads: [
        // His message's thread: the end of the first turn filed its part 1.3 s after the reply row.
        t(T.seeds, 'Seed order', [{ sid: SID, at: iso(FIRST_REPLY + LATE), row: 'r-1' }]),
        // Written by both turns, each at its own end.
        t(T.compost, 'Compost', [{ sid: SID, at: iso(FIRST_REPLY + LATE), row: 'r-1' }, { sid: SID, at: iso(SECOND_REPLY + LATE), row: 'r-3' }]),
        // Filed at the reply row's own time: nothing to add.
        t(T.hose, 'Hose', [{ sid: SID, at: iso(FIRST_REPLY), row: 'r-1' }]),
        // An op's mark early in the first turn, then the end's, which names the row: the end's time.
        t(T.mulch, 'Mulch', [{ sid: SID, at: iso(FIRST_REPLY - 700), op: 'thread_update' }, { sid: SID, at: iso(FIRST_REPLY + LATE), row: 'r-1' }]),
        // Only a thread_update op's mark, in the very millisecond of the summary that call filed: the end
        // left no mark naming the row (its line was refused), so no part of this turn was filed here.
        t(T.shed, 'Shed key', [{ sid: SID, at: iso(OP_AT), op: 'thread_update' }], [
          { id: 'tm-0a1b2c3d4e51', at: iso(THIRD_TURN), text: 'where is the shed key?', via: 'chat', sid: SID, answer: { at: iso(OP_AT), text: 'Under the blue pot.', sid: SID } },
        ]),
      ],
    }
  },
}))

import { threadHintText, type ThreadHintState } from '../../../src/core/org/thread-capture.js'
import { withReplyThreads, _resetReplyThreadIndexForTesting, type ReplyRow } from '../../../src/core/org/reply-thread-index.js'
import { applyRowLines, rowLinesOf } from '../../../src/core/org/row-lines.js'

const SID = 'sid-filed-at'
const T = { seeds: 'th-0a1b2c3d4e01', compost: 'th-0a1b2c3d4e02', hose: 'th-0a1b2c3d4e03', mulch: 'th-0a1b2c3d4e04', shed: 'th-0a1b2c3d4e05' }
const BASE = Date.UTC(2026, 0, 1, 9, 0, 0)
/** How long after its reply row a real turn's end files its part. */
const LATE = 1_300
const FIRST_REPLY = 2_000
const SECOND_REPLY = 33_000
const THIRD_TURN = 60_000
/** A thread_update op's mark in the third turn, and the summary it filed, in one millisecond. */
const OP_AT = THIRD_TURN + 1_500
function iso(ms: number): string { return new Date(BASE + ms).toISOString() }

const state: ThreadHintState = { threadId: T.seeds, title: 'Seed order', created: false, followUp: true, duplicate: false, open: [], closed: [] }
const rows: ReplyRow[] = [
  { role: 'user', text: 'did the seeds ship?', timestamp: iso(0), hints: [{ kind: 'threads', text: threadHintText(state) }], msgId: 'u-0' } as ReplyRow,
  { role: 'assistant', text: 'They ship on Monday, and the compost is warm.', timestamp: iso(FIRST_REPLY), msgId: 'r-1' } as ReplyRow,
  { role: 'user', text: 'a peer note: the compost is ready', timestamp: iso(30_000), msgId: 'u-2' } as ReplyRow,
  { role: 'assistant', text: 'The compost can go on the beds.', timestamp: iso(SECOND_REPLY), msgId: 'r-3' } as ReplyRow,
  // A third turn calls thread_update (its tool call row places the op's mark), then replies.
  { role: 'user', text: 'is the shed key found?', timestamp: iso(THIRD_TURN), msgId: 'u-4' } as ReplyRow,
  { role: 'assistant', text: '', timestamp: iso(THIRD_TURN + 1_000), msgId: 't-5', tools: [{ name: 'mcp__walnut__thread_update', input: { id: T.shed } }] } as ReplyRow,
  { role: 'assistant', text: 'Under the blue pot.', timestamp: iso(THIRD_TURN + 2_000), msgId: 'r-6' } as ReplyRow,
]

beforeEach(() => { _resetReplyThreadIndexForTesting() })

describe('the time a reply row\'s turn filed each thread at', () => {
  it('a part filed 1.3 s after the row: the row\'s own thread and each thread it wrote carry that time', async () => {
    const out = await withReplyThreads(rows, { chat: 'node-garden', sid: SID, turnThreads: true })
    expect(out[1]!.thread).toMatchObject({ id: T.seeds, turnAt: iso(FIRST_REPLY + LATE) })
    const wrote = new Map(out[1]!.wrote?.map((e) => [e.id, e]))
    expect(wrote.get(T.compost)?.turnAt).toBe(iso(FIRST_REPLY + LATE))
    // The end's mark names the row: its time, never the op's earlier one.
    expect(wrote.get(T.mulch)?.turnAt).toBe(iso(FIRST_REPLY + LATE))
  })

  it('a write filed at the row\'s own time: the entry as before, no time added', async () => {
    const out = await withReplyThreads(rows, { chat: 'node-garden', sid: SID, turnThreads: true })
    const hose = out[1]!.wrote?.find((e) => e.id === T.hose)
    expect(hose).toBeDefined()
    expect(hose).not.toHaveProperty('turnAt')
  })

  it('a thread whose only mark on the row is an op\'s: listed, with no time (only the turn\'s end files a part)', async () => {
    const out = await withReplyThreads(rows, { chat: 'node-garden', sid: SID, turnThreads: true })
    const shed = out[6]!.wrote?.find((e) => e.id === T.shed)
    expect(shed).toBeDefined()
    expect(shed).not.toHaveProperty('turnAt')
  })

  it('two turns\' writes on one thread: each row carries its own turn\'s time', async () => {
    const out = await withReplyThreads(rows, { chat: 'node-garden', sid: SID, turnThreads: true })
    expect(out[3]!.wrote?.map((e) => [e.id, e.turnAt])).toEqual([[T.compost, iso(SECOND_REPLY + LATE)]])
    expect(out[1]!.wrote?.find((e) => e.id === T.compost)?.turnAt).toBe(iso(FIRST_REPLY + LATE))
  })

  it('a read that does not place turn marks (the phone transcript): no time on any entry', async () => {
    const out = await withReplyThreads(rows, { chat: 'node-garden', sid: SID })
    expect(out[1]!.thread?.id).toBe(T.seeds)
    expect(out[1]!.thread).not.toHaveProperty('turnAt')
    expect(out.some((r) => r.wrote)).toBe(false)
  })

  it('live: a delta\'s lines for a row the page already holds bring it the time, with no reload', async () => {
    const out = await withReplyThreads(rows, { chat: 'node-garden', sid: SID, turnThreads: true })
    // The page holds the reply as it streamed in, before the turn's end marked its threads.
    const held = rows.map((r) => ({ ...r }))
    const next = applyRowLines(held, rowLinesOf(out))
    expect(next[1]!.thread?.turnAt).toBe(iso(FIRST_REPLY + LATE))
    expect(next[1]!.wrote?.find((e) => e.id === T.compost)?.turnAt).toBe(iso(FIRST_REPLY + LATE))
  })
})
