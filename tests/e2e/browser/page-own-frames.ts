/**
 * What a small change costs a page's main thread, over what the page draws anyway.
 *
 * at-rest-main-thread.spec.ts read "one column's change" as the main thread's share of a core while
 * the change ran, less its share at rest. In Chromium the working Home's endless animations make
 * the main thread draw all the time (14 to 44 frames a second in the windows of 50 traced pages,
 * 2026-12-18), and how many frames it gets through in a window is the machine's doing, not the
 * change's. On those pages the difference of the two shares read 0 to 10.9 ms under a limit of
 * 10: five pages read 0 and two read over the limit, of builds that ten rounds could not tell
 * apart.
 *
 * So in Chromium the frames are counted, and the change window's are taken off at what a frame
 * costs in the rest window beside it: 1.1 to 7.7 ms on the same 50 pages, none over the limit
 * (tests/scripts/at-rest-own-frames.test.ts holds them as recorded).
 *
 * And a change is read in three rounds, the middle one the reading (`middle`): one window may
 * hold work that is no change's. Chrome's trace named it (2026-12-18): V8's full collections.
 * At rest, with nothing changed, this Home's main-thread frames leave 2.9 MB a second on Blink's
 * heap (132 KB a frame; 0.5 MB a second with its endless animations stopped), and V8 collects it
 * by its own rules. By its allocation limit: a page at rest for 170 s, once, 103 s in, a
 * collection of 24 ms that freed 425 MB. Or by its memory reducer, 100 s after the last full
 * collection where the page never goes quiet (v8/src/heap/memory-reducer.cc): 3 pages of 4 in
 * their third minute, one task of 217 to 235 ms (MajorGC, V8.GCFinalizeMCReduceMemory), a sweep
 * task of 102 to 113 ms a second or two later (cppgc's IncrementalSweepTask), 374 to 386 ms in
 * all. The 5 s window that one falls in reads up to 7.7 ms a change more; over the 2,400 changes
 * of those four pages' minute of changes, every collection in them comes to 0.5 to 0.6 ms a change.
 * So the full collections of each window are counted too (`judgeRounds`): one round in three may
 * read over the limit where one ran in its change window, by no more than a collection costs its
 * window, and is printed. A round over the limit that holds none fails, and so do two rounds over it.
 *
 * What a frame costs at rest holds a part that is no frame's (68 rest windows fit 69 ms a second
 * and 10.3 ms a frame), so a round whose change window gets through fewer frames a second than
 * its rest window reads higher: 0.3 to 0.5 ms for each tenth fewer (the rounds of six pages; the
 * recorded rounds lay within a third either way). Each round is priced by its own rest window,
 * its neighbour in time, and a round that jumps is one round of three.
 *
 * The frames come from Chrome's trace, the frame category alone, a few events a frame: the least
 * share at rest read 0.313 of a core without it and 0.314 with it (medians of 8 pages). The style
 * recalcs come from Blink's own counter.
 *
 * WebKit draws these animations without the main thread: at rest it used 4 to 6 % of a core and
 * its readings of one change spanned 2.7 to 4.2 ms on 8 pages. Nothing is counted there, and the
 * reading is the difference of the shares, as it was, shared among the changes that were due
 * (at-rest-main-thread.spec.ts says why that is still so, and what it under-reads).
 */
import type { Page } from '@playwright/test'
import { coreShare, mainThreadWindow, type CpuWindow } from './page-main-thread-cpu'

/** One window of a page's main thread, and in Chromium what the page drew in it. */
export interface WindowRead extends CpuWindow {
  /** How many times the change ran in it, where the page told (a change window). */
  changes?: number
  /** Frames the main thread began (Chrome's trace). */
  frames?: number
  /** Style recalcs (Blink's counter). */
  recalcs?: number
  /** Full collections V8 ran on the main thread (Chrome's trace). */
  collections?: number
}

const round1 = (n: number) => Math.round(n * 10) / 10
const least = (v: number[]) => Math.min(...v)

export interface ChangeCost {
  /** Main-thread ms for one frame that holds the change, over what the page draws anyway. */
  ms: number
  /** The difference of the shares on the same windows: the change's less the least at rest, never under 0. */
  plainMs: number
  /** What a frame costs at rest, where the change window's frames were taken off at it; else null. */
  frameMs: number | null
  /** Full collections V8 ran in the change window; 0 where they were not counted. */
  collections: number
  /** How many changes the window's cost was shared among. */
  changes: number
}

