/**
 * A background pass that reads the page's layout waits while a press is being served
 * (web/src/utils/press-served.ts): from the press until the task after the paint of the next frame
 * that starts after it, and on until a page switch it set off is drawn; at most PRESS_HOLD_MAX_MS.
 * One that ran between a switch's commit and its first frame laid the whole new page out there
 * (2026-12-14, WebKit, Org > Home on a 29,000 node page, about 1 to 2 switches in 30): the page
 * vitals layer census, a chat's window growth step, the release-offscreen-layers pass. Nothing is
 * dropped, only run later: typing still lets a chat's growth through between keys, and the census
 * still completes on a busy page.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'

// A switch's move not committed yet, and the commit of one not drawn yet.
let moving = false
let committedAt: number | null = null
/** When the press began that made the move (null: just now, so its bound never comes). */
let movedAt: number | null = null
vi.mock('../../web/src/utils/page-switch-latency', () => ({ switchMoving: () => moving, switchMovedAt: () => (moving ? movedAt ?? performance.now() : null), switchCommittedAt: () => committedAt }))
vi.mock('../../web/src/hooks/useExperimental', () => ({ useExperimental: () => true, useExperimentalFlags: () => ({}), experimentalOn: () => true }))

import { installPressServed, pressOrSwitchHeld, pressServing, pressed, PRESS_HOLD_MAX_MS, resetPressServedForTests, whenPressServed, whenSwitchOver } from '../../web/src/utils/press-served'
import { resetGrowthTurnsForTests, takeGrowthTurn } from '../../web/src/components/sessions/growth-turns'
import { collectLayerCandidates } from '../../web/src/utils/page-layer-candidates'
import { releaseRows, type FrameClock } from '../../web/src/components/sessions/release-offscreen-layers'

const FRAME_MS = 16

beforeAll(() => {
  const dom = parseHTML('<html><body></body></html>')
  Object.assign(globalThis, { window: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement, Element: dom.window.Element })
  Object.assign(document, { getSelection: () => null })
})

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance', 'Date'] })
  // A frame every FRAME_MS (its callbacks), as a timer.
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => setTimeout(() => cb(performance.now()), FRAME_MS) as unknown as number)
  vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id))
  moving = false
  committedAt = null
  movedAt = null
})

