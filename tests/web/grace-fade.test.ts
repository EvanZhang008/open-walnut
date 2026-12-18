/**
 * How a batch of rows leaves the task list once its grace window is over: the fade begins, and
 * the rows leave when it has played (web/src/components/tasks/grace-fade.ts, armed by
 * TodoPanel.tsx for rows just completed or set to Waiting).
 *
 * Review r4 B2. The two steps were two timers armed side by side, the fade 600 ms before the
 * window's end and the leaving at its end, and each waits for his typing when it comes due inside
 * a burst (utils/typing-now.ts). He completes a task with a click, goes back to a chat box and
 * types across both moments: both then landed with the news of his pause, React made one draw of
 * the two, and the rows were gone with no fade at all. With only the fade held back, the rows were
 * cut out partway through it. The rows leave now only once the fade has had its time, counted
 * from when it really began. With nobody typing the times are the ones they were.
 *
 * That TodoPanel arms its batch through this helper and no timer of its own is read off its
 * source in tests/web/key-draws-registry.test.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/utils/log', () => ({ log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))

const { fadeThenLeave } = await import('@/components/tasks/grace-fade')
const { TYPING_HOLD_MAX_MS, TYPING_QUIET_MS, laterWhenNotTyping, resetTypingForTests, typed, typingNow } = await import('@/utils/typing-now')

/** The panel's own numbers (TodoPanel.tsx): the window, and the fade with its slack. */
const GRACE_MS = 3_150
const FADE_MS = 600
const FRAME_MS = 16
/** Between two keys of a burst that never pauses. */
const STEP_MS = TYPING_QUIET_MS / 2

