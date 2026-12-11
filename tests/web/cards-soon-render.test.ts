/**
 * The cards of a Threads list as React draws them (web/src/components/org/cards-soon.tsx): a list
 * that starts empty (its threads loading, every group folded) and then shows ten cards draws its
 * first ones at once and every one within a few frames. 2026-12-11 review: with the frames started
 * only by the list's own effect, such cards stayed their title until some other draw of the list.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act, useState } from '../../web/node_modules/react/index.js'
import { createRoot, type Root } from '../../web/node_modules/react-dom/client.js'

const frames: Array<() => void> = []
beforeAll(() => {
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  g.window = dom.window
  g.document = dom.document
  g.Node = dom.window.Node
  g.Element = dom.window.Element
  g.HTMLElement = dom.window.HTMLElement
  g.IS_REACT_ACT_ENVIRONMENT = true
  g.requestAnimationFrame = (cb: () => void) => { frames.push(cb); return frames.length }
  g.cancelAnimationFrame = () => {}
})
const { CardsSoon, useDrawnSoon, FIRST } = await import('../../web/src/components/org/cards-soon')

let root: Root | null = null
afterEach(async () => { if (root) await act(async () => root!.unmount()); root = null; frames.length = 0 })

function Card({ id }: { id: string }) {
  return useDrawnSoon(`card:${id}`) ? createElement('li', { 'data-drawn': '' }, id) : createElement('li', { 'data-soon': '' }, id)
}
function List({ n }: { n: number }) {
  return createElement('ul', null, Array.from({ length: n }, (_, i) => createElement(Card, { key: i, id: `t${i}` })))
}
/** A list whose fold opens inside it, the provider around it drawn once. */
function Folded({ open }: { open: boolean }) {
  return open ? createElement(List, { n: 10 }) : null
}

async function runFrames(): Promise<void> {
  for (let i = 0; i < 50 && frames.length; i++) await act(async () => { frames.shift()!() })
}

describe('cards soon, drawn by React', () => {
  it('a list that starts empty, then ten cards: the first at once, all within a few frames', async () => {
    const host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    let setOpen: (v: boolean) => void = () => {}
    function Page() {
      const [open, set] = useState(false)
      setOpen = set
      return createElement(CardsSoon, null, createElement(Folded, { open }))
    }
    await act(async () => root!.render(createElement(Page)))
    await runFrames()
    await act(async () => setOpen(true))
    expect(host.querySelectorAll('[data-drawn]').length).toBe(FIRST)
    expect(host.querySelectorAll('[data-soon]').length).toBe(10 - FIRST)
    await runFrames()
    expect(host.querySelectorAll('[data-drawn]').length).toBe(10)
    expect(host.querySelectorAll('[data-soon]').length).toBe(0)
  })
})

