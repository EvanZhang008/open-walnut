/**
 * Guard: a request's decision stands by the REQUEST's own state, never the thread's (experiment
 * threads_requests; src/core/org/thread-requests.ts askStands, the one rule the status and the write
 * layer's choice reading share; thread-requests-write.ts keepDecisions, openAsks). Through the store,
 * on both backends:
 * - his words on another request (typed in that request's box, or a message of their own) never take
 *   a decision on another request out of Needs you; the node's own word on where the thread stands
 *   (a state other than needs) takes it back;
 * - a decision that no longer stands (taken back by the node, or replaced by another decision) keeps
 *   no labels alive: its label typed later is a request of its own, never a choice on it, and a
 *   label that reads as a plain reaction ("Yes") is no choice on it either.
 * A temp home; invented garden data.
 */
import { boxWords } from '../../helpers/box-words.js'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-decision-stands'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { _setThreadsExportEveryForTesting } from '../../../src/core/org/threads-sync.js'
import * as store from '../../../src/core/org/threads-store.js'
import type { OrgThread, ThreadsFile } from '../../../src/core/org/threads-model.js'
import { _forgetNumberMarks } from '../../../src/core/org/thread-numbers.js'
import { requestGroups } from '../../../src/core/org/request-groups.js'
import { hisOwnAct, requestsOf } from '../../../src/core/org/thread-requests.js'
import { status5Of } from '../../../src/core/org/thread-status5.js'
import { setAnswerBeforeAsk } from '../../../src/core/org/answer-before-ask-switch.js'
import { asAsked, keptQuestionOf } from '../../../web/src/components/org/kept-question.js'
import { replyBoxSeen } from '../../../src/core/org/thread-requests-ack.js'

let NODE = 'node-decision-stands'
let n = 0
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
const read = async (id: string) => (await store.readThreads(NODE)).threads.find((t) => t.id === id)!
const statuses = async (id: string) => requestsOf(await read(id)).map((r) => [r.no, r.status])
const repliesOf = (t: OrgThread) => [t.opener, ...t.messages].flatMap((m) => m?.replies ?? [])
const unreadAsks = (t: OrgThread) => repliesOf(t).filter((r) => r.kind === 'ask' && !r.acted)
/** The old entries holding replies `names` of the request box `re` names that are unread on `t`. */
const unreadOf = (t: OrgThread, re: string, names: string[]) => replyBoxSeen(t, re, names)