afterEach(() => {
  resetPressServedForTests()
  resetGrowthTurnsForTests()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

/** Time passes: frames every FRAME_MS, and the tasks after them. */
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms)

describe('a press being served', () => {
  it('holds from the press to the task after the next frame drawn after it, then runs what waited once each, one a frame', async () => {
    const log: string[] = []
    whenPressServed('growth turn', 'k', () => log.push('now'))
    expect(log, 'no press: at once').toEqual(['now'])
    pressed()
    expect(pressServing()).toBe(true)
    const key = {}
    whenPressServed('growth turn', key, () => log.push('first'))
    whenPressServed('growth turn', key, () => log.push('again'))
    whenPressServed('layer census', {}, () => log.push('other'))
    await wait(FRAME_MS - 1)
    expect(log, 'not before its frame').toEqual(['now'])
    await wait(FRAME_MS + 2)
    expect(log, 'once per key (the last asked), in the order first asked').toEqual(['now', 'again'])
    expect(pressServing(), 'one still waits: a pass asking now goes behind it').toBe(true)
    expect(pressOrSwitchHeld(), 'though no press or switch holds').toBe(false)
    await wait(FRAME_MS + 2)
    expect(log, 'the next one, a frame later').toEqual(['now', 'again', 'other'])
    expect(pressServing()).toBe(false)
  })

  it('a press after its frame was asked for holds on to a frame asked for after that press', async () => {
    pressed()
    // A frame callback asked for after the watch's own presses again, inside that frame.
    requestAnimationFrame(() => pressed())
    await wait(FRAME_MS + 2)
    expect(pressServing(), 'the frame painted may not show what the second press did').toBe(true)
    await wait(FRAME_MS + 2)
    expect(pressServing()).toBe(false)
  })

  it('a switch it made holds it on until the switch commits, at most PRESS_HOLD_MAX_MS from the press', async () => {
    const log: string[] = []
    pressed()
    moving = true
    whenPressServed('layer release', {}, () => log.push('ran'))
    await wait(10 * FRAME_MS)
    expect(log, 'the switch has not committed').toEqual([])
    moving = false
    await wait(2 * FRAME_MS + 2)
    expect(log, 'committed (and no commit waits to be drawn): served').toEqual(['ran'])
    pressed()
    moving = true
    whenPressServed('layer release', {}, () => log.push('stuck'))
    await wait(PRESS_HOLD_MAX_MS - 2 * FRAME_MS)
    expect(log).toEqual(['ran'])
    await wait(2 * FRAME_MS + 2)
    expect(log, 'a switch that never commits starves nothing past the bound').toEqual(['ran', 'stuck'])
  })

  it('a switch committed holds from its commit until its page is drawn, at most PRESS_HOLD_MAX_MS from the commit', async () => {
    const log: string[] = []
    // A slow switch: its press at 0, its move held to the bound, its commit at 2,500, drawn at 3,300.
    pressed()
    moving = true
    whenPressServed('growth turn', {}, () => log.push('before the commit'))
    await wait(PRESS_HOLD_MAX_MS + 2)
    expect(log, 'held to the bound from the press, then run').toEqual(['before the commit'])
    await wait(500)
    moving = false
    committedAt = performance.now()
    expect(pressServing(), 'committed, not drawn: served from its commit, with no press of its own').toBe(true)
    whenPressServed('growth turn', {}, () => log.push('after the draw'))
    await wait(800)
    expect(log).toEqual(['before the commit'])
    committedAt = null
    await wait(FRAME_MS + 2)
    expect(log, 'drawn: run').toEqual(['before the commit', 'after the draw'])
    // One that never draws: the bound from its commit.
    committedAt = performance.now()
    whenPressServed('growth turn', {}, () => log.push('never drawn'))
    await wait(PRESS_HOLD_MAX_MS - FRAME_MS)
    expect(log.length).toBe(2)
    await wait(FRAME_MS + 2)
    expect(log.at(-1), 'starves nothing past the bound from its commit').toBe('never drawn')
    expect(pressServing()).toBe(false)
  })

  it('a switch past its bound, still not drawn, holds nothing more: what waits runs one a frame, with no timer spinning', async () => {
    committedAt = performance.now()
    const log: string[] = []
    whenPressServed('growth turn', {}, () => log.push('a'))
    await wait(PRESS_HOLD_MAX_MS + 2)
    expect(log, 'its bound ran out').toEqual(['a'])
    // Still not drawn: a press now, and passes asking, are held by the press alone.
    pressed()
    whenPressServed('growth turn', {}, () => log.push('b'))
    whenPressServed('layer census', {}, () => log.push('c'))
    expect(vi.getTimerCount(), 'a frame and one bound, no timer at 0 ms again and again').toBeLessThanOrEqual(3)
    // A frame asked for before the press was in flight: the one after it serves the press.
    await wait(2 * FRAME_MS + 2)
    expect(log).toEqual(['a', 'b'])
    await wait(FRAME_MS + 2)
    expect(log).toEqual(['a', 'b', 'c'])
  })

  it('a window hidden while passes wait their turn runs them at once', async () => {
    installPressServed()
    let hidden = false
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden })
    const log: string[] = []
    pressed()
    for (const k of ['a', 'b', 'c']) whenPressServed('layer census', {}, () => log.push(k))
    await wait(FRAME_MS + 2)
    expect(log, 'one a frame while it shows').toEqual(['a'])
    hidden = true
    document.dispatchEvent(new window.Event('visibilitychange'))
    expect(log, 'hidden: the rest now').toEqual(['a', 'b', 'c'])
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => false })
  })

  it('a window whose frames stopped (hidden) still ends the hold at the bound', async () => {
    vi.stubGlobal('requestAnimationFrame', () => 0)
    const log: string[] = []
    pressed()
    whenPressServed('layer census', {}, () => log.push('ran'))
    await wait(PRESS_HOLD_MAX_MS - 1)
    expect(log).toEqual([])
    await wait(2)
    expect(log).toEqual(['ran'])
  })
})

