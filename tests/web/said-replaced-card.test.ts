/**
 * A reply the store marks replaced is drawn once, as the Earlier of the reply that replaced it, on
 * both screens: the card that draws his messages and their answers (thread-view.ts cardView, the
 * reply as the card; thread-answer-replaced.ts) and the request view (request-view-model.ts
 * requestCards). And a result said again in a later turn that answered no message of his there is
 * filed as the node's newest word on that answer, not as a second card under his newest request
 * (thread-requests-replies.ts restatedAnswer).
 *
 * QA 2026-12-10, a real session with threads_reply_said on: (1) after replaces="#2" the store kept
 * A1 under A2, but the card drew A1's box beside A2's; (2) the corrected result re-sent in a later
 * turn was filed under his newest request, and the card drew it beside the corrected answer once his
 * joined message there was checked. The shapes are rebuilt here with invented garden data, through
 * the store's layer in the order a turn's end writes (the line's state and description, then the
 * part under his message).
 *
 * The guard at the end runs every scenario of this file: no reply named by a `replaces` is ever a
 * current box or card.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { OrgThread, ThreadMessage, ThreadsFile } from '../../src/core/org/threads-model'
import { requestsOf } from '../../src/core/org/thread-requests'
import { withRequests, type NumberMarks } from '../../src/core/org/thread-requests-write'
import type { SaidLine } from '../../src/core/org/reply-said'
import { cardView, setReadsNothingRead, type ViewThread } from '../../src/core/org/thread-view'
import { setReplyIsCard } from '../../src/core/org/reply-is-card-switch'
import { setReplyTag } from '../../src/core/org/reply-card-switch'
import { setOneMatter } from '../../src/core/org/one-matter-switch'
import { boxesOfCard } from '../../web/src/components/org/thread-card-boxes-model'
import { namesOf, requestCards } from '../../web/src/components/org/request-view-model'

const NODE = 'node-garden'
const T = 'th-eeeeee000031'
const T0 = Date.parse('2026-12-08T08:00:00.000Z')
const at = (sec: number) => new Date(T0 + sec * 1000).toISOString()
const NOW = T0 + 30 * 60_000
const file = (threads: OrgThread[]): ThreadsFile => ({ version: 1, taskId: NODE, threads })
const msg = (id: string, sec: number, text: string): ThreadMessage => ({ id, at: at(sec), text, via: 'chat', readsNothing: true } as ThreadMessage)
const get = (f: ThreadsFile, id = T) => f.threads.find((t) => t.id === id)!
const put = (f: ThreadsFile, t: OrgThread): ThreadsFile => ({ ...f, threads: f.threads.some((x) => x.id === t.id) ? f.threads.map((x) => (x.id === t.id ? t : x)) : [...f.threads, t] })
const M: NumberMarks = { req: 1, thread: 1 }
const write = (before: ThreadsFile, change: (f: ThreadsFile) => ThreadsFile, sec: number, said?: readonly SaidLine[]) =>
  withRequests(before, change(before), { node: NODE, marks: M, at: at(sec), ...(said ? { said } : {}) }).file
const said = (extra: Partial<SaidLine> = {}): SaidLine => ({ thread: T, kind: 'answer', ...extra })

/** His message on T. */
const ask = (id: string, sec: number, text: string) => (f: ThreadsFile) => {
  const t = f.threads.find((x) => x.id === T)
  return put(f, t ? { ...t, messages: [...t.messages, msg(id, sec, text)] } : ({ id: T, title: 'Tomato watering', state: 'working', messages: [msg(id, sec, text)], createdAt: at(sec), updatedAt: at(sec) } as OrgThread))
}
/** The line's write: its state and the reply's part as the description. */
const line = (text: string, sec: number) => (f: ThreadsFile) => put(f, { ...get(f), state: 'answered', reply: text, replyAt: at(sec), replyIs: 'reply' } as OrgThread)
/** The part's write: the same words under the message the turn answered. */
const part = (id: string, text: string, sec: number) => (f: ThreadsFile) => put(f, { ...get(f), messages: get(f).messages.map((m) => (m.id === id ? { ...m, answer: { text, at: at(sec), part: true } } : m)) })
/** One turn's end: the line, then the part under his message (when the turn answered one there). */
function turn(f: ThreadsFile, text: string, sec: number, s: SaidLine, under?: string): ThreadsFile {
  f = write(f, line(text, sec + 0.2), sec + 0.2, [s])
  return under ? write(f, part(under, text, sec), sec + 0.4, [s]) : f
}

