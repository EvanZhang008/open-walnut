/**
 * His Acknowledge by reply name (`ack_replies`, the new Threads screen) through the store, on both
 * backends (src/core/org/threads-store.ts patchThread, withNamedRepliesSeen; thread-requests-ack.ts):
 * - its Undo: the press is recorded with exactly the reply names it sent (`#<req> <name>`), and
 *   `unack` with those names puts the reply back unread in both layers (the request layer's mark and
 *   the old read mark); a second Undo is refused;
 * - a session marks only what the old rules let it read: holding words he must read himself are told
 *   `he_has_it`, never marked; naming only them is refused;
 * - his own stale or wrong name is told (`no_message`), never a silent 200; a press none of whose
 *   names any request holds is refused; the second press of a double click is a quiet 200.
 * A temp home; invented garden data.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi, onTestFinished } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-ack-replies-store'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { _setThreadsExportEveryForTesting } from '../../../src/core/org/threads-sync.js'
import * as store from '../../../src/core/org/threads-store.js'
import { setReplyIsCard } from '../../../src/core/org/reply-is-card-switch.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { setOneMatter } from '../../../src/core/org/one-matter-switch.js'
import { setThreadsRequests } from '../../../src/core/org/thread-requests-switch.js'
import { _forgetNumberMarks } from '../../../src/core/org/thread-numbers.js'
import { requestsOf } from '../../../src/core/org/thread-requests.js'
import { status5Of } from '../../../src/core/org/thread-status5.js'
import { setHeldReadRecorded, setHoldingAckRead } from '../../../src/core/org/thread-answer-facts.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { cardView } from '../../../src/core/org/thread-view.js'
import { namingReplies } from '../../../web/src/api/org-threads'
import { conversationsOf } from '../../../web/src/components/org/conversation-status'
import { eachOf } from '../../../web/src/components/org/request-each'
import { acksOf, requestBoxes } from '../../../web/src/components/org/request-one-answer'
import { ackAnswersPatch, everyBoxAck } from '../../../web/src/components/org/thread-card-ack'
import { boxesOfCard } from '../../../web/src/components/org/thread-card-boxes-model'
import { messageRowsOf } from '../../../web/src/components/org/thread-message-rows'
import { requestSwitches } from '../../helpers/request-page'
import type { AckSkipped } from '../../../src/core/org/threads-store.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'

type Raw = Record<string, any>
let NODE = 'node-ack-replies'
let n = 0
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
const read = async (id: string) => (await store.readThreads(NODE)).threads.find((t) => t.id === id)!
const LONG = 'The north bed gets the tomatoes and the beans; the soil there tested at pH 6.5 and drains well after rain. I have ordered the stakes and the twine, and I am still checking the compost.'
/** News the node adds under a request. */
const NEWS = 'I also ordered a lid for the bin: the wind took the last one off twice this month, and the rain washes the good part of the compost out. It comes on Friday, in green, with two hinges.'

