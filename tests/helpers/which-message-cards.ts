/**
 * Made-up cards that keep words of the node outside a message (src/core/org/which-message.ts): an answer on his message, a first post, a summary.
 * Each stored as a release before those words named their message wrote it. `QUIET`: nothing new for him, for a message he read says the words;
 * `UNREAD`: something to read, named as `unreadOf` names it. Invented garden data.
 */
import { replyKeyOf } from '../../src/core/org/thread-said.js'
import { at, bareSlot, card, his, reply, said, slot, th, tm, type Raw } from './marked-cards.js'

export const ACK = { acted: { at: at(20), how: 'ack', by: 'human' } }
/** Read by the rules of before his acts were kept on each reply: no press of his says it. */
export const OLD = { acted: { at: at(20), how: 'legacy' } }
const AWAY = new Date(Date.now() + 86_400_000).toISOString()
export const GATE = 'The gate is oiled.', FENCE = 'The fence along the beds is painted and dry.', LONG = `${FENCE}\n\nThe van brings the soil at noon, and the beds are filled after that.`
export const post = (text: string, more: Raw = {}): Raw => ({ opener: { id: 'rp-0000000000aa', n: 1, req: 50, round: 'A', text, at: at(1), from: 'node', by: 'agent', ...more } })
export const summary = (text: string, min = 30, more: Raw = {}): Raw => ({ reply: text, replyAt: at(min), reply_by: 'agent', ...more })
const LOOKING = 'I am looking at the fence.', WOOD = 'Larch lasts longer by the wall. Larch or oak?', ASK = { kind: 'ask', from: 'ask', ask: 'Larch or oak?', askId: 'wood', options: ['Larch', 'Oak'] }
const CHOSE = { acted: { at: at(26), how: 'answer', by: 'human' } }
const NOTED = `${LONG}\n\n**Earlier on this card:** ${GATE}`
const DRY = `${LONG} ${'It is quite dry there. '.repeat(30)}`

