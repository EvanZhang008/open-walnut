/**
 * Where a click's first frame went, in parts (web/src/utils/click-latency.ts, CLICK_PARTS in
 * src/core/usage-watch/client-budgets.ts): the click's dispatch, the wait for the frame, the frame,
 * and the chat histories that drew and committed meanwhile (web/src/utils/chat-draw-clock.ts,
 * web/src/components/sessions/ChatDrawMarks.tsx).
 * 2026-12-20: the Mac app's chat opens spent 193 to 345 ms in the click's own task, and nothing in
 * real use said whether that was script, React's commit or a layout the script forced.
 *
 * Each timing point is held here: on a fake clock the parts are exact and the first three add up to
 * the click's paint time; the dispatch watch is driven with its own listeners, and the page's places for it read from a DOM; the chat marks run
 * under React itself, two chats in one commit beside other components' work; the page's wiring (the
 * watch on React's root and the window, the frame's time, the history's own two marks, the click
 * and its parts into the minute's report, the server's line) is read from the source. Take one
 * point away and a test here fails.
 */
import { afterEach, describe, it, expect, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseHTML } from 'linkedom'
import { act, createElement, Fragment, memo, useInsertionEffect, useLayoutEffect, useState, type ReactNode } from '../../web/node_modules/react/index.js'
import { createRoot, type Root } from '../../web/node_modules/react-dom/client.js'
import { QUIET_MS, clickParts, createClickLatency, dispatchEndTargets, roundedParts, watchDispatchEnd } from '../../web/src/utils/click-latency'
import { chatDrawDone, chatDrawStart, chatDrawn, chatDrawsBetween, chatLayoutStart, chatMutationEnd, chatMutationStart, newChatDrawMarks } from '../../web/src/utils/chat-draw-clock'
import { ChatDrawFirst, ChatDrawLast } from '../../web/src/components/sessions/ChatDrawMarks'
import { KEPT_ATTR } from '../../web/src/utils/kept-element'
import { BudgetWindow, CLICK_PARTS, partLogFields, readBudgetReport, type ClickPart } from '../../src/core/usage-watch/client-budgets'

const ROOT = join(__dirname, '../..')
const src = (rel: string) => readFileSync(join(ROOT, rel), 'utf8')

function harness(chats = { n: 0, renderMs: 0, commitMs: 0 }) {
  let t = 1_000
  const frames: Array<() => void> = []
  const tasks: Array<() => void> = []
  const dispatches: Array<(at: number) => void> = []
  const clicks: Array<{ ms: number; parts: Partial<Record<ClickPart, number>> }> = []
  const notes: Array<{ message: string; data: Record<string, unknown> }> = []
  const asked: Array<[number, number]> = []
  let stops = 0
  const c = createClickLatency({
    now: () => t,
    raf: (cb) => { frames.push(cb) },
    afterPaint: (then) => { frames.push(() => { const frameAt = t; tasks.push(() => then(t, frameAt)) }) },
    afterDispatch: (_e, then) => { dispatches.push(then); return () => { stops++ } },
    recordClick: (ms, parts) => { clicks.push({ ms, parts: { ...parts } }) },
    chatDraws: (since, until) => { asked.push([since, until]); return chats },
    hidden: () => false,
    record: () => {},
    note: (message, data) => { notes.push({ message, data }) },
    cause: () => () => ({}),
  })
  return {
    click: (at: number) => c.onClick({ timeStamp: at, target: null, isTrusted: true }),
    at: (v: number) => { t = v },
    /** The watch sees an end of the click's dispatch (React's root, then the window). */
    dispatched: (at: number) => { t = at; for (const cb of dispatches) cb(at) },
    frame: (at: number, drawMs: number) => { t = at; for (const cb of frames.splice(0)) cb(); t = at + drawMs; for (const cb of tasks.splice(0)) cb() },
    clicks, notes, asked, stops: () => stops,
  }
}

