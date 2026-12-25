/**
 * An agent closes a card: what he had not read on it counts as handled with it, so the card and every message on it say
 * the same (src/core/org/thread-close-handled.ts, 2026-12-25), whatever door the close came through, on both stores.
 * By the node's word, never as an act of his; opened again, the same messages are his to read again. His own close and
 * the ones Walnut makes by itself mark nothing by this rule. A temp home; invented garden data.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-close-handled'))

import { WALNUT_HOME } from '../../../src/constants.js'
// Loaded first: loading it sets the switches' reader, which the tests then set to their own.
import '../../../src/core/config-manager.js'
import { setExperimentConfigReader } from '../../../src/core/experimental-cache.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import * as store from '../../../src/core/org/threads-store.js'
import { closedKept, type OrgThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { withCloseHandled } from '../../../src/core/org/thread-close-handled.js'
import { forgetNodeCloses, setNodeCloses } from '../../../src/core/org/thread-node-close.js'
import { completeClosedThread } from '../../../src/core/org/thread-complete-close.js'
import type { ThreadReply } from '../../../src/core/org/thread-requests.js'
import { setThreadsRequests } from '../../../src/core/org/thread-requests-switch.js'
import { hasThreadNews } from '../../../src/core/org/thread-view.js'
import { status5Of } from '../../../src/core/org/thread-status5.js'

const FIRST = 'The new seal is in the pump and it holds water since this morning.'
const SECOND = 'The hose at the greenhouse leaks at its joint; I put a washer in and it is dry now.'
const LAST = 'Both are done: the pump runs and the hose is dry since noon.'
const WHY = 'The pump runs again; nothing is left to do.'
let NODE = '', n = 0
const by = () => `task:${NODE}` as const
const read = async (id: string) => (await store.readThreads(NODE)).threads.find((t) => t.id === id)!
const replies = (t: OrgThread): ThreadReply[] => [t.opener, ...t.messages].flatMap((m) => (m as { replies?: ThreadReply[] } | undefined)?.replies ?? [])
/** The card's word, then that of each message of the node's on it. */
const says = (t: OrgThread) => { const s = status5Of(t as never, Date.now()); return [s.thread, ...replies(t).map((r) => s.messages[(r as { id?: string }).id ?? t.opener!.id!])] }

/** His question with two results of the node on it, neither read. */
async function twoUnread(): Promise<string> {
  const { thread } = await store.fileThreadMessage(NODE, { text: 'How is the pump? When it is done, close it.', via: 'threads', at: new Date(Date.now() - 60_000).toISOString() })
  await store.patchThread(NODE, thread.id, { state: 'answered', reply: FIRST }, by())
  await store.patchThread(NODE, thread.id, { state: 'answered', reply: SECOND }, by())
  return thread.id
}

