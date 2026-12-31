/**
 * A message of his that is not answered comes back from a compaction as a line only while a task that was
 * provably sent his words works on it, and only once it was given whole (src/core/sessions/handed-words.ts);
 * and what counts as news on a message is what happens on its own request (settled-asks.ts standsOn).
 * Through the real send and completion routes: tests/e2e/user-words-settled.test.ts.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { handedReader } from '../../../src/core/sessions/handed-words.js'
import { mattersOf, placesOf, settledAsksOf } from '../../../src/core/sessions/settled-asks.js'
import { NOT_GIVEN, WORDS_WHOLE_NEWEST, wordsReadback, type WordsReadback } from '../../../src/core/sessions/user-words-readback.js'
import type { UserAsk } from '../../../src/core/sessions/user-asks-model.js'
import type { OrgThread } from '../../../src/core/org/thread-types.js'
import type { SessionRequest } from '../../../src/core/session-requests.js'
import type { Task } from '../../../src/core/types.js'
import { setRequestResponse } from '../../../src/core/org/request-response-switch.js'
import { askOf, threadOf, wordsAt } from '../../helpers/settled-words.js'

beforeEach(() => setRequestResponse(true))
afterEach(() => setRequestResponse(false))

const NODE = 't-node', CREW = 't-crew', ABOVE = 't-above', OTHER = 't-other'
const long = (i: number): string => `Message ${i}: ${'keep the hose on the north bed and leave the gate open. '.repeat(6)}The end of ${i}.`
const newer = Array.from({ length: WORDS_WHOLE_NEWEST }, (_, i) => askOf(500 + i, long(500 + i)))
const his = askOf(0, long(0))

type Row = Partial<SessionRequest>
const sent = (over: Row = {}): SessionRequest => ({
  id: 'rq-1', fromSessionId: 's-node', toTaskId: CREW, preview: 'Water the beds', askText: `Please do this. ${his.text}`, status: 'pending', createdAt: wordsAt(10), deadlineAt: 0, ...over,
}) as SessionRequest
const WORKING = { phase: 'IN_PROGRESS', user_status: { state: 'working' } }
const board = (crew: object | null = WORKING): Task[] => [
  { id: NODE, title: 'The nursery', parent_task_id: ABOVE, ...WORKING }, { id: ABOVE, title: 'The garden', ...WORKING }, { id: OTHER, title: 'Second crew', ...WORKING },
  ...(crew ? [{ id: CREW, title: 'Bed crew', parent_task_id: NODE, ...crew }] : []),
] as unknown as Task[]
/** His message on a card where the node only said somebody is on it. */
function heldCard(answer: Record<string, unknown> = {}, extra: Record<string, unknown> = {}, ask: UserAsk = his): OrgThread {
  const t = threadOf(7, [ask], { state: 'working', titled: true, title: 'The beds', ask: 'Watered by noon', tasks: [CREW], ...extra })
  Object.assign(t.messages[0].answer!, { text: 'The crew has it.', interim: true, part: true, ...answer })
  delete (t.messages[0] as { replies?: unknown }).replies
  return t
}
const NAMED = { handedTo: [CREW], handedAsks: ['rq-1'] }

interface World { threads: OrgThread[]; requests: SessionRequest[]; tasks?: Task[]; asks?: UserAsk[] }
type Given = WordsReadback & { text: string }
function compact(w: World, before?: Given): Given {
  const asks = [...(w.asks ?? [his]), ...newer]
  const places = placesOf(asks, w.threads)
  const handed = handedReader(NODE, w.requests, new Set(['s-node', 's-node-2']), w.tasks ?? board())
  const r = wordsReadback({ version: 1, taskId: NODE, asks }, { rule: {
    settled: settledAsksOf(asks, w.threads, { complete: false, done: () => false }, Date.now(), places), matters: mattersOf(asks, w.threads, places, handed),
    ...(before?.readBack ? { readBack: before.readBack } : {}),
  } })
  return { ...r, text: r.parts.join('\n\n') }
}
const twice = (w: World): Given => compact(w, compact(w))
const linesOf = (r: Given): string[] => r.text.split('\n').filter((l) => l.startsWith('- '))
const NOBODY: World = { threads: [heldCard()], requests: [] }
/** His whole message in what was sent, whether or not the hand-off noted the request under it. */
const PROVEN: ReadonlyArray<[string, World]> = [
  ['with its request noted under it', { threads: [heldCard(NAMED)], requests: [sent()] }],
  ['with none noted', { threads: [heldCard()], requests: [sent()] }],
]

