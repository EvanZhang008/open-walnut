/**
 * News for him ends his Snooze, whichever door brings it (src/core/org/news-ends-snooze.ts; 2026-12-26: a result a card line
 * filed stood on a card that stayed grey as Snoozed), on both stores. A door added to the store runs the same step: the last
 * case reads the source. A real turn end: tests/e2e/news-ends-snooze.test.ts. Garden data.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-news-ends-snooze'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { refreshPromptInputs } from '../../../src/core/sessions/prompt-inputs.js'
import { choiceThreadId, openChoiceThread } from '../../../src/core/org/choice-thread-model.js'
import { settleHeldInWords } from '../../../src/core/org/held-his-words.js'
import { writeHeldThread } from '../../../src/core/org/held-threads.js'
import { letterThreadId, openLetterThread } from '../../../src/core/org/letter-thread-model.js'
import { validReplies } from '../../../src/core/org/thread-requests.js'
import { snoozeDueAt } from '../../../src/core/org/thread-snooze-due.js'
import { status5Of } from '../../../src/core/org/thread-status5.js'
import { snoozedNow } from '../../../src/core/org/thread-view.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'
import * as store from '../../../src/core/org/threads-store.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'

const SID = '5e55104a-0000-4000-8000-0000000ae501'
const N = 'node-news', BY = `task:${N}` as const, T0 = Date.parse('2026-12-26T08:00:00.000Z')
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const clock = (min: number) => { vi.setSystemTime(T0 + min * 60_000) }
const KIND = { user_kind: 'user_own', user_kind_why: 'He asked to choose the seeds himself' }
const OPTIONS = [{ label: 'Peas' }, { label: 'Beans' }]
const FIRST = 'The front bed is dug and raked, and both of its rows are marked out with string for the peas.'
const card = async (id: string): Promise<OrgThread> => (await store.readThreads(N)).threads.find((t) => t.id === id)!
const kept = (t: OrgThread) => [t.opener, ...t.messages].flatMap((x) => validReplies((x as { replies?: unknown } | undefined)?.replies as never))
const node = (id: string, patch: object, door?: object) => store.patchThread(N, id, patch as never, BY, undefined, door as never)
const answer = (id: string, text: string, min: number, kind: 'answer' | 'update', told = false) => card(id).then((t) =>
  store.setThreadAnswers(N, new Map([[t.messages.at(-1)!.id, { text, at: at(min) }]]) as never, { said: [{ thread: id, kind, text, ...(told ? { told: true } : {}) }] as never }))

/** A card with one result he read, back at work, that he put aside until 300. */
async function aside(): Promise<string> {
  clock(0)
  const id = (await store.fileThreadMessage(N, { text: 'How is the front bed?', via: 'chat', at: at(0) } as never)).thread.id
  clock(1); await node(id, { state: 'answered', title: 'Front bed', reply: FIRST })
  const m = (await card(id)).messages[0] as unknown as { req: number; replies: Array<{ name: string }> }
  clock(2); await store.patchThread(N, id, { ack_replies: m.replies.map((r) => ({ req: m.req, name: r.name })) } as never, 'human')
  clock(3); await node(id, { state: 'working' })
  clock(4); await store.patchThread(N, id, { snooze: at(300) }, 'human')
  expect(snoozedNow(await card(id), Date.now())).toBe(true)
  clock(10)
  return id
}
/** A letter or Board choice he put aside, open until another task answers it for him. */
const ITEMS = {
  letter: { id: letterThreadId('lt-1'), open: (c: never) => openLetterThread(c, { letter: { id: 'lt-1', task: N, subject: 'Which seeds?', detail: 'Both are on the bench.', options: [{ id: 'a', label: 'Peas' }, { id: 'b', label: 'Beans' }], createdAt: T0 }, by: BY, at: at(0) } as never) },
  choice: { id: choiceThreadId('garden', 'c1'), open: (c: never) => openChoiceThread(c, { choice: { board: 'garden', id: 'c1', title: 'Which seeds?', options: [{ value: 'a', label: 'Peas' }, { value: 'b', label: 'Beans' }] }, by: BY, at: at(0) } as never) },
}

