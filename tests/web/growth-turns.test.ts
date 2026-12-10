/**
 * One chat's window growth step a frame for the whole page (web/src/components/sessions/growth-turns.ts).
 * On the user's page weight every open chat stepped in the same frame, one long task a frame for
 * seconds after Home to Org (2026-12-10). A turn starts after the next frame, one at a time, in
 * order; a chat keeps its turn or its place while its step effect runs again for the same step.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resetGrowthTurnsForTests, takeGrowthTurn, TURN_MAX_MS } from '../../web/src/components/sessions/growth-turns'

const FRAME_MS = 16

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => setTimeout(() => cb(0), FRAME_MS) as unknown as number)
  vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id))
})

afterEach(() => {
  resetGrowthTurnsForTests()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

/** The next frame and the timer task after it. */
const aFrame = () => vi.advanceTimersByTimeAsync(FRAME_MS + 1)

/** A chat whose step records its name and starts (returns true) unless told to wait. */
function chat(name: string, log: string[], starts = () => true) {
  const owner = {}
  return { owner, step: () => { log.push(name); return starts() } }
}

describe('growth turns', () => {
  it('runs a step after one frame, as a task after it', async () => {
    const log: string[] = []
    const a = chat('a', log)
    takeGrowthTurn(a.owner, 'a:0', a.step)
    expect(log).toEqual([])
    await vi.advanceTimersByTimeAsync(FRAME_MS - 1)
    expect(log).toEqual([])
    await aFrame()
    expect(log).toEqual(['a'])
  })

  it('lets one chat step at a time, in the order they asked', async () => {
    const log: string[] = []
    const [a, b, c] = ['a', 'b', 'c'].map((n) => chat(n, log))
    const releaseA = takeGrowthTurn(a!.owner, 'a:0', a!.step)
    const releaseB = takeGrowthTurn(b!.owner, 'b:0', b!.step)
    takeGrowthTurn(c!.owner, 'c:0', c!.step)
    await aFrame()
    await aFrame()
    expect(log).toEqual(['a']) // b waits while a holds its turn
    releaseA()
    await aFrame()
    expect(log).toEqual(['a', 'b'])
    releaseB()
    await aFrame()
    expect(log).toEqual(['a', 'b', 'c'])
  })

  it('gives the turn on when a chat leaves the queue before its turn, and runs a later ask', async () => {
    const log: string[] = []
    const [a, b, c] = ['a', 'b', 'c'].map((n) => chat(n, log))
    const releaseA = takeGrowthTurn(a!.owner, 'a:0', a!.step)
    const releaseB = takeGrowthTurn(b!.owner, 'b:0', b!.step)
    releaseB()
    await aFrame()
    releaseA()
    await aFrame()
    expect(log).toEqual(['a']) // b left: nothing more runs
    takeGrowthTurn(c!.owner, 'c:0', c!.step)
    await aFrame()
    expect(log).toEqual(['a', 'c'])
  })

  it('keeps a held turn when the step effect runs again for the same step, and runs nothing twice', async () => {
    const log: string[] = []
    const [a, b] = ['a', 'b'].map((n) => chat(n, log))
    let releaseA = takeGrowthTurn(a!.owner, 'a:0', a!.step)
    takeGrowthTurn(b!.owner, 'b:0', b!.step)
    await aFrame()
    expect(log).toEqual(['a'])
    // The effect's cleanup, then the same effect again (new parts came in, the step not drawn yet).
    releaseA()
    releaseA = takeGrowthTurn(a!.owner, 'a:0', a!.step)
    await aFrame()
    await aFrame()
    expect(log).toEqual(['a']) // a still holds: b has not stepped in beside it, a did not run again
    // Its step drawn: the effect runs for the next step and a goes to the back.
    releaseA()
    takeGrowthTurn(a!.owner, 'a:1', a!.step)
    await aFrame()
    expect(log).toEqual(['a', 'b'])
  })

  it('keeps a queued chat in its place when its effect runs again', async () => {
    const log: string[] = []
    const [a, b, c] = ['a', 'b', 'c'].map((n) => chat(n, log))
    const releaseA = takeGrowthTurn(a!.owner, 'a:0', a!.step)
    const releaseB = takeGrowthTurn(b!.owner, 'b:0', b!.step)
    takeGrowthTurn(c!.owner, 'c:0', c!.step)
    releaseB()
    const releaseB2 = takeGrowthTurn(b!.owner, 'b:0', b!.step)
    await aFrame()
    releaseA()
    await aFrame()
    expect(log).toEqual(['a', 'b']) // b ahead of c still
    releaseB2()
    await aFrame()
    expect(log).toEqual(['a', 'b', 'c'])
  })

  it('lets the turn go at once when the step did not start, and a first ask goes ahead of the rest', async () => {
    const log: string[] = []
    let still = false
    const a = chat('a', log, () => still)
    const [b, c] = ['b', 'c'].map((n) => chat(n, log))
    takeGrowthTurn(a.owner, 'a:0', a.step)
    const releaseB = takeGrowthTurn(b!.owner, 'b:0', b!.step)
    takeGrowthTurn(c!.owner, 'c:0', c!.step)
    await aFrame()
    expect(log).toEqual(['a']) // it was scrolling: no step, the turn goes
    await aFrame()
    expect(log).toEqual(['a', 'b'])
    still = true
    takeGrowthTurn(a.owner, 'a:0', a.step, { first: true }) // back from its pause
    await aFrame()
    expect(log).toEqual(['a', 'b']) // first, but never in place of a turn b holds
    releaseB()
    await aFrame()
    expect(log).toEqual(['a', 'b', 'a']) // ahead of c, which asked first
  })

  it('keeps a paused chat first when its effect runs again during the pause', async () => {
    const log: string[] = []
    let still = false
    const a = chat('a', log, () => still)
    const [b, c] = ['b', 'c'].map((n) => chat(n, log))
    const releaseA = takeGrowthTurn(a.owner, 'a:0', a.step)
    const releaseB = takeGrowthTurn(b!.owner, 'b:0', b!.step)
    takeGrowthTurn(c!.owner, 'c:0', c!.step)
    await aFrame()
    expect(log).toEqual(['a']) // paused: the turn goes
    await aFrame()
    expect(log).toEqual(['a', 'b']) // b steps during the pause
    // New parts came in during the pause: the effect cleans up (its timer gone) and asks again plainly.
    releaseA()
    still = true
    takeGrowthTurn(a.owner, 'a:0', a.step)
    releaseB()
    await aFrame()
    expect(log).toEqual(['a', 'b', 'a']) // still ahead of c
  })

  it('is safe to let go twice, and a late let-go frees no later holder', async () => {
    const log: string[] = []
    const [a, b, c] = ['a', 'b', 'c'].map((n) => chat(n, log))
    const releaseA = takeGrowthTurn(a!.owner, 'a:0', a!.step)
    await aFrame()
    releaseA()
    releaseA()
    takeGrowthTurn(b!.owner, 'b:0', b!.step)
    takeGrowthTurn(c!.owner, 'c:0', c!.step)
    await aFrame()
    expect(log).toEqual(['a', 'b'])
    releaseA()
    await aFrame()
    expect(log).toEqual(['a', 'b']) // b still holds
  })

  it('gives the turn on, not away, when a queued chat leaves while another holds it', async () => {
    const log: string[] = []
    const [a, b, c] = ['a', 'b', 'c'].map((n) => chat(n, log))
    takeGrowthTurn(a!.owner, 'a:0', a!.step)
    const releaseB = takeGrowthTurn(b!.owner, 'b:0', b!.step)
    takeGrowthTurn(c!.owner, 'c:0', c!.step)
    await aFrame()
    releaseB()
    await aFrame()
    await aFrame()
    expect(log).toEqual(['a']) // a still holds: c does not start beside it
  })

  it('lets a turn held too long go, so one stuck step does not stop the page', async () => {
    const log: string[] = []
    const [a, b] = ['a', 'b'].map((n) => chat(n, log))
    takeGrowthTurn(a!.owner, 'a:0', a!.step)
    takeGrowthTurn(b!.owner, 'b:0', b!.step)
    await aFrame()
    await vi.advanceTimersByTimeAsync(TURN_MAX_MS - 100)
    expect(log).toEqual(['a'])
    await vi.advanceTimersByTimeAsync(100 + FRAME_MS + 1)
    expect(log).toEqual(['a', 'b'])
    // Its effect runs again for the step it started: that step is not run a second time.
    takeGrowthTurn(a!.owner, 'a:0', a!.step)
    await vi.advanceTimersByTimeAsync(TURN_MAX_MS + FRAME_MS + 1)
    expect(log).toEqual(['a', 'b'])
  })
})
