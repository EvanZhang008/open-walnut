/**
 * A jump or a restore moves the chat's render window to a row (web/src/components/sessions/
 * useWindowEnd.ts `showRows`), with real React on a DOM. 2026-12-08 review: the kept place's
 * restore (useReadingPlace.ts tryRestore) asks again on every pass whose nonce the window's pass
 * counter is part of, and a row that is held and drawn but never found on screen (a zero-height
 * row in a shut fold, a piece with no message id, a view where the window is not bounded) asked a
 * new pass each time: "Maximum update depth exceeded". One pass per row asked for, again only
 * after the reader's own input; with the experiment off, never a pass of its own.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act, StrictMode, useLayoutEffect, useMemo, useRef, useState } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'

const { useWindowEnd, useWindowEndCommit } = await import('../../web/src/components/sessions/useWindowEnd')

const ROWS = Array.from({ length: 40 }, (_, i) => ({ role: 'user' as const, text: `row ${i}`, timestamp: '', msgId: `m${i}` }))
let renders = 0
let nudges: number[] = []
let endsTaken = 0
let api: ReturnType<typeof useWindowEnd> | null = null

/** A restore that asks for row 5 on every pass, as tryRestore does while its row is not found. */
function Harness({ on, restore = true }: { on: boolean; restore?: boolean }) {
  renders++
  const [, setTruncationOffset] = useState(0)
  const containerRef = useRef<HTMLElement | null>(null)
  const isAtBottom = useRef(false)
  const lastScrollAt = useRef(0)
  const ignoreScrollUntil = useRef(0)
  const end = useWindowEnd({ sessionId: 's1', on, containerRef, isAtBottom, lastScrollAt, ignoreScrollUntil, quietMs: 150, setTruncationOffset, onLiveEnd: () => {}, onEndTaken: () => { endsTaken++ } })
  end.setShown(ROWS)
  api = end
  nudges.push(end.nudge)
  useLayoutEffect(() => { if (restore) end.showRows(5, 5) }, [end.nudge]) // eslint-disable-line react-hooks/exhaustive-deps
  return createElement('div', { ref: containerRef })
}