describe('a click in parts', () => {
  it('its dispatch, the wait for the frame and the frame: exact, recorded with its paint time, and they add up to it', () => {
    const h = harness()
    h.at(1_005) // the capture listener, 5 ms after the click's time stamp
    h.click(1_000)
    h.dispatched(1_120) // React's root: every React handler and its commit
    h.dispatched(1_140) // the window: the window's own listeners too, 140 ms after the stamp
    h.frame(1_170, 25) // a timer ran 30 ms before the frame; the frame took 25
    expect(h.clicks).toEqual([{ ms: 195, parts: { clickInput: 140, clickToFrame: 30, clickFrame: 25 } }])
    const p = h.clicks[0]!.parts
    expect(p.clickInput! + p.clickToFrame! + p.clickFrame!).toBe(h.clicks[0]!.ms)
    // The watch ends at the frame: no listener outlives the click.
    expect(h.stops()).toBe(1)
  })

  it('the chats that drew in that time are asked for over the click to its frame drawn, and reported beside', () => {
    const h = harness({ n: 2, renderMs: 90, commitMs: 30 })
    h.at(1_002)
    h.click(1_000)
    h.dispatched(1_130)
    h.frame(1_150, 20)
    expect(h.asked).toEqual([[1_000, 1_170]])
    expect(h.clicks[0]!.parts).toEqual({ clickInput: 130, clickToFrame: 20, clickFrame: 20, clickChatRender: 90, clickChatCommit: 30 })
  })

  it('a click whose dispatch end was never seen reports its frame part only', () => {
    const h = harness()
    h.at(1_003)
    h.click(1_000)
    h.frame(1_090, 12)
    expect(h.clicks[0]!.parts).toEqual({ clickFrame: 12 })
  })

  it('a click over its budget carries its parts on its line, in whole ms that add up to its paintMs', () => {
    const h = harness({ n: 1, renderMs: 60.4, commitMs: 20.6 })
    h.at(1_000.1)
    h.click(1_000)
    h.dispatched(1_100.4)
    h.frame(1_110.8, 5.4)
    // Its line is written when it settles: frames on, a quiet stretch with no long one.
    for (let at = 1_130; at <= 1_116 + QUIET_MS + 32; at += 16) h.frame(at, 2)
    const line = h.notes.find((n) => n.message === 'click over budget')
    expect(line?.data.paintMs).toBe(116)
    expect(line?.data.parts).toEqual({ clickInput: 100, clickToFrame: 11, clickFrame: 5, clickChatRender: 60, clickChatCommit: 21 })
  })

  it('roundedParts rounds the running total, so the parts add up as the exact ones do', () => {
    expect(roundedParts({ clickInput: 100.4, clickToFrame: 10.4, clickFrame: 5.4 })).toEqual({ clickInput: 100, clickToFrame: 11, clickFrame: 5 })
    expect(roundedParts({ clickFrame: 12.6 })).toEqual({ clickFrame: 13 })
  })

  it('clickParts keeps every part inside the click: a dispatch end after the frame is not one', () => {
    expect(clickParts(1_000, 1_300, 1_200, 1_250, { n: 0, renderMs: 0, commitMs: 0 })).toEqual({ clickFrame: 50 })
  })
})

