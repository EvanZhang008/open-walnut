/**
 * An answer never lands where he does not see it (src/core/org/news-opens-card.ts): on a card an agent or Walnut closed, however
 * long ago, a message of the node that is his to read or decide opens the card again, whichever writer puts it there; one that
 * only tells opens nothing; a card he closed himself stays closed. 2026-12-26: a late answer and a hand-off's result were stored
 * unread on closed cards and drawn nowhere. Every writer by every closer, on both stores; the last case reads the source, so a
 * writer added to the store runs the same step. Invented garden data.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-news-opens-card'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { applyThreadLines } from '../../../src/core/sessions/status-threads.js'
import { setLineWordsCurrent } from '../../../src/core/sessions/status-thread-line.js'
import { refreshPromptInputs } from '../../../src/core/sessions/prompt-inputs.js'
import { validReplies } from '../../../src/core/org/thread-requests.js'
import { status5Of } from '../../../src/core/org/thread-status5.js'
import { cardLines } from '../../../src/core/org/reply-card.js'
import { saidOfLines } from '../../../src/core/org/reply-said.js'
import { shownToHim } from '../../../src/core/org/thread-view.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { ThreadError, type OrgThread, type ThreadClosed } from '../../../src/core/org/threads-model.js'
import * as store from '../../../src/core/org/threads-store.js'
import type { CardTag } from '../../../src/lib/card-tag.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'

const N = 'node-opens', BY = `task:${N}` as const, T0 = Date.parse('2026-12-20T08:00:00.000Z'), DAY = 24 * 60
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const clock = (min: number) => { vi.setSystemTime(T0 + min * 60_000) }
const FIRST = 'The front bed is dug and raked, and both of its rows are marked out with string for the peas.'
const NEWS = 'The back bed is dug too, and the soil test says it wants a bucket of lime per square metre.'
const card = async (id: string): Promise<OrgThread> => (await store.readThreads(N)).threads.find((t) => t.id === id)!
const kept = (t: OrgThread) => [t.opener, ...t.messages].flatMap((x) => validReplies((x as { replies?: unknown } | undefined)?.replies as never))
const node = (id: string, patch: object) => store.patchThread(N, id, patch as never, BY)

const CLOSERS: Record<string, { closed: Partial<ThreadClosed> & Pick<ThreadClosed, 'by'>; opens: boolean }> = {
  'the agent that owns it': { closed: { by: BY, why: 'Both rows are marked.' }, opens: true },
  'the agent that owns it, as dropped': { closed: { by: BY, how: 'dropped', why: 'Nobody needs it.' }, opens: true },
  'another agent': { closed: { by: 'task:shed', how: 'dropped' }, opens: true },
  'Walnut': { closed: { by: 'agent', settled: 'chat' }, opens: true },
  'a reaction of his elsewhere': { closed: { by: 'human', reacted: true }, opens: true },
  'him': { closed: { by: 'human' }, opens: false },
  'an agent on his word': { closed: { by: BY, onHisWord: true }, opens: false },
}

/** A card with one result he read and one question with no answer yet, closed at minute 5. */
async function shut(closed: (typeof CLOSERS)[string]['closed']): Promise<string> {
  clock(0)
  const id = (await store.fileThreadMessage(N, { text: 'How is the front bed?', via: 'chat', at: at(0) } as never)).thread.id
  clock(1); await node(id, { state: 'answered', title: 'Front bed', reply: FIRST })
  const m = (await card(id)).messages[0] as unknown as { req: number; replies: Array<{ name: string }> }
  clock(2); await store.patchThread(N, id, { ack_replies: m.replies.map((r) => ({ req: m.req, name: r.name })) } as never, 'human')
  clock(3); await store.fileThreadMessage(N, { text: 'And the back bed?', via: 'follow-up', at: at(3), threadId: id } as never)
  await store.writeThreadsFor(N, (cur) => ({ file: { ...cur, threads: cur.threads.map((t) => (t.id === id ? { ...t, state: 'answered' as const, closed: { how: 'acked', at: at(5), ...closed } as ThreadClosed } : t)) }, out: undefined }))
  expect((await card(id)).closed).toBeTruthy()
  return id
}
const under = async (id: string, text: string, more: object = {}, opts: object = {}) => store.setThreadAnswers(N, new Map([[(await card(id)).messages.at(-1)!.id, { text, at: new Date().toISOString(), ...more }]]) as never, opts as never)
/** A reply's card line, read and written as a turn's end does it (reply-card.ts writeCards). */
const line = async (id: string, state: string, words: string, more: object = {}) => {
  const tag = { thread: id, state, summary: words, ...more } as CardTag
  const read = cardLines(await store.readThreads(N), [tag], { queued: new Map(), endedAt: new Date().toISOString() })
  if (Object.keys(read.fields).length) await applyThreadLines(N, read.fields, undefined, 'reply card lines', undefined, undefined, {}, undefined, saidOfLines([tag]))
  return read.refused
}

