/** The boxes of a card drawn as Requests (web/src/components/org/request-one-answer.ts requestBoxes): made-up threads only. */
import { describe, expect, it } from 'vitest'
import { acksOf, requestBoxes } from '../../web/src/components/org/request-one-answer'
import { pressedReplies } from '../../src/core/org/thread-press-replies'
import { requestHeads, storedAlone, withStoredReplies } from '../../web/src/components/org/request-runs'
import { besideOwn, ownWords } from '../../web/src/components/org/request-more-answers'
import { conversationsOf } from '../../web/src/components/org/conversation-status'
import { inRuns } from '../../web/src/components/org/request-updates'
import { newPartOf } from '../../web/src/components/org/thread-box-held-above'
import { withStayPictures } from '../../web/src/components/org/thread-box-pictures'
import { EARLIER_LABEL } from '../../src/core/org/thread-reply-view'
import { boxRefOf, readsWithOf } from '../../web/src/components/org/thread-card-boxes-model'

const box = (id: string, asked: string, text: string | null, at = '2026-01-01T12:00:00.000Z', read = false) => ({
  key: id, ackId: id, kind: text ? 'answer' : 'waiting', messages: [{ id, at: asked, text: `asks ${id}` }], asked, at: text ? at : asked,
  ack: text && !read ? { id, at } : null, ...(text ? { text } : {}),
})
const boxes = (open: unknown[], earlier: unknown[] = []) => ({ decision: null, open, earlier }) as never
type B = { key: string; ack: unknown; text?: string; messages: Array<{ id: string }> }
const open = (b: unknown): B[] => (b as { open: B[] }).open

