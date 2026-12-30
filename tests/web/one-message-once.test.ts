/**
 * Each message is in one Request and shows once (2026-12-26, the user), in the List, the Tree and both ways of Time: his
 * Reply in a card is in that card's Request from the server's answer on, never a card of its own; words of the node that
 * name none of his messages are an item of their own, never under a question for coming after it. Threads are made by the
 * functions every write goes through and drawn by the page's own. The last test makes a few hundred at random and counts:
 * messages drawn = messages stored. Invented garden data.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { OrgThread, ThreadsFile } from '../../src/core/org/threads-model.js'
import { fileMessage, updateThread } from '../../src/core/org/threads-model.js'
import { withRequests } from '../../src/core/org/thread-requests-write.js'
import type { ThreadReply } from '../../src/core/org/thread-requests.js'
import { status5Of } from '../../src/core/org/thread-status5.js'
import { cardView } from '../../src/core/org/thread-view.js'
import { conversationsOf } from '../../web/src/components/org/conversation-status'
import { requestBoxes } from '../../web/src/components/org/request-one-answer'
import { requestHeads } from '../../web/src/components/org/request-runs'
import { everyBoxAck } from '../../web/src/components/org/thread-card-ack'
import { boxReplyRef } from '../../web/src/components/org/box-reply-ref'
import { boxesOfCard } from '../../web/src/components/org/thread-card-boxes-model'
import { messageRowsOf } from '../../web/src/components/org/thread-message-rows'
import { boxesIn, itemsOfThread, type Conversation } from '../../web/src/components/org/thread-time-model'
import { requestSwitches } from '../helpers/request-page'

type Shown = Parameters<typeof itemsOfThread>[0]
type Box = NonNullable<Conversation['b']>
type Stored = { id: string; text: string; re?: string; reactsTo?: unknown; replies?: ThreadReply[] }
const NODE = 'node-garden', NONE = new Set<string>(), T0 = Date.parse('2026-12-20T08:00:00.000Z')

/** One node's file with one thread, written minute by minute as the store writes it. */
class Thread {
  file: ThreadsFile = { version: 1, taskId: NODE, threads: [] }
  marks = { req: 1, thread: 1 }
  min = 0
  at = () => new Date(T0 + this.min * 60_000).toISOString()
  get raw(): OrgThread { return this.file.threads[0]! }
  get messages(): Stored[] { return this.raw.messages as unknown as Stored[] }
  get replies(): ThreadReply[] { return this.messages.flatMap((m) => m.replies ?? []) }
  put(next: ThreadsFile): void { const r = withRequests(this.file, next, { node: NODE, marks: this.marks, at: this.at() }); this.file = r.file; this.marks = r.marks }
  /** He writes: from the chat, or in box `b` of the card (its Reply). */
  his(text: string, b?: Box): void {
    this.min += 3
    const ref = b && boxReplyRef(this.page as never, b)
    this.put(fileMessage(this.file, { text, via: b || this.file.threads.length ? 'follow-up' : 'chat', at: this.at(), ...(this.file.threads.length ? { threadId: this.raw.id } : {}), ...(ref ? { re: ref.re, ...(ref.at ? { reAt: ref.at } : {}) } : {}) } as never).file)
  }
  /** Words of the node that name none of his messages, as a write keeps them: under his newest, with the mark that they answer none (ThreadReply.noAnswer). */
  update(text: string): void {
    this.min += 3
    const last = this.messages[this.messages.length - 1]!, n = this.replies.length + 1
    const kept = { id: `rp-0000000000${String(n).padStart(2, '0')}`, name: `U${n}`, at: this.at(), filedAt: this.at(), kind: 'answer', from: 'summary', placed: true, noAnswer: true, text }
    this.file = { ...this.file, threads: [{ ...this.raw, state: 'answered', reply: text, replyAt: this.at(), messages: this.messages.map((m) => (m === last ? { ...m, replies: [...(m.replies ?? []), kept] } : m)) } as never] }
  }
  /** A turn's own answer to his message `id`. */
  answer(id: string, text: string): void {
    this.min += 3
    this.put({ ...this.file, threads: [{ ...this.raw, state: 'answered', messages: this.raw.messages.map((m) => (m.id === id ? { ...m, answer: { text, at: this.at() } } : m)) } as OrgThread] })
  }
  /** He acknowledges the replies `ok` picks. */
  ack(ok: (r: ThreadReply) => boolean = () => true): void {
    this.min += 3
    const acted = { at: this.at(), how: 'ack' as const }
    this.file = { ...this.file, threads: [{ ...this.raw, messages: this.messages.map((m) => (m.replies ? { ...m, replies: m.replies.map((r) => (!r.acted && ok(r) ? { ...r, acted } : r)) } : m)) } as never] }
  }
  get page(): Shown { return { ...this.raw, status5: status5Of(this.raw as never, T0 + this.min * 60_000 + 1000) } as never }
  get items(): Conversation[] { return itemsOfThread(this.page, NONE, T0 + this.min * 60_000, { decision: (x) => ({ stored: x, decides: false }), everyAck: true, once: true, status: true }) }
  /** The one card's boxes: List, Tree and Time by thread. */
  get card(): Box[] {
    const t = this.page, b = requestBoxes(messageRowsOf(everyBoxAck(boxesOfCard(t as never, cardView(t as never, NONE, { reply: true }) as never, NONE, false, T0 + this.min * 60_000)), { title: this.raw.title }, false) as never, t, conversationsOf(t))
    return [...b.open, ...b.earlier]
  }
}
const hisOf = (bs: readonly Box[]) => bs.flatMap((b) => b.messages.map((m) => m.text))
const saidOf = (bs: readonly Box[]) => bs.flatMap((b) => [b.text, ...(b.more ?? []).map((r) => r.text)]).filter((x): x is string => !!x)
/** Each item: what he said in it, and what he was told. */
const seen = (t: Thread) => t.items.map((c) => [hisOf(boxesIn(c)), saidOf(boxesIn(c))])
const keys = (bs: readonly Box[]) => bs.filter((b) => b.ack).length
const withWords = (t: Thread, words: string): Box => t.items.flatMap(boxesIn).find((b) => [...hisOf([b]), ...saidOf([b])].includes(words))!

