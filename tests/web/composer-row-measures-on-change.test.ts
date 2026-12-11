/**
 * The composer's controls row is measured on a draw that changed it, never on one that did not.
 * The session panel builds the row's `controls` anew on every draw, and the row measured itself in
 * a layout effect each time: its reads (getBoundingClientRect) made the browser do, inside the
 * commit, the style and layout of everything else the commit changed. A message sent into a
 * 620-row chat paid 40 to 60 ms there, on the bubble and again on the server's answer (2026-11-29,
 * tests/e2e/browser/send-long-chat-budget.spec.ts). A control whose words change is still measured before the paint.
 *
 * Nor is it measured on a return to its page when nothing changed while it was away: hidden Home
 * keeps its size, and each of its chats measured its row twice on every return to Home (2026-12-11,
 * page-switch-budget.spec.ts: four chats 0.8 s in WebKit on a dev host). A change of its room
 * while away, or a measure whose frame came while away, is measured in the commit that shows it again.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act } from '../../web/node_modules/react/index.js'
import { createRoot, type Root } from '../../web/node_modules/react-dom/client.js'

class InertResizeObserver {
  constructor(_cb: ResizeObserverCallback) {}
  observe() {}
  unobserve() {}
  disconnect() {}
}

const g = globalThis as unknown as Record<string, unknown>
const saved: Record<string, unknown> = {}
const GLOBALS = ['window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node', 'MutationObserver', 'ResizeObserver',
  'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame', 'IS_REACT_ACT_ENVIRONMENT']

let doc: Document
let root: Root
let reads = 0
/** Reads of anything but the row's own box (`.chat-input-controls`): a measure of the row, not the
 *  width check a kept start makes (kept-fit.ts standsAt reads only the row's box). */
let measureReads = 0

beforeAll(() => {
  const { window, document } = parseHTML('<!doctype html><html><body></body></html>')
  for (const k of GLOBALS) saved[k] = g[k]
  const w = window as unknown as Record<string, unknown>
  w.matchMedia ??= () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })
  w.getComputedStyle = () => ({ display: 'flex', flexDirection: 'row', flexWrap: 'nowrap', columnGap: '4px', paddingLeft: '0', paddingRight: '0', position: 'static' })
  // Frames never come: only a measure made inside the commit is counted.
  w.requestAnimationFrame = () => 0
  w.cancelAnimationFrame = () => {}
  const proto = (w.Element as { prototype: Record<string, unknown> }).prototype
  proto.getBoundingClientRect = function (this: Element) { reads++; if (!this.classList?.contains('chat-input-controls')) measureReads++; return { x: 0, y: 0, top: 0, left: 0, bottom: 20, right: 60, width: 60, height: 20 } }
  Object.assign(g, {
    window, document, navigator: w.navigator ?? { userAgent: 'node' },
    HTMLElement: w.HTMLElement, Element: w.Element, Node: w.Node, MutationObserver: w.MutationObserver,
    ResizeObserver: InertResizeObserver, getComputedStyle: w.getComputedStyle,
    requestAnimationFrame: w.requestAnimationFrame, cancelAnimationFrame: w.cancelAnimationFrame,
    IS_REACT_ACT_ENVIRONMENT: true,
  })
  doc = document as unknown as Document
})

afterAll(() => {
  act(() => root?.unmount())
  for (const k of GLOBALS) g[k] = saved[k]
})