/** Every answer the thread keeps stands under the message it answers, once. */
describe('the boxes of a card drawn as Requests', () => {
  const at = (h: number) => `2026-01-01T${String(h).padStart(2, '0')}:00:00.000Z`
  // `working`: words that only tell how the work goes, as the store keeps them (thread-requests.ts isTold).
  const reply = (text: string, h: number, kind = 'answer') => ({ name: 'A1', at: at(h), filedAt: at(h), text, from: 'summary', ...(kind === 'working' ? { kind: 'update', told: true, acted: { at: at(h), how: 'told' } } : { kind }) })
  const msg = (id: string, h: number, replies: unknown[] = []) => ({ id, at: at(h), text: `asks ${id}`, replies })
  const thread = (...messages: unknown[]) => ({ id: 'th-1', title: 'Tulips', state: 'answered', messages }) as never
  const said = (b: unknown) => { const c = b as { open: B[]; earlier: B[] }; return [...c.earlier, ...c.open].map((x) => [x.messages.map((m) => m.id).join('+'), x.text ?? null]) }

  it('an update he has not read, kept as the reply to a read question, is that question\'s answer, once and with its key', () => {
    const t = thread(msg('m1', 9, [reply('Dug.', 12)]))
    const update = { key: 'description', ackId: 'description', kind: 'update', messages: [], text: 'Dug.', at: at(12), ack: { id: 'description', at: at(12) } }
    const out = requestBoxes(boxes([update], [{ ...box('m1', at(9), null), waits: false }]), t)
    expect(said(out)).toEqual([['m1', 'Dug.']])
    expect(open(out)[0]!.ack).toEqual({ id: 'description', at: at(12) })
  })

  it('of several messages in one box, each with an answer of its own has it; one with none stays with the next', () => {
    const own = [msg('m1', 1, [reply('One.', 2)]), msg('m2', 3), msg('m3', 4, [reply('Three.', 5)]), msg('m4', 6), msg('m5', 7, [reply('Five.', 8)])]
    const b = { ...box('m5', at(1), 'Five.', at(8)), key: 'm1', messages: own }
    const out = requestBoxes(boxes([b]), thread(...own))
    expect(said(out)).toEqual([['m1', 'One.'], ['m2+m3', 'Three.'], ['m4+m5', 'Five.']])
    // Not read yet, they stay in view with no key of their own: the box's press reads them, and only it.
    expect(open(out).map((b) => [b.ack, readsWithOf(out, b as never)])).toEqual([[null, { id: 'm5', at: at(8) }], [null, { id: 'm5', at: at(8) }], [{ id: 'm5', at: at(8) }, null]])
    const acted = own.map((m) => ({ ...m, replies: m.replies.map((r) => ({ ...(r as object), acted: { at: at(9), how: 'ack' } })) }))
    const read = requestBoxes(boxes([{ ...b, messages: acted }]), thread(...acted)) as unknown as { open: B[]; earlier: B[] }
    expect([read.open.map((x) => x.text), read.earlier.map((x) => x.text)]).toEqual([['Five.'], ['One.', 'Three.']])
  })

  it('the same answer kept under two messages of one box cuts nothing', () => {
    const own = [msg('m1', 1, [reply('Both.', 8)]), msg('m2', 3, [reply('Both.', 8)])]
    const card = boxes([{ ...box('m2', at(1), 'Both.', at(8)), key: 'm1', messages: own }])
    expect(said(requestBoxes(card, thread(...own)))).toEqual([['m1+m2', 'Both.']])
  })

  it('a decision he made names what it decided on the words that asked it, and those words stay as they are', () => {
    const why = 'The north one drains faster.'
    const ask = (more: object = { acted: { at: at(11), how: 'choice' } }, text = why) => ({ ...reply(text, 10, 'ask'), from: 'ask', ask: 'Which bed first?', options: ['North', 'South'], askId: 'ask-bed', ...more })
    const card = (t: unknown, ...read: unknown[]) => { const c = requestBoxes(boxes([], read), t as never) as unknown as { earlier: Array<B & { decided?: string }> }; return c.earlier.map((b) => [b.text, b.decided ?? null]) }
    const box1 = (text = why) => box('m1', at(9), text, at(10), true)
    expect(card(thread(msg('m1', 9, [ask()])), box1())).toEqual([[why, 'Which bed first?']])
    // Said by the words themselves; and the same short words answering another question of his.
    expect(card(thread(msg('m1', 9, [ask(undefined, `Which bed first? ${why}`)])), box1(`Which bed first? ${why}`))).toEqual([[`Which bed first? ${why}`, null]])
    expect(card(thread(msg('m1', 9, [ask()]), msg('m2', 12, [reply(why, 13)])), box1(), box('m2', at(12), why, at(13), true)).map((x) => x[1]).filter(Boolean)).toHaveLength(1)
    // One that still stands is asked where he answers it, in another task. With no decision box for it here (kept open while the
    // thread moved on) it stands on these words, or it is asked nowhere (2026-12-26).
    const needs = { ...(thread(msg('m1', 9, [ask({})])) as object), state: 'needs', askId: 'ask-bed' }
    expect(card({ ...needs, askedIn: { task: 'task-other' } }, box1())).toEqual([[why, null]])
    expect(card(thread(msg('m1', 9, [ask({ keptOpen: at(11) })])), box1())).toEqual([[why, 'Which bed first?']])
    // The node's own words, with no message of his: by when they were said.
    const opened = { ...(thread() as object), opener: { text: why, at: at(10), by: 'node', replies: [ask()] } }
    const node = (h: number) => ({ key: 'opener', ackId: 'opener', kind: 'opener', messages: [], text: why, at: at(h), ack: null })
    expect(card(opened, node(10))).toEqual([[why, 'Which bed first?']])
    expect(card(opened, node(12))).toEqual([[why, null]])
  })

  // Asked over words of his that wait, a question answers none of them (ThreadReply.noAnswer): its box is made last, and said its words with no question once he answered it.
  it('a question that answers none of his messages names what it asked once it is over', () => {
    const why = 'It stands in the way of the path.'
    const ask = (h: number, more: object = {}) => ({ ...reply(why, h, 'ask'), id: `rp-${h}`, name: `A${h}`, from: 'ask', ask: `Which gate goes, ${h}?`, options: ['North', 'South'], askId: `ask-gate-${h}`, noAnswer: true, ...more })
    const over = { acted: { at: at(14), how: 'reply', ended: true } }
    const drawn = (...asks: unknown[]) => { const c = requestBoxes(boxes([], [box('m1', at(9), null)]), thread(msg('m1', 9, asks), msg('m2', 14))) as unknown as { open: Array<B & { decided?: string }>; earlier: Array<B & { decided?: string }> }; return [...c.earlier, ...c.open].filter((b) => b.text).map((b) => [b.text, b.decided ?? null]) }
    expect(drawn(ask(10, over))).toEqual([[why, 'Which gate goes, 10?']])
    // Two with the very same words: each its own question, known by the stored message.
    expect(drawn(ask(10, over), ask(12, over))).toEqual([[why, 'Which gate goes, 10?'], [why, 'Which gate goes, 12?']])
  })

  it('a question with holding words alone still waits, where it was', () => {
    const card = boxes([box('m1', at(9), null)])
    expect(requestBoxes(card, thread(msg('m1', 9, [reply('On it.', 10, 'working')])))).toBe(card)
  })

  it('of an answer the card draws and the same one filled in from the thread, the card\'s is whole, though asked before', () => {
    const t = thread(msg('m1', 9, [reply('Ten.', 12)]), msg('m3', 11, [reply('Ten.', 12)]))
    const out = requestBoxes(boxes([box('m1', at(9), 'Ten.', at(12))], [{ ...box('m3', at(11), null), waits: false }]), t)
    expect(said(out)).toEqual([['m3', null], ['m1', 'Ten.']])
    expect(open(out)[0]!.ack).toEqual({ id: 'm1', at: at(12) })
  })

  it('a decision he has not made is never a question\'s answer', () => {
    const ask = { ...reply('Two shops.', 5, 'ask'), ask: 'Which shop?' }
    const own = [msg('m1', 1, [ask]), msg('m2', 3, [reply('Yes.', 4)])]
    const decision = { key: 'decision', ackId: 'description', kind: 'decision', messages: [], text: 'Two shops.', at: at(5), ack: null }
    const card = { ...(boxes([{ ...box('m2', at(1), 'Yes.', at(4)), key: 'm1', messages: own }]) as object), decision } as never
    expect(said(requestBoxes(card, thread(...own)))).toEqual([['m1+m2', 'Yes.']])
    const alone = { ...(boxes([], [{ ...box('m1', at(1), null), waits: false }]) as object), decision } as never
    expect(said(requestBoxes(alone, thread(own[0])))).toEqual([['m1', null]])
  })

  it('a summary a newer one replaced before he read it is in view and asks to be read; the newest one\'s press reads it', () => {
    const t = thread(msg('m1', 1, [reply('One.', 2)]), msg('m2', 3, [reply('Two.', 4)]))
    const update = { key: 'description', ackId: 'description', kind: 'update', messages: [], text: 'Two.', at: at(4), ack: { id: 'description', at: at(4) } }
    const asked = { ...box('m2', at(1), null), key: 'm1', messages: [msg('m1', 1), msg('m2', 3)], waits: false }
    const out = requestBoxes(boxes([asked, update]), t)
    expect(said(out)).toEqual([['m1', 'One.'], ['m2', 'Two.']])
    expect(open(out).map((b) => [b.ack, readsWithOf(out, b as never)])).toEqual([[null, update.ack], [update.ack, null]])
  })

  it('the same when its question was behind Load earlier: what he has not read is in view, never folded away', () => {
    const t = thread(msg('m1', 1, [reply('One.', 2)]), msg('m2', 3, [reply('Two.', 4)]))
    const update = { key: 'description', ackId: 'description', kind: 'update', messages: [], text: 'Two.', at: at(4), ack: { id: 'description', at: at(4) } }
    const asked = { ...box('m2', at(1), null), key: 'm1', messages: [msg('m1', 1), msg('m2', 3)], waits: false }
    const out = requestBoxes(boxes([update], [asked]), t) as unknown as { open: Array<B & { unread?: true }>; earlier: B[] }
    expect(out.earlier.map((b) => b.text)).toEqual([])
    expect(out.open.map((b) => [b.text, b.ack ?? readsWithOf(out as never, b as never)]).sort()).toEqual([['One.', update.ack], ['Two.', update.ack]])
  })

  it('one answer he has not read, that a card behind Load earlier has too, is said where it is in view', () => {
    const t = thread(msg('m1', 1, [reply('One.', 2)]), msg('m2', 3, [reply('Two.', 4)]))
    const update = { key: 'description', ackId: 'description', kind: 'update', messages: [], text: 'Two.', at: at(4), ack: { id: 'description', at: at(4) } }
    const asked = { ...box('m2', at(1), null), key: 'm1', messages: [msg('m1', 1), msg('m2', 3)], waits: false }
    const out = requestBoxes(boxes([update], [asked, box('m0', at(1), 'One.', at(2), true)]), t)
    expect(open(out).find((b) => b.key === 'm1')).toMatchObject({ text: 'One.', unread: true })
  })

  it('an update that is only holding words answers nothing: the question still waits', () => {
    const update = { key: 'description', ackId: 'description', kind: 'update', messages: [], text: 'On it.', at: at(10), ack: null }
    const card = boxes([box('m1', at(9), null), update])
    const out = requestBoxes(card, thread(msg('m1', 9, [reply('On it.', 10, 'working')])))
    expect(out.open[0], 'the question as it was').toBe((card as { open: unknown[] }).open[0])
    // The update stands with the message it is kept under.
    expect(out.open.slice(1)).toEqual([{ ...update, card: 'm1' }])
  })

  describe('what else the thread keeps under a message (a later answer to the same message must stay visible)', () => {
    type M = B & { at: string; more?: Array<{ at: string; text: string }> }
    const rows = (b: unknown) => { const c = b as { open: M[]; earlier: M[] }; return [...c.earlier, ...c.open].map((x) => [x.messages.map((m) => m.id).join('+'), x.text ?? null, (x.more ?? []).map((r) => r.text)]) }
    const notes = (b: unknown) => { const c = b as { open: M[]; earlier: M[] }; return [...c.earlier, ...c.open].flatMap((x) => (x.more ?? []).map((r) => [r.text, !!(r as { note?: true }).note])) }
    const read = (id: string, asked: number, text: string, answered: number) => box(id, at(asked), text, at(answered), true)

    it('an answer given later to the same message stands under it with its own time, read or not', () => {
      const t = thread(msg('m1', 1, [reply('First.', 2), reply('On it.', 3, 'working'), reply('Second.', 4), reply('Third.', 5, 'update')]))
      const out = requestBoxes(boxes([], [read('m1', 1, 'First.', 2)]), t)
      expect(rows(out)).toEqual([['m1', 'First.', ['On it.', 'Second.', 'Third.']]])
      expect((out as unknown as { earlier: M[] }).earlier[0]!.more!.map((r) => r.at)).toEqual([at(3), at(4), at(5)])
      expect(notes(out)).toEqual([['On it.', false], ['Second.', false], ['Third.', false]])
      const asks = requestBoxes(boxes([box('m1', at(1), 'First.', at(2))]), t)
      expect(rows(asks)).toEqual([['m1', 'First.', ['On it.', 'Second.', 'Third.']]])
      // Not read yet: whole, whatever it is called.
      expect(notes(asks)).toEqual([['On it.', false], ['Second.', false], ['Third.', false]])
      expect(open(asks)[0]!.ack).toEqual({ id: 'm1', at: at(2) })
    })

    it('an update of an earlier message in a box answered later is said too; an older update is a note of it', () => {
      const own = [msg('m1', 1, [reply('Half.', 2, 'update'), reply('Most.', 3, 'update')]), msg('m2', 4, [reply('All.', 6)])]
      const b = { ...read('m2', 1, 'All.', 6), key: 'm1', messages: own }
      expect(rows(requestBoxes(boxes([], [b]), thread(...own)))).toEqual([['m2', 'All.', []], ['m1', 'Most.', ['Half.']]])
    })

    /** What is drawn under a box's messages, in order (RequestCard.tsx Response). */
    const says = (b: M) => { const { before, after } = besideOwn(b as never); return [...before, ownWords(b as never), ...after].map((x) => (x as unknown as B).text) }
    const all = (b: unknown) => { const c = b as { open: M[]; earlier: M[] }; return [...c.earlier, ...c.open] }

    it('words a box draws already, or that its answer holds, are not said again; a later copy that holds the whole of it is drawn in its place, read or not', () => {
      const t = thread(msg('m1', 1, [reply('Planted.', 2), reply('Dug.\n\nPlanted.', 3)]), msg('m2', 4, [reply('Dug.\n\nPlanted.', 3), reply('Wet.', 5)]))
      const out = requestBoxes(boxes([], [read('m1', 1, 'Dug.\n\nPlanted.', 3), read('m2', 4, 'Wet.', 5)]), t)
      expect(rows(out)).toEqual([['m1', 'Dug.\n\nPlanted.', []], ['m2', 'Wet.', []]])
      // One said after it is another message, with a key of its own (2026-12-26: an unread "Done." after "The path is dug. Done." was drawn nowhere).
      expect(rows(requestBoxes(boxes([], [read('m1', 1, 'Dug.\n\nPlanted.', 2)]), thread(msg('m1', 1, [reply('Dug.\n\nPlanted.', 2), reply('Planted.', 3)]))))).toEqual([['m1', 'Dug.\n\nPlanted.', ['Planted.']]])
      const grew = thread(msg('m1', 1, [reply('Dug.', 2), reply('Dug.\n\nPlanted.', 3)]))
      for (const card of [boxes([], [read('m1', 1, 'Dug.', 2)]), boxes([box('m1', at(1), 'Dug.', at(2))])]) {
        const [b] = all(requestBoxes(card, grew))
        expect(says(b!)).toEqual(['Dug.\n\nPlanted.'])
        // Its Acknowledge and its status go by the words it had.
        expect(b!.text).toBe('Dug.')
      }
    })

    it('a reply stored with the older words a write kept at its end is one with the update and the note the card draws apart (24 of his threads said it twice)', () => {
      const note = 'The north bed needs a deeper trench before the frost comes.'
      const whole = `Planted on Saturday.\n\n${EARLIER_LABEL.en} ${note}`
      const update = { key: 'description', ackId: 'description', kind: 'update', messages: [], text: 'Planted on Saturday.', at: at(6), ack: { id: 'description', at: at(6) } }
      const carried = { key: 'earlier-note', ackId: 'earlier-note', kind: 'update', messages: [], text: note, at: '', ack: null, unread: true }
      const drawnOnce = (b: unknown) => { const w = all(b).flatMap(says).filter(Boolean).join('\n'); return [w.split('Planted on Saturday.').length - 1, w.split(note).length - 1] }
      // Beside an answer he read, in a question with none, and as that question's own stored answer.
      const under = thread(msg('m1', 1, [reply('First.', 2), reply(note, 4, 'update'), reply(whole, 6, 'update')]))
      expect(drawnOnce(requestBoxes(boxes([update], [read('m1', 1, 'First.', 2), carried]), under))).toEqual([1, 1])
      expect(drawnOnce(requestBoxes(boxes([update], [{ ...box('m1', at(1), null), waits: false }, carried]), under))).toEqual([1, 1])
      const own = requestBoxes(boxes([update], [read('m1', 1, whole, 6), carried]), under)
      expect(drawnOnce(own)).toEqual([1, 1])
      // It asks to be read, with the update's own key.
      expect(open(own).map((b) => [b.key, b.ack])).toEqual([['m1', { id: 'description', at: at(6) }]])
      // Older words that stand nowhere else are said.
      expect(drawnOnce(requestBoxes(boxes([], [read('m1', 1, 'First.', 2)]), thread(msg('m1', 1, [reply('First.', 2), reply(whole, 6)]))))).toEqual([1, 1])
      // A note keeps no empty lines: still the same words.
      const long = 'The trench is forty centimetres deep now.\n\nThe straw goes on tomorrow.'
      const flatNote = { ...carried, text: long.replace('\n\n', '\n \n') }
      const out = requestBoxes(boxes([], [read('m1', 1, 'First.', 2), flatNote]), thread(msg('m1', 1, [reply('First.', 2), reply(long, 4)])))
      expect(all(out).flatMap(says)).toEqual(['First.', long])
    })

    it('the same with its own words in another box: only the older ones are left to say, and they are', () => {
      const note = 'The north bed needs a deeper trench before the frost comes.'
      const whole = `Planted on Saturday, both of the beds.\n\n${EARLIER_LABEL.en} ${note}`
      const carried = { key: 'earlier-note', ackId: 'earlier-note', kind: 'update', messages: [], text: 'Planted on Saturday, both of the beds.', at: '', ack: null }
      const out = requestBoxes(boxes([], [read('m1', 1, 'First.', 2), carried]), thread(msg('m1', 1, [reply('First.', 2), reply(whole, 6)])))
      expect(all(out).flatMap(says)).toEqual(['First.', whole])
    })

    it('holding words, or a decision he made, that an unread update says are said by it alone', () => {
      const update = (text: string) => ({ key: 'description', ackId: 'description', kind: 'update', messages: [], text, at: at(6), ack: { id: 'description', at: at(6) } })
      const bare = { ...box('m1', at(1), null), waits: false }
      const texts = (b: unknown) => all(b).flatMap(says).filter(Boolean)
      expect(texts(requestBoxes(boxes([update('On it.')], [bare]), thread(msg('m1', 1, [reply('On it.', 6, 'working')]))))).toEqual(['On it.'])
      const made = { ...reply('Two shops.', 6, 'ask'), ask: 'Which shop?', acted: { at: at(7), how: 'choice' } }
      const decision = { key: 'decision', ackId: 'description', kind: 'decision', messages: [], text: 'Which day?', at: at(8), ack: null }
      const card = { ...(boxes([update('Two shops.')], [bare]) as object), decision } as never
      expect(texts(requestBoxes(card, thread(msg('m1', 1, [made]))))).toEqual(['Two shops.'])
    })

    it('one answer filed under two messages that the update repeats later is drawn once', () => {
      const update = { key: 'description', ackId: 'description', kind: 'update', messages: [], text: 'Both.', at: at(9), ack: { id: 'description', at: at(9) } }
      const t = thread(msg('m1', 1, [reply('Both.', 5)]), msg('m2', 3, [reply('Both.', 5)]))
      const out = requestBoxes(boxes([update], [read('m1', 1, 'Both.', 5), read('m2', 3, 'Both.', 5)]), t)
      expect(said(out).filter(([, x]) => x === 'Both.')).toHaveLength(1)
      expect(all(out).filter((b) => b.ack).map((b) => b.ack)).toEqual([{ id: 'description', at: at(9) }])
    })

    it('an answer of a message in view never moves behind Load earlier', () => {
      const s = (n: number) => `2026-01-01T12:00:${String(n).padStart(2, '0')}.000Z`
      const t = thread(msg('m1', 1), msg('m2', 3, [reply('Two.', 4), { ...reply('Dug.\n\nPlanted.', 1), at: s(2) }]))
      const out = requestBoxes(boxes([box('m2', at(3), 'Two.', at(4))], [box('m1', at(1), 'Planted.', s(1), true)]), t)
      expect((out as unknown as { open: M[] }).open.map(says)).toEqual([['Two.', 'Dug.\n\nPlanted.']])
    })

    it('with the switch off a question in the conversation list keeps the older words its stored reply carries', () => {
      const whole = `Planted on Saturday.\n\n${EARLIER_LABEL.en} The trench is dug.`
      const t = thread(msg('m1', 1, [reply(whole, 6)]))
      const out = withStoredReplies(boxes([], [{ ...box('m1', at(1), null), waits: false }]), t, storedAlone(false))
      expect(rows(out)).toEqual([['m1', whole, []]])
    })

    it('the whole of a reply stands under the message it is stored under, though another message\'s box has a part of it', () => {
      const s = (n: number) => `2026-01-01T12:00:${String(n).padStart(2, '0')}.000Z`
      const t = thread(msg('m1', 1), msg('m2', 3, [reply('Two.', 4), { ...reply('Dug.\n\nPlanted.', 1), at: s(2) }]))
      const out = requestBoxes(boxes([], [box('m1', at(1), 'Planted.', s(1), true), read('m2', 3, 'Two.', 4)]), t)
      expect(all(out).map(says)).toEqual([['Planted.'], ['Two.', 'Dug.\n\nPlanted.']])
    })

    it('a decision he made is what was said then, beside one he has not made', () => {
      const made = { ...reply('Two shops.', 3, 'ask'), ask: 'Which shop?', acted: { at: at(4), how: 'choice' } }
      const decision = { key: 'decision', ackId: 'description', kind: 'decision', messages: [], text: 'Which day?', at: at(6), ack: null }
      const card = { ...(boxes([], [read('m1', 1, 'Yes.', 2)]) as object), decision } as never
      expect(rows(requestBoxes(card, thread(msg('m1', 1, [reply('Yes.', 2), made]))))).toEqual([['m1', 'Yes.', ['Two shops.']]])
    })

    it('a read question the node only said "on it" to shows that, never that it has no answer', () => {
      expect(rows(requestBoxes(boxes([], [{ ...box('m1', at(1), null), waits: false }]), thread(msg('m1', 1, [reply('On it.', 2, 'working')]))))).toEqual([['m1', 'On it.', []]])
    })

    it('answers stand in time around the box\'s own, and before one still being written', () => {
      const t = thread(msg('m1', 1, [reply('Early.', 2), reply('Late.', 9)]))
      expect(says(all(requestBoxes(boxes([], [read('m1', 1, 'Mid.', 5)]), t))[0]!)).toEqual(['Early.', 'Mid.', 'Late.'])
      const live = { ...box('m1', at(1), null), live: true, waits: false }
      expect(says(all(requestBoxes(boxes([{ ...live, kind: 'answer' }]), t))[0]!)).toEqual(['Early.', 'Late.', undefined])
    })

    it('what he was answered before it asked him stands in the decision\'s box', () => {
      const ask = { ...reply('Two shops.', 5, 'ask'), ask: 'Which shop?' }
      const own = msg('m1', 1, [reply('Closed today.', 3), ask])
      const card = { decision: { key: 'decision', ackId: 'description', kind: 'decision', messages: [own], text: 'Two shops.', at: at(5), ack: null }, open: [], earlier: [] } as never
      expect(((requestBoxes(card, thread(own)) as unknown as { decision: M }).decision.more ?? []).map((r) => r.text)).toEqual(['Closed today.'])
    })

    it('beside a greyed picture, or the part of a box held above, no answer the picture shows is said again', () => {
      const more = [{ at: at(2), text: 'One.' }, { at: at(4), text: 'Three.' }]
      const was = { ...box('m1', at(1), 'One.', at(2)) } as unknown as M
      const now = { ...box('m1', at(1), 'Two.', at(3)), more } as unknown as M
      const stay = { whole: false, boxes: new Set(['m1']), seen: new Map([['m1', at(2)]]) }
      const out = withStayPictures([now] as never, stay as never, () => [was] as never) as unknown as M[]
      expect(out.map(says)).toEqual([['One.'], ['Two.', 'Three.']])
      expect(says(newPartOf(now as never, was as never) as unknown as M)).toEqual(['Two.', 'Three.'])
      // Only another answer came: it is drawn, and nothing it had.
      const grew = { ...was, more: [{ at: at(4), text: 'Three.' }] }
      expect(says(newPartOf(grew as never, was as never) as unknown as M)).toEqual(['Three.'])
      expect(newPartOf(was as never, was as never)).toBeNull()
    })

    it('one later answer kept under two messages stands once, under the one asked last; one the node said was wrong is a note', () => {
      const both = reply('Both.', 6)
      const t = thread(msg('m1', 1, [reply('One.', 2), both]), msg('m2', 3, [reply('Two.', 4), both]))
      expect(rows(requestBoxes(boxes([], [read('m1', 1, 'One.', 2), read('m2', 3, 'Two.', 4)]), t))).toEqual([['m1', 'One.', []], ['m2', 'Two.', ['Both.']]])
      const fixed = thread(msg('m1', 1, [{ ...reply('One.', 2), name: 'A1' }, { ...reply('Wrong.', 3), name: 'A2' }, { ...reply('Right.', 4), name: 'A3', replaces: 'A2', corrects: true }]))
      expect(notes(requestBoxes(boxes([], [read('m1', 1, 'One.', 2)]), fixed))).toEqual([['Wrong.', false], ['Right.', false]])
      const seen = thread({ ...(fixed as { messages: Array<{ replies: object[] }> }).messages[0]!, replies: (fixed as { messages: Array<{ replies: object[] }> }).messages[0]!.replies.map((r) => ({ ...r, acted: { at: at(5), how: 'ack' } })) })
      expect(notes(requestBoxes(boxes([], [read('m1', 1, 'One.', 2)]), seen))).toEqual([['Wrong.', true], ['Right.', false]])
    })

    // 2026-12-27, QA: "hot", then in the next turn "cold" and "hot" again: the cold one was drawn last, as if it stood.
    it.each([['a turn after the first', 5], ['the turn of the first', 2]])('an answer corrected and then said again, in %s: the words that stand are drawn last, of the time they were said again', (_when, h) => {
      const fix = (name: string, text: string, replaces: string) => ({ ...reply(text, h), name, replaces, corrects: true })
      const t = thread(msg('m1', 1, [{ ...reply('Hot.', 2), name: 'A1' }, fix('A2', 'Cold.', 'A1'), fix('A3', 'Hot.', 'A2')]))
      const w = besideOwn(all(requestBoxes(boxes([], [read('m1', 1, 'Hot.', 2)]), t))[0] as never), own = ownWords(all(requestBoxes(boxes([], [read('m1', 1, 'Hot.', 2)]), t))[0] as never)
      expect([...w.before, own, ...w.after].map((x) => [x.text, x.at])).toEqual([['Cold.', at(h)], ['Hot.', at(h)]])
      // The user's message keeps the answer at its turn's end, a moment before the reply was stored.
      const early = '2026-01-01T01:59:59.000Z', b = all(requestBoxes(boxes([], [{ ...read('m1', 1, 'Hot.', 2), at: early } as never]), t))[0] as never
      if (h > 2) expect([...besideOwn(b).before, ownWords(b)].map((x) => x.text)).toEqual(['Cold.', 'Hot.'])
    })

    // Shape: two messages in a row, an answer marked "on it" to each, news, then one answer to both.
    it('an answer the agent marked "on it" or "update" stands whole in its time place, and so does the news around it until the user acknowledged a long run of it', () => {
      const said = (name: string, text: string, h: number, kind: string, more: object = {}) => ({ ...reply(text, h, kind), name, from: 'answer', said: true, ...more })
      const own = [msg('m1', 1, [said('F1', 'The first bed drains.', 2, 'working')]), msg('m2', 3, [
        said('G1', 'The second bed floods.', 4, 'working'), { ...reply('Digging.', 5, 'update'), name: 'G2' }, { ...reply('Dug half.', 6, 'update'), name: 'G3' }, { ...reply('On it.', 7, 'working'), name: 'G4' }, { ...reply('Nearly.', 7, 'working'), at: '2026-01-01T07:30:00.000Z', name: 'G4b' },
        { ...reply('Both beds are fixed.', 8), name: 'G5', from: 'answer', for: [1], replaces: 'F1' }])]
      const b = { ...box('m2', at(1), 'Both beds are fixed.', at(8)), key: 'm1', messages: own }
      const out = requestBoxes(boxes([b]), thread(...own))
      expect((open(out) as M[]).map((x) => x.messages.map((m) => m.id))).toEqual([['m1'], ['m2']])
      const all = [...(out as unknown as { earlier: M[] }).earlier, ...(open(out) as M[])].flatMap((x) => { const w = besideOwn(x as never); return [...w.before, ownWords(x as never), ...w.after] as unknown as Array<{ text?: string; note?: true }> })
      // Nothing read: every word stands.
      const words = ['The first bed drains.', 'The second bed floods.', 'Digging.', 'Dug half.', 'On it.', 'Nearly.', 'Both beds are fixed.']
      expect(all.map((x) => [x.text, !!x.note])).toEqual(words.map((w) => [w, false]))
      // Acknowledged: the long run of news goes behind one row, the answers stay. Read by nobody's press: nothing does.
      const actedAs = (how: string) => own.map((m) => ({ ...m, readAt: at(4), replies: m.replies.map((r) => ({ ...(r as object), acted: { at: at(9), how } })) }))
      expect(notes(requestBoxes(boxes([], [{ ...b, ack: null, messages: actedAs('done') }]), thread(...actedAs('done')))).some(([, n]) => n)).toBe(false)
      const acted = actedAs('ack')
      const read1 = requestBoxes(boxes([], [{ ...b, ack: null, messages: acted }]), thread(...acted))
      const now = (read1 as unknown as { earlier: M[] }).earlier.flatMap((x) => { const w = besideOwn(x as never); return [...w.before, ownWords(x as never), ...w.after] as unknown as Array<{ text?: string; note?: true }> })
      expect(now.map((x) => x.text)).toEqual(words)
      expect(inRuns(now).map((x) => (Array.isArray(x) ? x.length : x.text))).toEqual(['The first bed drains.', 'The second bed floods.', 4, 'Both beds are fixed.'])
      expect(inRuns(now.filter((x) => x.text !== 'Nearly.')).every((x) => !Array.isArray(x))).toBe(true)
      // An answer whose slot was written again is still one he was given.
      const again = thread(msg('m1', 1, [said('A1', 'Dig in May.', 2, 'update'), said('A2', 'Plant in June.', 3, 'answer', { replaces: 'A1' })]))
      expect(notes(requestBoxes(boxes([box('m1', at(1), 'Plant in June.', at(3))]), again))).toEqual([['Dig in May.', false]])
    })

    // Requests are kept separate even when there are only two of them (decided 2026-12-24).
    it('two Requests are never on one card, answered or not; lines with nothing in between are one Request', () => {
      const made = (id: string, h: number, replies: unknown[] = []) => ({ ...msg(id, h, replies), req: h, asks: `Request ${id}?` })
      const wait = (own: unknown[]) => ({ ...box('m1', at(1), null), messages: own })
      const ids = (b: unknown) => (open(b) as M[]).map((x) => [x.messages.map((m) => m.id).join('+'), x.text ?? null])
      const two = [made('m1', 1), made('m2', 3)]
      expect(ids(requestBoxes(boxes([wait(two)]), thread(...two)))).toEqual([['m1', null], ['m2', null]])
      const told = [made('m1', 1, [reply('Looking at the first.', 2, 'working')]), made('m2', 3)]
      expect(ids(requestBoxes(boxes([wait(told)]), thread(...told)))).toEqual([['m1', 'Looking at the first.'], ['m2', null]])
      const row = [{ ...msg('m1', 1), req: 1 }, { ...msg('m2', 2), req: 2 }]
      expect(ids(requestBoxes(boxes([wait(row)]), thread(...row)))).toEqual([['m1+m2', null]])
      expect([...new Set(requestHeads(thread(...row)).values())].map((h) => [h.id, h.n, h.times])).toEqual([['m1', 0, 1]])
    })

    // Seen 2026-12-24: a card said there was something to read but showed no message. Read by the old mark of its message, unread by its reply.
    it('what the head asks him to read is in view, with a key of its own; nothing he read comes with it', () => {
      const r = (id: string, text: string, h: number) => ({ ...reply(text, h), filedAt: at(h), id })
      const t = { ...(thread({ ...msg('m1', 1, [r('rp-000000000001', 'Old.', 2)]), req: 1 }, { ...msg('m2', 3, [r('rp-000000000002', 'New.', 4)]), req: 2 }) as object), status5: { thread: 'read', messages: { 'rp-000000000001': 'acknowledged', 'rp-000000000002': 'read' }, boxes: {} } } as never
      const out = requestBoxes(boxes([], [read('m1', 1, 'Old.', 2), read('m2', 3, 'New.', 4)]), t, conversationsOf(t))
      expect(said(out)).toEqual([['m1', 'Old.'], ['m2', 'New.']])
      expect((open(out) as Array<B & { unread?: true }>).map((b) => [b.key, b.unread, b.ack])).toEqual([['m2', true, { id: '#2 A1', at: at(4), words: 'New.' }]])
      const seen = { ...(t as object), status5: { thread: 'read', messages: { 'rp-000000000001': 'acknowledged', 'rp-000000000002': 'acknowledged' }, boxes: {} } } as never
      const quiet = requestBoxes(boxes([], [read('m1', 1, 'Old.', 2), read('m2', 3, 'New.', 4)]), seen, conversationsOf(seen))
      expect(open(quiet)).toEqual([])
    })

    it('news kept under an answered question stands on its card, and one press reads every reply drawn there, wherever each is kept', () => {
      const r = (id: string, name: string, text: string, h: number, kind = 'update') => ({ ...reply(text, h, kind), filedAt: at(h), id, name })
      const m = (id: string, h: number, req: number, replies: unknown[]) => ({ ...msg(id, h, replies), req, via: 'chat' })
      const five = [r('rp-000000000001', 'A1', 'First.', 4), r('rp-000000000002', 'A2', 'Second.', 5), r('rp-000000000003', 'A3', 'Third.', 6), r('rp-000000000004', 'A4', 'Fourth.', 7), { ...r('rp-000000000005', 'A5', 'The end.', 8), from: 'summary' }]
      const t = { ...(thread({ ...m('tm-aaaaaa', 2, 1, [r('rp-000000000009', 'A1', 'The end.', 8)]), readAt: at(9), answer: { text: 'Long ago.', at: at(2) } }, { ...m('tm-bbbbbb', 3, 2, five), answer: { text: 'Fourth.', at: at(7) } }) as object),
        reply: 'The end.', replyAt: at(8), createdAt: at(1), updatedAt: at(8), status5: { thread: 'read', messages: Object.fromEntries(['rp-000000000001', 'rp-000000000002', 'rp-000000000003', 'rp-000000000004', 'rp-000000000005', 'rp-000000000009'].map((id) => [id, 'read'])), boxes: {} } } as never
      const update = { key: 'description', ackId: 'description', kind: 'update', messages: [], text: 'The end.', at: at(8), ack: { id: 'description', at: at(8) } }
      const out = requestBoxes(boxes([box('tm-bbbbbb', at(3), 'Fourth.', at(7)), update], [box('tm-aaaaaa', at(2), 'Long ago.', at(2), true)]), t, conversationsOf(t))
      expect(open(out).filter((b) => !b.messages.length)).toEqual([])
      const last = open(out).find((b) => b.key === 'tm-bbbbbb') as never
      expect(rows({ open: [last], earlier: [] } as never)[0]![2]).toEqual(['First.', 'Second.', 'Third.', 'The end.'])
      const pressed = pressedReplies(t as never, acksOf(last))
      expect(pressed.replies.map((x) => `${x.req}/${x.name}`).sort()).toEqual(['1/A1', '2/A1', '2/A2', '2/A3', '2/A4', '2/A5'])
      // The same words of another turn are another answer: a press that does not name it leaves it.
      const later = { ...(t as { messages: Array<{ replies: Array<{ at: string }> }> }) }
      later.messages = [{ ...later.messages[0]!, replies: [{ ...later.messages[0]!.replies[0]!, at: at(1) }] }, later.messages[1]!]
      expect(pressedReplies(later as never, acksOf(last).filter((a) => !a.id.startsWith('#1 '))).replies.map((x) => x.req)).not.toContain(1)
    })

    it('what the node said on a thread it opened, before he wrote, stands with its first post', () => {
      const t = { ...(thread(msg('m1', 5, [reply('Yes.', 6)])) as object), opener: { at: at(1), text: 'Frost tonight.', replies: [{ ...reply('Covered the roses.', 2), name: 'A1' }, { ...reply('Looking.', 3, 'working'), name: 'A2' }] } } as never
      const post = { key: 'opener', ackId: 'opener', kind: 'opener', messages: [], text: 'Frost tonight.', at: at(1), ack: null }
      const out = requestBoxes(boxes([box('m1', at(5), 'Yes.', at(6))], [post]), t)
      expect(rows(out)[0]).toEqual(['', 'Frost tonight.', ['Covered the roses.', 'Looking.']])
      expect(notes(out)).toEqual([['Covered the roses.', false], ['Looking.', false]])
    })

    it('a decision he has not made is no answer', () => {
      const ask = { ...reply('Two shops.', 5, 'ask'), ask: 'Which shop?' }
      const decision = { key: 'decision', ackId: 'description', kind: 'decision', messages: [], text: 'Pick one.', at: at(5), ack: null }
      const card = { ...(boxes([], [read('m1', 1, 'Yes.', 4)]) as object), decision } as never
      const t = { ...(thread(msg('m1', 1, [reply('Yes.', 4), ask])) as object), state: 'needs' } as never
      expect(rows(requestBoxes(card, t))).toEqual([['m1', 'Yes.', []]])
    })
  })

  it('one reply filed under two messages a second or two apart is said once; the same words after he wrote again are another', () => {
    const s = (n: number) => `2026-01-01T12:00:${String(n).padStart(2, '0')}.000Z`
    // The card's copy under one, and the thread's under the other.
    const pair = (asked2: string) => requestBoxes(boxes([], [box('m1', at(9), 'Ten.', s(5), true), { ...box('m2', asked2, null), waits: false }]), thread(msg('m1', 9), { ...msg('m2', 10), at: asked2, replies: [{ ...reply('Ten.', 1), at: s(7) }] }))
    expect(said(pair(at(10)))).toEqual([['m1', 'Ten.'], ['m2', null]])
    expect(said(pair(s(6)))).toEqual([['m1', 'Ten.'], ['m2', 'Ten.']])
    // Two the card draws itself are two turns' replies.
    const two = boxes([box('m1', at(9), 'Done.', s(5)), box('m2', at(10), 'Done.', s(7))])
    expect(said(requestBoxes(two, thread(msg('m1', 9), msg('m2', 10))))).toEqual([['m1', 'Done.'], ['m2', 'Done.']])
  })

  it('of a question and his "ok, thanks" with one answer: the answer once, and his word in its box', () => {
    const [a, w] = [{ ...msg('m1', 9), req: 1 }, { ...msg('m2', 10), text: 'ok', reactsTo: { req: 1 } }]
    const t = thread(a, w), thanks = { ...box('m2', at(10), 'Ten.', at(12)), messages: [w] }
    expect(said(requestBoxes(boxes([{ ...box('m1', at(9), 'Ten.', at(12)), messages: [a] }, thanks]), t))).toEqual([['m1+m2', 'Ten.']])
  })

  // Review of 2026-12-26: each word is placed by itself, two in a row share a box of the card.
  const word = (id: string, h: number, req: number, extra: object = {}) => ({ ...msg(id, h), text: `thanks ${id}`, reactsTo: { req }, ...extra })
  const ask = (id: string, h: number, req: number) => ({ ...msg(id, h), req })
  const quiet = (...ms: Array<{ id: string; at: string }>) => ({ ...box(ms[0]!.id, ms[0]!.at, null, ms[0]!.at, true), messages: ms })
  const holds = (ms: unknown[], open: unknown[], decision: unknown = null) => {
    const b = requestBoxes({ decision, open, earlier: [] } as never, thread(...ms))
    return [...(b.decision ? [b.decision] : []), ...b.open].map((x) => x.messages.map((m) => m.id).join('+'))
  }
  it('two words in a row, on two Requests, stand each in its own; a question that waits in their box stays', () => {
    const [a, b, c] = [ask('m1', 9, 1), ask('m2', 10, 2), ask('m5', 15, 3)], [x, y] = [word('m3', 13, 1), word('m4', 14, 2, { re: 'm2' })]
    const answered = [{ ...box('m1', at(9), 'Ten.', at(11)), messages: [a] }, { ...box('m2', at(10), 'Two.', at(12)), messages: [b] }]
    expect(holds([a, b, x, y], [...answered, quiet(x, y)])).toEqual(['m1+m3', 'm2+m4'])
    expect(holds([a, b, x, y, c], [...answered, quiet(x, y, c)])).toEqual(['m1+m3', 'm2+m4', 'm5'])
  })
  it('a word said in no box is about what he had asked before it: what he asks next in that Request is no home of it', () => {
    const [a, x, b] = [ask('m1', 9, 1), word('m2', 12, 1), ask('m3', 13, 1)]
    expect(holds([a, x, b], [{ ...box('m1', at(9), 'Ten.', at(11)), messages: [a] }, quiet(x), { ...box('m3', at(13), 'Two.', at(14)), messages: [b] }])).toEqual(['m1+m2', 'm3'])
  })
  it('a word on the answer an open decision of its Request stands under is in that box', () => {
    const [a, x] = [ask('m1', 9, 1), word('m2', 12, 1)]
    expect(holds([a, x], [quiet(x)], { ...box('m1', at(9), 'Which bed?', at(13)), kind: 'decision', ack: null, messages: [a] })).toEqual(['m1+m2'])
  })

  it('what he writes after his "ok, thanks" is still under the question, whichever name its box has', () => {
    const t = thread({ ...msg('m1', 9), req: 1 }, { ...msg('m2', 13), reactsTo: { req: 1 } }) as unknown as { messages: Array<{ id: string }> }
    for (const ackId of ['m1', 'description']) {
      const first = { ...box('m1', at(9), 'Ten.', at(12), true), ackId, messages: [t.messages[0]!] }
      const thanks = { ...box('m2', at(13), null, at(13), true), kind: 'waiting', messages: [t.messages[1]!] }
      const [one, ...more] = requestBoxes(boxes([first, thanks]), t as never).open
      expect([one!.messages.map((m) => m.id), more.length]).toEqual([['m1', 'm2'], 0])
      expect(boxRefOf(one!, t.messages).re).toBe('m1')
    }
  })
})
