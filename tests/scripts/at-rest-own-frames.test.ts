/**
 * How at-rest-main-thread.spec.ts reads a small change in Chromium: its main-thread cost over the
 * frames the page draws anyway, in three rounds, the middle one the reading, and a round over the
 * limit let through only where a full collection ran in it (tests/e2e/browser/page-own-frames.ts).
 * Held to windows recorded on 2026-12-18 (fixtures/at-rest-own-frames.json):
 *
 *   traced   50 pages of five builds that ten rounds could not tell apart (trunk and four commits
 *            of one series): one 5 s window at rest and one of one column's change each, which is
 *            one round of the spec.
 *   pages    8 pages, three windows at rest, one column's change and four columns', with the
 *            page's endless animations running and with them stopped by a style.
 *   checked  the spec itself, run with each change read once: 8 pages as it stood, 2 with 40 ms
 *            planted in each change, 4 with the animations stopped, 2 of those with a change that
 *            also restyles.
 *   rounds   the spec run in three rounds a page: 6 pages, and 2 with 40 ms planted in each change.
 *            And run once it told the changes that ran and counted V8's full collections: 12 pages
 *            in two runs (counted); 2 each with a fixed amount of computation in every four-column
 *            change (work4), once in the 150 one-column changes (burst) and in every change (work),
 *            and 2 with 40 ms spun by the wall clock in every change (spun), each of these with one
 *            window more in which the test forced a full collection; and 4 WebKit pages (webkit).
 *
 * The windows recorded before the page told do not say how many times their change ran: each is
 * read as one change every 100 ms.
 * The traced pages' windows hold their full collections, counted from the saved traces (the MajorGC
 * events between the window's marks): none in the 100 windows, beside 23 minor ones. The other
 * windows hold no count and are read as no collection.
 *
 * The reading before was the difference of the two windows' shares of a core. On a page that draws
 * all the time it moved with how many frames each window got through: 0 to 10.9 ms on the traced
 * pages under a limit of 10, so a build passed or failed by the machine's doing.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { changeCost, countBetweenMarks, judgeRounds, middle, TRACED, type ChangeCost, type WindowRead } from '../e2e/browser/page-own-frames'

interface Windows { rest: WindowRead[]; one: WindowRead; four: WindowRead }
interface ThreeRounds { everyExperiment: boolean; refMs: number; rounds: Windows[]; forced?: WindowRead }
type Planted = 'asItStands' | 'planted' | 'counted' | 'work4' | 'burst' | 'work' | 'spun' | 'webkit'
interface Recorded {
  traced: Array<{ build: string; test: number; rest: WindowRead; change: WindowRead }>
  pages: Array<{ page: number; running: Windows; stilled: Windows }>
  checked: { asItStood: Windows[]; planted: Windows[]; stilled: Windows[]; stilledRestyling: Windows[] }
  rounds: Record<Planted, ThreeRounds[]>
}
const { traced, pages, checked, rounds } = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'fixtures/at-rest-own-frames.json'), 'utf8')) as Recorded

/** The spec's limits (its BUDGET), on a machine at its reference speed. */
const LIMIT = { one: 10, four: 40, collectionWindow: 400 }
const r1 = (n: number) => Math.round(n * 10) / 10
const least = (v: number[]) => Math.min(...v)
const most = (v: number[]) => Math.max(...v)
const span = (v: number[]) => [least(v), most(v)]
/** The same window as if every frame had been restyled in: what taking every frame off would read. */
const everyFrameOff = (w: WindowRead): WindowRead => ({ ...w, recalcs: w.frames })
/** Every three of `v`. */
function threes<T>(v: T[]): Array<[T, T, T]> {
  const out: Array<[T, T, T]> = []
  for (let i = 0; i < v.length; i++) for (let j = i + 1; j < v.length; j++) for (let k = j + 1; k < v.length; k++) out.push([v[i]!, v[j]!, v[k]!])
  return out
}
const BUILDS = ['trunk', 'c1', 'c2', 'c3', 'tip']
type Round = { rest: WindowRead; change: WindowRead }
const round = (t: Round) => changeCost(t.change, [t.rest])
const trunk = traced.filter((t) => t.build === 'trunk')
/** `ms` of main thread more in a window, and whether V8 ran a full collection in it. */
const withWork = (w: WindowRead, ms: number, collections = 0): WindowRead => ({ ...w, cpuMs: w.cpuMs + ms, collections })
/** The spec's scale: how much slower than its reference this page's machine drew (Chromium: 610 ms). */
const scale = (p: ThreeRounds) => Math.max(1, p.refMs / 610)

