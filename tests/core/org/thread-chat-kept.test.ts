/**
 * The Threads benchmark still counts his messages a turn end kept as chat (threads_chat_first,
 * src/core/org/thread-chat-kept.ts, thread-chat-first.ts leaveAsChat, thread-benchmark-rules.ts
 * dayCounts `chat`), on a real threads store in either backend: two messages kept as chat count in
 * `messages` and `chat`; two the turn's one card took count once, on the card; the record is bounded
 * (8 days, 500 a node, each id once); a store from before it (no file, a row with no `chat`) reads
 * as before; with the switch off nothing is written.
 * Made-up garden data (compost, tomato, acme).
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-chat-kept'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { emptyThreads, fileMessage, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { readThreads, writeThreadsFor } from '../../../src/core/org/threads-store.js'
import { setJoinLater, setOneMatter } from '../../../src/core/org/thread-one-matter.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { settleForNow } from '../../../src/core/org/thread-for-now.js'
import { setAgentFiles, setChatFirst } from '../../../src/core/org/thread-agent-files.js'
import { setAuditReadOverride } from '../../../src/core/org/thread-audit-call.js'
import { clearRiding } from '../../../src/core/sessions/status-riding.js'
import { CHAT_KEPT_DAYS, CHAT_KEPT_MAX, boundChatKept, chatKeptPath, noteChatKept, normalizeChatKept, readChatKept } from '../../../src/core/org/thread-chat-kept.js'
import { addCounts, dayCounts, zeroCounts } from '../../../src/core/org/thread-benchmark-rules.js'
import { normalizeBench } from '../../../src/core/org/thread-benchmark-store.js'
import { benchSentence } from '../../../src/ops/thread-benchmark.js'

const DAY = 24 * 3_600_000
const SID = 'sess-garden-chat-kept'
// Yesterday 09:00 UTC: always in the past and inside the 8 days the record keeps, whatever the clock says.
const T0 = Math.floor(Date.now() / DAY) * DAY - DAY + 9 * 3_600_000
const DATE = new Date(T0).toISOString().slice(0, 10)
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const turn = { sid: SID, after: at(30), upTo: at(50) }
let n = 0

/** A node with his answered compost thread (one message of his of the day), and his new chat messages of this turn, each its own chat-only thread. */
async function node(texts: Array<[string, number]>): Promise<{ taskId: string; compost: string; fresh: string[] }> {
  n += 1
  const taskId = `garden-chat-kept-${n}`
  const one = fileMessage(emptyThreads(taskId), { text: 'Which compost suits the tomato beds?', via: 'chat', sid: SID, at: at(0), asksLines: true })
  let file: ThreadsFile = { ...one.file, threads: one.file.threads.map((t) => { const { forNow: _f, chatOnly: _c, ...rest } = t; return { ...rest, title: 'Compost', state: 'answered' as const } }) }
  const fresh: string[] = []
  for (const [text, min] of texts) {
    const r = fileMessage(file, { text, via: 'chat', sid: SID, at: at(min), asksLines: true })
    expect(r.thread.chatOnly, text).toBe(at(min))
    file = r.file
    fresh.push(r.thread.id)
  }
  await writeThreadsFor(taskId, () => ({ file, out: undefined }))
  return { taskId, compost: one.thread.id, fresh }
}
const end = (taskId: string, reply: string) => settleForNow({ taskId, sessionId: SID, reply, stopRan: false, after: at(30), turn, judge: true })
/** The benchmark's counts of the day, read as its count does (thread-benchmark.ts countNode). */
const bench = async (taskId: string) => dayCounts((await readThreads(taskId)).threads, DATE, await readChatKept(taskId))
const fileExists = () => fs.stat(chatKeptPath()).then(() => true, () => false)