/**
 * What one change costs the main thread, from the window it ran in and the windows at rest beside
 * it. The window's cost is shared among the changes that ran in it (`changes`): a busy page runs
 * fewer than were due, and each still costs what it costs. With `among` 'due', and for a window
 * that does not tell how many ran (those recorded before the page told), it is shared among those
 * due: one every `everyMs`.
 *
 * On a page that draws all the time a change adds no frame: it goes into one the page makes
 * anyway. There the change window's frames are taken off at the price of one at rest (a rest
 * window's CPU over its frames, the least of them: other work only ever adds), and what is left is
 * the change's.
 *
 * On a page that draws only when something changes, a change makes frames of its own, and taking
 * them off would take its cost off with them. Read on this Home with its endless animations
 * stopped by a style (14 pages, 2026-12-18): the difference of the shares read 9.5 to 12.5 ms for
 * one column's change, and with every frame taken off 2.1 to 4.6. The mark of such frames is that
 * nothing was restyled in them: an endless animation restyles its box in every frame it makes
 * (with the animations running, each of the 190 windows recorded held 1.06 to 1.88 style recalcs a
 * frame), and a text change restyles nothing (with them stopped, the change windows held 0.21 to
 * 0.78). So the frames are taken off only where every window holds at least as many style recalcs
 * as frames. Elsewhere, and where nothing was counted, the reading is the difference of the
 * shares, which is steady on a page that does not draw all the time.
 *
 * Not covered: a page that draws only on demand, where every frame is one a restyling change
 * makes. Up to the price of one frame at rest would be taken off each such change. On this Home
 * with the animations stopped and a change that also restyles (2 of the 14 pages), the page's
 * other frames kept the change windows at 0.6 to 0.78 recalcs a frame, and no frame was taken off.
 */
export function changeCost(change: WindowRead, rest: WindowRead[], among: 'ran' | 'due' = 'ran', everyMs = 100): ChangeCost {
  const due = change.ms / everyMs
  const changes = among === 'ran' ? change.changes ?? due : due
  if (!(changes > 0)) throw new Error(`the change ran ${changes} times in its window of ${change.ms} ms: there is nothing to read`)
  const collections = change.collections ?? 0
  const plainMs = round1(Math.max(0, coreShare(change) - least(rest.map(coreShare))) * change.ms / changes)
  const drawsAllTheTime = [...rest, change].every((w) => w.frames != null && w.recalcs != null && w.recalcs >= w.frames)
    && rest.every((w) => w.frames! > 0)
  if (!drawsAllTheTime) return { ms: plainMs, plainMs, frameMs: null, collections, changes }
  const frameMs = least(rest.map((w) => w.cpuMs / w.frames!))
  return { ms: round1(Math.max(0, change.cpuMs - change.frames! * frameMs) / changes), plainMs, frameMs: round1(frameMs), collections, changes }
}

/** The middle one of an odd number of readings: of three, the one that at most one is over and at most one under. */
export const middle = (v: number[]): number => [...v].sort((a, b) => a - b)[v.length >> 1]!

export interface Verdict {
  /** The reading: the middle round's. */
  ms: number
  /** Why the rounds do not meet the limit; empty when they do. */
  failed: string[]
  /** The rounds over the limit that a full collection in their window accounts for. */
  excused: string[]
}

/**
 * The rounds of one change against its limit. The middle round must be under it. A round over it
 * is let through only where V8 ran a full collection in its change window, and only up to what
 * one collection costs a window (`collectionWindowMs`), shared among the changes that ran in it:
 * a window that ran half its changes pays twice as much for each. So work that nobody has named
 * fails in the one round it falls in, and a collection in two rounds of three fails too.
 */
export function judgeRounds(rounds: ChangeCost[], limitMs: number, collectionWindowMs: number): Verdict {
  const ms = middle(rounds.map((r) => r.ms))
  const failed: string[] = [], excused: string[] = []
  if (ms >= limitMs) failed.push(`the middle round reads ${ms} ms, at or over the limit of ${round1(limitMs)}`)
  rounds.forEach((r, i) => {
    if (r.ms < limitMs) return
    const told = `round ${i + 1} reads ${r.ms} ms`
    const withCollection = limitMs + collectionWindowMs / r.changes
    if (r.collections === 0) failed.push(`${told} with no full collection in its window`)
    else if (r.ms >= withCollection) failed.push(`${told}, more than a full collection in its window accounts for (${round1(withCollection)})`)
    else excused.push(`${told} with ${r.collections} full collection${r.collections > 1 ? 's' : ''} in its window`)
  })
  return { ms, failed, excused }
}

