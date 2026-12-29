/**
 * What the step `read_by_time` (src/core/org/thread-read-by-time.ts) is proved by: cards by hand, one for each shape it meets, and
 * `proof`, which holds one card to the whole of it. With the time rule off after the step, all he and Walnut's own readers see of the
 * card is what they saw with the rule on before it: its status and boxes, whether it has news, what the card draws, the sweep's unread
 * list and the close Walnut makes by itself; now, open again where it is closed, and after each write that comes next. Invented garden data.
 */
import { answerMark } from '../../src/core/org/answer-mark.js'
import { inShape } from '../../src/core/org/thread-one-shape-steps.js'
import type { ReadByTime } from '../../src/core/org/thread-read-by-time.js'
import { settleVerdict } from '../../src/core/org/thread-settle.js'
import { status5Of, type Status5Thread } from '../../src/core/org/thread-status5.js'
import { afterNextWrite, asStored, opened, seesOf } from '../../src/core/org/thread-step-check.js'
import { sweepUnseen } from '../../src/core/org/thread-sweep.js'
import { cardView, exchangesOf, hasThreadNews, withoutTimeRule } from '../../src/core/org/thread-view.js'
import { fileMessage, normalizeThreads, updateThread, type OrgThread, type ThreadsFile } from '../../src/core/org/threads-model.js'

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
  // A reply whose own record says it is his still: unread, put aside, a decision that waits.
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
]

export const readOne = (t: unknown, node = 'bed-a'): OrgThread => normalizeThreads({ version: 1, taskId: node, threads: [structuredClone(t)] } as never, node).threads[0]!
export const step = 'read_by_time' as const

/** What he and Walnut's own readers see of `t`. */
function facts(t: OrgThread, now: number) {
  const s = status5Of(t as unknown as Status5Thread, now), view = cardView(t, undefined, { reply: true })
  return {
    status: JSON.stringify([s, seesOf(t, now), t.closed ?? null, t.snoozed ?? null]), news: hasThreadNews(t), draws: view.entries!.map((e) => JSON.stringify([e.kind, e.text, e.at])),
    asks: JSON.stringify([view.waiting, view.asks!].map((xs) => xs.map((x) => x.n))), sweep: sweepUnseen(t, now).map((u) => JSON.stringify(u)), settle: JSON.stringify(settleVerdict(t, { version: 1, taskId: 'bed-a', threads: [t] }, { now })),
  }
}
type Facts = ReturnType<typeof facts>

/** Each way the card can stand, and each write that can come next. */
function doors(was: OrgThread, node: string, now: number): Record<string, (t: OrgThread) => OrgThread> {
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
const tried = (f: () => Facts): Facts | string => { try { return f() } catch (err) { return `refused: ${(err as { code?: string }).code ?? String(err)}` } }

export interface Proof {
  /** The step's own answer, and the card it left. */
  b: ReadByTime; made: Raw; faults: unknown[]
  /** What is otherwise than it was, one line each: none where the step holds. */
  wrong: string[]
  /** The ways in which Walnut closed it by itself with the rule and leaves it open without: the verdict asks the rule of the summary, and takes no mark on it. */
  stays_open: string[]
  /** What an older mark on the card (`known`) alone reads. His next message ends that mark, and without the rule nothing reads these then: his Follow up is not held to on such a card. */
  by_known: string[]
  /** News over a summary that is an answer his still by its record: the older words the summary carried get a message of their own then, his to read as that answer is. */
  note_back: string[]
  held: number
}
/** `kept` after the step, held to what the head of this file says. */
export function proof(kept: Raw, now: number, node = 'bed-a'): Proof {
  const x = inShape(kept, (t) => readOne(t, node), now, [step], { named: new Set() }), b = x.byTime!, was = readOne(kept, node), is = readOne(x.made, node)
  const out: Proof = { b, made: x.made, faults: x.faults, wrong: [], stays_open: [], by_known: [], note_back: [], held: 0 }
  // Where something is his still, his Follow up reads it by the very rule that goes.
  const over = facts(opened(was), now), all = !over.sweep.length && !over.news && seesOf(opened(was), now).unread === 0
  const known = (t: OrgThread) => withoutTimeRule(() => exchangesOf(opened(t)).flatMap((e) => (e.known ? [e.messages.at(-1)?.id ?? 'opener'] : []))), alone = known({ ...is, known: undefined })
  out.by_known = known(is).filter((k) => !alone.includes(k))
  for (const [name, door] of Object.entries(doors(was, node, now))) {
    if ((!all || out.by_known.length) && name.startsWith('his Follow up')) continue
    out.held++
    const on = tried(() => facts(door(was), now)), after = tried(() => facts(door(is), now)), off = withoutTimeRule(() => tried(() => facts(door(is), now)))
    if (JSON.stringify(after) !== JSON.stringify(on)) out.wrong.push(`${name}, the rule on`)
    if (typeof on === 'string' || typeof off === 'string') { if (on !== off) out.wrong.push(`${name}: ${JSON.stringify([on, off]).slice(0, 200)}`); continue }
    if (on.settle !== off.settle && JSON.parse(on.settle).closes && JSON.parse(off.settle).why === 'not_seen_on_card' && is.reply?.trim()) { out.stays_open.push(name); off.settle = on.settle }
    // What its own reply says he has not read is news once the rule is gone, and nothing else is.
    if (b.unread_by_record.length) {
      const more = off.sweep.filter((u) => !on.sweep.includes(u)).map((u) => JSON.parse(u).id as string), words = (f: Facts) => f.draws.map((e) => JSON.parse(e)[1] as string)
      // The summary that is one of these comes with it, and its note, drawn alone before, in the one box of the two.
      const theirs = new Set([...b.unread_by_record, ...(exchangesOf(opened(is)).some((e) => b.unread_by_record.includes(e.messages.at(-1)?.id ?? 'opener') && is.reply?.startsWith((e.answer ?? e.opener!).text.slice(0, 80))) ? ['description'] : [])])
      if (more.every((id) => theirs.has(id)) && words(on).every((w) => words(off).some((x) => x.includes(w)))) Object.assign(off, { news: on.news, draws: on.draws, sweep: on.sweep, settle: on.settle })
    }
    if (name === 'news' && b.unread_by_record.length && on.status !== off.status) {
      const [a, z] = [on, off].map((f) => JSON.parse(f.status)[0] as { thread: string; messages: Record<string, string> }), more = Object.keys(z!.messages).filter((id) => a!.messages[id] !== z!.messages[id]), older = new Set(readOne(kept, node).messages.flatMap((m) => ((m as Raw).replies ?? []).map((r: Raw) => r.id)))
      if (a!.thread === z!.thread && more.every((id) => z!.messages[id] === 'read' && !older.has(id))) { out.note_back.push(...more); off.status = on.status }
    }
    for (const k of Object.keys(on) as Array<keyof Facts>) if (JSON.stringify(on[k]) !== JSON.stringify(off[k])) out.wrong.push(`${name}: ${k} was ${String(on[k]).slice(0, 400)} and is ${String(off[k]).slice(0, 400)}`)
  }
  return out
}