/** Every door that brings news for him to a card he put aside. */
const NEWS: Record<string, { by: (id: string) => Promise<unknown> }> = {
  'thread_update with a result and a new state': { by: (id) => node(id, { state: 'answered', reply: 'The back bed is dug too.' }) },
  'thread_update with a result, its state kept': { by: (id) => node(id, { reply: 'The back bed is dug too.' }) },
  'a card line whose words are a result': { by: (id) => node(id, { state: 'working', reply: 'The back bed is dug too.' }, { said: [{ thread: id, kind: 'answer' }] }) },
  'an answer filed under his message': { by: (id) => answer(id, 'The back bed is dug too.', 10, 'answer') },
  // Its turn ended before he pressed Snooze, and the end was heard later (a restart): he never saw it.
  'a result of a turn that ended two minutes before his Snooze, filed after it': { by: (id) => answer(id, 'The back bed is dug too.', 2, 'answer') },
  'a decision': { by: (id) => node(id, { state: 'needs', ask: 'Which seeds?', options: OPTIONS, ...KIND, reply: 'Peas or beans in the back bed?' }) },
  'the question of the task\'s report': { by: () => store.placeTaskAsk(N, { id: 'ask-seeds001', ask: 'Which seeds?', options: OPTIONS.map((o, i) => ({ id: `s${i}`, ...o })) } as never) },
}
/** What leaves it put aside. */
const QUIET: Record<string, (id: string) => Promise<unknown>> = {
  'a wip word': (id) => node(id, { state: 'working', reply: 'Halfway through the back bed.' }),
  'a snoozed word': (id) => node(id, { state: 'pending', reply: 'The back bed waits for the rain to stop.' }),
  'a latest line': (id) => node(id, { latest: 'Digging the back bed' }),
  // A state alone is nothing to read or choose (2026-12-28).
  'a wip state with no words': (id) => node(id, { state: 'working' }),
  'done with no words': async (id) => { await node(id, { state: 'working' }); await node(id, { state: 'answered' }) },
  'done with a line that says nothing is for him': async (id) => { await node(id, { state: 'working' }); await node(id, { state: 'answered', latest: 'The back bed is dug' }) },
  // The words he read already: the same reply, no news.
  'the same reply again': (id) => node(id, { reply: FIRST }),
  'a wip word filed under his message': (id) => answer(id, 'Halfway through the back bed.', 10, 'update', true),
  'his own Mark unread': async (id) => store.patchThread(N, id, { unack: { boxes: [kept(await card(id))[0]!.id!] } } as never, 'human'),
}