beforeAll(async () => {
  closeThreadsDb(); await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  setOneMatter(true); setReplyTag(true); setAgentFiles(true); setChatFirst(true); setJoinLater(true)
  setAuditReadOverride('join', async () => '')
})
afterEach(() => { setChatFirst(true); clearRiding() })
afterAll(async () => {
  setOneMatter(false); setReplyTag(false); setAgentFiles(false); setChatFirst(false); setJoinLater(false); setAuditReadOverride('join', null); clearRiding()
  _resetThreadsBackendForTesting(undefined); closeThreadsDb(); await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe.each([['JSON files', false], ['the Threads database', true]] as const)('a turn end in %s', (_name, db) => {
  beforeAll(() => { _resetThreadsBackendForTesting(db) })

  it('two messages kept as chat: the day counts them in messages and chat, beside the one on the card', async () => {
    const { taskId, fresh } = await node([['thanks, how is the weather', 40], ['and is the acme shop open', 41]])
    await end(taskId, 'Sunny all week, and yes it is.')
    const file = await readThreads(taskId)
    for (const id of fresh) expect(file.threads.find((t) => t.id === id), 'removed as chat').toBeUndefined()
    expect((await readChatKept(taskId)).map((k) => k.at)).toEqual([at(40), at(41)])
    const c = await bench(taskId)
    expect(c.chat).toBe(2)
    expect(c.messages, 'the compost message on its card and the two kept as chat').toBe(3)
    // Read again (a second settle of that turn, a second count): nothing counts twice.
    await end(taskId, 'Sunny all week, and yes it is.')
    expect(await bench(taskId)).toMatchObject({ messages: 3, chat: 2 })
  })

  it('two messages the turn\'s one card took: counted once, on the card, none kept as chat', async () => {
    const { taskId, compost } = await node([['also fix the tomato label', 40], ['and the acme order', 41]])
    await end(taskId, `Done, both.\n\n<walnut-card thread="${compost}" state="answered" summary="Label fixed; acme order placed."/>`)
    expect(await readChatKept(taskId)).toEqual([])
    expect(await bench(taskId)).toMatchObject({ messages: 3, chat: 0 })
  })
})

describe('the record and older shapes', () => {
  it('bounded: entries older than 8 days go, each id once, at most 500 a node (the newest), an emptied node goes', async () => {
    const now = Date.now()
    const old = { id: 'm-old', at: new Date(now - (CHAT_KEPT_DAYS + 1) * DAY).toISOString() }
    const young = { id: 'm-young', at: new Date(now - DAY).toISOString() }
    expect(boundChatKept([old, young, { ...young }], now)).toEqual([young])
    const many = Array.from({ length: CHAT_KEPT_MAX + 20 }, (_, i) => ({ id: `m-${i}`, at: new Date(now - DAY + i * 1000).toISOString() }))
    const kept = boundChatKept(many, now)
    expect(kept).toHaveLength(CHAT_KEPT_MAX)
    expect(kept[0]!.id).toBe('m-20')
    // On the file: a node whose only entries are past the bound is dropped at the next write of any node.
    await noteChatKept('garden-stale', [old], now - DAY * CHAT_KEPT_DAYS)
    expect(await readChatKept('garden-stale')).toEqual([old])
    await noteChatKept('garden-fresh', [young], now)
    expect(await readChatKept('garden-stale')).toEqual([])
    expect(await readChatKept('garden-fresh')).toEqual([young])
  })

  it('an older store: no record file and a row with no chat read as before; a broken file reads as none', async () => {
    const threads = (await readThreads('garden-chat-kept-1')).threads
    expect(dayCounts(threads, DATE)).toEqual(dayCounts(threads, DATE, []))
    expect(dayCounts(threads, DATE).chat).toBe(0)
    const row = normalizeBench({ days: { [DATE]: { 'garden-old': { at: at(60), counts: { messages: 4, opened: 2 }, verdict: 'reasonable' } } } }).days[DATE]!['garden-old']!
    expect(row.counts).toMatchObject({ messages: 4, chat: 0 })
    expect(addCounts(row.counts, { ...zeroCounts(), messages: 2, chat: 2 })).toMatchObject({ messages: 6, chat: 2 })
    expect(normalizeChatKept({ nodes: { a: [{ id: 'x' }, 'y', { id: 'z', at: 'not a time' }], b: 'nope' } })).toEqual({ version: 1, nodes: {} })
    expect(normalizeChatKept(null)).toEqual({ version: 1, nodes: {} })
    // The sentence names them only when there are some, so an older row reads as it did.
    expect(benchSentence({ counts: { messages: 4, opened: 2 }, verdict: 'reasonable' })).toContain('his 4 message(s) opened 2 thread(s)')
    expect(benchSentence({ counts: { messages: 6, chat: 2, opened: 2 }, verdict: 'reasonable' })).toContain('his 6 message(s) (2 of them kept as chat, on no thread) opened 2 thread(s)')
  })

  it('threads_chat_first off: the turn end writes no record', async () => {
    await fs.rm(chatKeptPath(), { force: true })
    _resetThreadsBackendForTesting(false)
    const { taskId, fresh: [p] } = await node([['when is the acme delivery?', 40]])
    setChatFirst(false)
    await end(taskId, 'Thursday.')
    expect((await readThreads(taskId)).threads.find((t) => t.id === p), 'stays a card').toBeDefined()
    expect(await fileExists()).toBe(false)
    expect(await readChatKept(taskId)).toEqual([])
  })
})
