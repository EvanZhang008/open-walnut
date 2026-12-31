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
import { closedKept, ThreadError, type OrgThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { withCloseHandled } from '../../../src/core/org/thread-close-handled.js'
import { forgetNodeCloses, setNodeCloses } from '../../../src/core/org/thread-node-close.js'
import { staleAnswered } from '../../../src/core/org/thread-tidy-stale.js'
import { ackHoldsResult } from '../../../src/core/org/thread-known.js'
import { ackKnown } from '../../../src/core/org/thread-ack.js'
import { applyThreadLines, patchForLine } from '../../../src/core/sessions/status-threads.js'
import { completeClosedThread } from '../../../src/core/org/thread-complete-close.js'
import type { ThreadReply } from '../../../src/core/org/thread-requests.js'
import { hasThreadNews } from '../../../src/core/org/thread-view.js'
import { status5Of } from '../../../src/core/org/thread-status5.js'

const FIRST = 'The new seal is in the pump and it holds water since this morning.'
const SECOND = 'The hose at the greenhouse leaks at its joint; I put a washer in and it is dry now.'
const LAST = 'Both are done: the pump runs and the hose is dry since noon.'
const WHY = 'The pump runs again; nothing is left to do.'
/** His words that ask for the close (twoUnread). */
const HIS = 'When it is done, close it.'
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

/** The same two on a card of the node's own, on which he asked nothing: news of the work. */
async function twoNews(): Promise<string> {
  const { id } = await store.openNodeThread(NODE, { title: 'Greenhouse hose', text: FIRST, reply: FIRST, from: 'node', state: 'answered' }, by())
  await store.patchThread(NODE, id, { state: 'answered', reply: SECOND }, by())
  return id
}

afterAll(async () => { forgetNodeCloses(); setExperimentConfigReader(undefined as never); closeThreadsDb(); _resetThreadsBackendForTesting(undefined); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

describe.each([['files', false], ['the database', true]] as const)('an agent closes a card with unread messages, on %s', (_name, onDb) => {
  beforeEach(async () => {
    NODE = `node-close-${++n}`
    closeThreadsDb(); _resetThreadsBackendForTesting(onDb)
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true }); await fsp.mkdir(WALNUT_HOME, { recursive: true })
    setExperimentConfigReader(async () => ({ experimental: { threads_requests: true, threads_node_closes_finished: true } }) as never)
    setNodeCloses(true)
  })

  /** Every door's close: the task's own update, one with last words, another task's, one on his words (a card line's close), a status line's. */
  const DOORS: ReadonlyArray<[string, (id: string) => Promise<unknown>, number, (() => Promise<string>)?]> = [
    ['its update with the reason', (id) => store.patchThread(NODE, id, { close: 'acked', close_why: WHY }, by()), 2, twoNews],
    ['its update with last words', (id) => store.patchThread(NODE, id, { close: 'acked', close_why: WHY, reply: LAST }, by()), 3, twoNews],
    ['another task\'s update', (id) => store.patchThread(NODE, id, { close: 'dropped', close_why: WHY }, 'task:node-shed'), 2, twoNews],
    ['a line on his own words', (id) => store.patchThread(NODE, id, { close: 'acked', user_words: 'When it is done, close it.' }, by()), 2],
    ['a status line on his own words', (id) => store.writeOwnThreads(NODE, () => ({ writes: [{ id, patch: { close: 'acked', user_words: 'When it is done, close it.' } }], opens: [] }) as never, by()), 2],
  ]
  it.each(DOORS)('%s', async (_door, close, unread, make = twoUnread) => {
    const id = await make()
    expect(says(await read(id))).toEqual(['read', 'read', 'read'])
    await close(id)
    const t = await read(id)
    expect(says(t)).toEqual(['done', ...Array(unread).fill('acknowledged')])
    // The node's word at the close's time, no act of his; the older marks a phone reads say the same.
    expect(replies(t).map((r) => r.acted)).toEqual(Array(unread).fill({ at: t.closed!.at, how: 'done' }))
    expect(t.closed!.unread).toEqual(replies(t).map((r) => (r as { id?: string }).id ?? t.opener!.id))
    expect(t.reactedAt).toBeUndefined()
    if (t.messages.length) expect(hasThreadNews(t)).toBe(false)
    // Words he never read are never pruned with the closed card.
    expect(closedKept(t)).toBe(true)
    // The close undone, they are his again.
    await store.patchThread(NODE, id, { reopen: true }, 'human')
    const open = await read(id)
    expect(open.closed).toBeUndefined()
    expect(says(open)).toEqual(['read', ...Array(unread).fill('read')])
    expect(hasThreadNews(open)).toBe(true)
  })

  it('refused while he has not read an answer to what he asked, whoever closes it, also when he put it aside', async () => {
    const id = await twoUnread(), [one, two] = replies(await read(id)) as Array<ThreadReply & { id: string }>
    const close = (who: string = by(), more = {}) => store.patchThread(NODE, id, { close: 'acked', close_why: WHY, ...more } as never, who as never)
    for (const who of [by(), 'task:node-shed', 'agent']) await expect(close(who)).rejects.toMatchObject({ code: 'no_answer', message: expect.stringMatching(new RegExp(`${one!.id}, ${two!.id}.*Leave the card done until he acknowledges`)) })
    await expect(store.patchThread(NODE, id, { close: 'dropped', close_why: WHY }, by())).rejects.toMatchObject({ code: 'no_answer' })
    const req = (await read(id)).messages[0]!.req!
    await store.patchThread(NODE, id, { ack_replies: [{ req, name: one!.name }] } as never, 'human')
    await expect(close()).rejects.toMatchObject({ message: expect.not.stringContaining(one!.id) })
    await store.patchThread(NODE, id, { snooze_replies: { until: new Date(Date.now() + 3_600_000).toISOString(), replies: [{ req, name: two!.name }] } } as never, 'human').catch(() => {})
    await expect(close()).rejects.toMatchObject({ code: 'no_answer' })
    const t = await read(id)
    expect([t.closed, says(t).includes('done')]).toEqual([undefined, false])
  })

  it.each([['by itself', {}], ['with new words', { reply: LAST }], ['dropped', { close: 'dropped' }]] as const)('refused without a reason too, %s, though he wrote on another card since', async (_how, more) => {
    const id = await twoUnread(), [one] = replies(await read(id)) as Array<ThreadReply & { id: string }>
    await store.fileThreadMessage(NODE, { text: 'The gate is painted, thanks.', via: 'threads', at: new Date(Date.now() + 1_000).toISOString() })
    for (const who of [by(), 'task:node-shed']) await expect(store.patchThread(NODE, id, { close: 'acked', ...more } as never, who as never)).rejects.toMatchObject({ code: 'no_answer', message: expect.stringContaining(one!.id) })
    await expect(store.patchThread(NODE, id, { close: 'acked', known: 'all' } as never, by())).rejects.toBeInstanceOf(ThreadError)
    expect([(await read(id)).closed, replies(await read(id)).map((r) => r.acted)]).toEqual([undefined, [undefined, undefined]])
  })

  /** A card's done line, as the turn's end writes it. */
  const doneLine = (id: string) => applyThreadLines(NODE, { threads: [{ id, title: 'Greenhouse hose', state: 'done', progress: LAST }] } as never, undefined, 'reply card lines')

  it.each([['its update, no reason given', (id: string) => store.patchThread(NODE, id, { close: 'acked' }, by())], ['its update, dropped', (id: string) => store.patchThread(NODE, id, { close: 'dropped' }, by())], ['a done line', doneLine]] as const)('an open decision and an unread answer to his question both hold the card open, through %s', async (_door, close) => {
    const asked = await twoUnread(), { thread: { id: choice } } = await store.fileThreadMessage(NODE, { text: 'Which wood for the bench?', via: 'threads', at: new Date(Date.now() - 60_000).toISOString() })
    await store.patchThread(NODE, choice, { state: 'needs', reply: 'Larch lasts longer; oak is cheaper here.', options: ['Larch', 'Oak'], user_kind: 'user_own', user_kind_why: 'It is his bench.' } as never, by())
    expect((await read(choice)).state).toBe('needs')
    for (const id of [asked, choice]) await close(id).catch((e: unknown) => { expect(e).toBeInstanceOf(ThreadError) })
    expect([(await read(asked)).closed, (await read(choice)).closed]).toEqual([undefined, undefined])
    expect(replies(await read(asked)).slice(0, 2).map((r) => r.acted)).toEqual([undefined, undefined])
  })

  it('words written while the work goes on, under his question: unread they hold a close as an answer does; told ones leave the question open; on a card where he asked nothing they go with the close', async () => {
    const ask = async () => (await store.fileThreadMessage(NODE, { text: 'How is the pump?', via: 'threads', at: new Date(Date.now() - 60_000).toISOString() })).thread.id
    const close = (id: string) => store.patchThread(NODE, id, { close: 'acked', close_why: WHY }, by())
    const wip = await ask()
    await store.patchThread(NODE, wip, { state: 'working', reply: FIRST, news: true }, by())
    let t = await read(wip)
    expect([t.state, says(t), replies(t).map((r) => [r.kind, r.told])]).toEqual(['working', ['read', 'read'], [['update', undefined]]])
    await expect(close(wip)).rejects.toMatchObject({ code: 'no_answer', message: expect.stringContaining('he has not read your answer') })
    await store.patchThread(NODE, wip, { ack_replies: [{ req: t.messages[0]!.req!, name: replies(t)[0]!.name }] } as never, 'human')
    t = await read(wip)
    expect([says(t).at(-1), t.closed]).toEqual(['acknowledged', undefined])
    await close(wip)
    expect((await read(wip)).closed).toMatchObject({ why: WHY })
    const told = await ask()
    await store.patchThread(NODE, told, { state: 'working', reply: FIRST }, by())
    t = await read(told)
    expect([replies(t).map((r) => [r.told, r.acted?.how, r.text]), says(t).at(-1)]).toEqual([[[true, 'told', FIRST]], 'acknowledged'])
    await expect(close(told)).rejects.toMatchObject({ code: 'no_answer', message: expect.stringContaining('has no answer yet') })
    const own = (await store.openNodeThread(NODE, { title: 'Greenhouse hose', text: FIRST, reply: FIRST, from: 'node', state: 'answered' }, by())).id
    await store.patchThread(NODE, own, { state: 'working', reply: SECOND, news: true }, by())
    await close(own)
    expect((await read(own)).closed!.unread).toHaveLength(2)
  })

  it('a card kept open by such an answer is still in his pile of stale cards', async () => {
    const { thread: { id }, message } = await store.fileThreadMessage(NODE, { text: 'How is the pump?', via: 'chat', at: new Date(Date.now() - 60_000).toISOString() })
    await store.setThreadAnswers(NODE, new Map([[message.id, { text: FIRST, at: new Date().toISOString() }]]))
    await store.patchThread(NODE, id, { state: 'answered' }, by())
    await expect(store.patchThread(NODE, id, { close: 'acked', close_why: WHY }, by())).rejects.toMatchObject({ code: 'no_answer' })
    expect((await store.readThreads(NODE)).threads.filter((t) => staleAnswered(t, Date.now() + 5 * 86_400_000)).map((t) => t.id)).toEqual([id])
  })

  it('refused with an answer of its own in the same call: closed, he would never see it', async () => {
    const { thread: { id } } = await store.fileThreadMessage(NODE, { text: 'How is the pump?', via: 'threads', at: new Date(Date.now() - 60_000).toISOString() })
    await store.patchThread(NODE, id, { state: 'answered', reply: FIRST }, by())
    await store.patchThread(NODE, id, { state: 'working' }, by())
    await store.patchThread(NODE, id, { ack_replies: [{ req: (await read(id)).messages[0]!.req!, name: replies(await read(id))[0]!.name }] } as never, 'human')
    expect([(await read(id)).closed, replies(await read(id)).map((r) => r.acted?.how)]).toEqual([undefined, ['ack']])
    await expect(store.patchThread(NODE, id, { close: 'acked', close_why: WHY, reply: LAST }, by())).rejects.toMatchObject({ code: 'no_answer', message: expect.stringContaining('the reply of this call') })
    // Nothing of it is stored; without the words the same card closes.
    expect([(await read(id)).closed, replies(await read(id)).length]).toEqual([undefined, 1])
    await store.patchThread(NODE, id, { close: 'acked', close_why: WHY }, by())
    expect((await read(id)).closed).toMatchObject({ why: WHY })
  })

  it.each([['with no reason', {}], ['with a reason', { close_why: WHY }], ['dropped', { close: 'dropped' }]] as const)('a card he acknowledged is not closed over a new answer in the same call, %s; without the words it closes', async (_how, more) => {
    const { thread: { id } } = await store.fileThreadMessage(NODE, { text: 'How is the pump?', via: 'threads', at: new Date(Date.now() - 60_000).toISOString() })
    await store.patchThread(NODE, id, { state: 'answered', reply: FIRST }, by())
    await store.patchThread(NODE, id, { state: 'working' }, by())
    await store.patchThread(NODE, id, { ack_replies: [{ req: (await read(id)).messages[0]!.req!, name: replies(await read(id))[0]!.name }] } as never, 'human')
    // The whole card acknowledged, held open by a task of it at work.
    await store.writeThreadsFor(NODE, (cur) => ({ out: null, file: ackKnown(cur, id, new Date().toISOString()).file }))
    await store.writeThreadsFor(NODE, (cur) => ({ out: null, file: { ...cur, threads: cur.threads.map((t) => (t.id === id ? { ...t, ackedResult: true } : t)) } }))
    expect([(await read(id)).closed, ackHoldsResult(await read(id) as never)]).toEqual([undefined, true])
    for (const who of [by(), 'task:node-shed']) await expect(store.patchThread(NODE, id, { close: 'acked', reply: LAST, ...more } as never, who as never)).rejects.toMatchObject({ code: 'no_answer' })
    expect([(await read(id)).closed, replies(await read(id)).length]).toEqual([undefined, 1])
    await store.patchThread(NODE, id, { close: 'acked', ...more } as never, by())
    expect((await read(id)).closed).toBeTruthy()
  })

  it('a done line with words closes the card the task opened, and the other line of that turn is stored with it', async () => {
    const own = await twoNews(), later = (sec: number) => new Date(Date.now() - sec * 1000).toISOString()
    const { message } = await store.fileThreadMessage(NODE, { text: 'Is the joint tight?', via: 'threads', at: later(50), threadId: own })
    await store.setThreadAnswers(NODE, new Map([[message.id, { text: 'Tight, no drop in an hour.', at: later(40) }]]))
    await store.patchThread(NODE, own, { state: 'working' }, by())
    const t = await read(own)
    await store.patchThread(NODE, own, { ack_replies: t.messages.flatMap((m) => (m.replies ?? []).map((r) => ({ req: m.req!, name: r.name }))) } as never, 'human')
    // Ten minutes ago, all of it: filed before he wrote.
    await store.writeThreadsFor(NODE, (cur) => ({ out: null, file: { ...cur, threads: cur.threads.map((x) => (x.id !== own ? x : JSON.parse(JSON.stringify(x).replace(/"\d{4}-\d\d-\d\dT[\d:.]+Z"/g, (iso) => JSON.stringify(new Date(Date.parse(JSON.parse(iso)) - 600_000).toISOString()))))) } }))
    const thanks = (await store.fileThreadMessage(NODE, { text: 'Ok, thanks.', via: 'threads', at: later(5), threadId: own })).message.id
    // The agent reacted to his thanks: it asks nothing (a thanks unmarked waits as any words do).
    await store.writeThreadsFor(NODE, (cur) => ({ out: null, file: { ...cur, threads: cur.threads.map((x) => (x.id !== own ? x : { ...x, messages: x.messages.map((m) => (m.id === thanks ? { ...m, asksNothing: { by: by(), at: later(4) } } : m)) })) } }))
    const { thread: { id: other } } = await store.fileThreadMessage(NODE, { text: 'How is the pump?', via: 'threads', at: later(2) })
    const done = patchForLine(await read(own), { id: own, title: 'Greenhouse hose', state: 'done', progress: LAST })
    expect(done).toMatchObject({ close: 'dropped', reply: LAST })
    await store.writeOwnThreads(NODE, () => ({ writes: [{ id: own, patch: done, line: true }, { id: other, patch: { state: 'answered', reply: FIRST }, line: true }], opens: [] }) as never, by())
    expect([(await read(own)).closed?.how, (await read(other)).reply]).toEqual(['dropped', FIRST])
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
    await store.patchThread(NODE, id, { close: 'acked', user_words: HIS }, by())
    expect(replies(await read(id)).map((r) => r.acted?.how)).toEqual(['ack', 'done'])
    await store.patchThread(NODE, id, { reopen: true }, 'human')
    expect(replies(await read(id)).map((r) => r.acted)).toEqual([his, undefined])
  })

  it('his Acknowledge on a message the close had handled is his: reopened, that one stays read and the other is unread', async () => {
    const id = await twoUnread(), t = await read(id), name = replies(t)[0]!.name
    await store.patchThread(NODE, id, { close: 'acked', user_words: HIS }, by())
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
  const t = await read(await twoUnread()), now = new Date().toISOString()
  const before = { version: 1, taskId: NODE, threads: [t] } as ThreadsFile, after = { ...before, threads: [completeClosedThread(t, now, now)] }
  expect(withCloseHandled(before, after, now)).toBe(after)
})