beforeAll(() => requestSwitches(true))
afterAll(() => requestSwitches(false))

const FLOWERS = 'Did the flowers freeze?', FROZE = 'None of them froze last night.', COVER = 'and who covered them up', YOU = 'You covered them, with the old blanket.'
const ALARM = 'Can the old alarm go off?', DOOR = 'The door has a bell of its own since May.', ROSES = 'and are the roses fine too', BELL = 'The bell rings in the kitchen and on your phone.'

/** A question the node's turn answered. */
const answered = (t: Thread, q: string, a: string): void => { t.his(q); t.answer(t.messages[t.messages.length - 1]!.id, a) }

describe('his Reply in a card', () => {
  it.each([['he had acknowledged its answer', true], ['its answer was his to read', false]])('is in that card\'s item, once, and so is its answer (%s)', (_, read) => {
    const t = new Thread()
    answered(t, FLOWERS, FROZE)
    if (read) t.ack()
    const before = t.items[0]!.id
    t.his(COVER, withWords(t, FROZE))
    expect(seen(t)).toEqual([[[FLOWERS, COVER], [FROZE]]])
    expect(t.items.map((c) => [c.id, c.read])).toEqual([[before, false]])
    t.answer(t.messages[1]!.id, YOU)
    expect(seen(t)).toEqual([[[FLOWERS, COVER], [FROZE, YOU]]])
    // The same item, his to read again, by one key more.
    expect(t.items.map((c) => [c.id, c.read, c.his])).toEqual([[before, false, false]])
    expect(t.items[0]!.b!.text).toBe(YOU)
  })

  it('stays in its Request when another was asked in between, and moves none of that one', () => {
    const t = new Thread()
    answered(t, FLOWERS, FROZE)
    answered(t, ALARM, DOOR)
    t.his(ROSES, withWords(t, FROZE))
    expect(seen(t).sort()).toEqual([[[ALARM], [DOOR]], [[FLOWERS, ROSES], [FROZE]]].sort())
  })
})