describe('one round: a change read over the frames the page draws anyway', () => {
  it('reads the 50 traced pages within 1.1 to 7.7 ms, none over the limit, where the difference of the shares read 0 on five and over the limit on two', () => {
    const read = traced.map(round)
    expect(traced).toHaveLength(50)
    expect(span(read.map((r) => r.plainMs))).toEqual([0, 10.9])
    expect(read.filter((r) => r.plainMs === 0)).toHaveLength(5)
    expect(read.filter((r) => r.plainMs >= LIMIT.one)).toHaveLength(2)

    expect(read.every((r) => r.frameMs != null), 'the frames are taken off on every one: these pages draw all the time').toBe(true)
    expect(span(read.map((r) => r.ms))).toEqual([1.1, 7.7])
    expect(span(read.map((r) => r.frameMs!)), 'what a frame costs at rest, ms').toEqual([10.8, 14.3])
    // How many frames a second the windows got through: the machine's doing.
    const perSecond = traced.flatMap((t) => [t.rest, t.change]).map((w) => Math.round(w.frames! / (w.ms / 1000) * 10) / 10)
    expect(span(perSecond)).toEqual([13.9, 44])
  })

  it('reads trunk the same on its ten pages: 3.9 to 6.2 ms where the difference of the shares read 0 to 9.9', () => {
    const read = trunk.map(round)
    expect(read).toHaveLength(10)
    expect(span(read.map((r) => r.plainMs))).toEqual([0, 9.9])
    expect(span(read.map((r) => r.ms))).toEqual([3.9, 6.2])
  })

  it('still reads a cost that is added to each change', () => {
    // 12 ms of main thread more for each of the window's changes, and the frames it drew unchanged.
    for (const p of pages) {
      const before = changeCost(p.running.one, p.running.rest).ms
      const after = changeCost(withWork(p.running.one, 12 * (p.running.one.ms / 100)), p.running.rest).ms
      expect(after - before).toBeCloseTo(12, 1)
      expect(after).toBeGreaterThan(LIMIT.one)
    }
    // And one that shows as fewer frames for the same CPU (a thread that draws all it can gets through
    // fewer when each takes longer): twenty frames fewer read as twenty frames' price over the changes.
    for (const p of pages) {
      const before = changeCost(p.running.one, p.running.rest)
      const fewer = changeCost({ ...p.running.one, frames: p.running.one.frames! - 20 }, p.running.rest)
      expect(fewer.ms - before.ms).toBeCloseTo(20 * before.frameMs! / (p.running.one.ms / 100), 0)
    }
  })

  it('shares a window\'s cost among the changes that ran in it, not those that were due', () => {
    for (const t of trunk) {
      const due = t.change.ms / 100
      // The page says it ran every change that was due: the same reading.
      expect(changeCost({ ...t.change, changes: due }, [t.rest]).ms).toBe(round(t).ms)
      // A busy page ran 40 of them, each at a real 10 ms more: read by those due it would pass.
      const busy = withWork(t.change, 10 * 40)
      const byThoseDue = changeCost(busy, [t.rest]).ms
      const byThoseRun = changeCost({ ...busy, changes: 40 }, [t.rest]).ms
      expect(byThoseDue - round(t).ms).toBeCloseTo(10 * 40 / due, 0)
      expect(byThoseRun).toBeGreaterThan(byThoseDue)
      expect(byThoseRun).toBeGreaterThan(LIMIT.one)
    }
    expect(() => changeCost({ ...trunk[0]!.change, changes: 0 }, [trunk[0]!.rest])).toThrow(/ran 0 times/)
  })

  it('tells the full collections of the change window, none where they were not counted', () => {
    // No traced window held one: what these 50 pages read, up to 7.7 ms, is a page with no full collection in it.
    expect(traced.every((t) => t.rest.collections === 0 && t.change.collections === 0)).toBe(true)
    expect(round(trunk[0]!).collections).toBe(0)
    expect(changeCost(pages[0]!.running.one, pages[0]!.running.rest).collections).toBe(0)
    expect(changeCost({ ...trunk[0]!.change, collections: 2 }, [trunk[0]!.rest]).collections).toBe(2)
  })
})

describe('windows recorded before the spec read in rounds: three at rest, each change once', () => {
  it('are priced by the cheapest frame among the three: one change 1.3 to 4.3 ms and four 4.4 to 7.3, where the difference of the shares read 2.4 to 14.2 and 4.7 to 16', () => {
    const one = pages.map((p) => changeCost(p.running.one, p.running.rest))
    const four = pages.map((p) => changeCost(p.running.four, p.running.rest))
    expect(one.map((r) => r.ms)).toEqual([4.3, 3.4, 2.6, 1.9, 3.6, 2, 2.6, 1.3])
    expect(four.map((r) => r.ms)).toEqual([6.3, 7.3, 6.2, 4.4, 6.2, 4.6, 6.8, 5.4])
    expect(one.map((r) => r.plainMs)).toEqual([14.2, 4, 5.7, 3.3, 3.8, 3.8, 2.4, 6.1])
    expect(four.map((r) => r.plainMs)).toEqual([16, 5.6, 8.2, 4.7, 5.6, 6.7, 9.1, 6.4])
  })

  it('read 9.2 ms on one page of eight whose window held other work, 1.8 to 4 on the rest: a change read once sits at the limit by chance', () => {
    expect(checked.asItStood.map((p) => changeCost(p.one, p.rest).ms)).toEqual([2.6, 9.2, 1.8, 3, 4, 2, 3.7, 2.7])
    expect(checked.asItStood.map((p) => changeCost(p.four, p.rest).ms)).toEqual([5.4, 7.5, 2, 6.1, 8.2, 4.7, 5.7, 5.7])
  })

  it('read 40 ms planted in each change, one test at a time, as 40.6 and 42.4', () => {
    expect(checked.planted.map((p) => changeCost(p.one, p.rest).ms)).toEqual([40.6, 42.4])
    expect(checked.planted.map((p) => changeCost(p.four, p.rest).ms)).toEqual([42.9, 44.2])
  })
})