afterAll(async () => {
  setThreadsRequests(false)
  _resetThreadsBackendForTesting(undefined)
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe.each([['JSON files', false], ['the Threads database', true]] as const)('on %s', (_, db) => {
  beforeEach(async () => {
    NODE = `node-ack-replies-${++n}`
    closeThreadsDb()
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
    await fsp.mkdir(WALNUT_HOME, { recursive: true })
    await updateConfig({ experimental: { threads_ack_stays: true } })
    _setThreadsExportEveryForTesting(undefined)
    _resetThreadsBackendForTesting(db)
    _forgetNumberMarks()
    setThreadsRequests(true)
  })
  afterEach(() => { setHoldingAckRead(() => undefined); setHeldReadRecorded(() => undefined) })

  /** Two questions of his on one thread, each answered: #1 A1 and #2 B1, both For your information. */
  async function twoAnswered() {
    const q1 = await store.fileThreadMessage(NODE, { text: 'Where does the compost bin go?', via: 'chat', at: ago(30) })
    await store.setThreadAnswers(NODE, new Map([[q1.message.id, { text: 'Behind the shed, out of the sun.', at: ago(29) }]]))
    const q2 = await store.fileThreadMessage(NODE, { text: 'And the leaf cage?', via: 'chat', at: ago(20), threadId: q1.thread.id })
    await store.setThreadAnswers(NODE, new Map([[q2.message.id, { text: 'Beside the bin.', at: ago(19) }]]))
    const t = await read(q1.thread.id)
    expect(requestsOf(t).map((r) => [r.no, r.status])).toEqual([[1, 'fyi'], [2, 'fyi']])
    return t
  }

  it.each([['only "On it."', {}], ['a hand-off', { handedTo: ['task-painter'] }]])('one summary that answers an older message of his, which had %s, is one reply there: read by one press', async (_name, more) => {
    setReplyIsCard(true); setReplyTag(true); setOneMatter(true)
    onTestFinished(() => { setReplyIsCard(false); setReplyTag(false); setOneMatter(false) })
    const q1 = await store.fileThreadMessage(NODE, { text: 'Can you paint the gate?', via: 'chat', at: ago(30) })
    await store.setThreadAnswers(NODE, new Map([[q1.message.id, { text: 'On it.', at: ago(29), part: true, interim: true, ...more }]]))
    const q2 = await store.fileThreadMessage(NODE, { text: 'And did you cut the hedge?', via: 'chat', at: ago(20), threadId: q1.thread.id })
    await store.setThreadAnswers(NODE, new Map([[q2.message.id, { text: 'The hedge is cut, down to two metres.', at: ago(19) }]]))
    await store.patchThread(NODE, q1.thread.id, { ack_replies: [{ req: 1, name: 'A1' }, { req: 2, name: 'B1' }] }, 'human')
    const DONE = 'The gate is painted green on both sides, and it closes by itself now.'
    await store.patchThread(NODE, q1.thread.id, { reply: DONE, state: 'answered' }, `task:${NODE}`, { sid: 's-painter' } as never)
    const at = () => read(q1.thread.id).then((t) => requestsOf(t).flatMap((r) => r.replies.filter((x) => x.text === DONE).map((x) => ({ req: r.no!, name: x.name, id: x.id! }))))
    const said = await at()
    expect(said.map((x) => x.req)).toEqual([1])
    const unread = status5Of(await read(q1.thread.id) as never, Date.now())
    expect([unread.thread, unread.messages[said[0]!.id]]).toEqual(['read', 'read'])
    await store.patchThread(NODE, q1.thread.id, { ack_replies: said.map(({ req, name }) => ({ req, name })) }, 'human')
    const now = status5Of(await read(q1.thread.id) as never, Date.now())
    expect([now.thread, now.messages[said[0]!.id]]).toEqual(['done', 'acknowledged'])
  })

  it('an answer said again with a sentence added takes the place of the shorter one, unread, of its own time; another detail, one he read, or another session is an answer of its own', async () => {
    setReplyIsCard(true); setReplyTag(true); setOneMatter(true)
    onTestFinished(() => { setReplyIsCard(false); setReplyTag(false); setOneMatter(false) })
    const DONE = 'The gate is painted green on both sides, and it closes by itself now.', MORE = `${DONE} The hinges are oiled too.`
    const say = (id: string, reply: string, sid = 's-painter') => store.patchThread(NODE, id, { reply, state: 'answered' }, `task:${NODE}`, { sid } as never)
    const texts = async (id: string) => requestsOf(await read(id)).flatMap((r) => r.replies.filter((x) => x.kind === 'answer' && !x.text.startsWith('The hedge')).map((x) => [r.no, x.text, x.acted?.how]))
    /** His older question, answered by DONE under it, and his newest, answered before. */
    const answered = async (hedgeRead = true) => {
      const q1 = await store.fileThreadMessage(NODE, { text: 'Can you paint the gate?', via: 'chat', at: ago(30) })
      await store.setThreadAnswers(NODE, new Map([[q1.message.id, { text: 'On it.', at: ago(29), part: true, interim: true }]]))
      const q2 = await store.fileThreadMessage(NODE, { text: 'And did you cut the hedge?', via: 'chat', at: ago(20), threadId: q1.thread.id })
      await store.setThreadAnswers(NODE, new Map([[q2.message.id, { text: 'The hedge is cut, down to two metres.', at: ago(19) }]]))
      const hedge = requestsOf(await read(q1.thread.id))[1]!
      if (hedgeRead) await store.patchThread(NODE, q1.thread.id, { ack_replies: [{ req: hedge.no!, name: hedge.replies[0]!.name }] }, 'human')
      await say(q1.thread.id, DONE)
      const t = await read(q1.thread.id), [a, b] = requestsOf(t)
      expect(await texts(t.id)).toEqual([[a!.no, DONE, undefined]])
      const it = a!.replies.find((x) => x.text === DONE)!
      return { id: t.id, old: a!.no!, newest: b!.no!, it }
    }
    const grown = await answered()
    await say(grown.id, MORE)
    expect(await texts(grown.id)).toEqual([[grown.old, MORE, undefined]])
    const now = requestsOf(await read(grown.id))[0]!.replies.find((x) => x.text === MORE)!
    expect([now.id, now.name, now.at > grown.it.at]).toEqual([grown.it.id, grown.it.name, true])
    // The shorter words once more are nothing new.
    await say(grown.id, DONE)
    expect(await texts(grown.id)).toEqual([[grown.old, MORE, undefined]])
    expect(requestsOf(await read(grown.id))[0]!.replies.find((x) => x.text === MORE)!.at).toBe(now.at)
    await store.patchThread(NODE, grown.id, { ack_replies: [{ req: grown.old, name: now.name }] }, 'human')
    expect(status5Of(await read(grown.id) as never, Date.now()).thread).toBe('done')

    for (const [words, sid] of [[MORE.replace('both sides', 'one side'), 's-painter'], [MORE.replace('closes', 'never closes'), 's-painter'], [MORE, 's-other']] as const) {
      const other = await answered()
      await say(other.id, words, sid)
      expect(await texts(other.id), words).toEqual([[other.old, DONE, undefined], [other.newest, words, undefined]])
    }
    // His newest message has no answer yet: the longer words are its answer.
    const open = await answered()
    await store.fileThreadMessage(NODE, { text: 'Did you oil the hinges as well?', via: 'chat', at: ago(5), threadId: open.id })
    await say(open.id, MORE)
    expect(await texts(open.id)).toEqual([[open.old, DONE, undefined], [requestsOf(await read(open.id)).at(-1)!.no, MORE, undefined]])
    // Something else there is still his to read, so his press does not close the card.
    const his = await answered(false)
    await store.patchThread(NODE, his.id, { ack_replies: [{ req: his.old, name: his.it.name }] }, 'human')
    await say(his.id, MORE)
    expect(await texts(his.id)).toEqual([[his.old, DONE, 'ack'], [his.newest, MORE, undefined]])
  })

  it('its Undo: recorded with the reply names it sent, and unack puts the reply back unread in both layers', async () => {
    const t = await twoAnswered()
    const pressed = await store.patchThread(NODE, t.id, { ack_replies: [{ req: 1, name: 'A1' }] }, 'human')
    // The record names exactly the replies sent, never the old entries read with them.
    expect(pressed.ackUndo?.map((r) => r.boxes)).toEqual([['#1 A1']])
    let now = await read(t.id)
    expect(requestsOf(now).map((r) => r.status)).toEqual(['done', 'fyi'])
    expect(now.messages[0]!.readAt).toBeTruthy()
    const back = await store.patchThread(NODE, t.id, { unack: { at: pressed.ackUndo![0]!.at, boxes: ['#1 A1'] } }, 'human')
    expect(back.ackUndo).toBeUndefined()
    now = await read(t.id)
    // Both layers as before the press: the request's reply unread, the old read mark gone.
    expect(requestsOf(now).map((r) => [r.status, r.replies[0]!.acted])).toEqual([['fyi', undefined], ['fyi', undefined]])
    expect(now.messages[0]!.readAt).toBeUndefined()
    await expect(store.patchThread(NODE, t.id, { unack: { at: pressed.ackUndo![0]!.at, boxes: ['#1 A1'] } }, 'human')).rejects.toMatchObject({ code: 'undo_gone', status: 409 })
  })

  it('an Acknowledge of any age goes back: by the name of its reply, and by its Undo once the record is gone', async () => {
    const t = await twoAnswered()
    const press = async () => (await store.patchThread(NODE, t.id, { ack_replies: [{ req: 1, name: 'A1' }] }, 'human')).ackUndo!.at(-1)!
    // Days later no record of the press is left.
    const forget = () => store.writeThreadsFor(NODE, (cur) => ({ file: { ...cur, threads: cur.threads.map(({ ackUndo: _gone, ...x }) => x) }, out: null }))
    const unread = async () => requestsOf(await read(t.id)).map((r) => [r.status, r.replies[0]!.acted])
    for (const target of [() => ({ boxes: ['#1 A1'] }), (at: string) => ({ at, boxes: ['#1 A1'] })]) {
      const { at } = await press()
      await forget()
      await store.patchThread(NODE, t.id, { unack: target(at) }, 'human')
      expect(await unread()).toEqual([['fyi', undefined], ['fyi', undefined]])
      expect((await read(t.id)).messages[0]!.readAt).toBeUndefined()
      // Unread already: named by its reply nothing changes, and no Undo of a press is left.
      const again = store.patchThread(NODE, t.id, { unack: target(at) }, 'human')
      if ('at' in target(at)) await expect(again).rejects.toMatchObject({ code: 'undo_gone', status: 409 })
      else expect((await again).messages[0]!.readAt).toBeUndefined()
    }
    await expect(store.patchThread(NODE, t.id, { unack: {} }, 'human')).rejects.toMatchObject({ code: 'bad_input', status: 400 })
  })

  it('a card his last Acknowledge closed opens again with the message he brings back, and says it is his to read', async () => {
    const t = await twoAnswered()
    const closed = await store.patchThread(NODE, t.id, { close: 'acked' }, 'human')
    expect(closed.closed).toBeTruthy()
    const back = await store.patchThread(NODE, t.id, { unack: { boxes: ['#2 B1'] } }, 'human')
    expect(back.closed).toBeUndefined()
    const now = await read(t.id), s = status5Of(now as never, Date.now())
    expect(s.thread).toBe('read')
    expect(requestsOf(now).map((r) => s.messages[r.replies[0]!.id!])).toEqual(['acknowledged', 'read'])
    // Read again, the card ends as any last Acknowledge ends it.
    expect((await store.patchThread(NODE, t.id, { ack_replies: [{ req: 2, name: 'B1' }] }, 'human')).closed).toBeTruthy()
  })

  it('its Undo after the node filed a newer reply under the same request: the reply he pressed is unread in both layers, the new one stays (round 3, N4)', async () => {
    const q1 = await store.fileThreadMessage(NODE, { text: 'Where does the compost bin go?', via: 'chat', at: ago(30) })
    await store.setThreadAnswers(NODE, new Map([[q1.message.id, { text: 'Behind the shed, out of the sun.', at: ago(29) }]]))
    const pressed = await store.patchThread(NODE, q1.thread.id, { ack_replies: [{ req: 1, name: 'A1' }] }, 'human')
    // Within the stay the node says more on #1 (its summary: a new reply A2 under the same request).
    await store.writeThreadsFor(NODE, (cur) => ({ file: { ...cur, threads: cur.threads.map((x) => (x.id === q1.thread.id ? { ...x, state: 'working' as const, reply: NEWS, replyAt: ago(1), by: 'agent' as const } : x)) }, out: null }))
    expect(requestsOf(await read(q1.thread.id))[0]!.replies.map((r) => r.name)).toEqual(['A1', 'A2'])
    const back = await store.patchThread(NODE, q1.thread.id, { unack: { at: pressed.ackUndo![0]!.at, boxes: ['#1 A1'] } }, 'human')
    expect(back.ackUndo).toBeUndefined()
    const now = await read(q1.thread.id)
    expect(requestsOf(now)[0]!.replies.map((r) => [r.name, r.acted ?? null])).toEqual([['A1', null], ['A2', null]])
    expect(now.messages[0]!.readAt).toBeUndefined()
  })

  it('one of several replies under a question is read alone: the newest one closes nothing while an older one waits, the last of them does', async () => {
    const q = await store.fileThreadMessage(NODE, { text: 'Where does the compost bin go?', via: 'chat', at: ago(30) })
    const id = q.thread.id
    const said = ago(29)
    await store.setThreadAnswers(NODE, new Map([[q.message.id, { text: 'Behind the shed, out of the sun.', at: said }]]))
    const says = (reply: string, min: number) => store.writeThreadsFor(NODE, (cur) => ({ file: { ...cur, threads: cur.threads.map((x) => (x.id === id ? { ...x, state: 'answered' as const, reply, replyAt: ago(min), by: 'agent' as const, updatedAt: ago(min) } : x)) }, out: null }))
    await says('I also ordered a lid for the bin.', 20)
    await says('The bin and its lid stand behind the shed now.', 10)
    const acts = async () => requestsOf(await read(id))[0]!.replies.map((r) => [r.name, r.acted?.how ?? null])
    expect(await acts()).toEqual([['A1', null], ['A2', null], ['A3', null]])
    const one = await store.patchThread(NODE, id, { ack_replies: [{ req: 1, name: 'A3' }] }, 'human')
    expect(one.closed).toBeUndefined()
    expect(await acts()).toEqual([['A1', null], ['A2', null], ['A3', 'ack']])
    // The Request's own key names each reply it draws, and its box too.
    const rest = await store.patchThread(NODE, id, { ack_replies: [{ req: 1, name: 'A1' }, { req: 1, name: 'A2' }], ack_answers: [{ id: q.message.id, at: said }] }, 'human')
    expect(await acts()).toEqual([['A1', 'ack'], ['A2', 'ack'], ['A3', 'ack']])
    expect(rest.closed).toBeTruthy()
    const press = rest.ackUndo!.at(-1)!
    expect([...press.boxes].sort()).toEqual(['#1 A1', '#1 A2', q.message.id])
    await store.patchThread(NODE, id, { unack: { at: press.at, boxes: press.boxes } }, 'human')
    expect((await read(id)).closed).toBeUndefined()
    expect(await acts()).toEqual([['A1', null], ['A2', null], ['A3', 'ack']])
  })

  // 2026-12-25, a review: the session wrote its last words longer while his page showed them as they were; his press read what he never saw.
  describe('words written longer under the same name since his card drew them', () => {
    const GREW = 'The wire is up on all posts. One tree is dead: tell me if it goes.'
    async function drawnThenGrown() {
      await updateConfig({ experimental: { threads_ack_stays: true, threads_request_response: true, threads_conversation_status: true } })
      requestSwitches(true)
      onTestFinished(() => requestSwitches(false))
      const q = await store.fileThreadMessage(NODE, { text: 'How are the pears?', via: 'chat', at: ago(30) })
      const id = q.thread.id
      const says = (reply: string, min: number) => store.writeThreadsFor(NODE, (cur) => ({ file: { ...cur, threads: cur.threads.map((x) => (x.id === id ? { ...x, state: 'answered' as const, reply, reply_sid: 'sess-garden', replyAt: ago(min), by: 'agent' as const, updatedAt: ago(min) } : x)) }, out: true }))
      await says('The pears are pruned.', 20)
      await says('The wire is up on all posts.', 10)
      const seen = await read(id)
      await says(GREW, 1)
      expect(requestsOf(await read(id))[0]!.replies.map((r) => [r.name, r.text])).toEqual([['A1', 'The pears are pruned.'], ['A2', GREW]])
      const t = { ...seen, status5: status5Of(seen as never, Date.now()) } as never as Parameters<typeof conversationsOf>[0]
      const drawn = requestBoxes(messageRowsOf(everyBoxAck(boxesOfCard(t as never, cardView(t as never, new Set(), { reply: true }) as never, new Set(), false, Date.now())), { title: seen.title }, false), t, conversationsOf(t)!)
      const box = drawn.open.find((b) => b.ack)!
      return { id, t, box, acts: async () => requestsOf(await read(id))[0]!.replies.map((r) => [r.name, r.acted?.how ?? null]) }
    }
    const press = async (id: string, keys: Parameters<typeof ackAnswersPatch>[0]) => {
      let told: AckSkipped = []
      const thread = await store.patchThread(NODE, id, namingReplies(ackAnswersPatch(keys)) as never, 'human', undefined, { told: (s) => { told = s } })
      return { thread, told }
    }

    it('the key of the box reads what stood there as he saw it; the grown one stays his, told as changed', async () => {
      const { id, box, acts } = await drawnThenGrown()
      const { thread, told } = await press(id, acksOf(box))
      expect(await acts()).toEqual([['A1', 'ack'], ['A2', null]])
      expect(thread.closed).toBeUndefined()
      expect(told).toContainEqual({ id: '#1 A2', code: 'thread_changed' })
      expect(status5Of(await read(id) as never, Date.now()).thread).toBe('read')
    })

    it('so does the Acknowledge of that one message: nothing is read', async () => {
      const { id, t, box, acts } = await drawnThenGrown()
      const own = [{ text: box.text, at: box.at }, ...(box.more ?? [])].find((x) => x.text === 'The wire is up on all posts.')!
      const { told } = await press(id, eachOf(t as never, box as never, own as never).acks)
      expect(await acts()).toEqual([['A1', null], ['A2', null]])
      expect(told).toEqual([{ id: '#1 A2', code: 'thread_changed' }])
    })

    it('a page from before, which sends no words, reads them as it did', async () => {
      const { id, acts } = await drawnThenGrown()
      await store.patchThread(NODE, id, { ack_replies: [{ req: 1, name: 'A1' }, { req: 1, name: 'A2' }] }, 'human')
      expect(await acts()).toEqual([['A1', 'ack'], ['A2', 'ack']])
    })
  })

  it('the Undo of an earlier press on one reply opens the card a later one closed: that reply is unread, the later one stays read', async () => {
    const t = await twoAnswered()
    await store.writeThreadsFor(NODE, (cur) => ({ file: { ...cur, threads: cur.threads.map((x) => (x.id === t.id ? { ...x, state: 'answered' as const, by: 'agent' as const } : x)) }, out: null }))
    const first = await store.patchThread(NODE, t.id, { ack_replies: [{ req: 1, name: 'A1' }] }, 'human')
    const rec = first.ackUndo!.at(-1)!
    expect((await store.patchThread(NODE, t.id, { ack_replies: [{ req: 2, name: 'B1' }] }, 'human')).closed).toBeTruthy()
    await store.patchThread(NODE, t.id, { unack: { at: rec.at, boxes: rec.boxes } }, 'human')
    const now = await read(t.id)
    expect(now.closed).toBeUndefined()
    expect(requestsOf(now).map((r) => r.replies.map((x) => x.acted?.how ?? null))).toEqual([[null], ['ack']])
  })

  it('a press that was the card\'s last read closes it, and its Undo opens it again', async () => {
    const t = await twoAnswered()
    // The node said both are answered: the card's last read is his Acknowledge of it.
    await store.writeThreadsFor(NODE, (cur) => ({ file: { ...cur, threads: cur.threads.map((x) => (x.id === t.id ? { ...x, state: 'answered' as const, by: 'agent' as const } : x)) }, out: null }))
    await store.patchThread(NODE, t.id, { ack_replies: [{ req: 1, name: 'A1' }] }, 'human')
    const last = await store.patchThread(NODE, t.id, { ack_replies: [{ req: 2, name: 'B1' }] }, 'human')
    expect(last.closed).toBeTruthy()
    const rec = last.ackUndo!.find((r) => r.boxes[0] === '#2 B1')!
    await store.patchThread(NODE, t.id, { unack: { at: rec.at, boxes: rec.boxes } }, 'human')
    const now = await read(t.id)
    expect(now.closed).toBeUndefined()
    expect(requestsOf(now).map((r) => r.status)).toEqual(['done', 'fyi'])
  })

  describe('his press on a box its message\'s mark says he read, with a reply under it he never acted on (threads_request_response)', () => {
    /** #1 read by his press; then the node said A2 under it, which the message's one read mark does not tell apart. */
    async function readThenMore() {
      const q1 = await store.fileThreadMessage(NODE, { text: 'Where does the compost bin go?', via: 'chat', at: ago(30) })
      await store.setThreadAnswers(NODE, new Map([[q1.message.id, { text: 'Behind the shed, out of the sun.', at: ago(29) }]]))
      await store.patchThread(NODE, q1.thread.id, { ack_replies: [{ req: 1, name: 'A1' }] }, 'human')
      await store.writeThreadsFor(NODE, (cur) => ({ file: { ...cur, threads: cur.threads.map((x) => (x.id === q1.thread.id ? { ...x, closed: undefined, state: 'working' as const, reply: NEWS, replyAt: ago(1), by: 'agent' as const } : x)) }, out: null }))
      const t = await read(q1.thread.id)
      const under = requestsOf(t)[0]!
      expect(under.replies.map((r) => [r.name, r.acted?.how ?? null])).toEqual([['A1', 'ack'], ['A2', null]])
      return { id: t.id, box: { id: q1.message.id, at: under.replies[1]!.at } }
    }

    it('reads that reply, and its Undo puts back that reply alone', async () => {
      await updateConfig({ experimental: { threads_ack_stays: true, threads_request_response: true } })
      const { id, box } = await readThenMore()
      const pressed = await store.patchThread(NODE, id, { ack_answers: [box] }, 'human')
      expect(requestsOf(await read(id))[0]!.replies.map((r) => r.acted?.how ?? null)).toEqual(['ack', 'ack'])
      const rec = pressed.ackUndo!.at(-1)!
      await store.patchThread(NODE, id, { unack: { at: rec.at, boxes: rec.boxes } }, 'human')
      expect(requestsOf(await read(id))[0]!.replies.map((r) => r.acted?.how ?? null)).toEqual(['ack', null])
    })

    it('a session\'s press with no word of his since reads no reply for him', async () => {
      await updateConfig({ experimental: { threads_ack_stays: true, threads_request_response: true } })
      const { id, box } = await readThenMore()
      await store.patchThread(NODE, id, { ack_answers: [box] }, 'agent').catch(() => undefined)
      expect(requestsOf(await read(id))[0]!.replies.map((r) => r.acted?.how ?? null)).toEqual(['ack', null])
    })

    it('with the switch off his press reads it all the same: the status says unread, so a press on it is never refused', async () => {
      await updateConfig({ experimental: { threads_ack_stays: true, threads_request_response: false } })
      const { id, box } = await readThenMore()
      await store.patchThread(NODE, id, { ack_answers: [box] }, 'human')
      expect(requestsOf(await read(id))[0]!.replies.map((r) => r.acted?.how ?? null)).toEqual(['ack', 'ack'])
    })
  })

  it.each([true, false])('his Acknowledge of news the line filed a moment after its turn ended reads that news, and what comes after is his to read (threads_request_response %s)', async (response) => {
    await updateConfig({ experimental: { threads_ack_stays: true, threads_request_response: response } })
    const since = ago(60)
    setHoldingAckRead(() => since)
    setHeldReadRecorded(() => since)
    for (const set of [setReplyIsCard, setReplyTag, setOneMatter]) { set(true); onTestFinished(() => set(false)) }
    const q = await store.fileThreadMessage(NODE, { text: 'How is the north bed?', via: 'chat', at: ago(30) })
    const id = q.thread.id, ended = ago(10), filed = new Date(Date.parse(ended) + 900).toISOString()
    const put = (over: Record<string, unknown>, said: 'update') => store.writeThreadsFor(NODE, (cur) => ({ file: { ...cur, threads: cur.threads.map((x) => (x.id === id ? { ...x, ...over, by: 'agent' as const } : x)) }, out: null }), { said: [{ thread: id, kind: said }] })
    // A turn's end: the line writes the card's words now, then the answer is filed under his message with the turn's own time.
    await put({ state: 'working', reply: LONG, replyAt: filed }, 'update')
    await store.setThreadAnswers(NODE, new Map([[q.message.id, { text: LONG, at: ended, part: true, interim: true }]]))
    const box = { id: q.message.id, at: (await read(id)).messages[0]!.answer!.at }
    expect(requestsOf(await read(id))[0]).toMatchObject({ status: 'fyi', replies: [{ kind: 'update', at: filed }] })
    expect(box.at).toBe(ended)
    await store.patchThread(NODE, id, { ack_answers: [box] }, 'human')
    expect(requestsOf(await read(id))[0]!.replies.map((r) => r.acted?.how ?? null)).toEqual(['ack'])
    await put({ reply: NEWS, replyAt: ago(-1) }, 'update')
    expect(requestsOf(await read(id))[0]!.replies.map((r) => [r.text, r.acted?.how ?? null])).toEqual([[LONG, 'ack'], [NEWS, null]])
  })

  describe('his Acknowledge on a card whose decision came with words (2026-12-25)', () => {
    const WORDS = 'The pear trees are pruned and tied to the new wires.'
    const waits = async (options = ['Bark', 'Straw']) => {
      const q = await store.fileThreadMessage(NODE, { text: 'How are the pears?', via: 'chat', at: ago(30) })
      const asks = { state: 'needs' as const, needsAt: ago(20), ask: 'Bark or straw?', askId: 'ak-0000000071', ...(options.length ? { options: options.map((label) => ({ label })) } : {}), reply: 'Two ways to feed them are open now.', replyAt: ago(20), by: 'agent' as const }
      await store.writeThreadsFor(NODE, (cur) => ({ file: { ...cur, threads: cur.threads.map((x) => (x.id === q.thread.id ? { ...x, ...asks, messages: x.messages.map((m) => ({ ...m, answer: { text: WORDS, at: ago(20), part: true as const } })) } : x)) }, out: null }))
      const [r] = requestsOf(await read(q.thread.id))[0]!.replies
      expect([r!.kind, r!.from, r!.text.startsWith(WORDS), r!.acted]).toEqual(['ask', 'answer', true, undefined])
      return { id: q.thread.id, box: { id: q.message.id, at: (await read(q.thread.id)).messages[0]!.answer!.at }, reply: { req: 1, name: r!.name } }
    }
    const goesOn = (id: string) => store.writeThreadsFor(NODE, (cur) => ({ file: { ...cur, threads: cur.threads.map((x) => (x.id === id ? { ...x, closed: undefined, state: 'working' as const, ask: undefined, askId: undefined, options: undefined, needsAt: undefined, by: 'agent' as const } : x)) }, out: null }))
    const first = async (id: string) => { const t = await read(id), r = requestsOf(t)[0]!; return [r.status, r.replies[0]!.kind, r.replies[0]!.acted?.how] }

    it('of the whole card: all on it is read, the words of the question too', async () => {
      const { id } = await waits()
      await store.patchThread(NODE, id, { close: 'acked' }, 'human')
      expect((await first(id))[2]).toBeTruthy()
      await goesOn(id)
      expect((await first(id))[2]).toBeTruthy()
      expect(requestsOf(await read(id))[0]!.status).not.toBe('fyi')
    })
    it.each([['its box', (x: Raw) => ({ ack_answers: [x.box] })], ['its name', (x: Raw) => ({ ack_replies: [x.reply] })]])('of the words by %s: the decision waits on, and once it is over they are read still', async (_name, press) => {
      const x = await waits()
      await store.patchThread(NODE, x.id, press(x) as never, 'human')
      expect(await first(x.id)).toEqual(['needs', 'ask', 'ack'])
      await goesOn(x.id)
      expect((await first(x.id))[2]).toBe('ack')
      expect(requestsOf(await read(x.id))[0]!.status).not.toBe('fyi')
    })
    it('its Undo gives the words back to read once the question is over', async () => {
      const x = await waits(), pressed = await store.patchThread(NODE, x.id, { ack_answers: [x.box] } as never, 'human'), rec = pressed.ackUndo!.at(-1)!
      await store.patchThread(NODE, x.id, { unack: { at: rec.at, boxes: rec.boxes } }, 'human')
      expect(await first(x.id)).toEqual(['needs', 'ask', undefined])
      await goesOn(x.id)
      expect(await first(x.id)).toEqual(['fyi', 'answer', undefined])
    })
    it('his choice after it is his answer', async () => {
      const x = await waits()
      await store.patchThread(NODE, x.id, { ack_answers: [x.box] } as never, 'human')
      await store.fileThreadMessage(NODE, { text: 'Bark', via: 'chat', at: ago(0), threadId: x.id, answers: { ask_id: 'ak-0000000071' } } as never)
      expect((await first(x.id)).slice(1)).toEqual(['ask', 'choice'])
    })
    it('with no press of his, the words are his to read once the question is over', async () => {
      const x = await waits()
      await goesOn(x.id)
      expect(await first(x.id)).toEqual(['fyi', 'answer', undefined])
    })
    it('a session\'s press never reads a question put in words alone', async () => {
      const x = await waits([])
      await store.patchThread(NODE, x.id, { ack_answers: [x.box] } as never, 'agent').catch(() => undefined)
      expect(await first(x.id)).toEqual(['needs', 'ask', undefined])
    })
  })

  it('a session marks only what the old rules let it read: his holding words are told he_has_it, never marked', async () => {
    setHoldingAckRead(() => '2020-01-01T00:00:00.000Z')
    setHeldReadRecorded(() => '2020-01-01T00:00:00.000Z')
    const q1 = await store.fileThreadMessage(NODE, { text: 'Which bed for the tomatoes?', via: 'chat', at: ago(30) })
    await store.setThreadAnswers(NODE, new Map([[q1.message.id, { text: LONG, at: ago(29), interim: true, part: true, handedTo: [] } as never]]))
    const q2 = await store.fileThreadMessage(NODE, { text: 'And the beans?', via: 'chat', at: ago(20), threadId: q1.thread.id })
    await store.setThreadAnswers(NODE, new Map([[q2.message.id, { text: 'Beside them, on the same canes.', at: ago(19) }]]))
    // He wrote to the node since (on another thread): a session may acknowledge on his word.
    // After the replies were filed, which is now, whatever time they were said at: what was filed after his word he cannot have seen.
    await store.fileThreadMessage(NODE, { text: 'Ok, I will buy the canes on Saturday.', via: 'chat', at: ago(-10) })
    const t = await read(q1.thread.id)
    let told: AckSkipped = []
    await store.patchThread(NODE, t.id, { ack_replies: [{ req: 1, name: 'A1' }, { req: 2, name: 'B1' }] }, 'agent', undefined, { told: (s) => { told = s } })
    const now = await read(t.id)
    expect(requestsOf(now).map((r) => [r.no, r.replies[0]!.acted?.how ?? null])).toEqual([[1, null], [2, 'ack']])
    expect(now.messages[0]!.readAt).toBeUndefined()
    expect(told).toEqual([{ id: '#1 A1', code: 'he_has_it' }])
    // Naming only them: refused, nothing written.
    await expect(store.patchThread(NODE, t.id, { ack_replies: [{ req: 1, name: 'A1' }] }, 'agent')).rejects.toMatchObject({ code: 'he_has_it', status: 409 })
    expect(requestsOf(await read(t.id))[0]!.replies[0]!.acted).toBeUndefined()
    // His own press reads them.
    await store.patchThread(NODE, t.id, { ack_replies: [{ req: 1, name: 'A1' }] }, 'human')
    expect(requestsOf(await read(t.id))[0]!.replies[0]!.acted?.how).toBe('ack')
  })

  it.each([
    ['its ack_answers alone', (t: OrgThread) => ({ ack_answers: [{ id: t.messages[0]!.id, at: t.messages[0]!.answer!.at }] })],
    ['ack_replies', () => ({ ack_replies: [{ req: 1, name: 'A1' }] })],
  ])('a session\'s Acknowledge (%s) marks both layers by one rule (round 3, N6)', async (_way, patch) => {
    const t = await twoAnswered()
    // He wrote to the node since (on another thread): a session may acknowledge on his word.
    // After the replies were filed, which is now, whatever time they were said at: what was filed after his word he cannot have seen.
    await store.fileThreadMessage(NODE, { text: 'Ok, I will move the bin on Saturday.', via: 'chat', at: ago(-10) })
    await store.patchThread(NODE, t.id, patch(t) as never, 'agent')
    const now = await read(t.id)
    expect(now.messages[0]!.readAt, 'the old read mark').toBeTruthy()
    expect(now.messages[1]!.readAt).toBeUndefined()
    expect(requestsOf(now).map((r) => [r.no, r.replies[0]!.acted?.how ?? null])).toEqual([[1, 'ack'], [2, null]])
  })

  it('his stale or wrong name is told, never a silent 200; none matched is refused; a double click is quiet', async () => {
    const t = await twoAnswered()
    let told: AckSkipped = []
    const door = { told: (s: AckSkipped) => { told = s } }
    await store.patchThread(NODE, t.id, { ack_replies: [{ req: 1, name: 'A1' }, { req: 1, name: 'A9' }, { req: 2, node: 'node-other', name: 'B1' }] }, 'human', undefined, door)
    expect(told).toEqual([{ id: '#1 A9', code: 'no_message' }, { id: 'node-other#2 B1', code: 'no_message' }])
    expect(requestsOf(await read(t.id)).map((r) => r.status)).toEqual(['done', 'fyi'])
    // Nothing any request holds: refused, nothing written.
    const before = await read(t.id)
    await expect(store.patchThread(NODE, t.id, { ack_replies: [{ req: 7, name: 'A1' }] }, 'human')).rejects.toMatchObject({ code: 'no_message', status: 409 })
    expect((await read(t.id)).updatedAt).toBe(before.updatedAt)
    // The second press of a double click: a quiet 200, nothing told.
    told = []
    await store.patchThread(NODE, t.id, { ack_replies: [{ req: 1, name: 'A1' }] }, 'human', undefined, door)
    expect(told).toEqual([])
  })
})