describe('a message of his that a task has', () => {
  it.each(PROVEN)('%s: whole at the first readback, then a line that says who has it, and never that it is answered', (_name, w) => {
    const first = compact(w)
    expect(first.text).toContain(his.text)
    let before = first
    for (let i = 0; i < 3; i++) {
      const next = compact(w, before)
      expect(next.short).toEqual([his.id])
      expect(next.text).not.toContain(his.text)
      expect(linesOf(next)).toEqual([`- 12-20 08:00, "The beds" (Watered by noon), handed to ${CREW} "Bed crew", its result not in, ${his.text.length} characters: open_items {"words":"${his.id}"}`])
      before = next
    }
  })

  it('is whole when an earlier readback had no room for it: only one that gave it whole counts', () => {
    const w = PROVEN[0][1]
    for (const readBack of [{}, { [his.id]: NOT_GIVEN }]) expect(compact(w, { ...compact(w), readBack }).short).toEqual([])
  })

  it('is whole when no record proves his words were sent, a card that lists the task included', () => {
    const picture = { ...his, images: ['/pics/bed.png'] }
    const spread = sent({ askText: his.text.replace(/\. /g, '.\n') })
    const none: Record<string, World> = {
      'the card lists the task': NOBODY,
      'the request noted under it does not hold his words': { threads: [heldCard(NAMED)], requests: [sent({ askText: 'Water the beds, see the thread.' })] },
      'the node\'s words name the task, with no request': { threads: [heldCard({ handedTo: [CREW] })], requests: [sent({ askText: 'Water the beds.' })] },
      'a request matched later by task and time': { threads: [heldCard({ ...NAMED, handedAsksFound: true })], requests: [sent({ askText: 'Water the beds.' })] },
      'the request is no longer on record': { threads: [heldCard(NAMED)], requests: [] },
      'a request that names the thread': { threads: [heldCard()], requests: [sent({ askText: 'Read thread th-7 and th-8 first.' })] },
      'his words without their end': { threads: [heldCard()], requests: [sent({ askText: his.text.slice(0, -4) })] },
      'sent before he wrote': { threads: [heldCard()], requests: [sent({ createdAt: wordsAt(-1) })] },
      'sent by another task': { threads: [heldCard()], requests: [sent({ fromSessionId: 's-elsewhere' })] },
      'sent to a task above': { threads: [heldCard()], requests: [sent({ toTaskId: ABOVE })] },
      'sent to itself': { threads: [heldCard()], requests: [sent({ toTaskId: NODE })] },
      'sent without its picture': { threads: [heldCard({}, {}, picture)], requests: [sent()], asks: [picture] },
      'his record holds only its start': { threads: [heldCard()], requests: [sent()], asks: [{ ...his, cut: 40 }] },
    }
    for (const [why, w] of Object.entries(none)) {
      const r = twice(w)
      expect(r.short, why).toEqual([])
      expect(r.text, why).toContain(his.text)
    }
    // One send about something else that names the thread is noted under both messages waiting there.
    const second = askOf(1, long(1))
    const both = threadOf(7, [his, second], { state: 'working', tasks: [CREW] })
    for (const m of both.messages) { Object.assign(m.answer!, { interim: true, part: true, ...NAMED }); delete (m as { replies?: unknown }).replies }
    const unrelated = twice({ threads: [both], requests: [sent({ askText: 'Sharpen the shears for th-7.' })], asks: [his, second] })
    expect(unrelated.short).toEqual([])
    for (const a of [his, second]) expect(unrelated.text).toContain(a.text)
    // Line breaks aside it is the same message, and with its picture's path it was sent too.
    expect(twice({ threads: [heldCard()], requests: [spread] }).short).toEqual([his.id])
    expect(twice({ threads: [heldCard({}, {}, picture)], requests: [sent({ askText: `${his.text} /pics/bed.png` })], asks: [picture] }).short).toEqual([his.id])
  })

  it.each([
    ['complete', board({ phase: 'COMPLETE', user_status: { state: 'done' } }), {}],
    ['stopped', board({ phase: 'IN_PROGRESS', user_status: { state: 'waiting', kind: 'stuck' } }), {}],
    ['errored', board({ phase: 'NEED_ACTION', user_status: { state: 'needs', source: 'error' } }), {}],
    ['gone', board(null), {}],
    ['working, its request past its time', board(), { status: 'expired' }],
    ['working, its request ended with no reply', board(), { status: 'notified', outcome: 'error', settledAt: wordsAt(60) }],
    ['working, its request answered', board(), { status: 'replied', settledAt: wordsAt(60) }],
    ['working, its request taken back', board(), { status: 'withdrawn', settledAt: wordsAt(60) }],
  ] as const)('is whole again once the task is %s', (_state, tasks, row) => {
    for (const [, w] of PROVEN) {
      const second = twice(w)
      expect(second.short).toEqual([his.id])
      const lost: World = { ...w, tasks: tasks as Task[], requests: w.requests.map((r) => ({ ...r, ...row }) as SessionRequest) }
      const third = compact(lost, second)
      expect(third.short).toEqual([])
      expect(third.text).toContain(his.text)
      expect(compact(lost, third).short).toEqual([])
      // Sent to another task: whole once while that one has it, then a line that names it.
      const taken: World = { ...lost, requests: [...lost.requests, sent({ id: 'rq-2', toTaskId: OTHER, createdAt: wordsAt(90) })] }
      const fourth = compact(taken, third)
      expect(fourth.text).toContain(his.text)
      expect(linesOf(compact(taken, fourth))[0]).toContain(`handed to ${OTHER} "Second crew", its result not in`)
    }
  })

  it('is a line with the requests switch off too, and whole once it has an answer of its own that switch cannot tell apart', () => {
    setRequestResponse(false)
    const [, w] = PROVEN[1]
    expect(twice(w).short).toEqual([his.id])
    expect(twice({ ...w, threads: [threadOf(7, [his], { state: 'working' })] }).short).toEqual([])
  })

  it('is whole while it waits on a decision of his, among the newest, or its decision is on another card', () => {
    const [, w] = PROVEN[0]
    for (const extra of [{ state: 'needs' }, { letter: 'lt-1' }, { heldAsk: { id: 'ask-1', ask: 'Bamboo or metal?' } }]) {
      expect(twice({ ...w, threads: [heldCard(NAMED, extra)] }).short).toEqual([])
    }
    expect(twice({ ...w, threads: [heldCard(NAMED), { ...heldCard({}, { state: 'needs' }), id: 'th-8' } as OrgThread] }).short).toEqual([])
    const late = askOf(900, his.text)
    const r = twice({ threads: [heldCard({}, {}, late)], requests: [sent({ createdAt: wordsAt(900 * 30 + 1) })], asks: [late] })
    expect(r.whole.has(late.id)).toBe(true)
  })

  it('stands on a line of its own beside the answered ones of its request', () => {
    const done = askOf(1, long(1))
    const t = threadOf(7, [his, done], { titled: true, title: 'The beds' })
    Object.assign(t.messages[0].answer!, { interim: true, part: true, ...NAMED })
    delete (t.messages[0] as { replies?: unknown }).replies
    const r = twice({ threads: [t], requests: [sent()], asks: [his, done] })
    expect(r.short.sort()).toEqual([his.id, done.id])
    expect(linesOf(r).map((l) => /handed to|answered/.exec(l)![0]).sort()).toEqual(['answered', 'handed to'])
  })
})