describe('three rounds, the middle one the reading', () => {
  it('is the middle of three, and the only one of one', () => {
    expect(middle([7.7, 1.1, 4])).toBe(4)
    expect(middle([4, 4, 9])).toBe(4)
    expect(middle([3.2])).toBe(3.2)
  })

  it('reads any three pages of a build within 2.1 to 6.2 ms, where the middle of their differences of the shares still reaches 10.6', () => {
    const all: number[] = [], plain: number[] = []
    for (const build of BUILDS) {
      const read = traced.filter((t) => t.build === build).map(round)
      expect(read, build).toHaveLength(10)
      for (const three of threes(read)) {
        all.push(middle(three.map((r) => r.ms)))
        plain.push(middle(three.map((r) => r.plainMs)))
        expect(judgeRounds(three, LIMIT.one, LIMIT.collectionWindow)).toEqual({ ms: middle(three.map((r) => r.ms)), failed: [], excused: [] })
      }
    }
    expect(all).toHaveLength(600)
    expect(span(all)).toEqual([2.1, 6.2])
    expect(span(plain)).toEqual([0, 10.6])
    // Trunk alone: 4.1 to 6, where a single round read 3.9 to 6.2.
    expect(span(threes(trunk.map(round)).map((three) => middle(three.map((r) => r.ms))))).toEqual([4.1, 6])
  })

  it('is over the limit when every round costs 8 ms a change more, also with a collection in one round\'s rest window', () => {
    // A full collection as Chrome's trace showed it: tasks of 37, 218 and 103 ms within two seconds.
    for (const three of threes(trunk)) {
      const slower = three.map((t) => ({ rest: t.rest, change: withWork(t.change, 8 * (t.change.ms / 100)) }))
      expect(middle(slower.map((t) => round(t).ms))).toBeGreaterThan(LIMIT.one)
      for (let i = 0; i < 3; i++) {
        // The round whose rest window holds the collection pays more for a frame, and reads lower.
        const read = slower.map((t, k) => round(k === i ? { rest: withWork(t.rest, 358), change: t.change } : t))
        expect(read[i]!.ms).toBeLessThan(round(slower[i]!).ms - 2) // wall-clock-ok: a thread's CPU ms out of a recorded fixture, no clock runs in this test
        const verdict = judgeRounds(read, LIMIT.one, LIMIT.collectionWindow)
        expect(verdict.ms).toBeGreaterThan(LIMIT.one)
        expect(verdict.failed).not.toEqual([])
      }
    }
  })
})

