/**
 * What he did on a card in the chat stands after a reload, whichever card of the thread it is (2026-12-26: a thread with three
 * unread cards, he acknowledged the second; the store held his act, and after a reload the card was bright again with its key).
 * The class, over the real store: every act of his on a reply, times every place of that reply among the thread's cards, times
 * every shape and state a thread takes. After the page is opened anew each card says what the server says of its own reply:
 * one he is through with is read, one still his has a key that names it alone, and his act on one changes no other.
 * The cards are the chat's own (chat-thread-card-model.ts partStandingOf, chat-thread-card-grey.ts). Made-up garden threads.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-chat-card-acts-after-reload'))

import { WALNUT_HOME } from '../../src/constants.js'
import { closeThreadsDb } from '../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../src/core/org/threads-backend.js'
import * as store from '../../src/core/org/threads-store.js'
import { prepareThreadCapture } from '../../src/core/org/thread-capture.js'
import { boxOfWire, boxWire } from '../../src/core/org/box-ref.js'
import { forgetBoxInput } from '../../src/core/org/box-input-switch.js'
import { updateConfig } from '../../src/core/config-manager.js'
import { status5Of } from '../../src/core/org/thread-status5.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { snoozeStampsOf, writeItemStamps } from '../../src/web/routes/thread-items-v1.js'
import { namingReplies } from '../../web/src/api/org-threads'
import { ackAnswersPatch } from '../../web/src/components/org/thread-card-ack'
import { REPLIED_WORD } from '../../web/src/components/org/stay-words'
import { cardGreyOf } from '../../web/src/components/sessions/chat-thread-card-grey'
import { replyTargetOf } from '../../web/src/components/sessions/chat-card-reply-model'
import { saidKeysOf } from '../../web/src/components/sessions/chat-card-stored-reply'
import { partStandingOf, pressNames, pressUndoOf, type PartStanding } from '../../web/src/components/sessions/chat-thread-card-model'
import { requestSwitches } from '../helpers/request-page.js'
import { SHAPES, ago, shapedThread } from '../helpers/request-shapes.js'

const NODE = 'node-chat-card-acts'
const NONE: ReadonlySet<string> = new Set()
type R = { id: string; name: string; text: string; at: string; req: number }
type Served = Parameters<typeof partStandingOf>[0]
const served = (t: OrgThread): Served => ({ ...t, status5: status5Of(t as never, Date.now()) }) as never
const statusOf = (t: OrgThread, id: string) => status5Of(t as never, Date.now()).messages[id]
/** The thread as a page opened anew reads it. */
const anew = async (id: string): Promise<OrgThread> => { closeThreadsDb(); return (await store.readThreads(NODE)).threads.find((t) => t.id === id)! }
/** The chat's card of the reply `r`: its row a second before its turn filed it, naming it by its id, as a real session ends. */
const cardOf = (t: OrgThread, r: { id: string; text: string; at: string }) => partStandingOf(served(t), NONE, Date.now(), { at: new Date(Date.parse(r.at) - 1000).toISOString(), streaming: false, turnAt: r.at, replies: [r.id] }, { closed: true }, true)
/** How the card is greyed with nothing of this page's own to go by; null: bright. */
const greyOf = (s: PartStanding, mark: { by: string; at: string; reply?: true } | null = null) => cardGreyOf(s.foot, { replied: s.how === 'replied', pressed: false, read: s.foot === 'read', acknowledged: s.how === 'acknowledged', mark, earlier: false, boxFiledAt: s.foot === 'ack' ? s.filedAt ?? null : null, noBox: !!s.noBox, word: s.word })