afterAll(async () => { setThreadsRequests(false); forgetNodeCloses(); setExperimentConfigReader(undefined as never); closeThreadsDb(); _resetThreadsBackendForTesting(undefined); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

describe.each([['files', false], ['the database', true]] as const)('an agent closes a card with unread messages, on %s', (_name, onDb) => {
  beforeEach(async () => {
    NODE = `node-close-${++n}`
    closeThreadsDb(); _resetThreadsBackendForTesting(onDb)
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true }); await fsp.mkdir(WALNUT_HOME, { recursive: true })
    setExperimentConfigReader(async () => ({ experimental: { threads_requests: true, threads_node_closes_finished: true } }) as never)
    setNodeCloses(true)
    setThreadsRequests(true)
  })

  /** Every door's close: the task's own update, one with last words, another task's, one on his words (a card line's close), a status line's. */
  const DOORS: ReadonlyArray<[string, (id: string) => Promise<unknown>, number]> = [
    ['its update with the reason', (id) => store.patchThread(NODE, id, { close: 'acked', close_why: WHY }, by()), 2],
    ['its update with last words', (id) => store.patchThread(NODE, id, { close: 'acked', close_why: WHY, reply: LAST }, by()), 3],
    ['another task\'s update', (id) => store.patchThread(NODE, id, { close: 'dropped', close_why: WHY }, 'task:node-shed'), 2],
    ['a line on his own words', (id) => store.patchThread(NODE, id, { close: 'acked', user_words: 'When it is done, close it.' }, by()), 2],
    ['a status line on his own words', (id) => store.writeOwnThreads(NODE, () => ({ writes: [{ id, patch: { close: 'acked', user_words: 'When it is done, close it.' } }], opens: [] }) as never, by()), 2],
  ]
  it.each(DOORS)('%s', async (_door, close, unread) => {
    const id = await twoUnread()
    expect(says(await read(id))).toEqual(['read', 'read', 'read'])
    await close(id)
    const t = await read(id)
    expect(says(t)).toEqual(['done', ...Array(unread).fill('acknowledged')])
    // The node's word at the close's time, no act of his; the older marks a phone reads say the same.
    expect(replies(t).map((r) => r.acted)).toEqual(Array(unread).fill({ at: t.closed!.at, how: 'done' }))
    expect(t.closed!.unread).toEqual(replies(t).map((r) => (r as { id?: string }).id))
    expect([hasThreadNews(t), t.reactedAt]).toEqual([false, undefined])
    // Words he never read are never pruned with the closed card.
    expect(closedKept(t)).toBe(true)
    // The close undone, they are his again.
    await store.patchThread(NODE, id, { reopen: true }, 'human')
    const open = await read(id)
    expect(open.closed).toBeUndefined()
    expect(says(open)).toEqual(['read', ...Array(unread).fill('read')])
    expect(hasThreadNews(open)).toBe(true)
  })

  it('a first post he never read, and one he read before', async () => {
    const post = await store.openNodeThread(NODE, { title: 'Greenhouse hose', text: SECOND, reply: SECOND, from: 'node', state: 'answered' }, by())
    expect(says(await read(post.id))).toEqual(['read', 'read'])
    await store.patchThread(NODE, post.id, { close: 'acked', close_why: WHY }, by())
    expect(says(await read(post.id))).toEqual(['done', 'acknowledged'])
    await store.patchThread(NODE, post.id, { reopen: true }, by())
    expect(says(await read(post.id))).toEqual(['read', 'read'])

    const id = await twoUnread(), [one] = replies(await read(id)) as Array<ThreadReply & { id: string }>
    await store.patchThread(NODE, id, { ack_replies: [{ req: (await read(id)).messages[0]!.req!, name: one!.name }] } as never, 'human')
    const his = replies(await read(id))[0]!.acted
    expect(his?.how).toBe('ack')
    await store.patchThread(NODE, id, { close: 'acked', close_why: WHY }, by())
    expect(replies(await read(id)).map((r) => r.acted?.how)).toEqual(['ack', 'done'])
    await store.patchThread(NODE, id, { reopen: true }, 'human')
    expect(replies(await read(id)).map((r) => r.acted)).toEqual([his, undefined])
  })

  it('his Acknowledge on a message the close had handled is his: reopened, that one stays read and the other is unread', async () => {
    const id = await twoUnread(), t = await read(id), name = replies(t)[0]!.name
    await store.patchThread(NODE, id, { close: 'acked', close_why: WHY }, by())
    // His page still drew the card open.
    await store.patchThread(NODE, id, { ack_replies: [{ req: t.messages[0]!.req!, name }] } as never, 'human')
    expect(replies(await read(id)).map((r) => r.acted?.how)).toEqual(['ack', 'done'])
    await store.patchThread(NODE, id, { reopen: true }, 'human')
    expect(replies(await read(id)).map((r) => r.acted?.how)).toEqual(['ack', undefined])
  })

  it('his own close is as it was: his Acknowledge is his act, a drop reads nothing', async () => {
    const acked = await twoUnread()
    await store.patchThread(NODE, acked, { close: 'acked' }, 'human')
    expect([(await read(acked)).closed!.unread, replies(await read(acked)).map((r) => r.acted?.how)]).toEqual([undefined, ['close', 'close']])
    const dropped = await twoUnread()
    await store.patchThread(NODE, dropped, { close: 'dropped' }, 'human')
    expect([(await read(dropped)).closed!.unread, says(await read(dropped))]).toEqual([undefined, ['done', 'read', 'read']])
  })
})

it('a close Walnut makes by itself marks nothing by this rule', async () => {
  NODE = `node-close-${++n}`
  setExperimentConfigReader(async () => ({ experimental: { threads_requests: true } }) as never)
  setThreadsRequests(true)
  const t = await read(await twoUnread()), now = new Date().toISOString()
  const before = { version: 1, taskId: NODE, threads: [t] } as ThreadsFile, after = { ...before, threads: [completeClosedThread(t, now, now)] }
  expect(withCloseHandled(before, after, now)).toBe(after)
})