/** Every writer that puts a message on a card, with one that is his. On a card he closed: `refuses` writes nothing and says so, `told` hands its session the refusal. */
const WRITERS: Record<string, { by: (id: string) => Promise<unknown>; refuses?: true; told?: true }> = {
  'thread_update with a reply': { by: (id) => node(id, { reply: NEWS }), refuses: true },
  'thread_update with a result': { by: (id) => node(id, { state: 'answered', reply: NEWS }), refuses: true },
  'thread_update with the same close again': { by: async (id) => node(id, { state: 'answered', reply: NEWS, close: (await card(id)).closed!.how }), refuses: true },
  'thread_update with a decision': { by: (id) => node(id, { state: 'needs', ask: 'Lime or compost?', options: [{ label: 'Lime' }, { label: 'Compost' }], user_kind: 'user_own', user_kind_why: 'He asked to choose it himself', reply: 'The back bed is too sour for peas: lime or compost?' }), refuses: true },
  'the late answer of the chat': { by: (id) => under(id, NEWS) },
  'a reply\'s part under his message': { by: (id) => under(id, NEWS, { part: true }, { said: [{ thread: id, kind: 'answer' }] }) },
  'an answered card line': { by: (id) => line(id, 'answered', NEWS), told: true },
  'a wip card line\'s words': { by: (id) => line(id, 'working', NEWS), told: true },
  'a snoozed card line\'s words': { by: (id) => line(id, 'waiting', NEWS), told: true },
  'thread_update wip, its words his to read': { by: (id) => node(id, { state: 'working', reply: NEWS, news: true }), refuses: true },
}
/** What is not his to read: how the work goes, the same words again, and words finished with nothing new. */
const TELLS: Record<string, (id: string) => Promise<unknown>> = {
  'thread_update wip': (id) => node(id, { state: 'working', reply: `Halfway through. ${NEWS}` }),
  'thread_update snoozed': (id) => node(id, { state: 'pending', reply: 'The shed task has the lime.' }),
  'a state alone': (id) => node(id, { state: 'answered' }),
  // On a card he acknowledged and wrote nothing on since, the node is told he has them (threads-model.ts he_has_it).
  'the card\'s own words again': (id) => node(id, { state: 'answered', reply: FIRST }).catch((e) => expect(e).toMatchObject({ code: 'he_has_it' })),
  'a TL;DR': (id) => node(id, { latest: 'Front bed: both rows are marked' }),
  'a holding answer': (id) => under(id, 'On it.', { interim: true }, { said: [{ thread: id, kind: 'update', told: true }] }),
  'a wip card line with nothing for him': (id) => line(id, 'working', `Halfway through. ${NEWS}`, { nothing: true }),
}

