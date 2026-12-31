/**
 * A page that was hidden while the main-thread tracer's sampler waited reports no block for that
 * wait, however late its first wakeup runs after the page shows again.
 *
 * A hidden page's timers are throttled, so the sampler's wakeup carries the hidden time and would
 * read as one long `[perf] main-thread block` although the thread was free. A guard that skips the
 * wakeup only when it runs within a fixed time (such as 350 ms) of the page showing is not enough:
 * the page's own work on showing, such as re-subscribing every panel's stream at once, can hold the
 * wakeup longer than that. So the wait is counted only from the moment the page shows.
 */
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest'

vi.mock('../../web/src/utils/browser-logger', () => ({ beaconFlush: () => {} }))
vi.mock('../../web/src/utils/trace-dispatchers', () => ({
  installCallbackTracing: () => {},
  slowCallbacksSince: () => [],
}))

import { initMainThreadTracer, startPhase, endPhase } from '../../web/src/utils/main-thread-tracer'

let clock = 900_000
let warn: MockInstance<typeof console.warn>
let doc: { visibilityState: string }
let docListeners: Array<[string, () => void]>

const blocks = () => warn.mock.calls.filter((call) => call[0] === '[perf] main-thread block').map((call) => call[1] as Record<string, unknown>)

/** The next 100 ms sample fires `lateBy` ms after it was due. */
function wake(lateBy: number): void {
  clock += 100 + lateBy
  vi.advanceTimersByTime(100)
}

function setVisibility(state: 'visible' | 'hidden'): void {
  doc.visibilityState = state
  for (const [type, fn] of docListeners) if (type === 'visibilitychange') fn()
}

beforeEach(() => {
  clock += 100_000
  docListeners = []
  doc = { visibilityState: 'visible' }
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  vi.spyOn(performance, 'now').mockImplementation(() => clock)
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.stubGlobal('window', { location: { pathname: '/' }, addEventListener: () => {} })
  vi.stubGlobal('document', {
    get visibilityState() { return doc.visibilityState },
    addEventListener: (type: string, fn: () => void) => { docListeners.push([type, fn]) },
    hasFocus: () => true,
    documentElement: {},
  })
  vi.stubGlobal('MutationObserver', class { observe() {} })
  initMainThreadTracer()
  wake(0)
})

afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('main-thread tracer: a wait the page spent hidden is not a block', () => {
  it('counts the first wakeup after the page shows only from the showing: the 34 s hidden is no block, the 400 ms of coming back is', () => {
    // Traced work in the window, as the page's own resubscribe would be: not the reason to skip.
    startPhase('resubscribe-panels')
    setVisibility('hidden')
    // The tab sits hidden; its sampler's wakeup is held by the browser for 34 s.
    clock += 34_000
    setVisibility('visible')
    // The page's own work on showing takes 400 ms before the held wakeup gets to run.
    clock += 400
    endPhase('resubscribe-panels')
    vi.advanceTimersByTime(100)
    expect(blocks().map((b) => [b.blockedMs, b.afterShown])).toEqual([[400, true]])
  })

  it('skips it when it runs at once after the page shows, as before', () => {
    setVisibility('hidden')
    clock += 60_000
    setVisibility('visible')
    clock += 20
    vi.advanceTimersByTime(100)
    expect(blocks()).toEqual([])
  })

  it('reports a block the page holds after it showed, from the next wakeup on', () => {
    setVisibility('hidden')
    clock += 34_000
    setVisibility('visible')
    clock += 20
    vi.advanceTimersByTime(100)
    // Armed after the page showed: a 600 ms hold now is the thread's, and it is reported.
    startPhase('history-merge')
    clock += 600
    endPhase('history-merge')
    wake(0)
    expect(blocks().map((b) => b.blockedMs)).toEqual([600])
  })

  it('skips a wakeup armed while visible whose wait the page then spent hidden', () => {
    // Armed visible; hidden and shown again before it ran.
    clock += 50
    setVisibility('hidden')
    clock += 5_000
    setVisibility('visible')
    clock += 50
    vi.advanceTimersByTime(100)
    expect(blocks()).toEqual([])
  })
})
