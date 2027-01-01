/**
 * Every message of the node he has not read says so on the page and has a key that reads it, whatever the store knows it by:
 * a reply with an id, one written before replies had ids, one of a thread with no numbers at all (2026-12-26: an update the
 * agent had sent by itself showed its time alone, while the card and the dot counted it). Invented garden data.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { pressedReplies, withRepliesPressed } from '../../src/core/org/thread-press-replies'
import { status5Of, statusItemsOf } from '../../src/core/org/thread-status5'
import type { OrgThread } from '../../src/core/org/threads-model'
import { eachOf } from '../../web/src/components/org/request-each'
import { besideOwn, ownWords } from '../../web/src/components/org/request-more-answers'
import { requestPageBoxes, requestSwitches } from '../helpers/request-page'
import { named } from '../../src/core/org/which-message-name.js'

beforeEach(() => requestSwitches(true))
afterEach(() => requestSwitches(false))

const NOW = Date.parse('2026-12-26T12:00:00.000Z')
const at = (min: number) => new Date(NOW - min * 60_000).toISOString()
const POST = 'The seed order went out this morning, and it comes on Friday.'
const NEWS = 'The shop wrote back: the beans are sold out, so I took peas.'
const ANSWER = 'Six trays fit on the south shelf.'
const UPDATE = 'I measured the north shelf too: four more fit there.'
type Row = Record<string, unknown>
const r = (name: string, min: number, text: string, from: string, more: Row = {}) => ({ name, at: at(min), filedAt: at(min), kind: from === 'answer' ? 'answer' : 'update', text, from, ...more })
const acted = { acted: { how: 'ack', at: at(5) } }
const thread = (more: Row): OrgThread => named({ id: 'th-0d1c2d3e5f01', title: 'Spring seeds', titled: true, state: 'answered', createdAt: at(500), updatedAt: at(5), messages: [], ...more }) as never
const opener = (more: Row = {}) => ({ text: POST, at: at(400), from: 'node', ...more })
const asked = (more: Row = {}) => ({ id: 'tm-0d1c2d3e5f11', at: at(300), text: 'how many trays fit on the shelf?', via: 'chat', ...more })

/** The forms a stored thread has had: with ids, numbered before ids, and before numbers. */
const FORMS: Record<string, { thread: (ids: boolean) => OrgThread; ids: readonly boolean[] }> = {
  'the first post it sent by itself': { ids: [true, false], thread: (ids) => thread({ opener: opener({ req: 3, round: 'A', ...(ids ? { id: 'rp-0d1c2d3e5f21' } : {}), replies: [r('A1', 400, POST, 'opener')] }), latest: POST }) },
  'an update under its own first post': { ids: [true, false], thread: (ids) => thread({ opener: opener({ req: 3, round: 'A', ...(ids ? { id: 'rp-0d1c2d3e5f21' } : {}), replies: [r('A1', 400, POST, 'opener', acted), r('A2', 200, NEWS, 'summary', ids ? { id: 'rp-0d1c2d3e5f22' } : {})] }), latest: NEWS, reply: NEWS, replyAt: at(200) }) },
  'both of them': { ids: [true, false], thread: (ids) => thread({ opener: opener({ req: 3, round: 'A', ...(ids ? { id: 'rp-0d1c2d3e5f21' } : {}), replies: [r('A1', 400, POST, 'opener'), r('A2', 200, NEWS, 'summary', ids ? { id: 'rp-0d1c2d3e5f22' } : {})] }), latest: NEWS, reply: NEWS, replyAt: at(200) }) },
  'its first post before a question of his that is read': { ids: [true, false], thread: (ids) => thread({ opener: opener({ req: 3, round: 'A', ...(ids ? { id: 'rp-0d1c2d3e5f21' } : {}), replies: [r('A1', 400, POST, 'opener')] }), latest: ANSWER, messages: [asked({ req: 4, round: 'B', readAt: at(5), answer: { text: ANSWER, at: at(250) }, replies: [r('B1', 250, ANSWER, 'answer', { ...(ids ? { id: 'rp-0d1c2d3e5f23' } : {}), ...acted })] })] }) },
  'an answer to him': { ids: [true, false], thread: (ids) => thread({ latest: ANSWER, messages: [asked({ req: 4, round: 'A', answer: { text: ANSWER, at: at(250) }, replies: [r('A1', 250, ANSWER, 'answer', ids ? { id: 'rp-0d1c2d3e5f23' } : {})] })] }) },
  'an answer he read and an update after it': { ids: [true, false], thread: (ids) => thread({ latest: UPDATE, reply: UPDATE, replyAt: at(100), messages: [asked({ req: 4, round: 'A', readAt: at(200), answer: { text: ANSWER, at: at(250) }, replies: [r('A1', 250, ANSWER, 'answer', { ...(ids ? { id: 'rp-0d1c2d3e5f23' } : {}), ...acted }), r('A2', 100, UPDATE, 'summary', ids ? { id: 'rp-0d1c2d3e5f24' } : {})] })] }) },
  'a first post before numbers': { ids: [false], thread: () => thread({ opener: opener(), latest: POST }) },
  'a first post before numbers, its own summary': { ids: [false], thread: () => thread({ opener: opener(), latest: NEWS, reply: NEWS, replyAt: at(200) }) },
  'an answer before numbers': { ids: [false], thread: () => thread({ latest: ANSWER, messages: [asked({ answer: { text: ANSWER, at: at(250) } })] }) },
}

function drawn(raw: OrgThread) {
  const { t, boxes } = requestPageBoxes(raw)
  return [...boxes.open, ...boxes.earlier].flatMap((b) => { const { before, after } = besideOwn(b as never); return [...before, ownWords(b as never), ...after].filter((p) => p.text?.trim()).map((p) => ({ b, p, each: eachOf(t as never, b, p) })) })
}

describe('a message of the node he has not read', () => {
  for (const [form, { thread: make, ids }] of Object.entries(FORMS)) for (const withIds of ids) it(`${form}${ids.length > 1 ? (withIds ? ', with an id' : ', from before ids') : ''}: says so, and has a key that reads it`, () => {
    const raw = make(withIds)
    const unread = statusItemsOf(raw as never).filter((x) => x.item.author === 'node' && !x.item.acted).map((x) => x.reply?.r.text ?? raw.reply)
    expect(unread.length).toBeGreaterThan(0)
    expect(status5Of(raw as never, NOW).thread).toBe('read')
    const all = drawn(raw)
    expect(all.filter((x) => x.each.status === 'read').map((x) => x.p.text).sort()).toEqual([...unread].sort())
    for (const x of all) expect(x.each.acks.length > 0, `${x.p.text}: ${x.each.status}`).toBe(x.each.status === 'read')
    // Its key reads it in the store, and that one alone.
    for (const x of all.filter((y) => y.each.status === 'read')) {
      const pressed = pressedReplies(raw as never, x.each.acks)
      expect(pressed.refused ?? []).toEqual([])
      const now = withRepliesPressed(raw as never, pressed.replies, at(0)) as OrgThread
      if (pressed.replies.length) expect(drawn(now).filter((y) => y.each.status === 'read').map((y) => y.p.text).sort()).toEqual(unread.filter((y) => y !== x.p.text).sort())
    }
  })
})
