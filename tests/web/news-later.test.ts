/**
 * An answer that comes while he has a lighter card in sight waits behind "1 new" (web/src/components/org/news-later.ts;
 * threads_light_card): the card draws the thread as it was but for his own part, nothing of it is lost, and nothing drawn asks
 * him what the thread asks no more. Pure; made-up garden data.
 */
import { describe, expect, it } from 'vitest'
import type { OrgThread } from '../../web/src/api/org-threads'
import { drawnOf, knownOf, newsWords, readOn, showWaits, waitsUnread } from '../../web/src/components/org/news-later'
import { readShown } from '../../web/src/components/org/top-stays'
import { asksOn } from '../../web/src/components/org/thread-light-count'
import { heldOn } from '../../src/core/org/held-ask-view'
import { cardView } from '../../src/core/org/thread-view'
import { named } from '../../src/core/org/which-message-name'

const T0 = Date.parse('2026-12-01T10:00:00.000Z'), at = (min: number) => new Date(T0 + min * 60_000).toISOString()
type Row = Record<string, unknown>
const reply = (n: number, text: string, more: Row = {}): Row => ({ id: `rp-0000000000a${n}`, name: `A${n}`, at: at(n), filedAt: at(n), kind: 'answer', text, from: 'answer', placed: true, ...more })
const his = (n: number, replies: Row[], more: Row = {}): Row => ({ id: `tm-0000000000b${n}`, at: at(n * 10 - 10), text: `Ask ${n}`, asks: `Ask ${n}`, via: 'chat', readsNothing: true, req: n, round: 'A', replies, ...more })
/** As the server sends it: its words naming the messages they are. */
const thread = (messages: Row[], more: Row = {}): OrgThread => named({ id: 'th-0000000000c1', title: 'Garden gate', state: 'answered', createdAt: at(0), updatedAt: at(1), messages, ...more }) as unknown as OrgThread
const IN_SIGHT = () => true, OUT_OF_SIGHT = () => false
const texts = (t: OrgThread) => t.messages.flatMap((m) => ((m as unknown as { replies?: Array<{ text: string }> }).replies ?? []).map((r) => r.text))
const NOW = T0 + 3_600_000
const drawn = (had: ReturnType<typeof knownOf>) => drawnOf(had, NOW)

const FIRST = thread([his(1, [reply(1, 'The hinge is on.')])], { reply: 'The hinge is on.', replyAt: at(1), latest: 'Hinge on', latest_at: at(1) })
const SECOND = thread([his(1, [reply(1, 'The hinge is on.'), reply(2, 'It holds in the wind.')])], { reply: 'It holds in the wind.', replyAt: at(2), latest: 'Holds', latest_at: at(2) })

