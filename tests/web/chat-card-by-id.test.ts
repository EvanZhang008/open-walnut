/**
 * A card in the chat is the stored reply its row names by id, and says what the server says of that reply
 * (web/src/components/sessions/chat-card-stored-reply.ts cardReplyOf, chat-thread-card-model.ts partStandingOf). Its words and
 * its time find nothing: a reply that was joined, moved, replaced or grew since is the one the store's own records lead to. A row
 * from before the ids has the one reply filed at the very time its turn filed it; nothing found is never read. Invented garden data.
 */
import { describe, expect, it } from 'vitest'
import { status5Of } from '../../src/core/org/thread-status5'
import type { OrgThread } from '../../web/src/api/org-threads'
import { cardGreyOf } from '../../web/src/components/sessions/chat-thread-card-grey'
import { NOTHING_WORD, answeredItsAsk, keepsReply, saidKeysOf, type PartRow } from '../../web/src/components/sessions/chat-card-stored-reply'
import { olderFolded } from '../../web/src/components/sessions/card-rows'
import { filedOn, lightPartOf, partStandingOf, type PartStanding } from '../../web/src/components/sessions/chat-thread-card-model'

const NOW = Date.parse('2026-01-05T12:00:00.000Z')
const at = (min: number) => new Date(NOW - min * 60_000).toISOString()
const ID = (n: number) => `rp-0b1d0000000${n}`
type R = Record<string, unknown> & { id: string }
const reply = (n: number, min: number, text: string, more: object = {}): R => ({ id: ID(n), name: `A${n}`, kind: 'answer', from: 'answer', at: at(min), filedAt: at(min), placed: true, text, ...more })
const ask = (n: number, min: number, text: string, more: object = {}): R => reply(n, min, text, { kind: 'ask', from: 'ask', ask: text, options: ['Moss green', 'Slate blue'], ...more })
/** A thread with one message of his per list of replies, as the server serves it. */
const thread = (lists: R[][], over: object = {}): OrgThread => {
  const t = {
    id: 'th-0b1d00000001', title: 'Beds', titled: true, state: 'answered', tno: 1, createdAt: at(120), updatedAt: at(1), ...over,
    messages: lists.map((replies, i) => ({ id: `tm-0b1d0000000${i + 1}`, at: at(119 - i), text: `Bed ${i + 1}?`, via: 'chat', by: 'human', readsNothing: true, req: i + 1, round: 'A', replies })),
  }
  return { ...t, status5: status5Of(t as never, NOW) } as unknown as OrgThread
}
/** The card of a row far from any reply's time, so only what its entry says can find one. */
const card = (t: OrgThread, row: Partial<PartRow>): PartStanding => partStandingOf(t, new Set(), NOW, { at: at(90), streaming: false, ...row }, { closed: true }, true)
const greyOf = (s: PartStanding) => cardGreyOf(s.foot!, { replied: s.how === 'replied', pressed: false, read: s.foot === 'read', acknowledged: s.how === 'acknowledged', word: s.word, mark: null, earlier: false, boxFiledAt: null, noBox: !!s.noBox })
const his = (how: string, more: object = {}) => ({ acted: { at: at(2), how, ...more } })

