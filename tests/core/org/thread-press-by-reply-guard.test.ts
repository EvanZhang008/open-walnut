/**
 * What the status says and what a press may do are one thing (src/core/org/thread-press-replies.ts pressedReplies).
 * 2026-12-25, live: a message with an answer read long ago and a newer unread reply under it said Needs you to read, and
 * a session's Acknowledge of it on the user's word was refused as read already. Walks every kind of unread reply a card
 * keeps, times every name its box can be pressed by (the boxes the status rule draws it in, its id, its name), times
 * every writer and field, on both stores: a reply said unread is never refused, and is read once the press is taken.
 * Then what bounds a press. A temp home; made-up garden data.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-press-by-reply'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import * as store from '../../../src/core/org/threads-store.js'
import type { OrgThread, ThreadPatch } from '../../../src/core/org/threads-model.js'
import { parseAckAnswers } from '../../../src/core/org/thread-answer-ack.js'
import { setHeldReadRecorded, setHoldingAckRead } from '../../../src/core/org/thread-answer-facts.js'
import { REPLY_KINDS } from '../../../src/core/org/thread-requests.js'
import { statusItemsOf, type Status5Thread } from '../../../src/core/org/thread-status5.js'

const T0 = Date.now() - 10 * 3_600_000
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const ID = 'th-0000000000a1'
const Q = 'tm-0000000000b1', Q2 = 'tm-0000000000b2', WORD = 'tm-0000000000b9'
const HIS = 'I read what you said about the bench, mark it read'
const SAID = 'The bench is oiled and stands by the pond.', FIRST = 'The bench needs two coats of oil.'

type Row = Record<string, unknown>
const rp = (n: number, min: number, more: Row = {}): Row => ({ id: `rp-00000000000${n}`, name: `A${n}`, at: at(min), filedAt: at(min), kind: 'answer', from: 'answer', text: SAID, placed: true, ...more })
const readRp = (n: number, min: number, more: Row = {}) => rp(n, min, { text: FIRST, acted: { at: at(min + 1), how: 'ack' }, ...more })
const his = (id: string, req: number, min: number, replies: Row[], more: Row = {}): Row => ({ id, req, round: 'A', via: 'chat', at: at(min), text: 'How is the bench?', replies, ...more })
const thread = (messages: Row[], more: Row = {}): OrgThread => ({ id: ID, title: 'The bench', state: 'answered', tno: 1, by: 'human', createdAt: at(0), updatedAt: at(30), messages, ...more }) as never

/** Every place an unread reply can stand; `u` is the one unread. */
const KINDS: Record<string, () => OrgThread> = {
  'a summary behind an answer read already': () => thread([his(Q, 1, 1, [readRp(1, 5), rp(2, 20, { from: 'summary' })], { answer: { text: FIRST, at: at(5) }, readAt: at(6) })], { reply: SAID, replyAt: at(20) }),
  'a summary a newer one took the place of': () => thread([his(Q, 1, 1, [readRp(1, 5), rp(2, 20, { from: 'summary' }), readRp(3, 25, { from: 'summary', text: 'The pond is full.' })], { answer: { text: FIRST, at: at(5) }, readAt: at(6) })], { reply: 'The pond is full.', replyAt: at(25), entriesRead: { description: at(25) } }),
  'the answer of the message, unread by both records': () => thread([his(Q, 1, 1, [rp(1, 5)], { answer: { text: SAID, at: at(5) } })]),
  'the answer of the message, read by the old mark only': () => thread([his(Q, 1, 1, [rp(1, 5)], { answer: { text: SAID, at: at(5) }, readAt: at(6) })]),
  'a later answer than the one the message keeps': () => thread([his(Q, 1, 1, [readRp(1, 5), rp(2, 20)], { answer: { text: FIRST, at: at(5) }, readAt: at(6) })]),
  'an update': () => thread([his(Q, 1, 1, [readRp(1, 5), rp(2, 20, { kind: 'update', from: 'summary' })], { answer: { text: FIRST, at: at(5) }, readAt: at(6) })]),
  'an answer that came by a card line: the message keeps none': () => thread([his(Q, 1, 1, [rp(1, 5, { from: 'summary' })])]),
  'an answer that came by a card line, and the message keeps it': () => thread([his(Q, 1, 1, [rp(1, 5, { from: 'summary' })], { answer: { text: SAID, at: at(5) } })]),
  'one marked unread again': () => thread([his(Q, 1, 1, [rp(1, 5, { unread: { at: at(8), by: 'human' } })], { answer: { text: SAID, at: at(5) }, readAt: at(6) })]),
  'the first post, unread': () => thread([], { by: 'task:node', opener: { id: 'rp-0000000000f1', text: SAID, at: at(2), by: 'task:node', req: 1, round: 'A', replies: [rp(1, 2, { from: 'opener' })] } }),
  'the first post, read by the old mark only': () => thread([], { by: 'task:node', entriesRead: { opener: at(2) }, opener: { id: 'rp-0000000000f1', text: SAID, at: at(2), by: 'task:node', req: 1, round: 'A', replies: [rp(1, 2, { from: 'opener' })] } }),
  'a reply under the first post': () => thread([], { by: 'task:node', entriesRead: { opener: at(2) }, opener: { id: 'rp-0000000000f1', text: FIRST, at: at(2), by: 'task:node', req: 1, round: 'A', replies: [readRp(1, 2, { from: 'opener' }), rp(2, 20, { from: 'summary' })] } }),
  'one a merge or a move brought, numbered by another node': () => thread([his(Q, 7, 1, [readRp(1, 5), rp(2, 20, { from: 'summary' })], { reqNode: 'node-other', arrivedAt: at(22), answer: { text: FIRST, at: at(5) }, readAt: at(6) })]),
  'one reply for two questions of his': () => thread([
    his(Q, 1, 1, [readRp(1, 5)], { answer: { text: FIRST, at: at(5) }, readAt: at(6) }),
    his(Q2, 2, 10, [rp(1, 20, { name: 'B1', id: 'rp-000000000007', for: [1] })], { round: 'B', answer: { text: SAID, at: at(20) }, readAt: at(21) }),
  ]),
}