export const QUIET: Array<[string, Raw]> = [
  ['a summary equal to a reply', card(1, [his(1, 1, said(1, 2, FENCE, ACK))], summary(FENCE))],
  ['a summary that is a part of a reply', card(2, [his(1, 1, said(1, 2, LONG, ACK))], summary(FENCE))],
  ['a summary joined of two answers', card(3, [his(1, 1, said(1, 2, GATE, ACK)), his(2, 5, said(2, 6, FENCE, { ...ACK }))], summary(`${GATE}\n\n${FENCE}`))],
  ['an answer that grew: its first words are still on his message', card(4, [his(1, 1, { ...slot(2, FENCE), ...said(1, 9, LONG, OLD) })])],
  ['the same from before the mark that it was filed', card(13, [his(1, 1, { ...bareSlot(2, FENCE), ...said(1, 9, LONG, OLD) })])],
  ['a copy filed twice, under two of his messages', card(5, [his(1, 1, { ...slot(3, GATE), ...said(1, 3, GATE, OLD) }), his(2, 2, { ...slot(3, FENCE), req: 1, ...said(2, 9, LONG, { ...OLD, name: 'A2' }) })])],
  ['a merged card: the answer came with it, its words are in a reply here', card(6, [his(1, 1, { ...slot(2, FENCE), mergedFrom: th(90), mergedAt: at(10), ...said(1, 9, LONG, OLD) })], { was: [th(90)] })],
  ['closed by an agent', card(7, [his(1, 1, said(1, 2, FENCE, ACK))], { ...summary(FENCE), closed: { how: 'dropped', at: at(50), by: 'agent' } })],
  ['a first post said again in full', card(8, [], { ...post(FENCE, { replies: [reply(1, 9, LONG, OLD)] }) })],
  ['a restated answer: the summary says it with more air', card(9, [his(1, 1, said(1, 2, FENCE, ACK))], summary(FENCE.replace(/ /g, '  ')))],
  ['a summary the store cut', card(10, [his(1, 1, said(1, 2, DRY, ACK))], summary(`${DRY.replace(/\s+/g, ' ').slice(0, 399).trimEnd()}\u2026`))],
  ['one he put aside: no copy of it comes back sooner', card(11, [his(1, 1, said(1, 2, FENCE, { snoozed: { until: AWAY, at: at(20), by: 'human' } }))], summary(FENCE))],
  ['a summary with an earlier note, both said by replies', card(12, [his(1, 1, said(1, 2, GATE, ACK)), his(2, 5, said(2, 6, FENCE, ACK))], summary(`${FENCE}\n\n**Earlier on this card:** ${GATE}`))],
  ['a question he answered, asked again in the same words and answered again', card(14, [his(1, 1, { replies: [reply(1, 2, WOOD, { ...ASK, ...CHOSE }), reply(2, 25, WOOD, { ...ASK, name: 'A2', ...CHOSE })] })], summary(WOOD))],
  ['a holding line, still on his message and in the summary', card(15, [his(1, 1, { ...slot(2, LOOKING, { interim: true }), replies: [reply(1, 2, LOOKING, { interim: true, ...OLD }), reply(2, 9, FENCE, { ...OLD, name: 'A2' })] })], summary(LOOKING))],
  ['a card from before replies had ids', card(16, [his(1, 1, { ...bareSlot(2, FENCE), readAt: at(20), req: undefined, round: undefined, n: undefined })], { ...summary(FENCE), tno: undefined, nextN: undefined })],
  ['closed and opened again', card(17, [his(1, 1, said(1, 2, FENCE, ACK))], { ...summary(FENCE), reopenedByHim: at(55) })],
  ['closed by his acknowledge, the summary one reply of two paragraphs and an earlier note no message says', card(18, [his(1, 1, said(1, 2, LONG, ACK))], {
    ...summary(NOTED), last: 'rp-000000000001', ackedAt: at(40), closed: { how: 'acked', at: at(40), by: 'human' }, seenNote: replyKeyOf(NOTED) })],
]
export const UNREAD: Array<[string, Raw, string[]]> = [
  ['a reply he has not read, and the summary that says it', card(21, [his(1, 1, said(1, 2, FENCE))], summary(FENCE)), ['rp-000000000001']],
  ['a summary no message says', card(22, [his(1, 1, said(1, 2, GATE, ACK))], summary(FENCE)), ['words of description']],
  ['an answer beside another reply', card(23, [his(1, 1, { ...slot(2, FENCE), ...said(1, 9, GATE) })]), ['rp-000000000001', `words of ${tm(1)}`]],
  ['a first post no reply holds', card(24, [his(1, 0, said(1, 6, GATE, ACK))], post(FENCE)), ['words of opener']],
  ['words of a card from before numbers', card(25, [his(1, 1, { ...bareSlot(2, FENCE), req: undefined, round: undefined, n: undefined })], { tno: undefined, nextN: undefined }), ['A1']],
  ['a long answer of which only a part is a reply he read', card(26, [his(1, 1, slot(3, LONG)), his(2, 2, { ...slot(3.1, FENCE, { part: true }), ...said(2, 3.1, FENCE, ACK) })]), [`words of ${tm(1)}`]],
  ['the same from before the mark that it was filed', card(27, [his(1, 1, bareSlot(3, LONG)), his(2, 2, { ...bareSlot(3.1, FENCE, { part: true }), ...said(2, 3.1, FENCE, ACK) })]), [`words of ${tm(1)}`]],
  ['one answer on his message and in the summary, with no message of its own', card(28, [his(1, 1, { ...bareSlot(2, FENCE), ...said(1, 9, GATE, ACK) })], summary(FENCE, 2)), ['words of description']],
  ['a summary joined of an answer he read and words no message says', card(29, [his(1, 1, said(1, 2, GATE, ACK))], summary(`${GATE}\n\n${FENCE}`)), ['words of description']],
  ['a question that waits, in the words of the summary', card(30, [his(1, 1, said(1, 2, WOOD, ASK))], { ...summary(WOOD, 2), state: 'needs', needsAt: at(2), ask: 'Larch or oak?', askId: 'wood', options: [{ id: 'a', label: 'Larch' }, { id: 'b', label: 'Oak' }] }), []],
  ['two cards\' last answers: the older one read, the newer one in the summary', card(31, [his(1, 1, said(1, 2, FENCE, ACK)), his(2, 5, said(2, 6, GATE))], summary(GATE, 6)), ['rp-000000000002']],
]
/** Every such card, each a copy of its own. */
export const madeUpKept = (): Array<[string, Raw]> => JSON.parse(JSON.stringify([...QUIET, ...UNREAD].map(([what, raw]) => [what, raw]))) as Array<[string, Raw]>
