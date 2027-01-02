/**
 * A chat in full screen that is loaded anew keeps the room of its review column from its first draw
 * (web/src/hooks/useReviewSidebar.ts, web/src/utils/thread-map-seen.ts). The column shows while a card of its is on the
 * page, and it is what has the chat draw the older rows its cards stand beside; a load draws the last rows only. With
 * every question above those, the chat stood 320 px narrower after a load and nothing ever brought the column back.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, createElement, useLayoutEffect, useRef, useState } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'
import { useReviewSidebar, type ReviewSidebar } from '../../web/src/hooks/useReviewSidebar'
import { forgetThreadMapsForTest, hadReviewColumn, hadThreadMap, noteReviewColumn } from '../../web/src/utils/thread-map-seen'
import { installPage, page, rect } from './reader-anchor-model'

vi.mock('@/utils/view-memory', () => ({ usePageView: <T,>(_page: string, _name: string, initial: T | (() => T)) => useState<T>(initial) }))

const store = new Map<string, string>()
beforeAll(() => {
  installPage()
  Object.assign(globalThis, { localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v) }, removeItem: (k: string) => { store.delete(k) } } })
})
let root: ReturnType<typeof createRoot> | undefined
beforeEach(() => { page.reset(); store.clear(); forgetThreadMapsForTest(); vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }) })
afterEach(async () => { await act(async () => { root?.unmount() }); root = undefined; vi.useRealTimers() })

interface Load { loaded: boolean; questions: boolean; linear?: boolean }
/** The chat as a page loaded anew draws it, step by step; each draw's gutter. */
async function chat(full = true) {
  const drew: Array<ReviewSidebar['gutter']> = []
  let review!: ReviewSidebar
  function History({ loaded, questions, linear = true }: Load) {
    const box = useRef<HTMLDivElement | null>(null)
    review = useReviewSidebar({ containerRef: box, conversationMode: linear && questions, hasQuestions: questions, chat: { id: 'c', loaded, linear } })
    useLayoutEffect(() => { drew.push(review.gutter) })
    const sized = (el: HTMLDivElement | null) => {
      if (el && !Object.getOwnPropertyDescriptor(el, 'clientWidth')) Object.defineProperties(el, { clientWidth: { get: () => 1200 }, clientHeight: { get: () => 800 } })
      box.current = el
    }
    const layer = (el: HTMLDivElement | null) => { if (el) el.getBoundingClientRect = () => rect(0, 0); review.layerRef.current = el }
    return createElement('div', { ref: sized, className: 'session-history' }, createElement('div', { 'data-message-id': 'm1' }, createElement('p', null, 'the passage asked about')), createElement('div', { ref: layer }))
  }
  const host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  const draw = (x: Load) => act(async () => { root!.render(createElement('div', { className: full ? 'session-panel open-walnut-fullscreen' : 'session-panel' }, createElement(History, x))) })
  const text = () => host.querySelector('[data-message-id="m1"] p')!.firstChild!
  return {
    drew, draw, now: () => review,
    /** The rows the cards stand beside are drawn: their passages are on the page (none: they are not). */
    marks: (n: number) => act(async () => { review.onMarks(Array.from({ length: n }, (_, i) => ({ key: `q${i}`, headId: `h${i}`, range: { startContainer: text(), getClientRects: () => [rect(120, 20)], getBoundingClientRect: () => rect(120, 20) } })) as never) }),
    passes: (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) }),
  }
}

describe('the review column of a chat loaded anew', () => {
  it('has its room from the first draw, through the record that brings the questions, till a card is there; then it is as ever', async () => {
    noteReviewColumn('c', true)
    const c = await chat()
    await c.draw({ loaded: false, questions: false })
    expect(c.now().gutter, 'before a frame').toBe('open')
    const from = c.drew.length
    await c.draw({ loaded: false, questions: true })
    await c.draw({ loaded: true, questions: true })
    await c.passes(3_000)
    await c.marks(1)
    expect(c.drew.slice(from), 'no draw without it').toEqual(c.drew.slice(from).map(() => 'open'))
    // A card was there: with none left the column goes after its short hold, as ever, and is not kept for the next load.
    await c.marks(0)
    await c.passes(1_300)
    expect(c.now().gutter).toBeNull()
    expect(hadReviewColumn('c')).toBe(false)
  })

  it('goes when the chat turns out to have no question, and when no card comes', async () => {
    noteReviewColumn('c', true)
    const none = await chat()
    await none.draw({ loaded: false, questions: false })
    await none.draw({ loaded: true, questions: false })
    expect(none.now().gutter).toBeNull()
    await none.passes(1_300)
    expect(hadReviewColumn('c')).toBe(false)
    await act(async () => { root!.unmount() })

    noteReviewColumn('c', true)
    const empty = await chat()
    await empty.draw({ loaded: true, questions: true })
    expect(empty.now().gutter).toBe('open')
    await empty.passes(5_100)
    expect(empty.now().gutter).toBeNull()
    expect(hadReviewColumn('c')).toBe(false)
  })

  it('a page loaded while it is hidden waits for its cards from when it is shown', async () => {
    const shows = (hidden: boolean) => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (hidden ? 'hidden' : 'visible') })
      document.dispatchEvent(new window.Event('visibilitychange'))
    }
    try {
      for (const [hiddenFor, cards] of [[600_000, true], [600_000, false], [3_000, true]] as const) {
        noteReviewColumn('c', true)
        shows(true)
        const c = await chat()
        await c.draw({ loaded: true, questions: true })
        await c.passes(hiddenFor)
        expect(c.now().gutter, 'its older rows are not drawn while it is hidden').toBe('open')
        await act(async () => { shows(false) })
        await c.passes(4_000)
        expect(c.now().gutter).toBe('open')
        if (cards) await c.marks(1)
        await c.passes(2_000)
        expect(c.now().gutter).toBe(cards ? 'open' : null)
        await act(async () => { root!.unmount() })
      }
    } finally { shows(false) }
  })

  it('a chat in its own column is not drawn once more for the review column it had in full screen', async () => {
    noteReviewColumn('c', true)
    const c = await chat(false)
    await c.draw({ loaded: true, questions: true })
    const drew = c.drew.length
    await c.passes(6_000)
    expect(c.drew.length - drew).toBe(0)
    expect(hadReviewColumn('c'), 'it says nothing of full screen').toBe(true)
  })

  it('a chat that had none is given none, in Tree Mode none is kept, and one in its column says nothing of it', async () => {
    const c = await chat()
    await c.draw({ loaded: false, questions: false })
    await c.draw({ loaded: true, questions: true })
    expect(c.drew).toEqual(c.drew.map(() => null))
    await c.marks(1)
    expect(c.now().gutter).toBe('open')
    expect([hadReviewColumn('c'), hadThreadMap('c')], 'kept for its next load, and no map for it').toEqual([true, false])
    await act(async () => { root!.unmount() })

    const tree = await chat()
    await tree.draw({ loaded: false, questions: false, linear: false })
    expect(tree.now().gutter).toBeNull()
    await act(async () => { root!.unmount() })

    const column = await chat(false)
    await column.draw({ loaded: false, questions: false })
    await column.draw({ loaded: true, questions: true })
    expect(column.now().gutter).toBeNull()
    expect(hadReviewColumn('c')).toBe(true)
  })
})
