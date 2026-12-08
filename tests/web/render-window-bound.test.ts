/**
 * The render window has an end for a reader who does not follow the bottom (render-window.ts
 * `bound`).
 *
 * Measured 2026-12-08: every "Load earlier turns" press added rows for good. 48 presses on a
 * 940-turn session drew 1,880 rows (about 53,000 elements); Chromium went 240 to 427 MB, Linux
 * WebKit 553 to 1,218 MB, and the Mac app's WebKit 824 to 2,789 MB, a peak it keeps after the rows
 * go. Reopening a session whose kept place was at the top drew the whole history again.
 *
 * These tests drive the window the way SessionChatHistory does (the request grows with each press,
 * is lowered after a cut above, the reader's row is the focus) through every kind of growth and
 * check the class: the window never spans more than the cap once the box is still, never more
 * than half the cap again while it scrolls, and the reader's row is always drawn.
 */
import { describe, expect, it } from 'vitest'
import { computeRenderWindow, mergeStretches, runStretches, type RenderWindow, type RenderWindowBound, type RenderWindowState } from '@/components/sessions/render-window'

const CAP = 500
const BELOW = 150
const EDGE = 60
const TURN_LIMIT = 40

const conv = (n: number, from = 0) => Array.from({ length: n }, (_, i) => ({ msgId: `m${from + i}` }))
const fresh: RenderWindowState = { start: null, anchor: null }

interface Sim {
  msgs: { msgId?: string }[]
  /** Rows from the end the reader asked for (truncationOffset). */
  raw: number
  w: RenderWindow
}

/** One pass as the component runs it, off the live end. */
function pass(sim: Sim, focus: number | null, settled: boolean, extra: Partial<RenderWindowBound> = {}): RenderWindow {
  const bound: RenderWindowBound = { cap: CAP, below: BELOW, edge: EDGE, focus: () => focus, settled, ...extra }
  const w = computeRenderWindow(sim.msgs, Math.max(sim.raw, TURN_LIMIT), sim.w, undefined, { rows: 0, first: 40, mustShow: sim.raw }, bound)
  // The component lowers its request to the rows still drawn after a cut above.
  if (w.cutAbove) sim.raw = Math.min(sim.raw, sim.msgs.length - w.start)
  sim.w = w
  return w
}

/** "Load earlier turns": the request reaches `rows` above the drawn start. */
function press(sim: Sim, rows: number): void {
  sim.raw = sim.msgs.length - sim.w.start + rows
}

function opened(n: number): Sim {
  const msgs = conv(n)
  return { msgs, raw: 0, w: computeRenderWindow(msgs, TURN_LIMIT, fresh) }
}

const span = (w: RenderWindow) => w.end - w.start

/** A small seeded generator, so a failing sequence can be replayed. */
function rng(seed: number): () => number {
  let x = seed >>> 0
  return () => {
    x = (x * 1664525 + 1013904223) >>> 0
    return x / 2 ** 32
  }
}