let NODE = 'node-press'
let n = 0
const now = async () => (await store.readThreads(NODE)).threads.find((t) => t.id === ID)!
/** Stored as it is: no write of it numbers or files anything more. */
const put = (t: OrgThread) => store.rewriteThreads(NODE, () => ({ file: { version: 1, taskId: NODE, threads: [t] }, ids: new Set([t.id]) }))
const unreadOf = (t: OrgThread) => statusItemsOf(t as unknown as Status5Thread).filter((x) => x.reply && x.item.author === 'node' && !x.item.decision && !x.item.acted)
/** His message asking for it, after everything said: in the chat, or (`card`) typed on this card, which had drawn all of it. */
const asked = (t: OrgThread, min = 60, card = false): OrgThread => ({ ...t, messages: [...t.messages, { id: WORD, req: 9, round: 'C', via: card ? 'follow-up' : 'chat', at: at(min), text: HIS } as never] })

/** Who presses, and the patch their press of `id`, seen at `seenAt`, is. */
const PRESSES: Record<string, { by: string; patch: (id: string, seenAt: string) => ThreadPatch; /** What he wrote on the card since is a receipt for an answer to him; the node's own first post or summary asks for his words. */ answersOnly?: true; /** Chat words the session does not name are none. */ never?: true }> = {
  'him, his box on the web': { by: 'human', patch: (id, a) => ({ ack_answers: parseAckAnswers([{ id, at: a }])!, ack_skip_stale: true }) },
  'him, an older phone app': { by: 'human', patch: (id, a) => ({ ack_answers: parseAckAnswers([{ id, at: a }])! }) },
  'him, the one answer field': { by: 'human', patch: (id, a) => ({ ack_answer: id, ack_answer_at: a }) },
  'a session quoting him': { by: 'node-press-session', patch: (id) => ({ ack_answer: id, user_words: HIS }) },
  'a session after he wrote on the card': { by: 'node-press-session', patch: (id) => ({ ack_answer: id }), answersOnly: true },
  'a session after chat words it does not name': { by: 'node-press-session', patch: (id) => ({ ack_answer: id }), never: true },
}

