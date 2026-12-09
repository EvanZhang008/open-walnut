/**
 * Kept elements (web/src/utils/kept-element.ts, web/src/components/common/KeptBox.tsx; experiment
 * stable_chat_scrollers), with the web app's own React on a DOM: a host that outlives a switch keeps
 * a chain of elements, and the render it keys by session draws into them. Across switches the
 * scroll box stays the same element, sits right after its anchor with the new rows on the right
 * sides of it before any layout effect runs, carries the new owner's class, attributes, style, ref
 * and handlers (none of the old one's), starts at the top, and a host that shows nothing kept hides
 * its frame. With no kept chain (the experiment off) the box is a plain div built again per switch.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement as h, act, Suspense, useLayoutEffect, useRef, type ReactNode } from '../../web/node_modules/react/index.js'
import { createPortal } from '../../web/node_modules/react-dom/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'

vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }))
vi.mock('../../web/src/hooks/useExperimental', () => ({ useExperimental: () => false, useExperimentalFlags: () => ({}), experimentalOn: () => false }))

let KeptBox: typeof import('../../web/src/components/common/KeptBox').KeptBox
let useKeptChain: typeof import('../../web/src/components/common/KeptBox').useKeptChain
let host: HTMLElement
let root: { render: (n: unknown) => void; unmount: () => void } | null = null

beforeAll(async () => {
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  g.window = dom.window
  g.document = dom.document
  g.Node = (dom.window as unknown as { Node: unknown }).Node
  g.HTMLElement = (dom.window as unknown as { HTMLElement: unknown }).HTMLElement
  g.Element = (dom.window as unknown as { Element: unknown }).Element
  g.MutationObserver = (dom.window as unknown as { MutationObserver: unknown }).MutationObserver
  g.IS_REACT_ACT_ENVIRONMENT = true
  ;({ KeptBox, useKeptChain } = await import('../../web/src/components/common/KeptBox'))
})
beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(async () => {
  if (root) { await act(async () => { root!.unmount() }); root = null }
  document.body.innerHTML = ''
})

const CHAIN = ['frame', 'box'] as const
type Chain = Readonly<Record<typeof CHAIN[number], HTMLDivElement>> | null

/** What a row saw when its layout effect ran: the box in the page, right after its anchor, with its class. */
const seen: Array<{ sid: string; connected: boolean; afterAnchor: boolean; boxClass: string; headBeforeBox: boolean }> = []
function Row({ sid, boxRef }: { sid: string; boxRef: { current: HTMLDivElement | null } }) {
  useLayoutEffect(() => {
    const box = boxRef.current
    const head = document.querySelector('[data-testid="head"]')
    seen.push({
      sid,
      connected: !!box?.isConnected,
      afterAnchor: box?.previousSibling instanceof (globalThis as unknown as { HTMLElement: typeof HTMLElement }).HTMLElement
        && (box.previousSibling as HTMLElement).tagName === 'TEMPLATE',
      boxClass: box?.className ?? '',
      headBeforeBox: !!(head && box && head.compareDocumentPosition(box) & 4),
    })
  }, [])
  return h('p', { 'data-testid': 'row' }, `row of ${sid}`)
}

