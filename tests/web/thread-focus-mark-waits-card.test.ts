/**
 * A link's mark is seen: its moment (FOCUS_MARK_MS) starts once the asked card is on the page, never
 * when the list first holds the thread (web/src/components/org/thread-focus.ts useFocusedThread).
 *
 * 2026-12-15, a walk on the deployed build: Enter on a link to another task's thread opened that
 * task's Threads view at the card, but in another engine the card was never marked. The open asks
 * before the other task's view exists (open-thread.ts); the view takes the ask as soon as its list
 * holds the thread, while the card itself can still be a stand-in (cards-soon.tsx) or not drawn yet
 * on a slow machine. The mark's 2.4 s ran from the take, so a card that came later came unmarked.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act, useRef } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'

const g = globalThis as unknown as Record<string, unknown>
const saved: Record<string, unknown> = {}
const GLOBALS = ['window', 'document', 'Event', 'ResizeObserver', 'requestAnimationFrame', 'cancelAnimationFrame', 'getComputedStyle', 'CSS',
  'Node', 'Element', 'HTMLElement', 'navigator', 'IS_REACT_ACT_ENVIRONMENT']
// The document the module needs, then the module itself, at the top level (no hook limit applies).
const { window, document } = parseHTML('<!doctype html><html><body></body></html>')
for (const k of GLOBALS) saved[k] = g[k]
const w = window as unknown as Record<string, unknown>
Object.assign(g, {
    window, document, Event: w.Event, Node: w.Node, Element: w.Element, HTMLElement: w.HTMLElement,
    navigator: w.navigator ?? { userAgent: 'node' }, IS_REACT_ACT_ENVIRONMENT: true,
    ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: () => {},
    getComputedStyle: () => ({ overflowY: 'visible', scrollPaddingTop: '0px', scrollMarginTop: '0px', getPropertyValue: () => '' }),
    CSS: { escape: (v: string) => v },
})
const doc = document as unknown as Document
const focus = await import('../../web/src/components/org/thread-focus')

beforeAll(() => { vi.useFakeTimers() })

afterAll(() => {
  vi.useRealTimers()
  for (const k of GLOBALS) g[k] = saved[k]
})

/** A Threads list of the compost task that holds the asked thread, drawn as a stand-in until `drawn`. */
function View({ drawn, shown }: { drawn: boolean; shown: Array<string | null> }) {
  const ref = useRef<HTMLDivElement | null>(null)
  const list = [{ id: 'th-turning' }]
  shown.push(focus.useFocusedThread('task-compost', list, ref, () => {}))
  const marked = shown.at(-1) === 'th-turning'
  return createElement('div', { ref },
    drawn
      ? createElement('div', { className: 'org-thread', 'data-thread-id': 'th-turning', 'data-focused': marked ? 'true' : undefined })
      : createElement('div', { className: 'org-thread is-soon', 'data-thread-id': 'th-turning' }))
}

describe('the mark of a card a link asked for', () => {
  it('lasts its moment from when the card is drawn, though the list held the thread long before', async () => {
    const shown: Array<string | null> = []
    const host = doc.createElement('div')
    doc.body.appendChild(host)
    const root = createRoot(host)
    focus.askThreadFocus('task-compost', 'th-turning')
    await act(async () => { root.render(createElement(View, { drawn: false, shown })) })
    expect(shown.at(-1), 'taken with the list').toBe('th-turning')
    // A slow machine: the card stays a stand-in for longer than the mark's moment.
    await act(async () => { vi.advanceTimersByTime(focus.FOCUS_MARK_MS + 1_000) })
    await act(async () => { root.render(createElement(View, { drawn: true, shown })) })
    await act(async () => { vi.advanceTimersByTime(200) })
    expect(host.querySelector('[data-thread-id="th-turning"]')?.getAttribute('data-focused'), 'the drawn card is marked').toBe('true')
    await act(async () => { vi.advanceTimersByTime(focus.FOCUS_MARK_MS) })
    expect(shown.at(-1), 'and the mark goes after its moment').toBeNull()
    await act(async () => { root.unmount() })
  })

  it('a view that goes while its card is still a stand-in leaves no look for the card running', async () => {
    const shown: Array<string | null> = []
    const host = doc.createElement('div')
    doc.body.appendChild(host)
    const root = createRoot(host)
    focus.askThreadFocus('task-compost', 'th-turning')
    await act(async () => { root.render(createElement(View, { drawn: false, shown })) })
    await act(async () => { vi.advanceTimersByTime(500) })
    expect(vi.getTimerCount(), 'the look for the card runs while the view is there').toBeGreaterThan(0)
    await act(async () => { root.unmount() })
    expect(vi.getTimerCount(), 'and stops with the view').toBe(0)
  })

  it('a card already drawn is marked for its moment from the take, as before', async () => {
    const shown: Array<string | null> = []
    const host = doc.createElement('div')
    doc.body.appendChild(host)
    const root = createRoot(host)
    focus.askThreadFocus('task-compost', 'th-turning')
    await act(async () => { root.render(createElement(View, { drawn: true, shown })) })
    expect(shown.at(-1)).toBe('th-turning')
    await act(async () => { vi.advanceTimersByTime(focus.FOCUS_MARK_MS - 300) })
    expect(shown.at(-1)).toBe('th-turning')
    await act(async () => { vi.advanceTimersByTime(400) })
    expect(shown.at(-1)).toBeNull()
    await act(async () => { root.unmount() })
  })
})
