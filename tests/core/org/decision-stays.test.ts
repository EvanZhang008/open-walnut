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
import { asksDecision } from '../../../src/core/org/undecided.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { fileThreadMessage, mergeThread, noteWordsTakenBack, openNodeThread, patchThread, readThreads, splitThread, writeOwnThreads } from '../../../src/core/org/threads-store.js'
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
  /** He acknowledges each answer he has not read on a card: an agent cannot close one before (thread-node-close.ts). */
  const reads = async (id = ID) => {
    const ack_replies = heads(await thread(id)).flatMap((m) => (validReplies(m.replies) as Raw[]).filter((r) => r.kind !== 'ask' && !r.acted).map((r) => ({ req: m.req, name: r.name })))
    if (ack_replies.length) await patchThread(N, id, { ack_replies } as never, 'human')
  }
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
      await ask(); if (left) await node({ state: 'answered', done: true, reply: 'The soil came today.' }); await reads()
      await expect(node({ close: 'dropped' })).rejects.toThrow('Not closed')
      await expect(node({ close: 'dropped' }), 'both ways to say so are named').rejects.toThrow('void? outdated=why, or close with close_why')
      await expect(node({ close: 'dropped', close_why: '  ' }), 'a blank reason is none').rejects.toThrow('Not closed')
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
      // The reason is the question's, kept past the card's own line, which goes at the agent's next words.
      await node({ state: 'answered', done: true, reply: 'The boards went back to the shop.' })
      expect([(await thread()).outdated, (await asks()).filter((r) => r.ask).map((r) => r.voidWhy)]).toEqual([undefined, ['The bed was sold.']])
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

  /** Two cards of the node that ask him one decision by its id, as two doors of one task stored them. */
  const TWICE = 'ask-abc123'
  const asking = (id: string, n: number, over: Raw = {}): Raw => {
    const t = card(id, n, n === 1 ? 'Raised bed' : 'Compost bin'), options = PICKS.map((label) => ({ label }))
    t.messages[0].replies.push({ name: 'A2', id: rp(n + 20), at: ago(60), filedAt: ago(60), kind: 'ask', text: Q, ask: Q, options: PICKS, askId: TWICE, from: 'ask', placed: true })
    return { ...t, state: 'needs', ask: Q, reply: Q, replyAt: ago(60), reply_by: BY, options, askId: TWICE, needsAt: ago(60), ...over }
  }
  const pickOn = async (id: string) => {
    const [q] = await asks(id), box = heads(await thread(id)).find((m) => validReplies(m.replies).some((r) => r.name === q.name))!
    await write('Oak', { re: box.id, reReplies: [q.name], answers: { ask_id: q.askId } }, id)
  }

  describe('one decision on two cards', () => {
    it.each<[string, boolean, boolean]>([
      ['both as asked', false, false], ['his answer on the one as asked, the other left open', false, true],
      ['his answer on the one left open, the other as asked', true, false], ['both left open', true, true],
    ])('his pick on one ends it on both: %s', async (_how, here, there) => {
      await put([asking(ID, 1), asking(TWO, 2)])
      if (here) await node({ state: 'answered', done: true, reply: 'The soil came today.' }, ID)
      if (there) await node({ state: 'answered', done: true, reply: 'The bin is painted.' }, TWO)
      await pickOn(ID)
      for (const id of [ID, TWO]) {
        expect(await waits(id), id).toMatchObject({ decide: 0, requests: 0 })
        expect((await asks(id))[0].acted, id).toMatchObject({ how: 'choice', pick: { label: 'Oak' } })
        expect((await thread(id)).state, id).not.toBe('needs')
      }
      for (const id of [ID, TWO]) await node({ state: 'answered', done: true, reply: 'The path is swept.' }, id)
      for (const id of [ID, TWO]) expect((await waits(id)).decide, `${id}, after a plain line`).toBe(0)
    })

    it('his own words on one end it on both, and asked again after that it waits again', async () => {
      await put([asking(ID, 1), asking(TWO, 2)])
      await node({ state: 'answered', done: true, reply: 'The bin is painted.' }, TWO)
      await write('Larch, if it is the cheaper one.', {}, ID)
      expect((await waits(TWO)).decide).toBe(0)
      await node({ state: 'answered', reply: 'Larch costs half of oak.' }, ID)
      await ask(Q, TWO)
      expect(await waits(TWO)).toMatchObject(WAITS)
      await node({ state: 'answered', done: true, reply: 'The path is swept.' }, TWO)
      expect(await waits(TWO)).toMatchObject(WAITS)
    })

    it('his question back on one ends nothing on the other (2026-12-27)', async () => {
      await put([asking(ID, 1), asking(TWO, 2)])
      await write('What does larch cost?', {}, ID)
      expect(await waits(TWO)).toMatchObject(WAITS)
    })

    it('an answer of another task, or the agent calling one void, ends the other card\'s in no way', async () => {
      await put([asking(ID, 1), asking(TWO, 2)])
      await node({ close: 'dropped', close_why: 'It is asked on the other card.' }, ID)
      expect(await waits(TWO)).toMatchObject(WAITS)
      await node({ state: 'answered', done: true, reply: 'The bin is painted.' }, TWO)
      expect(await waits(TWO)).toMatchObject(WAITS)
    })

    it('an id given only by likeness of words is no shared id: the other question stays', async () => {
      await put([asking(ID, 1), asking(TWO, 2, { askIdByWords: TWICE })])
      await node({ state: 'answered', done: true, reply: 'The bin is painted.' }, TWO)
      await ask('Paint it green?', TWO, ['Yes, green', 'No']); await write('Yes, green', {}, TWO)
      await pickOn(ID)
      const [q] = (await asks(TWO)).filter((r) => r.askId === TWICE)
      expect(q.acted?.pick).toBeUndefined()
    })

    it('merged, they ask him once', async () => {
      await put([asking(ID, 1), asking(TWO, 2)])
      for (const id of [ID, TWO]) await node({ state: 'answered', done: true, reply: 'The soil came today.' }, id)
      await mergeThread(N, TWO, ID, 'human')
      expect(await waits(ID)).toEqual(WAITS)
    })
  })

  it.each([['as asked', false], ['left open by a plain reply', true]] as const)('a split of the message that holds the question asks him on one card alone: %s', async (_how, left) => {
    const t = card(ID, 1, 'Raised bed')
    await put([t])
    await write('And what wood?'); await ask(); if (left) await node({ state: 'answered', done: true, reply: 'The soil came today.' })
    const box = heads(await thread()).find((m) => validReplies(m.replies).some((r) => r.kind === 'ask'))!
    const { thread: out } = await splitThread(N, ID, box.id, BY)
    const both = async () => [await waits(ID), await waits(out.id)]
    expect((await both()).map((w) => w.decide).sort()).toEqual([0, 1])
    const holder = (await waits(ID)).decide ? ID : out.id
    for (const id of [ID, out.id]) await node({ state: 'answered', done: true, reply: 'The path is swept.' }, id)
    expect((await both()).map((w) => w.decide).sort()).toEqual([0, 1])
    await pickOn(holder)
    expect((await both()).map((w) => w.decide)).toEqual([0, 0])
  })

  it.each([['as asked', false], ['left open by a plain reply', true]] as const)('chat words of his that opened a card, merged into the one that asks, answer it as words filed there do: %s', async (_how, left) => {
    await ask(); if (left) await node({ state: 'answered', done: true, reply: 'The soil came today.' })
    const chat = (text: string) => fileThreadMessage(N, { text, at: new Date().toISOString(), via: 'chat', sid: SID } as never)
    const fresh = (await chat('Oak, it lasts longer')).thread.id
    await mergeThread(N, fresh, ID, BY, { sameDecision: true } as never)
    expect(await waits()).toMatchObject({ decide: 0, requests: 0 })
    expect((await thread()).state).not.toBe('needs')
    // His own merge of a card says nothing of the question.
    await node({ state: 'answered', reply: 'Oak it is, for the raised bed.' }); await ask('Paint it green?', ID, ['Yes, green', 'No'])
    const later = (await chat('The gate squeaks')).thread.id
    await mergeThread(N, later, ID, 'human', { sameDecision: true } as never)
    expect((await waits()).decide).toBe(1)
  })

  it.each([['as asked', false], ['left open by a plain reply', true]] as const)('words of his about something else, on a card put with the one that asks because he asked for it, answer nothing: %s', async (_how, left) => {
    await ask(); if (left) await node({ state: 'answered', done: true, reply: 'The soil came today.' })
    const gate = (await fileThreadMessage(N, { text: 'The gate squeaks', at: new Date().toISOString(), via: 'chat', sid: SID } as never)).thread.id
    await write('put the gate thread together with the raised bed one', {}, TWO)
    await mergeThread(N, gate, ID, BY, { userWords: 'put the gate thread together with the raised bed one' } as never)
    expect((await waits()).decide).toBe(1)
    expect((await asks()).find((r) => r.kind === 'ask')?.acted).toBeUndefined()
  })

  it.each([[true], [false]])('a card the agent opened itself, its question left open, merged into another: that question waits on there (the other waits: %s)', async (waiting) => {
    const opened = async (title: string, q: string, options: string[]) => (await openNodeThread(N, { title, text: q, reply: q, from: 'node', state: 'needs', ask: q, options: options.map((label) => ({ label })), user_kind: 'user_own', user_kind_why: 'It is his garden.' } as never, BY, from, { ...door, sameSubject: true } as never)).id
    await put([card(ID, 1, 'Raised bed')])
    const a = await opened('Beans', 'Climbing beans or bush beans?', ['Climbing', 'Bush']), b = await opened('Lid', 'Pine or cedar for the lid?', ['Pine', 'Cedar'])
    await node({ state: 'answered', done: true, reply: 'The poles are cut.' }, a)
    if (!waiting) await write('Cedar', {}, b)
    await mergeThread(N, a, b, 'human')
    /** The questions the status says he has to decide. */
    const asked = async () => { const says = status5Of(await thread(b) as never, Date.now()).messages as Record<string, string>; return (await asks(b)).filter((r) => says[r.id] === 'decide').map((r) => r.ask).sort() }
    const both = ['Climbing beans or bush beans?', ...(waiting ? ['Pine or cedar for the lid?'] : [])]
    expect(await asked()).toEqual(both)
    await node({ state: 'answered', done: true, reply: 'The path is swept.' }, b)
    expect(await asked()).toEqual(both)
  })

  describe('an answer he took back before the agent had it is an answer nowhere', () => {
    const ROW = 'qm-back-1'
    it.each([['a choice', 'Oak'], ['words of his own', 'Whatever is dry already']] as const)('on a question left open by a plain reply: %s', async (_how, text) => {
      await ask(); await node({ state: 'answered', done: true, reply: 'The soil came today.' })
      await write(text, { key: ROW })
      expect((await waits()).decide).toBe(0)
      await noteWordsTakenBack(N, ROW)
      expect((await waits()).decide).toBe(1)
      expect((await asks()).find((r) => r.kind === 'ask')?.options ?? []).toHaveLength(2)
      await node({ state: 'answered', done: true, reply: 'The gate is shut.' })
      expect((await waits()).decide, 'and a plain reply leaves it').toBe(1)
      await write(text, { key: 'qm-back-2' })
      expect((await waits()).decide, 'answered again').toBe(0)
    })

    it.each([[false, false], [true, false], [false, true], [true, true]])('one decision on two cards (left open: %s, %s): it waits on both again, and a plain reply ends neither', async (a, b) => {
      await put([asking(ID, 1), asking(TWO, 2)])
      if (a) await node({ state: 'answered', done: true, reply: 'The soil came today.' })
      if (b) await node({ state: 'answered', done: true, reply: 'The bin is built.' }, TWO)
      await write('Oak', { key: ROW })
      expect([(await waits()).decide, (await waits(TWO)).decide]).toEqual([0, 0])
      await noteWordsTakenBack(N, ROW)
      expect([(await waits()).decide, (await waits(TWO)).decide]).toEqual([1, 1])
      for (const id of [ID, TWO]) await node({ state: 'answered', done: true, reply: 'The gate is shut.' }, id)
      expect([(await waits()).decide, (await waits(TWO)).decide]).toEqual([1, 1])
      await write('Larch', { key: 'qm-back-2' }, TWO)
      expect([(await waits()).decide, (await waits(TWO)).decide], 'his next answer ends both').toEqual([0, 0])
    })
  })

  it('a question in words that he acknowledged waits no more, by every reader', async () => {
    const t = asking(ID, 1, { options: undefined }); delete t.options; delete t.messages[0].replies[1].options
    await put([t])
    await node({ state: 'answered', done: true, reply: 'The soil came today.' })
    expect([asksDecision(await thread() as never), (await waits()).requests]).toEqual([true, 1])
    await patchThread(N, ID, { ack_replies: [{ req: 1, name: 'A2' }] } as never, 'human')
    expect((await asks())[0].acted).toMatchObject({ how: 'ack' })
    expect([asksDecision(await thread() as never), await waits()]).toEqual([false, { head: 'read', decide: 0, requests: 0 }])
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
      await ask(); if (left) await node({ state: 'answered', done: true, reply: 'The soil came today.' }); await reads()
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
    for (const close of ['acked', 'dropped']) for (const why of [{}, { close_why: '  ' }]) await expect(node({ close, ...why }, own.id)).rejects.toThrow('Not closed')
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