afterAll(async () => {
  _resetThreadsBackendForTesting(undefined)
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe.each([['the JSON files', false], ['the database', true]] as const)('a press is judged by the replies in its box, on %s', (_, db) => {
  beforeEach(async () => {
    NODE = `node-press-${++n}`
    closeThreadsDb()
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
    await fsp.mkdir(WALNUT_HOME, { recursive: true })
    _resetThreadsBackendForTesting(db)
  })

  it.each(Object.keys(KINDS))('%s: every name of its box reads it, whoever presses', async (kind) => {
    const wrong: string[] = []
    let walked = 0
    for (const [who, press] of Object.entries(PRESSES)) {
      const card = !!press.answersOnly
      await put(asked(KINDS[kind]!(), 60, card))
      const [u, ...more] = unreadOf(await now())
      expect(more, 'one unread reply in each made-up thread').toEqual([])
      const { r, req, node } = u!.reply!
      const answersHim = r.from === 'answer' || (await now()).messages.some((m) => m.answer?.at === r.at)
      const names = new Set([...(u!.boxes ?? []), r.id!, `${node ? `${node}` : ''}#${req} ${r.name}`, ...(r.from === 'summary' ? ['description'] : [])])
      for (const name of names) {
        await put(asked(KINDS[kind]!(), 60, card))
        walked++
        const refused = await store.patchThread(NODE, ID, press.patch(name, r.at), press.by as never).then(() => null, (e: { code?: string }) => e.code ?? String(e))
        const left = unreadOf(await now()).length
        if (press.never || (press.answersOnly && !answersHim) ? refused !== 'not_reacted' || !left : refused || left) wrong.push(`${who}, by ${name}: ${refused ? `refused ${refused}` : 'taken, and still unread'}`)
      }
      // By name in the field of its own.
      await put(asked(KINDS[kind]!(), 60, card))
      const named = await store.patchThread(NODE, ID, { ack_replies: [{ req: req!, ...(node ? { node } : {}), name: r.name }], ...(press.by === 'human' ? {} : { user_words: HIS }) }, press.by as never).then(() => null, (e: { code?: string }) => e.code ?? String(e))
      if (named || unreadOf(await now()).length) wrong.push(`${who}, by ack_replies: ${named ?? 'taken, and still unread'}`)
    }
    expect(walked).toBeGreaterThanOrEqual(Object.keys(PRESSES).length * 3)
    expect(wrong).toEqual([])
  }, 60_000)

  it('already_read is said only when nothing in the box is unread', async () => {
    const all = () => asked(thread([his(Q, 1, 1, [readRp(1, 5), readRp(2, 20, { from: 'summary' })], { answer: { text: FIRST, at: at(5) }, readAt: at(6) })]))
    for (const id of [Q, 'rp-000000000002', '#1 A2']) for (const who of ['him, an older phone app', 'a session quoting him']) {
      await put(all())
      await expect(store.patchThread(NODE, ID, PRESSES[who]!.patch(id, at(20)), PRESSES[who]!.by as never), `${who} ${id}`).rejects.toMatchObject({ code: 'already_read' })
    }
  })

  it('his press on what is read already is taken where it always was: an answered card with nothing left closes, his own first post writes nothing', async () => {
    const done = () => thread([his(Q, 1, 1, [readRp(1, 5)], { answer: { text: FIRST, at: at(5) }, readAt: at(6) })])
    const own = () => thread([], { state: 'working', opener: { text: 'Please oil the bench.', at: at(2), from: 'node', by: 'human' } })
    for (const who of ['him, his box on the web', 'him, an older phone app', 'him, the one answer field']) {
      await put(done())
      await store.patchThread(NODE, ID, PRESSES[who]!.patch(Q, at(5)), 'human')
      expect((await now()).closed, who).toBeTruthy()
      if (who === 'him, the one answer field') continue // it names a message alone
      await put(own())
      const before = await now()
      await store.patchThread(NODE, ID, PRESSES[who]!.patch('opener', at(2)), 'human')
      expect(await now(), who).toEqual(before)
    }
  })

  it('a reply said after what he saw is not read, and the press says so', async () => {
    const make = KINDS['a summary behind an answer read already']!
    for (const id of [Q, 'rp-000000000002', '#1 A2', 'description']) {
      await put(make())
      await expect(store.patchThread(NODE, ID, PRESSES['him, an older phone app']!.patch(id, at(5)), 'human'), id).rejects.toMatchObject({ code: 'thread_changed' })
      const skipped: unknown[] = []
      await store.patchThread(NODE, ID, PRESSES['him, his box on the web']!.patch(id, at(5)), 'human', undefined, { told: (s) => skipped.push(...s) })
      expect(skipped, id).toEqual([{ id, code: 'thread_changed' }])
      expect(unreadOf(await now())).toHaveLength(1)
    }
  })

  it('a session reads nothing without his word: he wrote nothing since the reply', async () => {
    const late = () => asked(thread([his(Q, 1, 1, [readRp(1, 5), rp(2, 90, { from: 'summary' })], { answer: { text: FIRST, at: at(5) }, readAt: at(6) })]), 60)
    for (const patch of [{ ack_answer: Q }, { ack_answer: 'rp-000000000002' }, { ack_answer: 'description' }, { ack_replies: [{ req: 1, name: 'A2' }] }]) {
      await put(late())
      await expect(store.patchThread(NODE, ID, patch, 'node-press-session'), JSON.stringify(patch)).rejects.toMatchObject({ code: 'not_reacted' })
      expect(unreadOf(await now())).toHaveLength(1)
    }
  })

  it('holding words are his own to read, however they came: a session is told so, and the state it writes beside them is written', async () => {
    setHoldingAckRead(() => '2020-01-01T00:00:00.000Z')
    setHeldReadRecorded(() => '2020-01-01T00:00:00.000Z')
    try {
      const held = (from: string, told: Row) => thread([his(Q, 1, 1, [rp(1, 5, { kind: 'update', from, ...told })], { answer: { text: SAID, at: at(5), interim: true, news: true } })])
      for (const make of [() => held('answer', {}), () => held('summary', {}), () => held('summary', { told: true, acted: { at: at(5), how: 'told' } }),
        // The two writes of one turn's end: the reply keeps the first one's time, the message the second's.
        () => held('summary', { kind: 'answer', at: at(4.99) })]) for (const words of [{}, { user_words: HIS }]) for (const wrote of [true, false]) {
        await put(wrote ? asked(make()) : make())
        await expect(store.patchThread(NODE, ID, { ack_answers: [{ id: Q, at: at(5) }], ...words }, 'node-press-session')).rejects.toMatchObject({ code: 'he_has_it' })
        const skipped: unknown[] = []
        await store.patchThread(NODE, ID, { state: 'working', ack_answers: [{ id: Q, at: at(5) }], ...words }, 'node-press-session', undefined, { told: (x) => skipped.push(...x) })
        const t = await now()
        expect(skipped).toEqual([{ id: Q, code: 'he_has_it' }])
        expect(t.state).toBe('working')
        expect(t.messages[0]!.readAt).toBeUndefined()
        expect(t.messages[0]!.replies![0]!.acted?.how).not.toBe('ack')
      }
    } finally { setHoldingAckRead(() => undefined); setHeldReadRecorded(() => undefined) }
  })

  it('a session reads no update without his quoted words for standing at the time of an answer to him: the words are compared too', async () => {
    const NEWS = 'The pond pump is ordered.'
    const twoOfOneTurn = () => asked(thread([
      his(Q, 1, 1, [readRp(1, 20)], { answer: { text: FIRST, at: at(20) }, readAt: at(21) }),
      his(Q2, 2, 10, [rp(1, 20, { name: 'B1', id: 'rp-000000000007', kind: 'update', from: 'summary', text: NEWS })], { round: 'B', text: 'And the pump?' }),
    ]))
    for (const id of [Q2, 'rp-000000000007', '#2 B1']) {
      await put(twoOfOneTurn())
      await expect(store.patchThread(NODE, ID, { ack_answer: id }, 'node-press-session'), id).rejects.toMatchObject({ code: 'not_reacted' })
      expect(unreadOf(await now()), id).toHaveLength(1)
      await store.patchThread(NODE, ID, { ack_answer: id, user_words: HIS }, 'node-press-session')
      expect(unreadOf(await now()), id).toHaveLength(0)
    }
  })

  it('his press that reads the last reply, a newer one under an answer read before, closes the card, by whatever name', async () => {
    for (const who of ['him, his box on the web', 'him, an older phone app', 'him, the one answer field']) for (const id of [Q, 'rp-000000000002', '#1 A2']) {
      await put(KINDS['a later answer than the one the message keeps']!())
      await store.patchThread(NODE, ID, PRESSES[who]!.patch(id, at(20)), 'human')
      expect((await now()).closed, `${who} ${id}`).toBeTruthy()
    }
  })

  it('one answer to two questions of his: a press on it by either name leaves older news under the other question unread, and the card open over it', async () => {
    const HOLD = 'I passed the bench to the shed task.'
    const both = () => thread([
      his(Q, 1, 1, [rp(1, 5, { kind: 'update', text: HOLD }), rp(2, 20)], { answer: { text: SAID, at: at(20) }, readAt: at(19) }),
      his(Q2, 2, 10, [rp(1, 20, { name: 'B1', id: 'rp-000000000007', from: 'summary' })], { round: 'B', text: 'And is it oiled?', answer: { text: SAID, at: at(20) } }),
    ])
    for (const who of ['him, his box on the web', 'him, an older phone app', 'him, the one answer field']) for (const id of [Q2, 'rp-000000000007', '#2 B1']) {
      await put(both())
      await store.patchThread(NODE, ID, PRESSES[who]!.patch(id, at(20)), 'human')
      expect(unreadOf(await now()).map((x) => x.reply!.r.name), `${who} ${id}`).toEqual(['A1'])
      expect((await now()).closed, `${who} ${id}`).toBeUndefined()
      await store.patchThread(NODE, ID, PRESSES[who]!.patch('rp-000000000001', at(5)), 'human')
      expect((await now()).closed, `${who} ${id}, then the news`).toBeTruthy()
    }
  })

  it('a session never reads a reply filed after his word, whatever time it was said at: he cannot have seen it', async () => {
    const late = () => asked(thread([his(Q, 1, 1, [readRp(1, 5), rp(2, 20, { filedAt: at(90) })], { answer: { text: FIRST, at: at(5) }, readAt: at(6) })]))
    const slot = () => asked(thread([his(Q, 1, 1, [rp(1, 5, { filedAt: at(90) })], { answer: { text: SAID, at: at(5), filedAt: at(90) } })]))
    for (const [make, name] of [[late, 'A2'], [slot, 'A1']] as const) for (const words of [{}, { user_words: HIS }]) for (const patch of [{ ack_answer: Q }, { ack_answer: `#1 ${name}` }, { ack_replies: [{ req: 1, name }] }]) {
      await put(make())
      await expect(store.patchThread(NODE, ID, { ...patch, ...words }, 'node-press-session'), JSON.stringify({ ...patch, ...words })).rejects.toMatchObject({ code: 'not_reacted' })
      expect(unreadOf(await now())).toHaveLength(1)
    }
  })

  it('a press on one box never reads another, nor closes the card over it, by whatever name', async () => {
    const GATE = 'The gate hangs straight again.'
    const two = () => thread([
      his(Q, 1, 1, [readRp(1, 5), rp(2, 20, { from: 'summary' })], { answer: { text: FIRST, at: at(5) }, readAt: at(6) }),
      his(Q2, 2, 10, [rp(1, 15, { name: 'B1', id: 'rp-000000000007', text: GATE })], { round: 'B', text: 'And the gate?', answer: { text: GATE, at: at(15) } }),
    ])
    for (const who of ['him, his box on the web', 'him, an older phone app', 'him, the one answer field']) for (const id of [Q2, 'rp-000000000007', '#2 B1']) {
      await put(two())
      await store.patchThread(NODE, ID, PRESSES[who]!.patch(id, at(15)), 'human')
      const t = await now()
      expect(t.closed, `${who} ${id}`).toBeUndefined()
      expect(unreadOf(t).map((x) => x.reply!.r.name), `${who} ${id}`).toEqual(['A2'])
    }
  })

  it('a decision with choices is settled by no press, by its box or by its name', async () => {
    const asks = () => asked(thread([his(Q, 1, 1, [readRp(1, 5), rp(2, 20, { from: 'summary' }), rp(3, 21, { kind: 'ask', from: 'ask', text: 'Which oil?', ask: 'Which oil?', options: ['Linseed', 'Tung'], askId: 'ask-1' })], { answer: { text: FIRST, at: at(5) }, readAt: at(6) })],
      { state: 'needs', ask: 'Which oil?', options: ['Linseed', 'Tung'], askId: 'ask-1', needsAt: at(21) }))
    const decides = async () => statusItemsOf((await now()) as unknown as Status5Thread).some((x) => x.item.decision)
    for (const [who, press] of Object.entries(PRESSES)) for (const id of [Q, 'rp-000000000003', '#1 A3']) {
      await put(asks())
      await store.patchThread(NODE, ID, press.patch(id, at(30)), press.by as never).catch(() => {})
      expect(await decides(), `${who} ${id}`).toBe(true)
      // The words beside it are read by the box, never by the decision's own name.
      expect(unreadOf(await now()).length, `${who} ${id}`).toBe(id === Q && !press.answersOnly && !press.never ? 0 : 1)
    }
  })
})

it('every kind and source of a reply the store keeps is walked above', () => {
  const walked = Object.values(KINDS).flatMap((make) => unreadOf(make()).map((u) => u.reply!.r))
  expect([...new Set(walked.map((r) => r.kind))].sort()).toEqual(REPLY_KINDS.filter((k) => k !== 'ask').sort())
  expect([...new Set(walked.map((r) => r.from))].sort()).toEqual(['answer', 'opener', 'summary'])
})
