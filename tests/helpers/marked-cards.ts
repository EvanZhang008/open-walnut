/**
 * Cards by hand, one for each shape words of the node are kept in, whose old words he read long ago: each has the read mark the change
 * of 2026-12-29 gave it (`readAt` on an answer, `entriesRead` on a first post or a summary), from when a later message of his was taken
 * for a reading by the time that had passed. That guess is gone, so the marks alone say it (tests/core/org/thread-marked-cards.test.ts).
 * Nothing is marked that waits for his decision or that he put aside; a reply that only is not acted on is marked, and the page goes on calling it unread.
 * And what he and Walnut's own readers see of a card, now and after each write that can come next. Invented garden data.
 */
import { answerMark } from '../../src/core/org/answer-mark.js'
import { settleVerdict } from '../../src/core/org/thread-settle.js'
import { status5Of, type Status5Thread } from '../../src/core/org/thread-status5.js'
import { afterNextWrite, asStored, opened, seesOf } from '../../src/core/org/thread-step-check.js'
import { sweepUnseen } from '../../src/core/org/thread-sweep.js'
import { cardView, hasThreadNews } from '../../src/core/org/thread-view.js'
import { fileMessage, normalizeThreads, updateThread, type OrgThread, type ThreadsFile } from '../../src/core/org/threads-model.js'
import { named } from '../../src/core/org/which-message-name.js'

export type Raw = Record<string, any>
// Closed less than a week ago: the database leaves an older one out of a read.
const T0 = Date.now() - 2 * 86_400_000
export const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
export const th = (n: number) => `th-${String(n).padStart(12, '0')}`
export const tm = (n: number) => `tm-${String(n).padStart(12, '0')}`
export const his = (n: number, min: number, more: Raw = {}): Raw => ({ id: tm(n), at: at(min), text: `How is bed ${n}?`, via: 'chat', n, req: n, round: 'A', ...more })
/** An answer kept on his message alone that no write files anew: the mark on it says it was filed. */
export const slot = (min: number, text: string, more: Raw = {}): Raw => ({ ...bareSlot(min, text, more), answerFiled: answerMark({ at: at(min), text }) })
/** The same without that mark: the next write of its node files it as a reply. */
export const bareSlot = (min: number, text: string, more: Raw = {}): Raw => ({ answer: { text, at: at(min), ...more } })
export const reply = (n: number, min: number, text: string, more: Raw = {}): Raw => ({ name: 'A1', id: `rp-${String(n).padStart(12, '0')}`, n: 90 + n, from: 'answer', at: at(min), filedAt: at(min), text, kind: 'answer', placed: true, ...more })
export const said = (n: number, min: number, text: string, more: Raw = {}): Raw => ({ replies: [reply(n, min, text, more)] })
const pressed = (min: number): Raw => ({ acted: { at: at(min), how: 'ack', by: 'human' } })
export const card = (n: number, messages: Raw[], more: Raw = {}): Raw => ({ id: th(n), title: 'Beds', state: 'answered', by: 'agent', tno: n, nextN: 99, createdAt: at(0), updatedAt: at(60), messages, ...more })
/** His next message, answered and read by his own press, so nothing else on the card asks for him. */
export const next = (n: number, min: number, more: Raw = {}): Raw => his(n, min, { ...said(n, min + 1, `Bed ${n} is dug.`, pressed(min + 2)), ...more })
/** The same with its answer on his message too, as every write keeps it, and the old mark of his press. */
const answered = (n: number, min: number): Raw => next(n, min, { ...slot(min + 1, `Bed ${n} is dug.`), readAt: at(min + 2) })
const post = (more: Raw = {}): Raw => ({ opener: { id: 'rp-0000000000aa', n: 1, req: 50, round: 'A', text: 'The van brings the soil at noon.', at: at(1), from: 'node', by: 'agent', ...more } })
/** The same first post with the reply every write since numbers files of it, no act of his on it, and `more` replies beside it. */
const postA1 = (...more: Raw[]): Raw => post({ replies: [{ name: 'A1', id: 'rp-0000000000aa', from: 'opener', kind: 'update', at: at(1), filedAt: at(1), text: 'The van brings the soil at noon.' }, ...more] })
/** His words typed on the card, which filed no record of what they read then. */
const follows = (n: number, min: number): Raw => his(n, min, { via: 'follow-up', readsNothing: true, round: 'C', by: 'human' })
const SUMMARY = { reply: 'The fence along the beds is painted.', replyAt: at(4), reply_by: 'agent' }
const LONG = 'The soil of this bed is too wet to dig today. '.repeat(80).trim(), GATE = 'The gate is oiled.'
const HE = { how: 'acked', at: at(50), by: 'human' }

