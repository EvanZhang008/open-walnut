/**
 * The question of a waiting decision, stored where only its words said it, by a named list (src/core/org/thread-question-given.ts,
 * the step `question_given` of thread-one-shape-run.ts): that question and nothing else, counted first, the same to him after it and
 * after an agent's next write, and taken back whole. On both stores. A temp home; invented garden data.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-question-given'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { askSaidKey, withoutSaidAsk } from '../../../src/core/org/ask-in-words.js'
import { NOT_GIVEN, type GivenItem } from '../../../src/core/org/thread-question-given.js'
import { runOneShape, takeOneShapeBack } from '../../../src/core/org/thread-one-shape-run.js'
import { sees } from '../../../src/core/org/thread-step-check.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { THREAD_ASK_MAX } from '../../../src/core/org/threads-model.js'
import { patchThread, readThreads, storedThreads } from '../../../src/core/org/threads-store.js'
import { refreshPromptInputs } from '../../../src/core/sessions/prompt-inputs.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'
import { withoutWhichMessage } from '../../helpers/without-which-message.js'

type Raw = Record<string, any>
const N = 'bed-q', BY = `task:${N}` as const, T = 'th-0000000000c1', ASK = 'Oak or pine?', TEXT = `Two posts are rotten.\n\n**Your pick: ${ASK}**`
const at = (min: number) => new Date(Date.parse('2026-12-01T08:00:00.000Z') + min * 60_000).toISOString()
const rp = (n: number) => `rp-${String(n).padStart(12, '0')}`, tm = (n: number) => `tm-${String(n).padStart(12, '0')}`
const PICKS = ['The first', 'The second']
/** A card whose decision `rp(2)` has its question in its words alone; the answer before it is unread, and his question after it has no answer. */
const card = (ask: Raw = {}, top: Raw = {}, more: Raw[] = []): Raw => ({
  id: T, title: 'Fence', titled: true, state: 'needs', by: BY, tno: 1, nextN: 9, createdAt: at(0), updatedAt: at(30), needsAt: at(30), askId: 'ask-aaa111', reply: TEXT, replyAt: at(30), reply_by: BY,
  options: PICKS.map((label, i) => ({ id: `o${i}`, label })), ...top,
  messages: [{ id: tm(1), at: at(10), text: 'And the gate?', via: 'chat', req: 1, round: 'A', n: 1, ownAnswer: true, replies: [
    { name: 'A1', id: rp(1), n: 2, at: at(15), filedAt: at(15), kind: 'answer', text: 'The gate is fine.', from: 'answer', placed: true, by: BY },
    { name: 'A2', id: rp(2), n: 3, at: at(30), filedAt: at(30), kind: 'ask', from: 'ask', text: TEXT, options: PICKS, askId: 'ask-aaa111', placed: true, by: BY, ...ask }, ...more] },
  { id: tm(2), at: at(40), text: 'How long does oak last?', via: 'chat', req: 2, round: 'B', n: 4, ownAnswer: true }],
})
const ITEM: GivenItem = { thread: T, reply: rp(2), ask: ASK }
const LEFT = { undecided: true, keptOpen: at(31) }

const stored = async (): Promise<Raw> => withoutWhichMessage(((await storedThreads(N)).stored as Raw).threads[0])
const dry = (...xs: Array<Partial<GivenItem>>) => runOneShape({ dryRun: true, step: 'question_given', asks: xs.map((x) => ({ ...ITEM, ...x })) })
const undo = async () => takeOneShapeBack('all', { step: 'question_given', dryRunAt: (await takeOneShapeBack('all', { step: 'question_given', dryRun: true })).at })
/** `t` with the question on that message, and on the card where `top`. */
const withIt = (t: Raw, top: boolean): Raw => ({ ...t, ...(top ? { ask: ASK } : {}), messages: t.messages.map((m: Raw) => ({ ...m, ...(m.replies ? { replies: m.replies.map((r: Raw) => (r.id === rp(2) ? { ...r, ask: ASK, askSaid: askSaidKey(ASK, r.text) } : r)) } : {}) })) })
const seen = async () => { const t = (await readThreads(N)).threads[0]! as never; return sees(t, (x) => x as never, Date.now()) }

