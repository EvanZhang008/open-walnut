/**
 * The place a card line names for its reply, checked by the server (experiment threads_reply_said,
 * slice 3b; src/core/org/thread-requests-said.ts validateSaid, applied by thread-requests-replies.ts
 * fileReplies `place` inside thread-requests-write.ts withRequests). Plan scenarios C3 to C8 and C12 on
 * the pure layer: continues files under the request named (the newest of several, the others in
 * `for`), replaces folds the node's newest answer there (or the one named) through `replaces`; every
 * place the thread cannot take is refused with words the session can act on, and the reply is then
 * filed exactly as a line with no place files it. The old answer slots are never touched by a place.
 * Invented garden data.
 */
import { describe, expect, it } from 'vitest'
import { clipTo } from '../../../src/core/org/thread-answer-max.js'
import type { OrgThread, ThreadMessage, ThreadsFile } from '../../../src/core/org/threads-model.js'
import { requestsOf } from '../../../src/core/org/thread-requests.js'
import { withRequests, type NumberMarks } from '../../../src/core/org/thread-requests-write.js'
import type { SaidLine } from '../../../src/core/org/reply-said.js'
import { requestThreadOf, saidNumbers, saidRefusedNow } from '../../../src/core/org/thread-requests-said.js'
import { cardsNowRead } from '../../../src/core/org/reply-card-decision.js'
import type { CardTag } from '../../../src/lib/card-tag.js'

const NODE = 'node-garden'
const T = 'th-eeeeee000011'
const OTHER = 'th-eeeeee000012'
const T0 = Date.parse('2026-12-08T08:00:00.000Z')
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const file = (threads: OrgThread[]): ThreadsFile => ({ version: 1, taskId: NODE, threads })
const msg = (id: string, min: number, text: string, extra: Partial<ThreadMessage> = {}): ThreadMessage => ({ id, at: at(min), text, via: 'chat', ...extra })
const thread = (id: string, min: number, messages: ThreadMessage[], extra: Partial<OrgThread> = {}): OrgThread => ({
  id, title: `Bed ${id}`, state: 'working', messages, createdAt: at(min), updatedAt: at(min), ...extra,
} as OrgThread)
const put = (f: ThreadsFile, t: OrgThread): ThreadsFile => ({ ...f, threads: f.threads.some((x) => x.id === t.id) ? f.threads.map((x) => (x.id === t.id ? t : x)) : [...f.threads, t] })
const get = (f: ThreadsFile, id: string) => f.threads.find((t) => t.id === id)!
const M: NumberMarks = { req: 1, thread: 1 }
const run = (before: ThreadsFile, change: (f: ThreadsFile) => ThreadsFile, min: number, said?: readonly SaidLine[]) =>
  withRequests(before, change(before), { node: NODE, marks: M, at: at(min), ...(said ? { said } : {}) })
const write = (before: ThreadsFile, change: (f: ThreadsFile) => ThreadsFile, min: number, said?: readonly SaidLine[]) => run(before, change, min, said).file
const withAnswer = (t: OrgThread, id: string, text: string, min: number, extra: Partial<NonNullable<ThreadMessage['answer']>> = {}): OrgThread =>
  ({ ...t, messages: t.messages.map((m) => (m.id === id ? { ...m, answer: { text, at: at(min), ...extra } } : m)) })
const addMsg = (id: string, m: ThreadMessage) => (x: ThreadsFile) => put(x, { ...get(x, id), messages: [...get(x, id).messages, m] })
const summary = (text: string, min: number, state: OrgThread['state'] = 'answered') => (x: ThreadsFile) => put(x, { ...get(x, T), state, reply: text, replyAt: at(min) } as OrgThread)
const part = (id: string, text: string, min: number, interim = false) => (x: ThreadsFile) => put(x, withAnswer(get(x, T), id, text, min, { part: true, ...(interim ? { interim: true } : {}) }))
const said = (kind: SaidLine['kind'], extra: Partial<SaidLine> = {}, thread = T): SaidLine => ({ thread, kind, ...extra })
/** Each request's number, status and replies (name, kind, for, replaces). */
const shape = (f: ThreadsFile, id = T) => requestsOf(get(f, id)).map((r) => ({
  no: r.no, status: r.status, replies: r.replies.map((x) => [x.name, x.kind, ...(x.for ? [`for ${x.for.join(',')}`] : []), ...(x.replaces ? [`replaces ${x.replaces}`] : [])].join(' ')),
}))
/** What the old screen draws: the answer slots, the summary and the state, without the requests' fields. */
const oldCard = (f: ThreadsFile, id = T) => {
  const t = get(f, id)
  return { state: t.state, reply: t.reply, answers: t.messages.map((m) => m.answer ?? null) }
}

