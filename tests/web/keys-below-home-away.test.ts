/**
 * An answer counts as read to its end (threads_keys_below: "Acknowledge n replies" counts it) only once he has
 * had it on screen (web/src/components/org/keys-below.ts useReadToEnd). Hidden Home moves its lists out of the
 * window whole, each with its rows at the same place in it, so the list's own box alone read an answer that came
 * while he was on another page as seen (2026-12-23).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'

vi.mock('@/hooks/useExperimental', () => ({ useExperimental: () => true }))
vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }))

/** Every live observer: what it watches from, and a way to say what is in its view. */
interface Watch { root: Element | null; on: Set<Element>; say: (on: boolean) => void }
const watches = new Set<Watch>()
const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
{
  const g = globalThis as unknown as Record<string, unknown>
  g.window = dom.window
  g.document = dom.document
  g.Node = dom.window.Node
  g.Element = dom.window.Element
  g.HTMLElement = dom.window.HTMLElement
  g.IS_REACT_ACT_ENVIRONMENT = true
  g.getComputedStyle = (el: Element) => ({ overflowY: el.id === 'list' ? 'auto' : 'visible', top: '0px', getPropertyValue: () => '' })
  g.IntersectionObserver = class {
    watch: Watch
    constructor(cb: (hits: unknown[]) => void, opts: { root?: Element | null } = {}) {
      const on = new Set<Element>()
      this.watch = { root: opts.root ?? null, on, say: (yes) => { if (on.size) cb([...on].map((target) => ({ target, isIntersecting: yes }))) } }
      watches.add(this.watch)
    }
    observe(el: Element) { this.watch.on.add(el) }
    unobserve(el: Element) { this.watch.on.delete(el) }
    disconnect() { this.watch.on.clear(); watches.delete(this.watch) }
  }
}
const { act, createElement: h, useRef } = await import('../../web/node_modules/react/index.js') as unknown as typeof import('react')
const { createRoot } = await import('../../web/node_modules/react-dom/client.js')
const { useReadBoxes, useReadToEnd } = await import('../../web/src/components/org/keys-below')

const THREAD = 'th-bean00000001'
let n = 0
let root: { render: (el: unknown) => void; unmount: () => void } | null = null
let host: HTMLElement

function Box({ ack }: { ack: { id: string; at: string } }) {
  const first = useRef<HTMLParagraphElement>(null)
  const last = useRef<HTMLParagraphElement>(null)
  useReadToEnd(THREAD, ack, first, last)
  const isRead = useReadBoxes(THREAD)
  return h('section', { 'data-read': String(isRead(ack)) }, h('p', { ref: first }, 'The canes are up.'), h('p', { ref: last }, 'The netting is back on.'))
}
const readNow = () => host.querySelector('[data-read]')!.getAttribute('data-read')
const inList = (yes: boolean) => act(async () => { for (const w of [...watches]) if (w.root) w.say(yes) })
const inWindow = (yes: boolean) => act(async () => { for (const w of [...watches]) if (!w.root) w.say(yes) })

beforeEach(async () => {
  host = dom.document.createElement('div') as unknown as HTMLElement
  host.id = 'list'
  Object.defineProperty(host, 'scrollHeight', { value: 900 })
  Object.defineProperty(host, 'clientHeight', { value: 300 })
  dom.document.body.appendChild(host as never)
  root = createRoot(host) as never
  const ack = { id: `tm-bean${++n}`, at: '2026-12-23T09:00:00.000Z' }
  await act(async () => { root!.render(h(Box, { ack })) })
})
afterEach(async () => { await act(async () => { root?.unmount() }); host.remove(); expect(watches.size, 'no observer outlives its box').toBe(0) })

describe('an answer is read to its end only on screen', () => {
  it('one in its list\'s view while Home is away is not read; it is once Home shows it', async () => {
    await inWindow(false)
    await inList(true)
    expect(readNow()).toBe('false')
    await inWindow(true)
    expect(readNow()).toBe('true')
  })
  it('one in the window but under the list\'s edge is not read', async () => {
    await inWindow(true)
    await inList(false)
    expect(readNow()).toBe('false')
    await inList(true)
    expect(readNow()).toBe('true')
  })
})
