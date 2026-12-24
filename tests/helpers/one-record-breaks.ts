/**
 * Every way we know of getting older threads wrong when they are read as one record per message
 * (src/core/org/thread-one-record.ts), each done to the outcome, on made-up threads of every shape: for
 * tests/core/org/thread-one-record-check.test.ts, where the check must tell each thread a break changed.
 */
import { lookAtNode, type LookRow } from '../../src/core/org/one-record-look.js'
import { oneRecordSteps } from '../../src/core/org/thread-one-record.js'
import type { OrgThread, ThreadsFile } from '../../src/core/org/threads-model.js'
import { MADE_UP_NOW, madeUpThread, seeded } from './made-up-threads.js'

export const AT = new Date(MADE_UP_NOW).toISOString()
export const MARKS = { req: 1, thread: 1 }
export type Loose = Record<string, any>
const at = (min: number) => new Date(MADE_UP_NOW - min * 60_000).toISOString()
const choices = [{ id: 'n', label: 'North', detail: 'Full sun from ten.' }, { id: 's', label: 'South', detail: 'Nearer the tap.' }]
const LONG = Array.from({ length: 260 }, (_, i) => `Row ${i} is dry.`).join(' ')
/** Shapes the made-up threads seldom or never have. */
export const SHAPES = [
  // His own press, a task the work was handed to, a snooze, a question kept open, images on his message.
  { id: 'th-0000000000f0', title: 'The gate', state: 'needs', by: 'agent', createdAt: at(90), updatedAt: at(20), needsAt: at(20), ask: 'North or south?', askId: 'ask-1', options: choices, reply: 'Which bed do the tomatoes go in this year?', replyAt: at(20), tno: 1, nextN: 5,
    messages: [{ id: 'tm-0000000000f0', at: at(80), text: 'Is the gate mended?', images: ['gate.png'], req: 1, round: 'A', n: 1, replies: [
      { id: 'rp-0000000000f1', name: 'A1', n: 2, at: at(70), filedAt: at(70), kind: 'answer', from: 'answer', text: 'The hinge is new and the gate shuts without a push from the inside.', by: 'task:t1', sid: 's1', handedTo: ['task-2'], acted: { at: at(60), how: 'ack' } },
      { id: 'rp-0000000000f2', name: 'A2', n: 3, at: at(50), filedAt: at(50), kind: 'update', from: 'summary', text: LONG, by: 'task:t1', sid: 's1', snoozed: { until: at(-600), at: at(40), by: 'human' } },
      { id: 'rp-0000000000f3', name: 'A3', n: 4, at: at(20), filedAt: at(20), kind: 'ask', from: 'summary', text: 'Which bed do the tomatoes go in this year?', ask: 'North or south?', askId: 'ask-1', choices, by: 'task:t1', sid: 's1', keptOpen: at(10) },
    ] }] },
  // A decision that offers nothing in its message: the thread's own choices alone.
  { id: 'th-0000000000f4', title: 'The fence', state: 'needs', by: 'agent', createdAt: at(90), updatedAt: at(30), needsAt: at(30), ask: 'Oak or pine?', options: choices, messages: [], opener: { from: 'node', by: 'agent', at: at(30), text: 'The fence fell in the storm last night.\n\nTwo posts are rotten.' }, reply: 'Oak or pine for the new posts? Oak lasts, pine is here today.', replyAt: at(30) },
  // Two of his messages in one number, every reply stored under the first: the second is named by its own answer.
  { id: 'th-0000000000f6', title: 'The pump', state: 'answered', by: 'human', createdAt: at(90), updatedAt: at(30), messages: [
    { id: 'tm-0000000000f6', at: at(80), text: 'Does the pump hold?', req: 1, round: 'A', n: 1, answer: { text: 'The new seal is in the pump and it holds water.', at: at(70) }, replies: [
      { id: 'rp-0000000000f6', name: 'A1', n: 2, at: at(70), filedAt: at(70), kind: 'answer', from: 'answer', text: 'The new seal is in the pump and it holds water.', by: 'task:t1' },
      { id: 'rp-0000000000f7', name: 'A2', n: 4, at: at(50), filedAt: at(50), kind: 'answer', from: 'answer', text: 'The hose leaks at its joint, and a washer is on order.', by: 'task:t1' },
    ] },
    { id: 'tm-0000000000f7', at: at(60), text: 'And the hose?', req: 1, n: 3, answer: { text: 'The hose leaks at its joint, and a washer is on order.', at: at(50) } },
  ] },
  // An older note under an answer, in its slot and in its reply; and under the reply of a first post's own write.
  { id: 'th-0000000000f8', title: 'The latch', state: 'answered', by: 'human', createdAt: at(90), updatedAt: at(50), messages: [{ id: 'tm-0000000000f8', at: at(80), text: 'Does the latch hold?', req: 1, round: 'A', n: 1,
    answer: { text: `The latch holds since the oil went in.\n\n**Earlier on this card:** The spring was bent.`, at: at(50) }, answerFiled: 'x',
    replies: [{ id: 'rp-0000000000f8', name: 'A1', n: 2, at: at(50), filedAt: at(50), kind: 'answer', from: 'answer', text: `The latch holds since the oil went in.\n\n**Earlier on this card:** The spring was bent.`, by: 'task:t1' }] }] },
  { id: 'th-0000000000f9', title: 'The shed', state: 'working', by: 'agent', createdAt: at(90), updatedAt: at(90), messages: [], opener: { from: 'node', at: at(90), text: 'The shed roof leaks over the bench.' },
    reply: `The new felt is on order.\n\n**Earlier on this card:** The shed roof leaks over the bench.`, replyAt: at(90) },
  // A merged thread's record.
  { id: 'th-0000000000f5', title: 'Old gate', state: 'answered', by: 'agent', createdAt: at(90), updatedAt: at(30), messages: [], closed: { how: 'done', at: at(30), by: 'node' }, mergedInto: { id: 'th-0000000000f0', at: at(30) } },
] as unknown as OrgThread[]
const random = seeded(7)
const long = seeded(21)
const threads = [...SHAPES, ...Array.from({ length: 400 }, (_, i) => madeUpThread(random, i)), ...Array.from({ length: 230 }, (_, i) => madeUpThread(long, 5000 + i, true))]
/** Few threads to a node, as in a store. */
export const files = Array.from({ length: Math.ceil(threads.length / 5) }, (_, i) => ({ version: 1, taskId: `node-${i}`, threads: threads.slice(i * 5, i * 5 + 5) }) as ThreadsFile)