/**
 * His bulb question #1 on T (held: "checking"), his mulch question on another thread (#2), then his
 * second question on T, #3, which the next turn sees.
 */
function garden(): ThreadsFile {
  let f = write(file([]), (x) => put(put(x, thread(T, 1, [msg('tm-f00011', 1, 'How deep do the tulip bulbs go?')])), thread(OTHER, 1, [msg('tm-f00012', 1, 'Is the mulch too thick?')])), 1)
  f = write(f, part('tm-f00011', 'Checking the bulb depth for clay.', 2, true), 2, [said('working')])
  return write(f, addMsg(T, msg('tm-f00013', 3, 'And should the bed get compost first?')), 3)
}
const DEPTH = 'Plant the tulip bulbs 15 cm deep, pointed end up, even in the clay beds.'

describe('continues (C3, C8, C12)', () => {
  it('C3: the result for #1 arrives while #3 is his newest: A2 under #1, #3 still in progress, the old card the same', () => {
    const f = garden()
    expect(shape(f).map((r) => r.no)).toEqual([1, 3])
    // The turn's end files the part on the message it saw last (#3); the line says it is #1's.
    const placed = run(f, part('tm-f00013', DEPTH, 8), 8, [said('answer', { reqs: [1] })])
    expect(placed.refused).toEqual([])
    expect(shape(placed.file)).toEqual([
      { no: 1, status: 'fyi', replies: ['A1 working', 'A2 answer'] },
      { no: 3, status: 'working', replies: [] },
    ])
    // Today's rule, for the same words: under #3.
    const guessed = write(f, part('tm-f00013', DEPTH, 8), 8, [said('answer')])
    expect(shape(guessed)).toEqual([
      { no: 1, status: 'working', replies: ['A1 working'] },
      { no: 3, status: 'fyi', replies: ['B1 answer'] },
    ])
    expect(oldCard(placed.file)).toEqual(oldCard(guessed))
  })

  it('C8: continues="#1 #3" is one reply under #3, the newest, naming #1', () => {
    const f = write(garden(), summary(`${DEPTH} Compost goes in first, 5 cm worked into the top.`, 8), 8, [said('answer', { reqs: [1, 3] })])
    expect(shape(f).map((r) => r.replies)).toEqual([['A1 working'], ['B1 answer for 1']])
    expect(requestsOf(get(f, T))[0]!.shared).toEqual([{ no: 3, name: 'B1' }])
  })

  it('C12: a hand-off said waiting, then the result in a later turn with continues="#1": under #1', () => {
    let f = write(garden(), summary('Handed to the soil task; waiting on its pH reading.', 4, 'working'), 4, [said('working')])
    expect(shape(f)[1]!.replies).toEqual(['B1 working'])
    f = write(f, summary(DEPTH, 30), 30, [said('answer', { reqs: [1] })])
    expect(shape(f).map((r) => r.replies)).toEqual([['A1 working', 'A2 answer'], ['B1 working']])
  })

  it('the place goes with the words this write put there: a decision stays under his newest request, and a needs line\'s continues is refused and told', () => {
    const ask = (x: ThreadsFile) => put(x, { ...get(x, T), state: 'needs', ask: 'Compost now or after planting?', askId: 'ak-0000000011', options: [{ label: 'Now' }, { label: 'After' }], reply: 'Compost now or after?', needsAt: at(8) } as OrgThread)
    const f = run(garden(), ask, 8, [said('ask', { reqs: [1] })])
    const why = 'a decision stays under his newest request, so a needs line names no earlier one'
    expect(f.refused).toEqual([{ thread: T, what: 'continues', code: 'needs', attr: 'continues="#1"', why, text: `${T}: its line's continues="#1" was not applied (${why}), so its reply was filed where Walnut places it by itself.` }])
    expect(f.file).toEqual(write(garden(), ask, 8, [said('ask')]))
    // The Stop check's dry run refuses it too, before anything is filed.
    expect(saidRefusedNow(garden().threads, said('ask', { reqs: [1] }))).toEqual(f.refused)
    // Its newest request named alone is refused all the same: a needs line takes no continues at all.
    expect(run(garden(), ask, 8, [said('ask', { reqs: [3] })]).refused.map((r) => r.code)).toEqual(['needs'])
  })
})