describe('the end of a click\'s dispatch', () => {
  class Target {
    listeners: Array<(e: unknown) => void> = []
    addEventListener(type: string, fn: (e: unknown) => void) { if (type === 'click') this.listeners.push(fn) }
    removeEventListener(type: string, fn: (e: unknown) => void) { if (type === 'click') this.listeners = this.listeners.filter((f) => f !== fn) }
    fire(e: unknown) { for (const fn of [...this.listeners]) fn(e) }
  }
  const at = (ms: number) => vi.spyOn(performance, 'now').mockReturnValue(ms)
  afterEach(() => { vi.restoreAllMocks() })

  it('is heard on a kept element, React\'s root and then the window, for this click alone, and the stop takes every listener away', () => {
    const kept = new Target()
    const root = new Target()
    const win = new Target()
    const click = {} as Event
    const seen: number[] = []
    const stop = watchDispatchEnd(click, (t) => seen.push(t), [kept, root, win] as unknown as EventTarget[])
    // A click a handler dispatches inside it (a hidden input's .click()) is passed over.
    at(5); kept.fire({}); root.fire({}); win.fire({})
    at(8); kept.fire(click)
    at(10); root.fire(click)
    at(12); win.fire(click)
    expect(seen).toEqual([8, 10, 12])
    stop()
    expect([kept.listeners.length, root.listeners.length, win.listeners.length]).toEqual([0, 0, 0])
  })

  it('the page watches every kept element around the click, inner first, then React\'s root and the window', () => {
    // A kept chain (kept-element.ts names each element), and inside it the minimize key, which
    // carries the attribute for its own reason (MinimizeKey.tsx data-kept="true").
    const dom = parseHTML('<!doctype html><html><body><div id="root"><div data-kept="root"><div data-kept="chatCol"><button data-kept="true">x</button></div></div></div></body></html>')
    vi.stubGlobal('document', dom.document)
    vi.stubGlobal('window', dom.window)
    try {
      const at = dispatchEndTargets(dom.document.querySelector('button'))
      expect(at.slice(0, 3).map((t) => (t as Element).getAttribute('data-kept'))).toEqual(['true', 'chatCol', 'root'])
      expect(at.slice(3)).toEqual([dom.document.getElementById('root'), dom.window])
      expect(dispatchEndTargets(dom.document.getElementById('root'))).toEqual([dom.document.getElementById('root'), dom.window])
      // The attribute click-latency.ts names is the one kept-element.ts writes.
      expect(KEPT_ATTR).toBe('data-kept')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('a click stopped before the window ends at the root, and the next click\'s watch takes the last one\'s listeners away', () => {
    const root = new Target()
    const win = new Target()
    const first = {} as Event
    const seen: number[] = []
    watchDispatchEnd(first, (t) => seen.push(t), [root, win] as unknown as EventTarget[])
    at(30); root.fire(first)
    expect(seen).toEqual([30])
    const stop = watchDispatchEnd({} as Event, () => {}, [root, win] as unknown as EventTarget[])
    expect([root.listeners.length, win.listeners.length]).toEqual([1, 1])
    stop()
    expect([root.listeners.length, win.listeners.length]).toEqual([0, 0])
  })
})

describe('a chat history\'s draw on the page clock', () => {
  it('six marks: a render span, and a commit of two stretches inside the chat', () => {
    const m = newChatDrawMarks()
    const clock = vi.spyOn(performance, 'now')
    const at = (ms: number) => { clock.mockReturnValue(ms) }
    try {
      at(2_000); chatDrawStart(m)
      at(2_080); chatDrawn(m)
      at(2_100); chatMutationStart(m)
      at(2_110); chatMutationEnd(m)
      at(2_150); chatLayoutStart(m)
      at(2_170); chatDrawDone(m)
      // A draw React threw away: started and drawn, never committed.
      at(2_200); chatDrawStart(m)
      at(2_260); chatDrawn(m)
      expect(chatDrawsBetween(1_990, 2_300)).toEqual({ n: 1, renderMs: 80, commitMs: 30 })
      // Outside the window asked for: not counted.
      expect(chatDrawsBetween(2_010, 2_300).n).toBe(0)
      expect(chatDrawsBetween(1_990, 2_160).n).toBe(0)
    } finally {
      clock.mockRestore()
    }
  })

  describe('under React', () => {
    let root: Root | undefined
    afterEach(async () => {
      if (root) await act(async () => root!.unmount())
      root = undefined
      vi.unstubAllGlobals()
      vi.restoreAllMocks()
    })

    it('two chats in one commit beside other work: each counts its own render and commit, never the other\'s or the page\'s', async () => {
      const dom = parseHTML('<!doctype html><html><body></body></html>')
      vi.stubGlobal('window', dom.window)
      vi.stubGlobal('document', dom.document)
      vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
      let t = 10_000
      vi.spyOn(performance, 'now').mockImplementation(() => t)
      /** Work that costs `ms` on the fake clock: in a body, a DOM write (insertion effect) or a layout effect. */
      function Work({ render = 0, write = 0, layout = 0 }: { render?: number; write?: number; layout?: number; v?: number }) {
        t += render
        useInsertionEffect(() => { t += write })
        useLayoutEffect(() => { t += layout })
        return null
      }
      /** A history as SessionChatHistory marks it: its body first, its own layout effect last, ChatDrawFirst and ChatDrawLast around its children. */
      function History({ children }: { children: ReactNode; v: number }) {
        const marks = useState(newChatDrawMarks)[0]
        chatDrawStart(marks)
        useLayoutEffect(() => { t += 2 })
        useLayoutEffect(() => { chatDrawDone(marks) })
        return createElement(Fragment, null, createElement(ChatDrawFirst, { marks }), children, createElement(ChatDrawLast, { marks }))
      }
      const Still = memo(History)
      const page = (v: number) => createElement(Fragment, null,
        createElement(Work, { v, render: 7, write: 100, layout: 1_000 }),
        createElement(History, { v }, createElement(Work, { v, render: 10, write: 3, layout: 5 })),
        createElement(Work, { v, render: 7, write: 100, layout: 1_000 }),
        createElement(History, { v }, createElement(Work, { v, render: 20, write: 6, layout: 8 }), createElement(Work, { v, render: 1 })),
        createElement(Still, { v: 0 }, null),
        createElement(Work, { v, render: 7, write: 100, layout: 1_000 }))
      const host = document.createElement('div')
      document.body.append(host)
      root = createRoot(host)
      await act(async () => root!.render(page(1)))
      // Each chat: its children's bodies, then its children's DOM writes and layout effects and its
      // own other layout effect (2 ms); a chat that did not draw adds nothing.
      const since = t
      await act(async () => root!.render(page(2)))
      expect(chatDrawsBetween(since, t)).toEqual({ n: 2, renderMs: 10 + 21, commitMs: (3 + 5 + 2) + (6 + 8 + 2) })
    })
  })
})

describe('the parts in the minute\'s report and on the server\'s line', () => {
  it('a window keeps each part\'s numbers beside the budgets, and the server reads only known parts with sane numbers', () => {
    const w = new BudgetWindow(0)
    w.add('click', 195)
    w.addPart('clickInput', 140)
    w.addPart('clickFrame', 25)
    const report = w.take(60_000)!
    expect(report.parts).toEqual({ clickInput: { n: 1, p50: 140, p95: 140, max: 140, sum: 140 }, clickFrame: { n: 1, p50: 25, p95: 25, max: 25, sum: 25 } })
    const read = readBudgetReport({ ...report, parts: { ...report.parts, chatTitle: { n: 1, p50: 1, p95: 1, max: 1, sum: 1 }, clickToFrame: { n: 1, p50: 'x', p95: 1, max: 1 } } })
    expect(Object.keys(read!.parts!)).toEqual(['clickInput', 'clickFrame'])
    expect(partLogFields(read!)).toEqual({ clickInput: { n: 1, p50: 140, p95: 140, max: 140 }, clickFrame: { n: 1, p50: 25, p95: 25, max: 25 } })
  })

  it('the server takes no part with more samples than clicks, out of order, inherited, or with no click at all', () => {
    const click = { n: 2, p50: 100, p95: 200, max: 200, over: 2, sum: 300, hist: {} }
    const part = { n: 2, p50: 10, p95: 20, max: 20, sum: 30 }
    const read = (parts: unknown, stats: Record<string, unknown> = { click }) => readBudgetReport({ windowMs: 60_000, stats, parts })?.parts
    expect(read({ clickInput: part })).toEqual({ clickInput: part })
    expect(read({ clickInput: { ...part, n: 3 } })).toBeUndefined()
    expect(read({ clickInput: { ...part, p50: 30 } })).toBeUndefined()
    expect(read({ clickInput: { ...part, max: 15 } })).toBeUndefined()
    expect(read(Object.create({ clickInput: part }))).toBeUndefined()
    expect(read({ clickInput: part }, { key: { ...click } })).toBeUndefined()
  })

  it('the part names are the five, in their order', () => {
    expect(CLICK_PARTS).toEqual(['clickInput', 'clickToFrame', 'clickFrame', 'clickChatRender', 'clickChatCommit'])
  })
})

describe('the page wires every timing point', () => {
  const latency = src('web/src/utils/click-latency.ts')
  const budgets = src('web/src/utils/client-budgets.ts')
  const history = src('web/src/components/sessions/SessionChatHistory.tsx')
  const route = src('src/web/routes/browser-logs.ts')

  it('the dispatch end is watched where the page\'s handlers end, and the watch ends at the frame', () => {
    expect(latency).toMatch(/afterDispatch: \(e, then\) => watchDispatchEnd\(e as unknown as Event, then, dispatchEndTargets\(e\.target\)\)/)
    expect(latency).toMatch(/const stopWatch = deps\.afterDispatch\(e, /)
    expect(latency).toMatch(/deps\.afterPaint\(\(painted, frameAt\) => \{\s*stopWatch\(\);/)
  })

  it('the frame\'s time is read in its callback and handed on with the drawn time', () => {
    expect(budgets).toMatch(/afterPaint: \(then\) => deps\.raf\(\(\) => \{ const frameAt = deps\.now\(\); deps\.task\(\(\) => then\(deps\.now\(\), frameAt\)\); \}\)/)
  })

  it('a click and its parts go into the minute\'s report together, and the server logs them', () => {
    expect(latency).toMatch(/recordClick: \(ms, parts\) => clientBudgets\(\)\.recordClick\(ms, parts\)/)
    expect(budgets).toMatch(/const n = win\.add\('click', ms\);\s*if \(n\) for \(const \[name, v\] of Object\.entries\(parts\) as Array<\[ClickPart, number\]>\) win\.addPart\(name, v\);/)
    expect(route).toMatch(/const clickParts = partLogFields\(report\)/)
    expect(route).toMatch(/\.\.\.\(clickParts \? \{ clickParts \} : \{\}\)/)
  })

  it('the chat history marks its body and its own last layout effect, with ChatDrawFirst and ChatDrawLast as its first and last children', () => {
    expect(latency).toMatch(/chatDraws: chatDrawsBetween/)
    expect(history).toMatch(/countRender\('SessionChatHistory'\);[\s\S]{0,400}chatDrawStart\(drawMarks\)/)
    expect(history).toMatch(/useLayoutEffect\(\(\) => \{ chatDrawDone\(drawMarks\); \}\);\s*return \(\s*<RowDisclosureScope\.Provider value=\{sessionId\}>\s*<ChatDrawFirst marks=\{drawMarks\} \/>/)
    expect(history).toMatch(/<ChatDrawLast marks=\{drawMarks\} \/>\s*<\/RowDisclosureScope\.Provider>\s*\);\s*\}\);/)
  })
})