const clicks: string[] = []
/** Set to a promise, the session suspends (React shows the fallback and hides what it drew). */
let suspend: Promise<void> | null = null
function Gate() {
  if (suspend) throw suspend
  return null
}
function Session({ sid, chain, hideBox, tick = 0 }: { sid: string; chain: Chain; hideBox?: boolean; tick?: number }) {
  const boxRef = useRef<HTMLDivElement | null>(null)
  if (hideBox) return h('div', { 'data-testid': 'missing' }, 'Session not found')
  return h(KeptBox, {
      keep: chain?.frame,
      className: `frame frame-${sid}`,
      'data-tick': tick,
      onClick: () => clicks.push(`frame:${sid}`),
      onPointerDownCapture: () => clicks.push(`down:${sid}`),
    } as never,
    h(Gate),
    h('div', { 'data-testid': 'head' }, `head of ${sid}`),
    h(KeptBox, {
      keep: chain?.box,
      className: 'box',
      ref: boxRef,
      'data-sid': sid,
      ...(sid === 'a' ? { 'data-only-a': 'yes', style: { ['--only-a']: '1px', width: 40 } } : { style: { width: 20 } }),
    } as never, h(Row, { sid, boxRef }) as ReactNode,
    h('button', { 'data-testid': 'stop', onClick: (e: { stopPropagation: () => void }) => { e.stopPropagation(); clicks.push(`stop:${sid}`) } }, 'stop'),
    // A menu the content draws elsewhere (a portal to the page) still reaches the frame's handler.
    createPortal(h('button', { 'data-testid': 'away' }, 'away'), document.body) as ReactNode),
    h('div', { 'data-testid': 'foot' }, `foot of ${sid}`))
}

function Host({ sid, on, hideBox, tick }: { sid: string; on: boolean; hideBox?: boolean; tick?: number }) {
  const chain = useKeptChain(on, CHAIN)
  return h('section', { 'data-testid': 'host' },
    h('span', { 'data-testid': 'before' }, 'before'),
    h(Suspense, { fallback: h('p', { 'data-testid': 'loading' }, 'loading') }, h(Session, { key: sid, sid, chain, hideBox, tick })))
}

const render = async (sid: string, on: boolean, hideBox = false, tick = 0) => {
  await act(async () => { root!.render(h(Host, { sid, on, hideBox, tick })) })
  await act(async () => { await Promise.resolve() })
}
const box = () => host.querySelector('.box') as HTMLDivElement
const frame = () => host.querySelector('.frame, [data-kept="frame"]') as HTMLDivElement
const tagsOf = (el: Element) => Array.from(el.children).map((c) => c.getAttribute('data-testid') ?? c.getAttribute('data-kept') ?? c.tagName.toLowerCase())
const fire = async (el: Element, type: string) => {
  const win = (globalThis as unknown as { window: { Event: typeof Event } }).window
  await act(async () => { el.dispatchEvent(new win.Event(type, { bubbles: true })) })
}
const click = (el: Element) => fire(el, 'click')

