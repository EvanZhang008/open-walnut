/**
 * Reading older threads as one record per message (src/core/org/thread-one-record.ts), thread by
 * thread, on made-up threads as an older release stored them: what it makes, what its counts tell,
 * and that the release before finds its own fields as it left them.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { converting, listedMark, oneRecord } from '../../../src/core/org/thread-one-record.js'
import { notable, rowOf, totalsOf, wordsLostAndExtra, type OneRecordRow } from '../../../src/core/org/thread-one-record-count.js'
import { lookAtNode, type LookRow } from '../../../src/core/org/one-record-look.js'
import { itemStatus, threadItems } from '../../../src/core/org/one-record-look-parts.js'
import { setHoldingAckRead, sharedAnswers } from '../../../src/core/org/thread-view.js'
import { replyKeyOf } from '../../../src/core/org/thread-reply-view.js'
import { clipTo, oneNote, THREAD_REPLY_MAX } from '../../../src/core/org/thread-answer-max.js'
import { MADE_UP_NOW, MADE_UP_WORDS, madeUpThread, seeded } from '../../helpers/made-up-threads.js'
import type { OrgThread, ThreadsFile } from '../../../src/core/org/threads-model.js'

const NODE = 'node-look'
const NOW = Date.parse('2026-12-20T12:00:00.000Z')
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString()

const POST = 'The frost is over, so the tomatoes can go out this week.'
const PICK = 'Which bed do the tomatoes go in? The north bed gets full sun and the south bed is nearer the tap.'
const SPROUT = 'Eleven of the twelve beans came up and the last pot was dry.'
const WORDS = ['frost', 'tomatoes', 'north', 'beans', 'sprout', 'gate', 'hinge', 'fence', 'Marigold']

const threads = (): OrgThread[] => [
  // A first post and a decision one write stored: drawn as two today.
  { id: 'th-00000000000a', title: 'Marigold bed', state: 'needs', by: 'agent', createdAt: ago(60), updatedAt: ago(60), needsAt: ago(60), ask: 'Which bed?', options: [{ id: 'north', label: 'North' }, { id: 'south', label: 'South' }], reply: PICK, replyAt: ago(60), opener: { from: 'node', text: POST, at: ago(60), by: 'agent' }, messages: [] },
  // An answer only the summary holds.
  { id: 'th-00000000000b', title: 'Beans', state: 'answered', by: 'human', createdAt: ago(50), updatedAt: ago(40), messages: [{ id: 'tm-00000000000b', at: ago(50), text: 'Did the beans sprout?' }], reply: SPROUT, replyAt: ago(40), replyBy: 'agent' },
  // Read in the old marks.
  { id: 'th-00000000000c', title: 'The gate', state: 'answered', by: 'human', createdAt: ago(30), updatedAt: ago(5), messages: [{ id: 'tm-00000000000c', at: ago(30), text: 'Is the gate mended?', readAt: ago(5), answer: { text: 'The hinge is new and the gate shuts.', at: ago(20) } }] },
] as unknown as OrgThread[]
const looked = (t: OrgThread, convert: typeof converting = converting): OneRecordRow => {
  const o = { node: NODE, marks: { req: 1, tno: 1 }, at: ago(0), shared: sharedAnswers([t]) }
  return rowOf(t, convert(t, o), o)
}

describe('what it counts', () => {
  it('a post and a decision of one write are one message, the decision; the post\'s words are kept', () => {
    const r = looked(threads()[0]!)
    expect(r).toMatchObject({ messages: [2, 1], decisions: [1, 1], twice: [0, 0], joined: 1, joinedUnread: 1, unread: [1, 0], lost: 0, extra: 0 })
    expect(notable(r)).toBe(false)
  })
  it('an answer only the summary holds is one message, unread before and after', () => {
    expect(looked(threads()[1]!)).toMatchObject({ messages: [1, 2], unread: [1, 1], added: 1, twice: [0, 0], lost: 0, extra: 0 })
  })
  it('what he read stays read', () => {
    expect(looked(threads()[2]!)).toMatchObject({ messages: [2, 2], unread: [0, 0], gone: 0, back: 0, lost: 0, extra: 0 })
  })
  it('today\'s card is the judge of unread: a reply an older rule marked read, that the card still counts, is unread after', () => {
    const t = threads()[2]!
    const m = t.messages[0]!
    const numbered = { ...t, messages: [{ ...m, readAt: undefined, req: 1, round: 'A', n: 1, replies: [{ name: 'A1', at: m.answer!.at, filedAt: m.answer!.at, kind: 'answer', from: 'answer', text: m.answer!.text, acted: { at: ago(4), how: 'legacy' } }] }] } as unknown as OrgThread
    expect(looked(numbered)).toMatchObject({ unread: [1, 1], gone: 0, back: 0 })
  })
  it('a conversion that marks an unread one read, or a read one unread, is told', () => {
    const flip = (acted: unknown): typeof converting => (x, o) => {
      const c = converting(x, o)
      return { ...c, thread: { ...c.thread, messages: c.thread.messages.map((m) => ({ ...m, replies: m.replies?.map((r) => ({ ...r, acted })) })) } as OrgThread }
    }
    const gone = looked(threads()[1]!, flip({ at: ago(1), how: 'legacy' }))
    expect([gone.gone, gone.back, notable(gone)]).toEqual([1, 0, true])
    const back = looked(threads()[2]!, flip(undefined))
    expect([back.gone, back.back, notable(back)]).toEqual([0, 1, true])
  })
  it('a conversion that loses one text and adds another is told as one and one, though the count is the same', () => {
    const broken: typeof converting = (t, o) => {
      const c = converting(t, o)
      const messages = c.thread.messages.map((m) => ({ ...m, replies: m.replies?.map((r) => ({ ...r, text: 'A sentence nobody wrote about the garden shed.' })) }))
      return { ...c, thread: { ...c.thread, messages } as OrgThread }
    }
    const r = looked(threads()[2]!, broken)
    expect(r).toMatchObject({ messages: [2, 2], lost: 1, extra: 1 })
    expect(notable(r)).toBe(true)
  })
  it('a paragraph is kept whole in a longer text, by a message or beside them, as whole sentences too; a part of a sentence is not', () => {
    const said = [{ text: 'The gate shuts.' }, { text: 'The hinge is new.' }]
    expect(wordsLostAndExtra(said, { messages: [{ text: 'The gate shuts.\n\nThe latch too.' }], beside: ['The hinge  is\nnew.'] })).toEqual({ lost: [], extra: [{ text: 'The gate shuts.\n\nThe latch too.' }] })
    expect(wordsLostAndExtra(said, { messages: [{ text: 'The gate shuts. The latch too.' }], beside: ['The hinge is new.'] }).lost).toEqual([])
    expect(wordsLostAndExtra(said, { messages: [{ text: 'He asks whether The gate shuts.' }], beside: ['The hinge is new.'] }).lost).toEqual([said[0]])
    expect(wordsLostAndExtra(said, { messages: [{ text: 'The gate shuts.' }], beside: [] })).toEqual({ lost: [said[1]], extra: [] })
  })
})

/** The node's messages of the list after: kind, source, words, unread. */
const listAfter = (t: OrgThread) => {
  const o = { node: NODE, marks: { req: 1, tno: 1 }, at: ago(0), shared: sharedAnswers([t]) }
  const made = converting(t, o).thread
  return { made, list: threadItems(made as never).filter((x) => x.reply).map((x) => [x.reply!.kind, x.reply!.from, x.reply!.text, itemStatus(x, NOW)]) }
}
const base = { state: 'working', by: 'agent', createdAt: ago(90), updatedAt: ago(10) }
const his = (n: string, min: number, text: string, more: object = {}) => ({ id: `tm-0000000000${n}`, at: ago(min), text, ...more })
const rp = (name: string, min: number, text: string, more: object = {}) => ({ name, id: `rp-0000000000${name.toLowerCase()}`, at: ago(min), filedAt: ago(min), kind: 'answer', from: 'answer', text, ...more })
const HINGE = 'The hinge is new and the gate shuts without a push from the inside.'
/** A turn's two parts as one text. */
const both = () => `${HINGE}\n\n${LATCH}`
/** One question of his with two messages of the node under it. */
const twoSaid = (more: object = {}) => his('01', 60, 'Is the gate mended?', { req: 1, round: 'A', answer: { text: HINGE, at: ago(50) }, answerFiled: 'x', replies: [rp('A1', 50, HINGE, more), rp('A2', 45, LATCH, { from: 'summary', ...more })] })
/** Longer than the store keeps of a summary. */
const wide = () => `${both()}\n\n${'The rail is straight and dry. '.repeat(80).trim()}`
const FENCE = 'The fence posts are in, and the wire goes up when the weather is dry.'
const NEWS = 'On it. Do 3 screws suit you?'
const LATCH = 'The latch sticks in the rain, so it gets a drop of oil in the spring.'