describe('replaces (C6)', () => {
  /** #1 holding words, then its answer A2 "10 cm". */
  const answered = () => write(garden(), summary('Plant the tulip bulbs 10 cm deep.', 5), 5, [said('answer', { reqs: [1] })])

  it('C6: replaces="#1" the next day folds the newest answer there: A3 replaces A2', () => {
    const f = answered()
    expect(shape(f)[0]!.replies).toEqual(['A1 working', 'A2 answer'])
    const next = run(f, summary('Correction: plant them 15 cm deep, not 10; clay keeps them cool.', 24 * 60), 24 * 60, [said('answer', { replaces: { req: 1 } })])
    expect(next.refused).toEqual([])
    expect(shape(next.file)[0]!.replies).toEqual(['A1 working', 'A2 answer', 'A3 answer replaces A2'])
    expect(shape(next.file)[1]!.replies).toEqual([])
  })

  it('a name already replaced is the newest of its chain: replaces="#1 A2" after A3 folds A3', () => {
    let f = write(answered(), summary('Correction: 15 cm, not 10.', 24 * 60), 24 * 60, [said('answer', { replaces: { req: 1 } })])
    f = write(f, summary('Correction again: 15 cm in clay, 20 cm in the sandy bed.', 48 * 60), 48 * 60, [said('answer', { replaces: { req: 1, name: 'A2' } })])
    expect(shape(f)[0]!.replies).toEqual(['A1 working', 'A2 answer', 'A3 answer replaces A2', 'A4 answer replaces A3'])
  })

  it('two doors of one line (the summary, then the part over the summary cap): the correction keeps replaces="A2"', () => {
    // threads_reply_is_card: the line's summary door files A3 first; the part door then resolves the
    // same unnamed replaces="#1" to A3 itself and merges into it (its words hold the summary's).
    const whole = `Correction: plant them 15 cm deep, not 10. ${'Clay keeps the bulbs cool and wet, so dig the bed over and mix in grit first. '.repeat(30)}`
    expect(whole.length).toBeGreaterThan(2000)
    const line = [said('answer', { replaces: { req: 1 } })]
    let f = write(answered(), summary(clipTo(whole, 2000), 24 * 60), 24 * 60, line)
    expect(shape(f)[0]!.replies).toEqual(['A1 working', 'A2 answer', 'A3 answer replaces A2'])
    const second = run(f, part('tm-f00013', whole, 24 * 60), 24 * 60, line)
    expect(second.refused).toEqual([])
    f = second.file
    expect(shape(f)[0]!.replies).toEqual(['A1 working', 'A2 answer', 'A3 answer replaces A2'])
    expect(requestsOf(get(f, T))[0]!.replies[2]!.text.trim()).toBe(whole.trim())
    expect(shape(f)[1]!.replies).toEqual([])
  })

  it('an update may correct news, and continues beside it names the other requests', () => {
    const f = write(answered(), summary('Bed 3 is planted at 15 cm; bed 4 next.', 60, 'working'), 60, [said('update', { replaces: { req: 1 }, reqs: [1, 3] })])
    expect(shape(f)[0]!.replies).toEqual(['A1 working', 'A2 answer', 'A3 update for 3 replaces A2'])
  })
})