export const cards = (): Raw[] => [
  // Read by time alone: open, closed by the agent, a first post, a summary, put aside, and one from before numbers.
  card(1, [his(1, 1, slot(2, GATE)), next(2, 10)]),
  card(2, [his(3, 1, slot(2, GATE)), next(4, 10)], { closed: { how: 'dropped', at: at(50), by: 'agent' } }),
  card(3, [next(5, 10)], post()),
  card(4, [next(6, 10)], SUMMARY),
  card(5, [his(7, 1, slot(2, GATE)), next(8, 10)], { snoozed: { until: new Date(Date.now() + 86_400_000).toISOString(), at: at(40), by: 'human' } }),
  card(6, [his(9, 1, { ...bareSlot(2, GATE), req: undefined, round: undefined, n: undefined }), his(10, 10, { ...bareSlot(11, 'Bed 10 is dug.'), readAt: at(12), req: undefined, round: undefined, n: undefined })], { tno: undefined, nextN: undefined }),
  // Filed after his next message, so the one after that read it; so for a long one he had no time for.
  card(7, [his(11, 1, slot(2, GATE, { filedAt: at(12) })), next(12, 10), next(13, 20)]),
  card(8, [his(14, 1, slot(2, LONG)), next(15, 3), next(16, 20)]),
  // Merged in: only what he wrote since reads it.
  card(9, [his(17, 1, { ...slot(2, GATE), mergedFrom: th(90), mergedAt: at(15) }), next(18, 10), next(19, 20)]),
  // A decision waits beside it.
  card(10, [his(20, 1, slot(2, GATE)), his(21, 10, said(21, 12, 'Larch or oak?', { kind: 'ask', from: 'ask', ask: 'Larch or oak?', askId: 'wood', options: ['Larch', 'Oak'] }))], { state: 'needs', needsAt: at(12), ask: 'Larch or oak?', askId: 'wood', options: [{ id: 'a', label: 'Larch' }, { id: 'b', label: 'Oak' }] }),
  // Not one of them: his press put the old mark too; unread; unread for it was filed last.
  card(11, [his(22, 1, { ...slot(2, GATE), readAt: at(3) }), next(23, 10)]),
  // A reply beside it is read by his press, its old mark by the rule alone.
  card(12, [his(24, 1, { ...slot(2, GATE), ...said(24, 2, GATE, pressed(3)) }), next(25, 10)]),
  card(13, [next(26, 1), his(27, 10, slot(11, GATE))]),
  card(14, [his(28, 1, slot(2, GATE, { filedAt: at(30) })), next(29, 10)]),
  // He closed it himself; and one closed for him by a reaction of his elsewhere, which news alone opens again.
  card(15, [his(30, 1, slot(2, GATE)), next(31, 10)], { closed: HE }),
  card(16, [his(34, 1, { ...slot(2, GATE), ...said(34, 2, GATE, pressed(3)) }), next(35, 10)], { closed: { ...HE, reacted: true }, ...SUMMARY }),
  // A reply whose own record says he has not acted on it: every reader but the word on that message took it for read, and still does. Then the two that stay his: put aside, a decision that waits.
  card(17, [his(32, 1, { ...slot(2, GATE), ...said(32, 2, GATE) }), next(33, 10)]),
  card(18, [his(36, 1, { ...slot(2, GATE), ...said(36, 2, GATE, { snoozed: { until: new Date(Date.now() + 86_400_000).toISOString(), at: at(3), by: 'human' } }) }), next(37, 10)]),
  card(19, [his(38, 1, { ...slot(2, 'Larch or oak?'), ...said(38, 2, 'Larch or oak?', { kind: 'ask', from: 'ask', ask: 'Larch or oak?', askId: 'wood', options: ['Larch', 'Oak'] }) }), next(39, 10)], { state: 'needs', needsAt: at(2), ask: 'Larch or oak?', askId: 'wood', options: [{ id: 'a', label: 'Larch' }, { id: 'b', label: 'Oak' }] }),
  // No mark that it was filed: the next write makes a new reply of it.
  card(20, [his(40, 1, bareSlot(2, GATE)), next(41, 10)]),
  // The summary is the answer: one thing, marked once. And a summary beside one of the two, with keys in its mark no reader takes.
  card(21, [his(42, 1, slot(4, SUMMARY.reply)), next(43, 10)], SUMMARY),
  card(22, [his(44, 1, slot(2, GATE)), next(45, 10)], { ...SUMMARY, entriesRead: { opener: at(0), later: 'x', description: at(1) } }),
  // Ones Walnut closes by itself: with no summary, with one, and with one that is the answer.
  card(23, [his(46, 1, { ...slot(2, GATE), ...said(46, 2, GATE, pressed(3)) }), answered(47, 10)]),
  card(24, [his(48, 1, slot(2, GATE)), answered(49, 10)], SUMMARY),
  card(25, [his(50, 1, slot(4, SUMMARY.reply)), answered(51, 10)], SUMMARY),
  // As the release before stored a first post and a summary, each a numbered reply, and his follow-up on the card; and a post with an answer that follow-up marked.
  card(26, [follows(52, 10)], { ...postA1({ ...reply(53, 4, SUMMARY.reply, { name: 'A2', from: 'summary' }) }), ...SUMMARY, reactedAt: at(10), state: 'working' }),
  card(27, [his(54, 5, { ...slot(6, GATE), ...said(54, 6, GATE, { name: 'B1' }), round: 'B', req: 51, readAt: at(10) }), follows(55, 10)], { ...postA1(), reactedAt: at(10), known: { through: tm(54), at: at(10), by: 'human' }, state: 'working' }),
]