/** Longer than an older note keeps of it, and that note's cut (thread-answer-max.ts). */
const ROWS = Array.from({ length: 12 }, (_, i) => `Row ${i} of the beans is dry and gets its water at noon today.`).join('\n\n')
const CUT = clipTo(ROWS, 400)
/** Its paragraphs the cut does not hold whole. */
const REST = ROWS.split('\n\n').slice(6).join('\n\n')

/** What older releases stored: each is a real shape of the store the counts found, in made-up words. */
const SHAPES: Array<{ name: string; t: object; want: Partial<OneRecordRow>; list: unknown[]; description?: string }> = [
  {
    name: 'an older note whose cut alone is a message: what the cut does not say is a message too',
    t: { ...base, messages: [his('01', 60, 'Is the gate mended?', { req: 1, round: 'A', answer: { text: CUT, at: ago(50) }, answerFiled: 'x', readAt: ago(40), replies: [rp('A1', 50, CUT, { acted: { at: ago(40), how: 'legacy' } })] })], reply: `${FENCE}\n\n**Earlier on this card:** ${ROWS}`, replyAt: ago(20) },
    want: { gone: 0, lost: 0 }, list: [['answer', 'answer', CUT, 'acknowledged'], ['update', 'summary', REST, 'read'], ['update', 'summary', FENCE, 'read']],
  },
  {
    name: 'an older note cut to the room its card had, at no cap of the store: the message with the whole says it',
    t: { ...base, messages: [his('01', 60, 'Is the gate mended?', { req: 1, round: 'A', readAt: ago(40), replies: [rp('A1', 50, ROWS, { acted: { at: ago(40), how: 'ack' } })] })], reply: `${HINGE}\n\n**Earlier on this card:** ${clipTo(oneNote(ROWS), 530)}`, replyAt: ago(20) },
    want: { gone: 0, lost: 0, added: 1 }, list: [['answer', 'answer', ROWS, 'acknowledged'], ['update', 'summary', HINGE, 'read']],
  },
  {
    name: 'an older note cut short that says more than the message it starts as: what that message does not say stays',
    t: { ...base, messages: [his('01', 60, 'Is the gate mended?', { req: 1, round: 'A', readAt: ago(40), replies: [rp('A1', 50, ROWS.split('\n\n')[0]!, { acted: { at: ago(40), how: 'ack' } })] })], reply: `${HINGE}\n\n**Earlier on this card:** ${clipTo(ROWS.split('\n\n').slice(0, 3).join(' '), 170)}`, replyAt: ago(20) },
    want: { gone: 0, lost: 0, added: 2 }, list: [['answer', 'answer', ROWS.split('\n\n')[0], 'acknowledged'], ['update', 'summary', clipTo(ROWS.split('\n\n').slice(0, 3).join(' '), 170), 'read'], ['update', 'summary', HINGE, 'read']],
  },
  {
    name: 'an older note in an older note is two messages, and neither keeps the label',
    t: { ...base, state: 'answered', messages: [his('01', 60, 'Is the gate mended?', { req: 1, round: 'A' })], reply: `${HINGE}\n\n**Earlier on this card:** ${FENCE}\n \n**Earlier on this card:** ${LATCH}`, replyAt: ago(40) },
    want: { gone: 0, lost: 0 }, list: [['update', 'summary', FENCE, 'read'], ['update', 'summary', LATCH, 'read'], ['answer', 'summary', HINGE, 'read']],
  },
  {
    name: 'on a thread he closed nothing is to read, a later summary neither',
    t: { ...base, closed: { how: 'acked', by: 'human', at: ago(50) }, messages: [his('01', 60, 'Is the gate mended?', { req: 1, round: 'A', replies: [rp('A1', 50, HINGE, { from: 'summary' })] })], reply: `${HINGE}\n\n${FENCE}`, replyAt: ago(49) },
    want: { gone: 0, back: 0, lost: 0 }, list: [['answer', 'summary', HINGE, 'acknowledged'], ['update', 'summary', FENCE, 'acknowledged']],
  },
  {
    name: 'an unread text whose start he read: the message with the rest is his to read, not the one that is its cut',
    t: { ...base, messages: [his('01', 60, 'Is the gate mended?', { req: 1, round: 'A', answer: { text: CUT, at: ago(50) }, answerFiled: 'x', readAt: ago(40), replies: [rp('A1', 50, CUT, { acted: { at: ago(40), how: 'legacy' } })] })], reply: ROWS, replyAt: ago(20) },
    want: { gone: 0, lost: 0 }, list: [['answer', 'answer', CUT, 'acknowledged'], ['update', 'summary', REST, 'read']],
  },
  {
    name: 'his press on a reply that is one with a question that is history stays',
    t: { ...base, messages: [his('01', 60, 'Is the gate mended?', { req: 1, round: 'A', replies: [rp('A1', 50, HINGE, { kind: 'update', acted: { at: ago(45), how: 'ack' } }), rp('A2', 50, HINGE, { kind: 'ask', from: 'ask', ask: 'Which side?', acted: { at: ago(50), how: 'legacy' } })] })] },
    want: { gone: 0, lost: 0, joined: 1 }, list: [['ask', 'ask', HINGE, 'acknowledged']],
  },
  {
    name: 'a letter with nothing to pick is his to read',
    t: { ...base, state: 'needs', letter: { id: 'lt-shed' }, opener: { text: FENCE, at: ago(90), from: 'node', by: 'agent' }, messages: [] },
    want: { gone: 0, lost: 0 }, list: [['update', 'opener', FENCE, 'read']],
  },
  {
    name: 'one answer under two of his lines is one message',
    t: { ...base, messages: [his('01', 60, 'Is the gate mended?', { req: 1, round: 'A', answer: { text: HINGE, at: ago(50) }, answerFiled: 'x', replies: [rp('A1', 50, HINGE)] }), his('02', 59, 'And the hinge?', { req: 1, answer: { text: HINGE, at: ago(50) } })] },
    want: { added: 0, joined: 0 }, list: [['answer', 'answer', HINGE, 'read']],
  },
  {
    name: 'a first post whose copy the reply of the same write took the place of: its words go to the Description',
    t: { ...base, opener: { text: FENCE, at: ago(90), from: 'node', by: 'agent', req: 1, round: 'A', replies: [rp('A1', 90, HINGE, { from: 'summary', kind: 'update' })] }, reply: HINGE, replyAt: ago(90), messages: [] },
    want: { added: 0, joined: 0 }, list: [['update', 'summary', HINGE, 'read']], description: FENCE,
  },
  {
    name: 'a first post beside the reply of the same write is that reply',
    t: { ...base, opener: { text: FENCE, at: ago(90), from: 'node', by: 'agent', req: 1, round: 'A', replies: [rp('A1', 90, FENCE, { from: 'opener', kind: 'update' }), rp('A2', 90, HINGE, { from: 'summary', kind: 'update' })] }, reply: HINGE, replyAt: ago(90), messages: [] },
    want: { added: 0, joined: 1 }, list: [['update', 'summary', HINGE, 'read']], description: FENCE,
  },
  {
    name: 'an answer whose reply a later write of the turn took the place of is a message again',
    t: { ...base, messages: [his('01', 60, 'Is the gate mended?', { req: 1, round: 'A', answer: { text: HINGE, at: ago(50) }, answerFiled: `${ago(50)}#x`, replies: [rp('A1', 50, FENCE)] })], reply: FENCE, replyAt: ago(49) },
    want: { added: 1, joined: 0 }, list: [['answer', 'answer', FENCE, 'read'], ['answer', 'answer', HINGE, 'read']],
  },
  {
    name: 'an answer and the summary of the same turn, filed under two of his messages, are two messages: neither is the whole of the other',
    t: { ...base, messages: [his('01', 60, 'Is the gate mended?', { req: 1, round: 'A', answer: { text: HINGE, at: ago(50) }, replies: [rp('A1', 50, HINGE, { sid: 'sid-a' })] }), his('02', 55, 'Can you look at the latch too?', { req: 2, round: 'B', replies: [rp('B1', 49, both(), { from: 'summary', kind: 'update', sid: 'sid-a' })] })], reply: both(), replyAt: ago(49) },
    want: { twice: [0, 0], joined: 0, added: 0, again: 1 }, list: [['answer', 'answer', HINGE, 'read'], ['update', 'summary', both(), 'read']],
  },
  {
    name: 'the same words said again another day under another question are two messages, told apart',
    t: { ...base, messages: [his('01', 6000, 'Is the gate mended?', { req: 1, round: 'A', readAt: ago(5900), answer: { text: HINGE, at: ago(5950) }, replies: [rp('A1', 5950, HINGE)] }), his('02', 55, 'And now?', { req: 2, round: 'B', answer: { text: HINGE, at: ago(50) }, replies: [rp('B1', 50, HINGE)] })] },
    want: { twice: [0, 0], again: 1, joined: 0, added: 0 }, list: [['answer', 'answer', HINGE, 'acknowledged'], ['answer', 'answer', HINGE, 'read']],
  },
  {
    name: 'an older note at a summary\'s end is a message of its own, never filed again with the summary, and unread like the summary it is drawn new under',
    t: { ...base, state: 'answered', messages: [his('01', 60, 'Is the gate mended?', { req: 1, round: 'A' })], reply: `${HINGE}\n\n**Earlier on this card:** ${FENCE}`, replyAt: ago(40) },
    want: { extra: 0 }, list: [['update', 'summary', FENCE, 'read'], ['answer', 'summary', HINGE, 'read']],
  },
  {
    name: 'words he has not read whose only record is a question that ended are words to read',
    t: { ...base, messages: [his('01', 60, 'Is the gate mended?', { req: 1, round: 'A', replies: [rp('A1', 50, HINGE, { kind: 'ask', from: 'ask', ask: 'Oil it now?' })] })], reply: HINGE, replyAt: ago(50) },
    want: { decisions: [0, 0], added: 0 }, list: [['update', 'ask', HINGE, 'read']],
  },
  {
    name: '"on it" with news in it, whose thread has another message to read, is words to read too',
    t: { ...base, messages: [his('01', 60, 'Is the gate mended?', { req: 1, round: 'A', answer: { text: FENCE, at: ago(50) }, answerFiled: 'x', replies: [rp('A1', 50, FENCE)] }), his('02', 55, 'And the latch?', { req: 2, round: 'B', replies: [rp('B1', 40, NEWS, { kind: 'working', from: 'summary' })] })], reply: NEWS, replyAt: ago(40) },
    want: { unread: [2, 2], why: { 'on it, kept to read: question, number': 1 } }, list: [['answer', 'answer', FENCE, 'read'], ['update', 'summary', NEWS, 'read']],
  },
  {
    name: 'a summary that only says "on it" had an Acknowledge on his card, so it is his to read',
    t: { ...base, messages: [his('01', 60, 'Is the gate mended?', { req: 1, round: 'A', replies: [rp('A1', 40, 'On it, back shortly.', { kind: 'working', from: 'summary' })] })], reply: 'On it, back shortly.', replyAt: ago(40) },
    want: { unread: [1, 1] }, list: [['update', 'summary', 'On it, back shortly.', 'read']],
  },
  {
    name: 'words written again after he acknowledged them are unread, as the card counts them',
    t: { ...base, messages: [his('01', 60, 'Is the gate mended?', { req: 1, round: 'A', answer: { text: HINGE, at: ago(30) }, answerFiled: 'x', replies: [rp('A1', 50, HINGE, { from: 'summary', acted: { at: ago(40), how: 'ack' } })] })] },
    want: { unread: [1, 1] }, list: [['answer', 'summary', HINGE, 'read']],
  },
  {
    name: 'words he acknowledged after they were written stay acknowledged',
    t: { ...base, messages: [his('01', 60, 'Is the gate mended?', { req: 1, round: 'A', answer: { text: HINGE, at: ago(50) }, answerFiled: 'x', replies: [rp('A1', 50, HINGE, { acted: { at: ago(40), how: 'ack' } })] })] },
    want: { unread: [1, 0] }, list: [['answer', 'answer', HINGE, 'acknowledged']],
  },
  {
    name: 'a summary cut from the decision that waits on him, drawn as a box beside it today, is the decision',
    t: { ...base, state: 'needs', needsAt: ago(30), ask: 'Oil it now?', options: [{ id: 'y', label: 'Yes' }, { id: 'n', label: 'No' }], askId: 'as-1', messages: [his('01', 60, 'Is the gate mended?', { req: 1, round: 'A', answer: { text: wide(), at: ago(30), part: true }, answerFiled: 'x', replies: [rp('A1', 30, wide(), { kind: 'ask', ask: 'Oil it now?', askId: 'as-1', options: ['Yes', 'No'] })] })], reply: clipTo(wide(), THREAD_REPLY_MAX), replyAt: ago(20) },
    want: { decisions: [1, 1], twice: [0, 0], joined: 0, added: 0 }, list: [['ask', 'answer', wide(), 'decide']],
  },
  {
    name: 'what stood on a thread he closed with Acknowledge is read, whatever its old marks say',
    t: { ...base, state: 'answered', closed: { how: 'acked', at: ago(5), by: 'human' }, messages: [his('01', 60, 'Is the gate mended?', { req: 1, round: 'A', answer: { text: HINGE, at: ago(50) } })], reply: LATCH, replyAt: ago(40) },
    want: { readAtClose: 1, added: 2 }, list: [['answer', 'answer', HINGE, 'acknowledged'], ['answer', 'summary', LATCH, 'acknowledged']],
  },
  {
    name: 'an earlier note with a table and a blank line in it is the same words with and without the space that line is kept with',
    t: { ...base, state: 'answered', messages: [his('01', 60, 'Is the gate mended?', { req: 1, round: 'A', replies: [rp('A1', 45, `| post | wire |\n| --- | --- |\n| 4 | 12 m |\n\n${FENCE}`, { from: 'summary', kind: 'update' })] })], reply: `${HINGE}\n\n**Earlier on this card:** | post | wire |\n| --- | --- |\n| 4 | 12 m |\n \n${FENCE}`, replyAt: ago(40) },
    want: { added: 1, joined: 0, twice: [0, 0] }, list: [['update', 'summary', `| post | wire |\n| --- | --- |\n| 4 | 12 m |\n\n${FENCE}`, 'read'], ['answer', 'summary', HINGE, 'read']],
  },
  {
    name: 'two versions of one text, neither holding the other, are both kept',
    t: { ...base, messages: [his('01', 60, 'Is the gate mended?', { req: 1, round: 'A', answer: { text: `${HINGE} The post is loose.`, at: ago(50) }, answerFiled: 'x', replies: [rp('A1', 50, `${HINGE} The post stands firm now.`)] })] },
    want: { added: 1, joined: 0, twice: [0, 0] }, list: [['answer', 'answer', `${HINGE} The post stands firm now.`, 'acknowledged'], ['answer', 'answer', `${HINGE} The post is loose.`, 'read']],
  },
  {
    name: 'a summary all of whose paragraphs are messages is no message of its own; each stays his to read',
    t: { ...base, state: 'answered', messages: [twoSaid()], reply: both(), replyAt: ago(20) },
    want: { added: 0, joined: 0, twice: [0, 0] }, list: [['answer', 'answer', HINGE, 'read'], ['answer', 'summary', LATCH, 'read']],
  },
  {
    name: 'a summary that says two messages again and goes on is what it adds, and what he has not read of it stays his to read',
    t: { ...base, state: 'answered', messages: [twoSaid()], reply: `${both()}\n\n${FENCE}`, replyAt: ago(20) },
    want: { added: 1, joined: 0, twice: [0, 0] }, list: [['answer', 'answer', HINGE, 'read'], ['answer', 'summary', LATCH, 'read'], ['answer', 'summary', FENCE, 'read']],
  },
  {
    name: 'the same once he acknowledged the two: only what it adds is his to read',
    t: { ...base, state: 'answered', messages: [twoSaid({ acted: { at: ago(30), how: 'ack' } })], reply: `${both()}\n\n${FENCE}`, replyAt: ago(20) },
    want: { added: 1, joined: 0, twice: [0, 0] }, list: [['answer', 'answer', HINGE, 'acknowledged'], ['answer', 'summary', LATCH, 'acknowledged'], ['answer', 'summary', FENCE, 'read']],
  },
  {
    name: 'a first post he has not read, that the reply of its own write carries as an older note: in the Description, and unread with that reply',
    t: { ...base, opener: { text: FENCE, at: ago(90), from: 'node', by: 'agent' }, reply: `${LATCH}\n\n**Earlier on this card:** ${FENCE}`, replyAt: ago(90), messages: [] },
    want: { joined: 1, joinedUnread: 1 }, list: [['update', 'summary', LATCH, 'read']], description: FENCE,
  },
  {
    name: 'an answer that carries an older note, stored under his message and as a reply, is one message and the note one more',
    t: { ...base, messages: [his('01', 60, 'Is the gate mended?', { req: 1, round: 'A', answer: { text: `${HINGE}\n\n**Earlier on this card:** ${FENCE}`, at: ago(50) }, answerFiled: 'x', replies: [rp('A1', 50, `${HINGE}\n\n**Earlier on this card:** ${FENCE}`)] })] },
    want: { twice: [0, 0] }, list: [['update', 'summary', FENCE, 'read'], ['answer', 'answer', HINGE, 'read']],
  },
  {
    name: 'a short answer inside a longer one is a message of its own',
    t: { ...base, state: 'answered', messages: [his('01', 60, 'Did it change?', { req: 1, round: 'A', answer: { text: 'No', at: ago(50) }, answerFiled: 'x', replies: [rp('A1', 50, 'No')] })], reply: 'Nothing changed in the north bed. No frost either.', replyAt: ago(50) },
    want: { added: 1, joined: 0, twice: [0, 0] }, list: [['answer', 'answer', 'No', 'read'], ['answer', 'summary', 'Nothing changed in the north bed. No frost either.', 'read']],
  },

  {
    name: 'a first post he wrote himself is never his to read, though the node said the same words later',
    t: { ...base, state: 'answered', opener: { text: HINGE, at: ago(90), from: 'node', by: 'human', req: 1, round: 'A', replies: [rp('A1', 90, HINGE, { from: 'opener', kind: 'update' })] }, reply: HINGE, replyAt: ago(40), messages: [] },
    want: { unread: [1, 1], added: 1 }, list: [['update', 'opener', HINGE, 'acknowledged'], ['answer', 'summary', HINGE, 'read']],
  },
  {
    name: 'an unread first post whose reply only says "on it" is words to read, with its own in the Description',
    t: { ...base, opener: { text: FENCE, at: ago(90), from: 'node', by: 'agent' }, reply: 'On it, back shortly.', replyAt: ago(90), messages: [] },
    want: { joined: 1, joinedUnread: 1 }, list: [['update', 'summary', 'On it, back shortly.', 'read']], description: FENCE,
  },
  {
    name: 'a decision with no message of his and no first post is one message, his to decide',
    t: { ...base, state: 'needs', ask: PICK, needsAt: ago(20), options: [{ id: 'n', label: 'North' }, { id: 's', label: 'South' }], reply: PICK, replyAt: ago(20), messages: [] },
    want: { messages: [1, 1], decisions: [1, 1] }, list: [['ask', 'ask', PICK, 'decide']],
  },
  {
    name: 'a result with no message of his and no first post is one message, his to read',
    t: { ...base, state: 'answered', reply: HINGE, replyAt: ago(20), messages: [] },
    want: { messages: [1, 1], unread: [1, 1] }, list: [['update', 'opener', HINGE, 'read']],
  },
]