describe('a round over its limit', () => {
  // The longest collection traced: 386 ms of tasks. Its change window read alone: up to 7.7 ms a change more.
  const COLLECTION_MS = 386
  const one = (three: Round[], i: number, ms: number, collections: number): ChangeCost[] => three.map((t, k) => (k === i ? changeCost(withWork(t.change, ms, collections), [t.rest]) : round(t)))

  it('is let through where a full collection ran in it, and the reading is the middle of the three', () => {
    for (const three of threes(trunk)) for (let i = 0; i < 3; i++) {
      const read = one(three, i, COLLECTION_MS, 1)
      expect(read[i]!.ms - round(three[i]!).ms).toBeGreaterThan(7.5)
      expect(read[i]!.ms).toBeGreaterThan(LIMIT.one)
      const verdict = judgeRounds(read, LIMIT.one, LIMIT.collectionWindow)
      expect(verdict.failed).toEqual([])
      expect(verdict.excused).toEqual([`round ${i + 1} reads ${read[i]!.ms} ms with 1 full collection in its window`])
      // The middle is one of the other two rounds: never more than the larger of them.
      expect(verdict.ms).toBeLessThanOrEqual(most(read.filter((_, k) => k !== i).map((r) => r.ms))) // wall-clock-ok: a thread's CPU ms out of a recorded fixture, no clock runs in this test
    }
    // The highest round traced, 7.7 ms, with the longest collection in it, is still let through.
    const dearest = traced.reduce((a, t) => (round(t).ms > round(a).ms ? t : a))
    expect(changeCost(withWork(dearest.change, COLLECTION_MS, 1), [dearest.rest]).ms).toBeLessThan(LIMIT.one + LIMIT.collectionWindow / 50) // wall-clock-ok: a thread's CPU ms out of a recorded fixture, no clock runs in this test
  })

  it('fails where no collection ran in it: the same work, unnamed', () => {
    for (const three of threes(trunk)) for (let i = 0; i < 3; i++) {
      const read = one(three, i, COLLECTION_MS, 0)
      expect(judgeRounds(read, LIMIT.one, LIMIT.collectionWindow).failed).toEqual([`round ${i + 1} reads ${read[i]!.ms} ms with no full collection in its window`])
    }
  })

  it('fails on a task of 600 ms once in 150 changes, whatever the page reads without it', () => {
    for (const build of BUILDS) for (const three of threes(traced.filter((t) => t.build === build))) for (let i = 0; i < 3; i++) {
      const read = one(three, i, 600, 0)
      expect(read[i]!.ms - round(three[i]!).ms).toBeGreaterThan(11.5)
      const verdict = judgeRounds(read, LIMIT.one, LIMIT.collectionWindow)
      expect(verdict.ms, 'the middle round is one without it').toBeLessThan(LIMIT.one) // wall-clock-ok: a thread's CPU ms out of a recorded fixture, no clock runs in this test
      expect(verdict.failed).toHaveLength(1)
    }
  })

  it('fails where it holds more than a collection accounts for', () => {
    const three = trunk.slice(0, 3)
    const read = one(three, 0, COLLECTION_MS + 500, 1)
    const line = LIMIT.one + LIMIT.collectionWindow / read[0]!.changes
    expect(read[0]!.ms).toBeGreaterThan(line)
    expect(judgeRounds(read, LIMIT.one, LIMIT.collectionWindow).failed).toEqual([`round 1 reads ${read[0]!.ms} ms, more than a full collection in its window accounts for (${r1(line)})`])
  })

  it('lets a collection through by what it costs its window, shared among the changes that ran', () => {
    const told = (changes: number, ms: number, collections = 1): ChangeCost => ({ ms, plainMs: ms, frameMs: null, collections, changes })
    const failed = (changes: number, ms: number, collections = 1) => judgeRounds([told(changes, 3, 0), told(changes, ms, collections), told(changes, 3, 0)], LIMIT.one, LIMIT.collectionWindow).failed
    // All 50 ran: 8 ms a change over the limit, and no more.
    expect(failed(50, 17.9)).toEqual([])
    expect(failed(50, 18)).toEqual(['round 2 reads 18 ms, more than a full collection in its window accounts for (18)'])
    // A starved page ran 26: the longest collection traced, 386 ms, is 14.8 ms for each of them.
    expect(failed(26, r1(3 + 386 / 26))).toEqual([])
    expect(failed(26, 25.4)).toEqual(['round 2 reads 25.4 ms, more than a full collection in its window accounts for (25.4)'])
    // Never without a collection in the window, however few ran.
    expect(failed(26, 10, 0)).toEqual(['round 2 reads 10 ms with no full collection in its window'])
  })

  it('fails in two rounds of three, collection or not', () => {
    for (const three of threes(trunk)) {
      const read = three.map((t, k) => (k === 0 ? round(t) : changeCost(withWork(t.change, COLLECTION_MS, 1), [t.rest])))
      const verdict = judgeRounds(read, LIMIT.one, LIMIT.collectionWindow)
      expect(verdict.ms).toBeGreaterThan(LIMIT.one)
      expect(verdict.failed[0]).toMatch(/^the middle round reads [\d.]+ ms, at or over the limit of 10$/)
    }
  })

  it('fails the one round of a page read once (WebKit)', () => {
    const read = [changeCost({ ms: 5_000, cpuMs: 1_500 }, [{ ms: 3_000, cpuMs: 600 }])]
    expect(read[0]!.ms).toBe(10)
    expect(judgeRounds(read, LIMIT.one, LIMIT.collectionWindow).failed).toEqual(['the middle round reads 10 ms, at or over the limit of 10', 'round 1 reads 10 ms with no full collection in its window'])
    expect(judgeRounds([changeCost({ ms: 5_000, cpuMs: 1_490 }, [{ ms: 3_000, cpuMs: 600 }])], LIMIT.one, LIMIT.collectionWindow).failed).toEqual([])
  })
})