describe('the reply a card is: by its id', () => {
  const t = thread([[reply(1, 40, 'Bed one is dug.'), reply(2, 30, 'Bed one is watered.')], [reply(3, 20, 'Bed one is dug.')]])

  it('whatever its words and its time, and the same words elsewhere are another reply', () => {
    for (const n of [1, 2, 3]) {
      const s = card(t, { replies: [ID(n)] })
      expect(s, ID(n)).toMatchObject({ foot: 'ack', of: ID(n), said: { status: 'read' }, answer: { replies: [{ id: ID(n) }] } })
      expect(greyOf(s)).toBeNull()
    }
  })

  it('his act on one is said by its card alone', () => {
    const one = thread([[reply(1, 40, 'Bed one is dug.', his('ack')), reply(2, 30, 'Bed one is watered.')], [reply(3, 20, 'Bed one is dug.')]])
    expect(card(one, { replies: [ID(1)] })).toMatchObject({ foot: 'read', how: 'acknowledged' })
    expect(greyOf(card(one, { replies: [ID(1)] }))).toMatchObject({ labelled: true })
    for (const n of [2, 3]) expect(card(one, { replies: [ID(n)] }).foot).toBe('ack')
  })

  it('joined into another: the one that holds its words now', () => {
    const joined = thread([[reply(2, 30, 'Bed one is dug and watered.', { tookIds: [ID(1)] })]])
    expect(card(joined, { replies: [ID(1)] })).toMatchObject({ foot: 'ack', of: ID(2), answer: { replies: [{ id: ID(2) }] } })
    const read = thread([[reply(2, 30, 'Bed one is dug and watered.', { tookIds: [ID(1)], ...his('ack') })]])
    expect(card(read, { replies: [ID(1)] })).toMatchObject({ foot: 'read', how: 'acknowledged' })
  })

  it('with the cards going by their boxes: the message its turn answered, though the reply was stored a moment later', () => {
    const turnAt = at(40), stored = new Date(Date.parse(turnAt) + 55).toISOString(), words = 'Bed one is dug.'
    const t = thread([[reply(1, 40, words, { at: stored, filedAt: stored })]])
    Object.assign(t.messages[0]!, { answer: { text: words, at: turnAt, part: true, filedAt: stored } })
    const by = (row: Partial<PartRow>) => partStandingOf(t, new Set(), NOW, { at: at(41), streaming: false, turnAt, ...row }, { closed: true }).foot
    expect(by({ replies: [ID(1)] })).toBe('ack')
    // The turn filed another answer there too: its time says which box is which of neither.
    expect(by({ replies: [ID(1)], beside: [ID(2)] })).not.toBe('ack')
  })
  it('grown, or under another message of his since: the same id, the same reply', () => {
    const grown = thread([[], [reply(1, 5, 'Bed one is dug. The edge is laid as well.')]])
    expect(card(grown, { replies: [ID(1)], turnAt: at(40) })).toMatchObject({ foot: 'ack', of: ID(1) })
  })

  it('moved to another thread: that thread keeps it, and here the card says the thread\'s state, not read', () => {
    const there = thread([[reply(1, 40, 'Bed one is dug.')]], { id: 'th-0b1d00000002' })
    const here = thread([[reply(2, 30, 'Bed one is watered.', his('ack'))]])
    expect([keepsReply(there, [ID(1)]), keepsReply(here, [ID(1)])]).toEqual([true, false])
    const s = card(here, { replies: [ID(1)] })
    expect(s).toEqual({ answer: null, foot: 'kept' })
    expect(greyOf(s), 'never grey by itself').toBeNull()
  })

  it('two answers of one turn as one card: open while one of them is, its Acknowledge reads both', () => {
    const s = card(t, { replies: [ID(1), ID(3)] })
    expect([s.answer!.ack!.id, ...(s.answer!.also ?? []).map((k) => k.id)]).toEqual(['#1 A1', '#2 A3'])
    const half = thread([[reply(1, 40, 'Bed one is dug.', his('ack'))], [reply(3, 20, 'Bed two is dug.')]])
    expect(card(half, { replies: [ID(1), ID(3)] })).toMatchObject({ foot: 'ack', answer: { ack: { id: '#2 A3' } } })
  })

  it('a card line that names its Request is the reply filed under it', () => {
    expect(card(t, { replies: [ID(1)], beside: [ID(3)], of: { continues: [2] } }).of).toBe(ID(3))
    expect(card(t, { replies: [ID(1)], beside: [ID(3)] }).of, 'one that names none').toBe(ID(1))
    expect(card(t, { beside: [ID(3)] }).of, 'the turn\'s one other answer').toBe(ID(3))
    expect(card(t, { beside: [ID(1), ID(3)] }), 'nothing says which of two').toEqual({ answer: null, foot: 'kept' })
  })

  it('two parts of one turn: the last names the reply, the one above follows it', () => {
    const row = { replies: [ID(1)], turnAt: at(40) }, below = saidKeysOf(t, { at: at(90), streaming: false, ...row })
    const upper = card(t, { ...row, below })
    expect(upper).toMatchObject({ foot: 'kept', of: ID(1), said: { status: 'read' } })
    expect([upper.answer, greyOf(upper)]).toEqual([null, null])
    const read = thread([[reply(1, 40, 'Bed one is dug.', his('ack'))]])
    expect(card(read, { ...row, below })).toMatchObject({ foot: 'read', how: 'acknowledged' })
    // Said by another turn below: this one is a card of its own.
    expect(card(t, { ...row, below: [`${Date.parse(at(10))}|${ID(1)}`] }).foot).toBe('ack')
  })

  it('a row that has two entries of the thread: the one that says what its turn filed', () => {
    expect(filedOn([{ id: 'th-1', title: 'Beds' }, { id: 'th-1', replies: [ID(1)], turnAt: at(40) }], 'th-1')).toEqual({ replies: [ID(1)], turnAt: at(40) })
    // Two threads one turn answered, merged since: each part has what was filed on the thread it named.
    const merged = [{ id: 'th-1', replies: [ID(1)] }, { id: 'th-2', replies: [ID(2)] }]
    expect(['th-1', 'th-2', 'th-3'].map((named) => filedOn(merged, 'th-1', named).replies)).toEqual([[ID(1)], [ID(2)], [ID(1)]])
    expect(filedOn([{ id: 'th-1', turnAt: at(40) }], 'th-2')).toEqual({})
  })
})