describe('news on a message', () => {
  const [bed, gate] = [askOf(0, long(0)), askOf(1, long(1))]
  /** One thread with a request on the beds and one on the gate; `more`: words he wrote there since. */
  function card(o: { asks?: UserAsk[]; titles?: Array<string | undefined>; state?: string; gate?: object } = {}): OrgThread {
    const asks = o.asks ?? [bed, gate]
    const t = threadOf(7, asks, { state: o.state ?? 'answered' })
    asks.forEach((_, i) => { const title = (o.titles ?? ['The beds', 'The gate'])[i]; if (title) Object.assign(t.messages[i], { asks: title }) })
    if (o.gate) Object.assign(t.messages[1].replies![0], o.gate)
    return t
  }
  const world = (t: OrgThread, asks: UserAsk[] = [bed, gate]): World => ({ threads: [t], requests: [], asks })

  it('is not what happens on another titled request of its thread', () => {
    const first = compact(world(card()))
    const another = askOf(3, long(3))
    const read = card({ gate: { acted: { at: wordsAt(90), how: 'ack' } } })
    expect(compact(world(read), first).short).toEqual([bed.id])
    expect(compact(world(card({ state: 'working' })), first).short).toContain(bed.id)
    const third = card({ asks: [bed, gate, another], titles: ['The beds', 'The gate', 'The path'] })
    expect(compact(world(third, [bed, gate, another]), first).short).toContain(bed.id)
  })

  it('is what he writes on its own request, or on none an agent has titled', () => {
    const first = compact(world(card()))
    const more = askOf(3, long(3))
    const untitled = card({ asks: [bed, gate, more] })
    const both = compact(world(untitled, [bed, gate, more]), first)
    for (const a of [bed, gate]) expect(both.text).toContain(a.text)
    const same = card({ asks: [bed, gate, more] })
    Object.assign(same.messages[2], { sameAs: same.messages[0].id })
    const next = compact(world(same, [bed, gate, more]), first)
    expect(next.short).not.toContain(bed.id)
    expect(next.short).toContain(gate.id)
  })

  it('is anything on the thread when its own request has no title', () => {
    const plain = (state?: string) => card({ titles: [undefined, 'The gate'], ...(state ? { state } : {}) })
    const first = compact(world(plain()))
    expect(compact(world(plain()), first).short).toContain(bed.id)
    expect(compact(world(plain('pending')), first).short).not.toContain(bed.id)
  })
})
