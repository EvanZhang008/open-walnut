/**
 * His choice on a decision reads the decision's own box, never the card's other boxes (experiment
 * threads_choice_reads_box; src/core/org/choice-reads.ts, threads-model.ts fileMessage `chose`).
 * Through the store on a temp home: a card waiting on his decision with an opening post, an answered
 * question and an update, all unread; his option click, or his typed answer; the other boxes stay
 * unread on the server, a reload keeps them, his Acknowledge of one is a recorded press with the
 * server's Undo, and "Acknowledge n replies" reads the rest. With the switch off, and for a choice
 * filed before it went on, today's reading stands. Invented garden data.
 */
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest'
import fsp from 'node:fs/promises'
import fs from 'node:fs'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-choice-reads'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import * as store from '../../../src/core/org/threads-store.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { cardView, listedForHim } from '../../../src/core/org/thread-view.js'
import { threadCounts, threadGroupWhy } from '../../../src/core/org/thread-groups.js'
import { decisionBoxSeen } from '../../../src/core/org/choice-reads.js'
import { lastReactionAt, lastUserAt } from '../../../src/core/org/thread-reacted.js'
import { forgetChoiceReads, setChoiceReads } from '../../../src/core/org/choice-reads-switch.js'
import { setHoldingAck } from '../../../src/core/org/holding-ack-switch.js'
import { forgetRequestResponse, setRequestResponse } from '../../../src/core/org/request-response-switch.js'
import { setAnswerBeforeAsk } from '../../../src/core/org/answer-before-ask-switch.js'
import { status5Of } from '../../../src/core/org/thread-status5.js'
import type { ThreadReply } from '../../../src/core/org/thread-requests.js'
import { boxesOfCard } from '../../../src/core/org/thread-card-boxes.js'

const NODE = 'node-choice-reads'
const T0 = Date.now() - 60 * 60_000
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const ID = 'th-000000c40001'
const M1 = 'tm-c40001'
const OTHER = 'th-000000c40002'
const NODE_BY = `task:${NODE}` as const

/**
 * A card waiting on his decision: the node's opening post, his question with its answer, and the
 * node's update after it, none read. `asked`: when the decision was asked (after the update: the
 * decision is a box of its own; before it: the decision is drawn from the update).
 */
const decisionCard = (asked: number) => ({
  id: ID, title: 'Tomato stakes', titled: true, createdAt: at(0), updatedAt: at(6), state: 'needs', by: NODE_BY,
  ask: 'Bamboo canes or steel spirals for the tomatoes?', needsAt: at(asked),
  options: [{ id: 'o-cane', label: 'Bamboo canes', recommended: true }, { id: 'o-spiral', label: 'Steel spirals' }],
  opener: { text: 'The tomatoes are a foot tall and leaning.', at: at(0), from: 'node', by: NODE_BY },
  reply: 'Canes are cheaper; spirals last longer.', replyAt: at(5),
  messages: [{ id: M1, at: at(1), text: 'How tall do they get?', via: 'chat', readsNothing: true, answer: { text: 'About six feet by August.', at: at(3), part: true } }],
})
/** Another thread of the node: a reminder of the node's that waits on his reaction anywhere on it. */
const other = { id: OTHER, title: 'Hose reel', titled: true, createdAt: at(0), updatedAt: at(2), state: 'answered', messages: [{ id: 'tm-c40009', at: at(1), text: 'Is the reel fixed?', via: 'chat', readsNothing: true, answer: { text: 'Fixed.', at: at(2), part: true } }] }