describe('refused places: told, and the reply filed as with no place (C4, C5, C7)', () => {
  /** The same write with the line's places taken off: what today's rule files. */
  const plain = (s: SaidLine): SaidLine => ({ thread: s.thread, kind: s.kind })
  function refusedLike(before: ThreadsFile, change: (f: ThreadsFile) => ThreadsFile, line: SaidLine) {
    const r = run(before, change, 9, [line])
    expect(r.file).toEqual(write(before, change, 9, [plain(line)]))
    return r.refused
  }

  it('C4: continues="#9" names the thread\'s requests', () => {
    const refused = refusedLike(garden(), summary(DEPTH, 9), said('answer', { reqs: [9] }))
    expect(refused).toEqual([{ thread: T, what: 'continues', code: 'unknown', attr: 'continues="#9"', why: `#9 is no request of ${T}; its requests: #1, #3`, text: `${T}: its line's continues="#9" was not applied (#9 is no request of ${T}; its requests: #1, #3), so its reply was filed where Walnut places it by itself.` }])
  })

  it('one unknown number drops the whole continues', () => {
    expect(refusedLike(garden(), summary(DEPTH, 9), said('answer', { reqs: [1, 9] })).map((r) => r.code)).toEqual(['unknown'])
  })

  it('C5: a number on another thread names that thread', () => {
    const refused = refusedLike(garden(), summary(DEPTH, 9), said('answer', { reqs: [2] }))
    expect(refused.map((r) => [r.code, r.text.includes(`#2 is on ${OTHER}: say it in ${OTHER}'s line`)])).toEqual([['elsewhere', true]])
  })

  it('a request moved into a sub-thread names where it is now', () => {
    const f = write(garden(), (x) => put(x, { ...get(x, OTHER), branchOf: { id: T, by: 'human', at: at(4), via: 'moved' } } as OrgThread), 4)
    const refused = refusedLike(f, summary(DEPTH, 9), said('answer', { replaces: { req: 2 } }))
    expect(refused.map((r) => [r.what, r.code, r.text.includes(`#2 is on ${OTHER} now, a sub-thread of ${T}`)])).toEqual([['replaces', 'branched', true]])
  })

  it('C7: replaces aimed at a decision', () => {
    const ask = (x: ThreadsFile) => put(x, { ...get(x, T), state: 'needs', ask: 'Compost now or after planting?', askId: 'ak-0000000012', options: [{ label: 'Now' }, { label: 'After' }], reply: 'Compost now or after?', needsAt: at(5) } as OrgThread)
    const f = write(garden(), ask, 5)
    expect(shape(f)[1]!.replies).toEqual(['B1 ask'])
    expect(refusedLike(f, summary(DEPTH, 9), said('answer', { replaces: { req: 3 } })).map((r) => r.code)).toEqual(['decision'])
    expect(refusedLike(f, summary(DEPTH, 9), said('answer', { replaces: { req: 3, name: 'B1' } })).map((r) => r.code)).toEqual(['decision'])
  })

  it('C7: replaces aimed at a trigger\'s first post', () => {
    const alarm = thread(T, 1, [], { opener: { text: 'The frost alarm fired at 03:00.', at: at(1), from: 'trigger', by: NODE } as OrgThread['opener'] })
    const f = write(file([]), (x) => put(x, alarm), 1)
    expect(shape(f)).toEqual([{ no: 1, status: 'fyi', replies: ['A1 update'] }])
    expect(refusedLike(f, summary('The greenhouse heater is on; the beds are covered.', 9), said('answer', { replaces: { req: 1 } })).map((r) => r.code)).toEqual(['opener'])
    expect(refusedLike(f, summary('The greenhouse heater is on; the beds are covered.', 9), said('answer', { replaces: { req: 1, name: 'A1' } })).map((r) => r.code)).toEqual(['opener'])
  })

  it('C7: replaces aimed at a request another node numbered is taken, and continues there too (2026-12-21)', () => {
    const moved = thread(T, 1, [msg('tm-f00014', 1, 'Fence the beans?', { req: 7, round: 'A', reqNode: 'node-other', replies: [{ name: 'A1', at: at(2), filedAt: at(2), kind: 'answer', text: 'Yes, 1 m high.', from: 'answer' }] } as Partial<ThreadMessage>)], { tno: 1 })
    const f = file([moved])
    const replaced = run(f, summary('Fence is up: 1.2 m.', 9), 9, [said('answer', { replaces: { req: 7 } })])
    expect(replaced.refused).toEqual([])
    expect(replaced.file).not.toEqual(write(f, summary('Fence is up: 1.2 m.', 9), 9, [plain(said('answer', { replaces: { req: 7 } }))]))
    const placed = run(f, summary('Fence is up: 1.2 m.', 9), 9, [said('answer', { reqs: [7] })])
    expect(placed.refused).toEqual([])
    expect(shape(placed.file)[0]!.replies).toEqual(['A1 answer', 'A2 answer'])
  })

  it('C7: replaces with nothing of the node\'s there, and a name the request does not hold', () => {
    expect(refusedLike(garden(), summary(DEPTH, 9), said('answer', { replaces: { req: 3 } })).map((r) => [r.code, r.text.includes('nothing of yours to replace under #3')])).toEqual([['nothing', true]])
    expect(refusedLike(garden(), summary(DEPTH, 9), said('answer', { replaces: { req: 1, name: 'A7' } })).map((r) => [r.code, r.text.includes('#1 has no reply A7; its replies: A1')])).toEqual([['noreply', true]])
  })

  it('a refused replaces keeps a continues that holds', () => {
    const r = run(garden(), summary(DEPTH, 9), 9, [said('answer', { reqs: [1], replaces: { req: 3 } })])
    expect(r.refused.map((x) => [x.what, x.code])).toEqual([['replaces', 'nothing']])
    expect(shape(r.file)[0]!.replies).toEqual(['A1 working', 'A2 answer'])
    // The words say where the reply went: under the request continues named, not by the rule.
    expect(r.refused[0]!.text).toBe(`${T}: its line's replaces="#3" was not applied (nothing of yours to replace under #3), so its reply was filed under #1.`)
  })

  it('a thread closed before the write takes no place', () => {
    const f = write(garden(), (x) => put(x, { ...get(x, T), closed: { how: 'acked', at: at(5), by: 'human' } } as OrgThread), 5)
    const change = (x: ThreadsFile) => put(x, { ...get(x, T), reply: DEPTH, replyAt: at(9) } as OrgThread)
    expect(refusedLike(f, change, said('answer', { reqs: [1] })).map((r) => r.code)).toEqual(['closed'])
  })

  it('a step run twice refuses the same, once each run (C18)', () => {
    const before = garden()
    const next = summary(DEPTH, 9)(before)
    const o = { node: NODE, marks: M, at: at(9), said: [said('answer', { reqs: [9] })] }
    const a = withRequests(before, next, o)
    const b = withRequests(before, next, o)
    expect(b).toEqual(a)
    expect(b.refused).toHaveLength(1)
  })
})