describe('an answer that comes', () => {
  it('waits where he sees the card: the card as it was, its summary and latest line too, and the count of the thread itself goes on', () => {
    const had = knownOf(FIRST)
    readOn(had, SECOND, IN_SIGHT, NOW)
    const t = drawn(had)
    expect(texts(t)).toEqual(['The hinge is on.'])
    expect([t.reply, t.replyAt, t.latest]).toEqual(['The hinge is on.', at(1), 'Hinge on'])
    expect([...had.waits.values()].map((w) => [w.reply.text, w.decides])).toEqual([['It holds in the wind.', false]])
    expect(asksOn(t, undefined, NOW).read, 'what a press on the card may read').toBe(1)
    expect(asksOn(SECOND, undefined, NOW).read, 'what the bar counts').toBe(2)
    expect(drawn(had), 'the same object, so the card is not drawn again').toBe(t)
  })
  it('behind an answer he has read: the card shows nothing unread, for its old summary is that answer still', () => {
    const read = reply(1, 'The hinge is on.', { acted: { how: 'ack', at: at(1) } }), old = { reply: 'The hinge is on.', replyAt: at(1) }
    const had = knownOf(thread([his(1, [read])], old))
    expect(asksOn(drawn(had), undefined, NOW)).toMatchObject({ decide: 0, read: 0 })
    readOn(had, thread([his(1, [read, reply(2, 'It holds in the wind.')])], { reply: 'It holds in the wind.', replyAt: at(2) }), IN_SIGHT, NOW)
    expect(drawn(had).whichMessage).toEqual(thread([his(1, [read])], old).whichMessage)
    expect(asksOn(drawn(had), undefined, NOW)).toMatchObject({ decide: 0, read: 0 })
  })
  it.each([
    ['an answer kept on his message too', (r: Row, more: Row) => thread([his(1, [r, ...(more.more as Row[] ?? [])], { answer: { text: 'The hinge is on.', at: at(1) } })], more.card as Row)],
    ['the first post', (r: Row, more: Row) => thread([his(2, more.more as Row[] ?? [])], { ...(more.card as Row), opener: { id: 'rp-0000000000a1', text: 'The hinge is on.', at: at(1), req: 5, round: 'A', replies: [r] } })],
  ])('behind words he has read, the old summary among them: %s is drawn once and is not unread', (_what, row) => {
    const read = reply(1, 'The hinge is on.', { acted: { how: 'ack', at: at(1) } })
    const first = row(read, { card: { reply: 'The hinge is on.', replyAt: at(1), reply_by: 'agent' } }), had = knownOf(first)
    const told = (t: OrgThread) => (cardView(t as never, new Set(), { reply: true }).entries ?? []).map((e) => [e.kind, (e as { text?: string }).text])
    const before = [told(drawn(had)), asksOn(drawn(had), undefined, NOW).read]
    readOn(had, row(read, { more: [reply(12, 'It holds in the wind.')], card: { reply: 'It holds in the wind.', replyAt: at(12), reply_by: 'agent' } }), IN_SIGHT, NOW)
    expect(had.waits.size).toBe(1)
    expect([told(drawn(had)), asksOn(drawn(had), undefined, NOW).read]).toEqual(before)
    expect(before[1]).toBe(0)
  })
  it.each([true, false])('with the task\'s question, on a card that held none: each text once, the question with what stands under it (an answer kept on his message: %s)', (kept) => {
    const ask = { id: 'wood', ask: 'Larch or oak?', more: 'Larch is cheaper.', options: [{ id: 'a', label: 'Larch' }] }, read = reply(1, 'The hinge is on.', { acted: { how: 'ack', at: at(1) } })
    const row = (rs: Row[], text: string, when: number) => thread([his(1, rs, kept ? { answer: { text, at: at(when) } } : {})], { reply: text, replyAt: at(when), reply_by: 'agent' })
    const had = knownOf(row([read], 'The hinge is on.', 1)), came = row([read, reply(2, 'It holds in the wind.')], 'It holds in the wind.', 2)
    readOn(had, heldOn(came as never, ask as never, at(3)) as never, IN_SIGHT, NOW)
    const t = drawn(had), texts = (cardView(t as never, new Set(), { reply: true }).entries ?? []).map((e) => (e as { text?: string }).text ?? '')
    expect(texts.filter((x) => x.includes('The hinge is on.'))).toHaveLength(kept ? 1 : 0)
    expect(texts.filter((x) => x.startsWith('Larch or oak?'))).toHaveLength(1)
    // Above a chat the card goes on as it was: no question of the newer row, nothing of it to read.
    const was = row([read], 'The hinge is on.', 1), top = knownOf(was)
    expect(asksOn(readShown(top, was, heldOn(came as never, ask as never, at(3)) as never, { writes: true }), undefined, NOW)).toMatchObject({ decide: 0, read: 0 })
  })
  it('on a message that came with it, as a merge brings: not drawn from that message either, till he has it', () => {
    const old = { reply: 'The hinge is on.', replyAt: at(1), reply_by: 'agent' }, had = knownOf(thread([his(1, [reply(1, 'The hinge is on.')])], old))
    const both = thread([his(1, [reply(1, 'The hinge is on.')]), his(2, [reply(12, 'The latch is oiled.', { acted: { how: 'ack', at: at(13) } })], { answer: { text: 'The latch is oiled.', at: at(12) } })], old)
    readOn(had, both, IN_SIGHT, NOW)
    expect([...had.waits.values()].map((w) => [w.on, w.his])).toEqual([['tm-0000000000b2', false]])
    expect((drawn(had).messages[1] as { answer?: unknown }).answer).toBeUndefined()
    expect(asksOn(drawn(had), undefined, NOW).read).toBe(1)
    showWaits(had)
    expect(drawn(had)).toBe(both)
  })
  it('is not what the card says it goes to, so no Reply and no press of his reads it, till he has it', () => {
    const had = knownOf({ ...FIRST, drawn_to: at(1) })
    readOn(had, { ...SECOND, drawn_to: at(2) }, IN_SIGHT, NOW)
    expect(drawn(had).drawn_to).toBe(at(1))
    showWaits(had)
    expect(drawn(had).drawn_to).toBe(at(2))
  })
  it('is drawn at once where he does not see it, and when he first comes to it', () => {
    const had = knownOf(FIRST)
    readOn(had, SECOND, OUT_OF_SIGHT, NOW)
    expect(drawn(had)).toBe(SECOND)
    expect(drawnOf(knownOf(SECOND), NOW)).toBe(SECOND)
  })
  it('all come with the key, each in its place; one he did not ask for yet stays', () => {
    const had = knownOf(FIRST)
    readOn(had, SECOND, IN_SIGHT, NOW)
    const third = thread([his(1, [reply(1, 'The hinge is on.'), reply(2, 'It holds in the wind.'), reply(3, 'And in the rain.')])])
    readOn(had, third, IN_SIGHT, NOW)
    expect(had.waits.size).toBe(2)
    expect(showWaits(had)).toBe(true)
    expect(drawn(had)).toBe(third)
    expect(showWaits(had)).toBe(false)
  })
  it('is asked about with the time it was stored: one from before he came to the page is drawn (useNewsLater.ts)', () => {
    const had = knownOf(FIRST), CAME = at(2)
    readOn(had, SECOND, (_on, filedAt) => filedAt > CAME, NOW)
    expect(drawn(had)).toBe(SECOND)
  })
  it('that he has read elsewhere waits as it came, and is none of his to read', () => {
    const had = knownOf(FIRST), readIt = thread([his(1, [reply(1, 'The hinge is on.'), reply(2, 'It holds in the wind.', { acted: { how: 'ack', at: at(3) } })])])
    readOn(had, readIt, IN_SIGHT, NOW)
    expect([...had.waits.values()].map((w) => w.his)).toEqual([false])
    const both = knownOf(FIRST)
    readOn(both, SECOND, IN_SIGHT, NOW)
    expect([...both.waits.values()].map((w) => w.his)).toEqual([true])
    readOn(both, readIt, IN_SIGHT, NOW)
    expect([...both.waits.values()].map((w) => w.his)).toEqual([false])
  })
  it('of a card that was closed waits for nothing', () => {
    const had = knownOf(FIRST)
    readOn(had, { ...SECOND, closed: { how: 'acked', at: at(3), by: 'agent' } } as unknown as OrgThread, IN_SIGHT, NOW)
    expect(had.waits.size).toBe(0)
  })
})

