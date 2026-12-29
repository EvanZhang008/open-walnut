/**
 * Words of the node that only the time of a later message of his calls read hold a mark that says so (src/core/org/thread-read-by-time.ts,
 * the step `read_by_time` of thread-one-shape-run.ts): with that rule off he then sees what he saw with it on, with it on nothing moves,
 * words another record reads and words he has not read stay as they are, and the way back leaves the store as it was. On both stores. Invented garden data.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-read-by-time'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { countThread } from '../../../src/core/org/thread-one-shape.js'
import { runOneShape, takeOneShapeBack } from '../../../src/core/org/thread-one-shape-run.js'
import { inShape } from '../../../src/core/org/thread-one-shape-steps.js'
import { status5Of, type Status5Thread } from '../../../src/core/org/thread-status5.js'
import { afterNextWrite, outlastsNextWrite, seesOf } from '../../../src/core/org/thread-step-check.js'
import { markThreadsReadOnly } from '../../../src/core/org/thread-kept.js'
import { exchangesOf, inOneRead, summaryUnread, withoutTimeRule } from '../../../src/core/org/thread-view.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting, useThreadsDb } from '../../../src/core/org/threads-backend.js'
import { normalizeThreads, type OrgThread } from '../../../src/core/org/threads-model.js'
import { readThreads, storedThreads } from '../../../src/core/org/threads-store.js'
import { eachOf } from '../../../web/src/components/org/request-each.js'
import { MADE_UP_NOW, madeUpThread, seeded } from '../../helpers/made-up-threads.js'

type Raw = Record<string, any>
const N = 'bed-a', AWAY = 'bed-b', step = 'read_by_time' as const
// Closed less than a week ago: the database leaves an older one out of a read.
const T0 = Date.now() - 2 * 86_400_000, at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const th = (n: number) => `th-${String(n).padStart(12, '0')}`, tm = (n: number) => `tm-${String(n).padStart(12, '0')}`
const his = (n: number, min: number, more: Raw = {}): Raw => ({ id: tm(n), at: at(min), text: `How is bed ${n}?`, via: 'chat', n, req: n, round: 'A', ...more })
/** An answer kept on his message, as before every message of the node was a reply. */
const slot = (min: number, text: string, more: Raw = {}): Raw => ({ answer: { text, at: at(min), ...more } })
const reply = (n: number, min: number, text: string, more: Raw = {}): Raw => ({ name: 'A1', id: `rp-${String(n).padStart(12, '0')}`, n: 90 + n, from: 'answer', at: at(min), filedAt: at(min), text, kind: 'answer', placed: true, ...more })
const said = (n: number, min: number, text: string, more: Raw = {}): Raw => ({ replies: [reply(n, min, text, more)] })
const card = (n: number, messages: Raw[], more: Raw = {}): Raw => ({ id: th(n), title: 'Beds', state: 'answered', by: 'agent', tno: n, nextN: 99, createdAt: at(0), updatedAt: at(60), messages, ...more })
/** His next message, answered and read by his own press, so nothing else on the card asks for him. */
const next = (n: number, min: number, more: Raw = {}): Raw => his(n, min, { ...said(n, min + 1, `Bed ${n} is dug.`, { acted: { at: at(min + 2), how: 'ack', by: 'human' } }), ...more })
const post = (more: Raw = {}): Raw => ({ opener: { id: 'rp-0000000000aa', n: 1, req: 50, round: 'A', text: 'The van brings the soil at noon.', at: at(1), from: 'node', by: 'agent', ...more } })
const SUMMARY = { reply: 'The fence along the beds is painted.', replyAt: at(4), reply_by: 'agent' }
const LONG = 'The soil of this bed is too wet to dig today. '.repeat(80).trim()