/** A card as a store gives it: each of its words named the message it is, as a start does for cards of before. */
export const readOne = (t: unknown, node = 'bed-a'): OrgThread => named(normalizeThreads({ version: 1, taskId: node, threads: [structuredClone(t)] } as never, node).threads[0]!)

/** What he and Walnut's own readers see of `t`. */
export function facts(t: OrgThread, now: number) {
  const s = status5Of(t as unknown as Status5Thread, now), view = cardView(t, undefined, { reply: true })
  return {
    status: JSON.stringify([s, seesOf(t, now), t.closed ?? null, t.snoozed ?? null]), news: hasThreadNews(t), draws: view.entries!.map((e) => JSON.stringify([e.kind, e.text, e.at])),
    asks: JSON.stringify([view.waiting, view.asks!].map((xs) => xs.map((x) => x.n))), sweep: sweepUnseen(t, now).map((u) => JSON.stringify(u)), settle: JSON.stringify(settleVerdict(t, { version: 1, taskId: 'bed-a', threads: [t] }, { now })),
  }
}
export type Facts = ReturnType<typeof facts>

/** Each way the card can stand, and each write that can come next. */
export function doors(was: OrgThread, node: string, now: number): Record<string, (t: OrgThread) => OrgThread> {
  const when = new Date(now).toISOString(), by = `task:${node}` as const, file = (t: OrgThread): ThreadsFile => ({ version: 1, taskId: node, threads: [t] })
  const write = (f: (cur: ThreadsFile) => ThreadsFile) => (t: OrgThread) => asStored(file(t), f(file(t)), when).threads.find((x) => x.id === t.id)!
  const news = write((f) => updateThread(f, was.id, { state: 'answered', reply: 'The south bed needs a bucket of lime this week.' }, by, when).file)
  const followUp = write((f) => fileMessage(f, { text: 'And how is the south bed?', via: 'follow-up', at: when, threadId: was.id, messageId: 'tm-0000000000ee' }).file)
  const reopen = write((f) => updateThread(f, was.id, { reopen: true }, 'human', when).file)
  const later = (t: OrgThread) => afterNextWrite(t, now)
  return {
    'as it is': (t) => t, 'the next write': later, 'news': news, 'his Follow up': followUp, 'his Follow up, then a write': (t) => later(followUp(t)),
    ...(was.closed ? { 'as if open': opened, 'as if open, the next write': (t: OrgThread) => later(opened(t)), 'his reopen': reopen, 'his reopen, then a write': (t: OrgThread) => later(reopen(t)) } : {}),
  }
}
export const tried = (f: () => Facts): Facts | string => { try { return f() } catch (err) { return `refused: ${(err as { code?: string }).code ?? String(err)}` } }

