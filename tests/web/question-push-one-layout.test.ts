/**
 * Opening a question page lays the page out once, in the frame that shows it (C38,
 * tests/e2e/browser/session-thread-perf.spec.ts).
 *
 * Until 2026-12-26 a push laid it out two or three times inside React's commit: the focused row it
 * removed made Chromium lay out a half changed page, the selected-word echo read the selection from
 * that row's focusout, and the header and the sliver measured themselves in layout effects. Each
 * change of the sliver's room also restyled the whole question map, because the number was an
 * inherited custom property on the frame. Held here:
 *  - before-paint.ts runs its asks once, in the next frame, in order; one made by the drawing of
 *    another runs inside it; one taken back does not run; a hidden page, which gets no frames, does
 *    not wait;
 *  - the echo reads nothing in a focus event, and once in the frame after it;
 *  - the numbers that change with every push are registered not inherited, and only the boxes that
 *    are given one read it.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { parseHTML } from 'linkedom'

const { window: win, document: doc } = parseHTML('<!DOCTYPE html><html><head></head><body><button>row</button></body></html>')
const g = globalThis as unknown as Record<string, unknown>
Object.assign(g, { window: win, document: doc, Node: win.Node, Element: win.Element, HTMLElement: win.HTMLElement, Event: win.Event })
let visibility = 'visible'
Object.defineProperty(doc, 'visibilityState', { configurable: true, get: () => visibility })

let frames: Array<{ id: number; run: () => void }> = []
let nextId = 1
const raf = (run: () => void): number => { const id = nextId++; frames.push({ id, run }); return id }
const caf = (id: number): void => { frames = frames.filter((f) => f.id !== id) }
Object.assign(g, { requestAnimationFrame: raf, cancelAnimationFrame: caf })
const frame = (): void => { const now = frames; frames = []; for (const f of now) f.run() }

const { beforePaint, runBeforePaint } = await import('../../web/src/utils/before-paint')
const { subscribeEcho } = await import('../../web/src/utils/selection-echo')

beforeEach(() => { frame(); visibility = 'visible' })

describe('before-paint', () => {
  it('runs every ask of a frame once, in order, in one frame', () => {
    const ran: string[] = []
    beforePaint(() => ran.push('a'))
    beforePaint(() => ran.push('b'))
    expect(ran).toEqual([])
    expect(frames).toHaveLength(1)
    frame()
    expect(ran).toEqual(['a', 'b'])
    frame()
    expect(ran).toEqual(['a', 'b'])
  })

  it('runs an ask made inside another at once, and the rest after one that throws', () => {
    const ran: string[] = []
    beforePaint(() => { beforePaint(() => ran.push('inner')); ran.push('outer') })
    beforePaint(() => { throw new Error('test') })
    beforePaint(() => ran.push('last'))
    frame()
    expect(ran).toEqual(['inner', 'outer', 'last'])
    expect(frames).toHaveLength(0)
  })

  it('forgets an ask taken back', () => {
    const run = vi.fn()
    beforePaint(run)()
    frame()
    expect(run).not.toHaveBeenCalled()
  })

  it('runs what waits now when asked to, and not again in the frame', () => {
    const run = vi.fn()
    beforePaint(run)
    runBeforePaint()
    expect(run).toHaveBeenCalledTimes(1)
    frame()
    expect(run).toHaveBeenCalledTimes(1)
  })

  it('does not wait in a hidden page', () => {
    visibility = 'hidden'
    const run = vi.fn()
    beforePaint(run)
    expect(run).toHaveBeenCalledTimes(1)
    expect(frames).toHaveLength(0)
  })
})

describe('the selected-word echo', () => {
  it('reads the selection in the frame after a focus change, not in its event', () => {
    const read = vi.fn(() => null)
    ;(doc as unknown as { getSelection: () => null }).getSelection = read
    const stop = subscribeEcho(() => {})
    const row = doc.querySelector('button')!
    row.dispatchEvent(new win.Event('focusout', { bubbles: true }))
    row.dispatchEvent(new win.Event('focusin', { bubbles: true }))
    expect(read).not.toHaveBeenCalled()
    frame()
    expect(read).toHaveBeenCalledTimes(1)
    stop()
  })
})

describe('the numbers a push changes', () => {
  const STYLES = path.resolve(import.meta.dirname, '../../web/src/styles')
  const css = fs.readdirSync(STYLES).filter((f) => f.endsWith('.css'))
    .map((f) => fs.readFileSync(path.join(STYLES, f), 'utf8')).join('\n').replace(/\/\*[\s\S]*?\*\//g, '')
  /** The last class of each selector whose rule reads `name`. */
  const readers = (name: string): string[] => {
    const out = new Set<string>()
    for (const m of css.matchAll(/([^{};]+)\{([^{}]*)\}/g)) {
      if (!new RegExp(`var\\(\\s*${name}(?![\\w-])`).test(m[2]!)) continue
      const last = m[1]!.trim().split(/[\s>+~]+(?![^(]*\))/).pop()!
      out.add(/^\.[\w-]+/.exec(last)?.[0] ?? last)
    }
    return [...out].sort()
  }

  // A new reader is given the number itself, where the box is drawn, then listed here.
  const GIVEN: Record<string, string[]> = {
    '--thread-sliver-room': ['.session-history', '.session-toc', '.thread-map'],
    '--history-left': ['.session-history'],
    '--thread-map-maxh': ['.thread-map-body', '.thread-map-overlay'],
  }
  for (const [name, boxes] of Object.entries(GIVEN)) {
    it(`${name} is not inherited, and only the boxes given it read it`, () => {
      expect(css).toMatch(new RegExp(`@property\\s+${name}\\s*\\{[^}]*inherits:\\s*false`))
      expect(readers(name)).toEqual(boxes)
    })
  }
})
