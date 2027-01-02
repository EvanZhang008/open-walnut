/**
 * An answer that comes while he has a lighter card in sight waits behind "1 new" (web/src/components/org/news-later.ts;
 * threads_light_card): the card draws the thread as it was but for his own part, nothing of it is lost, and nothing drawn asks
 * him what the thread asks no more. Pure; made-up garden data.
 */
import { describe, expect, it } from 'vitest'
import type { OrgThread } from '../../web/src/api/org-threads'
import { drawnOf, knownOf, newsWords, readOn, showWaits, waitsUnread } from '../../web/src/components/org/news-later'
import { readShown } from '../../web/src/components/org/top-stays'
import { withGave, withQuestion } from '../../web/src/components/org/kept-question'
import type { ThreadReply } from '../../src/core/org/thread-requests'
import { leftOnPress } from '../../web/src/components/org/thread-pressed'
import { hadTo } from '../../web/src/components/org/words-begun'
import { DECISION_BOX } from '../../web/src/components/org/ack-stay'
import { drawnTo } from '../../src/core/org/request-replied'
import { status5Of } from '../../src/core/org/thread-status5'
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
    expect(texts.filter((x) => x.includes('The hinge is on.'))).toHaveLength(1)
    expect((t as { heldAsk?: { ask: string } }).heldAsk?.ask).toBe('Larch or oak?')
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
  it('in the words of another answer: that one is drawn where he does not see it come, for which of them waits is told by its id', () => {
    const DONE = 'It is done.', kept = (n: number) => ({ answer: { text: DONE, at: at(n) } })
    const had = knownOf(thread([his(1, [reply(1, 'The hinge is on.')]), his(2, [])]))
    const first = reply(21, DONE), second = reply(22, DONE)
    readOn(had, thread([his(1, [reply(1, 'The hinge is on.'), first], kept(21)), his(2, [second], kept(22))]), (on) => on === 'tm-0000000000b1', NOW)
    const answers = drawn(had).messages.map((m) => (m as unknown as { answer?: { text: string } }).answer?.text)
    expect([...had.waits.values()].map((w) => w.reply.id)).toEqual([first.id])
    expect(answers, 'the one he has, and not the one that waits').toEqual([undefined, DONE])
  })
  it('the summary once it is the one he asked for, read by then: it is that answer, and is no second message to read, while another waits on', () => {
    const had = knownOf(thread([his(1, [reply(1, 'The hinge is on.', { acted: { how: 'ack', at: at(1) } })]), his(2, [])], { reply: 'The hinge is on.', replyAt: at(1) }))
    const both = (more: Row = {}) => thread([his(1, [reply(1, 'The hinge is on.', { acted: { how: 'ack', at: at(1) } }), reply(3, 'It holds in the wind.', more)]), his(2, [reply(2, 'The gate is oiled.')])], { reply: 'It holds in the wind.', replyAt: at(3) })
    readOn(had, both(), IN_SIGHT, NOW)
    showWaits(had, (w) => w.on === 'tm-0000000000b1')
    readOn(had, both({ acted: { how: 'ack', at: at(4) } }), IN_SIGHT, NOW)
    expect(texts(drawn(had))).toEqual(['The hinge is on.', 'It holds in the wind.'])
    expect(drawn(had).reply).toBe('It holds in the wind.')
    expect(asksOn(drawn(had), undefined, NOW)).toMatchObject({ decide: 0, read: 0 })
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

// A press names how far the card he sees goes, or a message behind "1 new" is stored as read by it.
describe('how far the card goes, said with his press and his words (drawn_to)', () => {
  const serve = (t: OrgThread): OrgThread => ({ ...t, drawn_to: drawnTo(t as never) }) as OrgThread
  const asks = reply(1, 'Oak lasts longer.', { kind: 'ask', from: 'ask', ask: 'Which wood?', askId: 'wood', options: ['Oak', 'Larch'] })
  const needs = { state: 'needs', ask: 'Which wood?', askId: 'wood', needsAt: at(1), options: [{ id: 'a', label: 'Oak' }, { id: 'b', label: 'Larch' }], reply: 'Oak lasts longer.', replyAt: at(1) }
  const open = serve(thread([his(1, [asks])], needs)), late = serve(thread([his(1, [asks, reply(5, 'The larch came.')])], needs))
  it('is as far as what is drawn, and all of it once he pressed the key', () => {
    const had = knownOf(open)
    readOn(had, late, IN_SIGHT, NOW)
    expect([open.drawn_to, late.drawn_to, drawn(had).drawn_to]).toEqual([at(1), at(5), at(1)])
    showWaits(had)
    expect(drawn(had).drawn_to).toBe(at(5))
  })
  it('stops before the first that waits, also where a later one is drawn: nothing not drawn is ever before it', () => {
    const had = knownOf(open), two = serve(thread([his(1, [asks, reply(5, 'The larch came.')]), his(2, [reply(6, 'The gate is shut.')])], needs))
    readOn(had, late, IN_SIGHT, NOW); readOn(had, two, (on) => on === 'tm-0000000000b1', NOW)
    expect(texts(drawn(had))).toEqual(['Oak lasts longer.', 'The gate is shut.'])
    expect(drawn(had).drawn_to).toBe(at(1))
  })
  it('with a server that says none the page says none', () => {
    const had = knownOf(thread([his(1, [asks])], needs))
    readOn(had, thread([his(1, [asks, reply(5, 'The larch came.')])], needs), IN_SIGHT, NOW)
    expect('drawn_to' in drawn(had)).toBe(false)
  })
  it('and the page itself counts it as his after the press (what the server does with each of his ways: tests/web/light-card-waiting-acts.test.ts)', () => {
    const had = knownOf(open)
    readOn(had, late, IN_SIGHT, NOW)
    expect(leftOnPress(late, [{ id: DECISION_BOX, drewTo: hadTo(drawn(had)) } as never]).his).toBe(true)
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
  it('a message of his that comes with its reply already is drawn at once, its picture too: the reply alone waits', () => {
    // As the store keeps an answered message: with the answer beside it, and each message's own status.
    const served = (t: OrgThread) => ({ ...t, status5: status5Of(t as never, NOW) }) as OrgThread
    const first = served(thread([his(1, [reply(1, 'The hinge is on.')], { answer: { text: 'The hinge is on.', at: at(1) } })], { reply: 'The hinge is on.', replyAt: at(1) }))
    const had = knownOf(first), both = served(thread([first.messages[0] as unknown as Row, his(2, [reply(12, 'It holds in the wind.')], { text: 'And this one?', images: ['/tmp/garden/hinge.png'], answer: { text: 'It holds in the wind.', at: at(12) } })], { state: 'answered', reply: 'It holds in the wind.', replyAt: at(12) }))
    readOn(had, both, IN_SIGHT, NOW)
    const t = drawn(had)
    expect(t.messages.map((m) => [m.text, (m as { images?: string[] }).images])).toEqual([['Ask 1', undefined], ['And this one?', ['/tmp/garden/hinge.png']]])
    expect([...had.waits.values()].map((w) => w.reply.text)).toEqual(['It holds in the wind.'])
    expect([texts(t), t.reply], 'nothing of the reply is said').toEqual([['The hinge is on.'], 'The hinge is on.'])
    expect(t.messages[1]).not.toHaveProperty('answer')
    expect((t as unknown as { status5: { unanswered?: string[] } }).status5.unanswered, 'its answer is still to come, as far as he can see').toEqual(['tm-0000000000b2'])
    showWaits(had)
    expect(texts(drawn(had))).toEqual(['The hinge is on.', 'It holds in the wind.'])
  })
  it('the reply to words that stand in the field he wrote them in, which the place of their Request draws no message of: it waits at that Request, and at no other', () => {
    const one = his(1, [reply(1, 'The hinge is on.')]), two = his(2, [reply(2, 'The latch is on.')])
    const more = (replies: Row[]) => his(3, replies, { text: 'And does it turn?', asks: undefined, via: 'follow-up', sameAs: 'tm-0000000000b1' })
    const sent = thread([one, two, more([])]), answered = thread([one, two, more([reply(3, 'It turns without a sound.')])])
    for (const [place, waits] of [['tm-0000000000b1', true], ['tm-0000000000b2', false]] as const) {
      const had = knownOf(sent)
      readOn(had, answered, (on, _at, beside) => [on, ...beside].includes(place), NOW)
      expect(texts(drawn(had)).includes('It turns without a sound.'), place).toBe(!waits)
      expect([...had.waits.values()].map((w) => [w.on, w.beside])).toEqual(waits ? [['tm-0000000000b3', ['tm-0000000000b1']]] : [])
    }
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
    expect(asksOn(drawn(had), undefined, NOW).decide, 'nothing to decide').toBe(0)
    expect(drawn(had), 'no option to press').not.toHaveProperty('options')
    expect(had.waits.size).toBe(1)
  })
  // While he looks, a question he answered is kept on the row as it asked him, his answer beside it (kept-question.ts withGave). Read as
  // one that waits, it was open again with an Acknowledge, till he pressed the key (2027-01-01).
  it('is over once he answered it, kept as it asked him while he looks, and is named on as the thread names it', () => {
    const put = ask(2, 'Paint it?'), ended = ask(2, 'Paint it?', { acted: { how: 'choice', at: at(3) } })
    const gave = withQuestion(undefined, { asked: put as unknown as ThreadReply, ended: ended as unknown as ThreadReply })
    const served = (late: Row[]): OrgThread => { const { options: _, ...t } = asking(2, 'Paint it?', [ended, ...late]) as unknown as Row; return withGave({ ...t, state: 'working' } as unknown as OrgThread, gave) }
    // At his press the stay holds the card as it asked him; the answer to it comes and ends that.
    const had = knownOf(asking(2, 'Paint it?', [put]))
    readOn(had, withGave(asking(2, 'Paint it?', [ended]), gave), IN_SIGHT, NOW)
    const last = served([reply(5, 'I paint it green.')]), names = (t: OrgThread) => [t.state, t.ask, t.askId, t.needsAt, t.options]
    readOn(had, last, IN_SIGHT, NOW)
    expect(had.waits.size).toBe(1)
    expect(names(drawn(had))).toEqual(names(last))
    expect(asksOn(drawn(had), undefined, NOW).decide).toBe(0)
  })

  // With "1 new" on the card, a decision that still waited said "No longer asked" and its options were dead: the card without the
  // answer that waits named the question by its message, the thread with it by its ask. `over` is what both views ask (useNewsLater.ts useAskedAgain).
  describe('that still waits on him stays his to answer, whatever comes', () => {
    const kept = ask(1, 'Oak or larch?', { undecided: true, keptOpen: at(2) }), done = ask(1, 'Oak or larch?', { acted: { how: 'choice', at: at(3) } })
    const said = (r: Row) => { const { askId: _, ...rest } = r; return rest }
    const SHAPES: Record<string, { n: number; of: (late: Row[]) => OrgThread }> = {
      'one decision': { n: 1, of: (late) => asking(1, 'Oak or larch?', [ask(1, 'Oak or larch?'), ...late]) },
      'one decision, an answer before it': { n: 1, of: (late) => asking(2, 'Paint it?', [reply(1, 'The hinge is on.'), ask(2, 'Paint it?'), ...late]) },
      // As the store keeps it: words that come after the newer one leave that open by its own mark (undecided-write.ts).
      'two decisions': { n: 2, of: (late) => asking(2, 'Paint it?', [kept, ask(2, 'Paint it?', late.length ? { undecided: true, keptOpen: at(5) } : {}), ...late]) },
      'two decisions, one answered': { n: 1, of: (late) => asking(2, 'Paint it?', [done, ask(2, 'Paint it?'), ...late]) },
      'two decisions in two Requests, one answered': { n: 1, of: (late) => ({ ...asking(2, 'Paint it?', []), messages: [his(1, [done]), his(2, [ask(2, 'Paint it?'), ...late])] }) as unknown as OrgThread },
      'one decision kept as the ask of the thread, on no message': { n: 1, of: (late) => asking(2, 'Paint it?', [reply(1, 'The hinge is on.'), ...late]) },
      'one decision whose message was stored without its id': { n: 1, of: (late) => asking(2, 'Paint it?', [said(ask(2, 'Paint it?')), ...late]) },
    }
    it.each(Object.keys(SHAPES).flatMap((s) => ['answer', 'update', 'told'].map((kind) => [s, kind] as const)))('%s, and an "%s" comes', (s, kind) => {
      const { n, of } = SHAPES[s]!, had = knownOf(of([])), late = reply(5, 'Both are in the yard.', kind === 'told' ? { kind: 'update', told: true } : { kind })
      readOn(had, of([late]), IN_SIGHT, NOW)
      expect(asksOn(drawn(had), undefined, NOW).decide, 'drawn as waiting').toBe(n)
      expect(had.waits.size, 'behind the key').toBe(1)
      expect([...had.over], 'none of them is over').toEqual([])
    })
    it('and one whose own message comes later is the same question', () => {
      const had = knownOf(asking(2, 'Paint it?', [reply(1, 'The hinge is on.')]))
      readOn(had, asking(2, 'Paint it?', [reply(1, 'The hinge is on.'), ask(2, 'Paint it?')]), IN_SIGHT, NOW)
      expect([...drawn(had).messages].length && [...had.over]).toEqual([])
    })
    it('put to him again as it stood, it is one question, no new one, and his answer to either is his answer to it', () => {
      const had = knownOf(OLD), again = (more: Row = {}) => asking(1, 'Oak or larch?', [ask(1, 'Oak or larch?', { acted: { how: 'legacy', at: at(4) } }), ask(4, 'Oak or larch?', { askId: 'ask-1', text: 'Both are in the yard.', ...more })])
      readOn(had, again(), IN_SIGHT, NOW)
      expect([asksOn(drawn(had), undefined, NOW).decide, ...had.over]).toEqual([1])
      expect([...had.waits.values()].map((w) => [w.decides, w.his]), 'said as news, not as a second one to decide').toEqual([[false, true]])
      readOn(had, again({ acted: { how: 'choice', at: at(5) } }), IN_SIGHT, NOW)
      expect(asksOn(drawn(had), undefined, NOW).decide).toBe(0)
      expect((drawn(had).messages[0] as unknown as { replies: Row[] }).replies.map((r) => (r.acted as Row).how)).toEqual(['choice'])
    })
    // A question put with no words of its own is given its new ones where it stands. They were behind no key, and he picked without them.
    it.each([['nothing else waits', 0], ['an answer waits already', 1]] as const)('new words written over it wait as a message does, and it stands as it was, pressed too: %s', (_, others) => {
      const late = others ? [reply(5, 'Both are in the yard.')] : [], bare = { text: 'Oak or larch?' }, news = 'Oak or larch? The larch is wet.'
      const had = knownOf({ ...asking(1, 'Oak or larch?', [ask(1, 'Oak or larch?', bare)]), drawn_to: at(1) } as OrgThread)
      if (others) readOn(had, asking(1, 'Oak or larch?', [ask(1, 'Oak or larch?', bare), ...late]), IN_SIGHT, NOW)
      const put = (acted: Row = {}) => ({ ...asking(1, 'Oak or larch?', [ask(1, 'Oak or larch?', { text: news, ...acted }), ...late]), drawn_to: at(6), updatedAt: at(6) }) as OrgThread
      readOn(had, put(), IN_SIGHT, NOW)
      expect([had.waits.size, [...had.waits.values()].filter((w) => w.decides).length, asksOn(drawn(had), undefined, NOW).decide, ...had.over]).toEqual([others + 1, 0, 1])
      expect(texts(drawn(had))).toEqual(['Oak or larch?'])
      expect(drawn(had).drawn_to, 'his press reads the question all the same').toBe(at(1))
      readOn(had, put({ acted: { how: 'choice', at: at(7) } }), IN_SIGHT, NOW)
      expect([texts(drawn(had)), had.waits.size]).toEqual([['Oak or larch?'], others + 1])
      showWaits(had)
      expect(texts(drawn(had))[0]).toBe(news)
    })
    it('new words over one he does not see are there as he comes to it', () => {
      const had = knownOf(asking(1, 'Oak or larch?', [ask(1, 'Oak or larch?')])), now = asking(1, 'Oak or larch?', [ask(1, 'Oak or larch?', { text: 'The larch is wet.' })])
      readOn(had, now, OUT_OF_SIGHT, NOW)
      expect(drawn(had)).toBe(now)
    })
    it('but one put to him anew under its old id is over: its options may be others', () => {
      const had = knownOf(OLD), anew = ask(4, 'Oak, larch or pine?', { askId: 'ask-1' })
      readOn(had, { ...asking(4, 'Oak, larch or pine?', [ask(1, 'Oak or larch?'), anew]), askId: 'ask-1' } as OrgThread, IN_SIGHT, NOW)
      expect(drawn(had).ask).toBe('Oak or larch?')
      expect(had.over.size).toBeGreaterThan(0)
    })
  })
})

it('says how many, and which of them ask him', () => {
  expect([newsWords(1, 0), newsWords(2, 0), newsWords(1, 1), newsWords(3, 1)]).toEqual(['1 new', '2 new', '1 new, to decide', '3 new, 1 to decide'])
  expect(waitsUnread(1)).toBe('1 new answer you have not seen stays unread')
})