let at: { faded: number | null; left: number | null }
const fade = () => { at.faded = performance.now() }
const leave = () => { at.left = performance.now() }
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms)
/** He types from now for `ms`, a key every STEP_MS; the burst ends TYPING_QUIET_MS after the last key. */
async function typeFor(ms: number): Promise<void> {
  for (let t = 0; t < ms; t += STEP_MS) { typed(); await wait(STEP_MS) }
  typed()
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance', 'Date'] })
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => setTimeout(() => cb(performance.now()), FRAME_MS) as unknown as number)
  at = { faded: null, left: null }
})
afterEach(() => {
  resetTypingForTests()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('nobody typing: the times are the ones they always were', () => {
  it('the fade begins 600 ms before the window ends, and the rows leave at its end', async () => {
    const t0 = performance.now()
    fadeThenLeave(GRACE_MS, FADE_MS, fade, leave)
    await wait(GRACE_MS - FADE_MS - 1)
    expect(at).toEqual({ faded: null, left: null })
    await wait(1)
    expect(at).toEqual({ faded: t0 + GRACE_MS - FADE_MS, left: null })
    await wait(FADE_MS - 1)
    expect(at.left).toBeNull()
    await wait(1)
    expect(at.left).toBe(t0 + GRACE_MS)
  })

  it('less than the fade\'s time left of the window: the fade begins at once and the rows leave at the window\'s end', async () => {
    const t0 = performance.now()
    fadeThenLeave(250, FADE_MS, fade, leave)
    await wait(0)
    expect(at).toEqual({ faded: t0, left: null })
    await wait(249)
    expect(at.left).toBeNull()
    await wait(1)
    expect(at.left).toBe(t0 + 250)
  })

  it('a window already over: the fade, then the leaving, in the next two turns', async () => {
    const t0 = performance.now()
    fadeThenLeave(-40, FADE_MS, fade, leave)
    expect(at, 'neither in the call that arms them').toEqual({ faded: null, left: null })
    // The clock is the test's own and is moved one millisecond: both came within it.
    await wait(1)
    expect(at.faded).toBe(t0)
    expect(at.left, 'the leaving, a turn after the fade').not.toBeNull()
  })
})

describe('he types across the end of the window', () => {
  it('across both moments: the fade begins when he stops, and the rows leave 600 ms after that, not with it', async () => {
    const t0 = performance.now()
    fadeThenLeave(GRACE_MS, FADE_MS, fade, leave)
    // He completes a task, goes back to a chat box 2 s later and types for 2 s.
    await wait(2_000)
    await typeFor(2_000)
    expect(typingNow()).toBe(true)
    expect(at, 'both came due inside the burst: neither is drawn between two keys').toEqual({ faded: null, left: null })
    await wait(TYPING_QUIET_MS)
    expect(typingNow()).toBe(false)
    const stopped = t0 + 4_000 + TYPING_QUIET_MS
    expect(at, 'the fade begins with his pause, and the rows are still there').toEqual({ faded: stopped, left: null })
    await wait(FADE_MS - 1)
    expect(at.left, 'the fade is still playing').toBeNull()
    await wait(1)
    expect(at.left).toBe(stopped + FADE_MS)
  })

  it('only the fade came due inside the burst: the rows still leave 600 ms after it began, not at the window\'s end', async () => {
    const t0 = performance.now()
    fadeThenLeave(GRACE_MS, FADE_MS, fade, leave)
    // Two keys at 2.0 and 2.1 s: the burst ends at 3.1 s, 50 ms before the window does.
    await wait(2_000)
    typed()
    await wait(100)
    typed()
    await wait(TYPING_QUIET_MS)
    expect(at).toEqual({ faded: t0 + 2_100 + TYPING_QUIET_MS, left: null })
    await wait(50)
    expect(at.left, 'the window\'s end, 50 ms into the fade: the rows are not cut out').toBeNull()
    await wait(FADE_MS - 50)
    expect(at.left).toBe(t0 + 2_100 + TYPING_QUIET_MS + FADE_MS)
  })

  it('he types again before the fade is over: the rows leave when he next stops', async () => {
    fadeThenLeave(GRACE_MS, FADE_MS, fade, leave)
    await wait(2_000)
    await typeFor(2_000)
    await wait(TYPING_QUIET_MS)
    expect(at.faded).not.toBeNull()
    await wait(300)
    await typeFor(1_500)
    expect(at.left, 'due while he types: not drawn between two keys').toBeNull()
    await wait(TYPING_QUIET_MS)
    expect(at.left).toBe(performance.now())
  })

  it('a burst that never pauses: the fade begins at its bound, and the rows leave with the pause that follows', async () => {
    fadeThenLeave(GRACE_MS, FADE_MS, fade, leave)
    typed()
    const keys = Math.ceil(TYPING_HOLD_MAX_MS / STEP_MS)
    for (let i = 0; i < keys; i++) { await wait(STEP_MS); typed() }
    expect(at.faded).toBeNull()
    await wait(FRAME_MS + 1)
    expect(at.faded, 'at the bound').not.toBeNull()
    await typeFor(2_000)
    expect(at.left).toBeNull()
    await wait(TYPING_QUIET_MS)
    expect(at.left).not.toBeNull()
  })
})

describe('dropped, nothing of it lands', () => {
  it('before the fade, between the fade and the leaving, and while either waits for his typing', async () => {
    const early = fadeThenLeave(GRACE_MS, FADE_MS, fade, leave)
    await wait(1_000)
    early()
    await wait(GRACE_MS)
    expect(at, 'dropped before the fade').toEqual({ faded: null, left: null })

    const mid = fadeThenLeave(GRACE_MS, FADE_MS, fade, leave)
    await wait(GRACE_MS - FADE_MS + 100)
    expect(at.faded).not.toBeNull()
    mid()
    await wait(GRACE_MS)
    expect(at.left, 'dropped while the fade played').toBeNull()

    at = { faded: null, left: null }
    const waiting = fadeThenLeave(GRACE_MS, FADE_MS, fade, leave)
    await wait(2_000)
    await typeFor(2_000)
    waiting()
    await wait(TYPING_QUIET_MS + GRACE_MS)
    expect(typingNow()).toBe(false)
    expect(at, 'dropped while the fade waited for his typing').toEqual({ faded: null, left: null })
  })

  // What the panel does when a later completion moves the batch's end: it drops the two steps and
  // arms them again from the fade's own callback's side (a draw). A drop made inside `fade` itself
  // leaves no leaving behind.
  it('dropped from inside the fade: the rows\' leaving is never armed', async () => {
    let drop = () => {}
    drop = fadeThenLeave(GRACE_MS, FADE_MS, () => { fade(); drop() }, leave)
    await wait(GRACE_MS * 2)
    expect(at.faded).not.toBeNull()
    expect(at.left).toBeNull()
  })
})

// What the helper is for, on the gate itself: two timers armed side by side, as the panel armed
// them before, land in the same turn once both came due inside one burst. Should the gate ever
// space what it lands, this says so and the helper can be looked at again.
describe('the two steps armed side by side (the panel before review r4)', () => {
  it('both land with the news of his pause, at the same moment: the fade never plays', async () => {
    laterWhenNotTyping(fade, GRACE_MS - FADE_MS)
    laterWhenNotTyping(leave, GRACE_MS)
    await wait(2_000)
    await typeFor(2_000)
    await wait(TYPING_QUIET_MS)
    expect(at.faded).not.toBeNull()
    expect(at.left, 'the very moment the fade began').toBe(at.faded)
  })
})
