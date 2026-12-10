/**
 * A disabled auto-animate parent reads no position (web/patches/): no poll, no resize or
 * intersection read, no debounced read; enable() reads every child again, once.
 *
 * Home's session strip (web/src/pages/MainPage.tsx) is disabled while Home is held behind another
 * route. Before the patch only the animation obeyed `enabled`: the two-second poll and the
 * observers kept calling getBoundingClientRect on the hidden strip, and each read laid out the
 * whole page while the page in front drew its chats (2026-12-10: about 950 ms of forced layout in
 * one Home to Org on the user's page weight, app-responsiveness-budget.spec.ts).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { startAutoAnimateEnv, type AutoAnimateEnv } from './helpers/auto-animate-env'

const sightings: Array<() => void> = []
let reads = 0
class SeenObserver {
  constructor(private cb: () => void) {}
  observe() { sightings.push(this.cb) }
  unobserve() {}
  disconnect() {}
}

let env: AutoAnimateEnv

/** Runs every timer and frame callback a stretch of time asks for, and every intersection report
 *  (a read waits a microtask for the element's animation, so the async clock). */
async function live(ms: number) {
  for (let t = 0; t < ms; t += 500) {
    await vi.advanceTimersByTimeAsync(500)
    for (const cb of env.frames.splice(0)) cb(0)
    // Each report after an observer's first one asks for a read (the library skips the first).
    for (const cb of sightings) { cb(); cb() }
  }
}

describe('a disabled auto-animate parent', () => {
  let controller: { enable: () => void; disable: () => void }
  beforeAll(async () => {
    env = startAutoAnimateEnv({ hidden: () => false, IntersectionObserver: SeenObserver })
    const box = () => { reads += 1; return { top: 0, left: 0, width: 100, height: 100, right: 100, bottom: 100 } }
    for (const el of [env.strip, ...env.strip.children]) Object.defineProperty(el, 'getBoundingClientRect', { configurable: true, value: box })
    const { autoAnimate } = await import('../../web/node_modules/@formkit/auto-animate/index.mjs')
    controller = autoAnimate(env.strip)
    await live(5_000)
  })
  afterAll(() => env.stop())

  it('reads positions while enabled (the poll and the observers run)', async () => {
    reads = 0
    await live(10_000)
    expect(reads).toBeGreaterThan(0)
  })

  it('reads none while disabled, whatever the poll and the observers report', async () => {
    controller.disable()
    await live(1_000)
    reads = 0
    await live(60_000)
    expect(reads).toBe(0)
  })

  it('reads the parent and each child once when enabled again', async () => {
    reads = 0
    controller.enable()
    await vi.advanceTimersByTimeAsync(0)
    expect(reads).toBe(4)
  })

  it('polls again once enabled (disable stopped the poll)', async () => {
    sightings.length = 0 // the poll alone, no intersection report
    reads = 0
    await live(10_000)
    expect(reads).toBeGreaterThanOrEqual(4)
  })
})
