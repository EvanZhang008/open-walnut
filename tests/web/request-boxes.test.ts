/** The boxes of a card drawn as Requests (web/src/components/org/request-one-answer.ts requestBoxes): made-up threads only. */
import { describe, expect, it } from 'vitest'
import { requestBoxes } from '../../web/src/components/org/request-one-answer'
import { readsWithOf } from '../../web/src/components/org/thread-card-boxes-model'

const box = (id: string, asked: string, text: string | null, at = '2026-01-01T12:00:00.000Z', read = false) => ({
  key: id, ackId: id, kind: text ? 'answer' : 'waiting', messages: [{ id, at: asked, text: `asks ${id}` }], asked, at: text ? at : asked,
  ack: text && !read ? { id, at } : null, ...(text ? { text } : {}),
})
const boxes = (open: unknown[], earlier: unknown[] = []) => ({ decision: null, open, earlier }) as never
type B = { key: string; ack: unknown; answeredWith?: string; text?: string; messages: Array<{ id: string }> }
const open = (b: unknown): B[] => (b as { open: B[] }).open

/** Every answer the thread keeps stands under the message it answers, once (2026-12-24, QA on his threads). */
describe('the boxes of a card drawn as Requests', () => {
  const at = (h: number) => `2026-01-01T${String(h).padStart(2, '0')}:00:00.000Z`
  const reply = (text: string, h: number, kind = 'answer') => ({ name: 'A1', at: at(h), filedAt: 'x', kind, text, from: 'summary' })
  const msg = (id: string, h: number, replies: unknown[] = []) => ({ id, at: at(h), text: `asks ${id}`, replies })
  const thread = (...messages: unknown[]) => ({ id: 'th-1', title: 'Tulips', state: 'answered', messages }) as never
  const said = (b: unknown) => { const c = b as { open: B[]; earlier: B[] }; return [...c.earlier, ...c.open].map((x) => [x.messages.map((m) => m.id).join('+'), x.answeredWith ? `with ${x.answeredWith}` : x.text ?? null]) }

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

  it('a question with holding words alone still waits, where it was', () => {
    const card = boxes([box('m1', at(9), null)])
    expect(requestBoxes(card, thread(msg('m1', 9, [reply('On it.', 10, 'working')])))).toBe(card)
  })

  it('of an answer the card draws and the same one filled in from the thread, the card\'s is whole, though asked before', () => {
    const t = thread(msg('m1', 9, [reply('Ten.', 12)]), msg('m3', 11, [reply('Ten.', 12)]))
    const out = requestBoxes(boxes([box('m1', at(9), 'Ten.', at(12))], [{ ...box('m3', at(11), null), waits: false }]), t)
    expect(said(out)).toEqual([['m3', 'with m1'], ['m1', 'Ten.']])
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

  it('an update that is only holding words answers nothing: the question still waits', () => {
    const update = { key: 'description', ackId: 'description', kind: 'update', messages: [], text: 'On it.', at: at(10), ack: null }
    const card = boxes([box('m1', at(9), null), update])
    expect(requestBoxes(card, thread(msg('m1', 9, [reply('On it.', 10, 'working')])))).toBe(card)
  })
})