const cards = (): Raw[] => [
  // Read by time alone: open, closed by the agent, a first post, a summary, put aside, and one from before numbers.
  card(1, [his(1, 1, slot(2, 'The gate is oiled.')), next(2, 10)]),
  card(2, [his(3, 1, slot(2, 'The gate is oiled.')), next(4, 10)], { closed: { how: 'dropped', at: at(50), by: 'agent' } }),
  card(3, [next(5, 10)], post()),
  card(4, [next(6, 10)], SUMMARY),
  card(5, [his(7, 1, slot(2, 'The gate is oiled.')), next(8, 10)], { snoozed: { until: new Date(Date.now() + 86_400_000).toISOString(), at: at(40), by: 'human' } }),
  card(6, [his(9, 1, { ...slot(2, 'The gate is oiled.'), req: undefined, round: undefined, n: undefined }), his(10, 10, { ...slot(11, 'Bed 10 is dug.'), readAt: at(12), req: undefined, round: undefined, n: undefined })], { tno: undefined, nextN: undefined }),
  // Filed after his next message, so the one after that read it; so for a long one he had no time for.
  card(7, [his(11, 1, slot(2, 'The gate is oiled.', { filedAt: at(12) })), next(12, 10), next(13, 20)]),
  card(8, [his(14, 1, slot(2, LONG)), next(15, 3), next(16, 20)]),
  // Merged in: only what he wrote since reads it.
  card(9, [his(17, 1, { ...slot(2, 'The gate is oiled.'), mergedFrom: th(90), mergedAt: at(15) }), next(18, 10), next(19, 20)]),
  // A decision waits beside it.
  card(10, [his(20, 1, slot(2, 'The gate is oiled.')), his(21, 10, said(21, 12, 'Larch or oak?', { kind: 'ask', from: 'ask', ask: 'Larch or oak?', askId: 'wood', options: ['Larch', 'Oak'] }))], { state: 'needs', needsAt: at(12), ask: 'Larch or oak?', askId: 'wood', options: [{ id: 'a', label: 'Larch' }, { id: 'b', label: 'Oak' }] }),
  // Not one of them: read by his press too (its mark on the message, the act on the reply), unread, unread for it was filed last, and on a card he closed.
  card(11, [his(22, 1, { ...slot(2, 'The gate is oiled.'), readAt: at(3) }), next(23, 10)]),
  card(12, [his(24, 1, { ...slot(2, 'The gate is oiled.'), ...said(24, 2, 'The gate is oiled.', { acted: { at: at(3), how: 'ack', by: 'human' } }) }), next(25, 10)]),
  card(13, [next(26, 1), his(27, 10, slot(11, 'The gate is oiled.'))]),
  card(14, [his(28, 1, slot(2, 'The gate is oiled.', { filedAt: at(30) })), next(29, 10)]),
  card(15, [his(30, 1, slot(2, 'The gate is oiled.')), next(31, 10)], { closed: { how: 'acked', at: at(50), by: 'human' } }),
  // An unread reply whose old mark alone the rule reads: unread it stays.
  card(16, [his(32, 1, { ...slot(2, 'The gate is oiled.'), ...said(32, 2, 'The gate is oiled.') }), next(33, 10)]),
]
/** What each marked card holds after it, and nothing else of any card moves. */
const readAt = (id: number, min: number) => (t: Raw) => { t.messages.find((m: Raw) => m.id === tm(id)).readAt = at(min) }
const WANT: Record<number, [string, (t: Raw) => void]> = {
  1: [tm(1), readAt(1, 10)], 2: [tm(3), readAt(3, 10)], 3: ['opener', (t) => { t.entriesRead = { opener: at(1) } }], 4: ['description', (t) => { t.entriesRead = { description: at(4) } }],
  5: [tm(7), readAt(7, 10)], 6: [tm(9), readAt(9, 10)], 7: [tm(11), readAt(11, 20)], 8: [tm(14), readAt(14, 20)], 9: [tm(17), readAt(17, 20)], 10: [tm(20), readAt(20, 10)],
}
const stored = async (n = N): Promise<Raw[]> => JSON.parse(JSON.stringify((await storedThreads(n)).stored)).threads
const all = (t: OrgThread) => [status5Of(t as unknown as Status5Thread, Date.now()), seesOf(t, Date.now()), t.closed, t.snoozed]
const seen = async () => { const { threads } = await readThreads(N); return Object.fromEntries(threads.map((t) => [t.id, all(t)])) }
const seenWithout = async () => { const { threads } = await readThreads(N); return withoutTimeRule(() => Object.fromEntries(threads.map((t) => [t.id, all(t)]))) }
/** The page's own word for the words `key` of `t`. */
const word = (t: OrgThread, key: string) => {
  const m = t.messages.find((x) => x.id === key), p = key === 'opener' ? t.opener! : key === 'description' ? { text: t.reply, at: t.replyAt } : m!.answer!
  const { status, replied, passed, acks } = eachOf({ ...t, status5: status5Of(t as unknown as Status5Thread, Date.now()) } as never, { messages: m ? [m] : [] } as never, { text: p.text, at: p.at } as never)
  return { status, replied, passed, acks: acks.length }
}
const readOne = (t: unknown, node = N) => normalizeThreads({ version: 1, taskId: node, threads: [structuredClone(t)] } as never, node).threads[0]!
const one = (t: Raw) => { const kept = JSON.parse(JSON.stringify(t)) as Raw; return { kept, x: inShape(kept, (y) => readOne(y), Date.parse(at(90)), [step], { named: new Set() }) } }

