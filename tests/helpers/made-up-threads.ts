/**
 * Threads as older releases stored them, in made-up words and random shapes from a seed: first posts,
 * answer slots, holding words, summaries with an earlier note, decisions, read marks, and lists of
 * replies numbered once and then pressed, reworded or snoozed. For tests of what reads the store as a
 * whole: `madeUpThread(random, i)` is one thread, the same for the same seed.
 */
import { replyWithEarlier } from '../../src/core/org/reply-earlier.js'
import { clipTo, oneNote } from '../../src/core/org/thread-answer-max.js'
import { replyKeyOf } from '../../src/core/org/thread-reply-view.js'
import { withRequests } from '../../src/core/org/thread-requests-write.js'
import type { OrgThread, ThreadsFile } from '../../src/core/org/threads-model.js'
import { named } from '../../src/core/org/which-message-name.js'
import { withoutWhichMessage } from './without-which-message.js'

export const MADE_UP_NOW = Date.parse('2026-11-10T12:00:00.000Z')
const at = (min: number): string => new Date(MADE_UP_NOW - min * 60_000).toISOString()

const LINES = [
  'The pear trees along the wall are pruned and tied to the new wires.', 'The ladder went back to the shed after the last row was done today.',
  'Two of the wires snapped, so the short row waits for a new roll of wire.', 'The compost is turned and covered until the weather is dry again.',
  'Which wire do we take for the short row, the thick or the thin one?',
]
/** Words long enough to be told apart in a report, and in no other text there. */
export const MADE_UP_WORDS = ['pear', 'ladder', 'wires', 'compost', 'notes/plan']

/** Numbers in [0, 1) from a seed (mulberry32). */
export function seeded(seed: number): () => number {
  let a = seed
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let z = Math.imul(a ^ (a >>> 15), 1 | a)
    z = (z + Math.imul(z ^ (z >>> 7), 61 | z)) ^ z
    return ((z ^ (z >>> 14)) >>> 0) / 4294967296
  }
}

type Loose = Record<string, unknown> & { replies?: Array<Record<string, unknown>> }

/**
 * A long text as a real store holds one: some paragraphs, a version of it written on since (the same start), one
 * run together on a line, the store's own cut of any of these at each of its caps, a few whole sentences of it,
 * and one that speaks of the earlier note's label in its own words.
 */
function longWords(random: () => number): string {
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(random() * xs.length)]!
  const text = (from: number, n: number) => Array.from({ length: n }, (_, k) => `${LINES[(from + k) % LINES.length]!} Row ${from + k} is ${k % 2 ? 'dry' : 'wet'}.${k % 3 ? ` ${LINES[(from + k + 2) % LINES.length]!}` : ''}`)
  const from = pick([0, 0, 0, 40])
  const parts = text(from, pick([1, 3, 3, 6, 6, 9, 9, 30, random() < 0.2 ? 130 : 20]))
  // No field of the store holds more (thread-answer-max.ts).
  const whole = clipTo(parts.join('\n\n'), 16_000)
  const cut = (s: string) => clipTo(pick([s, s, oneNote(s), s.replace(/\s+/g, ' ')]), pick([400, 400, 2000, 16_000]))
  return pick([() => whole, () => whole, () => whole.replace(/\s+/g, ' '), () => clipTo(oneNote(whole), 16_000), () => cut(whole), () => cut(whole), () => cut(whole), () => parts.slice(1, 3).join('\n\n') || whole,
    () => `${parts[0]!.split('. ')[0]!}.`, () => `The label **Earlier on this card:** stands in ${parts[0]!}`, () => `${parts[0]}\n\nA line of its own, ${Math.floor(random() * 9)} of nine.`])()
}