describe('what older releases stored', () => {
  it.each(SHAPES)('$name', ({ t: made, want, list, description }) => {
    const t = { id: 'th-00000000000d', title: 'Marigold bed', ...made } as unknown as OrgThread
    const r = looked(t)
    expect(r).toMatchObject({ gone: 0, back: 0, lost: 0, extra: 0, ...want })
    expect(notable(r), JSON.stringify(r)).toBe(false)
    const after = listAfter(t)
    expect(after.list).toEqual(list)
    expect(after.made.description).toBe(description)
    // Done once: nothing is left to do, and no reason tells a word.
    const again = looked(after.made)
    expect(again).toMatchObject({ gone: 0, back: 0, lost: 0, extra: 0, added: 0, joined: 0 })
    for (const w of WORDS) expect(JSON.stringify(r).toLowerCase()).not.toContain(w.toLowerCase())
  })
})

/** A later decision carries the reply he read under "Earlier on this card" (2026-12-23: 3 of 269 came back). */
describe('his press on a reply a later decision repeats', () => {
  const told = (at: string | null) => ({
    id: 'th-00000000000d', title: 'Marigold bed', state: 'needs', by: 'human', createdAt: ago(50), updatedAt: ago(20), needsAt: ago(20), ask: 'North or south?', reply: `${PICK}\n\n**Earlier on this card:** ${SPROUT}`, replyAt: ago(20), replyBy: 'agent',
    options: [{ id: 'n', label: 'North' }, { id: 's', label: 'South' }],
    messages: [{ id: 'tm-00000000000b', at: ago(50), text: 'Did the beans sprout?', req: 1, round: 'A', n: 2, ...(at ? { readAt: at } : {}), answer: { text: HINGE, at: ago(41) }, replies: [
      { id: 'rp-0000000000a0', name: 'A0', at: ago(41), filedAt: ago(41), kind: 'answer', from: 'answer', text: HINGE, ...(at ? { acted: { at, how: 'ack' } } : {}) },
      { id: 'rp-0000000000a1', name: 'A1', at: ago(40), filedAt: ago(40), kind: 'update', from: 'summary', text: SPROUT, ...(at ? { acted: { at, how: 'ack' } } : {}) },
      { id: 'rp-0000000000a2', name: 'A2', at: ago(20), filedAt: ago(20), kind: 'ask', from: 'summary', text: PICK, ask: 'North or south?', choices: [{ id: 'n', label: 'North' }, { id: 's', label: 'South' }] },
    ] }],
  }) as unknown as OrgThread
  it('stands: it is judged by when the reply was written, not by when the decision said it again', () => {
    const { made } = listAfter(told(ago(30)))
    expect(made.messages[0]!.replies!.map((r) => r.acted)).toEqual([{ at: ago(30), how: 'ack' }, { at: ago(30), how: 'ack' }, undefined])
  })
  it('a reply he never pressed is his to read still', () => {
    const { made } = listAfter(told(null))
    expect(made.messages[0]!.replies!.map((r) => r.acted)).toEqual([undefined, undefined, undefined])
  })
})