afterAll(async () => { closeThreadsDb(); _resetThreadsBackendForTesting(undefined); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

describe.each([['files', false], ['the database', true]] as const)('on %s', (_name, onDb) => {
  beforeEach(async () => {
    closeThreadsDb(); _resetThreadsBackendForTesting(false)
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true }); await fsp.mkdir(path.join(WALNUT_HOME, 'org', 'threads'), { recursive: true })
    await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS } } as never); await refreshPromptInputs()
  })
  const put = async (t: Raw) => { await fsp.writeFile(path.join(WALNUT_HOME, 'org', 'threads', `${N}.json`), JSON.stringify({ version: 1, taskId: N, threads: [t] })); if (onDb) { _resetThreadsBackendForTesting(true); await readThreads(N) } }

  it.each<[string, Raw, boolean]>([
    ['one the card asks now', card(), true],
    ['one with no id, the only one that waits', card({ askId: undefined }), true],
    ['one left open on a card at rest', card(LEFT, { state: 'answered', options: undefined }), false],
    ['one left open beside the one the card asks', card({ ...LEFT, askId: 'ask-bbb222' }, { ask: 'Nails or screws?' }), false],
    ['one with no choices stored', card({ options: undefined }, { options: undefined }), true],
    ['one whose card has the question already', card({}, { ask: ASK }), false],
  ])('%s gets its question, nothing else changes, and it goes back whole', async (_how, t, top) => {
    await put(t)
    const before = await stored(), was = await seen(), plan = await dry({})
    expect([plan.not_adding_up.count, plan.given]).toEqual([0, { stored: [{ node: N, thread: T, reply: rp(2), card: top }], refused: [] }])
    expect(await stored(), 'a dry run writes nothing').toEqual(before)
    const { characters, ...rest } = plan.before
    expect(plan.after).toEqual({ ...rest, characters: characters + ASK.length * (top ? 2 : 1) })
    const wrote = await runOneShape({ dryRunAt: plan.at, step: 'question_given' })
    expect([wrote.given, wrote.nodes.written]).toEqual([plan.given, 1])
    expect(await stored()).toEqual(withIt(before, top))
    expect(await seen()).toEqual(was)
    await undo()
    expect(await stored()).toEqual(before)
  })

  it('one he answered since the list was made is refused alone, and the others on it are stored', async () => {
    const own = { ...LEFT, askId: 'ask-bbb222' }, second = { name: 'A3', id: rp(3), n: 5, at: at(35), filedAt: at(35), kind: 'ask', from: 'ask', text: 'Paint next.\n\nGreen or blue?', options: ['Green', 'Blue'], placed: true, by: BY, ...LEFT, askId: 'ask-ccc333' }
    await put(card({ ...own, undecided: undefined, keptOpen: undefined, acted: { at: at(33), how: 'choice' } }, { state: 'answered', options: undefined, askId: undefined }, [second]))
    const plan = await dry({}, { reply: rp(3), ask: 'Green or blue?' }, { reply: rp(8) })
    expect(plan.given).toEqual({ stored: [{ node: N, thread: T, reply: rp(3), card: false }], refused: [{ node: N, thread: T, reply: rp(2), why: 'not_waiting' }, { node: N, thread: T, reply: rp(8), why: 'reply_not_found' }] })
    const before = await stored()
    await runOneShape({ dryRunAt: plan.at, step: 'question_given' })
    const now = await stored()
    expect(now.messages[0].replies.map((r: Raw) => r.ask)).toEqual([undefined, undefined, 'Green or blue?'])
    await undo()
    expect(await stored()).toEqual(before)
  })

  it('an agent\'s next write leaves what he has to read and decide as it was', async () => {
    await put(card())
    const was = await seen()
    const plan = await dry({}); await runOneShape({ dryRunAt: plan.at, step: 'question_given' })
    await patchThread(N, T, { latest: 'At the shop' } as never, BY, undefined, { author: true } as never)
    expect(await seen()).toEqual(was)
  })

  // The card asks a newer decision that no message holds yet; the one named is older and left open beside it.
  describe.each([['no id on the card', undefined, 'ask-aaa111'], ['no id on the message', 'ask-ccc333', undefined], ['no id on either', undefined, undefined]])('a newer decision that only the card keeps, %s', (_how, onCard, onReply) => {
    it.each([['other words', 'The rail is loose.', 45], ['no words', undefined, 45], ['words that begin the same', `${TEXT} And the rail?`, 45]])('%s: the card never gets the older one\'s question', async (_words, reply, min) => {
      for (const left of [LEFT, {}]) {
        await put(card({ ...left, askId: onReply }, { askId: onCard, reply, replyAt: at(min), needsAt: at(min), options: ['Nails', 'Screws'].map((label, i) => ({ id: `n${i}`, label })) }))
        const plan = await dry({})
        expect(plan.given!.stored.filter((x) => x.card)).toEqual([])
        await runOneShape({ dryRunAt: plan.at, step: 'question_given' })
        expect((await stored()).ask).toBeUndefined()
      }
    })
  })

  it('a client is served the card as before the step, till a later write puts its question anew', async () => {
    const client = async () => withoutSaidAsk((await readThreads(N)).threads[0]! as Raw), asked = (t: Raw) => [t.ask, t.messages[0].replies[1].ask, 'askSaid' in t.messages[0].replies[1]]
    await put(card())
    const before = await client(), plan = await dry({}); await runOneShape({ dryRunAt: plan.at, step: 'question_given' })
    expect((await stored()).ask).toBe(ASK)
    expect(await client()).toEqual(before)
    await patchThread(N, T, { latest: 'At the shop' } as never, BY, undefined, { author: true } as never)
    expect(asked(await client())).toEqual([undefined, undefined, false])
    await patchThread(N, T, { state: 'needs', ask: ASK, reply: 'Oak lasts forty years.', options: PICKS.map((label) => ({ label })), user_kind: 'spending', user_kind_why: 'The fence needs new wood.' } as never, BY, undefined, { author: true } as never)
    expect((await client()).ask).toBe(ASK)
  })

  it('the mark holds for that question and those words alone', () => {
    const r = { name: 'A2', kind: 'ask', text: TEXT, ask: ASK, askSaid: askSaidKey(ASK, TEXT) }
    const on = (more: Raw, ask = ASK) => { const t = withoutSaidAsk({ ask, messages: [{ replies: [{ ...r, ...more }] }] } as Raw); return [t.ask, t.messages[0].replies[0].ask] }
    expect(on({})).toEqual([undefined, undefined])
    expect(on({ acted: { at: at(31), how: 'choice' } })).toEqual([undefined, undefined])
    expect(on({ text: `${TEXT} More.` })).toEqual([ASK, ASK])
    expect(on({ ask: 'Which wood?' }, 'Which wood?')).toEqual(['Which wood?', 'Which wood?'])
    expect(on({}, 'Which wood?')).toEqual(['Which wood?', undefined])
    expect(on({ acted: { at: at(31), how: 'legacy' } })).toEqual([ASK, undefined])
    expect(on({ askSaid: undefined })).toEqual([ASK, ASK])
    const plain = { ask: ASK, messages: [{ replies: [{ ...r, askSaid: undefined }] }] }
    expect(withoutSaidAsk(plain)).toBe(plain)
  })

  it.each<[(typeof NOT_GIVEN)[number] | 'no_thread', Raw, Partial<GivenItem>]>([
    ['no_thread', card(), { thread: 'th-00000000dead' }],
    ['reply_not_found', card(), { reply: rp(9) }],
    ['reply_not_found', card(), { reply: tm(2) }],
    ['not_waiting', card(), { reply: rp(1), ask: 'The gate is fine.' }],
    ['not_waiting', card({ acted: { at: at(35), how: 'choice' } }), {}],
    ['not_waiting', card({}, { closed: { at: at(50), by: 'human', how: 'acked' } }), {}],
    ['has_question', card({ ask: 'Which wood?' }), {}],
    ['not_there', card(), { ask: 'Oak or  pine?' }],
    ['not_there', card(), { ask: ` ${ASK}` }],
    ['no_room', card({ text: 'Oak? '.repeat(THREAD_ASK_MAX).trim() }), { ask: 'Oak? '.repeat(THREAD_ASK_MAX).trim() }],
    ['card_asks_another', card({}, { ask: 'Which wood?' }), {}],
  ])('refused, and named: %s', async (why, t, x) => {
    await put(t)
    const before = await stored(), plan = await dry(x)
    expect(plan.given!.stored).toEqual([])
    expect(plan.given!.refused).toMatchObject([{ why }])
    expect([plan.after, await stored()]).toEqual([plan.before, before])
  })
})