afterAll(async () => {
  vi.useRealTimers()
  _resetThreadsBackendForTesting(undefined)
  closeThreadsDb()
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
    _resetThreadsBackendForTesting(db)
  })

  it.each(Object.entries(NEWS))('%s ends it, and nothing is due at its old time', async (_name, door) => {
    const id = await aside()
    await door.by(id)
    const t = await card(id)
    expect(t.snoozed).toBeUndefined()
    expect(snoozeDueAt(t)).toBeNull()
    if (!t.reportAsk) expect(['read', 'decide']).toContain(status5Of(t as never, Date.now()).thread)
  })

  it.each(Object.entries(QUIET))('%s leaves it put aside', async (_name, write) => {
    const id = await aside()
    await write(id)
    expect((await card(id)).snoozed).toMatchObject({ until: at(300) })
    expect(snoozedNow(await card(id), Date.now())).toBe(true)
  })

  it.each([
    ['no answer on his message', {}],
    ['the same words as its answer', { answer: { text: FIRST, at: at(1) } }],
    ['an answer of other words', { answer: { text: 'It is measured and marked on both sides.', at: at(1) } }],
  ])('an older card whose summary was no reply of its own (%s): a wip word files it as one, and it stays put aside', async (_name, more) => {
    const id = 'th-0000000000c1'
    const old = { id, title: 'Front bed', state: 'answered', by: 'human', createdAt: at(0), updatedAt: at(2), reply: FIRST, replyAt: at(2), reply_by: BY, messages: [{ id: 'tm-0000000000c1', at: at(0), text: 'How is the front bed?', via: 'chat', ...more }], snoozed: { until: at(300), at: at(4), by: 'human' } }
    _resetThreadsBackendForTesting(false)
    await fsp.writeFile(path.join(WALNUT_HOME, 'org', 'threads', `${N}.json`), JSON.stringify({ version: 1, taskId: N, threads: [old] }))
    _resetThreadsBackendForTesting(db)
    clock(10); await node(id, { state: 'working', reply: 'Halfway through the back bed.' })
    expect(kept(await card(id)).filter((r) => !r.acted).map((r) => r.text)).toContain(FIRST)
    expect(snoozedNow(await card(id), Date.now())).toBe(true)
  })

  it.each(['letter', 'choice'] as const)('a %s another task answered for him leaves it put aside, and he reads how it ended at its time', async (kind) => {
    const { id, open } = ITEMS[kind]
    clock(0); await writeHeldThread(N, id, open as never)
    clock(4); await store.patchThread(N, id, { snooze: at(300) }, 'human')
    clock(10)
    const end = { kind: 'for_him', words: 'Answered for you by Orchard: Peas' }
    await writeHeldThread(N, id, (cur) => { const r = settleHeldInWords(cur, id, kind, end as never, undefined, at(10)); return r && { file: r.file, changed: 'settled' as const } })
    const t = await card(id)
    expect(t).toMatchObject({ state: 'answered', snoozed: { until: at(300) } })
    expect(status5Of(t as never, Date.now()).thread).toBe('wait')
    clock(301)
    expect(status5Of(await card(id) as never, Date.now()).thread).toBe('read')
    expect(kept(await card(id)).filter((r) => !r.acted).map((r) => r.text)).toContain(end.words)
  })

  it('a reply that grows in place is the same one: it stays put aside', async () => {
    clock(0)
    const id = (await store.fileThreadMessage(N, { text: 'How is the front bed?', via: 'chat', at: at(0) } as never)).thread.id
    const reply = (text: string) => store.patchThread(N, id, { state: 'answered', reply: text }, BY, { sid: SID } as never)
    clock(1); await reply(FIRST)
    clock(4); await store.patchThread(N, id, { snooze: at(300) }, 'human')
    clock(10); await reply(`${FIRST}\n\nThe string is green.`)
    const t = await card(id)
    expect(kept(t).map((r) => r.text)).toEqual([`${FIRST}\n\nThe string is green.`])
    expect(t.snoozed).toMatchObject({ until: at(300) })
  })

  it('a wait the node set stays on the card, which shows him the news over it', async () => {
    const id = await aside()
    await store.patchThread(N, id, { snooze: '' }, 'human')
    await node(id, { state: 'pending', snooze: at(200) })
    clock(12); await node(id, { state: 'pending', reply: 'The back bed is dug too.' }, { said: [{ thread: id, kind: 'answer' }] })
    const t = await card(id)
    expect(t.snoozed).toMatchObject({ until: at(200), by: BY })
    expect(snoozedNow(t, Date.now())).toBe(false)
  })
})

it('every write of a thread file goes through the step that decides it, and no door decides it alone', async () => {
  const src = path.resolve(import.meta.dirname, '../../../src')
  const files = ((await fsp.readdir(src, { recursive: true })) as string[]).filter((f) => f.endsWith('.ts'))
  const callers: string[] = []
  for (const f of files) if (/\bwithNewsEndingSnooze\(/.test(await fsp.readFile(path.join(src, f), 'utf-8'))) callers.push(f)
  // thread-step-check.ts runs that same step on one card in memory, to tell a repair step what the next write would make of it: it is given a thread and answers one, and has no way to the store.
  expect(callers.sort()).toEqual(['core/org/news-ends-snooze.ts', 'core/org/thread-step-check.ts', 'core/org/threads-store.ts'])
  const check = await fsp.readFile(path.join(src, 'core/org/thread-step-check.ts'), 'utf-8')
  expect([...check.matchAll(/^import (?!type ).* from '(.+)'/gm)].map((m) => m[1]).filter((from) => /threads-(?:store|sync|db)|utils\/fs|node:fs/.test(from!))).toEqual([])
  const text = await fsp.readFile(path.join(src, 'core/org/threads-store.ts'), 'utf-8')
  expect(text.match(/withNewsEndingSnooze\(/g)).toHaveLength(1)
  expect(text.slice(text.indexOf('const stepAll = '), text.indexOf('const stepRequests = '))).toContain('withNewsEndingSnooze(read, filed, reqAt')
})
