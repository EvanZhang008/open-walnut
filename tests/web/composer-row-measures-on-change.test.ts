/**
 * The composer's controls row is measured on a draw that changed it, never on one that did not.
 * The session panel builds the row's `controls` anew on every draw, and the row measured itself in
 * a layout effect each time: its reads (getBoundingClientRect) made the browser do, inside the
 * commit, the style and layout of everything else the commit changed. A message sent into a
 * 620-row chat paid 40 to 60 ms there, on the bubble and again on the server's answer (2026-11-29,
 * tests/e2e/browser/send-long-chat-budget.spec.ts). A control whose words change is still measured before the paint.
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
  proto.getBoundingClientRect = function () { reads++; return { x: 0, y: 0, top: 0, left: 0, bottom: 20, right: 60, width: 60, height: 20 } }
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
})
