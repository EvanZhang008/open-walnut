/**
 * "Rows of this session's history read differently now" (src/core/history-revised.ts): the event a
 * browser answers with a delta that names its unsettled rows. One event per session per delay,
 * to the browsers only.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { bus, EventNames } from '../../src/core/event-bus.js'
import { HISTORY_REVISED_DELAY_MS, HISTORY_REVISED_GAP_MS, noteHistoryRevised, reviseHistoryLater, trackPictureFetch, _historyRevisedPendingForTesting, _resetHistoryRevisedForTesting } from '../../src/core/history-revised.js'

describe('noteHistoryRevised', () => {
  let emit: ReturnType<typeof vi.spyOn>
  const sent = () => emit.mock.calls.filter((c) => c[0] === EventNames.HISTORY_REVISED)

  beforeEach(() => {
    vi.useFakeTimers()
    emit = vi.spyOn(bus, 'emit').mockImplementation(() => {})
  })
  afterEach(() => {
    _resetHistoryRevisedForTesting()
    emit.mockRestore()
    vi.useRealTimers()
  })

  it('tells the browsers once per session, a moment after the first picture came', () => {
    noteHistoryRevised('s1')
    noteHistoryRevised('s1')
    noteHistoryRevised('s2')
    expect(sent()).toHaveLength(0)
    expect(_historyRevisedPendingForTesting().sort()).toEqual(['s1', 's2'])
    vi.advanceTimersByTime(HISTORY_REVISED_DELAY_MS)
    expect(sent().map((c) => [c[1], c[2]])).toEqual([
      [{ sessionId: 's1' }, ['web-ui']],
      [{ sessionId: 's2' }, ['web-ui']],
    ])
    expect(_historyRevisedPendingForTesting()).toEqual([])
    // A picture that comes right after is news again, but not at once: one event per gap.
    noteHistoryRevised('s1')
    vi.advanceTimersByTime(HISTORY_REVISED_DELAY_MS)
    expect(sent()).toHaveLength(2)
    vi.advanceTimersByTime(HISTORY_REVISED_GAP_MS - HISTORY_REVISED_DELAY_MS)
    expect(sent()).toHaveLength(3)
    // Long after, the first delay again.
    vi.advanceTimersByTime(HISTORY_REVISED_GAP_MS)
    noteHistoryRevised('s1')
    vi.advanceTimersByTime(HISTORY_REVISED_DELAY_MS)
    expect(sent()).toHaveLength(4)
  })

  it('a hundred pictures arriving one by one are a handful of events', () => {
    for (let i = 0; i < 100; i++) {
      noteHistoryRevised('s1')
      vi.advanceTimersByTime(100)
    }
    // 10 s of arrivals: the first after the delay, then one per gap.
    expect(sent().length).toBeLessThanOrEqual(1 + Math.ceil(10_000 / HISTORY_REVISED_GAP_MS))
    expect(sent().length).toBeGreaterThanOrEqual(4)
  })

  it('an event owed for later goes then, once per session', () => {
    reviseHistoryLater('s1', 30_000)
    reviseHistoryLater('s1', 30_000)
    vi.advanceTimersByTime(30_000 - 1)
    expect(sent()).toHaveLength(0)
    vi.advanceTimersByTime(1 + HISTORY_REVISED_DELAY_MS)
    expect(sent()).toHaveLength(1)
  })

  it('a session\'s fetches: told when a picture came, and when the last one settled whatever came of it', async () => {
    const settle: Array<(came: boolean) => void> = []
    const fetch = () => new Promise<boolean>((resolve) => { settle.push(resolve) })
    for (let i = 0; i < 3; i++) trackPictureFetch('s1', fetch())
    // No picture: not the last fetch, so nothing to tell.
    settle[0](false)
    await vi.advanceTimersByTimeAsync(HISTORY_REVISED_DELAY_MS)
    expect(sent()).toHaveLength(0)
    // A picture came: told, though a fetch is still on its way.
    settle[1](true)
    await vi.advanceTimersByTimeAsync(HISTORY_REVISED_DELAY_MS)
    expect(sent()).toHaveLength(1)
    // The last one settled with no picture: the rows held unsettled are settled now.
    settle[2](false)
    await vi.advanceTimersByTimeAsync(HISTORY_REVISED_GAP_MS)
    expect(sent()).toHaveLength(2)
    // A fetch that fails outright counts as settled too.
    trackPictureFetch('s2', Promise.reject(new Error('link down')))
    await vi.advanceTimersByTimeAsync(HISTORY_REVISED_DELAY_MS)
    expect(sent().map((c) => (c[1] as { sessionId: string }).sessionId)).toEqual(['s1', 's1', 's2'])
  })

  it('is the event name the browser listens to', () => {
    expect(EventNames.HISTORY_REVISED).toBe('history:revised')
  })
})