describe('words of the node that name none of his messages', () => {
  const told = (): Thread => {
    const t = new Thread()
    answered(t, FLOWERS, FROZE)
    answered(t, ALARM, DOOR)
    t.his(ROSES, withWords(t, FROZE))
    t.update(BELL)
    return t
  }

  it('are an item of their own, once, with one Acknowledge; no question has them, in Time or on the card', () => {
    const t = told()
    expect(seen(t).sort()).toEqual([[[], [BELL]], [[ALARM], [DOOR]], [[FLOWERS, ROSES], [FROZE]]].sort())
    expect(t.items.filter((c) => saidOf(boxesIn(c)).includes(BELL)).map((c) => [c.b!.kind, c.read, keys(boxesIn(c))])).toEqual([['update', false, 1]])
    expect(t.card.filter((b) => saidOf([b]).includes(BELL)).map((b) => [b.kind, b.messages.length, !!b.ack])).toEqual([['update', 0, true]])
  })

  it('stay as they are when more come: each an item with its own time, none lost or said twice, read or not', () => {
    const t = told(), first = t.items.find((c) => c.b!.text === BELL)!
    t.update('The bell has a new battery as well.')
    const own = t.items.filter((c) => c.b!.kind === 'update')
    expect(own.map((c) => c.b!.text).sort()).toEqual([BELL, 'The bell has a new battery as well.'].sort())
    expect(own.map((c) => keys(boxesIn(c)))).toEqual([1, 1])
    expect(own.find((c) => c.b!.text === BELL)).toMatchObject({ id: first.id, at: first.at })
    t.ack()
    expect(t.items.filter((c) => c.b!.kind === 'update').map((c) => [c.b!.text, c.read]).sort()).toEqual([[BELL, true], ['The bell has a new battery as well.', true]].sort())
  })

  it('answer his message once the turn\'s own answer to it says them', () => {
    const t = told()
    t.answer(t.messages[2]!.id, BELL)
    expect(t.replies.filter((r) => r.text === BELL).map((r) => r.noAnswer)).toEqual([undefined])
    expect(seen(t).sort()).toEqual([[[ALARM], [DOOR]], [[FLOWERS, ROSES], [FROZE, BELL]]].sort())
  })

  it('stay their own item when his message gets an answer of its own later', () => {
    const t = told()
    t.answer(t.messages[2]!.id, YOU)
    expect(t.replies.filter((r) => r.text === BELL).map((r) => [r.noAnswer, r.replaces])).toEqual([[true, undefined]])
    expect(t.replies.filter((r) => r.text === YOU).map((r) => [r.noAnswer, r.replaces])).toEqual([[undefined, undefined]])
    expect(seen(t).sort()).toEqual([[[], [BELL]], [[ALARM], [DOOR]], [[FLOWERS, ROSES], [FROZE, YOU]]].sort())
  })
})

/** The same numbers every run. */
function dice(seed: number): () => number { let s = seed; return () => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648 } }