describe('the spec as a browser ran it in three rounds (before it counted changes and collections)', () => {
  const read = (p: ThreeRounds) => p.rounds.map((r) => ({ one: changeCost(r.one, r.rest), four: changeCost(r.four, r.rest) }))

  it('reads six pages 1.4 to 2.5 ms for one change and 4.4 to 6.3 for four, no round over its limit, where the difference of the shares read 0 to 8 and 0 to 11.9', () => {
    const got = rounds.asItStands.map(read)
    expect(got.map((p) => p.map((r) => r.one.ms))).toEqual([[1.4, 1.7, 0.8], [3, 2.2, 2.3], [1.3, 3, 1.7], [2.9, 2.5, 1.4], [2.3, 3.5, 2.3], [2.1, 2, 2.1]])
    expect(got.map((p) => p.map((r) => r.four.ms))).toEqual([[5.1, 4.4, 1.9], [5.7, 5.7, 5.2], [4.8, 6.2, 5.7], [5.3, 5, 4.2], [6.6, 6.3, 6.1], [5.3, 5.1, 5.4]])
    rounds.asItStands.forEach((p, i) => {
      expect(judgeRounds(got[i]!.map((r) => r.one), LIMIT.one * scale(p), LIMIT.collectionWindow * scale(p))).toEqual({ ms: [1.4, 2.3, 1.7, 2.5, 2.3, 2.1][i], failed: [], excused: [] })
      expect(judgeRounds(got[i]!.map((r) => r.four), LIMIT.four * scale(p), LIMIT.collectionWindow * scale(p))).toEqual({ ms: [4.4, 5.7, 5.7, 5, 6.3, 5.3][i], failed: [], excused: [] })
    })
    expect(got.every((p) => p.length === 3 && p.every((r) => r.one.frameMs != null && r.four.frameMs != null)), 'three rounds, the frames taken off in each').toBe(true)
    // What the spec read before, on the first round's windows, and the same arithmetic on every round.
    expect(got.map((p) => p[0]!.one.plainMs)).toEqual([8, 1.4, 1.8, 2.6, 1, 0])
    expect(span(got.flatMap((p) => p.map((r) => r.one.plainMs)))).toEqual([0, 8])
    expect(span(got.flatMap((p) => p.map((r) => r.four.plainMs)))).toEqual([0, 11.9])
    // The machine drew 11 to 29 frames a second in these windows.
    const perSecond = rounds.asItStands.flatMap((p) => p.rounds.flatMap((r) => [...r.rest, r.one, r.four])).map((w) => Math.round(w.frames! / (w.ms / 1000) * 10) / 10)
    expect(span(perSecond)).toEqual([11.3, 29.3])
  })

  it('reads a spin of 40 ms by the wall clock in each change, two tests at once, as about half: one change over its limit in every round, four columns under theirs in every round', () => {
    const got = rounds.planted.map(read)
    expect(got.map((p) => p.map((r) => r.one.ms))).toEqual([[22.4, 23.7, 20.7], [21.1, 20.8, 29.4]])
    expect(got.map((p) => p.map((r) => r.four.ms))).toEqual([[24.1, 34.6, 27], [34.4, 32.5, 28.4]])
    rounds.planted.forEach((p, i) => {
      const one = judgeRounds(got[i]!.map((r) => r.one), LIMIT.one * scale(p), LIMIT.collectionWindow * scale(p))
      expect(one.ms).toBeGreaterThan(LIMIT.one * scale(p))
      expect(one.failed).toHaveLength(4)
      // That plant did not show the four-column limit can be reached: it read 24.1 to 34.6 under 40.
      expect(judgeRounds(got[i]!.map((r) => r.four), LIMIT.four * scale(p), LIMIT.collectionWindow * scale(p)).failed).toEqual([])
    })
  })
})

