/**
 * The one dot of the Time view (web/src/components/org/thread-news.tsx useNews): what came in is new to him till he has had it in view.
 * A card that comes in above the view is in it for one frame as its words are drawn, till the list has put back what he reads. Counted
 * as seen then, it had no dot, and nothing told him it came. In view for two looks running, a frame apart, it is seen.
 * Real React over linkedom; where the card stands and the frames are the test's own. In the browser: thread-time-view.spec.ts.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { parseHTML } from 'linkedom'

const { window: win, document: doc } = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
const g = globalThis as unknown as Record<string, unknown>
let frames: Array<() => void> = []
const requestAnimationFrame = (cb: () => void) => frames.push(cb)
Object.assign(win, { getComputedStyle: () => ({ overflowY: 'auto', getPropertyValue: () => '' }), innerHeight: 900, requestAnimationFrame, cancelAnimationFrame: () => {} })
Object.assign(g, { window: win, document: doc, Node: win.Node, Element: win.Element, HTMLElement: win.HTMLElement, Event: win.Event, getComputedStyle: win.getComputedStyle, requestAnimationFrame, cancelAnimationFrame: () => {}, IS_REACT_ACT_ENVIRONMENT: true })
if (!g.navigator) g.navigator = { platform: 'Linux', userAgent: 'node' }

const { act, createElement, useRef } = await import('../../web/node_modules/react/index.js')
const { createRoot } = await import('../../web/node_modules/react-dom/client.js')
const { useNews } = await import('../../web/src/components/org/thread-news')
type NewsItem = import('../../web/src/components/org/thread-news').NewsItem

/** Where the new card stands now, its top in the window: 200 is in view, -300 above it. */
let stands = 200
Object.defineProperty(win.Element.prototype, 'clientHeight', { configurable: true, get: () => 800 })
Object.defineProperty(win.Element.prototype, 'scrollHeight', { configurable: true, get: () => 4000 })
win.Element.prototype.getBoundingClientRect = function rect(this: Element) {
  const [top, tall] = this.classList.contains('item') ? [stands, 250] : [0, 800]
  return { top, bottom: top + tall, height: tall, left: 0, right: 400, width: 400, x: 0, y: top } as DOMRect
}

let unseen: ReadonlySet<string> = new Set(), n = 0
const List = ({ name, list }: { name: string; list: readonly NewsItem[] }) => {
  const root = useRef<HTMLDivElement>(null)
  unseen = useNews(name, list, root, '.item', 'data-id', false).unseen
  return createElement('div', { className: 'box' }, createElement('div', { ref: root }, list.map((c) => createElement('div', { key: c.id, className: 'item', 'data-id': c.id }))))
}
const roots: Array<{ unmount(): void }> = []
afterEach(async () => { await act(async () => { for (const r of roots.splice(0)) r.unmount() }); doc.body.innerHTML = ''; frames = [] })
/** One frame: what waits for it runs, and what that asks for waits for the next. */
const frame = () => act(async () => { for (const cb of frames.splice(0)) cb() })
const OLD: NewsItem = { id: 'bed', said: '2027-01-01T08:00:00.000Z', quiet: true }, NEW: NewsItem = { id: 'shed', said: '2027-01-01T09:00:00.000Z', quiet: false }
/** The list with one read card on the page, and then the new one. */
const comes = async (at: number) => {
  const host = doc.createElement('div'), name = `list ${n++}`
  doc.body.appendChild(host)
  const root = createRoot(host as unknown as Element)
  roots.push(root)
  await act(async () => { root.render(createElement(List, { name, list: [OLD] })) })
  stands = at
  await act(async () => { root.render(createElement(List, { name, list: [NEW, OLD] })) })
}

describe('what came in is new till he has had it in view', () => {
  it('in view for the one frame before the list put back what he reads: still new', async () => {
    await comes(200)
    stands = -300
    for (let i = 0; i < 4; i++) await frame()
    expect([...unseen]).toEqual(['shed'])
  })
  it('in view and staying there: seen, with no scroll of his', async () => {
    await comes(200)
    for (let i = 0; i < 4; i++) await frame()
    expect([...unseen]).toEqual([])
  })
  it('above the view: new, and no frame is asked for while it stands there', async () => {
    await comes(-300)
    await frame()
    expect([[...unseen], frames.length]).toEqual([['shed'], 0])
  })
})