it('what a thread with such words says of itself is worked out once: its card, its items and its count each ask (2026-12-26, 55 ms for 150)', () => {
  const t = new Thread()
  t.his('How deep is the bed?'); t.update('The lamp is on order.')
  const page = t.page
  expect(conversationsOf(page)!.of).not.toBe(page)
  expect(conversationsOf(page)!.of).toBe(conversationsOf(page)!.of)
  t.update('The lamp is here.')
  expect(conversationsOf(t.page)!.of, 'a thread with more on it is another').not.toBe(conversationsOf(page)!.of)
})
it('a few hundred threads made at random: each message is drawn once in every view, a Reply in the Request it was typed in, and nothing that asks him is out of sight', () => {
  const roll = dice(26), pick = <X,>(xs: readonly X[]): X => xs[Math.floor(roll() * xs.length)]!
  const wrong = new Map<string, unknown>()
  let threads = 0, his = 0, node = 0, loose = 0, typed = 0, asked = 0
  for (let i = 0; i < 400; i++) {
    const t = new Thread()
    let n = 0
    const say = () => `Bed ${i} note ${++n} is written down.`
    t.his(`Bed ${i} question ${++n}?`)
    for (let k = 2 + Math.floor(roll() * 9); k > 0; k--) {
      const x = roll()
      if (x < 0.2) t.his(`Bed ${i} question ${++n}?`)
      else if (x < 0.45) { t.his(`Bed ${i} reply ${++n}?`, pick(t.items.flatMap(boxesIn).filter((b) => b.messages.length))); typed++ }
      else if (x < 0.65) { const open = t.messages.filter((m) => !m.replies?.some((r) => !r.noAnswer)); if (open.length) t.answer(pick(open).id, say()) }
      else if (x < 0.88) t.update(say())
      else t.ack(() => roll() < 0.7)
    }
    threads++; his += t.messages.length; node += t.replies.length; loose += t.replies.filter((r) => r.noAnswer).length
    const items = t.items, views = { 'By conversation': items.flatMap(boxesIn), 'the card (List, Tree, By thread)': t.card }
    for (const [view, boxes] of Object.entries(views)) {
      const drawn = saidOf(boxes).join('\n')
      for (const m of t.messages) { const k = boxes.filter((b) => b.messages.some((y) => y.id === m.id)).length; if (k !== 1) wrong.set(`${view}: a message of his drawn ${k} times`, t.raw) }
      for (const r of t.replies) {
        const own = r.text.split('\n')[0]!, k = drawn.split(own).length - 1
        if (k !== 1) wrong.set(`${view}: ${r.noAnswer ? 'words that name none' : 'an answer'}${r.acted ? ', read,' : ''} drawn ${k} times`, t.raw)
        const on = boxes.find((b) => saidOf([b]).some((w) => w.includes(own)))
        if (r.noAnswer && on?.messages.length) wrong.set(`${view}: words that name none under a question`, t.raw)
        if (!r.acted && on && !on.ack && !on.readBy) wrong.set(`${view}: unread words with no Acknowledge`, t.raw)
      }
    }
    // The last sentence of a Request that the server lists as answered by nobody says so in both, and its item is not one he is done with.
    for (const m of t.messages) {
      const group = requestHeads(t.page).get(m.id)?.id
      if (!t.page.status5!.unanswered?.includes(m.id) || t.messages.some((x) => x.at > m.at && requestHeads(t.page).get(x.id)?.id === group)) continue
      asked++
      for (const [view, boxes] of Object.entries(views)) if (!boxes.some((b) => b.messages.some((x) => x.id === m.id) && b.kind === 'waiting' && b.waits !== false && !b.text)) wrong.set(`${view}: a question nobody answered does not say "No reply yet"`, t.raw)
      if (items.find((c) => boxesIn(c).some((b) => b.messages.some((x) => x.id === m.id)))!.read) wrong.set('an item with a question nobody answered counts as read', t.raw)
    }
    if (new Set(items.map((c) => c.id)).size !== items.length) wrong.set('two items of one name', t.raw)
    const heads = requestHeads(t.page)
    for (const c of items) if (new Set(boxesIn(c).flatMap((b) => b.messages.map((m) => heads.get(m.id)?.id))).size > 1) wrong.set('two Requests in one item', t.raw)
    const itemOf = (id: string) => items.find((c) => boxesIn(c).some((b) => b.messages.some((m) => m.id === id)))
    for (const m of t.messages) if (m.re && t.messages.some((x) => x.id === m.re) && itemOf(m.id) !== itemOf(m.re)) wrong.set('a Reply in another item than the message it was typed on', t.raw)
  }
  if (process.env.FUZZ_SAYS) process.stdout.write(`FUZZ ${JSON.stringify({ threads, his, node, loose, typed, asked, wrong: [...wrong.keys()] })}\n${JSON.stringify([...wrong.values()][0], null, 1)?.slice(0, 5000)}\n`)
  expect([...wrong.keys()]).toEqual([])
  expect(asked, 'sentences nobody answered').toBeGreaterThan(200)
  expect([threads, his > 1000, node > 800, loose > 300, typed > 300]).toEqual([400, true, true, true, true])
})
