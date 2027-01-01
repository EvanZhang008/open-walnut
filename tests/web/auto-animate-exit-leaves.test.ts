/**
 * A child an auto-animated parent lost always leaves the page (web/patches/): the library puts a
 * removed element back in the document to play its exit, and only the end of that exit takes it out.
 *
 * An exit that could not start, or was cancelled, left it there for good: a chat column that closed
 * while it was still sliding stood beside the live one, its composer took typed words and its Send
 * did nothing, for React had let go of it. Two ways in, both held here: the exit threw (the element
 * was sliding, and the library read the place of a positioned ancestor it never recorded), and the
 * exit was cancelled (the strip's animation turned off in the middle of it).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { startAutoAnimateEnv, type AutoAnimateEnv } from './helpers/auto-animate-env'

type Change = { target: Element; addedNodes: Element[]; removedNodes: Element[]; previousSibling: Element | null; nextSibling: Element | null }

/** An animation that ends only when the test says so. */
class HeldAnimation {
  static all: HeldAnimation[] = []
  playState = 'running'
  private heard = new Map<string, Array<() => void>>()
  constructor() { HeldAnimation.all.push(this) }
  play() {}
  cancel() { if (this.playState === 'running') { this.playState = 'idle'; this.say('cancel') } }
  finish() { if (this.playState === 'running') { this.playState = 'finished'; this.say('finish') } }
  addEventListener(type: string, cb: () => void) { this.heard.set(type, [...(this.heard.get(type) ?? []), cb]) }
  private say(type: string) { for (const cb of this.heard.get(type) ?? []) cb() }
}

let env: AutoAnimateEnv
let changed: (changes: Change[]) => void
let controller: { enable: () => void; disable: () => void }
let throwOnExit = false
const saved = { MutationObserver: globalThis.MutationObserver, Animation: globalThis.Animation, Element: globalThis.Element, HTMLElement: globalThis.HTMLElement, HTMLBodyElement: globalThis.HTMLBodyElement }

beforeEach(async () => {
  vi.resetModules()
  HeldAnimation.all = []
  throwOnExit = false
  env = startAutoAnimateEnv({ hidden: () => false })
  const view = env.strip.ownerDocument.defaultView as unknown as { HTMLElement: typeof HTMLElement; Element: typeof Element }
  class Never {}
  Object.assign(globalThis, {
    MutationObserver: class { constructor(cb: typeof changed) { changed = cb } observe() {} disconnect() {} },
    Animation: HeldAnimation, Element: view.Element, HTMLElement: view.HTMLElement, HTMLBodyElement: Never,
  })
  // The strip's positioned ancestor is not the strip itself, and the library keeps no place for it.
  vi.stubGlobal('getComputedStyle', (el: Element) => ({ position: el === env.strip ? 'static' : 'relative', borderTopWidth: '0px', borderLeftWidth: '0px', getPropertyValue: () => 'border-box' }))
  vi.stubGlobal('innerHeight', 800)
  Object.assign(env.strip.ownerDocument.documentElement, { clientHeight: 800, clientWidth: 1280 })
  const { autoAnimate } = await import('../../web/node_modules/@formkit/auto-animate/index.mjs')
  controller = autoAnimate(env.strip, ((_el: Element, action: string) => {
    if (throwOnExit && action === 'remove') throw new Error('no exit')
    return {} as KeyframeEffect
  }) as never)
  await vi.advanceTimersByTimeAsync(100)
})
afterEach(() => { env.stop(); vi.unstubAllGlobals(); Object.assign(globalThis, saved) })

/** The page takes a child out, as React does, and the library hears of it. */
function takeOut(el: Element) {
  const change: Change = { target: env.strip, addedNodes: [], removedNodes: [el], previousSibling: el.previousElementSibling, nextSibling: el.nextElementSibling }
  el.remove()
  changed([change])
}
/** The strip changed beside its children (another column came in), so every child slides. */
const slideAll = () => changed([{ target: env.strip, addedNodes: [env.strip.children[2]], removedNodes: [], previousSibling: null, nextSibling: null }])

describe('a removed child leaves the page', () => {
  it('after its exit ends', () => {
    const el = env.strip.children[1]
    takeOut(el)
    expect([...env.strip.children].includes(el)).toBe(true)
    HeldAnimation.all.at(-1)!.finish()
    expect([...env.strip.children].includes(el)).toBe(false)
  })

  it('when it was still sliding as it was removed', () => {
    const el = env.strip.children[1]
    slideAll()
    expect(HeldAnimation.all.length).toBeGreaterThan(0)
    takeOut(el)
    HeldAnimation.all.at(-1)!.finish()
    expect([...env.strip.children].includes(el)).toBe(false)
  })

  it('when its exit is cancelled', () => {
    const el = env.strip.children[1]
    takeOut(el)
    controller.disable()
    expect([...env.strip.children].includes(el)).toBe(false)
  })

  it('when its exit cannot start', () => {
    const el = env.strip.children[1]
    throwOnExit = true
    expect(() => takeOut(el)).toThrow('no exit')
    expect([...env.strip.children].includes(el)).toBe(false)
  })
})
