/**
 * The later word on a message says what it is (src/core/org/thread-requests-replies.ts): words told as progress, then
 * given as the result on the same message of his, become his to read, by each of the store's three doors and on both
 * backends. A state that moves with no words is no word on
 * the message: what was told stays told. And words told twice are no news. A temp home; invented garden data.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-told-then-answer'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { setReplyIsCard } from '../../../src/core/org/reply-is-card-switch.js'
import { type SaidLine } from '../../../src/core/org/reply-said.js'
import { setReplySaid } from '../../../src/core/org/reply-said-switch.js'
import { _forgetNumberMarks } from '../../../src/core/org/thread-numbers.js'
import { setOneMatter } from '../../../src/core/org/thread-one-matter.js'
import { setThreadsRequests } from '../../../src/core/org/thread-requests-switch.js'
import { requestsOf, TOLD } from '../../../src/core/org/thread-requests.js'
import { status5Of } from '../../../src/core/org/thread-status5.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import * as store from '../../../src/core/org/threads-store.js'

let NODE = 'garden', n = 0
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
const by = () => `task:${NODE}` as const
const SAID = 'The pears are pruned.'

async function cards(on: boolean): Promise<void> {
  await updateConfig({ experimental: { threads_reply_is_card: on } })
  setReplyIsCard(on); setReplyTag(on); setOneMatter(on); setThreadsRequests(on); setReplySaid(on)
}
afterAll(async () => {
  setReplyIsCard(false); setReplyTag(false); setOneMatter(false); setThreadsRequests(false); setReplySaid(false)
  _resetThreadsBackendForTesting(undefined)
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe.each([['JSON files', false], ['the Threads database', true]] as const)('on %s', (_, db) => {
  beforeEach(async () => {
    NODE = `garden-${++n}`
    closeThreadsDb()
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
    await fsp.mkdir(WALNUT_HOME, { recursive: true })
    _resetThreadsBackendForTesting(db)
    _forgetNumberMarks()
    await cards(true)
  })
  type Asked = Awaited<ReturnType<typeof store.fileThreadMessage>>
  const ask = (text: string, at: string, thread?: string) => store.fileThreadMessage(NODE, { text, via: 'chat', at, ...(thread ? { thread } : {}) } as never)
  const now = async (id: string) => {
    const t = (await store.readThreads(NODE)).threads.find((x) => x.id === id)!
    return { status: status5Of(t, Date.now()).thread, says: requestsOf(t).flatMap((r) => r.replies.map((x) => [x.text, x.told ? 'told' : x.kind, x.acted?.how ?? 'unread'])) }
  }
  const line = (id: string, told: boolean): { said: SaidLine[] } => ({ said: [{ thread: id, ...(told ? TOLD : { kind: 'answer' as const }) }] })
  type Door = (q: Asked, told: boolean, min: number) => Promise<unknown>
  const DOORS: Record<string, Door> = {
    'the answer under his message': (q, told, min) => store.setThreadAnswers(NODE, new Map([[q.message.id, { text: SAID, at: ago(min), part: true, ...(told ? { interim: true } : {}) }]]), line(q.thread.id, told)),
    'the card line\'s summary': (q, told) => store.writeOwnThreads(NODE, () => ({ writes: [{ id: q.thread.id, patch: { state: told ? 'working' : 'answered', reply: SAID } }], opens: [] }), by(), undefined, undefined, undefined, line(q.thread.id, told).said),
    'thread_update': (q, told) => store.patchThread(NODE, q.thread.id, { state: told ? 'working' : 'answered', reply: SAID }, by()),
  }
  const PAIRS = Object.keys(DOORS).flatMap((a) => Object.keys(DOORS).map((b) => [a, b] as const))

  it.each(PAIRS)('told by %s, then the result by %s: one message, his to read', async (a, b) => {
    const q = await ask('How are the pears?', ago(30))
    await DOORS[a]!(q, true, 20)
    expect((await now(q.thread.id)).says).toEqual([[SAID, 'told', 'told']])
    await DOORS[b]!(q, false, 10)
    expect(await now(q.thread.id)).toEqual({ status: 'read', says: [[SAID, 'answer', 'unread']] })
  })
  it.each(Object.keys(DOORS))('told twice by %s stays told, and is no news', async (d) => {
    const q = await ask('How are the pears?', ago(30))
    await DOORS[d]!(q, true, 20)
    await DOORS[d]!(q, true, 10)
    expect((await now(q.thread.id)).says).toEqual([[SAID, 'told', 'told']])
  })
  const other = (q: Asked, min: number) => store.setThreadAnswers(NODE, new Map([[q.message.id, { text: 'All six trees are done and tied.', at: ago(min), part: true }]]), line(q.thread.id, false))
  const NO_WORDS: Record<string, (q: Asked) => Promise<unknown>> = {
    'thread_update': (q) => store.patchThread(NODE, q.thread.id, { state: 'answered', latest: 'The pears are done.' }, by()),
    'a card line said to be a result': (q) => store.writeOwnThreads(NODE, () => ({ writes: [{ id: q.thread.id, patch: { state: 'answered' } }], opens: [] }), by(), undefined, undefined, undefined, line(q.thread.id, false).said),
  }
  describe.each(Object.keys(NO_WORDS))('a state moved by %s with no words is no word on the message', (d) => {
    const unread = async (q: Asked) => (await now(q.thread.id)).says.filter(([, , how]) => how === 'unread').map(([text]) => text)
    it('before the turn\'s answer: only the answer is his to read', async () => {
      const q = await ask('How are the pears?', ago(30))
      await DOORS['the card line\'s summary']!(q, true, 20)
      await NO_WORDS[d]!(q)
      expect(await unread(q)).toEqual([])
      await other(q, 10)
      expect(await unread(q)).toEqual(['All six trees are done and tied.'])
    })
    it('after the turn\'s answer: only the answer is his to read', async () => {
      const q = await ask('How are the pears?', ago(30))
      await DOORS['thread_update']!(q, true, 20)
      await other(q, 10)
      await NO_WORDS[d]!(q)
      expect(await unread(q)).toEqual(['All six trees are done and tied.'])
    })
    it('a thread that waited: nothing is his to read', async () => {
      const q = await ask('How are the pears?', ago(30))
      await store.patchThread(NODE, q.thread.id, { state: 'pending', reply: 'The van comes on Friday.' }, by())
      await NO_WORDS[d]!(q)
      expect(await unread(q)).toEqual([])
    })
  })
  it('the thread moves to answered with other words under his message: the told summary is not taken for the result', async () => {
    const q = await ask('How are the pears?', ago(30))
    await DOORS['thread_update']!(q, true, 20)
    await other(q, 10)
    expect((await now(q.thread.id)).says.filter(([, , how]) => how === 'unread')).toEqual([['All six trees are done and tied.', 'answer', 'unread']])
  })
})