interface TraceEvent { name: string; pid: number; tid?: number; ph?: string; ts?: number }

/**
 * What Chrome's trace calls a frame the main thread begins, and a full collection of V8's. A Chrome
 * that renames the first fails the spec's own check of the count (a window it restyled in with no
 * frame). One that renames the second makes the spec stricter, not looser: no round is let through.
 */
export const TRACED = { frame: 'BeginMainThreadFrame', fullCollection: 'V8.GC_MARK_COMPACTOR' } as const

/** How many events called `name` the thread of the marks began between `mark:0` and `mark:1`. */
export function countBetweenMarks(traceEvents: TraceEvent[], mark: string, name: string): number {
  const at = (called: string) => traceEvents.find((e) => e.name === called && e.ts != null)
  const from = at(`${mark}:0`), to = at(`${mark}:1`)
  if (!from || !to) throw new Error(`the trace holds no ${mark}:0 and ${mark}:1: was the window marked from inside the page?`)
  // An event told as a begin and an end is one event: its end is not counted.
  return traceEvents.filter((e) => e.name === name && e.ph !== 'E' && e.pid === from.pid && e.tid === from.tid && e.ts != null && e.ts >= from.ts! && e.ts < to.ts!).length
}

export interface WindowReader {
  /**
   * Reads one window of `ms`: the kernel's clock around `run`. Where the frames are counted `run`
   * gets a mark, and the page itself marks the window's two ends with it:
   * `performance.mark(mark + ':0')` and `performance.mark(mark + ':1')`. A `run` that changes the
   * page resolves with how many times it did.
   */
  read(ms: number, run: (ms: number, mark?: string) => Promise<number | void>): Promise<void>
  /** Ends the count. The windows read, in order. */
  stop(): Promise<WindowRead[]>
}

/**
 * Reads windows of the main thread of `page` (its web process is `pid`), and with `counted`
 * (Chromium only) what the page drew in each. One reader at a time in a browser: Chrome keeps one
 * trace. Always stop it.
 */
export async function windowReader(page: Page, pid: number, counted: boolean): Promise<WindowReader> {
  const windows: WindowRead[] = []
  /** The kernel's clock around `run`, and how many times `run` says it changed the page. */
  const timed = async (ms: number, run: (ms: number) => Promise<number | void>): Promise<WindowRead> => {
    const told: { changes?: number } = {}
    const w = await mainThreadWindow(pid, ms, async (ms) => { const n = await run(ms); if (typeof n === 'number') told.changes = n })
    return { ...w, ...told }
  }
  if (!counted) return {
    read: async (ms, run) => { windows.push(await timed(ms, (ms) => run(ms))) },
    stop: async () => windows,
  }
  const browser = page.context().browser()
  if (!browser) throw new Error('no browser to trace')
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Performance.enable')
  // A Chrome that no longer tells its style recalcs must stop the reading: read as 0 they would say
  // "this page draws only on demand" of every window, and the frames would never be taken off.
  const recalcs = async () => {
    const told = (await cdp.send('Performance.getMetrics')).metrics.find((m) => m.name === 'RecalcStyleCount')
    if (!told) throw new Error('Chrome\'s Performance.getMetrics holds no RecalcStyleCount: the frames of a window cannot be told from a change\'s own')
    return told.value
  }
  // The frame category, the page's own marks, and V8's collections (events only while one runs).
  await browser.startTracing(undefined, { categories: ['disabled-by-default-devtools.timeline.frame', 'blink.user_timing', 'disabled-by-default-v8.gc'] })
  const mark = (i: number) => `own-frames:${i}`
  return {
    read: async (ms, run) => {
      const i = windows.length
      const before = await recalcs()
      const w = await timed(ms, (ms) => run(ms, mark(i)))
      windows.push({ ...w, recalcs: await recalcs() - before })
    },
    stop: async () => {
      const { traceEvents } = JSON.parse((await browser.stopTracing()).toString('utf8')) as { traceEvents: TraceEvent[] }
      await cdp.send('Performance.disable')
      await cdp.detach()
      return windows.map((w, i) => ({ ...w, frames: countBetweenMarks(traceEvents, mark(i), TRACED.frame), collections: countBetweenMarks(traceEvents, mark(i), TRACED.fullCollection) }))
    },
  }
}