const heads = (t: Loose): Loose[] => [t.opener, ...t.messages].filter(Boolean)
const eachReply = (f: (r: Loose) => Loose | null | void) => (t: Loose) => { for (const h of heads(t)) if (h.replies) h.replies = h.replies.flatMap((r: Loose) => { const x = f(r); return x === null ? [] : [x ?? r] }) }
/** Only what the store held before: an id or a writer the reading gave has nothing to be told against. */
const eachStored = (f: (r: Loose, was: Loose) => void) => (t: Loose, was: Loose) => { const had = new Map(heads(was).flatMap((h) => h.replies ?? []).map((r: Loose) => [r.id, r])); eachReply((r) => { if (r.id && had.has(r.id)) f(r, had.get(r.id)!) })(t) }
const drop = (...keys: string[]) => (r: Loose) => { for (const k of keys) delete r[k] }
/** The node's own messages he may have to read: not his own first words, nor "on it". */
const eachNews = (f: (r: Loose) => void) => (t: Loose) => eachReply((r) => { if (r.kind !== 'ask' && r.kind !== 'working' && !(r.from === 'opener' && t.opener.by === 'human')) f(r) })(t)
/** One of its paragraphs at least is in no other message of the thread, nor beside them, nor the answer an old field holds under another of his. */
const once = (t: Loose, r: Loose) => { const all = [...heads(t).flatMap((h) => h.replies ?? []).map((x: Loose) => x.text), t.title, t.ask, t.description, ...heads(t).flatMap((h) => (h.replies?.some((x: Loose) => x.at === r.at && x.text === r.text) ? [] : [h.answer?.text]))].map((w) => flat(w ?? '')); all.splice(all.indexOf(flat(r.text)), 1); if (r.text.endsWith('\u2026') && all.some((x) => x.startsWith(flat(r.text).slice(0, -1).trimEnd()))) return false; return !r.text.split(/\n\s*\n/).every((p: string) => all.some((w) => w.includes(flat(p)))) }
/** The thread's summary says one of its paragraphs too: said again later, that is his to read again. */
/** A thread closed by another than him has nothing to read, whatever is unread in it (one he closed is read whole: the check asks that). */
const nothingToRead = (t: Loose): boolean => !!t.closed && t.closed.by !== 'human';
const saidAgain = (t: Loose, r: Loose) => { const w = flat(t.reply ?? ''); return !!w && (flat(r.text).includes(w) || r.text.split(/\n\s*\n/).some((p: string) => w.includes(flat(p)))) }
const flat = (s: string) => s.replace(/\s+/g, ' ').trim()
const last = (f: (rs: Loose[]) => void) => (t: Loose) => { const h = heads(t).filter((x) => x.replies?.length).pop(); if (h) f(h.replies) }