describe('a pass due inside a press reads nothing until the press was served', () => {
  it('what waits for a page switch alone: at once with none, not held by a press, told once each in order when the switch is drawn', async () => {
    const log: string[] = []
    whenSwitchOver(() => log.push('none'))
    expect(log, 'no switch in flight: at once').toEqual(['none'])
    pressed()
    whenSwitchOver(() => log.push('press'))
    expect(log, 'a press alone holds no clock').toEqual(['none', 'press'])
    // The press moved the address to another page: its render is under way.
    moving = true
    const first = () => log.push('first')
    whenSwitchOver(first)
    // One that throws when its turn comes stops none of those behind it, nor a pass that waited for the press.
    whenSwitchOver(() => { throw new Error('a label that throws') })
    whenSwitchOver(() => log.push('second'))
    whenSwitchOver(first)
    whenPressServed('layer census', 'after-throw', () => log.push('pass'))
    await wait(300)
    expect(log, 'nothing while the switch renders').toEqual(['none', 'press'])
    // Committed, its page not drawn yet.
    moving = false
    committedAt = performance.now()
    await wait(100)
    expect(log, 'nor between its commit and its first frame').toEqual(['none', 'press'])
    committedAt = null
    await wait(FRAME_MS * 2)
    expect(log, 'drawn: each once, in the order first asked, the one that threw passed over; then the pass').toEqual(['none', 'press', 'first', 'second', 'pass'])
    await wait(PRESS_HOLD_MAX_MS)
    expect(log).toHaveLength(5)
    expect(vi.getTimerCount(), 'no timer left spinning').toBe(0)
  })

  it('what waits for a page switch is told at the bound of a switch that never commits, and at once in a window that hides', async () => {
    const log: string[] = []
    // No frame comes in this window, so only the bound's own timer can let a waiter go.
    vi.stubGlobal('requestAnimationFrame', () => 0)
    // A move with no press behind it (a link the page followed by itself) that never commits, made
    // 300 ms before anything waited for it: its bound is no whole second from now, which is when a
    // window with waiters and no bound looks again (NO_FRAME_MS).
    const sinceMove = 300
    moving = true
    movedAt = performance.now() - sinceMove
    whenSwitchOver(() => log.push('bound'))
    await wait(PRESS_HOLD_MAX_MS - sinceMove - 50)
    expect(log).toEqual([])
    await wait(100)
    expect(log, 'at PRESS_HOLD_MAX_MS from the move').toEqual(['bound'])
    // Another, and the window hides: no frame will say the switch is drawn.
    installPressServed()
    movedAt = performance.now()
    whenSwitchOver(() => log.push('hidden'))
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true })
    try {
      document.dispatchEvent(new window.Event('visibilitychange'))
      expect(log).toEqual(['bound', 'hidden'])
    } finally {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => false })
    }
  })

  it('a chat\'s window growth step', async () => {
    // When the step ran, and whether a pass would have had to wait then (in a waiter's own turn, not).
    const log: Array<{ at: number; held: boolean }> = []
    takeGrowthTurn({}, 'a:0', () => { log.push({ at: performance.now(), held: pressServing() }); return true })
    pressed()
    await wait(4 * FRAME_MS)
    expect(log, 'one step, after the frame the press made was drawn, where it may read').toEqual([{ at: expect.any(Number), held: false }])
    expect(log[0]!.at, 'in the task after that frame, not a frame later').toBeGreaterThanOrEqual(FRAME_MS)
    expect(log[0]!.at).toBeLessThan(2 * FRAME_MS)
  })

  it('a chat\'s window growth step waits for a switch the press made to commit, and then for its page to draw', async () => {
    const log: Array<{ at: number; held: boolean }> = []
    takeGrowthTurn({}, 'a:0', () => { log.push({ at: performance.now(), held: pressServing() }); return true })
    pressed()
    moving = true
    await wait(10 * FRAME_MS)
    expect(log, 'not committed: no step').toEqual([])
    moving = false
    committedAt = performance.now()
    await wait(10 * FRAME_MS)
    expect(log, 'committed, not drawn: no step').toEqual([])
    committedAt = null
    await wait(2 * FRAME_MS + 2)
    expect(log, 'drawn: one step, where it may read').toEqual([{ at: expect.any(Number), held: false }])
  })

  it('a chat\'s window growth goes on between keys typed every 100 ms', async () => {
    const log: Array<{ at: number; held: boolean }> = []
    let n = 0
    const owner = {}
    const ask = () => takeGrowthTurn(owner, `a:${n}`, () => { log.push({ at: performance.now(), held: pressServing() }); n++; queueMicrotask(() => { release(); release = ask() }); return true })
    let release = ask()
    const keys: number[] = []
    for (let k = 0; k < 10; k++) { keys.push(performance.now()); pressed(); await wait(100) }
    release()
    expect(log.filter((s) => s.held), 'no step while a press was served').toEqual([])
    const gaps = keys.map((at, i) => log.filter((s) => s.at > at && s.at < (keys[i + 1] ?? Infinity)).length)
    expect(gaps.every((g) => g >= 2), `steps between every two keys: ${gaps.join(', ')}`).toBe(true)
  })

  it('the page vitals layer census: no chunk while a press is served, and it completes on a busy page', async () => {
    const { document } = parseHTML(`<html><body>${'<div></div>'.repeat(6000)}</body></html>`)
    let reads = 0
    let readsInPress = 0
    // A press right after each chunk of 1,500 (page-layer-candidates.ts CHUNK): it lands between two.
    const win = { performance: { now: () => 0 }, getComputedStyle: () => {
      reads++
      if (pressServing()) readsInPress++
      if (reads % 1500 === 0) pressed()
      return { overflowX: 'visible', overflowY: 'visible', willChange: 'auto', transform: 'none', filter: 'none', position: 'static', getPropertyValue: () => '' }
    } } as unknown as Window
    let done = false
    pressed()
    void collectLayerCandidates(document as unknown as Document, win).then(() => { done = true })
    await wait(1)
    expect(reads, 'due in the press: no chunk').toBe(0)
    await wait(FRAME_MS + 2)
    expect(reads, 'served: one chunk, then a press before the next').toBe(1500)
    for (let k = 0; k < 20 && !done; k++) await wait(FRAME_MS)
    expect(done, 'completes with a press between every two chunks').toBe(true)
    expect(reads).toBe(6000)
    expect(readsInPress, 'no chunk ran while a press was served').toBe(0)
  })

  it('the release-offscreen-layers pass: no step reads the rows while a press is served', async () => {
    const box = document.createElement('div')
    let reads = 0
    let readsInPress = 0
    const rect = (top: number) => () => {
      reads++
      if (pressServing()) readsInPress++
      return { top, bottom: top + 600, height: 600, left: 0, right: 500, width: 500, x: 0, y: 0, toJSON() {} } as DOMRect
    }
    box.getBoundingClientRect = rect(0)
    Object.defineProperty(box, 'clientWidth', { get: () => 500 })
    Object.defineProperty(box, 'clientHeight', { get: () => 600 })
    Object.defineProperty(box, 'scrollHeight', { get: () => 20 * 600 })
    Object.defineProperty(box, 'scrollTop', { get: () => 0, set: () => {} })
    const rows = Array.from({ length: 20 }, (_, i) => {
      const r = document.createElement('div')
      r.setAttribute('data-message-id', `m${i}`)
      r.getBoundingClientRect = rect(1000 + i * 600)
      box.appendChild(r)
      return r
    })
    document.body.appendChild(box)
    let queue: Array<() => void> = []
    const clock: FrameClock = { request: (cb) => { queue.push(cb); return queue.length }, cancel: () => {} }
    const frame = () => { const now = queue; queue = []; now.forEach((cb) => cb()) }
    const taken = new Set<HTMLElement>()
    releaseRows(box, rows, () => false, (out) => out.forEach((r) => taken.add(r)), clock, 4)
    const first = reads
    expect(first, 'its first batch read as it started').toBeGreaterThan(0)
    pressed()
    for (let k = 0; k < 6; k++) frame()
    expect(readsInPress, 'no step read the rows while the press was served').toBe(0)
    await wait(FRAME_MS + 2)
    expect(pressServing()).toBe(false)
    while (queue.length > 0) frame()
    expect(reads, 'then it went on').toBeGreaterThan(first)
    expect(taken.size, 'to the end: every row went out once').toBe(20)
    expect(rows.filter((r) => r.hasAttribute('data-layer-release')), 'and came back').toEqual([])
    box.remove()
  })
})