describe('his own part is never held', () => {
  it('a question the thread first keeps with his answer to it, read with the reply to that answer: only the reply waits', () => {
    const ask = 'Which paint does the bench get?', why = 'Two tins stand open in the shed.', askId = 'ask-000000d1'
    const had = knownOf(thread([his(1, [reply(1, 'The hinge is on.')])], { state: 'needs', ask, askId, needsAt: at(2), reply: `${ask}\n\n${why}`, replyAt: at(2) }))
    readOn(had, thread([his(1, [reply(1, 'The hinge is on.'), reply(2, why, { kind: 'ask', from: 'ask', ask, askId, acted: { how: 'choice', at: at(3) } }), reply(4, 'The bench is green.')])], { state: 'working', ask, askId, needsAt: at(2) }), IN_SIGHT, NOW)
    expect([...had.waits.values()].map((w) => w.reply.text)).toEqual(['The bench is green.'])
    const t = drawn(had)
    expect(texts(t)).toEqual(['The hinge is on.', why])
    expect([t.reply, t.replyAt, t.state], 'nor does the card say the question again as words of its own').toEqual([undefined, undefined, 'working'])
  })
  it('his words, and what became of a message drawn', () => {
    const had = knownOf(FIRST)
    readOn(had, SECOND, IN_SIGHT, NOW)
    const acked = thread([his(1, [reply(1, 'The hinge is on.', { acted: { how: 'ack', at: at(5) } }), reply(2, 'It holds in the wind.')]), his(2, [])], { state: 'working' })
    readOn(had, acked, IN_SIGHT, NOW)
    const t = drawn(had)
    expect(t.messages.map((m) => m.text)).toEqual(['Ask 1', 'Ask 2'])
    expect(texts(t)).toEqual(['The hinge is on.'])
    expect(t.state).toBe('working')
    expect(asksOn(t, undefined, NOW).read, 'he acknowledged the one he saw').toBe(0)
    expect(asksOn(acked, undefined, NOW).read, 'the one he has not seen is unread').toBe(1)
  })
})