describe('the spec as a browser ran it once it told the changes that ran and counted collections', () => {
  const read = (p: ThreeRounds, among: 'ran' | 'due' = 'ran') => p.rounds.map((r) => ({ one: changeCost(r.one, r.rest, among), four: changeCost(r.four, r.rest, among) }))
  const judged = (p: ThreeRounds) => {
    const got = read(p)
    return { one: judgeRounds(got.map((r) => r.one), LIMIT.one * scale(p), LIMIT.collectionWindow * scale(p)), four: judgeRounds(got.map((r) => r.four), LIMIT.four * scale(p), LIMIT.collectionWindow * scale(p)) }
  }
  const ms = (p: ThreeRounds, kind: 'one' | 'four', among: 'ran' | 'due' = 'ran') => read(p, among).map((r) => r[kind].ms)
  const ran = (p: ThreeRounds) => p.rounds.map((r) => [r.one.changes, r.four.changes])
  const passes = { failed: [], excused: [] }

  it('reads twelve pages 1.3 to 2.6 ms for one change and 3.9 to 6.3 for four, no round over its limit, 47 to 50 of the 50 changes run in every window', () => {
    const { counted } = rounds
    // Six pages of one run, then six of the tree as it stands.
    expect(counted.map((p) => ms(p, 'one'))).toEqual([
      [2.6, 3.2, 2.5], [2.3, 1.8, 2.5], [1, 2, 1.7], [2.1, 1.8, 1.8], [1.2, 2.6, 2.3], [0.8, 1.3, 4.9],
      [2.1, 2.6, 1.6], [1.4, 2.1, 2], [3.9, 1.6, 2.3], [2, 2, 1.7], [1.9, 2.1, 2.9], [2.1, 0, 3.2],
    ])
    expect(counted.map((p) => ms(p, 'four'))).toEqual([
      [4.8, 5.9, 5.8], [4.7, 4.3, 6.1], [4.8, 5.6, 4.6], [5, 5, 4.7], [4.8, 6.1, 5.7], [5, 3.9, 3.7],
      [7.8, 5.1, 6.3], [6, 5.5, 5.5], [5, 4.4, 5.8], [5, 5.3, 6.1], [5.9, 5.5, 6], [5.8, 1.2, 6.7],
    ])
    expect(counted.map((p) => judged(p).one.ms)).toEqual([2.6, 2.3, 1.7, 1.8, 2.3, 1.3, 2.1, 2, 2.3, 2, 2.1, 2.1])
    expect(counted.map((p) => judged(p).four.ms)).toEqual([5.8, 4.7, 4.8, 5, 5.7, 3.9, 6.3, 5.5, 5, 5.3, 5.9, 5.8])
    for (const p of counted) expect(judged(p)).toMatchObject({ one: passes, four: passes })
    expect(span(counted.flatMap((p) => ran(p).flat() as number[]))).toEqual([47, 50])
    // What the spec read before, on the first round's windows of the same pages.
    expect(counted.map((p) => read(p)[0]!.one.plainMs)).toEqual([0, 0.6, 5.5, 2, 0.3, 7.9, 2.1, 6.5, 5.1, 5.2, 1.8, 1.4])
    // Two full collections came by themselves, each in a one-column window: those rounds read 4.9 and 3.9, where
    // their pages' other rounds read 0.8 and 1.3, 1.6 and 2.3.
    expect(counted.flatMap((p) => p.rounds.flatMap((r) => [...r.rest, r.one, r.four])).filter((w) => w.collections).length).toBe(2)
    expect([counted[5]!.rounds[2]!.one.collections, counted[8]!.rounds[0]!.one.collections]).toEqual([1, 1])
  })

  it('fails on the four-column limit alone with a fixed amount of computation in every four-column change', () => {
    const [off, on] = rounds.work4
    // A loop sized for 45 ms of the page's thread. One page ran it as sized: every round over 40.
    expect(ms(off!, 'four')).toEqual([51.8, 52, 48.3])
    expect(judged(off!).four.failed).toEqual(['the middle round reads 51.8 ms, at or over the limit of 40', 'round 1 reads 51.8 ms with no full collection in its window', 'round 2 reads 52 ms with no full collection in its window', 'round 3 reads 48.3 ms with no full collection in its window'])
    // The other page's machine ran the loop faster than when it was sized (1.46 times as fast after the windows):
    // two rounds read under 40, and the third failed the page, over what the collection in it accounts for.
    expect(ms(on!, 'four')).toEqual([33.8, 34.1, 67.8])
    expect(judged(on!).four).toEqual({ ms: 34.1, failed: ['round 3 reads 67.8 ms, more than a full collection in its window accounts for (48.2)'], excused: [] })
    // One column's change, left as it is, passes on both.
    expect(rounds.work4.map((p) => ms(p, 'one'))).toEqual([[6.2, 1.8, 0], [0.9, 0.7, 3.5]])
    for (const p of rounds.work4) expect(judged(p).one).toMatchObject(passes)
  })

  it('fails on a task of 600 ms once in the 150 one-column changes, by the round it fell in, where the changes due would have let one page through', () => {
    const [off, on] = rounds.burst
    expect(judged(off!).one).toEqual({ ms: 3, failed: ['round 2 reads 17.9 ms with no full collection in its window'], excused: [] })
    expect(judged(on!).one).toEqual({ ms: 7.1, failed: ['round 2 reads 12.1 ms with no full collection in its window'], excused: [] })
    expect(rounds.burst.map((p) => ms(p, 'one'))).toEqual([[1.6, 17.9, 3], [2.7, 12.1, 7.1]])
    for (const p of rounds.burst) expect(judged(p).four).toMatchObject(passes)
    // These pages' thread waited 1.4 to 3.9 s of each 5 s window for a CPU: 26 to 49 of the 50 changes ran.
    expect(rounds.burst.map(ran)).toEqual([[[42, 45], [37, 49], [26, 35]], [[44, 42], [39, 46], [30, 43]]])
    // Shared among the 50 due, the round with the task reads 13.1 and 9.1: under the limit on one page.
    expect(rounds.burst.map((p) => ms(p, 'one', 'due'))).toEqual([[1.3, 13.1, 1.4], [2.4, 9.1, 4.2]])
  })

  it('reads what a planted cost took of the thread, as sized or not', () => {
    // 40 ms spun by the page's wall clock in every change, the thread waiting 5 to 130 ms a window for a CPU.
    expect(rounds.spun.map((p) => ms(p, 'one'))).toEqual([[40.9, 40, 37.9], [41, 41.3, 42.7]])
    expect(rounds.spun.map((p) => ms(p, 'four'))).toEqual([[45.1, 42.2, 48.2], [44.5, 42.5, 47.7]])
    for (const p of rounds.spun) expect([judged(p).one.failed.length, judged(p).four.failed.length]).toEqual([4, 4])
    // A loop sized for 40 ms in every change. In the first round all 50 changes ran and a plant took 34.9 to
    // 37.3 ms by the page's clock: the machine ran the loop faster than when it was sized.
    expect(rounds.work.map((p) => [ms(p, 'one')[0], ms(p, 'four')[0]])).toEqual([[34.7, 37.6], [33.3, 38.6]])
    // Later the same loop ran 2 to 20 times slower, 8 to 47 changes ran, and the reading is what each of them cost.
    expect(rounds.work.map(ran)).toEqual([[[50, 50], [47, 15], [42, 50]], [[50, 50], [47, 8], [8, 8]]])
    expect(rounds.work.map((p) => ms(p, 'four'))).toEqual([[37.6, 301.3, 38.9], [38.6, 676.3, 696.1]])
    expect(rounds.work.map((p) => ms(p, 'four', 'due'))).toEqual([[37.2, 70.9, 38.5], [38.1, 87.6, 83.8]])
  })

  it('counts a full collection the test forced, in the last window of every page it was forced on', () => {
    expect([...rounds.work4, ...rounds.burst, ...rounds.work, ...rounds.spun].map((p) => p.forced!.collections)).toEqual([2, 2, 2, 3, 2, 3, 3, 3])
  })

  it('judges every round of these pages as the run did, which allowed a collection 8 ms a change', () => {
    // The spec as it ran let a round with a collection through under the limit + 8 ms; it now does under the limit
    // + 400 ms over the changes that ran. No round of the run lies between the two lines.
    let overWithCollection = 0
    for (const p of [...rounds.counted, ...rounds.work4, ...rounds.burst, ...rounds.work, ...rounds.spun]) for (const r of read(p)) for (const [c, limit] of [[r.one, LIMIT.one], [r.four, LIMIT.four]] as const) {
      if (c.ms < limit * scale(p) || c.collections === 0) continue
      overWithCollection++
      expect(c.ms < (limit + 8) * scale(p)).toBe(c.ms < (limit + LIMIT.collectionWindow / c.changes) * scale(p)) // wall-clock-ok: a thread's CPU ms out of a recorded fixture, no clock runs in this test
    }
    expect(overWithCollection).toBe(2)
  })

  it('reads WebKit by the changes that were due, as it always was: 29 to 36.2 ms for four columns on four pages, where the changes that ran cost 32.5 to 39.4', () => {
    const due = rounds.webkit.map((p) => read(p, 'due')[0]!), byThoseRun = rounds.webkit.map((p) => read(p)[0]!)
    expect(rounds.webkit.map(ran)).toEqual([[[45, 45]], [[41, 39]], [[48, 46]], [[48, 47]]])
    expect(due.map((r) => [r.one.ms, r.four.ms])).toEqual([[2.9, 33.1], [3.2, 29], [2.3, 36.2], [1.8, 30.5]])
    expect(byThoseRun.map((r) => [r.one.ms, r.four.ms])).toEqual([[3.2, 37.2], [3.9, 37.3], [2.4, 39.4], [1.9, 32.5]])
    expect(due.every((r) => r.one.frameMs == null && r.four.frameMs == null), 'nothing is counted in WebKit').toBe(true)
    // Every page drew the reference faster (760 to 970 ms) than the 1,080 the limits were set at: their limits are as written.
    expect(rounds.webkit.map((p) => p.refMs)).toEqual([920, 970, 870, 760])
    expect(rounds.webkit.map((p) => Math.max(1, p.refMs / 1_080))).toEqual([1, 1, 1, 1])
  })
})

