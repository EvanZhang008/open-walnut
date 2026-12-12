/**
 * A pointer event at the point where the pointer already rests over a Threads list is no move of his
 * (web/src/components/org/useThreadsHold.ts hisMove). When a row under a still pointer is taken out,
 * Chromium sends a pointerover on what is drawn there now, and React hands the list's root an
 * onPointerEnter for it; read as his, the row that came under the pointer by itself became what he
 * pointed at, and the room at the list's top held a card for good (2026-12-12, the pane beside the
 * chat: tests/e2e/browser/thread-room-lets-go.spec.ts, 333 px).
 * Mounted for real (linkedom + the web app's own React); the scroll keeper is replaced by one that
 * keeps the hook's `onRow`, so each step reads what the keeper would be told. The source guard: every
 * write of where the pointer is and what is under it goes through the one gated writer.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act, useRef } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'

vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }))
const kept: { onRow: (() => boolean) | null } = { onRow: null }
vi.mock('@/hooks/useScrollAnchor', () => ({ useScrollAnchor: (...a: unknown[]) => { kept.onRow = a[5] as () => boolean } }))

type Ev = { clientX: number; clientY: number; target: Element; currentTarget?: Element }
type Handlers = { onPointerMove: (e: Ev) => void; onPointerEnter: (e: Ev) => void; onPointerLeave: (e: { currentTarget: Element }) => void }
const SOURCE = path.resolve(import.meta.dirname, '../../web/src/components/org/useThreadsHold.ts')
let handlers: Handlers | null = null
let hisMove: (was: { x: number; y: number } | null, e: { clientX: number; clientY: number }) => boolean
let host: HTMLElement
let mount: { render: (n: unknown) => void; unmount: () => void }
let list: HTMLElement

const drawn = (el: HTMLElement, top: number) => {
  el.getClientRects = (() => [{}]) as unknown as HTMLElement['getClientRects']
  el.getBoundingClientRect = (() => ({ top, bottom: top + 40, left: 0, right: 300, width: 300, height: 40 })) as unknown as HTMLElement['getBoundingClientRect']
  return el
}
/** A group's head, drawn where the pointer rests (y 300). */
const head = (label: string) => {
  const li = document.createElement('li')
  li.setAttribute('data-testid', 'org-thread-group-head')
  li.textContent = label
  list.appendChild(li)
  return drawn(li, 290)
}

beforeAll(async () => {
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  g.window = dom.window
  g.document = dom.document
  g.IS_REACT_ACT_ENVIRONMENT = true
  g.getComputedStyle = () => ({ overflowY: 'visible' })
  for (const k of ['Node', 'Element', 'HTMLElement', 'Event']) g[k] = (dom.window as unknown as Record<string, unknown>)[k]
  const mod = await import('../../web/src/components/org/useThreadsHold')
  hisMove = mod.hisMove
  function List() {
    const ref = useRef<HTMLElement | null>(null)
    const h = mod.useThreadsHold(ref, [], null)
    handlers = h.handlers as unknown as Handlers
    return createElement('ul', { ref, className: 'org-threads' })
  }
  host = document.createElement('div')
  document.body.appendChild(host)
  mount = createRoot(host)
  await act(async () => { mount.render(createElement(List)) })
  list = host.querySelector('ul')!
  // The pointer rests past every row of the list's own box: only `last` can say he is at a row.
  ;(document as unknown as { elementFromPoint: () => Element }).elementFromPoint = () => list
})
afterAll(async () => { await act(async () => { mount.unmount() }) })

describe('a pointer event where the pointer already rests', () => {
  it('is no move of his: the pure rule', () => {
    expect(hisMove(null, { clientX: 20, clientY: 300 }), 'not over the list yet').toBe(true)
    expect(hisMove({ x: 20, y: 300 }, { clientX: 20, clientY: 300 }), 'the same point').toBe(false)
    expect(hisMove({ x: 20, y: 300 }, { clientX: 21, clientY: 300 }), 'across').toBe(true)
    expect(hisMove({ x: 20, y: 300 }, { clientX: 20, clientY: 299 }), 'up').toBe(true)
  })

  for (const kind of ['onPointerEnter', 'onPointerMove'] as const) {
    it(`${kind} on a row that came under the still pointer by itself never makes it his`, () => {
      expect(kept.onRow, 'the keeper is told where he is').toBeTypeOf('function')
      handlers!.onPointerLeave({ currentTarget: list })
      const triage = head('Pending triage')
      handlers!.onPointerEnter({ clientX: 20, clientY: 300, target: triage })
      expect(kept.onRow!(), 'he entered on a head still drawn').toBe(true)
      // The head leaves with its group; Working's head is drawn where it stood, and the engine sends an
      // event on it at the same point.
      triage.remove()
      expect(kept.onRow!(), 'what he pointed at left the page').toBe(false)
      const working = head('Working')
      handlers![kind]({ clientX: 20, clientY: 300, target: working })
      expect(kept.onRow!(), 'the row that came under the pointer is not his').toBe(false)
      // His own move onto it makes it his.
      handlers!.onPointerMove({ clientX: 22, clientY: 301, target: working })
      expect(kept.onRow!(), 'after his move').toBe(true)
      working.remove()
    })
  }

  it('an enter after he left is his, at the same point too', () => {
    const working = head('Working')
    handlers!.onPointerEnter({ clientX: 20, clientY: 300, target: working })
    handlers!.onPointerLeave({ currentTarget: list })
    expect(kept.onRow!(), 'he left').toBe(false)
    handlers!.onPointerEnter({ clientX: 20, clientY: 300, target: working })
    expect(kept.onRow!(), 'he came back where he left').toBe(true)
    working.remove()
  })

  it('every write of the pointer or of what is under it goes through the one gated writer (pointAt)', () => {
    const src = fs.readFileSync(SOURCE, 'utf8')
    const start = src.indexOf('const pointAt = ')
    expect(start, 'the writer is there').toBeGreaterThan(0)
    const end = src.indexOf('\n  };', start)
    const body = src.slice(start, end)
    expect(body, 'it asks hisMove first').toMatch(/if \(!hisMove\(pointer\.current, e\)\) return false;[\s\S]*pointer\.current = /)
    // Every member of the class, enumerated from the source: a write of either ref to anything but null.
    const writes = [...src.matchAll(/\b(pointer|hit)\.current = (?!null\b)/g)].map((m) => m.index!)
    expect(writes.length, 'pointer and hit are each written once').toBe(2)
    for (const at of writes) expect(at > start && at < end, `the write at offset ${at} is inside pointAt`).toBe(true)
  })
})
