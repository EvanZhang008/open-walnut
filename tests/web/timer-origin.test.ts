/**
 * A slow script that began in a timer whose callback did nothing itself (a promise's `resolve`) is
 * told by that timer: its delay and where it was set (web/src/utils/timer-origin.ts). The real
 * dispatcher wrapper runs it; the browser's report of the script is made up.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { loafRec, readFrameTiming, setFrameTimingForTests } from '../../web/src/utils/frame-timing'
import { lineViolations } from '../../web/src/utils/line-fields'
import { afterTimerFields, AFTER_TIMER, isBareResolve, noteTimerRun, resetTimerRunsForTests } from '../../web/src/utils/timer-origin'
import { installCallbackTracing } from '../../web/src/utils/trace-dispatchers'

type Timer = (cb: unknown, ms?: number) => unknown
const RealWeakRef = WeakRef
let queued: Array<() => void> = []
let clock = 1_000
beforeAll(() => {
  // As in Chromium: long frames are reported. Other parts of the page's window are not there.
  vi.stubGlobal('PerformanceObserver', { supportedEntryTypes: ['long-animation-frame'] })
  vi.stubGlobal('window', { setTimeout: (cb: () => void) => { queued.push(cb) }, setInterval: (cb: () => void) => { queued.push(cb) }, requestAnimationFrame: () => 0 })
  installCallbackTracing()
})
beforeEach(() => { queued = []; clock = 1_000; resetTimerRunsForTests(); vi.spyOn(performance, 'now').mockImplementation(() => clock) })
afterEach(() => { vi.restoreAllMocks(); setFrameTimingForTests({ event: false, loaf: false }) })

const set = (kind: 'setTimeout' | 'setInterval'): Timer => (window as unknown as Record<string, Timer>)[kind]!
/** Runs what is due at `at`, and the script it began goes on for `ms`; the line's field for it. */
function runs(at: number, ms: number): unknown {
  clock = at
  for (const cb of queued.splice(0)) cb()
  setFrameTimingForTests({ event: false, loaf: true }, [], [loafRec({ startTime: at - 1, duration: ms + 1, scripts: [{ startTime: at - 1, duration: ms + 1 }] } as unknown as PerformanceEntry)])
  const line = readFrameTiming({ t0: at - 5, frameAt: at + ms, painted: at + ms + 5 })
  expect(lineViolations(line)).toEqual([])
  return line.afterTimers
}

describe('what goes on after a timer', () => {
  it('a bare resolve is told by its delay and by where it was set, in the app\'s own files alone', () => {
    void new Promise((r) => { set('setTimeout')(r, 250) })
    // No file of the app's in this stack: its delay alone.
    expect(runs(2_000, 254)).toEqual(['timeout(250) resolve (254ms)'])

    vi.stubGlobal('location', { origin: 'https://app.test' })
    let resolve: unknown
    void new Promise((r) => { resolve = r })
    const from = new Error()
    from.stack = ['Error', '    at wrap (https://app.test/assets/index-a1.js:1:10)', '    at set (https://app.test/assets/index-a1.js:1:20)',
      '    at https://app.test/assets/chat-b2.js:7:300', '    at new Promise (<anonymous>)', '    at zebra (https://other.test/assets/zebra.js:1:1)',
      '    at async load (https://app.test/assets/chat-b2.js:7:120)', '    at https://app.test/tasks/Zebra:3:4', '    at x (https://app.test/assets/index-a1.js:9:9)', '    at y (https://app.test/assets/index-a1.js:9:99)'].join('\n')
    noteTimerRun('timeout(0)', resolve, from, 3_000)
    const line = afterTimerFields(2_990, 3_500, [[2_999, 3_443]])
    expect(line).toEqual({ afterTimers: ['timeout(0) @chat-b2.js:7:300<chat-b2.js:7:120<index-a1.js:9:9 (443ms)'] })
    expect(lineViolations(line)).toEqual([])
  })

  it('a callback with code of its own by the start of that code, with nothing its strings hold', () => {
    set('setInterval')(() => { void Promise.resolve('Zebra plan').then(() => {}) }, 1_000)
    const [told] = runs(4_000, 90) as string[]
    expect(told).toMatch(/^interval\(1000\) \(\) ?=> ?\{ ?void Promise\.resolve\( \(90ms\)$/)
    expect(told).not.toMatch(/Zebra/)
    // A quote in a pattern, a template in a template: what is a string is not worked out.
    for (const code of ['return "it\'s Zebra" + `Zebra ${1}`', 'x.replace(/"/g, "Zebra word")', 'return `${`Zebra`} Zebra`']) {
      set('setTimeout')(new Function('x', 'y', `if (!x) return; ${code}`), 12.6)
      const said = JSON.stringify(runs(clock + 5_000, 90))
      expect(said).toMatch(/^\["timeout\(13\) function/)
      expect(said).not.toMatch(/Zebra/)
    }
  })

  it('says nothing of a callback that did its work itself, nor of a short script', () => {
    set('setTimeout')(() => { clock += 80 }, 0)
    expect(runs(6_000, 90)).toBeUndefined()
    void new Promise((r) => { set('setTimeout')(r, 0) })
    expect(runs(7_000, 20)).toBeUndefined()
  })

  it('a callback the page let go of by the time the line is written is said to be gone, never held for it', () => {
    vi.stubGlobal('WeakRef', class { deref() { return undefined } })
    try {
      set('setTimeout')(() => { void Promise.resolve().then(() => {}) }, 40)
      expect(runs(8_000, 90)).toEqual(['timeout(40) collected (90ms)'])
      void new Promise((r) => { set('setTimeout')(r, 250) })
      expect(runs(9_000, 254)).toEqual(['timeout(250) collected (254ms)'])
    } finally { vi.stubGlobal('WeakRef', RealWeakRef) }
  })

  it('a stack is kept for a bare resolve alone', () => {
    let resolve: unknown
    void new Promise((r) => { resolve = r })
    expect(isBareResolve(resolve)).toBe(true)
    for (const cb of [() => {}, (x: number) => x, function named(x: number) { return x }]) expect(isBareResolve(cb)).toBe(false)
    expect('timeout(0) say("Zebra") (40ms)').not.toMatch(AFTER_TIMER)
  })
})
