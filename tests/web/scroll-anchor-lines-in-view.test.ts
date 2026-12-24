/**
 * A card that lands above the view moves nothing he sees, with no card in view too
 * (web/src/hooks/useScrollAnchor.ts `lines`, web/src/hooks/scroll-anchor-rows.ts pickLine).
 *
 * 2026-12-24: a Threads list grouped by state, scrolled past its last card, shows the heads of its folded
 * groups alone. The keeper held a card and none was in view, so a new card landing above the view pushed
 * every head down by its own height (403 px; tests/e2e/browser/task-threads-groups.spec.ts, the pane walk).
 *
 * Mounted for real (linkedom + the web app's own React) on a laid-out list: a head, its cards, then heads.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act, useRef } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'

vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }))

const VIEW = 700
const CARD = 400
const HEAD = 24
const S = { top: 0 }
const px = (v: string | undefined) => Number.parseFloat(v ?? '') || 0
const isBox = (el: Element) => el.hasAttribute('data-box')
const heightOf = (el: Element) => (el.matches('.card') ? CARD : HEAD)
const kidsOf = (box: Element) => Array.from(box.children)
const maxOf = (box: HTMLElement) => Math.max(0, px(box.style.paddingTop) + kidsOf(box).reduce((n, k) => n + heightOf(k), 0) + px(box.style.paddingBottom) - VIEW)
const topOf = (el: Element) => {
  const box = el.closest('[data-box]') as HTMLElement
  let top = px(box.style.paddingTop)
  for (const k of kidsOf(box)) { if (k === el) break; top += heightOf(k) }
  return top - S.top
}

{
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  g.window = dom.window
  g.document = dom.document
  g.IS_REACT_ACT_ENVIRONMENT = true
  for (const k of ['Node', 'Element', 'HTMLElement', 'Event', 'MutationObserver']) g[k] = (dom.window as unknown as Record<string, unknown>)[k]
  g.getComputedStyle = (el: HTMLElement) => ({ paddingTop: el.style?.paddingTop || '0px', paddingBottom: el.style?.paddingBottom || '0px', position: 'static', overflowY: 'auto' })
  g.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  g.requestAnimationFrame = () => 0
  g.cancelAnimationFrame = () => {}
  const proto = (dom.window as unknown as { HTMLElement: { prototype: object } }).HTMLElement.prototype
  // linkedom's compareDocumentPosition orders nodes by depth, not by the tree: the order of two siblings is put in its place.
  Object.assign(g.Node as object, { DOCUMENT_POSITION_PRECEDING: 2, DOCUMENT_POSITION_FOLLOWING: 4 })
  ;(g.Node as { prototype: { compareDocumentPosition: (o: Node) => number } }).prototype.compareDocumentPosition = function (this: Node, other: Node) {
    const kids = Array.from(this.parentNode?.childNodes ?? [])
    return kids.indexOf(this as ChildNode) < kids.indexOf(other as ChildNode) ? 4 : 2
  }
  Object.defineProperty(proto, 'scrollTop', { configurable: true, get(this: HTMLElement) { return isBox(this) ? S.top : 0 }, set(this: HTMLElement, v: number) { if (isBox(this)) S.top = Math.max(0, Math.min(maxOf(this), v)) } })
  Object.defineProperty(proto, 'scrollHeight', { configurable: true, get(this: HTMLElement) { return isBox(this) ? maxOf(this) + VIEW : 0 } })
  Object.defineProperty(proto, 'clientHeight', { configurable: true, get(this: HTMLElement) { return isBox(this) ? VIEW : 0 } })
  Object.assign(proto, {
    getBoundingClientRect(this: HTMLElement) {
      const [top, height] = isBox(this) ? [0, VIEW] : this.closest('[data-box]') ? [topOf(this), heightOf(this)] : [0, 0]
      return { top, bottom: top + height, left: 0, right: 400, width: 400, height, x: 0, y: top }
    },
    getClientRects(this: HTMLElement) { return this.isConnected ? [{}] : [] },
  })
}
const { useScrollAnchor } = await import('../../web/src/hooks/useScrollAnchor')

const HEADS = Array.from({ length: 30 }, (_, i) => `h${i}`)
/** A list as a Threads list is held: `reading` names the head above its cards, out of view (the focus his Clear all leaves there). */
function List({ keys, lines }: { keys: string[]; lines?: string }) {
  const ref = useRef<HTMLElement | null>(null)
  useScrollAnchor(ref, '.card', false, () => ref.current?.querySelector('[data-k="needs"]') ?? null, undefined, undefined, true, undefined, undefined, lines)
  return createElement('div', { ref, 'data-box': '' }, keys.map((k) => createElement('div', { key: k, 'data-k': k, className: k.startsWith('c') ? 'card' : 'head' })))
}

let root: ReturnType<typeof createRoot> | null = null
const mount = (keys: string[], lines?: string) => {
  root ??= createRoot(document.body.appendChild(document.createElement('div')))
  act(() => root!.render(createElement(List, { keys, lines })))
}
const at = (k: string) => topOf(document.querySelector(`[data-k="${k}"]`)!)
const scrollTo = (top: number) => { S.top = top; act(() => { document.querySelector('[data-box]')!.dispatchEvent(new Event('scroll')) }) }
afterEach(() => { act(() => root?.unmount()); root = null; S.top = 0; document.body.innerHTML = '' })

describe('no card in view', () => {
  const cards = ['needs', 'c1', 'c2', 'c3']
  /** The list's end, its last card out of view: the first head in view, and where it stands. */
  const pastCards = (lines?: string) => {
    mount([...cards, ...HEADS], lines)
    scrollTo(HEAD + 3 * CARD + 20)
    expect(at('c3') + CARD, 'the last card is above the view').toBeLessThan(0)
    return at('h5')
  }
  it('a card that lands above keeps the heads in view where they stand', () => {
    const was = pastCards('.head')
    mount(['needs', 'c0', ...cards.slice(1), ...HEADS], '.head')
    expect(at('h5')).toBe(was)
    // One more, and one that leaves again.
    mount(['needs', 'c9', 'c0', ...cards.slice(1), ...HEADS], '.head')
    expect(at('h5')).toBe(was)
    mount(['needs', 'c0', ...cards.slice(1), ...HEADS], '.head')
    expect(at('h5')).toBe(was)
  })
  it('it was pushed by the card\'s height with cards alone held (what this fixes)', () => {
    const was = pastCards()
    mount(['needs', 'c0', ...cards.slice(1), ...HEADS])
    expect(at('h5') - was).toBe(CARD)
  })
  it('at the very top what lands is drawn in view', () => {
    mount(HEADS, '.head')
    mount(['new', ...HEADS], '.head')
    expect(at('new')).toBe(0)
  })
  it('a Threads list names its groups\' heads', () => {
    const src = fs.readFileSync(path.resolve(__dirname, '../../web/src/components/org/useThreadsHold.ts'), 'utf8')
    expect(src).toMatch(/useScrollAnchor\(boxRef, .*THREAD_GROUP_HEADS/)
    const head = fs.readFileSync(path.resolve(__dirname, '../../web/src/components/org/ThreadGroupHead.tsx'), 'utf8')
    expect(head).toContain('data-testid="org-thread-group-head"')
  })
})
