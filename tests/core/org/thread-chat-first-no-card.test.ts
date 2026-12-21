/**
 * Walnut never makes a card of his held chat by itself (src/core/org/thread-chat-first.ts
 * settleChatFirst, 2026-12-19): a chat-only thread whose join the store refuses stays chat at the turn
 * end (the thread removed, his words counted as kept as chat), and one filed with no session id, or
 * with another session's, is left held for the session that got it (review 2026-12-20 B4): each once
 * became a card of its own. On a real threads store. Made-up garden data.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-chat-first-no-card'))

/** The store's merge, refused on demand (a join the store turns down: the way rule, a decision waiting). */
const refuse = { on: false }
vi.mock('../../../src/core/org/threads-store.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../../src/core/org/threads-store.js')>()
  return { ...real, mergeThread: (...args: Parameters<typeof real.mergeThread>) => (refuse.on ? Promise.reject(new Error('refused for the test')) : real.mergeThread(...args)) }
})

import { WALNUT_HOME } from '../../../src/constants.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { emptyThreads, fileMessage, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { patchThread, readThreads, writeThreadsFor } from '../../../src/core/org/threads-store.js'
import { setOneMatter } from '../../../src/core/org/thread-one-matter.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { settleForNow } from '../../../src/core/org/thread-for-now.js'
import { readChatKept } from '../../../src/core/org/thread-chat-kept.js'
import { clearRiding } from '../../../src/core/sessions/status-riding.js'
import { log } from '../../../src/logging/index.js'

const SID = 'sess-garden-no-card'
// Yesterday 09:00 UTC: inside the 8 days the chat-kept record keeps, whatever the clock says.
const T0 = Math.floor(Date.now() / 86_400_000) * 86_400_000 - 86_400_000 + 9 * 3_600_000
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const turn = { sid: SID, after: at(30), upTo: at(50) }
let n = 0

/** A node with his answered compost card, and one new chat message of this turn held as chat (`sid`: the session it went to, none when filed without one). */
async function node(text: string, sid?: string): Promise<{ taskId: string; compost: string; held: string }> {
  n += 1
  const taskId = `garden-no-card-${n}`
  const one = fileMessage(emptyThreads(taskId), { text: 'Which compost suits the tomato beds?', via: 'chat', sid: SID, at: at(0), asksLines: true })
  const file: ThreadsFile = { ...one.file, threads: one.file.threads.map((t) => { const { forNow: _f, chatOnly: _c, ...rest } = t; return { ...rest, title: 'Compost', state: 'answered' as const } }) }
  const r = fileMessage(file, { text, via: 'chat', ...(sid ? { sid } : {}), at: at(40), asksLines: true })
  expect(r.thread.chatOnly).toBe(at(40))
  await writeThreadsFor(taskId, () => ({ file: r.file, out: undefined }))
  return { taskId, compost: one.thread.id, held: r.thread.id }
}
/** The placement rows the turn end logged for `taskId` (thread-chat-first.ts settleChatFirst). */
const rows = (taskId: string) => vi.mocked(log.task.info).mock.calls.filter(([m, d]) => m === 'one matter: placed' && (d as { taskId?: string }).taskId === taskId).map(([, d]) => d as Record<string, unknown>)
const end = (taskId: string, reply: string) => settleForNow({ taskId, sessionId: SID, reply, stopRan: false, after: at(30), turn, judge: true })

beforeAll(async () => {
  closeThreadsDb(); await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  setOneMatter(true); setReplyTag(true)
  vi.spyOn(log.task, 'info')
})
afterAll(async () => {
  setOneMatter(false); setReplyTag(false); refuse.on = false; clearRiding()
  closeThreadsDb(); await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('his held chat is never made a card by Walnut', () => {
  it('a join the store refuses: his message stays chat, never a card', async () => {
    const { taskId, compost, held } = await node('also fix the tomato label', SID)
    refuse.on = true
    try {
      await end(taskId, `Done.\n\n<walnut-card thread="${compost}" state="answered" summary="Label fixed."/>`)
    } finally { refuse.on = false }
    const file = await readThreads(taskId)
    expect(file.threads.find((t) => t.id === held), 'removed as chat, not kept as a card').toBeUndefined()
    expect((await readChatKept(taskId)).map((k) => k.at)).toEqual([at(40)])
    // The join was tried and refused: not a turn that never placed it.
    expect(rows(taskId)).toEqual([expect.objectContaining({ provisional: held, how: 'join_refused' }), expect.objectContaining({ provisional: held, how: 'chat' })])
  })

  it('the same join the store takes: it goes on the turn\'s one card', async () => {
    const { taskId, compost, held } = await node('and the acme order', SID)
    await end(taskId, `Done.\n\n<walnut-card thread="${compost}" state="answered" summary="Order placed."/>`)
    const file = await readThreads(taskId)
    expect(file.threads.find((t) => t.id === held && !t.closed && !t.mergedInto)).toBeUndefined()
    expect(file.threads.find((t) => t.id === compost)?.messages.map((m) => m.text)).toContain('and the acme order')
  })

  it('filed with no session id, or another session\'s: this end leaves it held, tells nothing and keeps no chat record', async () => {
    const none = await node('thanks, how is the weather')
    await end(none.taskId, 'Sunny all week.')
    expect((await readThreads(none.taskId)).threads.find((t) => t.id === none.held)?.chatOnly, 'still held').toBe(at(40))
    expect(await readChatKept(none.taskId)).toEqual([])
    const other = await node('and the shed key', 'sess-garden-other')
    await end(other.taskId, 'Sunny all week.')
    expect((await readThreads(other.taskId)).threads.find((t) => t.id === other.held)?.chatOnly, 'the other session\'s to place').toBe(at(40))
    expect(await readChatKept(other.taskId)).toEqual([])
  })

  // Review 2026-12-20 C14: a write of Walnut's own changed his held chat and so made it a card.
  it('Walnut\'s own write never makes his held chat a card; the node\'s write does', async () => {
    const { taskId, held } = await node('and the shed key', SID)
    await patchThread(taskId, held, { title: 'Shed key' }, 'agent')
    const kept = (await readThreads(taskId)).threads.find((t) => t.id === held)!
    expect(kept.title).toBe('Shed key')
    expect(kept.chatOnly, 'still held as chat').toBe(at(40))
    await patchThread(taskId, held, { title: 'The shed key' }, `task:${taskId}`)
    expect((await readThreads(taskId)).threads.find((t) => t.id === held)!.chatOnly, 'the node\'s word makes it a card').toBeUndefined()
  })
})