describe('the Stop check\'s dry run refuses what the turn end\'s write refuses (slice 3c, saidRefusedNow)', () => {
  const ask = (x: ThreadsFile) => put(x, { ...get(x, T), state: 'needs', ask: 'Compost now or after planting?', askId: 'ak-0000000012', options: [{ label: 'Now' }, { label: 'After' }], reply: 'Compost now or after?', needsAt: at(5) } as OrgThread)
  const branched = (x: ThreadsFile) => put(x, { ...get(x, OTHER), branchOf: { id: T, by: 'human', at: at(4), via: 'moved' } } as OrgThread)
  const lines: Array<[string, () => ThreadsFile, SaidLine]> = [
    ['C4 unknown', garden, said('answer', { reqs: [9] })],
    ['one unknown of two', garden, said('answer', { reqs: [1, 9] })],
    ['C5 on another thread', garden, said('answer', { reqs: [2] })],
    ['moved into a sub-thread', () => write(garden(), branched, 4), said('answer', { replaces: { req: 2 } })],
    ['nothing to replace', garden, said('answer', { replaces: { req: 3 } })],
    ['no such reply', garden, said('answer', { replaces: { req: 1, name: 'A7' } })],
    ['a decision', () => write(garden(), ask, 5), said('answer', { replaces: { req: 3 } })],
    ['continues and a refused replaces', garden, said('answer', { reqs: [1], replaces: { req: 3 } })],
    ['C3 continues that holds', garden, said('answer', { reqs: [1] })],
    ['C8 two that hold', garden, said('answer', { reqs: [1, 3] })],
    ['continues on a needs line', garden, said('ask', { reqs: [1] })],
    ['C6 replaces that holds', () => write(garden(), part('tm-f00011', DEPTH, 6), 6, [said('answer', { reqs: [1] })]), said('answer', { replaces: { req: 1 } })],
  ]
  for (const [name, before, line] of lines) {
    it(name, () => {
      const f = before()
      // The turn's end writes a line on the thread cardsNowRead gives it (requestThreadOf).
      const home = requestThreadOf(f.threads, line.thread, saidNumbers(line))
      const wrote = run(f, summary(DEPTH, 9), 9, [home ? { ...line, thread: home } : line]).refused
      expect(saidRefusedNow(f.threads, line)).toEqual(wrote)
    })
  }

  it('a line that names no place, a thread not in the file, and a thread with no numbered request yet: nothing', () => {
    expect(saidRefusedNow(garden().threads, said('answer'))).toEqual([])
    expect(saidRefusedNow(garden().threads, said('answer', { reqs: [9] }, 'th-eeeeee000099'))).toEqual([])
    // Written before threads_requests: its node's next write numbers it whole, so only that write can judge the number.
    expect(saidRefusedNow([thread(T, 1, [msg('tm-f00015', 1, 'Water the beans?')])], said('answer', { reqs: [1] }))).toEqual([])
  })
})