describe('the composer controls row measures only a draw that changed it', () => {
  it('a new but equal controls list is not measured; a pill whose words changed is', async () => {
    const { ComposerControlsBar } = await import('../../web/src/components/chat/ComposerControlsBar')
    // As the panel draws them: a new array and new elements on every draw.
    const controls = (model: string) => [
      { id: 'model', name: 'Model', priority: 1, node: createElement('button', { type: 'button' }, model) },
      { id: 'mode', name: 'Mode', priority: 2, node: createElement('button', { type: 'button' }, 'Bypass') },
    ]
    const draw = (model: string, hint?: string) => createElement('div', { className: 'chat-input-controls' },
      createElement(ComposerControlsBar, { controls: controls(model) }),
      createElement('span', { className: 'chat-input-controls-spacer' }),
      hint ? createElement('span', { className: 'chat-recall-hint' }, hint) : null)
    const host = doc.createElement('div')
    doc.body.appendChild(host)
    root = createRoot(host)
    await act(async () => { root.render(draw('Fable 5.1')) })
    expect(reads, 'the first draw is measured').toBeGreaterThan(0)

    for (let i = 0; i < 3; i++) {
      reads = 0
      await act(async () => { root.render(draw('Fable 5.1')) })
      expect(reads, `draw ${i + 1} changed nothing on the row`).toBe(0)
    }

    reads = 0
    await act(async () => { root.render(draw('Opus 5.5 with a longer name')) })
    expect(reads, 'the model pill\'s words changed: measured before the paint').toBeGreaterThan(0)

    // The row's other items take room from the bar (rowRoom): the recall hint appearing, or its
    // words changing, is measured before the paint too; drawn again unchanged, it is not.
    reads = 0
    await act(async () => { root.render(draw('Opus 5.5 with a longer name', '2 of 15 back')) })
    expect(reads, 'the recall hint appeared on the row').toBeGreaterThan(0)
    reads = 0
    await act(async () => { root.render(draw('Opus 5.5 with a longer name', '3 of 15 back')) })
    expect(reads, 'the recall hint\'s words changed').toBeGreaterThan(0)
    reads = 0
    await act(async () => { root.render(draw('Opus 5.5 with a longer name', '3 of 15 back')) })
    expect(reads, 'the same row drawn again').toBe(0)
  })

  it('a return to its page measures nothing that did not change while away, and what did change', async () => {
    const { ComposerControlsBar } = await import('../../web/src/components/chat/ComposerControlsBar')
    const { RouteShownContext } = await import('../../web/src/contexts/RouteShownContext')
    // An observer whose notice the test gives: the row's room changed.
    let notice: (() => void) | null = null
    g.ResizeObserver = class {
      constructor(cb: ResizeObserverCallback) { notice = () => cb([], this as unknown as ResizeObserver) }
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    const controls = () => [
      { id: 'model', name: 'Model', priority: 1, node: createElement('button', { type: 'button' }, 'Fable 5.1') },
      { id: 'mode', name: 'Mode', priority: 2, node: createElement('button', { type: 'button' }, 'Bypass') },
    ]
    // A row of its own session: the fit the case above kept (kept-fit.ts, keyed by the session) is
    // not this row's, so it starts measured, as a row drawn the first time does.
    const draw = (shown: boolean) => createElement(RouteShownContext.Provider, { value: shown },
      createElement('div', { className: 'chat-input-controls' },
        createElement(ComposerControlsBar, { controls: controls(), sessionId: 'away-and-back' }),
        createElement('span', { className: 'chat-input-controls-spacer' })))
    // Frames come when the test draws one.
    let frames: Array<() => void> = []
    g.requestAnimationFrame = (cb: () => void) => { frames.push(cb); return frames.length }
    const frame = () => act(async () => { for (const cb of frames.splice(0)) cb() })
    const host = doc.createElement('div')
    doc.body.appendChild(host)
    const page = createRoot(host)
    try {
      reads = 0
      await act(async () => { page.render(draw(true)) })
      expect(reads, 'the first draw is measured').toBeGreaterThan(0)
      for (let i = 0; i < 2; i++) {
        await act(async () => { page.render(draw(false)) })
        await frame()
        reads = 0
        await act(async () => { page.render(draw(true)) })
        await frame()
        expect(reads, `return ${i + 1}: nothing changed while away`).toBe(0)
      }
      await act(async () => { page.render(draw(false)) })
      reads = 0
      notice!()
      await frame()
      expect(reads, 'away, the row is not measured').toBe(0)
      await act(async () => { page.render(draw(true)) })
      expect(reads, 'its room changed while away: measured in the commit that shows it').toBeGreaterThan(0)

      // A notice whose frame was still to come when the page went away: that frame finds the page
      // away and measures nothing, so the measure is owed to the return.
      notice!()
      await act(async () => { page.render(draw(false)) })
      await frame()
      reads = 0
      await act(async () => { page.render(draw(true)) })
      expect(reads, 'a frame queued just before the page went away is measured on the way back').toBeGreaterThan(0)
      reads = 0
      await frame()
      expect(reads, 'and once only').toBe(0)
    } finally {
      act(() => page.unmount())
      g.ResizeObserver = InertResizeObserver
      g.requestAnimationFrame = () => 0
      frames = []
    }
  })

  it('a row drawn again from its kept fit while its page is away reads nothing of it there, and is measured on the way back', async () => {
    const { ComposerControlsBar } = await import('../../web/src/components/chat/ComposerControlsBar')
    const { RouteShownContext } = await import('../../web/src/contexts/RouteShownContext')
    let notice: (() => void) | null = null
    g.ResizeObserver = class {
      constructor(cb: ResizeObserverCallback) { notice = () => cb([], this as unknown as ResizeObserver) }
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    const controls = () => [
      { id: 'model', name: 'Model', priority: 1, node: createElement('button', { type: 'button' }, 'Fable 5.1') },
      { id: 'mode', name: 'Mode', priority: 2, node: createElement('button', { type: 'button' }, 'Bypass') },
    ]
    const draw = (shown: boolean) => createElement(RouteShownContext.Provider, { value: shown },
      createElement('div', { className: 'chat-input-controls' },
        createElement(ComposerControlsBar, { controls: controls(), sessionId: 'kept-then-away' }),
        createElement('span', { className: 'chat-input-controls-spacer' })))
    let frames: Array<() => void> = []
    g.requestAnimationFrame = (cb: () => void) => { frames.push(cb); return frames.length }
    const frame = () => act(async () => { for (const cb of frames.splice(0)) cb() })
    const host = doc.createElement('div')
    doc.body.appendChild(host)
    let page = createRoot(host)
    try {
      // Drawn and measured once, so its fit is kept (kept-fit.ts); then drawn again, its page away.
      reads = 0
      await act(async () => { page.render(draw(true)) })
      expect(reads, 'the first draw is measured').toBeGreaterThan(0)
      await frame()
      act(() => page.unmount())
      page = createRoot(host)
      reads = 0
      await act(async () => { page.render(draw(false)) })
      // The kept start's first notice (it would read the row's width) comes while the page is away.
      notice!()
      await frame()
      expect(reads, 'drawn again from its kept fit while away: nothing of it is read').toBe(0)
      await act(async () => { page.render(draw(true)) })
      expect(reads, 'a notice of its room came while away: measured in the commit that shows it').toBeGreaterThan(0)
      // The kept start ended with that notice: the next one, at the same width (an item on the row
      // that changed its size), is measured, not taken for the kept start's width check.
      await frame()
      measureReads = 0
      notice!()
      await frame()
      expect(measureReads, 'a later notice at the same width is measured').toBeGreaterThan(0)
    } finally {
      act(() => page.unmount())
      g.ResizeObserver = InertResizeObserver
      g.requestAnimationFrame = () => 0
      frames = []
    }
  })
})