/** Each card's marks: by his message, the minute he read its answer; the first post's and the summary's own. */
const MARKS: Record<number, { read?: Record<number, number>; entries?: { opener?: number; description?: number } }> = {
  1: { read: { 1: 10 } }, 2: { read: { 3: 10 } }, 3: { entries: { opener: 1 } }, 4: { entries: { description: 4 } }, 5: { read: { 7: 10 } }, 6: { read: { 9: 10 } }, 7: { read: { 11: 20 } },
  8: { read: { 14: 20 } }, 9: { read: { 17: 20 } }, 10: { read: { 20: 10 } }, 12: { read: { 24: 10 } }, 15: { read: { 30: 10 } }, 16: { read: { 34: 10 }, entries: { description: 4 } }, 17: { read: { 32: 10 } }, 20: { read: { 40: 10 } },
  21: { read: { 42: 10 } }, 22: { read: { 44: 10 }, entries: { description: 4 } }, 23: { read: { 46: 10 } }, 24: { read: { 48: 10 }, entries: { description: 4 } }, 25: { read: { 50: 10 } }, 26: { entries: { opener: 1, description: 4 } }, 27: { entries: { opener: 1 } },
}
/** The cards that have marks, with and without them; `keys`: what is marked, by what a press on it names. */
export const markedCards = (): Array<{ no: number; kept: Raw; made: Raw; keys: string[] }> => cards().flatMap((kept, i) => {
  const no = i + 1, marks = MARKS[no]
  if (!marks) return []
  const read = Object.fromEntries(Object.entries(marks.read ?? {}).map(([n, min]) => [tm(Number(n)), at(min)])), entries = Object.fromEntries(Object.entries(marks.entries ?? {}).map(([k, min]) => [k, at(min)]))
  const made = { ...kept, messages: kept.messages.map((m: Raw) => (read[m.id] ? { ...m, readAt: read[m.id] } : m)), ...(marks.entries ? { entriesRead: { ...kept.entriesRead, ...entries } } : {}) }
  return [{ no, kept, made, keys: [...Object.keys(read), ...Object.keys(entries)] }]
})

/** A made-up stored card with the marks it has once each of his messages marked, as it was filed, what stood on the card before it. */
export function withReadMarks(t: Raw): Raw {
  const his: string[] = t.messages.filter((m: Raw) => !m.readsNothing).map((m: Raw) => m.at).sort(), after = (min?: string) => (min ? his.find((x) => x > min) : undefined)
  const messages = t.messages.map((m: Raw) => { const by = after(m.answer?.at); return by && !m.readAt ? { ...m, readAt: by } : m; });
  const marks = { ...(after(t.opener?.at) ? { opener: t.opener.at } : {}), ...(after(t.replyAt) ? { description: t.replyAt } : {}) };
  return { ...t, messages, ...(Object.keys(marks).length ? { entriesRead: { ...marks, ...t.entriesRead } } : {}) };
}