/** `long`: its texts are long ones (longWords), so the store's cuts are among them, and it may hold a letter or a Board choice. */
export function madeUpThread(random: () => number, i: number, long = false): OrgThread {
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(random() * xs.length)]!
  const often = (p: number) => random() < p
  const lines = (n: number) => Array.from({ length: n }, () => pick(LINES)).join('\n\n')
  const words = (): string => long && often(0.8) ? longWords(random) : pick([
    () => pick(LINES), () => 'On it.', () => 'Done.', () => 'I am on it, back shortly.', () => lines(2), () => lines(3), () => 'On it, see notes/plan.md first.',
    () => `${pick(LINES)} ${pick(LINES)}`, () => `${lines(3).slice(0, 90)}\u2026`, () => `${pick(LINES).slice(0, 50)} but other words follow here now.`,
  ])()
  // Few texts for one thread, so its fields repeat each other as they do in a real store.
  const pool = [words(), words(), words()]
  const say = () => (often(0.75) ? pick(pool) : words())

  const LABEL = '**Earlier on this card:** '
  /** An older note as the store wrote one: whole, or cut to the room its card had, and maybe a still older one in it. */
  const noted = (over: string): string => {
    const older = long ? say() : words()
    const cut = !long || often(0.4) ? older : clipTo(oneNote(older), 60 + Math.floor(random() * 900))
    const note = `\n\n${LABEL}${cut}${long && often(0.3) ? `${pick(['\n\n', '\n \n'])}${LABEL}${words()}` : ''}`
    // One field holds no more.
    return over.length + note.length > 16_000 ? '' : note
  }
  const withNote = (p: number): string => { const w = say(); return `${w}${often(p) ? noted(w) : ''}` }

  const count = Math.floor(random() * 4)
  const state = pick(['working', 'answered', 'needs', 'waiting', 'new', 'pending'])
  const messages = Array.from({ length: count }, (_, j) => {
    const min = 200 - j * pick([1, 20, 40])
    return {
      id: `tm-00000000000${j}`, at: at(min), text: `Question ${j} about the orchard?`,
      ...(often(0.6) ? { answer: { text: say(), at: at(min - pick([0.5, 5, 15])), ...pick([{}, { part: true }, { part: true, interim: true }]), ...(long && often(0.7) ? { sid: pick(['s-1', 's-1', 's-2']) } : {}) } } : {}),
      ...(often(0.25) ? { readAt: at(min - pick([1, 16, 60])) } : {}),
    } as Loose & { id: string; at: string; answer?: { at: string } }
  })
  const createdAt = at(210)
  const updatedAt = at(pick([1, 60, 120, 195, 210]))
  const last = messages[count - 1]
  const t = {
    id: `th-${String(i).padStart(12, '0')}`, title: often(0.2) ? pool[0]!.slice(0, 200) : 'Orchard', state, by: pick(['agent', 'human']), createdAt, updatedAt, messages,
    ...(count === 0 || often(0.4) ? { opener: { text: say(), at: createdAt, from: 'node', by: pick(['agent', 'agent', 'human']) } } : {}),
    ...(often(0.7) ? { reply: withNote(0.15), replyAt: often(0.3) ? last?.answer?.at ?? updatedAt : often(0.2) ? createdAt : updatedAt, reply_by: 'agent' } : {}),
    ...(long && often(0.15) ? { [pick(['letter', 'choice'])]: { id: 'lt-orchard', board: 'orchard', ...(often(0.3) ? { done: true } : {}), ...(often(0.5) ? { options: [{ value: 'a', label: 'Thick' }] } : {}) } } : {}),
    ...(often(0.2) ? { replyEarlier: long ? withNote(0.3) : say() } : {}), ...(often(0.1) ? { description: say() } : {}),
    ...(state === 'needs' && often(0.9) ? { needsAt: updatedAt, ask: pick(['Thick or thin?', say()]), ...(often(0.6) ? { options: [{ id: 'a', label: 'Thick' }, { id: 'b', label: 'Thin' }] } : {}) } : {}),
    ...(often(0.15) ? { reactedAt: at(pick([2, 50, 100, 180])) } : {}), ...(often(0.08) ? { closed: { at: at(1), ...pick([{ how: 'done', by: 'node' }, { how: 'acked', by: 'human' }]) } } : {}),
    ...(last && often(0.1) ? { known: { through: last.id, at: at(30) } } : {}),
  } as unknown as OrgThread
  // A chat reply kept whole beside `reply`, with the result it came over: `reply` holds its head and a cut of that result (reply-earlier.ts).
  if (long && t.reply && often(0.25)) {
    const [part, earlier] = [say(), often(0.8) ? say() : undefined]
    const reply = replyWithEarlier(part, earlier, 2000)
    Object.assign(t, { reply, replyKey: replyKeyOf(reply), ...(often(0.7) || part.length > 2000 ? { replyWhole: part } : {}) }, { replyEarlier: earlier })
  }
  // His choice on a decision once wrote its own time as the read time of every other answer his card showed.
  const chosen = <T extends OrgThread>(x: T): T => {
    const pressed = x.messages.at(-1) as unknown as Loose | undefined
    if (!long || !pressed || !often(0.15)) return x
    pressed.chose = true
    pressed.readsNothing = true
    for (const m of x.messages as unknown as Array<{ at: string; readAt?: string; answer?: { at: string } }>) if (m.answer && m.answer.at <= pressed.at && (!m.readAt || often(0.5))) m.readAt = pressed.at as string
    return x
  }
  if (often(0.5)) return chosen(t)

  // Numbered by the release before, then changed since.
  const file = { version: 1, taskId: 'orchard', threads: [t] } as ThreadsFile
  const numbered = structuredClone(withRequests(file, file, { node: 'orchard', marks: { req: 1, thread: 1 }, at: at(0.5) }).file.threads[0]!)
  for (const head of [numbered.opener, ...numbered.messages] as unknown as Array<Loose | undefined>) {
    for (const r of head?.replies ?? []) {
      // As a store of before 2026-12-24 names words that only tell how the work goes.
      if (r.told) { delete r.told; r.kind = 'working'; if (r.acted?.how === 'told') delete r.acted }
      if (r.kind === 'ask') { if (long && often(0.3)) r.acted = { at: [at(pick([1, 40])), r.at].sort().pop(), how: pick(state === 'needs' ? ['ack', 'reply'] : ['ack', 'reply', 'choice']) }; continue }
      if (often(0.2)) r.acted = { at: [at(pick([1, 40, 150, 300])), r.at].sort().pop(), how: pick(['ack', 'reply', 'legacy']) }
      else if (often(0.2)) delete r.acted
      if (often(0.1) && r.from !== 'opener') r.text = say()
      // As a store of before 2026-12-25 kept them: holding words of up to 120 characters only told.
      if (often(0.1)) r.kind = pick(long && String(r.text).length > 120 ? ['update', 'answer'] : ['working', 'update', 'answer'])
      if (often(0.05)) r.snoozed = { until: at(-60), at: at(5), by: 'human' }
    }
  }
  // The words above were changed after the write named them: which message they are is said anew, as a store reads such a card.
  return named(withoutWhichMessage(chosen(often(0.2) ? { ...numbered, reply: say(), replyAt: at(1) } : numbered)))
}