describe('a kept scroll box across session switches', () => {
  it('stays the same element, in place, carrying only the current session', async () => {
    seen.length = 0
    await render('a', true)
    const first = box() as HTMLDivElement & { __mark?: string }
    first.__mark = 'kept'
    first.scrollTop = 30
    expect(first.getAttribute('data-only-a')).toBe('yes')
    for (const sid of ['b', 'c', 'b']) {
      await render(sid, true)
      const now = box() as HTMLDivElement & { __mark?: string }
      expect(now).toBe(first)
      expect(now.__mark).toBe('kept')
      expect(now.getAttribute('data-sid')).toBe(sid)
      expect(now.hasAttribute('data-only-a')).toBe(false)
      expect(now.style.getPropertyValue('--only-a') || '').toBe('')
      expect(now.style.width).toBe('20px')
      expect(now.scrollTop).toBe(0)
      expect(host.querySelectorAll('[data-testid="row"]')).toHaveLength(1)
      expect(now.textContent).toContain(`row of ${sid}`)
      // Head, anchor, box, foot inside the frame; the frame right after its anchor in the host.
      expect(tagsOf(frame())).toEqual(['head', 'template', 'box', 'foot'])
      expect(frame().className).toBe(`frame frame-${sid}`)
    }
    const hostEl = host.querySelector('[data-testid="host"]')!
    // The root: its anchor, the frame, and the template its handlers sit on.
    expect(tagsOf(hostEl)).toEqual(['before', 'template', 'frame', 'template'])
    // Every row saw the box in the page, after its anchor, styled, with its head before it.
    expect(seen.map((s) => s.sid)).toEqual(['a', 'b', 'c', 'b'])
    for (const s of seen) expect(s).toMatchObject({ connected: true, afterAnchor: true, boxClass: 'box', headBeforeBox: true })
  })

  it('hands the handlers to the new session and keeps React stopPropagation', async () => {
    clicks.length = 0
    await render('a', true)
    await render('b', true)
    await click(host.querySelector('[data-testid="row"]')!)
    await click(host.querySelector('[data-testid="stop"]')!)
    await click(document.querySelector('[data-testid="away"]')!)
    // A press on the box's own padding: no element React drew is under it, the chain carries it.
    await click(box())
    expect(clicks).toEqual(['frame:b', 'stop:b', 'frame:b', 'frame:b'])
    // A capture handler, once per press: from the content (React) and from the box's own padding (native).
    clicks.length = 0
    await fire(host.querySelector('[data-testid="row"]')!, 'pointerdown')
    await fire(box(), 'pointerdown')
    expect(clicks).toEqual(['down:b', 'down:b'])
  })

  it('keeps what a hook added by hand while its session re-renders, and drops it for the next session', async () => {
    await render('a', true)
    const kept = frame()
    kept.classList.add('resizing')
    kept.setAttribute('data-thread-depth', '2')
    kept.style.setProperty('--reader-a', '40%')
    await render('a', true, false, 1)
    expect(kept.getAttribute('data-tick')).toBe('1')
    expect(kept.classList.contains('resizing')).toBe(true)
    expect(kept.getAttribute('data-thread-depth')).toBe('2')
    await render('b', true)
    expect(frame()).toBe(kept)
    expect(kept.className).toBe('frame frame-b')
    expect(kept.hasAttribute('data-thread-depth')).toBe(false)
    expect(kept.style.getPropertyValue('--reader-a') || '').toBe('')
    expect(kept.getAttribute('data-kept')).toBe('frame')
  })

  it('creates the chain hidden, and hides the kept element while its session suspends', async () => {
    const { createKeptChain } = await import('../../web/src/utils/kept-element')
    const fresh = createKeptChain(['outer', 'inner'])
    expect([fresh.outer.style.display, fresh.inner.style.display]).toEqual(['none', 'none'])
    await render('a', true)
    const kept = frame()
    expect(kept.style.display).toBe('')
    let wake = () => {}
    suspend = new Promise<void>((r) => { wake = r })
    try {
      await render('a', true, false, 1)
      expect(host.querySelector('[data-testid="loading"]')).not.toBeNull()
      expect(frame()).toBe(kept)
      expect(kept.style.display).toBe('none')
    } finally {
      suspend = null
      wake()
    }
    await render('a', true, false, 2)
    await act(async () => { await Promise.resolve() })
    expect(host.querySelector('[data-testid="loading"]')).toBeNull()
    expect(frame()).toBe(kept)
    expect(kept.style.display).toBe('')
  })

  it('hides the frame while the session shows nothing kept, and shows it again', async () => {
    await render('a', true)
    const kept = frame()
    await render('a', true, true)
    expect(host.querySelector('[data-testid="missing"]')).not.toBeNull()
    expect(kept.style.display).toBe('none')
    await render('b', true)
    expect(frame()).toBe(kept)
    expect(kept.style.display).toBe('')
  })

  it('leaves the page with the host', async () => {
    await render('a', true)
    const kept = frame()
    await act(async () => { root!.unmount() })
    root = null
    await Promise.resolve()
    expect(kept.isConnected).toBe(false)
  })

  it('with no chain (experiment off) is a plain div built again per switch, with no anchor', async () => {
    await render('a', false)
    const first = box()
    expect(host.querySelector('template')).toBeNull()
    await render('b', false)
    expect(box()).not.toBe(first)
    expect(box().getAttribute('data-sid')).toBe('b')
    expect(host.querySelector('template')).toBeNull()
  })
})
