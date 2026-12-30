/**
 * A decision he has not made never leaves him by itself (src/core/org/undecided.ts).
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
import { ENDED_ASK_WORDS, endedAskWords, endedQuestionWords, ENDED_QUESTION_WORDS, prepareThreadCapture, threadHintText } from '../../../src/core/org/thread-capture.js'
import { answerSaid } from '../../../src/core/org/answer-said.js'
import { hisRepliesSince } from '../../../src/core/org/card-pointer.js'
import { waitingOnCard } from '../../../src/core/org/asked-answer.js'
import { BOARD_CHOICE_REF } from '../../../src/core/org/held-marks.js'
import { settleHeldThread } from '../../../src/core/org/held-thread-model.js'
import { settleHeldInWords } from '../../../src/core/org/held-his-words.js'
import { letterOutcome } from '../../../src/core/human-inbox/letter-threads.js'
import { settleLetterThread } from '../../../src/core/org/letter-thread-model.js'
import { placeTurn } from '../../../src/core/org/thread-chat-first.js'
import { sweepUnseen } from '../../../src/core/org/thread-sweep.js'
import { hasThreadNews } from '../../../src/core/org/thread-view.js'
import { requestsOf, validReplies } from '../../../src/core/org/thread-requests.js'
import { status5Of, unansweredOf } from '../../../src/core/org/thread-status5.js'
import { endedUnanswered } from '../../../src/core/org/thread-return.js'
import { withAnswerBy } from '../../../src/lib/answer-by.js'
import { asksDecision } from '../../../src/core/org/undecided.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { fileThreadMessage, mergeThread, noteWordsTakenBack, openNodeThread, patchThread, readThreads, setThreadAnswers, splitThread, writeOwnThreads, writeThreadsFor } from '../../../src/core/org/threads-store.js'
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

  it.each([
    ['as labels', ['Larch', 'Oak (recommended)'], ['Larch', 'Oak (recommended)']],
    ['the mark in the option\'s own field first', [{ label: 'Oak', recommended: true }, { label: 'Larch' }], ['Oak (recommended)', 'Larch']],
    ['the mark dropped', ['Oak (recommended)', 'Larch'], ['Larch', 'Oak']],
  ])('the same choices again with the pick\'s mark in a label, under new words and no question: it asks on (%s)', async (_how, first, again) => {
    await ask(Q, ID, first as never)
    await node({ state: 'needs', reply: 'The timber yard closes on Friday.', options: again })
    expect(await waits()).toEqual(WAITS)
    expect((await thread()).ask).toBe(Q)
    const open = (await asks()).filter((r) => !r.acted)
    expect(open.map((r) => [r.ask, (r.choices ?? r.options).map((o: any) => o.label ?? o).sort()])).toEqual([[Q, PICKS]])
  })

  it('his pick on it ends it, after a plain reply too', async () => {
    await ask(); await node({ state: 'answered', done: true, reply: 'The soil came today.' })
    const [q] = await asks(), box = heads(await thread()).find((m) => validReplies(m.replies).some((r) => r.name === q.name))!
    await write('Oak', { re: box.id, reReplies: [q.name] })
    expect(await waits()).toMatchObject({ decide: 0, requests: 0 })
    expect((await asks())[0].acted.how).toBe('choice')
  })

  it('his words end it: typed on the card, with a question back, or in the question\'s own field, or in another box of its Request', async () => {
    for (const more of [{}, 'field', 'beside'] as const) {
      await put([card(ID, 1, 'Raised bed'), card(TWO, 2, 'Compost bin')])
      await ask(); await node({ state: 'answered', done: true, reply: 'The soil came today.' })
      const [q] = await asks(), box = heads(await thread()).find((m) => validReplies(m.replies).some((r) => r.name === q.name))!
      await write('What does larch cost?', more === 'field' ? { re: box.id, reReplies: [q.name] } : more === 'beside' ? { re: tm(1), reReplies: ['A1'] } : {})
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
    const named = `"${Q}" (${(await asks())[0]!.askId})`
    expect(await told('What does larch cost?', 'key-1')).toContain(` ${endedAskWords(named)}`)
    const next = await told('and oak?', 'key-2')
    expect(next).not.toContain('It ended the decision')
    expect(next).not.toContain(Q)
    // Beside the words his reply to a waiting decision always brought, only the question with its id and that he chose none, on that one message.
    expect(Buffer.byteLength(` ${ENDED_ASK_WORDS}`)).toBeLessThanOrEqual(444)
    expect(Buffer.byteLength(` ${endedAskWords(named)}`)).toBeLessThanOrEqual(444 + 20 + Buffer.byteLength(named))
  })

  describe('that note names the question his words ended', () => {
    const task = { id: N, title: 'Bed A' } as never
    let k = 0
    const note = async (text: string, more: Raw = {}) => {
      const got = await prepareThreadCapture({ task, message: text, inChat: true, threadId: ID, key: `named-${++k}`, sid: SID, ...more }) as Raw
      return { said: threadHintText(got.hint) as string, q: got.hint.endedQuestion as string | undefined }
    }
    /** An id in brackets, a space and the full stop after it. */
    const ID_BYTES = 40
    const LONG = 'Shall I plant the larch hedge along the north wall this week, before the frost comes, or wait for the spring rain?'
    const ZH = '\u82b1\u56ed\u5317\u9762\u7684\u7bf1\u7b06\u662f\u73b0\u5728\u5c31\u79cd\u843d\u53f6\u677e\uff0c\u8fd8\u662f\u7b49\u5230\u6625\u5929\u4e0b\u8fc7\u96e8\u4ee5\u540e\u518d\u79cd\u6a61\u6811\uff1f\u6211\u5efa\u8bae\u73b0\u5728\u79cd\uff0c\u571f\u8fd8\u6ca1\u6709\u51bb\u4e0a\u3002'

    it('cut at a word, in English and in Chinese, within its bytes', async () => {
      await ask(LONG)
      const en = await note('What does it cost?')
      expect(en.said).toContain('It ended the decision that waited there, no option chosen: "Shall I plant the larch hedge along the north wall this week, before the frost\u2026" (')
      expect(en.said).toContain(`(${(await asks())[0]!.askId}). Answer each thing he says first.`)
      expect(Buffer.byteLength(endedAskWords(en.q)) - Buffer.byteLength(ENDED_ASK_WORDS)).toBeLessThanOrEqual(20 + 2 + 82 + ID_BYTES)
      await put([card(ID, 1, 'Raised bed')]); await ask(ZH)
      const zh = await note('What does it cost?')
      const said = /^"(.*)\u2026" \(/.exec(zh.q!)![1]!
      expect([ZH.startsWith(said), [...said].length > 35]).toEqual([true, true])
      expect(Buffer.byteLength(endedAskWords(zh.q)) - Buffer.byteLength(ENDED_ASK_WORDS)).toBeLessThanOrEqual(20 + 2 + 122 + ID_BYTES)
    })

    it('one left open by a plain reply, and of two the one whose field he wrote in', async () => {
      await ask(); await node({ state: 'answered', done: true, reply: 'The soil came today.' })
      expect((await note('What does larch cost?')).q).toBe(`"${Q}" (${(await asks())[0]!.askId})`)
      await put([card(ID, 1, 'Raised bed'), card(TWO, 2, 'Compost bin')])
      const BIN = 'Where does the compost bin go?'
      await ask(); await ask(BIN, TWO, ['By the shed', 'Behind the hedge'])
      await mergeThread(N, TWO, ID, 'human', { sameDecision: true } as never)
      await node({ state: 'answered', done: true, reply: 'The path is swept.' })
      const on = heads(await thread()).flatMap((m) => (validReplies(m.replies) as Raw[]).filter((r) => r.kind === 'ask' && !r.acted).map((r) => ({ q: r.ask, id: r.askId, box: { re: m.id, replies: [r.name] } })))
      expect(on.map((x) => x.q).sort()).toEqual([Q, BIN].sort())
      for (const { q, id, box } of on) expect((await note('What does it cost?', { box })).q).toBe(`"${q}" (${id})`)
    })

    it('a code in the question is masked, as in the title beside it; a question of nothing else is not named', async () => {
      await ask('Is the shed password: Larch-4471-oak right?')
      const { said, q } = await note('Which shed?')
      expect(q).toBeTruthy()
      expect(said).not.toContain('Larch-4471-oak')
    })

    it('a pick says nothing of it, and a button pressed with words of his names it once', async () => {
      await ask()
      expect((await note('Oak')).said).not.toContain('It ended the decision')
      const { said } = await note('Oak\n\nand how thick?')
      expect(said.split(Q)).toHaveLength(2)
    })

    it('a task that keeps no Threads is told the same, and with no question known the words are as before', () => {
      const base = { threadId: ID, title: 'Raised bed', created: false, followUp: true, duplicate: false, open: [], closed: [], endedAsk: true as const, endedOnly: true as const }
      const named = `"${Q}" (ask-larch1)`
      expect(threadHintText({ ...base, endedQuestion: named })).toBe(endedQuestionWords(named))
      expect(endedQuestionWords(named)).toMatch(/^His words ended the question you had waiting on him, no option chosen: "Larch or oak for the raised bed\?" \(ask-larch1\)\. Answer each thing he says first\./)
      expect(threadHintText(base)).toBe(ENDED_QUESTION_WORDS)
      expect(ENDED_ASK_WORDS).toMatch(/^It ended the decision that waited there\. Answer each thing/)
    })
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

  it('another question of the agent takes its place where it names this one, and so does a card that names it in supersedes', async () => {
    await ask(); await node({ state: 'answered', done: true, reply: 'The soil came today.' })
    const first = (await asks()).find((r) => r.ask)!.askId!
    await ask('Pine or cedar for the lid?', ID, ['Pine', 'Cedar'])
    expect((await waits()).decide, 'said by nobody, both stand').toBe(2)
    await node({ supersedes: [first] })
    expect(await waits()).toEqual(WAITS)
    expect((await asks()).filter((r) => r.kind === 'ask' && !r.acted).map((r) => r.ask)).toEqual(['Pine or cedar for the lid?'])
    await node({ state: 'answered', done: true, reply: 'The lid is measured.' })
    expect(await waits()).toEqual(WAITS)
    const next = await openNodeThread(N, { title: 'Lid', text: 'Buy the lid?', reply: 'Buy the lid?', from: 'node', state: 'needs', ask: 'Buy the lid?', options: [{ label: 'Buy' }, { label: 'Make' }], user_kind: 'user_own', user_kind_why: 'It is his choice of lid.', supersedes: [ID] } as never, BY, from, { ...door, sameSubject: true } as never)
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
    // Another question takes the place of none: the card's own and the one that came with the merge wait on.
    await ask('Paint it green?', b, ['Yes, green', 'No'])
    expect((await waits(b)).decide).toBe(3)
    // Words that name neither end neither once both are left open; each is answered on its own.
    await node({ state: 'answered', done: true, reply: 'The path is swept.' }, b)
    await write('and the path?', {}, b)
    expect((await waits(b)).decide).toBe(3)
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

  /** His chat words answer a decision only where the agent that read them says so (src/core/org/asked-answer.ts); no code reads them. */
  describe('his chat words', () => {
    let last = 0
    const now = () => new Date((last = Math.max(Date.now(), last + 1))).toISOString()
    const chat = async (...texts: string[]) => { const ids: string[] = []; for (const text of texts) ids.push((await fileThreadMessage(N, { text, at: now(), via: 'chat', sid: SID, asksLines: true } as never)).thread.id); return ids }
    /** The turn's end: each of his chat messages joins the one card the reply's lines write, by the placing rule, then the line is written. */
    const turn = async (texts: string[], patch: Raw = { state: 'working', reply: 'I am on it.' }) => {
      for (const id of await chat(...texts)) {
        const file = await readThreads(N), t = file.threads.find((x) => x.id === id)!
        expect(placeTurn(file.threads, [{ thread: ID, state: patch.state }] as never, [t]).get(id), 'it joins the card').toEqual({ how: 'join', into: ID })
        await mergeThread(N, id, ID, BY, { record: false })
      }
      await node(patch)
    }
    const filed = async (texts: string[]) => { for (const text of texts) await fileThreadMessage(N, { text, at: now(), via: 'import', writer: BY, threadId: ID } as never); await node({ state: 'working', reply: 'I am on it.' }) }
    const DOORS = [['joined at the turn\'s end', turn], ['filed by the agent', filed]] as const
    const said = async (words: string, more: Raw = {}) => (await answerSaid(N, ID, words, { writer: N, ...more }))?.why ?? null
    const copies = async (text: string) => (await readThreads(N)).threads.flatMap((t) => t.messages).filter((m) => m.text === text).length
    const LETTER = { letter: { id: 'lt-0a1d', task: N, options: PICKS.map((label) => ({ id: label.toLowerCase(), label })) } }
    const BOARD = { choice: { board: 'b1', id: 'ch-0a1d', options: PICKS.map((label) => ({ value: label.toLowerCase(), label })) } }
    const item = (mark: Raw): Raw => ({ id: ID, title: Q, titled: true, ask: Q, state: 'needs', by: BY, createdAt: ago(30), updatedAt: ago(30), opener: { text: Q, at: ago(30), from: mark.letter ? 'letter' : 'node', ref: mark.letter ? mark.letter.id : BOARD_CHOICE_REF, by: BY, round: 'A' }, messages: [], ...mark })
    /** A letter's or a Board choice's card as Walnut opens it: through the write that files its question. */
    const opens = async (mark: Raw, read?: boolean) => { await put([]); await writeThreadsFor(N, (cur) => ({ file: { ...cur, threads: [{ ...item(mark), ...(read === undefined ? {} : { messages: answered(read).messages }) }] as never }, out: null })) }
    /** The card with his question and its answer, which he acknowledged or has not read. */
    const answered = (read: boolean): Raw => { const c = card(ID, 1, 'Raised bed'); if (!read) delete c.messages[0].replies[0].acted; return c }
    const report = (): Raw => ({ ...card(ID, 1, 'Raised bed'), reportAsk: { id: 'ask-beans1', at: ago(40), ask: Q, options: PICKS } })
    const two = async (a = PICKS, b = ['Green', 'Blue']) => { await ask(Q, ID, a); await ask('Green or blue?', TWO, b); await mergeThread(N, TWO, ID, 'human', { sameDecision: true } as never) }
    /** Every kind of decision a card holds, how many wait on it, and what says so. */
    const KINDS: Array<[string, () => Promise<unknown>, number]> = [
      ['its own question', () => ask(), 1], ['one left open by a plain reply', async () => { await ask(); await node({ state: 'answered', done: true, reply: 'The soil came today.' }) }, 1],
      ['two on one card', () => two(), 2], ['a letter', () => opens(LETTER), 1], ['a Board choice', () => opens(BOARD), 1], ['its task\'s own question', () => put([report()]), 1],
    ]
    const open = async () => waitingOnCard(await thread() as never)

    it.each([['a letter', LETTER], ['a Board choice', BOARD]] as const)('%s he has not answered waits on him whatever state the agent gives its card', async (_kind, mark) => {
      for (const patch of [{ state: 'working', latest: 'Looking.' }, { state: 'pending', latest: 'Waiting for the soil.' }, { state: 'answered', done: true, reply: 'The soil came today.' }]) {
        await opens(mark); await node(patch)
        expect([(await open()).map((w) => w.labels.length), (await waits()).head, (await waits()).requests, asksDecision(await thread() as never)], patch.state).toEqual([[2], 'decide', 1, true])
      }
    })

    describe.each(DOORS)('%s', (_door, by) => {
      it.each(KINDS)('end nothing by themselves: %s', async (_kind, asked, n) => {
        for (const text of ['no, wait', 'what is the difference?', 'wait, larch', 'Larch? hmm', 'the roses need water', 'Oak', 'oak.']) {
          await put([card(ID, 1, 'Raised bed'), card(TWO, 2, 'Compost bin')]); await asked()
          expect(await open(), `${text}: before`).toHaveLength(n)
          await by([text])
          expect((await open()).map((w) => w.labels.length), text).toEqual(Array(n).fill(2))
          const t = await thread()
          expect(t.messages.filter((m: Raw) => m.text === text), 'his words are on the card, once').toHaveLength(1)
          expect((await asks()).filter((r) => r.kind === 'ask' && r.acted), text).toEqual([])
          if (!t.reportAsk) expect((await waits()).head, text).toBe('decide')
          // Another task whose own question this card holds (card-pointer.ts) reads no answer in them either.
          expect(hisRepliesSince(t as never, { thread: ID, at: ago(60) } as never).map((m) => m.text), text).toEqual([])
        }
      })

      it('a choice\'s label alone is no pick either: his Yes was to another question of the chat', async () => {
        await put([card(ID, 1, 'Old shed')]); await ask('Shall I burn down the old shed?', ID, ['Yes', 'No']); await by(['Yes'])
        expect([(await waits()).decide, (await asks())[0].acted, (await thread()).messages.at(-1).picked]).toEqual([1, undefined, undefined])
      })
    })

    it('the choice the agent quotes, whole, is his pick; case, spaces and the end\'s marks aside; any other words are words of his own', async () => {
      const [yes, no] = ['\u8981', '\u4e0d\u8981'] // "want", "do not want": the first stands inside the second
      for (const [text, words, picks, pick] of [
        ['Oak', 'Oak', PICKS, 'Oak'], ['oak.', 'oak.', PICKS, 'Oak'], ['larch is too dark, so oak for the bed', 'oak for the bed', PICKS, null], ['I think Larch then', 'I think Larch then', PICKS, null],
        ['Oak\nno, wait, larch', 'Oak\nno, wait, larch', PICKS, null], [`${no}\u3002`, `${no}\u3002`, [yes, no], no], [`${no}\u4e86\u5427`, `${no}\u4e86\u5427`, [yes, no], null], ['Oak', 'Oak', [], null],
      ] as Array<[string, string, string[], string | null]>) {
        await put([card(ID, 1, 'Raised bed')]); await ask(Q, ID, picks); await turn([text])
        expect((await waits()).decide, text).toBe(1)
        expect(await said(words), text).toBeNull()
        const q = (await asks())[0], m = (await thread()).messages.find((x: Raw) => x.text.startsWith(text.split('\n')[0]))
        expect([q.acted.at, q.acted.how, q.acted.pick?.label ?? null, m.answers?.ask_id, m.picked ?? null], text).toEqual([m.at, pick ? 'choice' : 'reply', pick, q.askId, pick ? true : null])
      }
    })

    it('the question of his task\'s report keeps the explanation he decided on with the chat answer the agent marks', async () => {
      const explained = `Larch is cheaper, oak lasts longer.\n\n${Q}`
      await put([{ ...card(ID, 1, 'Raised bed'), reportAsk: { id: 'ask-beans1', at: ago(40), ask: Q, options: PICKS, explained } }]); await turn(['Oak'])
      expect((await open()).map((w) => w.kind)).toEqual(['report'])
      expect(await said('Oak')).toBeNull()
      const q = (await asks()).filter((r) => r.askId === 'ask-beans1')
      expect([q.map((r) => [r.text, r.acted?.pick?.label]), await open()]).toEqual([[[explained, 'Oak']], []])
    })

    it('an answer the agent marked waits for no reply, and the next question follows it', async () => {
      for (const words of ['Oak', 'the darker one, please']) {
        await put([card(ID, 1, 'Raised bed')]); await ask(); await turn([words]); expect(await said(words), words).toBeNull()
        const t = await thread()
        expect([status5Of(t as never, Date.now()).unanswered, unansweredOf(t as never), endedUnanswered(t as never)], words).toEqual([undefined, [], false])
        await ask('Water by hand or by hose?', ID, ['Hand', 'Hose'])
        expect((await waits()).head, words).toBe('decide')
      }
    })

    it('a question of his in the chat that ended nothing still has no answer once another decision is asked beside the one there', async () => {
      await ask(); await turn(['How long does larch last?'], { state: 'working', latest: 'Looking.' })
      const owed = unansweredOf((await thread()) as never)
      expect(owed).toHaveLength(1)
      await ask('Water by hand or by hose?', ID, ['Hand', 'Hose'])
      expect(unansweredOf((await thread()) as never)).toEqual(owed)
      expect((await waits()).decide).toBe(2)
    })

    it('a call whose caller has stopped waiting writes nothing', async () => {
      await ask(); await turn(['the darker one, please'])
      const before = await readThreads(N)
      expect(await withAnswerBy(Date.now() - 1, () => said('the darker one, please'))).toContain('ran out of time')
      expect(await readThreads(N)).toEqual(before)
      expect(await said('the darker one, please')).toBeNull()
    })

    it('a quote under 6 letters is his whole message, and the refusal says so', async () => {
      await ask(); await turn(['maybe oak, it lasts'])
      const why = (await said('oak'))!
      expect([why, why.split('\n').length]).toEqual([expect.stringContaining('quote the whole message'), 1])
      expect(why).toContain('under 6 letters')
      expect(await said('maybe oak, it lasts')).toBeNull()
    })

    it('he changed his mind in the chat: the newest words stand, in one turn and in a later one', async () => {
      await put([card(ID, 1, 'Raised bed'), card(TWO, 2, 'Compost bin')]); await ask(); await turn(['Larch', 'actually, oak please'])
      expect([await said('Larch'), (await asks())[0].acted.pick?.label]).toEqual([null, 'Larch'])
      expect([await said('actually, oak please'), (await asks())[0].acted]).toEqual([null, expect.objectContaining({ how: 'reply', ended: true, at: (await thread()).messages.at(-1).at })])
      await turn(['Oak'], { state: 'answered', done: true, reply: 'Changed.' })
      expect([await said('Oak'), (await asks())[0].acted.pick?.label]).toEqual([null, 'Oak'])
      // The older words again change nothing.
      expect([await said('Larch'), (await asks())[0].acted.pick?.label, await open()]).toEqual([null, 'Oak', []])
      // A pick changed to another is kept as his press keeps it.
      await put([card(ID, 1, 'Raised bed')]); await ask(); await turn(['Larch']); await said('Larch'); await turn(['Oak']); await said('Oak')
      expect((await thread()).messages.at(-1).repick).toMatchObject({ was: 'Larch', options: PICKS })
    })

    it('a decision on two cards: the changed mind reaches the other card too', async () => {
      await put([asking(ID, 1), asking(TWO, 2)]); await turn(['Larch']); await said('Larch'); await turn(['Oak'])
      expect(await said('Oak')).toBeNull()
      expect([(await asks(ID))[0].acted.pick?.label, (await asks(TWO))[0].acted.pick?.label]).toEqual(['Oak', 'Oak'])
    })

    it('what a session filed as his is no proof that he wrote it; his own words are, whatever is filed beside them', async () => {
      await ask(); await filed(['Oak, he told me'])
      expect(await said('Oak, he told me')).toContain('no message of his says')
      expect((await waits()).decide).toBe(1)
    })

    it.each(KINDS.filter(([kind]) => !/letter|Board|two/.test(kind)))('the agent\'s word ends it by his message, wherever that is: %s', async (_kind, asked) => {
      const words = 'the reddish one, please'
      for (const where of ['on the card', 'in the chat', 'on another card'] as const) {
        await put([card(ID, 1, 'Raised bed'), card(TWO, 2, 'Compost bin')]); await asked()
        if (!(await readThreads(N)).threads.some((t) => t.id === TWO)) await put([...(await readThreads(N)).threads as Raw[], card(TWO, 2, 'Compost bin')])
        if (where === 'on the card') await turn([words]); else if (where === 'in the chat') await chat(words); else await write(words, {}, TWO)
        expect(await open(), where).toHaveLength(1)
        expect(await said(words), where).toBeNull()
        expect(await open(), where).toEqual([])
        expect(await waits(), where).toMatchObject({ decide: 0, requests: 0 })
        const t = await thread(), m = t.messages.filter((x: Raw) => x.text === words)
        expect([m.length, m[0].beside, t.state === 'needs', t.options], where).toEqual([1, undefined, false, undefined])
        const q = (await asks()).find((r) => r.kind === 'ask')
        if (q) expect(q.acted, where).toMatchObject({ how: 'reply', ended: true, at: m[0].at })
        if (where === 'in the chat') expect(await copies(words), 'the chat holds no second card of it').toBe(1)
        await node({ state: 'answered', done: true, reply: 'It is ordered.' })
        expect([await open(), await said(words)], 'said again it is over, and nothing is told').toEqual([[], null])
      }
    })

    it('words that are not his, or from before he was asked, end nothing, and the agent is told why in one line', async () => {
      await turn(['the reddish one, please']); await vi.waitFor(() => expect(Date.now()).toBeGreaterThan(last + 1)); await ask()
      expect(await said('the reddish one, please')).toContain('before it was asked')
      expect(await said('I want the oak one')).toContain('no message of his says "I want the oak one"')
      expect(await said('no')).toContain('no message of his says')
      expect((await waits()).decide).toBe(1)
      await node({ state: 'needs', outdated: 'x' }).catch(() => {}); await write('Oak')
      expect(await said('something he never wrote')).toContain('no decision waits on him')
    })

    it('two on one card: the one the agent names, else it is told to name it', async () => {
      await two(); const words = 'the greenish one, please'; await turn([words])
      const why = (await said(words))!, ids = [...why.matchAll(/decision="([^"]+)"/g)].map((m) => m[1]!)
      expect([why, ids.length, (await open()).length]).toEqual([expect.stringContaining('name the one his words answer'), 2, 2])
      expect(why.split('\n')).toHaveLength(1)
      const green = (await open()).find((w) => w.labels.includes('Green'))!
      expect(await said(words, { decision: green.id })).toBeNull()
      expect((await open()).map((w) => w.labels)).toEqual([PICKS])
      expect(await said(words, { decision: 'ak-0000000000' })).toContain('is no decision that waits')
    })

    it.each([['a letter', LETTER, 'human_inbox_answer'], ['a Board choice', BOARD, 'ends on its Board']] as const)('%s ends by its own item: the agent is told its door', async (_kind, mark, door) => {
      await opens(mark); await turn(['Oak, it lasts longer'])
      expect(await said('Oak, it lasts longer')).toContain(door)
      expect(await open()).toHaveLength(1)
    })

    it.each([['his', { kind: 'his', words: 'You answered: Oak', pick: { id: 'oak', label: 'Oak' } }], ['for him', { kind: 'for_him', words: 'Bed B answered: Oak' }], ['withdrawn, and why', { kind: 'moot', words: 'It was withdrawn.', why: 'The bed is filled.' }]] as const)('a letter whose card a plain line moved on waits there still, and ends with the letter: %s', async (_how, end) => {
      // As a card the node opened for a question of its own reads after the same line: one Request that needs him.
      await opens(LETTER); await node({ state: 'working', reply: 'I am filling the bed.' })
      expect([(await waits()).requests, (await open()).map((w) => w.kind)]).toEqual([1, ['letter']])
      await writeThreadsFor(N, (cur) => ({ file: settleLetterThread(cur, ID, end as never, new Date().toISOString())!.file, out: null }))
      expect([(await waits()).requests, await open()]).toEqual([0, []])
      await node({ state: 'answered', done: true, reply: 'The path is swept.' })
      expect((await waits()).requests).toBe(0)
    })

    // 2026-12-28: the end of the letter or Board choice closed the card, so an answer he had not read was on a card that said Done.
    const PRESSED = { kind: 'his', words: 'You answered: Oak', pick: { id: 'oak', label: 'Oak' } }, GONE = { kind: 'moot', words: 'It was withdrawn.', why: 'The bed is filled.' }
    const endsItem = (kind: 'letter' | 'choice', end: Raw) => writeThreadsFor(N, (cur) => ({ file: settleHeldThread(cur, ID, kind, end as never, now())!.file, out: null }))
    it.each<[string, (read: boolean) => Promise<unknown>, () => Promise<unknown>]>([
      ['a letter, he pressed in the inbox', (read) => opens(LETTER, read), () => endsItem('letter', PRESSED)],
      ['a letter, withdrawn', (read) => opens(LETTER, read), () => endsItem('letter', GONE)],
      ['a Board choice, he pressed on the Board', (read) => opens(BOARD, read), () => endsItem('choice', PRESSED)],
      ['a Board choice, settled there', (read) => opens(BOARD, read), () => endsItem('choice', GONE)],
    ])('an answer he has not read outlives the end of the decision beside it: %s', async (_kind, asked, ends) => {
      const says = async () => { const t = await thread(), s = status5Of(t as never, Date.now()); return { head: s.thread, answer: (s.messages as Raw)[rp(1)], decide: (await waits()).decide, closed: !!t.closed } }
      await asked(false)
      expect(await says()).toEqual({ head: 'decide', answer: 'read', decide: 1, closed: false })
      await ends()
      expect(await says()).toEqual({ head: 'read', answer: 'read', decide: 0, closed: false })
      await reads()
      expect(await says()).toMatchObject({ answer: 'acknowledged', decide: 0 })
      expect((await waits()).head).not.toMatch(/decide|read/)
      // Read before: nothing on the card is his once the decision is over.
      await asked(true); await ends()
      expect((await waits()).head).not.toMatch(/decide|read/)
    })

    // 2026-12-29: his press on any option reads the Request its question stands in, a letter's and a Board choice's too, when he had the card before him.
    it.each<[string, Raw, 'letter' | 'choice']>([['a letter', LETTER, 'letter'], ['a Board choice', BOARD, 'choice']])('his press on the card on %s reads the answer beside it in its Request, and none of another', async (_kind, mark, kind) => {
      const O = 'tm-0000000000a7', on = (drewTo = now()) => ({ ...PRESSED, drewTo })
      const says = async () => { const t = await thread(), s = (status5Of(t as never, Date.now()).messages as Raw); return { beside: s[rp(1)], other: s['rp-0000000000a7'], decide: (await waits()).decide } }
      await opens(mark, false); await endsItem(kind, on())
      expect(await says()).toEqual({ beside: 'acknowledged', other: undefined, decide: 0 })
      // Every reader of the older mark agrees: the sweep, the automatic close and the news of the card.
      const read = async () => { const t = await thread() as never; return { news: hasThreadNews(t), sweep: sweepUnseen(t, Date.now()).map((x) => x.id) } }
      expect(await read()).toEqual({ news: false, sweep: [] })
      await opens(mark, false)
      const later = { id: O, at: ago(10), text: 'Is the soil deep enough?', via: 'follow-up', req: 7, round: 'G', replies: [{ id: 'rp-0000000000a7', name: 'A1', at: ago(9), filedAt: ago(9), kind: 'answer', from: 'answer', text: 'It is two feet deep.' }] }
      await writeThreadsFor(N, (cur) => ({ file: { ...cur, threads: cur.threads.map((t) => ({ ...t, messages: [...t.messages, later] })) } as never, out: null }))
      await endsItem(kind, on())
      expect(await says()).toEqual({ beside: 'acknowledged', other: 'read', decide: 0 })
      // One that came after his card was drawn stays his to read.
      await opens(mark, false); await endsItem(kind, on(ago(100_000)))
      expect(await says()).toEqual({ beside: 'read', other: undefined, decide: 0 })
    })

    it.each<[string, Raw, 'letter' | 'choice']>([['a letter', LETTER, 'letter'], ['a Board choice', BOARD, 'choice']])('an answer only an older known mark says he read is no news once he answered %s in the inbox or on the Board', async (_kind, mark, kind) => {
      const news = async () => hasThreadNews(await thread() as never)
      await opens(mark, false)
      await writeThreadsFor(N, (cur) => ({ file: { ...cur, threads: cur.threads.map((t) => ({ ...t, known: { through: tm(1), by: 'human', at: ago(20) }, entriesRead: { opener: t.opener!.at } })) } as never, out: null }))
      const marks = async () => { const t = await thread(); return t.messages.map((m: Raw) => m.readAt) }
      expect(await marks()).toEqual([undefined])
      await endsItem(kind, PRESSED)
      const now = await marks()
      expect(now[0], 'the known mark is a mark of the answer now').toBeTruthy()
      expect(sweepUnseen(await thread() as never, Date.now())).toEqual([])
      expect(await news()).toBe(false)
    })

    // The words of a letter are filed by its own delivery there, so its end says how far the card went as a press does.
    it('his words in a letter\'s field on a card that goes on working read the answer beside it too', async () => {
      for (const drewTo of [now(), undefined]) {
        await opens(LETTER, false)
        await writeThreadsFor(N, (cur) => ({ file: { ...cur, threads: cur.threads.map((t) => ({ ...t, state: 'working' })) } as never, out: null }))
        const end = letterOutcome({ thread: [{ from: 'human', text: 'The oak, if it lasts', at: Date.now(), ...(drewTo ? { drewTo } : {}) }], replied: true } as never, 'withdrawn')!
        expect(end).toMatchObject({ kind: 'his', words: 'You wrote back: \u201cThe oak, if it lasts\u201d' })
        await endsItem('letter', end as never)
        expect((status5Of(await thread() as never, Date.now()).messages as Raw)[rp(1)], String(!!drewTo)).toBe(drewTo ? 'acknowledged' : 'read')
      }
    })

    it.each<[string, Raw, 'letter' | 'choice']>([['a letter', LETTER, 'letter'], ['a Board choice', BOARD, 'choice']])('his words in the field of %s on the card read the answer beside it, and in the inbox do not', async (_kind, mark, kind) => {
      for (const drewTo of kind === 'letter' ? [now(), undefined] : [now()]) {
        await opens(mark, false)
        const sent = now(), words = { text: 'The oak, if it lasts', at: sent, ...(drewTo ? { drewTo } : {}), ...(kind === 'letter' ? { letter: 'lt-0a1d', about: Q } : { key: 'choice:b1/ch-0a1d' }) }
        await writeThreadsFor(N, (cur) => ({ file: settleHeldInWords(cur, ID, kind, { kind: 'his', words: 'You wrote back: The oak, if it lasts' }, words as never, sent)!.file, out: null }))
        const t = await thread()
        expect([(status5Of(t as never, Date.now()).messages as Raw)[rp(1)], (await waits()).decide, t.messages.at(-1).text], String(!!drewTo)).toEqual([drewTo ? 'acknowledged' : 'read', 0, 'The oak, if it lasts'])
      }
    })

    it.each<[string, Raw, 'letter' | 'choice', Raw]>([
      ['a letter, he pressed', LETTER, 'letter', PRESSED], ['a letter, withdrawn', LETTER, 'letter', GONE],
      ['a Board choice, he pressed', BOARD, 'choice', PRESSED], ['a Board choice, settled there', BOARD, 'choice', GONE],
    ])('a question of his with no answer yet outlives the end of the decision beside it: %s', async (_kind, mark, kind, end) => {
      const Q2 = tm(7)
      await opens({ ...mark, messages: [{ id: Q2, at: ago(10), text: 'Is the soil deep enough?', asks: 'Is the soil deep enough?', via: 'follow-up', req: 7, round: 'G' }] })
      expect(unansweredOf(await thread() as never)).toEqual([Q2])
      await endsItem(kind, end)
      const t = await thread()
      expect([t.closed, unansweredOf(t as never), await waits()]).toEqual([undefined, [Q2], { head: 'wip', decide: 0, requests: 0 }])
      // Answered, and read: the card is done.
      await node({ state: 'answered', reply: 'It is deep enough.' })
      expect((await waits()).head).toBe('read')
      await reads()
      expect((await waits()).head).toBe('done')
    })

    it.each<[string, 'letter' | 'choice', Raw]>([['a letter', 'letter', LETTER], ['a Board choice', 'choice', BOARD]])('%s nobody needs any more never brings a card he put aside back early; his own press does', async (_kind, kind, mark) => {
      const snoozed = async (end: Raw) => {
        await opens(mark, false); await patchThread(N, ID, { snooze: '2d' } as never, 'human')
        const until = (await thread()).snoozed.until
        expect((await waits()).head).toBe('wait')
        await endsItem(kind, end)
        return until
      }
      const until = await snoozed(GONE)
      expect([(await waits()).head, (await thread()).snoozed?.until, (await thread()).closed]).toEqual(['wait', until, undefined])
      await snoozed(PRESSED)
      expect([(await waits()).head, (await thread()).snoozed]).toEqual(['read', undefined])
    })

    it('his press on the card\'s own question reads the answer beside it, one of its Request', async () => {
      await put([answered(false)]); await ask(); await pickOn(ID)
      const t = await thread(), s = status5Of(t as never, Date.now())
      expect([s.thread, (s.messages as Raw)[rp(1)], (await waits()).decide, !!t.closed]).toEqual(['wip', 'acknowledged', 0, false])
    })

    it.each<[string, () => Promise<unknown>, () => Promise<unknown>, string | null]>([
      ['the letter', () => opens(LETTER, false), () => endsItem('letter', PRESSED), 'read'],
      ['the Board', () => opens(BOARD, false), () => endsItem('choice', PRESSED), 'read'],
      ['the card', async () => { await put([answered(false)]); await ask() }, () => pickOn(ID), 'wip'],
      ['the letter, withdrawn by its task', () => opens(LETTER, false), () => endsItem('letter', GONE), null],
    ])('put aside after a line that said wip, his press wakes the card, and only his: %s', async (_where, asked, ends, wakes) => {
      await asked(); await node({ state: 'working', reply: 'I am filling the bed.' })
      await patchThread(N, ID, { snooze: '2d' } as never, 'human')
      expect((await waits()).head).toBe('wait')
      await ends()
      expect([(await waits()).head, !!(await thread()).snoozed]).toEqual(wakes ? [wakes, false] : ['wait', true])
    })

    it('a letter that is only gone was decided by nobody: its question is the card\'s own then, and his chat words the agent quotes end it', async () => {
      await opens(LETTER); await node({ state: 'working', reply: 'I am filling the bed.' })
      await writeThreadsFor(N, (cur) => ({ file: settleLetterThread(cur, ID, { kind: 'moot', words: 'It was withdrawn.' } as never, new Date().toISOString())!.file, out: null }))
      expect([(await waits()).requests, (await open()).map((w) => w.kind)]).toEqual([1, ['own']])
      await turn(['Oak, it lasts longer'])
      expect(await said('Oak, it lasts longer')).toBeNull()
      expect([(await waits()).decide, await open()]).toEqual([0, []])
    })

    it('one decision on two cards: his words, on the agent\'s word, end it on both', async () => {
      await put([asking(ID, 1), asking(TWO, 2)]); await turn(['the reddish one, please'])
      expect([(await waits(ID)).decide, (await waits(TWO)).decide]).toEqual([1, 1])
      expect(await said('the reddish one, please')).toBeNull()
      expect([(await waits(ID)).decide, (await waits(TWO)).decide]).toEqual([0, 0])
    })

    it('a merge the agent makes says nothing of the question either, whatever it says of the two cards', async () => {
      await ask(); const [fresh] = await chat('Oak, it lasts longer')
      await mergeThread(N, fresh!, ID, BY, { sameDecision: true } as never)
      expect((await waits()).decide).toBe(1)
    })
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

  it('chat words of his that the agent files on the card end nothing until it says they answer it', async () => {
    await ask(); await node({ state: 'answered', done: true, reply: 'The soil came today.' })
    await fileThreadMessage(N, { text: 'What does larch cost?', at: new Date().toISOString(), via: 'chat', threadId: ID, sid: SID } as never)
    expect((await waits()).decide).toBe(1)
    expect(await answerSaid(N, ID, 'What does larch cost?', { writer: N })).toBeNull()
    expect((await waits()).decide).toBe(0)
  })

  it('a card the agent opened itself is not closed over its open question by a done line, nor by a close with no reason', async () => {
    const own = await openNodeThread(N, { title: 'Lid', text: 'Buy the lid?', reply: 'Buy the lid?', from: 'node', state: 'needs', ask: 'Buy the lid?', options: [{ label: 'Buy' }, { label: 'Make' }], user_kind: 'user_own', user_kind_why: 'It is his choice of lid.' } as never, BY, from, { ...door, sameSubject: true } as never)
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

  // Two messages each hold a question. The reply to the answer on one, filed at the turn's end, leaves the other one open.
  const STRAW = 'Straw or bark for the path?', PATHS = ['Straw', 'Bark']
  it.each([['merged', 'older'], ['merged', 'newer'], ['asked in turn', 'older']].flatMap(([made, which]) => (made === 'merged' && which === 'older' ? ['by its id', 'by a press'] : ['by a press']).flatMap((how) => ['filed at the turn\'s end', 'a plain answer', 'a word on the work'].map((reply) => [made!, which!, how, reply] as const))))('two questions under two messages of his (%s): he answers the %s one %s, then the task replies (%s), and the other waits on', async (made, which, how, reply) => {
    await ask()
    if (made === 'merged') { await ask(STRAW, TWO, PATHS); await mergeThread(N, TWO, ID, BY, { sameDecision: true } as never) } else {
      await node({ state: 'working', reply: 'I go on with the bed.' })
      await fileThreadMessage(N, { text: 'And the path?', via: 'chat', at: new Date().toISOString(), sid: SID, threadId: ID } as never)
      await node({ state: 'answered', reply: 'The path is dry.' }); await ask(STRAW, ID, PATHS)
    }
    const both = await asks(), [mine, other] = which === 'older' ? [both.find((r) => r.ask === Q)!, STRAW] : [both.find((r) => r.ask === STRAW)!, Q]
    const decide = async () => { const t = await thread(), s = status5Of(t as never, Date.now()).messages; return (await asks()).filter((r) => s[r.id] === 'decide').map((r) => r.ask) }
    expect((await decide()).sort()).toEqual([Q, STRAW].sort())
    const pick = mine.ask === Q ? 'Oak' : 'Bark', at = new Date(Date.now() + 5).toISOString()
    const his = await fileThreadMessage(N, { text: pick, via: 'follow-up', at, sid: SID, threadId: ID, ...(how === 'by a press' ? { press: { ask: mine.askId, pick, drewTo: at } } : { answers: { ask_id: mine.askId } }) } as never)
    expect(await decide(), 'his answer ends that one alone').toEqual([other])
    if (reply === 'filed at the turn\'s end') await setThreadAnswers(N, new Map([[his.message.id, { text: `${pick} it is.`, at: new Date(Date.now() + 10).toISOString(), sid: SID, part: true, msgId: 'msg-1' }]]) as never)
    else await node({ state: reply === 'a plain answer' ? 'answered' : 'working', reply: `${pick} it is.` })
    expect(await decide(), 'nobody answered it').toEqual([other])
  })
})