const FIRST = 'Water the tomatoes deeply every 2 to 3 days; potted ones may need it daily.'
const FIXED = 'Corrected: in summer water the tomatoes every day, in the morning; in spring and autumn every 2 to 3 days.'
const AGAIN = 'To repeat the corrected advice: summer means every day, mornings best, and 2 to 3 days the rest of the year.'

/** His question #1 and its answer A1; his correction #2, answered with replaces="#1" (QA's set 2, replaces="#2"). */
function corrected(): ThreadsFile {
  let f = write(file([]), ask('tm-e00031', 0, 'How often should I water the tomatoes?'), 0)
  f = turn(f, FIRST, 5, said(), 'tm-e00031')
  f = write(f, ask('tm-e00032', 13, 'That answer was wrong for summer, please correct it.'), 13)
  return turn(f, FIXED, 18, said({ replaces: { req: 1 } }), 'tm-e00032')
}

/** Then his message on another matter joined here (#3), and a later turn that says the corrected result again (QA's set 1). */
function saidAgain(s: SaidLine = said({ answeredNone: true }), words = AGAIN): ThreadsFile {
  const f = write(corrected(), ask('tm-e00033', 40, 'Ask the neighbour about the barrel first.'), 40)
  return turn(f, words, 60, s)
}

beforeAll(() => { setReplyIsCard(true); setReplyTag(true); setOneMatter(true); setReadsNothingRead(() => true) })
afterAll(() => { setReplyIsCard(false); setReplyTag(false); setOneMatter(false); setReadsNothingRead(() => false) })

const shape = (f: ThreadsFile) => requestsOf(get(f) as never).map((r) => ({ no: r.no, replies: r.replies.map((x) => `${x.name}${x.replaces ? `>${x.replaces}` : ''}`) }))
/** The old card's open boxes with the node's words: the words each draws (his messages still waiting are no answer). */
const boxes = (f: ThreadsFile) => {
  const t = get(f) as unknown as ViewThread & { id: string; state: string }
  return boxesOfCard(t as never, cardView(t, new Set(), { reply: true }), new Set(), false, NOW).open.flatMap((b) => (b.text ? [b.text] : []))
}
/** The request view's cards in sight, by request: the names each stands for. */
const cards = (f: ThreadsFile) => requestsOf(get(f) as never).map((r) => requestCards(r, NOW).cards.map((c) => namesOf(c).join('+')))

describe('defect 1: a replaced answer beside the one that replaced it', () => {
  it('the store keeps A1 under A2; the card draws only the corrected answer (before the fix: A1 and A2, two boxes)', () => {
    const f = corrected()
    expect(shape(f)).toEqual([{ no: 1, replies: ['A1', 'A2>A1'] }, { no: 2, replies: [] }])
    expect(boxes(f)).toEqual([FIXED])
    expect(cards(f)).toEqual([['A2+A1'], []])
  })

  it('a request with no correction keeps every answer current: two answers that both stand are two boxes', () => {
    let f = write(file([]), ask('tm-e00031', 0, 'How often should I water the tomatoes?'), 0)
    f = turn(f, FIRST, 5, said(), 'tm-e00031')
    f = write(f, ask('tm-e00032', 13, 'And the peppers?'), 13)
    f = turn(f, 'Peppers like it a little drier: every 3 to 4 days.', 18, said(), 'tm-e00032')
    expect(boxes(f)).toHaveLength(2)
  })
})