describe('render window end (bound)', () => {
  it('48 presses of "Load earlier turns" keep at most the cap, the reader\'s row drawn each time', () => {
    const sim = opened(3760)
    for (let i = 0; i < 48; i++) {
      // The reader is at the top of what is drawn, under the button.
      const reading = sim.w.start
      press(sim, 40)
      const w = pass(sim, reading, false)
      expect(span(w)).toBeLessThanOrEqual(CAP)
      expect(reading).toBeGreaterThanOrEqual(w.start)
      expect(reading).toBeLessThan(w.end)
    }
    // Every press opened rows above: the window moved up through the history.
    expect(sim.w.start).toBe(3760 - 40 - 48 * 40)
    expect(sim.w.end).toBe(sim.w.start + CAP)
    expect(sim.w.endAnchor).toEqual({ msgId: `m${sim.w.end - 1}`, offset: 0 })
  })

  it('one press that opens more rows than the cap keeps the reader and at most the cap', () => {
    const sim = opened(6000)
    const reading = sim.w.start
    press(sim, 4000)
    const w = pass(sim, reading, false)
    expect(span(w)).toBeLessThanOrEqual(CAP)
    expect(reading).toBeGreaterThanOrEqual(w.start)
    expect(reading).toBeLessThan(w.end)
    expect(w.cutAbove).toBe(true)
  })

  it('scrolling down through dropped rows draws them again, reaching the newest row', () => {
    const sim = opened(3760)
    for (let i = 0; i < 48; i++) { const r = sim.w.start; press(sim, 40); pass(sim, r, true) }
    let reading = sim.w.start
    let peak = 0
    let passes = 0
    while (reading < 3759) {
      // The reader scrolls three rows a pass; the box keeps scrolling (not settled) on most.
      reading = Math.min(3759, reading + 3)
      const w = pass(sim, reading, passes++ % 5 === 0)
      peak = Math.max(peak, span(w))
      expect(reading).toBeGreaterThanOrEqual(w.start)
      expect(reading).toBeLessThan(w.end)
    }
    expect(sim.w.end).toBe(3760)
    expect(sim.w.endAnchor).toBeNull()
    // While the box scrolls the cut above waits, never past half the cap again.
    expect(peak).toBeLessThanOrEqual(CAP * 1.5)
    // Once still, the cap holds.
    expect(span(pass(sim, reading, true))).toBeLessThanOrEqual(CAP)
  })

  it('random growth sequences (presses, scrolls, new rows, jumps) hold the cap and the reader\'s row', () => {
    for (let seed = 1; seed <= 40; seed++) {
      const r = rng(seed)
      const sim = opened(2000 + Math.floor(r() * 3000))
      let reading = sim.w.start
      for (let step = 0; step < 120; step++) {
        const act = r()
        if (act < 0.3) {
          reading = sim.w.start
          press(sim, 1 + Math.floor(r() * (r() < 0.1 ? 3000 : 80)))
        } else if (act < 0.7) {
          reading = Math.max(sim.w.start, Math.min(sim.msgs.length - 1, reading + Math.floor((r() - 0.3) * 60)))
        } else if (act < 0.85) {
          sim.msgs = [...sim.msgs, ...conv(1 + Math.floor(r() * 20), sim.msgs.length)]
        } else {
          // A jump anywhere in the rows held (the find bar, a pin, a restore).
          reading = Math.floor(r() * sim.msgs.length)
          sim.raw = Math.max(sim.raw, sim.msgs.length - reading)
        }
        const settled = r() < 0.5
        const w = pass(sim, reading, settled)
        expect(span(w), `seed ${seed} step ${step}`).toBeLessThanOrEqual(settled ? CAP : CAP * 1.5)
        expect(reading, `seed ${seed} step ${step}`).toBeGreaterThanOrEqual(w.start)
        expect(reading, `seed ${seed} step ${step}`).toBeLessThan(w.end)
        reading = Math.max(w.start, Math.min(w.end - 1, reading))
      }
    }
  })

  it('a jump below the drawn end moves the window to it', () => {
    const sim = opened(3760)
    for (let i = 0; i < 30; i++) { const r = sim.w.start; press(sim, 40); pass(sim, r, true) }
    expect(sim.w.end).toBeLessThan(3760)
    const w = pass(sim, 3700, true)
    expect(w.end).toBe(3760)
    expect(w.start).toBeLessThanOrEqual(3700)
    expect(span(w)).toBeLessThanOrEqual(CAP)
  })

  it('the box near the drawn end on screen draws on below, even when the rows are few', () => {
    const sim = opened(3760)
    for (let i = 0; i < 30; i++) { const r = sim.w.start; press(sim, 40); pass(sim, r, true) }
    const end = sim.w.end
    // The reader's row is far above the drawn end in rows, but the rows are tall.
    const w = pass(sim, end - 200, false, { nearEnd: true })
    expect(w.end).toBeGreaterThanOrEqual(end + EDGE)
  })

  it('the end follows its row: an older page prepended, new rows appended', () => {
    const sim = opened(3760)
    for (let i = 0; i < 30; i++) { const r = sim.w.start; press(sim, 40); pass(sim, r, true) }
    const lastId = sim.msgs[sim.w.end - 1]!.msgId
    const firstId = sim.msgs[sim.w.start]!.msgId
    // 400 older rows land in front, and 25 new ones at the end.
    // The request counts from the end, as truncationOffset does: neither moves it.
    sim.msgs = [...conv(400, -400), ...sim.msgs, ...conv(25, 3760)]
    const w = pass(sim, sim.msgs.findIndex((m) => m.msgId === firstId), true)
    expect(sim.msgs[w.end - 1]!.msgId).toBe(lastId)
    expect(sim.msgs[w.start]!.msgId).toBe(firstId)
  })

  it('a window that reaches the tail takes the new rows a live session adds', () => {
    const sim = opened(300)
    press(sim, 40)
    pass(sim, 230, true)
    expect(sim.w.end).toBe(300)
    sim.msgs = [...sim.msgs, ...conv(5, 300)]
    expect(pass(sim, 230, true).end).toBe(305)
  })

  it('a skipped stretch counts as no rows', () => {
    const sim = opened(3760)
    // A find far back: its turn, then 3,000 rows left out, then the tail drawn before.
    sim.raw = 3760 - 100
    const w = pass(sim, 100, true, { skipped: [{ start: 110, end: 3110 }] })
    expect(w.start).toBe(100)
    // The turn's 10 rows and 490 after the stretch: the cap, the 3,000 left out not counted.
    expect(w.end).toBe(3600)
  })

  it('a reader following the bottom keeps today\'s window, and is taken to the tail when rows below were dropped', () => {
    const msgs = conv(3760)
    const follow = { tailLimit: TURN_LIMIT, slack: 40 }
    const tail = computeRenderWindow(msgs, TURN_LIMIT, fresh, follow)
    expect(tail).toMatchObject({ start: 3720, end: 3760, endAnchor: null })
    expect(tail.toEnd).toBeUndefined()

    const sim = opened(3760)
    for (let i = 0; i < 30; i++) { const r = sim.w.start; press(sim, 40); pass(sim, r, true) }
    expect(sim.w.end).toBeLessThan(3760)
    const back = computeRenderWindow(sim.msgs, Math.max(sim.raw, TURN_LIMIT), sim.w, follow, { rows: 0, first: 40, mustShow: sim.raw })
    // The default tail only, however many rows were asked for above it: the arrow from far up
    // draws a screen's worth, never the cap in one pass.
    expect(back).toMatchObject({ start: 3720, end: 3760, endAnchor: null, trimmed: true, toEnd: true })
  })

  it('a running turn\'s live end within reach of the reader stays drawn: rows far above drop instead', () => {
    const sim = opened(3760)
    for (let i = 0; i < 30; i++) { const r = sim.w.start; press(sim, 40); pass(sim, r, true) }
    // The reader scrolls down to 300 rows above the tail; a new row streams in.
    const reading = 3760 - 300
    sim.raw = sim.msgs.length - Math.min(sim.w.start, reading)
    pass(sim, reading, true)
    sim.msgs = [...sim.msgs, ...conv(1, 3760)]
    const live = pass(sim, reading, true, { tailLive: true })
    expect(live.end).toBe(3761)
    expect(live.endAnchor).toBeNull()
    expect(span(live)).toBeLessThanOrEqual(CAP)
    expect(reading).toBeGreaterThanOrEqual(live.start)
    // The same reader with no turn running: the rows far below may drop as before.
    const sim2 = opened(3760)
    for (let i = 0; i < 30; i++) { const r = sim2.w.start; press(sim2, 40); pass(sim2, r, true) }
    sim2.raw = sim2.msgs.length - Math.min(sim2.w.start, 3760 - 450)
    expect(pass(sim2, 3760 - 450, true).end).toBeLessThan(3760)
  })

  it('where rows above are held on purpose (a question page, the review pane), only rows below drop', () => {
    const sim = opened(3760)
    for (let i = 0; i < 30; i++) { const r = sim.w.start; press(sim, 40); pass(sim, r, true, { keepAbove: true }) }
    const start = sim.w.start
    // The reader goes down 600 rows: the rows above stay, the end follows the reader.
    const reading = start + 600
    const w = pass(sim, reading, true, { keepAbove: true })
    expect(w.start).toBe(start)
    expect(w.cutAbove).toBeUndefined()
    expect(w.cutWaits).toBeUndefined()
    expect(reading).toBeLessThan(w.end)
    // Switching such a view on after many presses draws no more rows than it did: no pass draws
    // every row below at once.
    const sim2 = opened(3760)
    for (let i = 0; i < 48; i++) { const r = sim2.w.start; press(sim2, 40); pass(sim2, r, true) }
    expect(span(pass(sim2, sim2.w.start, true, { keepAbove: true }))).toBeLessThanOrEqual(CAP)
  })

  it('cut points move to a turn\'s start, never drawing more rows, never stopping the reader', () => {
    // Turns of 4 rows: 0, 4, 8, ...
    const turnStart = (i: number) => i % 4 === 0
    const sim = opened(3760)
    for (let i = 0; i < 30; i++) { const r = sim.w.start; press(sim, 40); pass(sim, r, true, { turnStart }) }
    expect(sim.w.end % 4).toBe(0)
    expect(span(sim.w)).toBeLessThanOrEqual(CAP)
    // Scrolling down still reaches the tail.
    let reading = sim.w.start
    while (reading < 3759) {
      reading = Math.min(3759, reading + 5)
      const w = pass(sim, reading, true, { turnStart })
      expect(reading).toBeLessThan(w.end)
      if (w.cutAbove) expect(w.start % 4).toBe(0)
    }
    expect(sim.w.end).toBe(3760)
    // One turn longer than the rows a pass draws on: the end still moves past it.
    const long = (i: number) => i === 0 || i === 3000
    const sim2 = opened(3760)
    for (let i = 0; i < 30; i++) { const r = sim2.w.start; press(sim2, 40); pass(sim2, r, true, { turnStart: long }) }
    let at = sim2.w.start
    while (at < 3759) { at = Math.min(3759, at + 7); const w = pass(sim2, at, true, { turnStart: long }); expect(at).toBeLessThan(w.end) }
  })

  it('where the reader is not known, nothing is cut', () => {
    const sim = opened(3760)
    for (let i = 0; i < 30; i++) { const r = sim.w.start; press(sim, 40); pass(sim, r, true) }
    const before = { start: sim.w.start, end: sim.w.end }
    // Many more rows asked for, the box gone (a hidden panel): no row drops, above or below.
    press(sim, 400)
    const w = pass(sim, null, true)
    expect(w.end).toBe(before.end)
    expect(w.start).toBe(before.start - 400)
    expect(w.cutAbove).toBeUndefined()
  })

  it('a cut above that waits for the box says so, and stops waiting once the box is still', () => {
    const sim = opened(3760)
    for (let i = 0; i < 30; i++) { const r = sim.w.start; press(sim, 40); pass(sim, r, true) }
    // The reader scrolls down past the drawn end while the box moves: rows below are drawn
    // again, the rows above wait.
    const reading = sim.w.end - 10
    const moving = pass(sim, reading, false)
    expect(span(moving)).toBeGreaterThan(CAP)
    expect(moving.cutWaits).toBe(true)
    const still = pass(sim, reading, true)
    expect(span(still)).toBeLessThanOrEqual(CAP)
    expect(still.cutWaits).toBeUndefined()
    // Still and at the cap: nothing waits, so no pass is asked for again.
    expect(pass(sim, reading, true).cutWaits).toBeUndefined()
  })

  it('a turn\'s tool calls count as the one row they draw: a press on tool-heavy turns opens them all', () => {
    // 45 turns of a question, 100 tool calls and an answer (102 rows each), as the browser
    // fixture of show-earlier-scroll-anchor.spec.ts has them.
    const PER = 102
    const msgs = conv(45 * PER)
    const light = (i: number) => { const k = i % PER; return k > 0 && k < PER - 1 }
    const runs = runStretches(msgs.length, light)
    expect(runs[0]).toEqual({ start: 2, end: 101 })
    // Ten turns drawn, the reader at the first of them, then a press opens twenty more.
    const sim: Sim = { msgs, raw: 0, w: computeRenderWindow(msgs, 10 * PER, fresh) }
    const reading = sim.w.start
    sim.raw = msgs.length - sim.w.start + 20 * PER
    const w = pass(sim, reading, true, { skipped: runs })
    expect(w.start).toBe(msgs.length - 30 * PER)
    expect(w.end).toBe(msgs.length)
    expect(w.cutAbove).toBeUndefined()
  })

  it('stretches merge into one sorted list that counts each row once', () => {
    expect(mergeStretches([{ start: 10, end: 20 }, { start: 40, end: 50 }], [{ start: 15, end: 30 }, { start: 60, end: 61 }]))
      .toEqual([{ start: 10, end: 30 }, { start: 40, end: 50 }, { start: 60, end: 61 }])
    expect(runStretches(6, (i) => i !== 2)).toEqual([{ start: 1, end: 2 }, { start: 4, end: 6 }])
  })

  it('a reader who asks for the live end goes there in one pass, at most the cap, held rows above or not', () => {
    for (const keepAbove of [false, true]) {
      const sim = opened(3760)
      for (let i = 0; i < 30; i++) { const r = sim.w.start; press(sim, 40); pass(sim, r, true, { keepAbove }) }
      expect(sim.w.end, 'rows below are held').toBeLessThan(3760 - CAP)
      // The arrow, End or a send while the review pane holds the window (no follow): one pass.
      const w = pass(sim, sim.w.start, false, { keepAbove, toEnd: true })
      expect(w).toMatchObject({ end: 3760, endAnchor: null, toEnd: true, cutAbove: true })
      expect(span(w), `keepAbove ${keepAbove}`).toBeLessThanOrEqual(CAP)
      expect(w.start).toBe(3760 - CAP)
      // The next pass stays there.
      const next = pass(sim, 3700, true, { keepAbove })
      expect(next).toMatchObject({ start: 3760 - CAP, end: 3760 })
    }
    // Already at the live end: nothing moves.
    const sim = opened(300)
    press(sim, 40)
    expect(pass(sim, 250, true, { toEnd: true })).toMatchObject({ start: 220, end: 300 })
  })

  it('an end that reaches a run takes all of it, so a run is never cut after its first call', () => {
    // A run of 100 calls at 599..698 (its first counted, the rest a skipped stretch), then its
    // answer at 699: the cap's last row is the run's first call.
    const msgs = conv(1000)
    const run = [{ start: 600, end: 699 }]
    const w = computeRenderWindow(msgs, 900, fresh, undefined, { rows: 0, first: 40, mustShow: 900 },
      { cap: CAP, below: BELOW, edge: EDGE, focus: () => 100, settled: true, skipped: run })
    expect(w.start).toBe(100)
    expect(w.end, 'the whole run is drawn').toBe(699)
  })

  it('a short session off the live end draws exactly what it drew before', () => {
    const sim = opened(300)
    press(sim, 40)
    const w = pass(sim, 250, true)
    expect(w).toMatchObject({ start: 220, end: 300, endAnchor: null })
    expect(w.cutAbove).toBeUndefined()
  })
})