beforeAll(async () => {
  requestSwitches(true)
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  await updateConfig({ experimental: { threads_box_input: true, threads_reply_is_card: true, threads_reply_tag: true, threads_one_matter: true, threads_requests: true, threads_request_response: true, threads_card_boxes: true, threads_ack_stays: true } })
  forgetBoxInput()
})
afterAll(async () => {
  requestSwitches(false)
  forgetBoxInput()
  _resetThreadsBackendForTesting(undefined)
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

const patch = (id: string, p: object) => store.patchThread(NODE, id, p as never, 'human')
/** Each act of his on a reply, as the surface he does it on sends it; what the server and the card then say of that reply. */
const ACTS: Record<string, { does: (id: string, r: R, card: PartStanding) => Promise<unknown>; server: string; how?: PartStanding['how'] }> = {
  'acknowledges on its card in the chat': {
    does: (id, _r, card) => patch(id, namingReplies(ackAnswersPatch(pressNames({ ack: card.answer!.ack!, ...(card.answer!.also ? { also: card.answer!.also } : {}) })))),
    server: 'acknowledged', how: 'acknowledged',
  },
  'acknowledges on the Threads page': { does: (id, r) => patch(id, { ack_replies: [{ req: r.req, name: r.name, words: r.text }] }), server: 'acknowledged', how: 'acknowledged' },
  'replies on its card in the chat': {
    does: async (id, _r, card) => {
      const { box } = replyTargetOf(served(await anew(id)), NONE, Date.now(), card.answer?.box ?? null, card.answer?.replies ?? card.replies)
      const cap = await prepareThreadCapture({ task: { id: NODE, threads_on: true }, message: 'And how deep is it?', inChat: true, threadId: id, box: boxOfWire(boxWire(box!) as never)! })
      await cap!.commit({ told: false })
    },
    server: 'acknowledged', how: 'replied',
  },
  'snoozes on the Threads page': { does: (id, r) => writeItemStamps(NODE, snoozeStampsOf([{ id: r.id, for: '4h', words: r.text }], id, 'human', new Date().toISOString())), server: 'wait' },
}
const STATES = ['answered', 'working', 'closed'] as const
let made = 0

describe.each(Object.keys(ACTS))('he %s', (name) => {
  const act = ACTS[name]!
  // A closed card takes no Snooze.
  const states = STATES.filter((s) => s !== 'closed' || act.server !== 'wait')
  it.each(SHAPES.flatMap((s) => states.map((state) => [s.map((x) => x || '-').join(' '), state, s] as const)))('%s, %s: every card says after a reload what the server says of its reply', async (_n, state, shape) => {
    const count = shape.join('').length
    for (let i = 0; i < count; i++) {
      const id = `th-e${String(made += 1).padStart(11, '0')}`
      const of = shapedThread(id, shape, state === 'working' ? 'working' : 'answered')
      const thread = { ...of, ...(state === 'closed' ? { closed: { at: ago(1), by: 'walnut' } } : {}) }
      await store.writeThreadsFor(NODE, (cur) => ({ file: { ...cur, threads: [...cur.threads, thread as never] }, out: null }))
      const all: R[] = of.messages.flatMap((m) => m.replies.map((r) => ({ ...r, req: m.req }))), mine = all[i]!
      const before = await anew(id), was = all.map((r) => cardOf(before, r))
      if (statusOf(before, mine.id) !== 'read') continue
      await act.does(id, mine, was[i]!)
      const after = await anew(id)
      expect(statusOf(after, mine.id), `card ${i + 1}: his act is stored`).toBe(act.server)
      all.forEach((r, j) => {
        const why = `his act on card ${i + 1} of ${count}, card ${j + 1}`, s = cardOf(after, r)
        // His words read every message of the Request he typed in (request-replied.ts); every other act, the one it is on.
        const his = j === i || (act.how === 'replied' && r.req === mine.req && statusOf(before, r.id) === 'read')
        expect(statusOf(after, r.id), `${why}: no other reply is touched`).toBe(his ? act.server : statusOf(before, r.id))
        if (statusOf(after, r.id) === 'acknowledged') {
          expect(s, why).toMatchObject({ foot: 'read', how: his ? act.how : 'acknowledged' })
          expect(s.answer?.ack, `${why}: its key is not back`).toBeNull()
          expect(greyOf(s), `${why}: grey`).toMatchObject({ seat: 'foot', word: s.how === 'replied' ? REPLIED_WORD : undefined })
        } else {
          expect([s.foot, was[j]!.foot], `${why}: still his`).toEqual(['ack', 'ack'])
          expect(greyOf(s), `${why}: bright`).toBeNull()
          expect(namingReplies(ackAnswersPatch(pressNames({ ack: s.answer!.ack!, ...(s.answer!.also ? { also: s.answer!.also } : {}) }))), `${why}: its key names it alone`).toEqual({ ack_replies: [{ req: r.req, name: r.name, words: r.text }] })
        }
      })
    }
  }, 60_000)
})

describe('a card above the newest', () => {
  const at = (m: number) => ago(60 - m)
  const reply = (n: number, m: number, text: string, more: object = {}) => ({ id: `rp-0e000000000${n}`, name: `A${n}`, kind: 'answer', from: 'answer', at: at(m), filedAt: at(m), text, ...more })
  const thread = (replies: object[], over: object = {}) => ({ id: 'th-0e0000000001', title: 'Beds', state: 'answered', createdAt: at(0), updatedAt: at(9), messages: [{ id: 'tm-0e0000000001', at: at(0), text: 'And the beds?', via: 'chat', req: 1, round: 'A', answer: { text: (replies.at(-1) as { text: string }).text, at: (replies.at(-1) as { at: string }).at }, replies }], ...over }) as unknown as OrgThread
  const FIRST = 'Bed one is dug.', LAST = 'Bed two is dug as well.'

  it('his Undo of an Acknowledge there is still offered after a reload', () => {
    const acked = thread([reply(1, 5, FIRST, { acted: { at: at(59), how: 'ack' } }), reply(2, 8, LAST)], { ackUndo: [{ at: at(59), boxes: ['#1 A1'] }] })
    const s = cardOf(acked, { id: 'rp-0e0000000001', text: FIRST, at: at(5) })
    expect(pressUndoOf(undefined, s, served(acked), undefined, { by: 'human', at: at(59) }, Date.now())).toEqual({ at: at(59), boxes: ['#1 A1'] })
  })

  it('one whose question he answered with a choice is read, and one nobody answered is not called so', () => {
    const ask = (acted?: object) => cardOf(thread([reply(1, 5, FIRST, { kind: 'ask', from: 'ask', ask: FIRST, askId: 'ask-1', ...(acted ? { acted } : {}) }), reply(2, 8, LAST)]), { id: 'rp-0e0000000001', text: FIRST, at: at(5) })
    expect(ask({ at: at(6), how: 'choice' })).toMatchObject({ foot: 'read', how: 'replied' })
    // The thread asks it no more: over, as the server says, and no act of his.
    expect(ask()).toMatchObject({ foot: 'read', how: 'read' })
    expect(greyOf(ask())?.labelled).toBe(false)
  })

  it('one he marked read before a press there named its reply stays grey; a mark beside a box still open greys nothing', () => {
    const t = thread([reply(1, 5, FIRST), reply(2, 8, LAST)]), mark = { by: 'human', at: at(50) }
    expect(greyOf(cardOf(t, { id: 'rp-0e0000000001', text: FIRST, at: at(5) }), mark)).toMatchObject({ seat: 'foot', byMark: true })
    expect(greyOf(cardOf(t, { id: 'rp-0e0000000002', text: LAST, at: at(8) }), mark)).toBeNull()
  })

  it('one he acknowledged there and took back on the Threads page is bright again: the mark beside his press greys nothing', () => {
    const undone = thread([reply(1, 5, FIRST), reply(2, 8, LAST)]), mark = { by: 'human', at: at(50), reply: true as const }
    expect(greyOf(cardOf(undone, { id: 'rp-0e0000000001', text: FIRST, at: at(5) }), mark)).toBeNull()
    // While his press stands the thread's own record greys it, and one a newer card took the place of keeps the mark's grey.
    const read = thread([reply(1, 5, FIRST, { acted: { at: at(50), how: 'ack' } }), reply(2, 8, LAST)])
    expect(greyOf(cardOf(read, { id: 'rp-0e0000000001', text: FIRST, at: at(5) }), mark)).toMatchObject({ seat: 'foot', byMark: false })
  })

  it('the same words said twice, he read one: that card alone is read', () => {
    const t = thread([reply(1, 5, FIRST, { acted: { at: at(9), how: 'ack' } }), reply(2, 8, FIRST)])
    expect([5, 8].map((m, i) => cardOf(t, { id: `rp-0e000000000${i + 1}`, text: FIRST, at: at(m) }).foot)).toEqual(['read', 'ack'])
    // Two turns that say it within a minute are two messages: a press on one names that one.
    const soon = thread([reply(1, 5, FIRST, { write: 'msg-1' }), reply(2, 5.5, FIRST, { write: 'msg-2' })])
    const keys = [5, 5.5].map((m, i) => { const { answer } = cardOf(soon, { id: `rp-0e000000000${i + 1}`, text: FIRST, at: at(m) }); return pressNames({ ack: answer!.ack!, ...(answer!.also ? { also: answer!.also } : {}) }).map((k) => k.id) })
    expect(keys).toEqual([['#1 A1'], ['#1 A2']])
  })

  it('one part of a reply whose other part stands on a card below is read once that reply is, and names no reply', () => {
    const t = served(thread([reply(1, 5, `${FIRST}\n\n${LAST}`, { acted: { at: at(9), how: 'reply' } })]))
    const row = { at: new Date(Date.parse(at(5)) - 500).toISOString(), streaming: false, turnAt: at(5), replies: ['rp-0e0000000001'] }
    const s = partStandingOf(t, NONE, Date.now(), { ...row, at: new Date(Date.parse(at(5)) - 9000).toISOString(), below: saidKeysOf(t, row) }, { closed: true }, true)
    expect(s).toMatchObject({ foot: 'read', how: 'acknowledged' })
    expect(s.answer?.replies ?? s.replies).toBeUndefined()
  })
})