/** One write opened the thread with a first post and a decision: two messages as stored (2026-12-23). */
describe('a first post and a decision of one opening write are the decision', () => {
  const sid = '0a0a0a0a-1111-4222-8333-444455556666'
  const POST_ID = 'rp-0000000000p1', ASK_ID = 'rp-0000000000a2'
  const LONG = Array.from({ length: 300 }, (_, i) => `Row ${i} is dry.`).join(' ')
  const opened = (post: string, more: object = {}, ask: object = {}, first: object = {}) => ({
    id: 'th-00000000000d', title: 'Marigold bed', state: 'needs', by: 'agent', createdAt: ago(90), updatedAt: ago(80), ask: 'North or south?', needsAt: ago(90), reply: PICK, replyAt: ago(90), messages: [],
    options: [{ id: 'n', label: 'North' }, { id: 's', label: 'South' }],
    opener: { id: POST_ID, text: post, at: ago(90), from: 'node', by: 'agent', sid, req: 1, round: 'A', replies: [
      rp('A1', 90, post, { id: POST_ID, kind: 'update', from: 'opener', sid, ...first }),
      rp('A2', 90, PICK, { id: ASK_ID, kind: 'ask', from: 'summary', by: 'agent', sid, ask: 'North or south?', options: ['North', 'South'], ...ask }),
    ] }, ...more,
  }) as unknown as OrgThread
  const one = (t: OrgThread) => {
    const [row, after] = [looked(t), listAfter(t)]
    expect(row, JSON.stringify(row)).toMatchObject({ gone: 0, back: 0, lost: 0, extra: 0, joined: 1, messages: [2, 1] })
    expect(notable(row)).toBe(false)
    expect(threadItems(after.made as never).filter((x) => x.reply).map((x) => x.reply!.id)).toEqual([ASK_ID])
    return { row, ...after }
  }

  it('short: the decision with its id, the post\'s words in the Description, one less to read', () => {
    const { row, list, made } = one(opened(POST))
    expect(list).toEqual([['ask', 'summary', PICK, 'decide']])
    expect(made.description).toBe(POST)
    expect(row).toMatchObject({ unread: [1, 0], joinedUnread: 1, decisions: [1, 1], why: { 'joined, one opening write, open, its first post unread': 1 } })
    expect((made as { entriesRead?: object }).entriesRead).toEqual({ opener: ago(90) })
  })
  it('several paragraphs: only those the decision, the title, the question or the Description does not say, uncut', () => {
    const { made } = one(opened(`${PICK}\n\n${LONG}\n\nMarigold bed\n\nNorth or south?\n\n${FENCE}\n\n${HINGE}`, { description: FENCE }))
    expect(made.description).toBe(`${FENCE}\n\n${LONG}\n\n${HINGE}`)
  })
  it('no room in the Description: the post stays a message of its own, never cut', () => {
    const t = opened(LONG, { description: LONG.replaceAll('dry', 'wet') })
    const { made, list } = listAfter(t)
    expect(looked(t)).toMatchObject({ joined: 0, lost: 0, gone: 0, unread: [1, 1] })
    expect(made.description).toBe(t.description)
    expect(list).toEqual([['update', 'opener', LONG, 'read'], ['ask', 'summary', PICK, 'decide']])
  })
  it('the decision worded again since is that message still', () => {
    const next = 'The south bed flooded. North now, or south in a week?'
    const { list } = one(opened(POST, { reply: next, replyAt: ago(40), needsAt: ago(40) }, { text: next, at: ago(40) }))
    expect(list).toEqual([['ask', 'summary', next, 'decide']])
  })
  it('closed: one message, nothing to read', () => {
    const { row, list } = one(opened(POST, { state: 'answered', closed: { how: 'acked', at: ago(20), by: 'human' } }))
    expect(list).toEqual([['ask', 'summary', PICK, 'acknowledged']])
    expect(row.why).toEqual({ 'joined, one opening write, closed': 1 })
  })
  it('the post he read, or snoozed: his act stays, and the post\'s id names the decision', () => {
    expect(one(opened(POST, { entriesRead: { opener: ago(90) } }, {}, { acted: { at: ago(50), how: 'ack' } })).list).toEqual([['ask', 'summary', PICK, 'decide']])
    const t = opened(POST)
    const waits = { ...t, opener: { ...t.opener!, snoozed: { until: ago(-600), at: ago(30), by: 'human' } } } as OrgThread
    const { list } = one(waits)
    expect(list).toEqual([['ask', 'summary', PICK, 'wait']])
  })
  it('a decision of a later write, of another session, or after a message of his stays beside the first post', () => {
    const later = opened(POST, { needsAt: ago(60), replyAt: ago(60) }, { at: ago(60), filedAt: ago(60) })
    const other = opened(POST, {}, { sid: '0b0b0b0b-1111-4222-8333-444455556666' })
    const asked = opened(POST, { messages: [his('0e', 90, 'Which bed then?')] })
    for (const t of [later, other, asked]) expect(looked(t)).toMatchObject({ joined: 0, lost: 0, gone: 0 })
  })
})