// The card's boxes too: a box his choice left unread lists its card only with them (choice-reads-switch.ts).
const inForce = (on: boolean) => { setHoldingAck(false, on) }
/** In the config too: the store reads threads_reply_is_card and this switch from it before it files his message. */
const switches = (choice: boolean) => updateConfig({ experimental: { threads_ack_stays: true, threads_reply_is_card: true, threads_reply_tag: true, threads_one_matter: true, threads_choice_reads_box: choice } })
async function seed(threads: object[]): Promise<void> {
  const dir = path.join(WALNUT_HOME, 'org', 'threads')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, `${NODE}.json`), JSON.stringify({ version: 1, taskId: NODE, threads }))
}
const read = async (): Promise<OrgThread> => (await store.readThreads(NODE)).threads.find((t) => t.id === ID)!
/** The unread boxes the card draws, by the id their Acknowledge sends. */
const boxes = (t: OrgThread) => (cardView(t, new Set(), { reply: true }).entries ?? []).map((e) => e.ackId ?? e.kind)
const entryAt = (t: OrgThread, id: string) => (cardView(t, new Set(), { reply: true }).entries ?? []).find((e) => (e.ackId ?? e.kind) === id)!.at
/** His option click (or words typed in the decision's field): a Follow up named on the card waiting on him. */
const choose = (text: string, minute = 20) => store.fileThreadMessage(NODE, { text, via: 'follow-up', threadId: ID, at: at(minute) })
const pressAt = (t: OrgThread) => t.ackUndo!.at(-1)!.at

