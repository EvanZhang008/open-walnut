/**
 * The line of what is handled stays under the pointer as he opens or folds it: what opens stands over it or under it, and the list's keeper
 * holds another line of the card then, so the key went 815 px up from under his press. The press asks the keeper to hold the key, and
 * what the draw moved is put back before anything is seen. Real React; the places are given by the case, for a DOM here has none.
 * Invented garden data.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { act, createElement as h, useState } from '../../web/node_modules/react/index.js'

vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }))
{
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  Object.assign(g, { window: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true })
  g.getComputedStyle = (el: { className?: string }) => ({ overflowY: el.className === 'list' ? 'auto' : 'visible' })
}
const { createRoot } = await import('../../web/node_modules/react-dom/client.js')
const { AckLine, RunLine } = await import('../../web/src/components/org/request-folds')
const { SCROLL_HOLD_EVENT } = await import('../../web/src/hooks/scroll-anchor')

function Inside() {
  const [open, setOpen] = useState(false)
  return h(AckLine, { open, onTurn: setOpen, holds: [{}, {}, {}], of: [] })
}
const LINES = { 'in a Request': () => h(Inside), 'of handled Requests': () => h(RunLine, { id: 'th-0d0000000051', holds: 2, names: 'Requests 1 to 2', lost: '' } as never) } as const

let unmount = async (): Promise<void> => {}
afterEach(() => unmount())

describe.each(Object.keys(LINES) as Array<keyof typeof LINES>)('the line %s', (which) => {
  it('is held where he presses it, to open and to fold', async () => {
    const list = document.createElement('div')
    list.className = 'list'
    document.body.appendChild(list)
    const place = { key: 484 }, held: unknown[] = []
    Object.defineProperties(list, { scrollHeight: { value: 5000 }, clientHeight: { value: 900 }, scrollTop: { value: 1000, writable: true } })
    list.getBoundingClientRect = () => ({ top: 60, bottom: 960, height: 900, left: 0, right: 700, width: 700 }) as DOMRect
    list.addEventListener(SCROLL_HOLD_EVENT, (e) => { held.push((e as CustomEvent).detail) })
    const root = createRoot(list)
    await act(async () => { root.render(LINES[which]()) })
    unmount = async () => { await act(async () => { root.unmount() }); list.remove() }
    const key = list.querySelector('[data-testid="org-request-read"]')!
    // Its place moves with what the draw puts over it, and with the scroll.
    const at = { drawn: 0 }
    key.getBoundingClientRect = () => { const top = place.key + at.drawn - (list.scrollTop - 1000); return { top, bottom: top + 28, height: 28, left: 0, right: 700, width: 700 } as DOMRect }
    const press = async (open: string, moves: number) => {
      Object.defineProperty(at, 'drawn', { configurable: true, get: () => (key.getAttribute('aria-expanded') === open ? moves : 0) })
      await act(async () => { key.dispatchEvent(new window.Event('click', { bubbles: true })) })
      expect(key.getAttribute('aria-expanded')).toBe(open)
      return key.getBoundingClientRect().top
    }
    expect(await press('true', -815), 'opened').toBe(484)
    expect(held.map((x) => (x as { el: unknown }).el === key), 'the keeper holds the key').toEqual([true])
    list.scrollTop = 1000
    expect(await press('false', 300), 'folded').toBe(484)
  })
})
