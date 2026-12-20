/**
 * Where a click's first frame went, in parts (web/src/utils/click-latency.ts, CLICK_PARTS in
 * src/core/usage-watch/client-budgets.ts): the click's dispatch, the wait for the frame, the frame,
 * and the chat histories that drew and committed meanwhile (web/src/utils/chat-draw-clock.ts).
 * 2026-12-20: the Mac app's chat opens spent 193 to 345 ms in the click's own task, and nothing in
 * real use said whether that was script, React's commit or a layout the script forced.
 *
 * Each timing point is held here: on a fake clock the parts are exact and the first three add up to
 * the click's paint time, and the page's own wiring (the window listener that ends the dispatch, the
 * frame's time, the chat history's four marks, the part samples into the minute's report and the
 * server's line) is read from the source. Take one point away and a test here fails.
 */
import { describe, it, expect, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { QUIET_MS, clickParts, createClickLatency } from '../../web/src/utils/click-latency'
import { chatCommitStart, chatDrawDone, chatDrawStart, chatDrawn, chatDrawsBetween, newChatDrawMarks } from '../../web/src/utils/chat-draw-clock'
import { BudgetWindow, CLICK_PARTS, partLogFields, readBudgetReport, type BudgetName, type ClickPart } from '../../src/core/usage-watch/client-budgets'

const ROOT = join(__dirname, '../..')
const src = (rel: string) => readFileSync(join(ROOT, rel), 'utf8')

function harness(chats = { n: 0, renderMs: 0, commitMs: 0 }) {
  let t = 1_000
  const frames: Array<() => void> = []
  const tasks: Array<() => void> = []
  const dispatches: Array<(at: number) => void> = []
  const samples: Array<[BudgetName, number]> = []
  const parts: Array<[ClickPart, number]> = []
  const notes: Array<{ message: string; data: Record<string, unknown> }> = []
  const asked: Array<[number, number]> = []
  const c = createClickLatency({
    now: () => t,
    raf: (cb) => { frames.push(cb) },
    afterPaint: (then) => { frames.push(() => { const frameAt = t; tasks.push(() => then(t, frameAt)) }) },
    afterDispatch: (_e, then) => { dispatches.push(then) },
    recordPart: (name, ms) => { parts.push([name, ms]) },
    chatDraws: (since, until) => { asked.push([since, until]); return chats },
    hidden: () => false,
    record: (name, ms) => { samples.push([name, ms]) },
    note: (message, data) => { notes.push({ message, data }) },
    cause: () => () => ({}),
  })
  return {
    click: (at: number) => c.onClick({ timeStamp: at, target: null, isTrusted: true }),
    at: (v: number) => { t = v },
    dispatched: (at: number) => { t = at; for (const cb of dispatches.splice(0)) cb(at) },
    frame: (at: number, drawMs: number) => { t = at; for (const cb of frames.splice(0)) cb(); t = at + drawMs; for (const cb of tasks.splice(0)) cb() },
    parts: () => Object.fromEntries(parts),
    paint: () => samples.filter(([n]) => n === 'click').map(([, ms]) => ms),
    notes, asked,
  }
}

describe('a click in parts', () => {
  it('its dispatch, the wait for the frame and the frame: exact, and they add up to its paint time', () => {
    const h = harness()
    h.at(1_005) // the capture listener, 5 ms after the click's time stamp
    h.click(1_000)
    h.dispatched(1_140) // every handler and React's commit: 140 ms after the stamp
    h.frame(1_170, 25) // a timer ran 30 ms before the frame; the frame took 25
    expect(h.paint()).toEqual([195])
    expect(h.parts()).toEqual({ clickInput: 140, clickToFrame: 30, clickFrame: 25 })
    const p = h.parts()
    expect(p.clickInput! + p.clickToFrame! + p.clickFrame!).toBe(h.paint()[0])
  })

  it('the chats that drew in that time are asked for over the click to its frame drawn, and reported beside', () => {
    const h = harness({ n: 2, renderMs: 90, commitMs: 30 })
    h.at(1_002)
    h.click(1_000)
    h.dispatched(1_130)
    h.frame(1_150, 20)
    expect(h.asked).toEqual([[1_000, 1_170]])
    expect(h.parts()).toEqual({ clickInput: 130, clickToFrame: 20, clickFrame: 20, clickChatRender: 90, clickChatCommit: 30 })
  })

  it('a click whose propagation was stopped (its dispatch end unseen) reports its frame part only', () => {
    const h = harness()
    h.at(1_003)
    h.click(1_000)
    h.frame(1_090, 12)
    expect(h.parts()).toEqual({ clickFrame: 12 })
  })

  it('a click over its budget carries its parts on its line, numbers only', () => {
    const h = harness({ n: 1, renderMs: 60.4, commitMs: 20.6 })
    h.at(1_001)
    h.click(1_000)
    h.dispatched(1_210.4)
    h.frame(1_240, 30)
    // Its line is written when it settles: frames on, a quiet stretch with no long one.
    for (let at = 1_286; at <= 1_270 + QUIET_MS + 32; at += 16) h.frame(at, 2)
    const line = h.notes.find((n) => n.message === 'click over budget')
    expect(line?.data.parts).toEqual({ clickInput: 210, clickToFrame: 30, clickFrame: 30, clickChatRender: 60, clickChatCommit: 21 })
  })

  it('clickParts keeps every part inside the click: a dispatch end after the frame is not one', () => {
    expect(clickParts(1_000, 1_300, 1_200, 1_250, { n: 0, renderMs: 0, commitMs: 0 })).toEqual({ clickFrame: 50 })
  })
})

describe('a chat history\'s draw on the page clock', () => {
  it('body, last child, first child\'s insertion effect, own layout effect: a render and a commit span', () => {
    const m = newChatDrawMarks()
    const clock = vi.spyOn(performance, 'now')
    const at = (ms: number) => { clock.mockReturnValue(ms) }
    try {
      at(2_000); chatDrawStart(m)
      at(2_080); chatDrawn(m)
      at(2_100); chatCommitStart(m)
      at(2_130); chatDrawDone(m)
      // A draw React threw away: started and drawn, never committed.
      at(2_200); chatDrawStart(m)
      at(2_260); chatDrawn(m)
      expect(chatDrawsBetween(1_990, 2_300)).toEqual({ n: 1, renderMs: 80, commitMs: 30 })
      // Outside the window asked for: not counted.
      expect(chatDrawsBetween(2_010, 2_300).n).toBe(0)
      expect(chatDrawsBetween(1_990, 2_120).n).toBe(0)
    } finally {
      clock.mockRestore()
    }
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

  it('the part names are the five, in their order', () => {
    expect(CLICK_PARTS).toEqual(['clickInput', 'clickToFrame', 'clickFrame', 'clickChatRender', 'clickChatCommit'])
  })
})

describe('the page wires every timing point', () => {
  const latency = src('web/src/utils/click-latency.ts')
  const budgets = src('web/src/utils/client-budgets.ts')
  const history = src('web/src/components/sessions/SessionChatHistory.tsx')
  const route = src('src/web/routes/browser-logs.ts')

  it('the dispatch ends at a window click listener, added for the click and matched to it', () => {
    expect(latency).toMatch(/afterDispatch: \(e, then\) => \{[\s\S]*?window\.addEventListener\('click', onDone\)/)
    expect(latency).toMatch(/if \(ev === \(e as unknown as Event\)\) then\(performance\.now\(\)\)/)
    expect(latency).toMatch(/deps\.afterDispatch\(e, /)
  })

  it('the frame\'s time is read in its callback and handed on with the drawn time', () => {
    expect(budgets).toMatch(/afterPaint: \(then\) => deps\.raf\(\(\) => \{ const frameAt = deps\.now\(\); deps\.task\(\(\) => then\(deps\.now\(\), frameAt\)\); \}\)/)
    expect(latency).toMatch(/deps\.afterPaint\(\(painted, frameAt\) =>/)
  })

  it('each part goes into the minute\'s report, and the server logs them', () => {
    expect(latency).toMatch(/recordPart: \(name, ms\) => clientBudgets\(\)\.recordPart\(name, ms\)/)
    expect(latency).toMatch(/deps\.recordPart\(name, ms\)/)
    expect(budgets).toMatch(/recordPart: \(name, ms\) => \{ if \(win\.addPart\(name, ms\)/)
    expect(route).toMatch(/clickParts: partLogFields\(report\)/)
  })

  it('the chat history marks its body, its first child\'s insertion effect, its last child and its own last layout effect', () => {
    expect(latency).toMatch(/chatDraws: chatDrawsBetween/)
    expect(history).toMatch(/countRender\('SessionChatHistory'\);[\s\S]{0,400}chatDrawStart\(drawMarks\)/)
    expect(history).toMatch(/useLayoutEffect\(\(\) => \{ chatDrawDone\(drawMarks\); \}\);\s*return \(\s*<RowDisclosureScope\.Provider value=\{sessionId\}>\s*<ChatCommitMark marks=\{drawMarks\} \/>/)
    expect(history).toMatch(/<ChatDrawnMark marks=\{drawMarks\} \/>\s*<\/RowDisclosureScope\.Provider>\s*\);\s*\}\);/)
    expect(history).toMatch(/function ChatCommitMark[\s\S]{0,120}useInsertionEffect\(\(\) => \{ chatCommitStart\(marks\); \}\)/)
    expect(history).toMatch(/function ChatDrawnMark[\s\S]{0,120}chatDrawn\(marks\)/)
  })
})