describe('a row from before the ids', () => {
  const t = thread([[reply(1, 40, 'Bed one is dug.'), reply(2, 30, 'Bed one is watered.')], [reply(3, 30, 'Bed two is dug.')]])
  it('is the one reply filed at the very time its turn filed it', () => {
    expect(card(t, { turnAt: at(40) })).toMatchObject({ foot: 'ack', of: ID(1) })
    expect(card(t, { at: at(40) }), 'filed from the row itself').toMatchObject({ foot: 'ack', of: ID(1) })
  })
  it('two at that time, or none, a millisecond off too: the thread\'s state and not read, though all of it is', () => {
    const read = thread([[reply(1, 40, 'Bed one is dug.', his('ack')), reply(2, 30, 'Bed one is watered.', his('ack'))], [reply(3, 30, 'Bed two is dug.', his('ack'))]])
    for (const x of [t, read]) for (const row of [{ turnAt: at(30) }, { turnAt: new Date(Date.parse(at(40)) + 1).toISOString() }, {}]) {
      const s = card(x, row)
      expect(s.of, JSON.stringify(row)).toBeUndefined()
      expect([s.foot === 'read', s.answer?.ack ?? null, greyOf(s)]).toEqual([false, null, null])
    }
  })
})

describe('a reply says which row wrote it', () => {
  const t = thread([[reply(1, 40, 'Bed one is dug.', { write: 'msg-1' }), reply(2, 30, 'Bed one is watered.', { write: 'msg-2' })], [reply(3, 30, 'Bed two is dug.', { write: 'msg-2' })]])
  it('a row nothing names a reply for: the one it wrote; of several, the one its line names', () => {
    expect(card(t, { id: 'msg-1' })).toMatchObject({ foot: 'ack', of: ID(1) })
    expect(card(t, { id: 'msg-2' }).of).toBeUndefined()
    expect(card(t, { id: 'msg-2', of: { continues: [2] } }).of).toBe(ID(3))
    expect(card(t, { id: 'msg-9' })).toEqual({ answer: null, foot: 'kept' })
  })
  it('the ids of the row\'s own turn stand; those of a turn below it give way to its own', () => {
    expect(card(t, { id: 'msg-2', replies: [ID(3)], beside: [ID(2)] }).of).toBe(ID(3))
    expect(card(t, { id: 'msg-1', replies: [ID(2)] }).of).toBe(ID(1))
    expect(card(t, { id: 'msg-0', replies: [ID(2)] }).of, 'one that wrote none').toBe(ID(2))
  })
})

