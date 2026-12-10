/**
 * Threads with a `replaces` in the requests layer, built through the store's own write layer
 * (thread-requests-write.ts withRequests) in the order a turn's end writes: the line's state and
 * description, then the part under his message. Invented garden data. Shared by the card's unit test
 * (tests/web/said-replaced-card.test.ts) and the phone's read on a real server
 * (tests/e2e/reply-said-replaced-read.test.ts), so both read the same shapes.
 */
import type { OrgThread, ThreadMessage, ThreadsFile } from '../../src/core/org/threads-model'
import { withRequests, type NumberMarks } from '../../src/core/org/thread-requests-write'
import type { SaidLine } from '../../src/core/org/reply-said'

export const NODE = 'node-garden'
export const T = 'th-eeeeee000031'
const T0 = Date.parse('2026-12-08T08:00:00.000Z')
export const at = (sec: number) => new Date(T0 + sec * 1000).toISOString()
export const NOW = T0 + 30 * 60_000
export const file = (threads: OrgThread[]): ThreadsFile => ({ version: 1, taskId: NODE, threads })
const msg = (id: string, sec: number, text: string): ThreadMessage => ({ id, at: at(sec), text, via: 'chat', readsNothing: true } as ThreadMessage)
export const get = (f: ThreadsFile, id = T) => f.threads.find((t) => t.id === id)!
export const put = (f: ThreadsFile, t: OrgThread): ThreadsFile => ({ ...f, threads: f.threads.some((x) => x.id === t.id) ? f.threads.map((x) => (x.id === t.id ? t : x)) : [...f.threads, t] })
const M: NumberMarks = { req: 1, thread: 1 }
export const write = (before: ThreadsFile, change: (f: ThreadsFile) => ThreadsFile, sec: number, said?: readonly SaidLine[]) =>
  withRequests(before, change(before), { node: NODE, marks: M, at: at(sec), ...(said ? { said } : {}) }).file
export const said = (extra: Partial<SaidLine> = {}): SaidLine => ({ thread: T, kind: 'answer', ...extra })

/** His message on T. */
export const ask = (id: string, sec: number, text: string) => (f: ThreadsFile) => {
  const t = f.threads.find((x) => x.id === T)
  return put(f, t ? { ...t, messages: [...t.messages, msg(id, sec, text)] } : ({ id: T, title: 'Tomato watering', state: 'working', messages: [msg(id, sec, text)], createdAt: at(sec), updatedAt: at(sec) } as OrgThread))
}
/** The line's write: its state and the reply's part as the description. */
export const line = (text: string, sec: number) => (f: ThreadsFile) => put(f, { ...get(f), state: 'answered', reply: text, replyAt: at(sec), replyIs: 'reply' } as OrgThread)
/** The part's write: the same words under the messages the turn answered (one answer for several: the same time and words). */
export const part = (ids: string | readonly string[], text: string, sec: number) => (f: ThreadsFile) => {
  const under = new Set(typeof ids === 'string' ? [ids] : ids)
  return put(f, { ...get(f), messages: get(f).messages.map((m) => (under.has(m.id) ? { ...m, answer: { text, at: at(sec), part: true } } : m)) })
}
/** One turn's end: the line, then the part under his message (when the turn answered one there). */
export function turn(f: ThreadsFile, text: string, sec: number, s: SaidLine, under?: string): ThreadsFile {
  f = write(f, line(text, sec + 0.2), sec + 0.2, [s])
  return under ? write(f, part(under, text, sec), sec + 0.4, [s]) : f
}

export const FIRST = 'Water the tomatoes deeply every 2 to 3 days; potted ones may need it daily.'
export const FIXED = 'Corrected: in summer water the tomatoes every day, in the morning; in spring and autumn every 2 to 3 days.'
export const AGAIN = 'To repeat the corrected advice: summer means every day, mornings best, and 2 to 3 days the rest of the year.'

/** His question #1 and its answer A1; his correction #2, answered with replaces="#1" (QA's set 2, replaces="#2"). */
export function corrected(): ThreadsFile {
  let f = write(file([]), ask('tm-e00031', 0, 'How often should I water the tomatoes?'), 0)
  f = turn(f, FIRST, 5, said(), 'tm-e00031')
  f = write(f, ask('tm-e00032', 13, 'That answer was wrong for summer, please correct it.'), 13)
  return turn(f, FIXED, 18, said({ replaces: { req: 1 } }), 'tm-e00032')
}

/** Then his message on another matter joined here (#3), and a later turn that says the corrected result again (QA's set 1). */
export function saidAgain(s: SaidLine = said({ answeredNone: true }), words = AGAIN): ThreadsFile {
  const f = write(corrected(), ask('tm-e00033', 40, 'Ask the neighbour about the barrel first.'), 40)
  return turn(f, words, 60, s)
}

export const MULCH = 'Mulch the tomato bed with straw, a layer about 5 centimetres deep, once the soil is warm.'
export const BARK = 'Use pine bark on the tomato bed instead, a layer about 5 centimetres deep, after the first rain.'

/**
 * One answer slot rewritten A, then B, then back to A (an answer-slot writer, no line, as with
 * threads_reply_said off): B files A2 replacing A1; the write back to A files nothing, A1 holding it.
 */
export function revert(): ThreadsFile {
  let f = write(file([]), ask('tm-e00041', 0, 'What should I mulch the tomatoes with?'), 0)
  f = write(f, part('tm-e00041', MULCH, 5), 5)
  f = write(f, part('tm-e00041', BARK, 20), 20)
  return write(f, part('tm-e00041', MULCH, 40), 40)
}

/**
 * One answer filed once for two requests of his (byAnswer: under the newer, naming the older in
 * `for`), then only the later slot rewritten: #1 answered, his #2, one write answering both with the
 * same words, then #2's slot alone rewritten.
 */
export function twoForOne(): ThreadsFile {
  let f = write(file([]), ask('tm-e00051', 0, 'What should I mulch the tomatoes with?'), 0)
  f = write(f, part('tm-e00051', 'Let me check what the shed has.', 3), 3)
  f = write(f, ask('tm-e00052', 10, 'And how deep should the layer be?'), 10)
  f = write(f, part(['tm-e00051', 'tm-e00052'], MULCH, 20), 20)
  return write(f, part('tm-e00052', BARK, 30), 30)
}

export const LEAVES = 'Use shredded leaves on the tomato bed, a layer about 5 centimetres deep, before the heat comes.'

/** twoForOne, then #2's slot rewritten once more (review r2, M1-r2): no slot holds BARK any more. */
export function twoForOneTwice(): ThreadsFile {
  return write(twoForOne(), part('tm-e00052', LEAVES, 45), 45)
}

/** The thread with every `replaces` taken out: what the card read before any reader of it existed. */
export function withoutReplaces(t: OrgThread): OrgThread {
  const strip = <X extends object>(x: X): X => {
    const rs = (x as { replies?: Array<Record<string, unknown>> }).replies
    return rs ? { ...x, replies: rs.map(({ replaces: _r, ...rest }) => rest) } : x
  }
  return { ...t, ...(t.opener ? { opener: strip(t.opener) } : {}), messages: t.messages.map(strip) }
}
