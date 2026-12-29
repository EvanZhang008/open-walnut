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
import { runOneShape, takeOneShapeBack } from '../../../src/core/org/thread-one-shape-run.js'
import { TRIES } from '../../../src/core/org/thread-read-by-time.js'
import { inShape } from '../../../src/core/org/thread-one-shape-steps.js'
import { status5Of, type Status5Thread } from '../../../src/core/org/thread-status5.js'
import { seesOf } from '../../../src/core/org/thread-step-check.js'
import { markThreadsReadOnly } from '../../../src/core/org/thread-kept.js'
import { exchangesOf, inOneRead, summaryUnread, withoutTimeRule } from '../../../src/core/org/thread-view.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting, useThreadsDb } from '../../../src/core/org/threads-backend.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'
import { readThreads, storedThreads } from '../../../src/core/org/threads-store.js'
import { eachOf } from '../../../web/src/components/org/request-each.js'
import { at, card, cards, his, next, readOne, slot, step, th, tm, type Raw } from '../../helpers/read-by-time.js'

const N = 'bed-a', AWAY = 'bed-b'
/** What each marked card holds after it, and nothing else of any card moves. */
const readAt = (id: number, min: number) => (t: Raw) => { t.messages.find((m: Raw) => m.id === tm(id)).readAt = at(min) }
const WANT: Record<number, [string, (t: Raw) => void]> = {
  1: [tm(1), readAt(1, 10)], 2: [tm(3), readAt(3, 10)], 3: ['opener', (t) => { t.entriesRead = { opener: at(1) } }], 4: ['description', (t) => { t.entriesRead = { description: at(4) } }],
  5: [tm(7), readAt(7, 10)], 6: [tm(9), readAt(9, 10)], 7: [tm(11), readAt(11, 20)], 8: [tm(14), readAt(14, 20)], 9: [tm(17), readAt(17, 20)], 10: [tm(20), readAt(20, 10)],
  12: [tm(24), readAt(24, 10)], 15: [tm(30), readAt(30, 10)], 16: [`${tm(34)} description`, (t) => { readAt(34, 10)(t); t.entriesRead = { description: at(4) } }], 20: [tm(40), readAt(40, 10)],
  21: [tm(42), readAt(42, 10)], 22: [`${tm(44)} description`, (t) => { readAt(44, 10)(t); t.entriesRead = { ...t.entriesRead, description: at(4) } }],
  23: [tm(46), readAt(46, 10)], 24: [`${tm(48)} description`, (t) => { readAt(48, 10)(t); t.entriesRead = { description: at(4) } }], 25: [tm(50), readAt(50, 10)],
}
/** The closed ones among them: by the agent, by him, and for him by a reaction of his elsewhere. */
const CLOSED = [2, 15, 16]
const LEFT_OUT = { left: [], receipts: [], unread_by_record: [[17, 32], [18, 36], [19, 38]].map(([n, m]) => ({ node: N, thread: th(n!), reply: tm(m!) })) }
const NEXT_FILES = [{ node: N, thread: th(20), reply: tm(40) }]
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
    const of = (closed: boolean) => Object.keys(WANT).map(Number).filter((n) => CLOSED.includes(n) === closed).flatMap((n) => WANT[n]![0].split(' ').map((reply) => ({ node: N, thread: th(n), reply })))
    expect(dry.read_by_time).toEqual({ marked: 22, threads: 19, open: of(false), closed: of(true), ...LEFT_OUT, next_write_files: NEXT_FILES })
    expect(JSON.stringify(dry)).not.toMatch(/gate|soil|fence|larch|bed \d/i)
    // The failure this step is for: without it, every one of these is unread once the rule is gone. One he closed would be so when it opens again.
    const gone = await seenWithout()
    expect(Object.keys(before).filter((id) => JSON.stringify(gone[id]) !== JSON.stringify(before[id]))).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 20, 21, 22, 24, 25].map(th))

    const wrote = await runOneShape({ dryRunAt: dry.at, step })
    expect([wrote.read_by_time, wrote.left_out]).toEqual([dry.read_by_time, dry.left_out])
    const want = structuredClone(was)
    for (const [n, [, f]] of Object.entries(WANT)) f(want.find((t) => t.id === th(Number(n)))!)
    expect(await stored()).toEqual(want)
    expect([await stored(AWAY), await seen(), await seenWithout()]).toEqual([away, before, before])

    expect((await runOneShape({ dryRun: true, step, skip: [AWAY] })).read_by_time).toEqual({ marked: 0, threads: 0, open: [], closed: [], ...LEFT_OUT, next_write_files: [] })
    const back = await takeOneShapeBack('all', { step, written: wrote.at, dryRun: true })
    await takeOneShapeBack('all', { step, written: wrote.at, dryRunAt: back.at })
    expect(await stored()).toEqual(was)
  })

  it('leaves out a card it is told to, and is never made without its name', async () => {
    const dry = await runOneShape({ dryRun: true, step, skip: [AWAY, th(1)] })
    expect([dry.read_by_time!.marked, dry.left_out]).toEqual([21, { named: 2, tasks: 1, threads: 1 }])
    expect((await runOneShape({ dryRun: true })).steps).not.toContain(step)
  })
})

it('the page says the same word of each as before, with the rule and without it: never as an act of his', () => {
  for (const [n, [keys]] of Object.entries(WANT)) for (const key of keys.split(' ')) {
    // A card he closed says nothing of these; and words a reply says are that reply's to tell, or the first box's that says them.
    if ([12, 15, 16, 21, 23, 25].includes(Number(n))) continue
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
  expect([x.byTime!.marked, x.byTime!.receipts, x.made.messages.slice(0, 2).map((m: Raw) => m.readAt)]).toEqual([[tm(2)], [tm(1)], [at(5), at(20)]])
})

it('a card where a mark would change something else stays as it is, and is named with why', () => {
  // The reader is one for which the mark on this answer brings a question back, as a rule not known to the step could.
  const kept = JSON.parse(JSON.stringify(cards()[0])) as Raw
  const odd = (y: unknown) => { const t = readOne(y); if (t.messages[0]!.readAt) delete (t.messages[1] as Raw).replies[0].acted; return t }
  const x = inShape(kept, odd, Date.parse(at(90)), [step], { named: new Set() })
  expect([x.changes, x.made, x.byTime]).toEqual([false, kept, { made: kept, marked: [], left: 'would_change', unread_by_record: [], receipts: [], next_write_files: [] }])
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

it('a card whose marks do not hold all at once is tried mark by mark, and one with too many of them stays as it is and is named', () => {
  // As a rule not known to the step could: the mark on the first answer brings a question back once the card has another mark beside it.
  const many = (n: number) => JSON.parse(JSON.stringify(card(1, [...Array.from({ length: n }, (_, i) => his(i + 1, i * 3, slot(i * 3 + 1, `Bed ${i} is raked.`))), next(60, n * 3 + 5)]))) as Raw
  let reads = 0
  const odd = (y: unknown) => { reads++; const t = readOne(y), of = t.messages.filter((m) => m.readAt).length; if (of > 1) delete (t.messages.at(-1) as Raw).replies[0].acted; return t }
  const run = (n: number) => { reads = 0; const kept = many(n), b = inShape(kept, odd, Date.parse(at(90)), [step], { named: new Set() }).byTime!; return [b.made === kept, b.marked, b.left, reads < 3 * TRIES] }
  expect([run(TRIES), run(TRIES + 1)]).toEqual([[true, [], 'would_change', true], [true, [], 'too_many', true]])
})