afterAll(async () => {
  vi.useRealTimers(); setLineWordsCurrent(false); _resetThreadsBackendForTesting(); closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe.each([['JSON files', false], ['the Threads database', true]] as const)('on %s', (_, db) => {
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: T0 })
    closeThreadsDb()
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
    await fsp.mkdir(path.join(WALNUT_HOME, 'org', 'threads'), { recursive: true })
    await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS } } as never)
    await refreshPromptInputs()
    setLineWordsCurrent(true) // on in daily use: user-status-sync.ts sets it from the same flags
    _resetThreadsBackendForTesting(db)
  })

  const opening = Object.entries(CLOSERS).filter(([, c]) => c.opens), his = Object.entries(CLOSERS).filter(([, c]) => !c.opens)
  const cases = Object.entries(WRITERS).flatMap(([writer, w]) => opening.flatMap(([who, c]) => [10, 6 * DAY].map((min) => [writer, who, min === 10 ? 'five minutes ago' : 'six days ago', w, c, min] as const)))
  it.each(cases)('%s, closed by %s %s: the card is open, with the message his and why it is back', async (_w, _who, _age, w, c, min) => {
    const id = await shut(c.closed), before = (await card(id)).closed!
    clock(min); await w.by(id)
    const t = await card(id)
    expect(t.closed).toBeUndefined()
    expect(['read', 'decide']).toContain(status5Of(t as never, Date.now()).thread)
    expect(shownToHim(t as never)).toBe(true)
    expect(t.openedAgain).toEqual({ at: expect.any(String), was: before })
  })

  it.each(Object.entries(TELLS).flatMap(([what, write]) => opening.map(([who, c]) => [what, who, write, c] as const)))('%s, closed by %s: it stays closed', async (_n, _who, write, c) => {
    const id = await shut(c.closed)
    clock(10); await write(id)
    expect((await card(id))).toMatchObject({ closed: { at: at(5) }, reply: FIRST })
  })

  it.each(Object.entries(WRITERS).flatMap(([writer, w]) => his.map(([who, c]) => [writer, who, w, c] as const)))('%s, closed by %s: it stays closed, and a session is told', async (_w, _who, w, c) => {
    const id = await shut(c.closed)
    clock(10)
    let answer: unknown
    const said = await w.by(id).then((r) => { answer = r; return null }, (e: unknown) => e)
    if (w.refuses) expect((said as ThreadError)?.code).toBe('thread_closed')
    else expect(said).toBeNull()
    if (w.told) expect(answer).toMatchObject([{ kind: 'gone', thread: id, standing: true }])
    expect((await card(id)).closed).toMatchObject({ at: at(5) })
  })

  it.each(opening)('a late answer on a card closed on its question by %s opens it to read, never the old question again', async (_who, c) => {
    const id = await shut(c.closed)
    await store.writeThreadsFor(N, (cur) => ({ file: { ...cur, threads: cur.threads.map((t) => (t.id === id ? { ...t, state: 'needs' as const, ask: 'Lime or compost?' } : t)) }, out: undefined }))
    expect((await card(id))).toMatchObject({ state: 'needs', closed: { at: at(5) } })
    clock(10); await under(id, NEWS)
    const t = await card(id)
    expect(t.closed).toBeUndefined()
    expect(t.state).toBe('answered')
    expect(status5Of(t as never, Date.now()).thread).toBe('read')
  })

  it('the result of a task he was handed to opens the card it was asked on, days after the agent closed it', async () => {
    const id = await shut(CLOSERS['the agent that owns it']!.closed)
    clock(6); await under(id, 'The shed task has it.', { interim: true, handedTo: ['task-shed'], handedAsks: ['rq-1'] }, { said: [{ thread: id, kind: 'update', told: true }] })
    expect((await card(id)).closed).toBeTruthy()
    clock(3 * DAY); await under(id, NEWS, { part: true, resultOfAsks: ['rq-1'] })
    expect((await card(id)).closed).toBeUndefined()
  })

  it('a close whose own words answer him is refused, and one on his words stays: they are handled with it, and marking them unread opens nothing', async () => {
    clock(0)
    const id = (await store.fileThreadMessage(N, { text: 'How is the front bed? Close it once it is dug.', via: 'chat', at: at(0) } as never)).thread.id
    clock(1); await node(id, { title: 'Front bed', state: 'answered', reply: FIRST })
    clock(2); await expect(node(id, { reply: NEWS, close: 'acked', close_why: 'Both beds are dug.' })).rejects.toMatchObject({ code: 'no_answer' })
    await node(id, { close: 'acked', user_words: 'Close it once it is dug.' })
    const t = await card(id)
    expect(t.closed).toMatchObject({ how: 'acked', at: at(2) })
    expect(t.openedAgain).toBeUndefined()
    const m = t.messages[0] as unknown as { req: number }, [r] = kept(t)
    clock(5); await store.patchThread(N, id, { unread_replies: [{ req: m.req, name: r!.name }] } as never, 'human').catch(() => {})
    expect((await card(id)).closed).toBeTruthy()
  })

  it('what it says about being opened goes with the next close and reopen', async () => {
    const id = await shut(CLOSERS.Walnut!.closed)
    clock(10); await node(id, { reply: NEWS })
    expect((await card(id)).openedAgain).toBeTruthy()
    clock(11); await store.patchThread(N, id, { close: 'acked' }, 'human')
    clock(12); await store.patchThread(N, id, { reopen: true }, 'human')
    expect((await card(id)).openedAgain).toBeUndefined()
  })
})

it('every write of a thread file goes through the step that decides it, and no writer decides it alone', async () => {
  const src = path.resolve(import.meta.dirname, '../../../src')
  const files = ((await fsp.readdir(src, { recursive: true })) as string[]).filter((f) => f.endsWith('.ts'))
  const read = new Map(await Promise.all(files.map(async (f) => [f, await fsp.readFile(path.join(src, f), 'utf-8')] as const)))
  const having = (re: RegExp) => [...read].filter(([, text]) => re.test(text)).map(([f]) => f).sort()
  // thread-step-check.ts stores nothing: it runs the store's next write in memory, to say whether a repair leaves that write anything to do.
  expect(having(/\bwithNewsOpening\(/)).toEqual(['core/org/news-opens-card.ts', 'core/org/thread-step-check.ts', 'core/org/threads-store.ts'])
  const text = read.get('core/org/threads-store.ts')!
  const step = text.slice(text.indexOf('const stepRequests = '), text.indexOf('const stepCore = '))
  // With no condition: a writer has no option that skips it.
  expect(step).toContain('withCloseHandled(read, withNewsOpening(read, filed, stamped), stamped)')
  expect(text.match(/withNewsOpening\(/g)).toHaveLength(1)
  // The two calls that store a node's threads, on the database and in its file: both hand over that step, and nothing else makes one.
  expect(having(/\bdbMutateThreads\(/)).toEqual(['core/org/threads-store.ts', 'core/org/threads-sync.ts'])
  expect(text.match(/\bdbMutateThreads\([^\n]*/g)!.every((c) => c.startsWith('dbMutateThreads(taskId, step,'))).toBe(true)
})