let root: { render: (n: unknown) => void; unmount: () => void } | null = null
beforeAll(() => {
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  g.window = dom.window
  g.document = dom.document
  g.Node = dom.window.Node
  g.IS_REACT_ACT_ENVIRONMENT = true
})
beforeEach(() => {
  renders = 0
  nudges = []
  const host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(async () => {
  if (root) { await act(async () => { root!.unmount() }); root = null }
  document.body.innerHTML = ''
})

describe('showRows', () => {
  it('asks one pass per row, however often a restore asks for it', async () => {
    await act(async () => { root!.render(createElement(Harness, { on: true })) })
    // The first ask moves the window (one pass); every later ask for the same row asks none.
    expect(nudges[nudges.length - 1]).toBe(1)
    expect(renders).toBeLessThan(6)
    expect(api!.focus.current).toEqual({ id: 'm5', at: 5 })
  })

  it('asks again for another row, and for the same row after the reader moved the box', async () => {
    await act(async () => { root!.render(createElement(Harness, { on: true, restore: false })) })
    const before = api!.nudge
    await act(async () => { api!.showRows(9, 9) })
    expect(api!.nudge).toBe(before + 1)
    await act(async () => { api!.showRows(9, 9) })
    expect(api!.nudge).toBe(before + 1)
    // The reader's own wheel: the row is his to leave, and a new ask for it moves the window again.
    await act(async () => { api!.containerRef.current!.dispatchEvent(new window.Event('wheel')) })
    expect(api!.focus.current).toBeNull()
    await act(async () => { api!.showRows(9, 9) })
    expect(api!.nudge).toBe(before + 2)
  })

  it('with the experiment off, widens the request as before and asks no pass of its own', async () => {
    await act(async () => { root!.render(createElement(Harness, { on: false })) })
    expect(nudges.every((n) => n === 0)).toBe(true)
    expect(renders).toBeLessThan(4)
    expect(api!.focus.current).toBeNull()
  })
})

/**
 * One pass of the window, as SessionChatHistory runs it: the bound, the window (a fixed one, ten
 * rows held below), and the commit. React renders a pass twice in StrictMode (and may set one
 * aside): each run must read the same state, or the second draws another window than the first.
 * 2026-12-08, WebKit: a near-end ask taken by the first run let it cut rows above; the second
 * run saw no ask, put them back, and the reader jumped up 16,000 px.
 */
let nearSeen: Array<boolean | undefined> = []
let toEndSeen: Array<boolean | undefined> = []
function PassHarness({ box = false }: { box?: boolean }) {
  const [, setTruncationOffset] = useState(0)
  const containerRef = useRef<HTMLElement | null>(null)
  const isAtBottom = useRef(false)
  const lastScrollAt = useRef(0)
  const ignoreScrollUntil = useRef(0)
  const end = useWindowEnd({ sessionId: 's1', on: true, containerRef, isAtBottom, lastScrollAt, ignoreScrollUntil, quietMs: 150, setTruncationOffset, onLiveEnd: () => {}, onEndTaken: () => { endsTaken++ } })
  end.setShown(ROWS)
  api = end
  const events = useMemo(() => {
    const bound = end.boundFor({ bounded: true, messages: ROWS, turnLimit: 10, resolvedSkips: [], keepAbove: false, tailLive: false, runRow: () => false })
    nearSeen.push(bound?.nearEnd)
    toEndSeen.push(bound?.toEnd)
    // A trip to the live end draws the tail and cuts the rows above (render-window.ts `bound.toEnd`).
    const w = bound?.toEnd
      ? { start: 10, end: 40, anchor: null, endAnchor: null, held: 0, before: 0, toEnd: true, cutAbove: true }
      : { start: 0, end: 30, anchor: null, endAnchor: null, held: 0, before: 0 }
    return end.took(w, ROWS, null)
  }, [end.nudge]) // eslint-disable-line react-hooks/exhaustive-deps
  useWindowEndCommit(end, events, () => {})
  return createElement('div', box ? { ref: containerRef } : {})
}

describe('a pass of the window', () => {
  it('reads the same near-end ask each time React runs it, and its commit answers it', async () => {
    nearSeen = []
    await act(async () => { root!.render(createElement(StrictMode, null, createElement(PassHarness))) })
    expect(api!.below.current, 'the commit keeps the rows held below').toBe(10)
    // The box is near its drawn end: one pass is asked to draw the rows below.
    const box = { scrollHeight: 1000, scrollTop: 880, clientHeight: 100 } as unknown as HTMLElement
    nearSeen = []
    await act(async () => { api!.askBelow(box) })
    expect(nearSeen.length, 'StrictMode ran the pass twice').toBeGreaterThanOrEqual(2)
    expect(nearSeen.every((n) => n === true), `every run of the asked pass reads the ask: ${JSON.stringify(nearSeen)}`).toBe(true)
    // Answered at commit: the next pass reads no ask, and the box may ask again.
    nearSeen = []
    await act(async () => { api!.setNudge((n) => n + 1) })
    expect(nearSeen.length).toBeGreaterThanOrEqual(1)
    expect(nearSeen.every((n) => n === false), JSON.stringify(nearSeen)).toBe(true)
    nearSeen = []
    await act(async () => { api!.askBelow(box) })
    expect(nearSeen.length).toBeGreaterThanOrEqual(1)
    expect(nearSeen.every((n) => n === true), JSON.stringify(nearSeen)).toBe(true)
  })
})

describe('the live end and a jump\'s row', () => {
  it('the arrow, End or a send asks one pass for the live end, read the same by each run of it', async () => {
    await act(async () => { root!.render(createElement(StrictMode, null, createElement(PassHarness))) })
    toEndSeen = []
    await act(async () => { api!.toLiveEnd() })
    expect(toEndSeen.length).toBeGreaterThanOrEqual(2)
    expect(toEndSeen.every((n) => n === true), JSON.stringify(toEndSeen)).toBe(true)
    toEndSeen = []
    await act(async () => { api!.setNudge((n) => n + 1) })
    expect(toEndSeen.every((n) => n === false), JSON.stringify(toEndSeen)).toBe(true)
  })

  it('a jump to a row drawn inside a run lets go once the run is on screen (2026-12-08 review)', async () => {
    const g = globalThis as unknown as Record<string, unknown>
    g.CSS ??= { escape: (x: string) => x }
    const doc = document as unknown as { getSelection?: () => null }
    doc.getSelection ??= () => null
    const proto = (window as unknown as { HTMLElement: { prototype: { getBoundingClientRect: () => unknown } } }).HTMLElement.prototype
    const was = proto.getBoundingClientRect
    proto.getBoundingClientRect = () => ({ top: 0, bottom: 600, left: 0, right: 600, width: 600, height: 600 })
    try {
      await act(async () => { root!.render(createElement(PassHarness, { box: true })) })
      // A jump to m5, a tool call drawn inside the run that starts at row 3 (no element of its own).
      await act(async () => { api!.showRows(5, 5) })
      expect(api!.focus.current).toEqual({ id: 'm5', at: 5 })
      const box = api!.containerRef.current as HTMLElement
      const run = document.createElement('div')
      run.setAttribute('data-msg-index', '3')
      box.appendChild(run)
      await act(async () => { box.dispatchEvent(new window.Event('scroll')) })
      expect(api!.focus.current, 'the run is on screen: the reader\'s own row from now on').toBeNull()
    } finally {
      proto.getBoundingClientRect = was
    }
  })
})

describe('the review column after a trip to the live end', () => {
  it('stands down until the reader widens the window again (2026-12-08 review: it widened straight back, two passes a press)', async () => {
    await act(async () => { root!.render(createElement(StrictMode, null, createElement(PassHarness))) })
    expect(api!.endTaken.current).toBe(false)
    const before = endsTaken
    await act(async () => { api!.toLiveEnd() })
    expect(api!.endTaken.current, 'the trip cut the rows above').toBe(true)
    expect(endsTaken, 'and the review column asks for its rows no more').toBeGreaterThan(before)
    await act(async () => { api!.showRows(3, 3) })
    expect(api!.endTaken.current, 'a jump widens the window again').toBe(false)
    // The review column's reach back reads it first (SessionChatHistory.tsx), and the presses of
    // "Load earlier turns" clear it.
    const fs = await import('node:fs')
    const src = fs.readFileSync(new URL('../../web/src/components/sessions/SessionChatHistory.tsx', import.meta.url), 'utf8')
    const at = src.indexOf("if (!reviewOpen) { reviewFetchedFor.current = null; ")
    expect(at).toBeGreaterThan(0)
    expect(src.slice(at, at + 440)).toContain('if (windowEnd.endTaken.current) return;')
    expect(src.split('windowEnd.endTaken.current = false;').length - 1, 'both Load earlier buttons').toBe(2)
  })
})