const rowAt = (t: OrgThread, o: Parameters<typeof converting>[1]): OneRecordRow => rowOf(t, converting(t, o), o)
describe('any stored shape', () => {
  // The switches his server reads with are off here; both readings of holding words are looked at.
  afterEach(() => { setHoldingAckRead(() => undefined) })
  // The long ones hold texts over 400, 2,000 and 16,000 characters, cut by the store and whole, and letters and Board choices.
  it.each([[1, false, false], [2, true, false], [3, false, true], [4, true, true]])('3,000 made-up threads add up, each by itself (seed %i, holding words read: %s, long texts: %s)', (seed, holding, long) => {
    setHoldingAckRead(() => (holding ? '2026-01-01T00:00:00.000Z' : undefined))
    const random = seeded(seed)
    const rows = Array.from({ length: 3000 }, (_, i) => madeUpThread(random, i, long)).map((t) => rowAt(t, { node: NODE, marks: { req: 1, thread: 1 }, at: new Date(MADE_UP_NOW).toISOString(), shared: sharedAnswers([t]) }))
    expect(rows.filter(notable)).toEqual([])
    const told = JSON.stringify(rows).toLowerCase()
    for (const w of MADE_UP_WORDS) expect(told).not.toContain(w)
    // The look saw every kind of thing it counts.
    const sum = (k: 'joined' | 'added' | 'again' | 'readAtClose') => rows.reduce((n, r) => n + r[k], 0)
    for (const k of ['joined', 'added', 'again', 'readAtClose'] as const) expect(sum(k), k).toBeGreaterThan(20)
    expect(rows.filter((r) => r.twice[0]).length).toBeGreaterThan(20)
  })
})

/** Fields an old release or a later one keeps on a thread are not this reading's business. */
describe('what it does not know', () => {
  it('a field it does not know, on a message of his, the first post and a reply, is kept as it is', () => {
    const t = { ...base, state: 'answered', opener: { text: FENCE, at: ago(90), from: 'node', by: 'agent', later: { a: 1 } }, reply: LATCH, replyAt: ago(20),
      messages: [his('01', 60, 'Is the gate mended?', { sameAs: 'tm-0000000000ff', req: 1, round: 'A', answer: { text: HINGE, at: ago(50), later: 2 }, replies: [rp('A1', 50, HINGE, { later: [3] })] })] }
    const made = oneRecord({ version: 1, taskId: NODE, threads: [{ id: 'th-00000000000d', title: 'Marigold bed', ...t }] } as unknown as ThreadsFile, { req: 1, thread: 1 }).threads[0]! as unknown as { opener: object; messages: Array<{ answer: object; replies: object[] }> }
    expect(made.opener).toMatchObject({ later: { a: 1 } })
    expect(made.messages[0]).toMatchObject({ sameAs: 'tm-0000000000ff', answer: { later: 2 } })
    expect(made.messages[0]!.replies[0]).toMatchObject({ later: [3] })
  })
})

/** Shape of a real thread (2026-12-23): the server called it unread for its first post, the page did not. */
describe('a first post only its old mark reads, and the decision of the same write he answered', () => {
  afterEach(() => { setHoldingAckRead(() => undefined) })
  it('are one message, ended by his choice; only what came after his answer is unread', () => {
    setHoldingAckRead(() => '2026-01-01T00:00:00.000Z')
    const sid = '0a0a0a0a-1111-4222-8333-444455556666'
    const t = { id: 'th-00000000000d', title: 'Marigold bed', state: 'working', by: 'agent', createdAt: ago(90), updatedAt: ago(20), reply: LATCH, replyAt: ago(20), reactedAt: ago(50), entriesRead: { opener: ago(90) },
      opener: { id: 'rp-0000000000p1', text: POST, at: ago(90), from: 'node', by: 'agent', sid, req: 1, round: 'A', replies: [rp('A1', 90, POST, { kind: 'update', from: 'opener', sid }), rp('A2', 90, PICK, { kind: 'ask', from: 'summary', sid, ask: 'Which bed?', askId: 'as-1', choices: [{ id: 'n', label: 'North' }], acted: { at: ago(70), how: 'choice' } })] },
      messages: [his('01', 70, 'North', { chose: { id: 'n' }, req: 2, round: 'B', answer: { text: HINGE, at: ago(60) }, readAt: ago(50), replies: [rp('B1', 60, HINGE, { acted: { at: ago(50), how: 'reply' } })] }), his('02', 50, 'And the latch?', { req: 3, round: 'C', answer: { text: LATCH, at: ago(20), interim: true, handedTo: ['task-2'] }, replies: [rp('C1', 20, LATCH, { kind: 'update', handedTo: ['task-2'] })] })] } as unknown as OrgThread
    const { made, list } = listAfter(t)
    expect(list).toEqual([['ask', 'summary', PICK, 'acknowledged'], ['answer', 'answer', HINGE, 'acknowledged'], ['update', 'answer', LATCH, 'read']])
    expect((made.opener as unknown as { replies: Array<{ acted?: object }> }).replies.map((r) => r.acted)).toEqual([{ at: ago(70), how: 'choice' }])
    expect(looked(t)).toMatchObject({ postMarks: 1, gone: 0, back: 0, lost: 0, unread: [1, 1] })
  })
})

describe('read again', () => {
  const at = new Date(MADE_UP_NOW).toISOString()
  const MARKS = { req: 1, thread: 1 }
  const fileOf = (t: OrgThread) => ({ version: 1, taskId: NODE, threads: [t] }) as ThreadsFile
  it.each([1, 2, 3])('a thread is the same at each load, and taken up again is the same: 2,000 made-up threads (seed %i)', (seed) => {
    const random = seeded(seed)
    for (let i = 0; i < 2000; i++) {
      const t = madeUpThread(random, i)
      const once = oneRecord(fileOf(t), MARKS).threads[0]!
      expect(oneRecord(fileOf(structuredClone(t)), MARKS).threads[0]).toEqual(once)
      expect(oneRecord(fileOf(once), MARKS).threads[0]).toBe(once)
      // As when the release before stored it again: its mark no longer says what its fields hold.
      const again = oneRecord(fileOf({ ...structuredClone(once), listed: 'another' }), MARKS).threads[0]!
      expect(again, `${seed}/${i}`).toEqual(once)
    }
  })
  it('the release before answered on it since: its words are one message more, his to read, and what he had read stays read', () => {
    const once = oneRecord(fileOf(threads()[2]!), MARKS).threads[0]!
    const m = once.messages[0]!
    const asked = { id: 'tm-0000000000f1', at: ago(3), text: 'And the latch?', answer: { text: POST, at: ago(2) } }
    const made = oneRecord(fileOf({ ...once, messages: [m, asked], updatedAt: ago(2) } as unknown as OrgThread), MARKS).threads[0]!
    const list = threadItems(made as never).filter((x) => x.reply).map((x) => [x.reply!.text, itemStatus(x, NOW)])
    expect(list).toEqual([[m.answer!.text, 'acknowledged'], [POST, 'read']])
    expect(made.listed).toBe(listedMark(made))
  })
})