// 2026-12-24: a line that named one thread and a number of another was written on that other card, over its latest. The
// thread a line names is where its reply goes while it is open; only a thread closed or gone gives the line to the one its requests live on.
describe('a line stays on the open thread it names, whatever number stands in it', () => {
  const closed = (x: ThreadsFile) => put(x, { ...get(x, T), closed: { how: 'acked', at: at(4), by: 'human' } } as OrgThread)
  it('requestThreadOf: undefined on an open thread; with it closed or gone, the thread every number lives on', () => {
    const f = garden()
    for (const reqs of [[2], [1], [1, 2], [9], []]) expect(requestThreadOf(f.threads, T, reqs), String(reqs)).toBeUndefined()
    const shut = write(f, closed, 4).threads
    expect(requestThreadOf(shut, T, [2])).toBe(OTHER)
    expect(requestThreadOf(shut, 'th-eeeeee000099', [2])).toBe(OTHER)
    expect(requestThreadOf(shut, 'th-eeeeee000099', [9])).toBeUndefined()
  })
  it('the turn\'s line keeps its thread, and the number it got wrong is told', () => {
    const f = garden()
    for (const place of [{ continues: [2] }, { replaces: { req: 2 } }]) {
      expect(cardsNowRead(f, [{ thread: T, state: 'answered', ...place } as CardTag]).cards.map((c) => c.thread)).toEqual([T])
    }
    expect(saidRefusedNow(f.threads, said('answer', { replaces: { req: 2 } })).map((r) => [r.thread, r.code])).toEqual([[T, 'elsewhere']])
  })
  it('a number that is an item of this thread (thread_get\'s n) is told with the request that item is under', () => {
    const f = garden()
    const threads = f.threads.map((t) => t.id === T ? { ...t, messages: t.messages.map((m) => m.id === 'tm-f00011' ? { ...m, n: 105 } : m) } as OrgThread : t)
    expect(saidRefusedNow(threads, said('answer', { replaces: { req: 105 } })).map((r) => [r.thread, r.code, r.why.includes('under #1 here, so name #1')])).toEqual([[T, 'unknown', true]])
  })
})
