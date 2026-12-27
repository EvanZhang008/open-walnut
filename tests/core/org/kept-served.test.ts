/**
 * A card that keeps a decision he has not made is served as the card that asks it (core/org/kept-served.ts; 2026-12-26: the
 * installed phone app draws choices only from a card in `needs`, so he read "Needs you" with nothing to choose), and stored as
 * it was: the web reads the stored card back from the same answer. A choice the app sends (its words alone, no ask id) settles
 * the question the card shows. Through the real store, on both backends. Invented garden data in a temp home.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-kept-served'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { setAnswerBeforeAsk } from '../../../src/core/org/answer-before-ask-switch.js'
import { letterOutcome } from '../../../src/core/human-inbox/letter-threads.js'
import { openLetterThread, settleLetterThread } from '../../../src/core/org/letter-thread-model.js'
import { asStored, onThreads, servedAsking } from '../../../src/core/org/kept-served.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { fileThreadMessage, patchThread, readThreads, writeThreadsFor } from '../../../src/core/org/threads-store.js'
import { keptDecisions } from '../../../src/core/org/undecided.js'
import { refreshPromptInputs } from '../../../src/core/sessions/prompt-inputs.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'

type Raw = Record<string, any>
const N = 'gardenserved', ID = 'th-00000000000c', SID = '5e55104a-0000-4000-8000-0000000b0a03'
const Q = 'Larch or oak for the raised bed?', WHY = 'Larch is cheaper; oak lasts longer.', LATER = 'The soil came today.', LID = 'Pine or oak for the lid?'
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()

afterAll(async () => { closeThreadsDb(); _resetThreadsBackendForTesting(undefined); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

describe.each([['files', false], ['the database', true]] as const)('on %s', (_name, onDb) => {
  beforeEach(async () => {
    closeThreadsDb(); _resetThreadsBackendForTesting(false)
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
    const dir = path.join(WALNUT_HOME, 'org', 'threads')
    await fsp.mkdir(dir, { recursive: true })
    await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS } } as never); await refreshPromptInputs(); setAnswerBeforeAsk(true)
    const card = { id: ID, title: 'Raised bed', titled: true, state: 'answered', by: `task:${N}`, tno: 1, createdAt: ago(90), updatedAt: ago(80), messages: [
      { id: 'tm-000000000001', at: ago(60), text: 'How is the bed?', via: 'chat', req: 1, round: 'A' }] }
    await fsp.writeFile(path.join(dir, `${N}.json`), JSON.stringify({ version: 1, taskId: N, threads: [card] }))
    if (onDb) { _resetThreadsBackendForTesting(true); await readThreads(N) }
  })
  const stored = async (): Promise<Raw> => (await readThreads(N)).threads[0] as Raw
  const node = (patch: Raw) => patchThread(N, ID, patch as never, `task:${N}`, { sid: SID, host: '__local__' }, { author: true } as never)
  const ask = (q = Q, words = WHY, picks = ['Larch', 'Oak']) => node({ state: 'needs', ask: q, reply: words, options: picks, user_kind: 'user_own', user_kind_why: 'It is his garden.' })
  const says = (text: string, more: Raw = {}) => fileThreadMessage(N, { text, at: new Date().toISOString(), via: 'follow-up', threadId: ID, sid: SID, ...more } as never)

  it('a plain write takes the question of a letter that still waits no more than any other: it goes with an answer, as he puts the letter away, or as its asker ends it with a reason, which it then says; a letter only gone leaves it his', async () => {
    const at = ago(50), made = openLetterThread({ version: 1, taskId: N, threads: [] } as never, { letter: { id: 'lt-00000000-0000-4000-8000-000000000001', task: N, subject: Q, detail: WHY, options: [{ id: 'a', label: 'Larch' }, { id: 'b', label: 'Oak' }], createdAt: Date.parse(at) }, by: `task:${N}` as never, at }).file
    closeThreadsDb(); _resetThreadsBackendForTesting(false)
    await fsp.writeFile(path.join(WALNUT_HOME, 'org', 'threads', `${N}.json`), JSON.stringify(made))
    if (onDb) { _resetThreadsBackendForTesting(true); await readThreads(N) }
    const id = (await stored()).id as string, write = (patch: Raw, by: string) => patchThread(N, id, patch as never, by as never, by === 'human' ? undefined : { sid: SID, host: '__local__' }, { author: by !== 'human' } as never)
    await write({ watch: true }, 'human')
    await write({ reply: LATER, state: 'answered' }, `task:${N}`)
    const t = await stored()
    expect(keptDecisions(t as never).map((r) => r.ask ?? r.text)).toHaveLength(1)
    expect(servedAsking(t)).toMatchObject({ state: 'needs', options: [{ label: 'Larch' }, { label: 'Oak' }] })
    for (const [end, how] of [[{ kind: 'moot', words: 'He archived it.', byHim: true }, 'none'], [{ kind: 'for_him', words: 'Another task answered.' }, 'none'], [{ kind: 'his', words: 'You answered: Oak', pick: { id: 'b', label: 'Oak' } }, 'choice']] as Array<[object, string]>) {
      const done = settleLetterThread({ version: 1, taskId: N, threads: [structuredClone(t)] } as never, id, end as never, ago(1))!.thread as Raw
      expect([keptDecisions(done as never).length, servedAsking(done) === done]).toEqual([0, true])
      const was = [done.opener, ...done.messages].flatMap((h: Raw) => h.replies ?? []).find((r: Raw) => r.ask === Q || r.text === WHY) as Raw
      if (how === 'choice') expect(was.acted).toMatchObject({ how }); else expect(was.kind === 'answer' || was.acted?.how === 'legacy').toBe(true)
    }
    const why = 'The boards are bought.', letter = { id: 'lt-00000000-0000-4000-8000-000000000001', subject: Q, thread: [] }
    for (const end of [letterOutcome({ ...letter, answered: { actionId: 'withdrawn', label: 'Withdrawn', at: Date.now(), freeText: why } } as never, 'withdrawn'), letterOutcome({ ...letter, settled: { reason: why, at: Date.now() }, archived: true, archivedReason: 'settled' } as never, 'withdrawn')]) {
      const ended = settleLetterThread({ version: 1, taskId: N, threads: [structuredClone(t)] } as never, id, end as never, ago(1))!.thread as Raw
      expect([keptDecisions(ended as never).length, servedAsking(ended) === ended]).toEqual([0, true])
      expect([ended.opener, ...ended.messages].flatMap((h: Raw) => h.replies ?? []).map((x: Raw) => x.voidWhy).filter(Boolean)).toEqual([why])
    }
    const gone = settleLetterThread({ version: 1, taskId: N, threads: [structuredClone(t)] } as never, id, { kind: 'moot', words: 'Its letter is no longer in the inbox: nothing to decide here.' } as never, ago(1))!.thread as Raw
    expect([gone.letter.done, keptDecisions(gone as never).length, (servedAsking(gone) as Raw).state]).toEqual([true, 1, 'needs'])
  })

  it.each([['answered', {}], ['done', { done: true }], ['working', { state: 'working' }]])('a plain write as %s: served as asking, stored as it was, and the way back is exact', async (_how, over) => {
    await ask(); await node({ state: 'answered', reply: LATER, ...over })
    const t = await stored(), before = structuredClone(t), kept = keptDecisions(t as never)[0]!
    expect(t.state).not.toBe('needs')
    const s = servedAsking(t) as Raw
    expect(s).toMatchObject({ state: 'needs', ask: Q, askId: kept.askId, needsAt: kept.at, reply: WHY, replyAt: kept.at })
    expect(s.options.map((o: Raw) => [!!o.id, o.label])).toEqual([[true, 'Larch'], [true, 'Oak']])
    expect(asStored(s)).toEqual(before)
    expect(await stored(), 'nothing is stored').toEqual(before)
  })

  it('his choice sent as its words alone settles it, and the card is served as stored again', async () => {
    await ask(); await node({ state: 'answered', reply: LATER })
    await says('Oak')
    const t = await stored()
    expect(keptDecisions(t as never)).toEqual([])
    expect(t.messages[0].replies.find((r: Raw) => r.kind === 'ask').acted).toMatchObject({ how: 'choice', pick: { label: 'Oak' } })
    expect(servedAsking(t)).toBe(t)
  })

  it('two kept: the newest is the card\'s, the same word settles that one, and the other comes after it', async () => {
    await ask(); await node({ state: 'answered', reply: LATER })
    const held = structuredClone(await stored())
    // A merge brings a second one; made by hand, for the store never asks two on one card by itself.
    const first = held.messages[0].replies.find((r: Raw) => r.kind === 'ask')
    const second = { ...first, name: 'A8', id: 'rp-00000000beef', at: new Date().toISOString(), filedAt: new Date().toISOString(), ask: LID, text: LID, askId: 'ak-lid00001', options: ['Pine', 'Oak'], choices: [{ label: 'Pine' }, { label: 'Oak' }] }
    held.messages[0].replies.push(second)
    await writeThreadsFor(N, (cur) => ({ file: { ...cur, threads: [held as never] }, out: null }))
    expect(servedAsking(await stored())).toMatchObject({ ask: LID, askId: 'ak-lid00001' })
    await says('Oak')
    expect(keptDecisions(await stored() as never).map((r) => r.ask)).toEqual([Q])
    expect(servedAsking(await stored())).toMatchObject({ state: 'needs', ask: Q })
    await says('Larch')
    expect(keptDecisions(await stored() as never)).toEqual([])
  })

  it('two kept that offer the same: a pick that names the older settles that one alone, and their choices differ by id', async () => {
    await ask(); await node({ state: 'answered', reply: LATER })
    const held = structuredClone(await stored()), first = held.messages[0].replies.find((r: Raw) => r.kind === 'ask')
    held.messages[0].replies.push({ ...first, name: 'A8', id: 'rp-00000000beef', at: new Date().toISOString(), filedAt: new Date().toISOString(), ask: LID, text: LID, askId: 'ak-lid00001' })
    await writeThreadsFor(N, (cur) => ({ file: { ...cur, threads: [held as never] }, out: null }))
    const newest = servedAsking(await stored()) as Raw
    await says('Oak', { answers: { ask_id: first.askId } })
    expect(keptDecisions(await stored() as never).map((r) => r.ask)).toEqual([LID])
    expect((servedAsking(await stored()) as Raw).options).toEqual(newest.options)
    await says('Oak')
    expect(keptDecisions(await stored() as never)).toEqual([])
    expect(newest.options.map((o: Raw) => o.id).some((x: string) => (first.choices ?? []).some((c: Raw) => c.id === x))).toBe(false)
  })

  it('words that are none of the choices, with two kept, leave both', async () => {
    await ask(); await node({ state: 'answered', reply: LATER })
    const held = structuredClone(await stored()), first = held.messages[0].replies.find((r: Raw) => r.kind === 'ask')
    held.messages[0].replies.push({ ...first, name: 'A8', id: 'rp-00000000beef', at: new Date().toISOString(), filedAt: new Date().toISOString(), ask: LID, text: LID, askId: 'ak-lid00001' })
    await writeThreadsFor(N, (cur) => ({ file: { ...cur, threads: [held as never] }, out: null }))
    await says('Is the wood treated?')
    expect(keptDecisions(await stored() as never)).toHaveLength(2)
  })
})

describe('a question asked in its message alone', () => {
  it('is served as its words, said once, with its choices', () => {
    const r = { name: 'A1', id: 'rp-1', at: ago(5), filedAt: ago(5), kind: 'ask', from: 'ask', text: `${WHY} ${Q}`, askId: 'ask-1', options: ['Larch', 'Oak'], undecided: true, keptOpen: ago(4) }
    const t = { id: ID, title: 'Raised bed', state: 'answered', reply: LATER, messages: [{ id: 'tm-1', at: ago(9), text: 'How?', via: 'chat', replies: [r] }] }
    const s = servedAsking(t) as Raw
    expect([s.state, s.ask, s.reply, s.options.length]).toEqual(['needs', undefined, `${WHY} ${Q}`, 2])
    expect(asStored(s)).toEqual(t)
  })
})

describe('cards served as they are', () => {
  const r = { name: 'A1', id: 'rp-1', at: ago(5), filedAt: ago(5), kind: 'ask', from: 'ask', text: WHY, ask: Q, askId: 'ask-1', options: ['Larch', 'Oak'], undecided: true, keptOpen: ago(4) }
  const t = { id: ID, title: 'Raised bed', state: 'answered', messages: [{ id: 'tm-1', at: ago(9), text: 'How?', via: 'chat', replies: [r] }] }
  it.each([['closed', { closed: { how: 'acked', at: ago(1), by: 'human' } }], ['already asking another', { state: 'needs', ask: LID, askId: 'ask-2' }], ['its task\'s question', { heldAsk: { id: 'ask-9' } }], ['asked in another task', { askedIn: { task: 'x' } }]])('%s: the same object', (_how, over) => {
    const card = { ...t, ...over }
    expect(servedAsking(card)).toBe(card)
  })
  it.each([['a letter', { letter: { id: 'l-1' } }], ['a Board choice', { choice: { id: 'c-1' } }]])('a question of its own beside %s of the thread, out of needs: that question asks, with its own choices', (_n, over) => {
    expect(servedAsking({ ...t, ...over })).toMatchObject({ state: 'needs', ask: Q, options: [{ label: 'Larch' }, { label: 'Oak' }] })
  })
  it('his words on it are not read yet, and it has no mark of a decision left open: the agent\'s move', () => {
    const { undecided: _left, ...open } = r
    const card = { ...t, state: 'working', messages: [{ ...t.messages[0], replies: [open] }] }
    expect(servedAsking(card)).toBe(card)
    expect(servedAsking({ ...card, messages: [{ ...t.messages[0], replies: [r] }] })).toMatchObject({ state: 'needs', ask: Q })
  })
  it('an answer keeps its other fields, and one with no such card is the same object', () => {
    const plain = { threads: [{ ...t, messages: [] }], shown_count: 1 }
    expect(onThreads(plain, servedAsking)).toBe(plain)
    const body = onThreads({ threads: [t], shown_count: 1, digest: 'd' }, servedAsking) as Raw
    expect([body.threads[0].state, body.shown_count, body.digest]).toEqual(['needs', 1, 'd'])
    expect((onThreads(body, asStored) as Raw).threads[0]).toEqual(t)
  })
})

describe('the question of a letter, kept on a thread out of needs', () => {
  const LT = 'lt-00000000-0000-4000-8000-000000000001', asked = ago(60)
  const card = (over: Raw = {}): Raw => {
    const made = openLetterThread({ version: 1, taskId: N, threads: [] } as never, { letter: { id: LT, task: N, subject: Q, detail: WHY, options: [{ id: 'a', label: 'Larch' }, { id: 'b', label: 'Oak' }], createdAt: Date.parse(asked) }, by: `task:${N}` as never, at: asked }).file.threads[0] as Raw
    // Stored as an older release did: the question with none of the letter's choices.
    const replies = [{ id: 'rp-000000000001', name: 'A1', kind: 'ask', at: asked, text: WHY, ask: Q, askId: 'wood', undecided: true, keptOpen: ago(30) }]
    return { ...made, state: 'answered', reply: LATER, replyAt: ago(20), opener: { ...made.opener, round: 'A', replies }, ...over }
  }

  it('is served to the app as asking, with the choices of the letter while that is live, else with none', () => {
    expect(servedAsking(card())).toMatchObject({ state: 'needs', ask: Q, askId: 'wood', options: [{ label: 'Larch' }, { label: 'Oak' }] })
    const over = servedAsking(card({ letter: { ...card().letter, done: true } })) as Raw
    expect(over).toMatchObject({ state: 'needs', ask: Q })
    expect(over.options).toBeUndefined()
  })

  it.each([['his words back', { kind: 'his', words: 'You wrote back: larch' }, 'reply'], ['his choice', { kind: 'his', words: 'You answered: Oak', pick: { id: 'b', label: 'Oak' } }, 'choice']])('ends with the letter: %s', (_n, end, how) => {
    const t = card(), done = settleLetterThread({ version: 1, taskId: N, threads: [t] } as never, t.id, end as never, ago(1))!.thread as Raw
    expect(done.letter.done).toBe(true)
    expect(done.opener.replies[0].acted).toMatchObject({ how })
    expect(keptDecisions(done as never)).toEqual([])
    expect(servedAsking(done)).toBe(done)
  })
})
