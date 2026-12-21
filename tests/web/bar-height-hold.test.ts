/**
 * The bar row of a list keeps its height while his presses stand (web/src/components/org/bar-height-hold.ts):
 * 2026-12-20, with the sweep on, the older-cards line lost a line of wrap at his Acknowledge, the row went
 * 95 to 72 px and every card of a short list moved 23 px up. The floor holds from the first greyed card
 * until his next input in a Threads list once nothing is greyed, and never at the keyup of the key that
 * made it (Enter clicks at its keydown). Real React on a DOM; the row's height is given by hand.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement as h, act, useRef } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'

const { useBarHeightHold } = await import('../../web/src/components/org/bar-height-hold')

let height = 0
let width = 400
function Bar({ greyed }: { greyed: number }) {
  const ref = useRef<HTMLDivElement | null>(null)
  useBarHeightHold(ref, greyed)
  return h('div', { ref, 'data-testid': 'bar' })
}

// The engine's layout pass: every observer hears its box was laid out again (after each draw and input).
const observers = new Set<() => void>()
const laidOut = () => { for (const f of [...observers]) f() }

let root: { render: (n: unknown) => void; unmount: () => void } | null = null
let list: HTMLElement
beforeAll(() => {
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  g.window = dom.window
  g.document = dom.document
  g.Node = dom.window.Node
  g.IS_REACT_ACT_ENVIRONMENT = true
  g.requestAnimationFrame = (f: () => void) => { f(); return 1 }
  g.cancelAnimationFrame = () => {}
  g.ResizeObserver = class {
    private f: () => void
    constructor(f: () => void) { this.f = () => f() }
    observe() { observers.add(this.f) }
    disconnect() { observers.delete(this.f) }
  }
  // The bar row's laid-out height is `height`; every other box has none.
  Object.defineProperty(Object.getPrototypeOf(dom.document.createElement('div')), 'getBoundingClientRect', {
    configurable: true,
    value(this: Element) { const hgt = this.getAttribute('data-testid') === 'bar' ? height : 0; return { top: 0, bottom: hgt, left: 0, right: width, width, height: hgt, x: 0, y: 0 } },
  })
})
afterEach(async () => {
  if (root) { await act(async () => { root!.unmount() }); root = null }
  expect(observers.size, 'the observer goes with the bar').toBe(0)
  document.body.innerHTML = ''
})

async function draw(greyed: number) { await act(async () => { root!.render(h(Bar, { greyed })) }); laidOut() }
async function mount(greyed: number) {
  list = document.createElement('div'); list.setAttribute('data-testid', 'org-threads'); document.body.appendChild(list)
  root = createRoot(list)
  await draw(greyed)
}
const minHeight = () => (list.querySelector('[data-testid="bar"]') as HTMLElement).style.minHeight || ''
const fire = async (type: string, key?: string) => {
  const e = new (document.defaultView as unknown as { Event: typeof Event }).Event(type, { bubbles: true })
  if (key !== undefined) Object.assign(e, { key })
  await act(async () => { list.querySelector('[data-testid="bar"]')!.dispatchEvent(e) })
  laidOut()
}

describe('the bar row keeps its height while his presses stand', () => {
  it('no greyed card: no floor', async () => {
    height = 95
    await mount(0)
    expect(minHeight()).toBe('')
  })

  it('his Acknowledge shortens what the row says: it stays as tall as it stood before it', async () => {
    height = 95
    await mount(0)
    height = 72
    await draw(1)
    expect(minHeight()).toBe('95px')
  })

  it('nothing greyed any more: the floor stays until his next input, then goes', async () => {
    height = 95
    await mount(0)
    height = 72
    await draw(1)
    await draw(0)
    expect(minHeight(), 'nothing moves by itself').toBe('95px')
    await fire('pointerup')
    expect(minHeight(), 'the end of his next press lets it go').toBe('')
  })

  it('the keyup of the key that made the hold is not his next input; a new key is', async () => {
    height = 95
    await mount(0)
    height = 72
    await draw(1)
    await draw(0)
    // Enter on Clear all clicked at its keydown, before the release was armed: its keyup comes now.
    await fire('keyup', 'Enter')
    expect(minHeight()).toBe('95px')
    await fire('keydown', 'ArrowDown')
    expect(minHeight(), 'a key only lets go as it comes up').toBe('95px')
    await fire('keyup', 'ArrowDown')
    expect(minHeight()).toBe('')
  })

  it('the floor is the row\'s height to the fraction: a rounded floor would grow the row and move the list', async () => {
    height = 94.6
    await mount(0)
    height = 72.4
    await draw(1)
    expect(minHeight()).toBe('94.6px')
  })

  it('another width (his window resized) drops the floor at once: the row is laid out anew', async () => {
    width = 900
    height = 130
    await mount(0)
    height = 118
    await draw(1)
    await draw(0)
    expect(minHeight()).toBe('130px')
    // Wider, the row takes one line: no floor from the narrow width holds it, and no input is needed.
    width = 1256
    height = 48
    await act(async () => { laidOut() })
    expect(minHeight()).toBe('')
    await draw(0)
    expect(minHeight()).toBe('')
    width = 400
  })

  it('a resize while cards are greyed: no floor till his next press, which floors from the row as it settled', async () => {
    width = 390
    height = 188
    await mount(0)
    await draw(1)
    expect(minHeight()).toBe('188px')
    // Narrower: the row stacks; it first lays out 224 px tall, then settles at 192.
    width = 359
    height = 224
    await act(async () => { laidOut() })
    expect(minHeight(), 'the resize is his: no floor from the other width').toBe('')
    height = 192
    await draw(1)
    laidOut()
    expect(minHeight(), 'nor one from a frame of the row settling').toBe('')
    // His next press: the floor is the row as it stands at this width.
    height = 150
    await draw(2)
    expect(minHeight()).toBe('192px')
    width = 400
  })

  it('a row that grows while held keeps the taller height as its floor', async () => {
    height = 72
    await mount(0)
    await draw(1)
    height = 118
    await draw(1)
    height = 72
    await draw(1)
    expect(minHeight()).toBe('118px')
  })

  it('a stretch after a release starts from the row as it stands then, not from the last floor', async () => {
    height = 95
    await mount(0)
    height = 72
    await draw(1)
    await draw(0)
    await fire('pointerup')
    expect(minHeight()).toBe('')
    await draw(1)
    expect(minHeight()).toBe('72px')
  })
})

describe('one bar per list', () => {
  it('OrgThreads keys the bar by the list\'s node, so another node starts with no floor', async () => {
    const { readFileSync } = await import('node:fs')
    const src = readFileSync(`${process.cwd()}/web/src/components/org/OrgThreads.tsx`, 'utf8')
    expect(src).toContain('const { state, provide, greyed } = useAckStay(given, owner?.id ?? name,')
    expect(src).toContain('<StayListBar key={owner?.id ?? name} ')
  })
})
