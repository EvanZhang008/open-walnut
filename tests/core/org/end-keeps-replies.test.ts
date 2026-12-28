/**
 * The end of a thread stands beside what the thread said, never in its place (2026-12-25: a sign-in card ended, its first
 * post's replies were taken off and "nothing left to sign in to" became the only one; what the card had said since the
 * night before was gone from the store, words and all). Made-up data, both thread stores, a temp home, no server.
 *
 * Each end that writes a line of its own (ENDS) is run on a card that holds replies: every reply keeps its id and its
 * words. The guard: a new place that closes a thread or takes the replies off a post fails until it is listed here.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-end-keeps-replies', { IS_EPHEMERAL: true }))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { isSignInCard, syncSignInCard } from '../../../src/core/human-inbox/sign-in-card.js'
import { sendLetterOnce, setLetterState } from '../../../src/core/human-inbox/store.js'
import { writeHeldThread } from '../../../src/core/org/held-threads.js'
import { settleHeldThread, type HeldKind, type HeldOutcome } from '../../../src/core/org/held-thread-model.js'
import { letterThreadId, openLetterThread } from '../../../src/core/org/letter-thread-model.js'
import { choiceThreadId, openChoiceThread } from '../../../src/core/org/choice-thread-model.js'
import { ensureMainTask } from '../../../src/core/org/org-store.js'
import { closeReplaced, setAsideNamed } from '../../../src/core/org/thread-supersede.js'
import { validReplies } from '../../../src/core/org/thread-requests.js'
import { status5Of } from '../../../src/core/org/thread-status5.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'
import * as store from '../../../src/core/org/threads-store.js'

const HOUR = 3_600_000
const said = (t: OrgThread) => [t.opener, ...t.messages].flatMap((m) => validReplies((m as { replies?: unknown } | undefined)?.replies)).map((r) => ({ id: r.id, text: r.text }))
const toRead = (t: OrgThread) => Object.values(status5Of(t as never, Date.now()).messages).filter((s) => s === 'read' || s === 'decide')

afterAll(async () => {
  closeThreadsDb()
  _resetThreadsBackendForTesting(undefined)
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe.each([['JSON files', false], ['the Threads database', true]] as const)('on %s', (_, db) => {
  let node = ''
  const read = async (id: string): Promise<OrgThread> => (await store.readThreads(node)).threads.find((t) => t.id === id)!

  beforeEach(async () => {
    closeThreadsDb()
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
    await fsp.mkdir(WALNUT_HOME, { recursive: true })
    _resetThreadsBackendForTesting(db)
    await updateConfig({ experimental: { letters_as_threads: true, threads_requests: true }, hosts: { shed: { hostname: 'shed.example.test', label: 'The shed computer' }, gate: { hostname: 'gate.example.test', label: 'The gate computer' } } } as never)
    node = (await ensureMainTask()).id
  })

  it('the sign-in card: written over while it asks, what it said and what the main agent said stay when it ends and when it asks again', async () => {
    const card = async () => (await store.readThreads(node)).threads.find(isSignInCard)!
    const send = (subject: string, host: string, kind: string) => sendLetterOnce({ subject, type: 'review', markdown: `- ${host}: run \`gardenlogin --${kind}\``, credentialAsk: { host, kind, expiresAt: Date.now() + 3 * HOUR }, sender: { sessionId: 'external' } } as never, { quiet: true })
    const { letter } = await send('Sign in on the shed computer', 'shed', 'login')
    await syncSignInCard()
    const id = (await card()).id
    const first = said(await card())
    expect(first).toHaveLength(1)

    // Its own question written again keeps its place and its id: one post says what is owed now.
    const second = await send('The gate certificate runs out tonight', 'gate', 'ssh-certificate')
    expect(second.letter.id).not.toBe(letter.id)
    await syncSignInCard()
    const both = said(await card())
    expect(both.map((r) => r.id)).toEqual(first.map((r) => r.id))
    expect(both[0]!.text).not.toBe(first[0]!.text)

    // What the main agent writes on it is a reply of its own: no later write of Walnut's takes it off.
    await store.patchThread(node, id, { reply: 'I tried it from here: the shed computer asks for your key, so only you can do it.' } as never, `task:${node}`, { sid: 'sess-main' } as never)
    const theirs = said(await card()).find((r) => r.text.startsWith('I tried it'))!
    expect(theirs).toBeDefined()
    await setLetterState(second.letter.id, 'archived', true)
    await syncSignInCard()
    expect(said(await card()).map((r) => r.id)).toContain(theirs.id)

    const before = said(await card())
    await setLetterState(letter.id, 'archived', true)
    await syncSignInCard()
    const ended = await card()
    expect(ended.closed).toMatchObject({ how: 'dropped', by: 'agent' })
    expect(said(ended).slice(0, before.length)).toEqual(before)
    expect(said(ended)).toHaveLength(before.length + 1)
    // Walnut's own line that it is over asks nothing of him.
    expect(status5Of(ended as never, Date.now()).messages[said(ended).at(-1)!.id!]).toBe('acknowledged')

    // Asked again on the same card: the last time and its end stay above it.
    await setLetterState(letter.id, 'archived', false)
    await syncSignInCard()
    const again = await card()
    expect(again.closed).toBeUndefined()
    expect(said(again).slice(0, said(ended).length)).toEqual(said(ended))
  })

  const HELD: Record<HeldKind, { id: string; open: Parameters<typeof writeHeldThread>[2] }> = {
    letter: { id: letterThreadId('lt-hedge-1'), open: (cur) => openLetterThread(cur, { letter: { id: 'lt-hedge-1', task: node, subject: 'Cut the hedge?', detail: 'It is forty years old.', options: [{ id: 'y', label: 'Cut it' }], createdAt: Date.now() }, by: `task:${node}`, at: new Date().toISOString() }) },
    choice: { id: choiceThreadId('board-garden', 'hedge'), open: (cur) => openChoiceThread(cur, { choice: { board: 'board-garden', id: 'hedge', title: 'Cut the hedge?', options: [{ value: 'y', label: 'Cut it' }] }, by: `task:${node}`, at: new Date().toISOString() }) },
  }
  const OUTCOMES: HeldOutcome[] = [
    { kind: 'moot', words: 'Settled: the hedge stays' }, { kind: 'moot', words: 'Archived in the inbox: nothing to decide here.', byHim: true },
    { kind: 'his', words: 'You answered: Cut it' }, { kind: 'for_him', words: 'Answered for you by the lead: Cut it' },
  ]
  it.each((['letter', 'choice'] as const).flatMap((kind) => OUTCOMES.map((o) => [kind, o] as const)))('a %s that ends (%o) stands beside every reply', async (kind, outcome) => {
    const { id, open } = HELD[kind]
    await writeHeldThread(node, id, open)
    await store.patchThread(node, id, { reply: `${'The hedge is on the neighbour\'s side too. '.repeat(120)}`, decision: 'same' } as never, `task:${node}`)
    const before = said(await read(id))
    // The words stand on it: under the question, or as its one message where that said its title and no more (2026-12-25).
    expect(before.at(-1)!.text.length).toBeGreaterThan(4000)
    // A later moment than the words before it: of one millisecond the two are one write's (sameWrite) and join.
    await writeHeldThread(node, id, (cur) => { const r = settleHeldThread(cur, id, kind, outcome, new Date(Date.now() + 1000).toISOString()); return r && { file: r.file, changed: 'settled' as const } })
    const t = await read(id)
    expect(said(t).slice(0, before.length)).toEqual(before)
    expect(said(t).at(-1)!.text).toBe((outcome as { words: string }).words)
    // The long words before it are not drawn as the end's.
    expect(t.replyWhole).toBeUndefined()
    if (outcome.kind === 'moot') expect(toRead(t).length).toBeLessThanOrEqual(1)
  })

  it.each([
    ['closeReplaced', (f, id) => closeReplaced(f, id, 'th-north0001', `task:${node}`, new Date().toISOString())],
    ['setAsideNamed', (f, id) => setAsideNamed(f, id, 'th-north0001', `task:${node}`, new Date().toISOString())],
  ] as Array<[string, (f: Parameters<typeof closeReplaced>[0], id: string) => unknown]>)('a card another one replaced (%s) keeps every reply', async (_what, end) => {
    const thread = await store.openNodeThread(node, { from: 'node', title: 'The hedge', text: 'Cut the hedge?', reply: 'It is forty years old and grows over the path.', state: 'needs', ask: 'Cut the hedge?', options: [{ id: 'y', label: 'Cut it', detail: 'I cut it on Friday' }], user_kind: 'user_own', user_kind_why: 'It is his hedge' } as never, `task:${node}`) as unknown as OrgThread
    const before = said(await read(thread.id))
    expect(before.length).toBeGreaterThan(0)
    await store.writeThreadsFor(node, (cur) => end(cur, thread.id) as never)
    const t = await read(thread.id)
    expect(t.state).toBe('answered')
    expect(said(t)).toEqual(before)
  })
})

describe('every end is known here, and none takes a reply off', () => {
  const SRC = path.resolve(import.meta.dirname, '../../../src')
  const all = (fs.readdirSync(SRC, { recursive: true }) as string[]).map((f) => f.split(path.sep).join('/')).filter((f) => f.endsWith('.ts'))
  const lines = (f: string) => fs.readFileSync(path.join(SRC, f), 'utf-8').split('\n').filter((l) => !/^\s*(\*|\/\/|\/\*)/.test(l))
  const found = (re: RegExp) => Object.fromEntries(all.map((f) => [f, lines(f).filter((l) => re.test(l)).length] as const).filter(([, n]) => n > 0).sort())

  it('Walnut\'s own writers of a thread\'s words: each has its case above', () => {
    // A summary heads the card only where a message says all its words were (tests/core/org/covers-changes-nothing-else.test.ts).
    expect(found(/\bsetReply\((?!next: )/)).toEqual({ 'core/human-inbox/sign-in-card.ts': 2, 'core/org/thread-covered.ts': 1, 'core/org/threads-model.ts': expect.any(Number) })
    // The one that sets them by hand takes off all setReply does (replyWhole above).
    expect(found(/\breply, reply_by: /)).toEqual({ 'core/org/held-thread-model.ts': 1 })
  })

  it('no code takes the replies off a post, but the one repair of old data', () => {
    expect(found(/\{ (?:[\w: ]+, )*replies: _\w*|\bdelete \w+(?:\.\w+)*\.replies\b/)).toEqual({ 'core/org/thread-one-shape.ts': 1, 'core/org/thread-requests.ts': 1 })
  })
})
