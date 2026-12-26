/**
 * A decision he has not made never leaves him by itself (src/core/org/undecided.ts; 2026-12-26, threads_request_response).
 * It goes in three ways: he picked or wrote an answer, the agent says it is void and why, or the agent asks another in its
 * place. A plain reply of the agent, whatever state it gives the card, leaves the question and its choices where they are.
 * Through the store's own doors, on both backends. Invented garden data in a temp home.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-decision-stays'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { setAnswerBeforeAsk } from '../../../src/core/org/answer-before-ask-switch.js'
import { ENDED_ASK_WORDS, prepareThreadCapture, threadHintText } from '../../../src/core/org/thread-capture.js'
import { requestsOf, validReplies } from '../../../src/core/org/thread-requests.js'
import { status5Of } from '../../../src/core/org/thread-status5.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { fileThreadMessage, mergeThread, openNodeThread, patchThread, readThreads, writeOwnThreads } from '../../../src/core/org/threads-store.js'
import { refreshPromptInputs } from '../../../src/core/sessions/prompt-inputs.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'

type Raw = Record<string, any>
const N = 'bed-a', BY = `task:${N}` as const, ID = 'th-00000000000a', TWO = 'th-00000000000b', SID = '5e55104a-0000-4000-8000-0000000b0a01'
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
const dir = path.join(WALNUT_HOME, 'org', 'threads')
const tm = (n: number) => `tm-${String(n).padStart(12, '0')}`, rp = (n: number) => `rp-${String(n).padStart(12, '0')}`
const Q = 'Larch or oak for the raised bed?', PICKS = ['Larch', 'Oak']

afterAll(async () => { closeThreadsDb(); _resetThreadsBackendForTesting(undefined); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

describe.each([['files', false], ['the database', true]] as const)('on %s', (_name, onDb) => {
  const card = (id: string, n: number, title: string): Raw => ({ id, title, titled: true, state: 'answered', by: BY, tno: n, createdAt: ago(90), updatedAt: ago(80), messages: [
    { id: tm(n), at: ago(90), text: `${title}?`, asks: `${title}?`, via: 'chat', req: n, round: 'A', answer: { text: `Answer ${n}.`, at: ago(89) },
      replies: [{ name: 'A1', id: rp(n), at: ago(89), filedAt: ago(89), kind: 'answer', text: `Answer ${n}.`, from: 'answer', placed: true, acted: { at: ago(88), how: 'ack' } }] }] })
  const put = async (threads: Raw[]) => {
    closeThreadsDb(); _resetThreadsBackendForTesting(false)
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true }); await fsp.mkdir(dir, { recursive: true })
    await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS } } as never); await refreshPromptInputs(); setAnswerBeforeAsk(true)
    await fsp.writeFile(path.join(dir, `${N}.json`), JSON.stringify({ version: 1, taskId: N, threads }))
    if (onDb) { _resetThreadsBackendForTesting(true); await readThreads(N) }
  }
  beforeEach(() => put([card(ID, 1, 'Raised bed'), card(TWO, 2, 'Compost bin')]))
  const thread = async (id = ID): Promise<Raw> => (await readThreads(N)).threads.find((t) => t.id === id) as Raw
  const heads = (t: Raw): Raw[] => [t.opener, ...t.messages].filter(Boolean)
  const asks = async (id = ID): Promise<Raw[]> => heads(await thread(id)).flatMap((m) => validReplies(m.replies) as Raw[]).filter((r) => r.ask)
  /** The questions that wait on him on a card, by the status rule alone, with the head's word. */
  const waits = async (id = ID) => {
    const t = await thread(id), s = status5Of(t as never, Date.now())
    const on = requestsOf(t as never).filter((r) => r.status === 'needs').length
    return { head: s.thread, decide: Object.values(s.messages).filter((m) => m === 'decide').length, requests: on }
  }
  const WAITS = { head: 'decide', decide: 1, requests: 1 }
  const door = { author: true } as const, from = { sid: SID, host: '__local__' }
  const node = (patch: Raw, id = ID, more: Raw = {}) => patchThread(N, id, patch as never, BY, from, { ...door, ...more })
  const ask = (q = Q, id = ID, options = PICKS) => node({ state: 'needs', ask: q, reply: q, options, user_kind: 'user_own', user_kind_why: 'It is his garden.' }, id)
  const write = (text: string, more: Raw = {}, id = ID) => fileThreadMessage(N, { text, at: new Date().toISOString(), via: 'follow-up', threadId: id, sid: SID, ...more } as never)

  it.each<[string, Raw, Raw]>([
    ['marked done', { state: 'answered', done: true, reply: 'The soil came today.' }, {}],
    ['marked answered on its card line', { state: 'answered', reply: 'The soil came today.', reply_is: 'reply' }, { line: true, said: [{ thread: ID, kind: 'answer', done: true }] }],
    ['marked working', { state: 'working', reply: 'I am filling the bed.' }, {}],
    ['set aside', { state: 'pending' }, {}],
  ])('a plain reply %s leaves the question and its choices', async (_how, patch, more) => {
    await ask()
    expect(await waits()).toEqual(WAITS)
    await node(patch, ID, more)
    expect(await waits()).toEqual(WAITS)
    await node({ state: 'answered', done: true, reply: 'And the path is swept.' })
    expect(await waits()).toEqual(WAITS)
    const [q] = await asks()
    expect([q.ask, (q.choices ?? q.options).map((o: any) => o.label ?? o)]).toEqual([Q, PICKS])
  })

  it('his pick on it ends it, after a plain reply too', async () => {
    await ask(); await node({ state: 'answered', done: true, reply: 'The soil came today.' })
    const [q] = await asks(), box = heads(await thread()).find((m) => validReplies(m.replies).some((r) => r.name === q.name))!
    await write('Oak', { re: box.id, reReplies: [q.name] })
    expect(await waits()).toMatchObject({ decide: 0, requests: 0 })
    expect((await asks())[0].acted.how).toBe('choice')
  })

  it('his words end it: typed on the card, with a question back, or in the question\'s own field; never in another message\'s box', async () => {
    for (const more of [{}, 'field'] as const) {
      await put([card(ID, 1, 'Raised bed'), card(TWO, 2, 'Compost bin')])
      await ask(); await node({ state: 'answered', done: true, reply: 'The soil came today.' })
      await write('and the soil bags?', { re: tm(1), reReplies: ['A1'] })
      expect((await waits()).decide).toBe(1)
      const [q] = await asks(), box = heads(await thread()).find((m) => validReplies(m.replies).some((r) => r.name === q.name))!
      await write('What does larch cost?', more === 'field' ? { re: box.id, reReplies: [q.name] } : {})
      expect(await waits()).toMatchObject({ decide: 0, requests: 0 })
      expect((await asks())[0].acted).toMatchObject({ how: 'reply', ended: true })
    }
  })

  it('the agent is told with his words, once, that the question is over and must be asked again', async () => {
    await ask(); await node({ state: 'answered', done: true, reply: 'The soil came today.' })
    const task = { id: N, title: 'Bed A' } as never
    const told = async (text: string, key: string) => {
      const got = await prepareThreadCapture({ task, message: text, inChat: true, threadId: ID, key, sid: SID }) as Raw | null
      await got!.commit({ told: true })
      return threadHintText(got!.hint)
    }
    expect(await told('What does larch cost?', 'key-1')).toContain(ENDED_ASK_WORDS)
    expect(await told('and oak?', 'key-2')).not.toContain(ENDED_ASK_WORDS)
    // Nothing new is said: the words his reply to a waiting decision always brought.
    expect(Buffer.byteLength(` ${ENDED_ASK_WORDS}`)).toBeLessThanOrEqual(444)
  })

  it('it is void only by the agent\'s own word, with why: a close with its reason, or the line that says the words no longer hold', async () => {
    for (const left of [false, true]) {
      await put([card(ID, 1, 'Raised bed')])
      await ask(); if (left) await node({ state: 'answered', done: true, reply: 'The soil came today.' })
      await expect(node({ close: 'dropped' })).rejects.toThrow('Not closed')
      await expect(node({ close: 'dropped', close_why: '  ' })).rejects.toThrow('close_why is empty')
      expect((await waits()).decide).toBe(1)
      await node({ close: 'dropped', close_why: 'The bed was sold.' })
      expect((await thread()).closed).toMatchObject({ how: 'dropped', by: BY, why: 'The bed was sold.' })
      expect((await waits()).decide).toBe(0)
    }
    for (const left of [false, true]) {
      await put([card(ID, 1, 'Raised bed')])
      await ask(); if (left) await node({ state: 'answered', done: true, reply: 'The soil came today.' })
      await node({ outdated: 'The bed was sold.' })
      expect([(await thread()).closed, (await waits()).decide, (await thread()).outdated.why]).toEqual([undefined, 0, 'The bed was sold.'])
    }
  })

  it('another question of the agent takes its place, and so does a card that names this one in supersedes', async () => {
    await ask(); await node({ state: 'answered', done: true, reply: 'The soil came today.' })
    await ask('Pine or cedar for the lid?', ID, ['Pine', 'Cedar'])
    expect(await waits()).toEqual(WAITS)
    expect((await asks()).filter((r) => r.kind === 'ask' && !r.acted).map((r) => r.ask)).toEqual(['Pine or cedar for the lid?'])
    await node({ state: 'answered', done: true, reply: 'The lid is measured.' })
    expect(await waits()).toEqual(WAITS)
    const next = await openNodeThread(N, { title: 'Lid', text: 'Buy the lid?', reply: 'Buy the lid?', from: 'node', state: 'needs', ask: 'Buy the lid?', options: [{ label: 'Buy' }, { label: 'Make' }], user_kind: 'user_own', user_kind_why: 'It is his money.', supersedes: [ID] } as never, BY, from, { ...door, sameSubject: true } as never)
    expect([(await waits()).requests, (await waits(next.id)).requests]).toEqual([0, 1])
  })

  it('the same question asked again is one, and a plain reply after it leaves it again', async () => {
    await ask(); await node({ state: 'answered', done: true, reply: 'The soil came today.' })
    await ask()
    expect(await waits()).toEqual(WAITS)
    await node({ state: 'answered', done: true, reply: 'The path is swept.' })
    expect(await waits()).toEqual(WAITS)
    await write('Oak, please')
    expect((await waits()).decide).toBe(0)
  })

  it.each([[ID, TWO], [TWO, ID]])('two cards merged, each with an open question: both stay (%s goes)', async (a, b) => {
    await ask(); await ask('Pine or cedar for the lid?', TWO, ['Pine', 'Cedar'])
    for (const id of [ID, TWO]) await node({ state: 'answered', done: true, reply: 'The soil came today.' }, id)
    await mergeThread(N, a, b, 'human')
    expect(await waits(b)).toMatchObject({ head: 'decide', decide: 2 })
    await node({ state: 'answered', done: true, reply: 'The gate is shut.' }, b)
    expect(await waits(b)).toMatchObject({ head: 'decide', decide: 2 })
    // Another question takes the place of the card's own; the one that came with the merge waits on.
    await ask('Paint it green?', b, ['Yes, green', 'No'])
    expect((await waits(b)).decide).toBe(2)
    // Words that name neither end neither once both are left open; each is answered on its own.
    await node({ state: 'answered', done: true, reply: 'The path is swept.' }, b)
    await write('and the path?', {}, b)
    expect((await waits(b)).decide).toBe(2)
  })

  it('he closes the card: that ends it', async () => {
    await ask(); await node({ state: 'answered', done: true, reply: 'The soil came today.' })
    await patchThread(N, ID, { close: 'acked' } as never, 'human')
    expect((await waits()).decide, 'his Acknowledge of the answer beside it decides nothing').toBe(1)
    await patchThread(N, ID, { close: 'dropped' } as never, 'human')
    expect((await thread()).closed).toMatchObject({ how: 'dropped', by: 'human' })
    expect((await waits()).decide).toBe(0)
  })

  describe.each([['asked last', false], ['left open by a plain reply', true]] as const)('closed as void with its question %s', (_how, left) => {
    const WHY = { user_kind: 'user_own', user_kind_why: 'It is his garden.' }, NEWS = 'The lab says a bucket of lime per square metre.'
    beforeEach(async () => {
      await ask(); if (left) await node({ state: 'answered', done: true, reply: 'The soil came today.' })
      await node({ close: 'dropped', close_why: 'The bed was sold.' })
    })

    it.each<[string, Raw]>([
      ['as it is', {}], ['snoozed', { state: 'pending' }], ['as work', { state: 'working' }], ['as answered', { state: 'answered' }], ['as done', { state: 'answered', done: true }],
      ['snoozed, with words that only tell', { state: 'pending', reply: 'I am digging the bed now.' }],
    ])('opened again %s, it asks him again, so it names its kind: never dropped in silence, nor back by itself', async (_as, patch) => {
      await expect(node({ reopen: true, ...patch })).rejects.toMatchObject({ code: 'user_kind' })
      expect((await thread()).closed).toMatchObject({ how: 'dropped' })
      await node({ reopen: true, ...patch, ask: Q, options: PICKS, ...WHY })
      expect((await thread()).closed).toBeUndefined()
      expect(await waits()).toEqual(WAITS)
      await node({ state: 'answered', done: true, reply: 'The path is swept.' })
      expect(await waits()).toEqual(WAITS)
    })

    it('opened by a result of the agent, the old question is over: the result is his to read', async () => {
      for (const patch of [{ state: 'answered', reply: NEWS }, { reopen: true, state: 'answered', reply: NEWS }]) {
        await node(patch)
        expect((await thread()).closed).toBeUndefined()
        expect(await waits()).toMatchObject({ head: 'read', decide: 0, requests: 0 })
        await node({ state: 'answered', done: true, reply: 'The path is swept.' })
        expect((await waits()).decide).toBe(0)
        await node({ close: 'dropped', close_why: 'The bed was sold.' }).catch(() => {})
      }
    })

    it('a follow-up of his opens it and asks nothing of him by itself', async () => {
      await write('What did the bed sell for?')
      expect((await thread()).closed).toBeUndefined()
      expect((await waits()).decide).toBe(0)
    })
  })

  it('beside a question of his: the agent\'s decision answers it, a plain reply answers the next one, and each waits only for its own answer', async () => {
    const owed = async () => (status5Of(await thread() as never, Date.now()).unanswered ?? []).length
    await write('When do the pots come?')
    expect(await owed()).toBe(1)
    await ask()
    expect([await owed(), (await waits()).decide]).toEqual([0, 1])
    await node({ state: 'answered', done: true, reply: 'The soil came today.' })
    expect([await owed(), (await waits()).decide]).toEqual([0, 1])
    // His next question in another message's box leaves the decision open, and has no answer yet: neither lets the card close.
    await write('And the soil bags?', { re: tm(1), reReplies: ['A1'] })
    expect([await owed(), (await waits()).decide]).toEqual([1, 1])
    await expect(node({ close: 'dropped', close_why: 'The bed was sold.' })).rejects.toThrow('Not closed')
    await node({ state: 'answered', done: true, reply: 'The bags are stacked by the shed.' })
    expect([await owed(), (await waits()).decide]).toEqual([0, 1])
  })

  it('chat words of his that the agent files on the card are his answer too', async () => {
    await ask(); await node({ state: 'answered', done: true, reply: 'The soil came today.' })
    await fileThreadMessage(N, { text: 'What does larch cost?', at: new Date().toISOString(), via: 'chat', threadId: ID, sid: SID } as never)
    expect((await waits()).decide).toBe(0)
  })

  it('a card the agent opened itself is not closed over its open question by a done line, nor by a close with no reason', async () => {
    const own = await openNodeThread(N, { title: 'Lid', text: 'Buy the lid?', reply: 'Buy the lid?', from: 'node', state: 'needs', ask: 'Buy the lid?', options: [{ label: 'Buy' }, { label: 'Make' }], user_kind: 'user_own', user_kind_why: 'It is his money.' } as never, BY, from, { ...door, sameSubject: true } as never)
    await writeOwnThreads(N, () => ({ writes: [{ id: own.id, patch: { close: 'dropped' }, fallback: { state: 'answered', reply: 'The lid is measured.' } }], opens: [] }), BY)
    expect([(await thread(own.id)).closed, (await waits(own.id)).requests]).toEqual([undefined, 1])
    await writeOwnThreads(N, () => ({ writes: [{ id: own.id, patch: { close: 'dropped' } }], opens: [] }), BY)
    expect([(await thread(own.id)).closed, (await waits(own.id)).requests]).toEqual([undefined, 1])
  })

  it('with the Requests off, the agent\'s own word on where the card stands takes its question back, as it did', async () => {
    await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS, threads_request_response: false } } as never); await refreshPromptInputs()
    await ask(); await node({ state: 'answered', done: true, reply: 'The soil came today.' })
    expect((await waits()).decide).toBe(0)
  })

  it('what left him before this rule stays gone, through later writes of the agent too', async () => {
    const q = { name: 'A2', id: rp(9), at: ago(60), filedAt: ago(60), kind: 'ask', text: Q, ask: Q, options: PICKS, askId: 'ak-0000000071', from: 'ask' }
    const old = card(ID, 1, 'Raised bed'); old.askId = 'ak-0000000071'; old.needsAt = ago(60)
    old.messages[0].replies.push(q, { name: 'A3', id: rp(10), at: ago(50), filedAt: ago(50), kind: 'answer', text: 'The soil came.', from: 'answer', acted: { at: ago(40), how: 'ack' } })
    await put([old])
    expect((await waits()).decide).toBe(0)
    await node({ state: 'answered', done: true, reply: 'The path is swept.' })
    expect((await waits()).decide).toBe(0)
  })
})