describe('a page that draws only when something changes', () => {
  const stilled = [...pages.map((p) => p.stilled), ...checked.stilled, ...checked.stilledRestyling]
  it('is read by the difference of the shares: a change makes frames of its own there, and taking them off would take its cost with them', () => {
    const one = stilled.map((p) => changeCost(p.one, p.rest))
    const four = stilled.map((p) => changeCost(p.four, p.rest))
    expect(stilled).toHaveLength(14)
    expect(one.every((r) => r.frameMs == null) && four.every((r) => r.frameMs == null), 'no frame is taken off').toBe(true)
    expect(one.map((r) => r.ms)).toEqual([10.6, 11, 10.6, 10.3, 10.5, 9.6, 12.5, 9.5, 11, 11, 10.7, 9.9, 11.8, 10.7])
    expect(four.map((r) => r.ms)).toEqual([16.2, 16, 17.2, 16.4, 15.7, 16.6, 16.1, 14.5, 15.8, 15.3, 14.7, 14.4, 16.2, 16.5])
    expect(one.map((r) => r.ms)).toEqual(one.map((r) => r.plainMs))

    // What taking every frame off would have read there: a third of it or less.
    const blind = stilled.map((p) => changeCost(everyFrameOff(p.one), p.rest.map(everyFrameOff)).ms)
    expect(span(blind)).toEqual([2.1, 4.6])
  })

  it('shows by its frames: some restyle nothing, where every frame of a page that draws all the time restyles', () => {
    const perFrame = (w: WindowRead) => Math.round(w.recalcs! / w.frames! * 100) / 100
    const all = (p: Windows) => [...p.rest, p.one, p.four]
    const running = [...pages.flatMap((p) => all(p.running)), ...traced.flatMap((t) => [t.rest, t.change]), ...checked.asItStood.flatMap(all), ...checked.planted.flatMap(all)]
    expect(running).toHaveLength(190)
    expect(span(running.map(perFrame))).toEqual([1.06, 1.88])
    expect(span(stilled.flatMap((p) => [p.one, p.four]).map(perFrame))).toEqual([0.21, 0.78])
    // Also where the change itself restyles: the page's other frames do not.
    expect(span(checked.stilledRestyling.flatMap((p) => [p.one, p.four]).map(perFrame))).toEqual([0.6, 0.78])
  })
})

