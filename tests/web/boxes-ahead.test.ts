/**
 * A press that takes a session sheet full screen reads the boxes the sheet is placed from before
 * its commit, so the commit reads none of them (web/src/components/layout/boxes-ahead.ts).
 * 2026-12-31: each read in the commit came after a write and laid the whole page out again, three
 * times in one press.
 */
import { beforeAll, describe, expect, it } from 'vitest'
import { parseHTML } from 'linkedom'
import { act, createElement, useRef } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'

const frames: Array<() => void> = []
let reads: string[] = []
let left = 40

beforeAll(() => {
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body><main class="main-content"><div class="main-content-row"><div id="host"></div></div></main></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  g.window = dom.window
  g.document = dom.document
  g.Node = dom.window.Node
  g.IS_REACT_ACT_ENVIRONMENT = true
  g.requestAnimationFrame = (cb: () => void) => frames.push(cb)
  g.ResizeObserver = class { observe() {} disconnect() {} }
  for (const sel of ['main.main-content', '.main-content-row']) {
    const el = dom.document.querySelector(sel) as unknown as HTMLElement
    el.getBoundingClientRect = () => { reads.push(sel); return { left, top: 10, right: 1000, bottom: 800 } as DOMRect }
  }
  for (const [name, px] of [['clientWidth', 1200], ['clientHeight', 900]] as const) {
    Object.defineProperty(dom.document.documentElement, name, { configurable: true, get: () => { reads.push(name); return px } })
  }
})

describe('the boxes a full screen sheet is placed from', () => {
  it('are read by the press, never in its commit, and afresh from the next frame on', async () => {
    const { readBoxesAhead } = await import('../../web/src/components/layout/boxes-ahead')
    const { pageAreaLeft } = await import('../../web/src/components/layout/page-side-bar')
    const { useSheetInHost } = await import('../../web/src/hooks/useSheetInHost')
    function Sheet({ shown }: { shown: boolean }) {
      const ref = useRef<HTMLDivElement>(null)
      useSheetInHost(ref, shown)
      return createElement('div', { ref, id: 'sheet' })
    }
    const root = createRoot(document.getElementById('host')!)
    await act(async () => { root.render(createElement(Sheet, { shown: false })) })
    const main = document.querySelector('main')!
    readBoxesAhead()
    reads = []
    await act(async () => { root.render(createElement(Sheet, { shown: true })) })
    expect(pageAreaLeft(main)).toBe(40)
    expect(reads, 'the commit reads no box of the page').toEqual([])
    const sheet = document.getElementById('sheet')!
    expect(['top', 'right', 'bottom', 'left'].map((s) => sheet.style.getPropertyValue(`--sheet-host-${s}`))).toEqual(['10px', '200px', '100px', '40px'])
    // The next frame: the page is read as it is now.
    left = 260
    for (const cb of frames.splice(0)) cb()
    expect(pageAreaLeft(main)).toBe(260)
    expect(reads).toEqual(['main.main-content'])
    await act(async () => { root.unmount() })
  })
})
