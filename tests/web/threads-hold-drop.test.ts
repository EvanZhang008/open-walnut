/**
 * What was under a still pointer at his last move goes with every input that scrolls the rows under
 * it (web/src/components/org/useThreadsHold.ts; 2026-12-05 review: an engine may send no pointer move
 * after a wheel scroll, and the remembered row would answer for a place he no longer points at).
 * Mounted for real (linkedom + the web app's own React); the scroll keeper is replaced by one that
 * keeps the hook's `onRow`, so each step reads what the keeper would be told.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act, useRef } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'

vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }))
const kept: { onRow: (() => boolean) | null } = { onRow: null }
vi.mock('@/hooks/useScrollAnchor', () => ({ useScrollAnchor: (...a: unknown[]) => { kept.onRow = a[5] as () => boolean } }))

type Handlers = { onPointerMove: (e: unknown) => void; onPointerEnter: (e: unknown) => void }
let win: Window & typeof globalThis
let handlers: Handlers | null = null
let host: HTMLElement
let mount: { render: (n: unknown) => void; unmount: () => void }
let list: HTMLElement
let row: HTMLElement

beforeAll(async () => {
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  g.window = dom.window
  g.document = dom.document
  g.IS_REACT_ACT_ENVIRONMENT = true
  win = dom.window as unknown as Window & typeof globalThis
  g.getComputedStyle = () => ({ overflowY: 'visible' })
  for (const k of ['Node', 'Element', 'HTMLElement', 'Event']) g[k] = (dom.window as unknown as Record<string, unknown>)[k]
  const { useThreadsHold } = await import('../../web/src/components/org/useThreadsHold')
  function List() {
    const ref = useRef<HTMLElement | null>(null)
    const h = useThreadsHold(ref, [], null)
    handlers = h.handlers as unknown as Handlers
    return createElement('ul', { ref, className: 'org-threads' }, createElement('li', { 'data-testid': 'org-thread', 'data-thread-id': 'th-00000000f001' }, 'Bean poles'))
  }
  host = document.createElement('div')
  document.body.appendChild(host)
  mount = createRoot(host)
  await act(async () => { mount.render(createElement(List)) })
  list = host.querySelector('ul')!
  row = host.querySelector('li')!
  // A drawn row, its top above the pointer; the layout now puts the pointer past every row (the bare list).
  row.getClientRects = (() => [{}]) as unknown as HTMLElement['getClientRects']
  row.getBoundingClientRect = (() => ({ top: 0, bottom: 40, left: 0, right: 300, width: 300, height: 40 })) as unknown as HTMLElement['getBoundingClientRect']
  ;(document as unknown as { elementFromPoint: () => Element }).elementFromPoint = () => list
})
afterAll(async () => { await act(async () => { mount.unmount() }) })

// A move goes somewhere: each lands a pixel from the last (one at the same point is the engine's, not his:
// threads-hold-still-enter.test.ts).
let moves = 0
const moveOnRow = () => handlers!.onPointerMove({ clientX: 20 + (moves++ % 2), clientY: 300, target: row })
const send = (type: string, key?: string) => {
  const e = new win.Event(type, { bubbles: true })
  if (key !== undefined) Object.defineProperty(e, 'key', { value: key })
  win.dispatchEvent(e)
}

describe('what was under a still pointer at his last move', () => {
  it('answers for the row after his move, and goes with the wheel, a finger or a scrolling key', () => {
    expect(kept.onRow, 'the keeper is told where he is').toBeTypeOf('function')
    moveOnRow()
    expect(kept.onRow!(), 'his last move was on a row still drawn').toBe(true)
    send('wheel')
    expect(kept.onRow!(), 'after a wheel the layout answers: past every row').toBe(false)
    moveOnRow()
    send('touchmove')
    expect(kept.onRow!(), 'after a finger moved the rows').toBe(false)
    for (const key of ['PageDown', 'PageUp', 'ArrowDown', 'ArrowUp', 'Home', 'End', ' ']) {
      moveOnRow()
      send('keydown', key)
      expect(kept.onRow!(), `after ${JSON.stringify(key)}`).toBe(false)
    }
  })
  it('stays with a key that scrolls nothing', () => {
    for (const key of ['a', 'Enter', 'Shift', 'Tab']) {
      moveOnRow()
      send('keydown', key)
      expect(kept.onRow!(), `after ${JSON.stringify(key)}`).toBe(true)
    }
  })
  // 2026-12-30: he scrolled, his pointer still; the card above left, his own was drawn over the pointer, and it slid up 594 px.
  it('answers again once the scroll rests, by what it left under the pointer, whatever the layout says after', () => {
    const frames: FrameRequestCallback[] = [], g = globalThis as unknown as Record<string, unknown>
    g.requestAnimationFrame = (f: FrameRequestCallback) => frames.push(f)
    g.cancelAnimationFrame = () => { frames.length = 0 }
    const doc = document as unknown as { elementFromPoint: () => Element }, bare = doc.elementFromPoint
    moveOnRow()
    send('wheel')
    expect(kept.onRow!(), 'while it scrolls the layout answers').toBe(false)
    doc.elementFromPoint = () => row
    for (let i = 0; i < 4; i++) frames.shift()?.(0)
    expect(frames, 'it ends with the scroll').toHaveLength(0)
    doc.elementFromPoint = bare
    expect(kept.onRow!(), 'the row the scroll left under his pointer').toBe(true)
    delete g.requestAnimationFrame
  })
})