describe('the difference of the shares', () => {
  const w = (cpuMs: number, ms = 5_000): WindowRead => ({ ms, cpuMs })
  it('is the change window\'s share less the least share at rest, in ms for each change, never under 0', () => {
    expect(changeCost(w(1_500), [w(750, 3_000), w(600, 3_000), w(660, 3_000)]).plainMs).toBe(10)
    expect(changeCost(w(900), [w(750, 3_000), w(600, 3_000)]).plainMs).toBe(0)
    // A change every 50 ms: half of it for each. And 40 changes that ran where 50 were due: a quarter more.
    expect(changeCost(w(1_500), [w(600, 3_000)], 'ran', 50).plainMs).toBe(5)
    expect(changeCost({ ...w(1_500), changes: 40 }, [w(600, 3_000)]).plainMs).toBe(12.5)
  })
  it('is the reading where nothing was counted (WebKit), and where the page at rest drew no frame', () => {
    expect(changeCost(w(1_500), [w(750, 3_000), w(600, 3_000)])).toEqual({ ms: 10, plainMs: 10, frameMs: null, collections: 0, changes: 50 })
    expect(changeCost({ ...w(1_500), frames: 50, recalcs: 50 }, [{ ...w(600, 3_000), frames: 0, recalcs: 0 }])).toEqual({ ms: 10, plainMs: 10, frameMs: null, collections: 0, changes: 50 })
    // Shared among the changes due where that is asked, whatever the page told.
    expect(changeCost({ ...w(1_500), changes: 40 }, [w(600, 3_000)], 'due')).toEqual({ ms: 10, plainMs: 10, frameMs: null, collections: 0, changes: 50 })
    // One window not counted is no count at all.
    expect(changeCost({ ...w(1_500), frames: 50, recalcs: 60 }, [{ ...w(600, 3_000), frames: 40, recalcs: 50 }, w(600, 3_000)]).frameMs).toBeNull()
  })
})

describe('what a window drew and collected, from Chrome\'s trace', () => {
  const frame = (tid: number, ts: number) => ({ name: TRACED.frame, pid: 7, tid, ts })
  const collection = (tid: number, ts: number, ph = 'X') => ({ name: TRACED.fullCollection, pid: 7, tid, ph, ts })
  const trace = [
    frame(1, 90),
    { name: 'own-frames:0:0', pid: 7, tid: 1, ts: 100 },
    frame(1, 100), frame(1, 150), { ...frame(1, 160), pid: 9 },
    { name: 'DrawFrame', pid: 7, tid: 1, ts: 170 },
    collection(1, 180, 'B'), collection(1, 190, 'E'),
    // A worker of the same process collects on a thread of its own.
    collection(4, 185),
    frame(1, 199),
    { name: 'own-frames:0:1', pid: 7, tid: 1, ts: 200 },
    frame(1, 200), collection(1, 250),
    { name: 'own-frames:1:0', pid: 7, tid: 1, ts: 300 },
    { name: 'own-frames:1:1', pid: 7, tid: 1, ts: 400 },
  ]
  it('counts the frames the thread of the marks began between the two marks', () => {
    expect(countBetweenMarks(trace, 'own-frames:0', TRACED.frame)).toBe(3)
    expect(countBetweenMarks(trace, 'own-frames:1', TRACED.frame)).toBe(0)
  })
  it('counts that thread\'s full collections, a begin and its end once', () => {
    expect(countBetweenMarks(trace, 'own-frames:0', TRACED.fullCollection)).toBe(1)
    expect(countBetweenMarks(trace, 'own-frames:1', TRACED.fullCollection)).toBe(0)
  })
  it('refuses a window the page did not mark', () => {
    expect(() => countBetweenMarks(trace, 'own-frames:2', TRACED.frame)).toThrow(/holds no own-frames:2:0 and own-frames:2:1/)
  })
})
