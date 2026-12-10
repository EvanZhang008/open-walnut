/**
 * The page auto-animate reads, for its unit tests (web/patches/): a linkedom strip of three
 * children, fake timers, WebKit's frame callbacks (no requestIdleCallback; callbacks wait in
 * `frames` until a test runs them) and only the window parts the library touches. Load the library
 * after `start()`: it reads `window` and `document` once, when it loads.
 */
import { vi } from 'vitest'
// linkedom is in the repo root's node_modules (a transitive dependency), as dom-setup.ts reads it.
import { parseHTML } from '../../../node_modules/linkedom/esm/index.js'

export class NoopObserver { observe() {} unobserve() {} disconnect() {} }

export interface AutoAnimateEnv {
  strip: HTMLElement
  frames: FrameRequestCallback[]
  /** Puts back every global the env set, and the real timers. */
  stop: () => void
}

export function startAutoAnimateEnv(opts: { hidden: () => boolean; IntersectionObserver?: unknown }): AutoAnimateEnv {
  const { document } = parseHTML('<!DOCTYPE html><html><head></head><body><div id="strip"></div></body></html>')
  const frames: FrameRequestCallback[] = []
  const saved: Record<string, unknown> = {}
  const setGlobal = (name: string, value: unknown) => {
    saved[name] = (globalThis as Record<string, unknown>)[name]
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
  }
  vi.useFakeTimers()
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (opts.hidden() ? 'hidden' : 'visible') })
  const proto = Object.getPrototypeOf(document.createElement('div')) as { getBoundingClientRect?: () => unknown }
  proto.getBoundingClientRect ??= () => ({ top: 0, left: 0, width: 100, height: 100, right: 100, bottom: 100 })
  setGlobal('window', { ResizeObserver: NoopObserver, matchMedia: () => ({ matches: false }), addEventListener() {}, scrollX: 0, scrollY: 0 })
  setGlobal('document', document)
  setGlobal('ResizeObserver', NoopObserver)
  setGlobal('IntersectionObserver', opts.IntersectionObserver ?? NoopObserver)
  setGlobal('MutationObserver', NoopObserver)
  setGlobal('getComputedStyle', () => ({ position: 'relative' }))
  // WebKit: no requestIdleCallback, and a hidden page never runs a frame callback.
  setGlobal('requestIdleCallback', undefined)
  setGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb))
  const strip = document.getElementById('strip') as unknown as HTMLElement
  for (let i = 0; i < 3; i += 1) strip.appendChild(document.createElement('section'))
  return {
    strip,
    frames,
    stop: () => {
      vi.useRealTimers()
      for (const [name, value] of Object.entries(saved)) Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
    },
  }
}