beforeEach(async () => {
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  await switches(true)
  inForce(true)
})
afterEach(() => { inForce(false); forgetChoiceReads() })
afterAll(async () => {
  _resetThreadsBackendForTesting(undefined)
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('his choice on a decision of its own (asked after the update)', () => {
  for (const [how, words] of [['an option click', 'Bamboo canes'], ['a typed answer', 'Canes, and tie them loosely']] as const) {
    it(`${how}: the decision is answered, the three boxes stay unread, and a reload keeps them`, async () => {
      await seed([decisionCard(6), other])
      expect(boxes(await read())).toEqual(['opener', M1, 'description'])
      const r = await choose(words)
      expect(r.message.chose).toBe(true)
      // Stored for the release before as no receipt too.
      expect(r.message).toMatchObject({ notLive: true, readsNothing: true })
      expect(r.thread.state).toBe('working')
      expect(r.thread.options).toBeUndefined()
      expect(boxes(r.thread)).toEqual(['opener', M1, 'description'])
      closeThreadsDb()
      const back = await read()
      expect(boxes(back)).toEqual(['opener', M1, 'description'])
      expect(back.messages.find((m) => m.id === M1)?.readAt).toBeUndefined()
      expect(back.entriesRead).toBeUndefined()
    })
  }

  // No box draws them (thread-card-boxes.ts decisionRepeats), so no list his page sends names them.
  it.each([['the title', 'Tomato stakes'], ['the question', 'Bamboo canes or steel spirals for the tomatoes?']])('a first post that only said %s is read with his answer, never back as unread words; the other boxes stay', async (_what, text) => {
    const card = decisionCard(6)
    await seed([{ ...card, opener: { ...card.opener, text } }, other])
    expect(boxes(await read())).toEqual(['opener', M1, 'description'])
    expect(boxes((await choose('Bamboo canes')).thread)).toEqual([M1, 'description'])
    closeThreadsDb()
    expect(boxes(await read())).toEqual([M1, 'description'])
  })

  it('an Acknowledge of one box after it is a recorded press with the server\'s Undo, and "Acknowledge n replies" reads the rest', async () => {
    await seed([decisionCard(6)])
    await choose('Bamboo canes')
    const pressed = await store.patchThread(NODE, ID, { ack_answers: [{ id: M1, at: at(3) }], ack_skip_stale: true }, 'human')
    expect(boxes(pressed)).toEqual(['opener', 'description'])
    expect(pressed.ackUndo?.length).toBe(1)
    const undone = await store.patchThread(NODE, ID, { unack: { at: pressAt(pressed), boxes: [M1] } }, 'human')
    expect(boxes(undone)).toEqual(['opener', M1, 'description'])
    closeThreadsDb()
    const t = await read()
    expect(boxes(t)).toEqual(['opener', M1, 'description'])
    const all = await store.patchThread(NODE, ID, { ack_answers: [{ id: 'opener', at: at(0) }, { id: M1, at: at(3) }, { id: 'description', at: entryAt(t, 'description') }] }, 'human')
    expect(boxes(all)).toEqual([])
  })

  it('his choice stays his word on the node, and is no receipt on its other threads', async () => {
    await seed([decisionCard(6), other])
    await choose('Bamboo canes')
    const file = await store.readThreads(NODE)
    expect(lastUserAt(file)).toBe(at(20))
    expect(lastReactionAt(file)).not.toBe(at(20))
  })
})

describe('his choice on a decision drawn from the update (asked before it was written)', () => {
  it('reads the update, the decision\'s own box, and nothing else', async () => {
    await seed([decisionCard(4)])
    const before = await read()
    expect(decisionBoxSeen(before, new Set())).toEqual({ id: 'description', at: entryAt(before, 'description') })
    const r = await choose('Steel spirals')
    expect(boxes(r.thread)).toEqual(['opener', M1])
    closeThreadsDb()
    expect(boxes(await read())).toEqual(['opener', M1])
  })

  for (const [how, late] of [['a choice not sent live (a phone queue past the live window)', { notLive: true as const }], ['a drained send filed after the fact', { filedLate: {} }]] as const) {
    it(`${how} still answered the decision he saw: it reads that box, written before he sent, and nothing else`, async () => {
      await seed([decisionCard(4)])
      const r = await store.fileThreadMessage(NODE, { text: 'Steel spirals', via: 'follow-up', threadId: ID, at: at(20), ...late })
      expect(r.message.chose).toBe(true)
      expect(boxes(r.thread)).toEqual(['opener', M1])
    })
  }

  it('not sent live, the card does not come back showing him the question he answered', async () => {
    await seed([openerOnly()])
    const r = await store.fileThreadMessage(NODE, { text: 'Steel spirals', via: 'follow-up', threadId: ID, at: at(20), notLive: true })
    expect(r.thread.state).toBe('working')
    // Listed for the opening post it left unread; the decision's own box is read.
    expect(boxes(await read())).toEqual(['opener'])
  })
})

describe('with the switch off, and for a choice filed before it went on', () => {
  it('off: his choice reads everything before it, as today', async () => {
    await switches(false)
    await seed([decisionCard(6)])
    const r = await choose('Bamboo canes')
    expect(r.message.chose).toBeUndefined()
    expect(r.thread.state).toBe('working')
    expect(boxes(r.thread)).toEqual([])
  })

  it('a choice filed while it was off keeps reading what it read once it is on', async () => {
    await switches(false)
    await seed([decisionCard(6)])
    await choose('Bamboo canes')
    await switches(true)
    closeThreadsDb()
    expect(boxes(await read())).toEqual([])
  })
})


/** Where his list draws the thread now, and what it counts (thread-groups.ts, the one rule). */
const placed = async () => {
  const file = await store.readThreads(NODE)
  const t = file.threads.find((x) => x.id === ID)!
  const listed = listedForHim(file.threads, Date.now()).includes(t)
  return { listed, ...threadGroupWhy(t, listed, Date.now()), counted: threadCounts(file.threads, Date.now()).shown }
}
/** The card with his question read already: after his choice on the update's decision only the node's opening post is left. */
const openerOnly = () => {
  const t = decisionCard(4)
  return { ...t, messages: t.messages.map((m) => ({ ...m, readAt: at(4) })) }
}

describe('where the card is listed after his choice, with a box it left unread', () => {
  it('in the results group and counted while the opening post is unread; where its state says once he acknowledges it', async () => {
    await seed([openerOnly()])
    expect(await placed()).toMatchObject({ listed: true, group: 'needs', counted: 1 })
    const r = await choose('Steel spirals')
    expect(r.thread.state).toBe('working')
    expect(boxes(r.thread)).toEqual(['opener'])
    expect(await placed()).toEqual({ listed: true, group: 'read', why: 'chose_unread', stands: 'working', counted: 1 })
    // A reload keeps it.
    closeThreadsDb()
    expect(await placed()).toMatchObject({ listed: true, group: 'read', counted: 1 })
    await store.patchThread(NODE, ID, { ack_answers: [{ id: 'opener', at: at(0) }] }, 'human')
    expect(await placed()).toEqual({ listed: false, group: 'working', why: 'own_word', counted: 0 })
  })

  it('pending and waiting the same: the state only changes the word its card keeps', async () => {
    await seed([openerOnly()])
    await choose('Bamboo canes')
    await store.patchThread(NODE, ID, { state: 'pending' }, `task:${NODE}`)
    expect(await placed()).toEqual({ listed: true, group: 'read', why: 'chose_unread', stands: 'waiting', counted: 1 })
  })

  it('"Acknowledge n replies" over the boxes left: listed where its state says', async () => {
    await seed([decisionCard(6)])
    await choose('Bamboo canes')
    expect(await placed()).toMatchObject({ group: 'read', counted: 1 })
    const t = await read()
    await store.patchThread(NODE, ID, { ack_answers: [{ id: 'opener', at: at(0) }, { id: M1, at: at(3) }, { id: 'description', at: entryAt(t, 'description') }] }, 'human')
    expect(await placed()).toMatchObject({ listed: false, group: 'working', counted: 0 })
  })

  it('a working thread whose opening post he was never shown, with no choice of his, stays out of his sight', async () => {
    const t = openerOnly()
    await seed([{ ...t, state: 'working', options: undefined, needsAt: undefined }])
    expect(await placed()).toEqual({ listed: false, group: 'working', why: 'own_word', counted: 0 })
  })

  it('with the switch off now, a choice filed while it was on lists nothing (as before)', async () => {
    await seed([openerOnly()])
    await choose('Steel spirals')
    await switches(false)
    setChoiceReads(false)
    expect(boxes(await read())).toEqual(['opener'])
    expect(await placed()).toMatchObject({ listed: false, group: 'working', counted: 0 })
  })
})

describe.each([['any reply of his ends a decision', true], ['only a choice, clicked or in words, ends it', false]] as const)('his answer reads the decision itself on a numbered thread, and nothing beside it (%s)', (_how, endsAny) => {
  const Q = 'One big pot or three small ones for the basil?'
  const WHY = 'The big one holds nine litres and costs forty. I recommend the big pot.'
  const NEWS = 'The basil seeds came in on Tuesday, two bags of the large leaf kind.'
  /** A decision of the node's with `post` as its first post and `drawn` as the words its box draws. */
  const pots = (post: string, drawn?: string, extra: object = {}) => ({
    id: ID, title: 'Basil pots', titled: true, state: 'needs', createdAt: at(0), updatedAt: at(6), needsAt: at(6), by: NODE_BY, messages: [],
    opener: { text: post, at: at(0), from: 'node', by: NODE_BY }, ...(drawn ? { reply: drawn, replyAt: at(6), reply_by: NODE_BY } : {}),
    ask: Q, options: [{ id: 'o-a', label: 'One big pot' }, { id: 'o-b', label: 'Three small pots' }], ...extra,
  })
  const asked = (text: string, minute: number) => ({ messages: [{ id: M1, at: at(1), text: 'Which pot?', via: 'chat', readsNothing: true, answer: { text, at: at(minute) } }] })
  const statusOf = (t: OrgThread) => status5Of(t as never, Date.parse(at(60)))
  /** The node's words on `t` that still say "Needs you". */
  const unread = (t: OrgThread) => {
    const s = statusOf(t).messages
    const heads = [t.opener, ...t.messages] as Array<{ id?: string; replies?: ThreadReply[] } | undefined>
    return heads.flatMap((m) => (m?.replies ?? []).filter((r) => s[(r.id ?? m?.id)!] === 'read').map((r) => r.text))
  }
  /** `card` as his thread stands on the node: numbered by a write before he answers. */
  const numbered = async (card: object) => {
    await seed([card])
    await store.patchThread(NODE, ID, { title: 'Basil pots on the sill' }, 'human')
    return read()
  }

  beforeEach(async () => { await updateConfig({ experimental: { threads_requests: true, threads_answer_before_ask: endsAny } } as never); setAnswerBeforeAsk(endsAny) })
  afterEach(() => { setAnswerBeforeAsk(false) })

  // An option is a choice, and reads the decision alone; words of his own reply to the whole Request it is in (request-replied.ts).
  const PICK = 'One big pot'
  const WORDS = [['an option', PICK], ['his own words that decide it', 'Go with the big pot, it dries slowly']] as const
  const SAYS_IT: Array<[string, object]> = [
    ['the question', pots(Q, Q)],
    ['the question, with no other words', pots(Q)],
    ['the question, over its background', pots(Q, WHY)],
    ['the question and the background, as the box does', pots(`${Q}\n\n${WHY}`, `${Q}\n\n${WHY}`)],
    ['the question and the background the box draws', pots(`${Q}\n\n${WHY}`, WHY)],
    ['both on one line', pots(`${Q} ${WHY}`, WHY)],
    ['the background, then the question', pots(`${WHY}\n\n${Q}`, WHY)],
    ['the background the box draws', pots(WHY, WHY)],
  ]
  for (const [how, words] of WORDS) {
    it.each(SAYS_IT)(`${how}: a first post that says %s is read, and the thread is the node's turn`, async (_says, card) => {
      const before = await numbered(card)
      expect(statusOf(before).thread).toBe('decide')
      // No box beside the decision draws it.
      expect(boxesOfCard(before as never, cardView(before, new Set(), { reply: true }) as never, new Set(), true).open).toEqual([])
      const { thread } = await choose(words)
      expect(unread(thread)).toEqual([])
      expect(statusOf(thread).thread).toBe('wip')
      expect(boxes(thread)).toEqual([])
      closeThreadsDb()
      expect(statusOf(await read()).thread).toBe('wip')
    })

    it.each<[string, string, object]>([
      ['the question and other news', `${Q}\n\n${NEWS}`, pots(`${Q}\n\n${NEWS}`, WHY)],
      ['the question, the background and other news', `${Q}\n\n${WHY}\n\n${NEWS}`, pots(`${Q}\n\n${WHY}\n\n${NEWS}`, WHY)],
      ['other news', NEWS, pots(NEWS, Q)],
      ['a background no part of the decision draws', `${Q}\n\n${WHY}`, pots(`${Q}\n\n${WHY}`)],
    ])(`${how}: a first post that says %s ${words === PICK ? 'stays his to read' : 'is read with its Request'}`, async (_says, post, card) => {
      await numbered(card)
      const { thread } = await choose(words)
      expect(unread(thread)).toEqual(words === PICK ? [post] : [])
      expect(statusOf(thread).thread).toBe(words === PICK ? 'read' : 'wip')
      expect(boxes(thread)).toEqual(words === PICK ? ['opener'] : [])
    })

    it(`${how}: an answer beside the decision ${words === PICK ? 'stays unread' : 'is read'}; the one the decision is drawn from is read`, async () => {
      await numbered(pots(Q, Q, asked(NEWS, 3)))
      const beside = (await choose(words)).thread
      expect(unread(beside)).toEqual(words === PICK ? [NEWS] : [])
      expect(boxes(beside)).toEqual(words === PICK ? [M1] : [])
      closeThreadsDb()
      await numbered(pots(Q, WHY, asked(WHY, 6)))
      const own = (await choose(words)).thread
      expect(unread(own)).toEqual([])
      expect(boxes(own)).toEqual([])
    })
  }

  it('words that do not choose read what its Request says; the decision ends with them, or waits until he answers', async () => {
    await numbered(pots(Q, WHY, asked(NEWS, 3)))
    const { thread } = await choose('Which one dries out first in July?')
    expect(statusOf(thread).thread).toBe(endsAny ? 'wip' : 'decide')
    expect(unread(thread)).toEqual(endsAny ? [] : [Q])
    if (endsAny) return
    const after = (await choose('One big pot', 30)).thread
    expect(unread(after)).toEqual([])
    expect(statusOf(after).thread).toBe('wip')
  })
})

describe('a decision with an answer before it and news after it, each a message of its own (threads_request_response)', () => {
  // 2026-12-25: the box stood on the news, or on the answer, and his pick read it with no press of his on it.
  const ASK = 'Bamboo canes or steel spirals for the tomatoes?'
  const reply = (n: number, kind: string, text: string, min: number, extra: object = {}) => ({ id: `rp-0000000c40${n}0`, name: `A${n}`, kind, text, at: at(min), filedAt: at(min), from: 'summary', placed: true, ...extra })
  const card = (words: string, news: boolean) => ({
    ...decisionCard(4), opener: undefined, askId: 'ak-canes', reply: undefined, replyAt: undefined,
    messages: [{ id: M1, at: at(1), text: 'How tall do they get?', via: 'chat', readsNothing: true, req: 1, round: 'A', answer: { text: 'About six feet by August.', at: at(3), part: true },
      replies: [
        reply(1, 'answer', 'About six feet by August.', 3, { from: 'answer' }),
        reply(2, 'ask', words, 4, { from: 'ask', ask: ASK, askId: 'ak-canes', options: ['Bamboo canes', 'Steel spirals'] }),
        ...(news ? [reply(3, 'update', 'The canes are in stock.', 5)] : []),
      ] }],
    ...(news ? { reply: 'The canes are in stock.', replyAt: at(5) } : {}),
  })
  beforeEach(async () => {
    await updateConfig({ experimental: { threads_ack_stays: true, threads_reply_is_card: true, threads_reply_tag: true, threads_one_matter: true, threads_choice_reads_box: true, threads_requests: true, threads_request_response: true } })
    setRequestResponse(true)
  })
  afterEach(() => { forgetRequestResponse(); setAnswerBeforeAsk(undefined) })

  for (const [how, words] of [['only asks', ASK], ['has words of its own', 'Canes are cheaper; spirals last longer.']] as const) for (const news of [false, true]) {
    it(`the ask ${how}${news ? ', news after it' : ''}: his pick answers it and reads nothing else, then and after a reload`, async () => {
      await seed([card(words, news), other])
      const ids = ['rp-0000000c4010', ...(news ? ['rp-0000000c4030'] : [])]
      const his = (t: OrgThread) => ids.map((id) => status5Of(t as never, Date.now()).messages[id])
      expect(his(await read())).toEqual(ids.map(() => 'read'))
      const r = await choose('Bamboo canes')
      expect(r.message.chose).toBe(true)
      expect(his(r.thread)).toEqual(ids.map(() => 'read'))
      closeThreadsDb()
      const back = await read()
      expect(his(back)).toEqual(ids.map(() => 'read'))
      const m = back.messages.find((x) => x.id === M1)! as unknown as { readAt?: string; answer?: { readAt?: string }; replies: ThreadReply[] }
      expect([m.readAt, m.answer?.readAt, back.entriesRead]).toEqual([undefined, undefined, undefined])
      expect(m.replies.filter((x) => x.acted).map((x) => x.name)).toEqual(['A2'])
    })
  }

  // 2026-12-26: "ok, thanks" in the decision's own field read the unread answer beside it, where any other words left it.
  for (const words of ['ok, thanks', 'great, noted', 'Canes, and tie them loosely']) {
    const all = words.startsWith('Canes')
    it(`"${words}" typed in the decision's field answers it and reads ${all ? 'the rest of its Request' : 'nothing else'}`, async () => {
      await seed([card('Canes are cheaper; spirals last longer.', true), other])
      const r = await choose(words)
      expect(r.message.chose).toBe(true)
      expect(r.thread.state).toBe('working')
      closeThreadsDb()
      const back = await read(), says = status5Of(back as never, Date.now()).messages
      expect(['rp-0000000c4010', 'rp-0000000c4030'].map((id) => says[id])).toEqual(all ? ['acknowledged', 'acknowledged'] : ['read', 'read'])
      const m = back.messages.find((x) => x.id === M1)! as unknown as { readAt?: string; replies: ThreadReply[] }
      expect(!!m.readAt).toBe(all)
      expect(m.replies.filter((x) => x.kind !== 'ask').map((x) => x.acted?.how)).toEqual(m.replies.filter((x) => x.kind !== 'ask').map(() => (all ? 'reply' : undefined)))
    })
  }

  // A question can come inside an answer ("Two shops have it. My pick is the near one."): answered, by a click or in words of his own (threads_answer_before_ask), it asks him to read nothing of it again.
  for (const [how, words] of [['his pick', 'Bamboo canes'], ['words of his own', 'Canes, and tie them loosely']] as const) {
    it(`a question that came with the answer's words, answered by ${how}: those words are read, then, after a reload, and once the node asks the next one`, async () => {
      setAnswerBeforeAsk(true)
      const t = card('Canes are cheaper; spirals last longer.', true)
      const its = t.messages[0]!.replies[1]! as { from: string; text: string }
      its.from = 'answer'
      await seed([t, other])
      const says = (x: OrgThread) => status5Of(x as never, Date.now()).messages
      expect(says(await read())['rp-0000000c4020']).toBe('decide')
      const r = await choose(words)
      expect([says(r.thread)['rp-0000000c4020'], says(r.thread)['rp-0000000c4030']], 'the news beside it is read by words of his own alone').toEqual(['acknowledged', how === 'his pick' ? 'read' : 'acknowledged'])
      closeThreadsDb()
      expect(says(await read())['rp-0000000c4020']).toBe('acknowledged')
      // The next question takes nothing of it back: with the switch off it stayed open, and its words came back unread here.
      await store.patchThread(NODE, ID, { state: 'answered', reply: 'The canes are cut to length.' }, NODE_BY)
      await store.patchThread(NODE, ID, { state: 'needs', reply: 'They stand by the shed. Once you say yes, they go in.', ask: 'Do they go in today?', options: [{ id: 'o-y', label: 'Today' }, { id: 'o-n', label: 'Later' }], user_kind: 'user_own', user_kind_why: 'It is his garden.' } as never, NODE_BY)
      expect(says(await read())['rp-0000000c4020']).toBe('acknowledged')
    })
  }

  it('a first post the later summary says again is no words of the decision: his pick leaves it his to read', async () => {
    const post = 'The tomatoes are a foot tall and leaning.', news = `${post}\nThe canes are in stock.`
    const t = card('Canes are cheaper; spirals last longer.', true)
    t.messages[0]!.replies[2]!.text = news
    await seed([{ ...t, reply: news, opener: { id: 'rp-0000000c4090', text: post, at: at(0), from: 'node', by: NODE_BY, req: 2, round: 'A', replies: [{ id: 'rp-0000000c4090', name: 'A1', kind: 'answer', text: post, at: at(0), filedAt: at(0), from: 'opener' }] } }, other])
    const says = (x: OrgThread) => status5Of(x as never, Date.now()).messages['rp-0000000c4090']
    expect(says(await read())).toBe('read')
    await choose('Bamboo canes')
    closeThreadsDb()
    const back = await read()
    expect(says(back)).toBe('read')
    expect((back.opener as unknown as { replies: ThreadReply[] }).replies[0]!.acted).toBeUndefined()
    expect(boxes(back)).toContain('opener')
  })
})