/** Each break, on one thread as it is read. */
export const BREAKS: Record<string, (t: Loose, was: Loose) => void> = {
  'one reply gone': (t) => last((rs) => { if (once(t, rs[rs.length - 1]!)) rs.pop() })(t),
  'every read reply gone': (t) => { const all = structuredClone(t); eachReply((r) => (r.acted && r.kind !== 'ask' && once(all, r) ? null : r))(t) },
  'one option gone': eachReply((r) => { if (r.kind === 'ask') { r.choices = r.choices?.slice(1); r.options = r.options?.slice(1) } }),
  'all options gone': eachReply((r) => { if (r.kind === 'ask') drop('choices', 'options')(r) }),
  'option words changed': eachReply((r) => { if (r.choices) r.choices = r.choices.map((c: Loose) => ({ ...c, label: `${c.label} bed` })) }),
  "the thread's own options gone": drop('options'),
  'decisions made plain updates, read': eachReply((r) => (r.kind === 'ask' ? { ...r, kind: 'update', acted: { at: r.at, how: 'legacy' } } : r)),
  'decisions marked over': eachReply((r) => { if (r.kind === 'ask' && !r.acted) r.acted = { at: r.at, how: 'legacy' } }),
  'question words gone': eachReply((r) => { if (r.kind === 'ask' && r.ask !== r.text) delete r.ask }),
  'read marks swapped': (t) => eachNews((r) => { if ((r.acted && (saidAgain(t, r) || nothingToRead(t))) || !once(t, r)) return; if (r.acted) delete r.acted; else r.acted = { at: r.at, how: 'legacy' } })(t),
  'his own act made a rule\'s': eachReply((r) => { if (r.acted && r.acted.how !== 'legacy') r.acted = { ...r.acted, how: 'legacy' } }),
  'his own act taken off': (t) => { const all = structuredClone(t); eachNews((r) => { if (r.acted && r.acted.how !== 'legacy' && once(all, r) && !saidAgain(t, r)) delete r.acted })(t) },
  'every unread reply read': (t) => eachNews((r) => { if (!r.acted && once(t, r) && !saidAgain(t, r)) r.acted = { at: r.at, how: 'legacy' } })(t),
  'long text cut': eachReply((r) => { if (r.text.length > 1000) r.text = r.text.slice(0, 1000) }),
  'last word cut': eachReply((r) => { r.text = r.text.replace(/\s*\S+\s*$/, '') || 'x' }),
  'another case': eachReply((r) => { r.text = r.text.toUpperCase() }),
  // Unless the store held them so as well.
  'paragraphs run together': (t, was) => { const had = JSON.stringify(was); eachReply((r) => { const w = r.text.replace(/\n\s*\n/g, ' '); if (!had.includes(JSON.stringify(w).slice(1, -1))) r.text = w })(t) },
  'reply twice': last((rs) => { const r = rs[rs.length - 1]!; rs.push({ ...r, name: `${r.name}9`, id: 'rp-0000000000ee' }) }),
  'reply under another question': (t, was) => {
    const had = new Set(heads(was).flatMap((h) => h.replies ?? []).map((r: Loose) => r.id)); const h = heads(t).filter((x) => x.replies?.length)
    // One stored under the first of a number's messages, and read under the one it answers, is no wrong place there.
    const there = new Set((heads(was).find((x) => x.id === h[0]?.id)?.replies ?? []).map((r: Loose) => r.id))
    if (h.length > 1 && h[1]!.replies.some((r: Loose) => had.has(r.id)) && !h[1]!.replies.some((r: Loose) => there.has(r.id))) h[0]!.replies.push(...h[1]!.replies.splice(0))
  },
  'reply time changed': eachReply((r) => { r.at = '2020-01-01T00:00:00.000Z' }),
  'reply id gone': eachReply(drop('id')),
  'reply id changed': eachStored((r) => { r.id = `${r.id}0` }),
  'writer gone': eachStored((r, was) => { for (const k of ['by', 'sid']) if (was[k]) delete r[k] }),
  'handed-to gone': eachReply(drop('handedTo')),
  'snooze gone': eachReply(drop('snoozed')),
  'his message gone': (t) => { t.messages.pop() },
  'his message twice': (t) => { if (t.messages.length) t.messages.push({ ...t.messages[0], replies: [] }) },
  'his words changed': (t) => { for (const m of t.messages) m.text = 'x' },
  'his images gone': (t) => { for (const m of t.messages) delete m.images },
  'Description gone': drop('description'),
  'title gone': (t) => { t.title = '' },
  'old answer field gone': (t) => { for (const m of t.messages) delete m.answer },
  'old summary field gone': drop('reply'),
  'state changed': (t) => { t.state = t.state === 'working' ? 'waiting' : 'working' },
  'open made closed': (t) => { if (!t.closed) t.closed = { how: 'dropped', at: AT, by: 'agent' } },
  'closed made open': (t) => { if (!t.mergedInto) delete t.closed },
  'merge record gone': (t) => { if (t.mergedInto) t.mergedInto = { ...t.mergedInto, id: 'th-0000000000fe' } },
}
/** On the node's threads together. */
export const NODE_BREAKS: Record<string, (ts: OrgThread[]) => OrgThread[]> = {
  'thread gone': (ts) => ts.slice(1),
  'merged thread record gone': (ts) => ts.filter((t) => !t.mergedInto),
  'thread twice': (ts) => [...ts, ts[0]!],
}

/** The rows of every node, its threads as `made` leaves them, and the ids of those it changed. */
export function look(brk?: (t: Loose, was: Loose) => void): { rows: LookRow[]; broken: Set<string> } {
  const broken = new Set<string>()
  function* steps(file: ThreadsFile, marks: typeof MARKS): ReturnType<typeof oneRecordSteps> {
    for (const x of oneRecordSteps(file, marks)) {
      if (!brk || !x) { yield x; continue }
      const thread = structuredClone(x.thread)
      brk(thread as unknown as Loose, x.was as unknown as Loose)
      if (JSON.stringify(thread) === JSON.stringify(x.thread)) { yield x; continue }
      broken.add(`${file.taskId} ${x.was.id}`)
      yield { ...x, thread }
    }
  }
  return { rows: files.flatMap((f) => [...lookAtNode(f, MARKS, AT, steps)].filter((r): r is LookRow => !!r && typeof r === 'object')), broken }
}