afterAll(async () => { closeThreadsDb(); _resetThreadsBackendForTesting(undefined); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

describe.each([['the JSON files', false], ['the Threads database', true]] as const)('on %s', (_name, onDb) => {
  beforeEach(async () => {
    closeThreadsDb()
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
    const dir = path.join(WALNUT_HOME, 'org', 'threads')
    await fsp.mkdir(dir, { recursive: true })
    _resetThreadsBackendForTesting(onDb)
    for (const n of [N, AWAY]) await fsp.writeFile(path.join(dir, `${n}.json`), JSON.stringify({ version: 1, taskId: n, threads: n === N ? cards() : [{ ...cards()[0], id: th(99) }] }))
    expect(await useThreadsDb()).toBe(onDb)
  })

  it('marks what only the time of a message of his read, with that time, and nothing else; made again it finds none; and it goes back', async () => {
    const was = await stored(), away = await stored(AWAY), before = await seen()
    const dry = await runOneShape({ dryRun: true, step, skip: [AWAY] })
    expect(await stored(), 'a dry run writes nothing').toEqual(was)
    expect([dry.steps, dry.not_adding_up.count, dry.before, dry.left_out]).toEqual([[step], 0, dry.after, { named: 1, tasks: 1, threads: 0 }])
    const of = (ns: number[]) => ns.map((n) => ({ node: N, thread: th(n), reply: WANT[n]![0] }))
    expect(dry.read_by_time).toEqual({ marked: 10, threads: 10, open: of([1, 3, 4, 5, 6, 7, 8, 9, 10]), closed: of([2]), left: [], beside: { record: 2, his_close: 1 } })
    expect(JSON.stringify(dry)).not.toMatch(/gate|soil|fence|larch|bed \d/i)
    // The failure this step is for: without it, every one of these is unread once the rule is gone.
    const gone = await seenWithout()
    expect(Object.keys(before).filter((id) => JSON.stringify(gone[id]) !== JSON.stringify(before[id]))).toEqual(Object.keys(WANT).map((n) => th(Number(n))))

    const wrote = await runOneShape({ dryRunAt: dry.at, step })
    expect([wrote.read_by_time, wrote.left_out]).toEqual([dry.read_by_time, dry.left_out])
    const want = structuredClone(was)
    for (const [n, [, f]] of Object.entries(WANT)) f(want.find((t) => t.id === th(Number(n)))!)
    expect(await stored()).toEqual(want)
    expect([await stored(AWAY), await seen(), await seenWithout()]).toEqual([away, before, before])

    expect((await runOneShape({ dryRun: true, step, skip: [AWAY] })).read_by_time).toEqual({ marked: 0, threads: 0, open: [], closed: [], left: [], beside: { record: 2, his_close: 1 } })
    const back = await takeOneShapeBack('all', { step, written: wrote.at, dryRun: true })
    await takeOneShapeBack('all', { step, written: wrote.at, dryRunAt: back.at })
    expect(await stored()).toEqual(was)
  })

  it('leaves out a card it is told to, and is never made without its name', async () => {
    const dry = await runOneShape({ dryRun: true, step, skip: [AWAY, th(1)] })
    expect([dry.read_by_time!.marked, dry.left_out]).toEqual([9, { named: 2, tasks: 1, threads: 1 }])
    expect((await runOneShape({ dryRun: true })).steps).not.toContain(step)
  })
})

it('the page says the same word of each as before, with the rule and without it: never as an act of his', () => {
  for (const [n, [key]] of Object.entries(WANT)) {
    const { kept, x } = one(cards()[Number(n) - 1]!), was = word(readOne(kept), key)
    // A summary he has read is drawn with no status.
    expect(was, n).toMatchObject({ status: key === 'description' ? undefined : 'acknowledged', acks: 0 })
    expect(was.replied, n).toBeUndefined()
    expect([word(readOne(x.made), key), withoutTimeRule(() => word(readOne(x.made), key))], n).toEqual([was, was])
  }
})

it('an old mark on the card keeps saying what it said of the other answers, though a receipt beside it ends it', () => {
  const { kept, x } = one(card(1, [his(1, 1, slot(2, 'The gate is oiled.', { filedAt: at(4) })), his(2, 5, slot(6, 'The rake is back.')), next(3, 6.01), next(4, 20)], { known: { through: tm(1), at: at(5), by: 'agent' } }))
  expect([x.faults, x.byTime!.left]).toEqual([[], undefined])
  expect(withoutTimeRule(() => all(readOne(x.made)))).toEqual(all(readOne(kept)))
  expect(x.byTime!.marked).toContain(tm(2))
})

it('a card where a mark would change something else stays as it is, and is named with why', () => {
  // The reader is one for which the mark on this answer brings a question back, as a rule not known to the step could.
  const kept = JSON.parse(JSON.stringify(cards()[0])) as Raw
  const odd = (y: unknown) => { const t = readOne(y); if (t.messages[0]!.readAt) delete (t.messages[1] as Raw).replies[0].acted; return t }
  const x = inShape(kept, odd, Date.parse(at(90)), [step], { named: new Set() })
  expect([x.changes, x.made, x.byTime]).toEqual([false, kept, { made: kept, marked: [], left: 'would_change', beside: { record: 0, his_close: 0 } }])
  // A mark no reader takes: with the rule gone he would see it unread all the same.
  const deaf = (y: unknown) => { const t = readOne(y); delete (t.messages[0] as Raw).readAt; return t }
  expect(inShape(kept, deaf, Date.parse(at(90)), [step], { named: new Set() }).byTime).toMatchObject({ marked: [], left: 'still_guessed' })
})

it('a reading kept with the rule on never answers with it off, nor the other way, in one read or across reads', () => {
  const t = readOne(cards()[0]), s = readOne(cards()[3])
  markThreadsReadOnly([t, s])
  const known = () => [exchangesOf(t)[0]!.known, !summaryUnread(s), status5Of(t as unknown as Status5Thread, Date.now()).unrecorded]
  const on = [true, true, { [tm(1)]: 'acknowledged' }], off = [false, false, { [tm(1)]: 'read' }]
  expect([known(), withoutTimeRule(known), known(), withoutTimeRule(known)]).toEqual([on, off, on, off])
  inOneRead(() => expect([known(), withoutTimeRule(known), known()]).toEqual([on, off, on]))
  expect(() => withoutTimeRule(() => { throw new Error('stop') })).toThrow('stop')
  expect(known()).toEqual(on)
})

it('made-up threads: with the mark he sees the same with the rule, after the next write, and without the rule', async () => {
  const random = seeded(29), read = (t: unknown) => readOne(t, 'orchard')
  const see = (t: OrgThread) => JSON.stringify([seesOf(t, MADE_UP_NOW), status5Of(t as unknown as Status5Thread, MADE_UP_NOW), t.closed, t.snoozed])
  const left: Record<string, number> = {}, kinds: Record<string, number> = {}
  let marked = 0, closed = 0
  for (let i = 0; i < 600; i++) {
    if (i % 25 === 0) await new Promise((r) => setImmediate(r))
    const kept: Raw = JSON.parse(JSON.stringify(madeUpThread(random, i, i % 2 === 0)))
    // His last word long after all of it on some, so the rule has something to read; and answers filed late, merged in, or put aside.
    if (kept.messages.length && random() < 0.6) kept.messages.push({ id: 'tm-0000000000ff', at: new Date(MADE_UP_NOW - 90_000).toISOString(), text: 'And the hedge?' })
    for (const m of kept.messages) if (m.answer && random() < 0.15) Object.assign(...(random() < 0.5 ? [m.answer, { filedAt: new Date(MADE_UP_NOW - 60_000 * Math.ceil(random() * 100)).toISOString() }] : [m, { mergedFrom: th(5), mergedAt: new Date(MADE_UP_NOW - 60_000 * Math.ceil(random() * 100)).toISOString() }]) as [object, object])
    if (random() < 0.1) kept.snoozed = { until: new Date(MADE_UP_NOW + 3_600_000).toISOString(), at: new Date(MADE_UP_NOW - 30_000).toISOString(), by: random() < 0.5 ? 'human' : 'agent' }
    const x = inShape(kept, read, MADE_UP_NOW, [step], { named: new Set() }), was = read(kept), is = read(x.made), b = x.byTime!
    expect(x.faults, String(i)).toEqual([])
    expect([see(is), countThread(x.made, is, MADE_UP_NOW)], String(i)).toEqual([see(was), countThread(kept, was, MADE_UP_NOW)])
    if (b.left) { left[b.left] = (left[b.left] ?? 0) + 1; expect(x.made, String(i)).toBe(kept); continue }
    expect(outlastsNextWrite(was, is, MADE_UP_NOW), String(i)).toBe(true)
    expect(withoutTimeRule(() => see(is)), String(i)).toBe(see(was))
    expect(withoutTimeRule(() => see(afterNextWrite(is, MADE_UP_NOW))), String(i)).toBe(see(afterNextWrite(is, MADE_UP_NOW)))
    expect(inShape(x.made, read, MADE_UP_NOW, [step], { named: new Set() }).byTime!.marked, String(i)).toEqual([])
    marked += b.marked.length; if (kept.closed) closed += b.marked.length
    for (const k of b.marked) { const kind = k.startsWith('tm-') ? 'answer' : k; kinds[kind] = (kinds[kind] ?? 0) + 1 }
  }
  expect([marked > 150, closed > 5, (kinds.answer ?? 0) > 30, (kinds.opener ?? 0) > 30, (kinds.description ?? 0) > 30], JSON.stringify({ marked, closed, kinds, left })).toEqual([true, true, true, true, true])
  expect(left).toEqual({})
})
