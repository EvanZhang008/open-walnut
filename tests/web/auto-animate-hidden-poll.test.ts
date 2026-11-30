/**
 * auto-animate's position poll holds no frame callbacks while the page is hidden (web/patches/).
 *
 * Every child of an auto-animated parent (Home's session strip, web/src/pages/MainPage.tsx) is
 * polled every two seconds through `lowPriority`, which falls back to requestAnimationFrame when
 * there is no requestIdleCallback, as in WebKit (the Mac app, Safari). A hidden or occluded
 * WKWebView draws no frames and keeps every frame callback until it shows again, so the poll left
 * one more callback (and the child it names) per child every two seconds for as long as the
 * window stayed hidden. 2026-11-30, the Org page soak in Playwright's WebKit with the page hidden:
 * the held callbacks grew from 6 to 100 in three minutes, nearly all of them this poll.
 *
 * The patch skips the poll while the page is hidden and keeps at most one read waiting per child.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
// linkedom is in the repo root's node_modules (a transitive dependency), as dom-setup.ts reads it.
import { parseHTML } from '../../node_modules/linkedom/esm/index.js'

const { document } = parseHTML('<!DOCTYPE html><html><head></head><body><div id="strip"></div></body></html>')
let hidden = true
const frames: FrameRequestCallback[] = []
class NoopObserver { observe() {} unobserve() {} disconnect() {} }

const saved: Record<string, unknown> = {}
const setGlobal = (name: string, value: unknown) => {
  saved[name] = (globalThis as Record<string, unknown>)[name]
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
}

describe('auto-animate position poll on a hidden page', () => {
  let strip: HTMLElement
  beforeAll(async () => {
    vi.useFakeTimers()
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (hidden ? 'hidden' : 'visible') })
    const proto = Object.getPrototypeOf(document.createElement('div')) as { getBoundingClientRect?: () => unknown }
    proto.getBoundingClientRect ??= () => ({ top: 0, left: 0, width: 100, height: 100, right: 100, bottom: 100 })
    // The window the library reads: only what it touches.
    setGlobal('window', { ResizeObserver: NoopObserver, matchMedia: () => ({ matches: false }), addEventListener() {}, scrollX: 0, scrollY: 0 })
    setGlobal('document', document)
    setGlobal('ResizeObserver', NoopObserver)
    setGlobal('IntersectionObserver', NoopObserver)
    setGlobal('MutationObserver', NoopObserver)
    setGlobal('getComputedStyle', () => ({ position: 'relative' }))
    // WebKit: no requestIdleCallback, and a hidden page never runs a frame callback.
    setGlobal('requestIdleCallback', undefined)
    setGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb))
    strip = document.getElementById('strip') as unknown as HTMLElement
    for (let i = 0; i < 3; i += 1) strip.appendChild(document.createElement('section'))
    const { autoAnimate } = await import('../../web/node_modules/@formkit/auto-animate/index.mjs')
    autoAnimate(strip)
  })
  afterAll(() => {
    vi.useRealTimers()
    for (const [name, value] of Object.entries(saved)) Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
  })

  it('queues no frame callback while the page is hidden', () => {
    vi.advanceTimersByTime(60_000)
    expect(frames.length).toBe(0)
  })

  it('once shown, keeps at most one position read waiting per child', () => {
    hidden = false
    vi.advanceTimersByTime(60_000)
    // The parent and its three children are polled; the frames never run here, so a poll that
    // queued one per tick would hold 120.
    expect(frames.length).toBe(4)
    // The frame runs: the child's next tick queues its next read.
    for (const cb of frames.splice(0)) cb(0)
    vi.advanceTimersByTime(2_000)
    expect(frames.length).toBe(4)
  })
})