describe('a decision that comes', () => {
  const ask = (n: number, q: string, more: Row = {}) => reply(n, q, { kind: 'ask', ask: q, options: ['Oak', 'Larch'], askId: `ask-${n}`, from: 'ask', ...more })
  const asking = (n: number, q: string, replies: Row[]) => thread([his(1, replies)], { state: 'needs', ask: q, needsAt: at(n), askId: `ask-${n}`, options: [{ id: '1', label: 'Oak' }, { id: '2', label: 'Larch' }] })
  const OLD = asking(1, 'Oak or larch?', [ask(1, 'Oak or larch?')])

  it('waits as an answer does, and says it is one', () => {
    const had = knownOf(FIRST)
    readOn(had, asking(2, 'Paint it?', [reply(1, 'The hinge is on.'), ask(2, 'Paint it?')]), IN_SIGHT, NOW)
    expect([...had.waits.values()].map((w) => w.decides)).toEqual([true])
    expect(drawn(had).state).toBe('answered')
    expect(asksOn(drawn(had), undefined, NOW).decide).toBe(0)
  })
  it('in the place of one he is about to answer: that one stands as it stood, and is over', () => {
    const had = knownOf(OLD), replaced = asking(2, 'Oak, larch or pine?', [ask(1, 'Oak or larch?', { kind: 'answer' }), ask(2, 'Oak, larch or pine?')])
    readOn(had, replaced, IN_SIGHT, NOW)
    const t = drawn(had)
    expect(asksOn(t, undefined, NOW).decide, 'it stands there as it stood').toBe(1)
    expect(had.waits.size).toBe(1)
    expect([t.ask, t.state]).toEqual(['Oak or larch?', 'needs'])
    expect(had.over.size, 'its keys answer nothing').toBeGreaterThan(0)
    showWaits(had)
    expect(drawn(had)).toBe(replaced)
    expect(had.over.size).toBe(0)
  })
  it('beside one he answers meanwhile: that one asks no more, whatever the thread asks now', () => {
    const had = knownOf(OLD), both = [ask(1, 'Oak or larch?'), ask(2, 'Paint it?')]
    readOn(had, asking(2, 'Paint it?', both), IN_SIGHT, NOW)
    readOn(had, asking(2, 'Paint it?', [ask(1, 'Oak or larch?', { acted: { how: 'choice', at: at(3) } }), both[1]!]), IN_SIGHT, NOW)
    expect(drawn(had).state).toBe('working')
    expect(drawn(had).ask).toBeUndefined()
    expect(had.waits.size).toBe(1)
  })
})

it('says how many, and which of them ask him', () => {
  expect([newsWords(1, 0), newsWords(2, 0), newsWords(1, 1), newsWords(3, 1)]).toEqual(['1 new', '2 new', '1 new, to decide', '3 new, 1 to decide'])
  expect(waitsUnread(1)).toBe('1 new answer you have not seen stays unread')
})