describe('the store it leaves', () => {
  const file = (): ThreadsFile => ({ version: 1, taskId: NODE, threads: threads() }) as ThreadsFile
  const MARKS = { req: 1, thread: 1 }
  const old = file()
  const once = oneRecord(old, MARKS)
  const rows = old.threads.map((t) => looked(t))

  it('adds up over a node, and a second run changes nothing', () => {
    expect(totalsOf(rows)).toMatchObject({ threads: 3, unread: [2, 1], decisions: [1, 1], gone: 0, back: 0, twice: [0, 0], joined: 1, joinedUnread: 1, added: 1, lost: 0, extra: 0, notable: 0 })
    expect(oneRecord(once, MARKS)).toBe(once)
  })

  it('keeps every field the release before reads: only the list\'s own fields, and the Description of a joined post, are new', () => {
    const NEW = new Set(['listed', 'entriesRead', 'req', 'reqNode', 'round', 'n', 'nextN', 'tno', 'replies', 'id', 'answerFiled'])
    const kept = (v: object | undefined, was: object | undefined) => v && Object.fromEntries(Object.entries(v).filter(([k]) => !NEW.has(k) || (was && k in was)))
    threads().forEach((t, i) => {
      const { messages, opener, description, ...rest } = once.threads[i]!
      const { messages: m0, opener: o0, description: d0, ...rest0 } = t
      expect(kept(rest, rest0)).toEqual(rest0)
      expect(kept(opener, o0)).toEqual(o0)
      expect(messages.map((m, k) => kept(m, m0[k]))).toEqual(m0)
      expect(description).toBe(i === 0 ? POST : d0)
    })
  })

  it('no row holds a word of a thread', () => {
    const all = JSON.stringify([rows, totalsOf(rows)]).toLowerCase()
    for (const w of WORDS) expect(all, w).not.toContain(w.toLowerCase())
  })
})

/** Two of his messages in one number, as older releases stored it: every reply under the first, the second with its answer alone. */
describe('several messages of his in one number', () => {
  const QUESTION = 'And does the latch hold?'
  const two = (answer: object | undefined, late: object = {}): OrgThread => ({
    ...base, id: 'th-00000000000d', title: 'Marigold bed', state: 'answered',
    messages: [
      his('01', 60, 'Is the gate mended?', { req: 1, round: 'A', answer: { text: HINGE, at: ago(50) }, answerFiled: 'x', replies: [rp('A1', 50, HINGE), rp('A2', 30, LATCH, late)] }),
      his('02', 40, QUESTION, { req: 1, ...(answer ? { answer } : {}) }),
    ],
  }) as unknown as OrgThread
  const under = (t: OrgThread) => t.messages.map((m) => ((m as { replies?: Array<{ text: string }> }).replies ?? []).map((r) => r.text))

  it('a reply stands under the message whose answer it is, by its moment and its whole words', () => {
    const t = two({ text: `${LATCH}\n`, at: ago(30) })
    expect(looked(t)).toMatchObject({ under: 1, unnamed: 0, added: 0, joined: 0, lost: 0, extra: 0, gone: 0, back: 0 })
    const { made } = listAfter(t)
    expect(under(made)).toEqual([[HINGE], [LATCH]])
    // Its name and id go with it, and a second reading moves nothing.
    expect((made.messages[1] as { replies?: Array<{ name: string }> }).replies![0]!.name).toBe('A2')
    expect(looked(made)).toMatchObject({ under: 0, added: 0, joined: 0 })
  })
  it('one that no answer names stays where it is, and is counted: the same words at another time name nothing, nor does a part of them', () => {
    expect(looked(two(undefined))).toMatchObject({ under: 0, unnamed: 1 })
    expect(under(listAfter(two(undefined)).made)).toEqual([[HINGE, LATCH], []])
    const other = two({ text: LATCH.split(',')[0], at: ago(30) })
    expect(looked(other)).toMatchObject({ under: 0, unnamed: 1 })
  })
  it('an answer only its message holds is filed under that message, never under the first of the number', () => {
    const t = two({ text: FENCE, at: ago(20) })
    expect(looked(t)).toMatchObject({ added: 1, lost: 0, extra: 0 })
    expect(under(listAfter(t).made)).toEqual([[HINGE, LATCH], [FENCE]])
  })
  it('one a write stored by place is never moved', () => {
    expect(under(listAfter(two({ text: LATCH, at: ago(30) }, { placed: true })).made)[0]).toContain(LATCH)
  })
})

describe('an older note', () => {
  it('of several paragraphs is one message, as a write files it; of one whose words stand in several messages, none', () => {
    const note = `${FENCE}\n\n${LATCH}`
    const t = (replies: object[]) => ({ ...base, id: 'th-00000000000d', title: 'Marigold bed', state: 'answered', messages: [his('01', 60, 'Is the gate mended?', { req: 1, round: 'A', ...(replies.length ? { replies } : {}) })], reply: `${HINGE}\n\n**Earlier on this card:** ${note}`, replyAt: ago(40) }) as unknown as OrgThread
    expect(listAfter(t([])).list.map((x) => (x as unknown[])[2])).toEqual([note, HINGE])
    expect(looked(t([]))).toMatchObject({ added: 2, lost: 0, extra: 0, gone: 0, back: 0 })
    const apart = t([rp('A1', 58, FENCE), rp('A2', 57, LATCH)])
    expect(listAfter(apart).list.map((x) => (x as unknown[])[2])).toEqual([FENCE, LATCH, HINGE])
  })
})