describe('defect 2: the corrected result said again in a later turn', () => {
  it('filed as the newest word on #1, replacing A2; his newest request #3 gets no reply; one box (before the fix: C1 under #3, two boxes)', () => {
    const f = saidAgain()
    expect(shape(f)).toEqual([{ no: 1, replies: ['A1', 'A2>A1', 'A3>A2'] }, { no: 2, replies: [] }, { no: 3, replies: [] }])
    expect(boxes(f)).toEqual([AGAIN])
    expect(cards(f)).toEqual([['A3+A1+A2'], [], []])
  })

  it('a turn that answered a message of his there files by today\'s rule: under his newest request', () => {
    expect(shape(saidAgain(said())).at(-1)).toEqual({ no: 3, replies: ['C1'] })
  })

  it('words with other numbers are news, filed by today\'s rule', () => {
    const news = 'The barrel holds 600 litres; 10 plants need about 20 litres a day.'
    expect(shape(saidAgain(said({ answeredNone: true }), news)).at(-1)).toEqual({ no: 3, replies: ['C1'] })
  })

  it('words with no number at all are never read as the same result', () => {
    const f = write(file([]), ask('tm-e00031', 0, 'Should I mulch the tomatoes?'), 0)
    const a = turn(f, 'Yes, mulch them with straw once the soil is warm.', 5, said(), 'tm-e00031')
    const b = write(a, ask('tm-e00032', 13, 'And the beans?'), 13)
    expect(shape(turn(b, 'Yes: straw mulch on the tomatoes, once the soil is warm.', 30, said({ answeredNone: true }))).at(-1)).toEqual({ no: 2, replies: ['B1'] })
  })

  it('an answer he read is not folded: the restatement is a reply of its own', () => {
    const read = (f: ThreadsFile) => put(f, { ...get(f), messages: get(f).messages.map((m) => ({ ...m, replies: (m as { replies?: Array<Record<string, unknown>> }).replies?.map((r) => ({ ...r, acted: { how: 'ack', at: at(30) } })) })) } as OrgThread)
    let f = write(corrected(), read, 30)
    f = write(f, ask('tm-e00033', 40, 'Ask the neighbour about the barrel first.'), 40)
    expect(shape(turn(f, AGAIN, 60, said({ answeredNone: true }))).at(-1)).toEqual({ no: 3, replies: ['C1'] })
  })

  it('a line with a place named keeps its place', () => {
    expect(shape(saidAgain(said({ answeredNone: true, reqs: [3] }))).at(-1)).toEqual({ no: 3, replies: ['C1'] })
  })
})

describe('guard: no reply a `replaces` names is ever drawn as current', () => {
  const scenarios: Record<string, () => ThreadsFile> = {
    corrected,
    saidAgain: () => saidAgain(),
    'corrected twice': () => turn(corrected(), 'Corrected again: every day in summer, at dawn; every 2 to 3 days otherwise.', 300, said({ replaces: { req: 1 } })),
  }
  for (const [name, build] of Object.entries(scenarios)) {
    it(name, () => {
      const f = build()
      const t = get(f)
      const replaced = requestsOf(t as never).flatMap((r) => r.replies.filter((x) => r.replies.some((y) => y.replaces === x.name)))
      expect(replaced.length).toBeGreaterThan(0)
      const drawn = boxes(f)
      for (const x of replaced) expect(drawn.some((w) => w.trim() === x.text.trim())).toBe(false)
      // The request view: a replaced reply is only ever an Earlier, never a card's own reply.
      for (const r of requestsOf(t as never)) for (const c of requestCards(r, NOW).cards) {
        if (c.kind === 'reply') expect(replaced.some((x) => x.name === c.reply.name && r.replies.includes(x))).toBe(false)
      }
    })
  }
})