describe('what a card says is what the server says of its reply', () => {
  it('a line that says the work goes on, and does not say it asks nothing: his to read, with its Acknowledge', () => {
    const t = thread([[reply(1, 40, 'Half of the bed is dug.')]], { state: 'working' }), s = card(t, { replies: [ID(1)] })
    expect(s).toMatchObject({ foot: 'ack', said: { status: 'read' } })
    expect(lightPartOf({ closed: true, tag: { thread: t.id, state: 'working' } }, 'Half of the bed is dug.', s)).toBe(false)
    // Acknowledged, it greys where it stands, a full card still.
    const read = card(thread([[reply(1, 40, 'Half of the bed is dug.', his('ack'))]], { state: 'working' }), { replies: [ID(1)] })
    expect(lightPartOf({ closed: true, tag: { thread: t.id, state: 'working' } }, 'Half of the bed is dug.', read)).toBe(false)
  })

  it('one that asks nothing of him: its quiet word, no tick', () => {
    const s = card(thread([[reply(1, 40, 'I dig the bed next.', { kind: 'update', from: 'told', acted: { at: at(40), how: 'told' } })]], { state: 'working' }), { replies: [ID(1)] })
    expect(s).toMatchObject({ foot: 'read', how: 'read', word: NOTHING_WORD })
    expect(greyOf(s)).toMatchObject({ labelled: false, word: NOTHING_WORD })
  })

  it.each(['legacy', 'done'])('a question that ended (%s) with no act of his on it: never "Acknowledged", nor a tick', (how) => {
    const t = thread([[ask(1, 40, 'Which paint for the shed?', { acted: { at: at(30), how } }), ask(2, 30, 'Slate blue is washable: does the shed get it?')]], { state: 'needs' })
    const s = card(t, { replies: [ID(1)] })
    expect(t.status5!.messages[ID(1)]).toBe('acknowledged')
    expect(s).toMatchObject({ foot: 'read', how: 'read' })
    expect(greyOf(s)?.labelled ?? false).toBe(false)
    expect(card(t, { replies: [ID(2)] }).foot, 'the newer one asks him').not.toBe('read')
  })
  it('one asked anew says so, in the words the page has', () => {
    const t = thread([[ask(1, 40, 'Which paint for the shed?', his('legacy')), ask(2, 30, 'Slate blue is washable: does the shed get it?')]], { state: 'needs' })
    expect(card(t, { replies: [ID(1)] }).word).toMatch(/question|Asked again/)
  })
  it('one asked anew under a later message of his says so too: the write that filed the new question ended it', () => {
    const over = (at0: string) => [[ask(1, 40, 'Which paint for the shed?', { acted: { at: at0, how: 'legacy' } })], [ask(2, 30, 'Slate blue is washable: does the shed get it?')]]
    const newer = ask(2, 30, '').filedAt
    expect(card(thread(over(newer), { state: 'needs' }), { replies: [ID(1)] }).word).toBe('Replaced by a newer question')
    // Taken back a while before another one came: no question took its place.
    expect(card(thread(over(at(35)), { state: 'needs' }), { replies: [ID(1)] }).word).toBe('No longer asked')
  })
  it('his answer to the question a card asked, on it or in words of his own, and no other end of it', () => {
    const over = (acted?: object) => answeredItsAsk(thread([[ask(1, 40, 'Which paint for the shed?', acted)]]), { at: at(90), streaming: false, replies: [ID(1)] })
    expect(['choice', 'reply', 'ack', 'legacy'].map((how) => over(his(how)))).toEqual([true, true, false, false])
    expect(over()).toBe(false)
  })
  it('one he chose on, or wrote back on, reads Replied', () => {
    for (const how of ['choice', 'reply']) expect(card(thread([[ask(1, 40, 'Which paint for the shed?', his(how))]]), { replies: [ID(1)] }), how).toMatchObject({ foot: 'read', how: 'replied' })
  })
  it('one he snoozed waits, with its time', () => {
    const until = new Date(NOW + 3_600_000).toISOString()
    expect(card(thread([[reply(1, 40, 'Bed one is dug.', { snoozed: { at: at(3), until } })]]), { replies: [ID(1)] }).said).toMatchObject({ status: 'wait', until })
  })
})

describe('one of the turn\'s replies is not on this thread any more: the one that is left is not taken for it', () => {
  const both = { replies: [ID(1)], beside: [ID(2)], turnAt: at(40) }

  it('the other left with a split: its card says nothing and presses nothing, read or not', () => {
    for (const act of [{}, his('ack')]) {
      const t = thread([[reply(1, 40, 'Bed one is dug.', act)]])
      const s = card(t, { ...both, of: { continues: [2] } })
      expect(s.answer).toBeNull()
      expect(s.foot).toBe('kept')
      expect(card(thread([[reply(2, 40, 'Bed two is raked.', act)]]), both), 'its own left').toEqual({ answer: null, foot: 'kept' })
    }
  })

  it('and its row does not fold as handled', () => {
    const t = thread([[reply(1, 40, 'Bed one is dug.', his('ack'))]])
    const older = [{ key: 0, thread: t.id, words: 'Bed two is raked.', span: { from: Date.parse(at(41)), to: Date.parse(at(40)) }, again: [], oneTurn: false }]
    const rows = (over: object) => [{ role: 'assistant', text: 'x', timestamp: at(41), msgId: 'msg-1', wrote: [{ id: t.id, title: 'Beds', ...over }] }]
    const folds = (over: object) => olderFolded(older as never, rows(over) as never, [t]).handled
    expect(folds({ replies: [ID(1)], turnAt: at(40) }), 'all of the row is here and handled').toEqual([0])
    expect(folds(both)).toEqual([])
  })

  it('a row from before the ids that may be either of two is not told by the box of its time', () => {
    const a = (min: number, text: string) => ({ answer: { text, at: at(min), part: true, filedAt: at(min) } })
    for (const act of [{}, his('ack')]) {
      const t = thread([[reply(1, 40, 'Bed one is dug.'), reply(3, 10, 'Bed one is watered.')], [reply(2, 40, 'Bed two is raked.', act)]])
      Object.assign(t.messages[0]!, a(10, 'Bed one is watered.')); Object.assign(t.messages[1]!, a(40, 'Bed two is raked.'))
      expect(card(t, { beside: [ID(1), ID(2)], turnAt: at(40) }), 'white, and its key marks this card alone').toEqual({ answer: null, foot: 'updated' })
    }
  })
})