afterAll(async () => {
  _resetThreadsBackendForTesting(undefined)
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

/** A write of the node on thread `id` (by an agent), as its own thread_update leaves it. */
async function nodeWrites(id: string, fields: Partial<OrgThread>): Promise<void> {
  await store.writeThreadsFor(NODE, (cur) => ({ file: { ...cur, threads: cur.threads.map((t) => (t.id === id ? { ...t, ...fields, by: 'agent' } as OrgThread : t)) }, out: null }))
}

describe.each([['JSON files', false], ['the Threads database', true]] as const)('on %s', (_, db) => {
  beforeEach(async () => {
    NODE = `node-decision-stands-${++n}`
    closeThreadsDb()
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
    await fsp.mkdir(WALNUT_HOME, { recursive: true })
    _setThreadsExportEveryForTesting(undefined)
    _resetThreadsBackendForTesting(db)
    _forgetNumberMarks()
  })

  /** #1 answered (For your information), then #2 asking a decision (Needs you). */
  async function twoRequests(labels = ['Rain chain', 'Barrel'], id = true): Promise<{ t: OrgThread; first: string }> {
    const q1 = await store.fileThreadMessage(NODE, { text: 'Is the gutter clear?', via: 'chat', at: ago(40) })
    await store.setThreadAnswers(NODE, new Map([[q1.message.id, { text: 'Yes, cleared this morning.', at: ago(39) }]]))
    const q2 = await store.fileThreadMessage(NODE, { text: 'What goes under the downpipe?', via: 'chat', at: ago(30), threadId: q1.thread.id })
    await nodeWrites(q1.thread.id, { state: 'needs', ask: 'Rain chain or barrel under the downpipe?', ...(id ? { askId: 'ak-0000000071' } : {}), needsAt: ago(25), reply: 'Both fit under the downpipe.', options: labels.map((label, i) => ({ id: `o${i + 1}`, label })) })
    expect(await statuses(q2.thread.id)).toEqual([[1, 'fyi'], [2, 'needs']])
    return { t: await read(q1.thread.id), first: q1.message.id }
  }

  it.each([
    ['typed in that request\'s box', (first: string) => ({ re: first })],
    ['a message of their own', () => ({})],
  ])('his words on another request (%s) never take its decision out of Needs you', async (_way, extra) => {
    const { t, first } = await twoRequests()
    await store.fileThreadMessage(NODE, { text: 'Which brush did you use for it?', via: 'chat', at: ago(5), threadId: t.id, ...extra(first) })
    const reqs = requestsOf(await read(t.id))
    expect(reqs.find((r) => r.no === 2)!.status).toBe('needs')
    expect(reqs.find((r) => r.no === 2)!.replies.find((x) => x.kind === 'ask')!.acted).toBeUndefined()
    // His later choice still answers it.
    await store.fileThreadMessage(NODE, { text: 'Barrel', via: 'follow-up', at: ago(1), threadId: t.id })
    const after = requestsOf(await read(t.id))
    expect(after.find((r) => r.no === 2)!.replies.find((x) => x.kind === 'ask')!.acted?.how).toBe('choice')
    expect(after.map((r) => r.no)).not.toContain(4)
  })

  it('the node\'s own word on where the thread stands takes the decision back: its label is a request of its own then', async () => {
    const { t } = await twoRequests()
    // His words elsewhere first (the thread leaves needs), then the node says it is answered.
    await store.fileThreadMessage(NODE, { text: 'Is the water butt stand level?', via: 'chat', at: ago(10), threadId: t.id })
    expect((await statuses(t.id)).find(([no]) => no === 2)![1]).toBe('needs')
    await nodeWrites(t.id, { state: 'answered', reply: 'The stand is level.' })
    expect((await statuses(t.id)).find(([no]) => no === 2)![1]).not.toBe('needs')
    await store.fileThreadMessage(NODE, { text: 'Barrel', via: 'chat', at: ago(1), threadId: t.id })
    const reqs = requestsOf(await read(t.id))
    expect(reqs.find((r) => r.no === 2)!.replies.find((x) => x.kind === 'ask')!.acted).toBeUndefined()
    expect(reqs[reqs.length - 1]!.messageIds.length, 'his "Barrel" is a request of its own').toBe(1)
  })

  it.each([[true, 0], [false, 1]])('a decision the node took back: with threads_answer_before_ask %s, %i of it still to read', async (on, left) => {
    setAnswerBeforeAsk(on)
    try {
      const { t } = await twoRequests()
      expect(unreadAsks(t)).toHaveLength(1)
      await nodeWrites(t.id, { state: 'working', reply: 'Nothing to decide for now: the barrel size changes first.', replyAt: ago(1), ask: undefined, options: undefined })
      const after = await read(t.id)
      expect(unreadAsks(after)).toHaveLength(left)
      // No act of his is on the words that took it back.
      expect(repliesOf(after).some((r) => r.kind !== 'ask' && !hisOwnAct(r.acted?.how) && r.text.startsWith('Nothing to decide'))).toBe(true)
    } finally { setAnswerBeforeAsk(false) }
  })

  it('threads_answer_before_ask: a line that answers his words about another message takes no decision back: it stays his to read', async () => {
    setAnswerBeforeAsk(true)
    try {
      const { t } = await twoRequests()
      await nodeWrites(t.id, { messages: [...t.messages, { ...t.messages[0]!, id: 'tm-00000000c1', at: ago(10), text: 'And the back gutter?', answer: undefined, replies: undefined, req: undefined, re: t.messages[0]!.id } as never] })
      await nodeWrites(t.id, { state: 'working', reply: 'The back gutter is next, I look at it now.', replyAt: ago(1), options: undefined })
      expect(unreadAsks(await read(t.id))).toHaveLength(1)
    } finally { setAnswerBeforeAsk(false) }
  })

  it('a decision kept open is taken back by the node\'s next answer alone, with no state write after it (round 3, N8)', async () => {
    const { t } = await twoRequests()
    const q3 = await store.fileThreadMessage(NODE, { text: 'Is the water butt stand level?', via: 'chat', at: ago(10), threadId: t.id })
    expect((await statuses(t.id)).find(([no]) => no === 2)![1]).toBe('needs')
    // The node answers his newer request through its answer pipeline only (a cron node that never sets a state).
    await store.setThreadAnswers(NODE, new Map([[q3.message.id, { text: 'The stand is level.', at: ago(8) }]]))
    const after = await read(t.id)
    const ask = requestsOf(after).flatMap((r) => r.replies).find((x) => x.kind === 'ask')!
    expect(ask.keptOpen, 'the node spoke after his words and asked nothing again').toBeUndefined()
    expect((await statuses(t.id)).find(([no]) => no === 2)![1]).not.toBe('needs')
  })

  it('a decision asked beside another waits on: its label, said in the chat, is the answer of neither', async () => {
    const { t } = await twoRequests()
    await nodeWrites(t.id, { state: 'needs', ask: 'Which barrel size?', askId: 'ak-0000000072', needsAt: ago(8), options: [{ id: 'o1', label: '180 litres' }, { id: 'o2', label: '250 litres' }] })
    await store.fileThreadMessage(NODE, { text: 'Rain chain', via: 'chat', at: ago(1), threadId: t.id })
    const after = await read(t.id)
    const asks = requestsOf(after).flatMap((r) => r.replies.filter((x) => x.kind === 'ask'))
    expect(asks.map((x) => [x.askId, x.acted?.how ?? null])).toEqual([['ak-0000000071', null], ['ak-0000000072', null]])
  })

  it('his Acknowledge naming only a decision: a 200 that reads nothing and tells it (no_answer)', async () => {
    const { t } = await twoRequests()
    let told: store.AckSkipped = []
    await store.patchThread(NODE, t.id, { ack_replies: [{ req: 2, name: 'B1' }] }, 'human', undefined, { told: (s) => { told = s } })
    expect(told).toEqual([{ id: '#2 B1', code: 'no_answer' }])
    expect(await statuses(t.id)).toEqual([[1, 'fyi'], [2, 'needs']])
  })

  it.each([
    ['its box', (first: string, reAt: string) => ({ re: first, reAt })],
    ['one card of it (a Reply on A1)', (first: string, reAt: string) => ({ re: first, reAt, reReplies: ['A1'] })],
  ])('"Yes" typed in #1\'s box (%s) never answers #2\'s decision [Yes, No] (round 3, N1)', async (_way, box) => {
    const { t, first } = await twoRequests(['Yes', 'No'])
    // Sent now: the answer was filed a moment ago, whatever time it carries, and a read before its filing reads nothing.
    await store.fileThreadMessage(NODE, { text: 'Yes', via: 'follow-up', at: ago(0), threadId: t.id, ...box(first, t.messages.find((m) => m.id === first)!.answer!.at) })
    const after = await read(t.id)
    const reqs = requestsOf(after)
    expect(reqs.find((r) => r.no === 2)!.status).toBe('needs')
    expect(reqs.find((r) => r.no === 2)!.replies.find((x) => x.kind === 'ask')!.acted).toBeUndefined()
    expect(reqs.find((r) => r.no === 1)!.replies.find((x) => x.name === 'A1')!.acted).toBeTruthy()
    const yes = after.messages[after.messages.length - 1]!
    expect(yes.reactsTo?.req ?? yes.req, 'his "Yes" acts on #1 or is #1\'s next round').not.toBe(2)
    // The old layer agrees: the thread still waits on his decision, its options kept.
    expect(after.state, 'old layer').toBe('needs')
    expect(after.options?.map((o) => o.label), 'old layer').toEqual(['Yes', 'No'])
  })

  it.each([
    ['filed late (a drained send after the node wrote again)', (first: string) => ({ re: first, filedLate: { nodeTurnEnd: ago(2) } })],
    ['with box input off', (first: string) => ({ re: first, boxOff: true as const })],
    ['in a box the thread no longer holds', () => ({ re: 'tm-00000000aa' })],
  ])('"Yes" typed in #1\'s box, refused (%s), drops its box and still never answers #2\'s decision, on both layers (round 4, D1)', async (_way, box) => {
    const { t, first } = await twoRequests(['Yes', 'No'])
    await store.fileThreadMessage(NODE, { text: 'Yes', via: 'follow-up', at: ago(5), threadId: t.id, ...box(first) })
    const after = await read(t.id)
    const yes = after.messages.find((m) => m.text === 'Yes')!
    expect(yes.re, 'the box was refused').toBeUndefined()
    const reqs = requestsOf(after)
    expect(reqs.find((r) => r.no === 2)!.status, 'request layer').toBe('needs')
    expect(reqs.find((r) => r.no === 2)!.replies.find((x) => x.kind === 'ask')!.acted, 'request layer').toBeUndefined()
    expect(after.state, 'old layer').toBe('needs')
    expect(after.options?.map((o) => o.label), 'old layer').toEqual(['Yes', 'No'])
  })

  it('his own words in the decision\'s own field answer it: out of Needs you, its labels no longer alive (round 3, N2)', async () => {
    const { t } = await twoRequests()
    const q2 = (await read(t.id)).messages.find((m) => m.req === 2)!.id
    await store.fileThreadMessage(NODE, { text: 'A barrel, but the small one', via: 'follow-up', at: ago(5), threadId: t.id, re: q2, reReplies: ['B1'] })
    let after = await read(t.id)
    const ask = requestsOf(after).find((r) => r.no === 2)!.replies.find((x) => x.kind === 'ask')!
    expect(ask.acted?.how).toBe('reply')
    expect(requestsOf(after).find((r) => r.no === 2)!.status).not.toBe('needs')
    expect(after.messages[after.messages.length - 1]!.reactsTo).toEqual({ req: 2 })
    // The old layer reads it as his answer too: the thread waits on him no more, so a later write of the node keeping its old fields asks nothing again.
    expect(after.state).toBe('working')
    expect(after.options).toBeUndefined()
    await nodeWrites(t.id, { reply: 'Ordering the small barrel.' })
    expect((await statuses(t.id)).find(([no]) => no === 2)![1]).not.toBe('needs')
    // A label typed later picks nothing: the decision was answered.
    await store.fileThreadMessage(NODE, { text: 'Rain chain', via: 'chat', at: ago(2), threadId: t.id })
    after = await read(t.id)
    expect(requestsOf(after).find((r) => r.no === 2)!.replies.find((x) => x.kind === 'ask')!.acted).toEqual(ask.acted)
    expect(after.messages[after.messages.length - 1]!.reactsTo, 'his later "Rain chain" is no choice on it').toBeUndefined()
  })

  it.each([['his pick', 'Barrel', { label: 'Barrel' }], ['his own words', 'A barrel, but the small one', undefined]])('a decision kept open while the node is at work is answered as the page names it: %s', async (_way, words, pick) => {
    const { t } = await twoRequests()
    await store.fileThreadMessage(NODE, { text: 'Is the shed gutter clear as well?', via: 'chat', at: ago(8), threadId: t.id })
    const open = await read(t.id), kept = keptQuestionOf(open as never)!
    expect([open.state, open.options, repliesOf(open).find((r) => r.kind === 'ask')!.keptOpen], 'at work, its choices only on the message').toEqual(['working', undefined, expect.any(String)])
    expect([asAsked(open as never).options!.map((o) => o.label), kept.ask]).toEqual([['Rain chain', 'Barrel'], 'Rain chain or barrel under the downpipe?'])
    await store.fileThreadMessage(NODE, { text: words, via: 'follow-up', at: ago(5), threadId: t.id, re: kept.box.re, reReplies: kept.box.replies })
    const after = await read(t.id), ask = repliesOf(after).find((r) => r.kind === 'ask')!
    expect([ask.acted?.how, ask.acted?.pick], 'it is answered').toEqual([expect.any(String), pick ? expect.objectContaining(pick) : undefined])
    expect(keptQuestionOf(after as never), 'and asks nothing any more').toBeUndefined()
  })
  it('his answer in the decision\'s own field reads the old entry of each reply its box names, as every other box does (round 4, D2)', async () => {
    const q1 = await store.fileThreadMessage(NODE, { text: 'What goes under the downpipe?', via: 'chat', at: ago(40) })
    await store.setThreadAnswers(NODE, new Map([[q1.message.id, { text: 'Both a rain chain and a barrel fit there.', at: ago(30) }]]))
    await nodeWrites(q1.thread.id, { state: 'needs', ask: 'Rain chain or barrel?', askId: 'ak-0000000073', needsAt: ago(25), options: [{ id: 'o1', label: 'Rain chain' }, { id: 'o2', label: 'Barrel' }] })
    const before = await read(q1.thread.id)
    const names = requestsOf(before)[0]!.replies.map((x) => [x.name, x.kind])
    expect(names).toEqual([['A1', 'answer'], ['A2', 'ask']])
    expect(unreadOf(before, q1.message.id, ['A1']).length, 'A1\'s entry unread before').toBe(1)
    // Sent now: after the answer reached his screen (its filedAt), as a real send is.
    await store.fileThreadMessage(NODE, { text: 'A barrel, the small one', via: 'follow-up', at: new Date().toISOString(), threadId: q1.thread.id, re: q1.message.id, reReplies: ['A2', 'A1'] })
    const after = await read(q1.thread.id)
    expect(requestsOf(after)[0]!.replies.find((x) => x.name === 'A2')!.acted?.how).toBe('reply')
    expect(after.state).toBe('working')
    expect(unreadOf(after, q1.message.id, ['A1']), 'read by his answer').toEqual([])
  })

  // Only another pick takes the place of his pick: a sentence he adds in the same field ("thanks, with a lid") would leave the decision answered with nothing chosen.
  it.each([
    ['another option is his new answer, and the earlier one stays in the thread', 'Barrel'],
    ['a sentence of his leaves the pick as it is, and is a further message of his in the same Request', 'The chain it is, with a lid on the barrel'],
  ])('after his pick, in the field of the decision: %s', async (_way, words) => {
    const { t } = await twoRequests()
    const q2 = (await read(t.id)).messages.find((m) => m.req === 2)!.id
    const first = ago(6)
    const second = ago(3)
    await store.fileThreadMessage(NODE, { text: 'Rain chain', via: 'follow-up', at: first, threadId: t.id, re: q2, reReplies: ['B1'] })
    await store.fileThreadMessage(NODE, { text: words, via: 'follow-up', at: second, threadId: t.id, re: q2, reReplies: ['B1'] })
    const after = await read(t.id)
    const ask = requestsOf(after).find((r) => r.no === 2)!.replies.find((x) => x.kind === 'ask')!
    const other = words === 'Barrel'
    expect(ask.acted).toEqual(other ? { at: second, how: 'choice', pick: { id: 'o2', label: 'Barrel' } } : { at: first, how: 'choice', pick: { id: 'o1', label: 'Rain chain' } })
    expect(after.messages.filter((m) => m.reactsTo?.req === 2).map((m) => m.text)).toEqual(other ? ['Rain chain', words] : ['Rain chain'])
    // Words of his own wait for a reply as any message does, drawn in the Request he wrote them in.
    const said = after.messages.find((m) => m.text === words)!
    if (!other) expect(requestGroups(after as never).filter((g) => g.ids.includes(q2)).map((g) => g.ids.includes(said.id)), 'one Request').toEqual([true])
  })

  const askOn = (t: OrgThread) => requestsOf(t).flatMap((r) => r.replies).find((x) => x.kind === 'ask')!
  const stands5 = (t: OrgThread) => status5Of(t, Date.now()).thread

  const PICKS = [
    ['the button on the card (its label)', { text: 'Barrel' }],
    ['the button of a task\'s card, which names the decision', { text: 'Barrel', answers: { ask_id: 'ak-0000000071' } }],
  ] as const
  it.each(PICKS.flatMap(([way, sent]) => [true, false].flatMap((id) => ('answers' in sent && !id ? [] : [false, true].map((other) => ({ way, sent, id, other }))))))(
    'once he picks, the thread is the node\'s work: $way (the decision has an id: $id; after his words on another request: $other)', async ({ sent, id, other }) => {
      const { t } = await twoRequests(undefined, id)
      if (other) {
        await store.fileThreadMessage(NODE, { text: 'Which brush did you use for the gutter?', via: 'follow-up', at: ago(8), threadId: t.id })
        expect(stands5(await read(t.id)), 'his words on another request keep it').toBe('decide')
      }
      await store.fileThreadMessage(NODE, { via: 'follow-up', at: ago(1), threadId: t.id, ...sent })
      const after = await read(t.id)
      expect(askOn(after).acted?.how).toBe('choice')
      expect(stands5(after)).not.toBe('decide')
      expect(boxWords(status5Of(after, Date.now()))[after.messages[after.messages.length - 1]!.id]).toBe('acknowledged')
    })

  it.each(['I have not decided on the barrel yet', 'Go with the barrel, the chain rattles'])('with threads_answer_before_ask off words of his own settle none until the agent says so: %s', async (text) => {
    const { t } = await twoRequests()
    await store.fileThreadMessage(NODE, { text, via: 'follow-up', at: ago(3), threadId: t.id })
    expect(askOn(await read(t.id)).acted).toBeUndefined()
    expect(stands5(await read(t.id))).toBe('decide')
  })

  it('his write that files an answer left unfiled keeps another request\'s decision open: only the node\'s own write takes it back (round 4, D3)', async () => {
    const { t } = await twoRequests()
    const q3 = await store.fileThreadMessage(NODE, { text: 'Is the water butt stand level?', via: 'chat', at: ago(10), threadId: t.id })
    expect((await statuses(t.id)).find(([no]) => no === 2)![1]).toBe('needs')
    // The node's answer to #3 as an older release stored it: no write filed it as a reply yet.
    await store.rewriteThreads(NODE, (stored) => { const cur = stored as ThreadsFile; return { ids: new Set([t.id]), file: { ...cur, threads: cur.threads.map((x) => (x.id === t.id ? { ...x, messages: x.messages.map((m) => (m.id === q3.message.id ? { ...m, answer: { text: 'The stand is level.', at: ago(8) } } : m)) } : x)) } } })
    // His next words file it (an acting write of his): #2's decision stays his to answer.
    await store.fileThreadMessage(NODE, { text: 'Which brush for the stand?', via: 'chat', at: ago(5), threadId: t.id })
    const after = requestsOf(await read(t.id))
    expect(after.find((r) => r.no === 3)!.replies.some((x) => x.kind === 'answer'), 'his write filed the answer').toBe(true)
    expect(after.find((r) => r.no === 2)!.replies.find((x) => x.kind === 'ask')!.keptOpen, 'kept open across his write').toBeTruthy()
    expect(after.find((r) => r.no === 2)!.status).toBe('needs')
  })

  it.each([
    ['the request holding the decision (#2)', 2],
    ['an earlier request (#1)', 1],
  ])('his words on %s, sent to its box naming no reply (the new screen\'s FOLLOW_ONLY "A0"), reply to that request alone: what it says is read, a decision there answered', async (_way, target) => {
    const { t } = await twoRequests(['Yes', 'No'])
    const box = (await read(t.id)).messages.find((m) => m.req === target)!.id
    const left = (reqs: ReturnType<typeof requestsOf>, no: number) => reqs.find((r) => r.no === no)!.replies.filter((x) => !x.acted).map((x) => x.name), before = left(requestsOf(await read(t.id)), 1)
    expect(before.length).toBeGreaterThan(0)
    await store.fileThreadMessage(NODE, { text: 'Does the barrel need a lid?', via: 'follow-up', at: ago(0), threadId: t.id, re: box, reReplies: ['A0'] })
    const after = await read(t.id), reqs = requestsOf(after), mine = after.messages[after.messages.length - 1]!, ask = reqs.find((r) => r.no === 2)!.replies.find((x) => x.kind === 'ask')!
    expect(mine.re, 'the box was kept').toBe(box)
    if (target === 1) expect(mine.req, 'a new request').toBe(3)
    expect(ask.acted?.how, 'the decision').toBe(target === 2 ? 'reply' : undefined)
    expect(left(reqs, 1), 'of #1').toEqual(target === 1 ? [] : before)
    expect(after.state, 'old layer').toBe(target === 2 ? 'working' : 'needs')
    expect(after.options?.map((o) => o.label), 'old layer').toEqual(target === 2 ? undefined : ['Yes', 'No'])
  })

  it('"Yes" on a decision the node took back is no choice on it', async () => {
    const { t } = await twoRequests(['Yes', 'No'])
    await nodeWrites(t.id, { state: 'working' })
    await store.fileThreadMessage(NODE, { text: 'Yes', via: 'follow-up', at: ago(1), threadId: t.id })
    const ask = requestsOf(await read(t.id)).flatMap((r) => r.replies).find((x) => x.kind === 'ask')!
    expect(ask.acted?.how).not.toBe('choice')
  })
})