describe('shapes the look found', () => {
  const beds = (n: number, from = 0) => Array.from({ length: n }, (_, i) => `Bed ${from + i} is dug over, raked level and covered with straw from the barn.`)
  const texts = (t: OrgThread) => listAfter(t).list.map((x) => (x as unknown[])[2] as string)

  it('a summary kept whole beside `reply` leaves the older note that only `reply` holds in no field unread by the reading', () => {
    const older = `${beds(9, 20).join(' ')}`
    const reply = `Done.\n\n**Earlier on this card:** ${older.slice(0, 380)}\u2026`
    const t = { ...base, id: 'th-00000000000e', title: 'The long beds', state: 'answered', messages: [his('01', 60, 'Are the beds dug?', { req: 1, round: 'A' })], reply, replyAt: ago(40), replyWhole: 'Done.', replyKey: replyKeyOf(reply) } as unknown as OrgThread
    expect(texts(t)).toEqual([`${older.slice(0, 380)}\u2026`, 'Done.'])
    expect(looked(t)).toMatchObject({ lost: 0, extra: 0, gone: 0, back: 0 })
  })

  it('a note cut short is left out when a message says it up to its cut, from any paragraph on, and never as its last few words alone', () => {
    const [first, ...rest] = beds(4)
    const note = `${first}\n\n${rest[0]}\n\n${rest[1]!.slice(0, 9)}\u2026`
    const t = { ...base, id: 'th-00000000000e', title: 'The long beds', state: 'answered', messages: [his('01', 60, 'Are the beds dug?', { req: 1, round: 'A', replies: [rp('A1', 58, first!), rp('A2', 57, rest.join('\n\n'))] })], reply: `${HINGE}\n\n**Earlier on this card:** ${note}`, replyAt: ago(40) } as unknown as OrgThread
    expect(texts(t)).toEqual([first, rest.join('\n\n'), HINGE])
  })

  it('a thread he closed has nothing left to read, whatever was written in that minute', () => {
    const t = { ...base, id: 'th-00000000000e', title: 'The gate', state: 'answered', closed: { how: 'acked', by: 'human', at: ago(30) }, messages: [his('01', 60, 'Is the gate mended?', { req: 1, round: 'A', replies: [rp('A1', 50, HINGE), rp('A2', 29, LATCH)] })], reply: LATCH, replyAt: ago(29) } as unknown as OrgThread
    expect(looked(t)).toMatchObject({ unread: [0, 0], back: 0, gone: 0 })
    expect(listAfter(t).made.messages.flatMap((m) => m.replies ?? []).filter((r) => !r.acted)).toEqual([])
  })

  it('any reply of his ends a decision; one he wrote from a message\'s own box, the thread still in needs, does not', () => {
    const asked = { ask: 'Which bed?', options: ['North', 'South'], askId: 'ask-1' }
    const t = (his2: object, state = 'working') => ({ ...base, id: 'th-00000000000e', title: 'The bed', state, ask: 'Which bed?', askId: 'ask-1', needsAt: ago(50), messages: [
      his('01', 60, 'Where do they go?', { req: 1, round: 'A', answer: { text: PICK, at: ago(50) }, answerFiled: 'x', replies: [rp('A1', 50, PICK, { ...asked, askId: 'ak-2', kind: 'ask', acted: { at: ago(50), how: 'legacy' } }), rp('A2', 50, PICK, { ...asked, kind: 'ask', from: 'ask', keptOpen: ago(5) })] }),
      his('02', 5, 'North it is', { req: 2, round: 'A', answer: { text: 'On it.', at: ago(4), interim: true }, ...his2 }),
    ] }) as unknown as OrgThread
    const decides = (x: OrgThread) => threadItems(listAfter(x).made as never).filter((i) => itemStatus(i, NOW) === 'decide').length
    expect(decides(t({ inBox: true, re: 'tm-000000000001' }))).toBe(0)
    expect(decides(t({}))).toBe(0)
    expect(decides(t({ inBox: true, re: 'tm-000000000001' }, 'needs'))).toBe(1)
    // One decision filed twice by one write is one message.
    expect(texts(t({})).filter((w) => w === PICK)).toHaveLength(1)
  })

  it('a question he answered stays over when it is made one with an answer of the same words he acknowledged, one on three messages', () => {
    const W = 'The long plan for the barrel, the gutter and the tap, step by step, with what each part costs.'
    const ask = (name: string, min: number, text: string, how: string, acted: number, more: object = {}) => rp(name, min, text, { kind: 'ask', from: 'ask', ask: 'Which barrel?', options: ['Oak', 'Zinc'], choices: [{ id: 'o1', label: 'Oak' }, { id: 'o2', label: 'Zinc' }], acted: { at: ago(acted), how }, ...more })
    const answered = { readAt: ago(75), answer: { text: W, at: ago(82) }, answerFiled: 'x' }
    const t = { ...base, id: 'th-00000000000d', title: 'The barrel', state: 'working', ask: 'Which barrel?', askId: 'ak-3', needsAt: ago(15), updatedAt: ago(1), messages: [
      his('01', 110, 'And the gutter?', { req: 1, round: 'A', ...answered, replies: [rp('A1', 82, W, { acted: { at: ago(75), how: 'ack' } }), ask('A2', 82, W, 'legacy', 82), ask('A3', 14, W, 'legacy', 14)] }),
      his('02', 109, 'And the tap?', { req: 1, ...answered }),
      his('03', 108, 'And the bricks?', { req: 1, ...answered }),
      his('04', 75, 'Go on so', { req: 2, round: 'A', replies: [ask('A4', 15, 'Which of the three barrels do we take? Oak lasts, zinc is cheap.', 'choice', 1, { askId: 'ak-3' })] }),
      his('05', 1, 'Oak', { req: 3, round: 'A', chose: true, readsNothing: true }),
    ] } as unknown as OrgThread
    const row = [...lookAtNode({ version: 1, taskId: NODE, threads: [t] } as ThreadsFile, { req: 4, thread: 1 }, ago(0))].find((r) => typeof r === 'object' && !!r) as LookRow
    expect(row).toMatchObject({ decisions: [0, 0], back: 0, gone: 0, lost: 0 })
    expect([row.moved, row.faults]).toEqual([undefined, undefined])
    // The time he acknowledged those words stands on the question.
    expect(listAfter(t).made.messages[0]!.replies!.find((r) => r.name === 'A1')).toMatchObject({ kind: 'ask', acted: { at: ago(75) } })
  })

  it('his reply on an answer keeps its time when questions of the same words, over by the old marks, are made one with it, in any order', () => {
    const W = 'The long plan for the barrel, the gutter and the tap, step by step, with what each part costs.'
    const ask = (name: string, min: number, acted: number) => rp(name, min, W, { kind: 'ask', from: 'ask', ask: 'Which barrel?', options: ['Oak', 'Zinc'], acted: { at: ago(acted), how: 'legacy' } })
    const three = [rp('A1', 82, W, { acted: { at: ago(20), how: 'reply' } }), ask('A2', 82, 70), ask('A3', 82, 60)]
    for (const [x, y, z] of [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]]) {
      const t = { ...base, id: 'th-00000000000d', title: 'The barrel', state: 'working', updatedAt: ago(1), messages: [
        his('01', 110, 'And the gutter?', { req: 1, round: 'A', readAt: ago(20), answer: { text: W, at: ago(82) }, answerFiled: 'x', replies: [three[x!], three[y!], three[z!]] }),
      ] } as unknown as OrgThread
      const row = [...lookAtNode({ version: 1, taskId: NODE, threads: [t] } as ThreadsFile, { req: 2, thread: 1 }, ago(0))].find((r) => typeof r === 'object' && !!r) as LookRow | undefined
      expect(row?.faults, `${x}${y}${z}`).toBeUndefined()
      const { made } = listAfter(t)
      expect(made.messages[0]!.replies!.map((r) => r.acted?.at), `${x}${y}${z}`).toEqual([ago(20)])
      expect(threadItems(made as never).map((x) => itemStatus(x, NOW))).not.toContain('decide')
    }
  })

  it('of two copies of one answer, his own press stands over a later one an agent made on his words, and that one is kept whole when it is the only one', () => {
    const word = { at: ago(6), text: 'Yes, clear the rest of them' }
    const by = { at: ago(5), how: 'ack', word }
    const own = { at: ago(20), how: 'ack' }
    const gate = (one: object, two: object) => ({ ...base, id: 'th-00000000000d', title: 'The gate', state: 'working', updatedAt: ago(1), messages: [
      his('01', 110, 'Is the gate mended?', { req: 1, round: 'A', readAt: ago(5), answer: { text: HINGE, at: ago(82) }, answerFiled: 'x', replies: [rp('A1', 82, HINGE, one), rp('A2', 82, HINGE, two)] }),
    ] }) as unknown as OrgThread
    const faults = (t: OrgThread) => ([...lookAtNode({ version: 1, taskId: NODE, threads: [t] } as ThreadsFile, { req: 2, thread: 1 }, ago(0))].find((r) => typeof r === 'object' && !!r) as LookRow | undefined)?.faults
    const made = (one: object, two: object) => {
      expect(faults(gate(one, two)), 'the look finds no press of his gone').toBeUndefined()
      return listAfter(gate(one, two)).made.messages[0]!.replies!.map((r) => r.acted)
    }
    expect(made({ acted: own }, { acted: by })).toEqual([own])
    expect(made({ acted: by }, { acted: own })).toEqual([own])
    expect(made({ acted: by }, { acted: { at: ago(4), how: 'legacy' } })).toEqual([by])
    expect(made({ acted: { at: ago(4), how: 'legacy' } }, { acted: by })).toEqual([by])
  })

  it('an older note under a head with a line break after it is a note all the same, in a first post\'s reply and beside the summary that has it with a space', () => {
    const NOTE = 'The north bed is dug, and its soil is turned to a spade deep.'
    const t = { ...base, id: 'th-00000000000d', title: 'The beds', state: 'answered', updatedAt: ago(5), reply: `Both beds are dug now.\n\n**Earlier on this card:** ${NOTE}`, replyAt: ago(10),
      opener: { text: 'Two beds to dig.', at: ago(60), from: 'node', by: 'agent', req: 1, round: 'A', replies: [rp('A1', 10, `Both beds are dug now.\n\n**Earlier on this card:**\n${NOTE}`)] }, messages: [] } as unknown as OrgThread
    const row = [...lookAtNode({ version: 1, taskId: NODE, threads: [t] } as ThreadsFile, { req: 2, thread: 1 }, ago(0))].find((r) => typeof r === 'object' && !!r) as LookRow | undefined
    expect([row?.label, row?.faults, row?.lost ?? 0]).toEqual([undefined, undefined, 0])
    const texts = threadItems(listAfter(t).made as never).flatMap((x) => (x.reply ? [x.reply.text] : []))
    expect(texts.filter((x) => x.includes('Both beds are dug now.'))).toEqual(['Both beds are dug now.'])
    expect(texts.join(' ')).not.toContain('Earlier on this card')
    expect(texts).toContain(NOTE)
  })

  it('the look counts a question his reply ended, an older note left with no whole message, and no note\'s head stays in a text', () => {
    const NOTE = '| Bed | Depth | |---|---| | North | 20 cm | \u2026'
    const t = { ...base, id: 'th-00000000000d', title: 'The beds', state: 'working', updatedAt: ago(5), messages: [
      his('01', 60, 'How deep are the beds?', { req: 1, round: 'A', readAt: ago(40), answer: { text: `Both beds are dug now.\n\n**Earlier on this card:** ${NOTE}`, at: ago(50) }, answerFiled: 'x', replies: [rp('A1', 50, `Both beds are dug now.\n\n**Earlier on this card:** ${NOTE}`, { acted: { at: ago(40), how: 'ack' } }), rp('A2', 30, 'Do we dig the third bed as well?', { kind: 'ask', ask: 'Dig it?', options: ['Yes', 'No'], keptOpen: ago(5) })] }),
      his('02', 5, 'How long would that take?', { req: 2, round: 'A' }),
    ] } as unknown as OrgThread
    const row = [...lookAtNode({ version: 1, taskId: NODE, threads: [t] } as ThreadsFile, { req: 3, thread: 1 }, ago(0))].find((r) => typeof r === 'object' && !!r) as LookRow
    expect(row).toMatchObject({ endedByReply: 1, decisions: [0, 0], flat: { state: 'open', notes: 1, cut: 1, bars: 1, unread: 0 } })
    expect([row.label, row.faults]).toEqual([undefined, undefined])
  })

  describe('a reply only his Reply on another message marked read', () => {
    const NEWER = 'The north bed is dug, and its soil is turned to a spade deep.'
    const at = ago(20)
    const act = { acted: { at, how: 'reply' } }
    interface Shape { update?: object; thread?: object; mine?: object; other?: object; summary?: number }
    /** He replied on the first answer; beside it stand an older update, a newer one that is the summary, and an answer under another message of his. */
    const sent = (o: Shape = {}) => ({ ...base, id: 'th-00000000000e', title: 'The gate', state: 'answered', updatedAt: ago(20), reply: LATCH, replyAt: ago(o.summary ?? 30), entriesRead: { description: ago(50) }, messages: [
      his('01', 60, 'Is the gate mended?', { req: 1, round: 'A', readAt: at, answer: { text: HINGE, at: ago(40) }, answerFiled: 'x', replies: [rp('A1', 40, HINGE, act), rp('A2', 45, NEWER, { kind: 'update', from: 'summary', ...act }), rp('A3', o.summary ?? 30, LATCH, { kind: 'update', from: 'summary', ...act, ...o.update })] }),
      his('02', 55, 'And the post beside it?', { req: 1, answer: { text: POST, at: ago(41) }, answerFiled: 'x', ...o.other, replies: [rp('A4', 41, POST, act)] }),
      his('03', 20, 'Which hinge is it?', { req: 2, round: 'A', re: 'tm-000000000001', inBox: true, ...o.mine }),
    ], ...o.thread }) as unknown as OrgThread
    const POST = 'The post stands straight again on a new foot of stone.'
    const open = (t: OrgThread) => threadItems(listAfter(t).made as never).filter((i) => itemStatus(i, NOW) === 'read').map((i) => i.reply!.text)
    const row = (t: OrgThread) => [...lookAtNode({ version: 1, taskId: NODE, threads: [t] } as ThreadsFile, { req: 3, thread: 1 }, ago(0))].find((r) => typeof r === 'object' && !!r) as LookRow
    it('a mark made since a Reply reads one message alone is right, and stays', () => {
      const since = JSON.parse(JSON.stringify(sent()).replaceAll(at, '2026-12-24T05:28:33.000Z')) as OrgThread
      expect(open(since)).toEqual([])
      expect(row(since)?.faults).toBeUndefined()
    })
    it('is his to read: a newer summary, and an answer under another message; never the answer he replied to, nor an older update no mark tells of', () => {
      expect(open(sent()).sort()).toEqual([LATCH, POST].sort())
      expect(row(sent())).toMatchObject({ byReply: ['rp-0000000000a3', 'rp-0000000000a4'], back: 0, gone: 0, lost: 0 })
      expect(row(sent()).faults).toBeUndefined()
      // Read once: in the new form the marks are his own.
      const once = oneRecord({ version: 1, taskId: NODE, threads: [sent()] } as ThreadsFile, { req: 3, thread: 1 })
      expect(oneRecord(once, { req: 3, thread: 1 })).toEqual(once)
    })
    it.each<[string, Shape, string[]]>([
      ['he acknowledged the summary later', { update: { acted: { at: ago(10), how: 'ack' } } }, [POST]],
      ['the summary has no mark', { thread: { entriesRead: undefined } }, [POST]],
      ['the summary was read by its mark', { thread: { entriesRead: { description: ago(30) } } }, [POST]],
      ['the summary is as old as the answer', { summary: 40 }, [POST]],
      ['the other message was read', { other: { readAt: ago(35) } }, [LATCH]],
      ['he named the replies he answered', { mine: { reReplies: ['A1'] } }, []],
      ['he replied on the first post', { mine: { re: 'opener' } }, []],
      ['he replied on the description', { mine: { re: 'description' } }, []],
      ['he closed the thread', { thread: { closed: { how: 'acked', by: 'human', at: ago(5) } } }, []],
    ])('stays as it was when %s', (_what, o, left) => { expect(open(sent(o))).toEqual(left); expect(row(sent(o))?.faults).toBeUndefined() })
  })

  it('a thread a task closed keeps what he has not read unread: done while closed, his to read when it opens again', () => {
    const t = { ...base, id: 'th-00000000000e', title: 'The gate', state: 'answered', closed: { how: 'acked', by: 'task:t1', at: ago(30) }, messages: [his('01', 60, 'Is the gate mended?', { req: 1, round: 'A', answer: { text: HINGE, at: ago(40) }, answerFiled: 'x', replies: [rp('A1', 40, HINGE)] })] } as unknown as OrgThread
    const { made } = listAfter(t)
    expect(made.messages[0]!.replies![0]!.acted).toBeUndefined()
    expect(threadItems({ ...made, closed: undefined } as never).filter((i) => itemStatus(i, NOW) === 'read')).toHaveLength(1)
    const row = [...lookAtNode({ version: 1, taskId: NODE, threads: [t] } as ThreadsFile, { req: 2, thread: 1 }, ago(0))].find((r) => typeof r === 'object' && !!r) as LookRow
    expect(row).toMatchObject({ closedUnread: 1, unread: [0, 0], back: 0, gone: 0 })
  })

  describe('an answer only his choice on a decision marked read', () => {
    const PICK = 'Oak lasts longer in the wet ground by the gate, so I would take oak for both posts.'
    const at = ago(40)
    const chose = (o: { mine?: object; hinge?: object; thread?: object; later?: object[] } = {}) => ({ ...base, id: 'th-00000000000e', title: 'The gate', state: 'working', updatedAt: ago(40), messages: [
      his('01', 90, 'Is the gate mended?', { req: 1, round: 'A', readAt: at, answer: { text: HINGE, at: ago(80) }, answerFiled: 'x', replies: [rp('A1', 80, HINGE, o.hinge)], ...o.mine }),
      his('02', 85, 'Which wood for the posts?', { req: 2, round: 'A', readAt: at, answer: { text: PICK, at: ago(55) }, answerFiled: 'x', replies: [rp('A2', 55, PICK, { kind: 'ask', ask: 'Oak or pine?', askId: 'ak-1', choices: [{ id: 'o', label: 'Oak' }], acted: { at, how: 'choice' } })] }),
      his('03', 40, 'Oak', { chose: true, readsNothing: true, reactsTo: { req: 2 } }), ...o.later ?? [],
    ], ...o.thread }) as unknown as OrgThread
    const unread = (t: OrgThread) => threadItems(listAfter(t).made as never).filter((i) => itemStatus(i, NOW) === 'read').map((i) => i.reply!.text)
    const row = (t: OrgThread) => [...lookAtNode({ version: 1, taskId: NODE, threads: [t] } as ThreadsFile, { req: 1, thread: 1 }, ago(0))].find((r) => typeof r === 'object' && !!r) as LookRow
    it('is his to read, the decision itself is not, and the look counts it apart', () => {
      expect(unread(chose())).toEqual([HINGE])
      expect(row(chose())).toMatchObject({ byChoice: { replies: 1, newUnder: true }, unread: [0, 1], back: 0, gone: 0, lost: 0 })
      expect(row(chose()).faults).toBeUndefined()
    })
    it.each<[string, Parameters<typeof chose>[0]]>([
      ['he acknowledged it later', { hinge: { acted: { at: ago(30), how: 'ack' } } }],
      ['its message was read at another time', { mine: { readAt: ago(39) } }],
      ['a later message of his read what came before it', { later: [his('04', 30, 'And the latch?', { req: 3, round: 'A' })] }],
      ['he closed the thread', { thread: { state: 'answered', closed: { how: 'acked', by: 'human', at: ago(20) } } }],
    ])('stays read when %s', (_, o) => {
      expect(unread(chose(o))).toEqual([])
      expect(row(chose(o))).toMatchObject({ back: 0, gone: 0, lost: 0 })
      expect(row(chose(o)).byChoice).toBeUndefined()
      expect(row(chose(o)).faults).toBeUndefined()
    })
  })

  it('holding words and the summary that repeats them are one message: unread where his card drew them with a key (the holding switch), asking nothing where it drew none', () => {
    const HOLD = 'I am looking at the gate, the fence and the latch now, and I write here once I know which of them the wind broke.'
    const t = { ...base, id: 'th-00000000000e', title: 'The gate', state: 'working', messages: [
      his('01', 90, 'Is the gate mended?', { req: 1, round: 'A', readAt: ago(70), answer: { text: HINGE, at: ago(80) }, answerFiled: 'x', replies: [rp('A1', 80, HINGE)] }),
      his('02', 60, 'And the fence?', { req: 2, round: 'A', answer: { text: HOLD, at: ago(55), interim: true }, answerFiled: 'x', replies: [rp('A1', 55, HOLD, { kind: 'working' }), rp('A2', 50, HOLD, { kind: 'update', from: 'summary', placed: true }), rp('A3', 20, FENCE, { kind: 'update', from: 'summary', placed: true })] }),
    ], reply: FENCE, replyAt: ago(20), entriesRead: { description: ago(80) } } as unknown as OrgThread
    expect(texts(t).filter((w) => w === HOLD)).toHaveLength(1)
    const toRead = () => threadItems(listAfter(t).made as never).filter((i) => itemStatus(i, NOW) === 'read').map((i) => i.reply!.text)
    expect(toRead()).toEqual([FENCE])
    setHoldingAckRead(() => '2026-01-01T00:00:00.000Z')
    try { expect(toRead()).toEqual([HOLD, FENCE]) } finally { setHoldingAckRead(() => undefined) }
  })
})
