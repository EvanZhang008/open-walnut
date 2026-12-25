/**
 * A key, click or send over its budget says where its frame went and on what page
 * (web/src/utils/frame-timing.ts, page-shape.ts, input-latency-monitor.ts keyDetail): the key's
 * class and parts (delay, handlers, to the frame, the frame), what the browser reported of the
 * frame where the engine reports it (Event Timing, Long Animation Frames), and the page's shape.
 * 2026-12-22: 202 of a day's 225 `key over budget` lines named nothing, and none said which page.
 *
 * Pinned here: the fields are on an over-budget line and on no other (nothing more is written for
 * a key within its budget, and the browser's report is not even read); a field the engine lacks is
 * left out; and nothing the person typed, no title, path, URL query or element id can reach a line,
 * however the page and the browser's entries are made.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createClientBudgets, MAX_LINES_PER_MIN } from '../../web/src/utils/client-budgets'
import { frameCause, markFrameCause } from '../../web/src/utils/frame-cause'
import { describeScript, fileName, invokerName, loafRec, readFrameTiming, setFrameTimingForTests, type FrameSpan, type LoafRec } from '../../web/src/utils/frame-timing'
import { lineLeaves, lineViolations, PRE_EXISTING } from '../../web/src/utils/line-fields'
import { createClickLatency } from '../../web/src/utils/click-latency'
import { switchData } from '../../web/src/utils/page-switch-latency'
import { initInputLatencyMonitor, keyClass, keyDetail, type KeyStart } from '../../web/src/utils/input-latency-monitor'
import { nodesClass, pageShape, resetPageShapeForTests, routeOf, textClass } from '../../web/src/utils/page-shape'
import { fitLine, LINE_MAX } from '../../web/src/utils/line-fit'
import { noteWork, resetFrameWorkForTests } from '../../web/src/utils/frame-work'
import fs from 'node:fs'
import path from 'node:path'

let clock = 9_000_000
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  setFrameTimingForTests({ event: false, loaf: false })
  resetPageShapeForTests()
  resetFrameWorkForTests()
})

function harness(timing?: (span: FrameSpan, then: (f: Record<string, unknown>) => void) => void) {
  vi.spyOn(performance, 'now').mockImplementation(() => clock)
  const frames: Array<() => void> = []
  const tasks: Array<() => void> = []
  const notes: Array<{ message: string; data: Record<string, unknown> }> = []
  const spans: FrameSpan[] = []
  const b = createClientBudgets({
    note: (message, data) => { notes.push({ message, data }) },
    now: () => clock,
    raf: (cb) => { frames.push(cb) },
    task: (cb) => { tasks.push(cb) },
    hidden: () => false,
    send: () => {},
    cause: () => () => ({}),
    timing: timing ?? ((span, then) => { spans.push(span); then({}) }),
  })
  /** The frame's callbacks run at `at`, its task `draw` ms later. */
  const frame = (at: number, draw = 4) => {
    clock = at
    for (const cb of frames.splice(0)) cb()
    clock = at + draw
    for (const cb of tasks.splice(0)) cb()
  }
  return { b, notes, spans, frame }
}

describe('a key over its budget', () => {
  it('carries its class and parts, which add up to its time with the frame', () => {
    clock += 10_000
    const h = harness()
    const k: KeyStart = { at: clock, handledAt: clock + 7, kind: 'char', dispatchedAt: clock + 19 }
    h.b.start('key', k.at, keyDetail(k)).done()
    h.frame(k.at + 52, 30)
    expect(h.notes).toHaveLength(1)
    const d = h.notes[0]!.data
    expect(d).toMatchObject({ ms: 82, budget: 50, key: 'char', parts: { delay: 7, handlers: 12, toFrame: 33 }, frame: 30 })
    const p = d.parts as Record<string, number>
    expect(p.delay + p.handlers + p.toFrame + (d.frame as number)).toBe(d.ms)
    // The browser's report is asked for the key's own span, waiting for its keydown's entry.
    expect(h.spans).toEqual([{ t0: k.at, frameAt: k.at + 52, painted: k.at + 82, inputType: 'keydown' }])
  })

  it('whose input dispatch end was not seen gives no handlers part, and to-frame starts at its keydown', () => {
    clock += 10_000
    const h = harness()
    const k: KeyStart = { at: clock, handledAt: clock + 3, kind: 'backspace' }
    h.b.start('key', k.at, keyDetail(k)).done()
    h.frame(k.at + 60, 5)
    expect(h.notes[0]!.data).toMatchObject({ ms: 65, key: 'backspace', parts: { delay: 3, toFrame: 57 }, frame: 5 })
    expect(h.notes[0]!.data.parts).not.toHaveProperty('handlers')
  })

  it('within its budget writes nothing and never asks for the browser report', () => {
    clock += 10_000
    const h = harness()
    const k: KeyStart = { at: clock, handledAt: clock + 1, kind: 'char', dispatchedAt: clock + 2 }
    h.b.start('key', k.at, keyDetail(k)).done()
    h.frame(k.at + 20, 4)
    expect(h.notes).toEqual([])
    expect(h.spans).toEqual([])
  })

  it('is written when the browser report is in, with its fields', () => {
    clock += 10_000
    let release: (() => void) | null = null
    const h = harness((_span, then) => { release = () => then({ eventTiming: { delay: 2, handlers: 9, presented: 88 }, loafs: [] }) })
    const k: KeyStart = { at: clock, handledAt: clock + 2, kind: 'enter', dispatchedAt: clock + 11 }
    h.b.start('key', k.at, keyDetail(k)).done()
    h.frame(k.at + 70)
    expect(h.notes).toEqual([])
    release!()
    expect(h.notes).toHaveLength(1)
    expect(h.notes[0]!.data).toMatchObject({ key: 'enter', eventTiming: { presented: 88 }, loafs: [] })
  })

  it('a send over its budget carries its frame and the report for its span, with no input to wait for', () => {
    clock += 10_000
    const h = harness()
    const t0 = clock
    const m = h.b.start('send', t0)
    clock += 180
    m.mark('rpc')
    m.done()
    h.frame(clock + 10, 40)
    expect(h.notes[0]!.data).toMatchObject({ ms: 230, steps: { rpc: 180 }, paint: 50, frame: 40 })
    expect(h.spans[0]).toMatchObject({ t0, inputType: undefined })
  })

  it('a send says when its own message was drawn, beside its steps and never one of them', () => {
    clock += 10_000
    const h = harness()
    const t0 = clock
    const m = h.b.start('send', t0)
    m.mark('bubble')
    m.drew('ownWords')
    h.frame(t0 + 40, 0)
    clock = t0 + 180
    m.mark('rpc')
    m.done()
    h.frame(t0 + 190, 40)
    expect(h.notes[0]!.data).toMatchObject({ ms: 230, ownWords: 40, steps: { bubble: 0, rpc: 180 }, paint: 50 })
    expect(Object.keys(h.notes[0]!.data.steps as object)).toEqual(['bubble', 'rpc'])
  })

  it('that time is read before the work that waits behind its frame, where the engine ranks tasks', () => {
    clock += 10_000
    vi.spyOn(performance, 'now').mockImplementation(() => clock)
    const frames: Array<() => void> = [], waiting: Array<() => void> = [], first: Array<() => void> = []
    const notes: Array<Record<string, unknown>> = []
    const b = createClientBudgets({
      note: (_message, data) => { notes.push(data) }, now: () => clock, raf: (cb) => { frames.push(cb) }, task: (cb) => { waiting.push(cb) }, nextTask: (cb) => { first.push(cb) },
      hidden: () => false, send: () => {}, cause: () => () => ({}), timing: (_span, then) => then({}),
    })
    const t0 = clock
    const m = b.start('send', t0)
    m.drew('ownWords')
    clock = t0 + 50
    for (const cb of frames.splice(0)) cb()
    clock = t0 + 60
    for (const cb of first.splice(0)) cb()
    clock = t0 + 300
    m.done()
    for (const cb of frames.splice(0)) cb()
    for (const cb of waiting.splice(0)) cb()
    expect(notes[0]).toMatchObject({ ms: 300, ownWords: 60 })
  })

  it('an answer that comes before that frame still leaves both on the line', () => {
    clock += 10_000
    const h = harness()
    const t0 = clock
    const m = h.b.start('send', t0)
    clock = t0 + 210
    m.drew('ownWords')
    m.mark('rpc')
    m.done()
    h.frame(t0 + 230, 0)
    expect(h.notes[0]!.data).toMatchObject({ ms: 230, ownWords: 230, steps: { rpc: 210 }, paint: 20 })
  })
})

describe('budget lines are capped a minute, and what the cap held is counted', () => {
  it('past 30 lines a minute, the rest are counted in one line when the minute ends and when the page hides', () => {
    clock += 10_000
    const h = harness()
    for (let i = 0; i < 35; i++) {
      h.b.start('key', clock).done()
      h.frame(clock + 60)
      clock += 100
    }
    expect(h.notes.filter((n) => n.message === 'key over budget')).toHaveLength(MAX_LINES_PER_MIN)
    h.b.noteHidden()
    expect(h.notes.at(-1)).toEqual({ message: 'budget lines not logged', data: { count: 5, by: { 'key over budget': 5 } } })
    // A new minute writes again.
    clock += 60_000
    h.b.start('send', clock).done()
    h.frame(clock + 300)
    expect(h.notes.at(-1)!.message).toBe('send over budget')
  })

  it('each kind has its own count: a minute of held keys never holds back a slow send or a page that never showed', () => {
    // Review r2 of the fix: one shared count let a second of a held Backspace turn a 2.5 s send 20 s later into a `+1`.
    clock += 10_000
    const h = harness()
    for (let i = 0; i < MAX_LINES_PER_MIN + 5; i++) {
      h.b.start('key', clock).done()
      h.frame(clock + 60)
      clock += 30
    }
    clock += 20_000
    h.b.start('send', clock).done()
    h.frame(clock + 2_500)
    // A page switch that never showed (until: given up after 10 s).
    h.b.until('pageSwitch', clock, () => false, { data: { from: 'home', to: 'org' } })
    for (let i = 0; i < 12; i++) h.frame(clock + 1_000)
    const messages = h.notes.map((n) => n.message)
    expect(messages.filter((m) => m === 'key over budget')).toHaveLength(MAX_LINES_PER_MIN)
    expect(messages).toContain('send over budget')
    expect(messages).toContain('pageSwitch never ready')
    h.b.noteHidden()
    const held = h.notes.at(-1)!
    expect(held).toEqual({ message: 'budget lines not logged', data: { count: 5, by: { 'key over budget': 5 } } })
    expect(lineViolations(held.data)).toEqual([])
  })
})

describe('keys by class, never by character', () => {
  it('names the kind of key', () => {
    expect(keyClass({ key: 'q' })).toBe('char')
    expect(keyClass({ key: '\u{1F600}' })).toBe('char')
    expect(keyClass({ key: 'Enter' })).toBe('enter')
    expect(keyClass({ key: 'Backspace' })).toBe('backspace')
    expect(keyClass({ key: 'Delete' })).toBe('delete')
    expect(keyClass({ key: 'Process', keyCode: 229 })).toBe('ime')
    expect(keyClass({ key: 'a', isComposing: true })).toBe('ime')
    expect(keyClass({ key: 'v', metaKey: true })).toBe('shortcut')
    expect(keyClass({ key: 'Dead' })).toBe('other')
  })

  it('the monitor hands the budget a key with its handled time, class and dispatch end', () => {
    const listeners = new Map<string, (e: Event) => void>()
    const ends = new Map<string, (e: Event) => void>()
    let t = 1_000
    const shown: KeyStart[] = []
    vi.stubGlobal('window', { location: { pathname: '/' } })
    const stop = initInputLatencyMonitor({
      now: () => t, raf: () => {}, report: () => {}, client: 'browser',
      target: { addEventListener: (type: string, l: (e: Event) => void) => { listeners.set(type, l) }, removeEventListener: () => {} } as never,
      endTarget: { addEventListener: (type: string, l: (e: Event) => void) => { ends.set(type, l) }, removeEventListener: () => {} } as never,
      keyShown: (k) => { shown.push(k) },
    })
    const box = { tagName: 'TEXTAREA' }
    t = 1_006
    listeners.get('keydown')!({ timeStamp: 1_000, target: box, key: 'x' } as unknown as Event)
    const input = { target: box, isTrusted: true } as unknown as Event
    t = 1_010
    listeners.get('input')!(input)
    t = 1_021
    ends.get('input')!(input)
    stop()
    expect(shown).toEqual([{ at: 1_000, handledAt: 1_006, kind: 'char', dispatchedAt: 1_021 }])
  })
})

const span = (t0: number, frameAt: number, painted: number, inputType?: string): FrameSpan => ({ t0, frameAt, painted, inputType })
const loaf = (o: Partial<LoafRec> & { start: number; end: number }): LoafRec => ({
  blocking: 0, renderStart: 0, styleLayoutStart: 0, scripts: 0, scriptMs: 0, forced: 0, topMs: 0, ...o,
})

describe('the browser report of a frame', () => {
  it('is nothing on an engine with neither API', () => {
    setFrameTimingForTests({ event: false, loaf: false })
    expect(readFrameTiming(span(100, 150, 160, 'keydown'))).toEqual({})
  })

  it('with Event Timing alone (WebKit 26.2): the key entry, and no long-frame field at all', () => {
    setFrameTimingForTests({ event: true, loaf: false }, [
      { name: 'keydown', start: 100, procStart: 104, procEnd: 110, duration: 72 },
      { name: 'input', start: 109, procStart: 109, procEnd: 125, duration: 64 },
      // Another key's entry, before this one: not its.
      { name: 'keydown', start: 40, procStart: 41, procEnd: 90, duration: 120 },
    ])
    const got = readFrameTiming(span(100, 150, 160, 'keydown'))
    // Handlers 104 to 110 and 109 to 125: their union, 21 ms (Chromium runs the input inside the keydown).
    expect(got).toEqual({ eventTiming: { delay: 4, handlers: 21, presented: 72 } })
  })

  it('a key typed before the slow key\'s frame keeps its handlers to itself', () => {
    // Key A at 100 held to its frame at 300; key B at 220 is handled before that frame.
    setFrameTimingForTests({ event: true, loaf: false }, [
      { name: 'keydown', start: 100, procStart: 101, procEnd: 180, duration: 200 },
      { name: 'input', start: 179, procStart: 179, procEnd: 180, duration: 120 },
      { name: 'keydown', start: 220, procStart: 221, procEnd: 260, duration: 80 },
      { name: 'input', start: 259, procStart: 259, procEnd: 262, duration: 40 },
    ])
    expect(readFrameTiming(span(100, 300, 320, 'keydown'))).toEqual({ eventTiming: { delay: 1, handlers: 79, presented: 200 } })
  })

  it('a key whose entry left the ring says `evicted`, not that the engine has none', () => {
    const later = Array.from({ length: 48 }, (_, i) => ({ name: 'keydown', start: 200 + i * 30, procStart: 201 + i * 30, procEnd: 210 + i * 30, duration: 45 }))
    setFrameTimingForTests({ event: true, loaf: false }, later)
    expect(readFrameTiming(span(100, 150, 160, 'keydown'))).toEqual({ eventTiming: 'evicted' })
  })

  it('with no entry for the key says so (null), not a made-up number', () => {
    setFrameTimingForTests({ event: true, loaf: false }, [])
    expect(readFrameTiming(span(100, 150, 160, 'keydown'))).toEqual({ eventTiming: null })
  })

  it('long frames: the ones over the span, longest three in time order; [] when the frame was short', () => {
    setFrameTimingForTests({ event: false, loaf: true }, [], [
      loaf({ start: 10, end: 60 }), // ended before the key
      loaf({ start: 90, end: 160, renderStart: 120, styleLayoutStart: 130, scriptMs: 25, forced: 12, scripts: 2, top: 'event-listener TEXTAREA.oninput', topMs: 20, blocking: 15 }),
      loaf({ start: 170, end: 230 }),
      loaf({ start: 240, end: 300 }),
      loaf({ start: 310, end: 400 }),
    ])
    const got = readFrameTiming(span(100, 300, 420)) as { loafs: Array<Record<string, unknown>> }
    expect(got.loafs.map((f) => f.at)).toEqual([-10, 70, 210])
    expect(got.loafs[0]).toEqual({
      at: -10, ms: 70, blocking: 15, work: 30, render: 40, styleLayout: 30, scriptMs: 25, forcedLayout: 12, scripts: 2,
      topScript: 'event-listener TEXTAREA.oninput (20ms)',
    })
    expect(readFrameTiming(span(500, 520, 530))).toEqual({ loafs: [] })
  })
})

describe('nothing typed reaches a line', () => {
  const SECRET = 'zebra-sapphire-42'
  const PAGE = { origin: 'https://x.test', href: 'https://x.test/tasks/Zebra' }

  it('code names keep code only', () => {
    expect(invokerName('event-listener', 'BUTTON#task-zebra.onclick')).toBe('BUTTON.onclick')
    expect(invokerName('event-listener', 'DIV[src="/a]b[c"].onclick')).toBe('DIV.onclick')
    // A listener on the document (review r1, S4).
    expect(invokerName('event-listener', '#document.onkeydown')).toBe('document.onkeydown')
    expect(invokerName('event-listener', 'DIV#x.on-custom:event')).toBeUndefined()
    expect(invokerName('user-callback', 'Window.requestAnimationFrame')).toBe('Window.requestAnimationFrame')
    expect(invokerName('user-callback', 'TimerHandler:setTimeout')).toBe('TimerHandler:setTimeout')
    expect(invokerName('user-callback', 'DIV#a.b')).toBeUndefined()
    expect(invokerName('user-callback', 'https://x.test/a?q=zebra')).toBeUndefined()
    expect(fileName('https://x.test/assets/index-a1.js?q=zebra#h', PAGE)).toBe('index-a1.js')
    expect(fileName('/assets/index-a1.js', PAGE)).toBe('index-a1.js')
    expect(fileName('https://x.test/tasks/Zebra', PAGE)).toBe('inline')
    expect(fileName('https://x.test/src/Zebra.js', PAGE)).toBeUndefined()
    expect(fileName('https://other.test/assets/index-a1.js', PAGE)).toBeUndefined()
    expect(fileName('blob:https://x.test/0f0f', PAGE)).toBeUndefined()
    expect(describeScript({ invokerType: 'classic-script', invoker: 'https://x.test/tasks/Zebra', sourceURL: 'https://x.test/tasks/Zebra' }, PAGE)).toBe('classic-script inline')
    expect(describeScript({ invokerType: 'event-listener', invoker: 'TEXTAREA#Zebra.oninput', sourceURL: '/assets/index-a1.js', sourceFunctionName: 'Oh', sourceCharPosition: 77 }, PAGE))
      .toBe('event-listener TEXTAREA.oninput Oh@index-a1.js:77')
    expect(describeScript({ invokerType: 'event-listener', invoker: 'TEXTAREA.oninput', sourceURL: 'https://other.test/assets/x.js', sourceFunctionName: 'Zebra' }, PAGE))
      .toBe('event-listener TEXTAREA.oninput')
  })

  /**
   * The browser's entries and a page that answer every string with his words, set for the real
   * readers: secrets in each shape (bare, after a dot, after a colon, between ] and [, a URL's last
   * segment with and without an extension), and any string property read later is seeded too.
   */
  function seedPage() {
    const shapes = ['Zebra', 'DIV#note.Zebra.onclick', 'DIV#task:Zebra.onclick', 'IMG[src="/f/a]Zebra[b.png"].onload', 'https://x.test/notes/Zebra.md', 'https://x.test/tasks/Zebra', 'https://other.test/assets/Zebra.js', 'Zebra fn']
    let n = 0
    const secret = () => shapes[n++ % shapes.length]!
    const NUMBERS: Record<string, number> = { startTime: 100, duration: 90, blockingDuration: 40, renderStart: 150, styleAndLayoutStart: 160, styleDuration: 3, layoutDuration: 4, presentationTime: 200, paintTime: 195, sourceCharPosition: 9, forcedStyleAndLayoutDuration: 2, executionStart: 101, pauseDuration: 0 }
    const seeded = (extra: Record<string, unknown>): unknown => new Proxy({}, {
      get: (_t, prop) => (typeof prop !== 'string' ? undefined : prop in extra ? extra[prop] : prop in NUMBERS ? NUMBERS[prop] : secret()),
    })
    const scripts = Array.from({ length: 8 }, (_, i) => seeded({ duration: 10 + i, invokerType: i % 2 ? 'event-listener' : 'classic-script' }))
    vi.stubGlobal('location', { ...PAGE, pathname: '/tasks/Zebra' })
    setFrameTimingForTests({ event: true, loaf: true },
      [{ name: 'keydown', start: 100, procStart: 102, procEnd: 120, duration: 96 }, { name: 'click', start: 100, procStart: 103, procEnd: 130, duration: 150 }],
      [loafRec(seeded({ scripts }) as PerformanceEntry), loafRec(seeded({ scripts: scripts.slice(3) }) as PerformanceEntry)])
    // Handled in the same span: names that are his words, and one the code holds.
    noteWork('event', 'app:Zebra plan', 110, 125)
    noteWork('event', 'session:zebra-42', 126, 140)
    noteWork('rpc', 'session:send', 141, 160)
    noteWork('api', 'GET /api/notes/Zebra plan.md', 161, 175)
    noteWork('api', 'GET /api/v1/tasks/:id', 176, 188)
    const { document } = parseHTML(`<!DOCTYPE html><html><head><title>Zebra</title></head><body>
      <div class="session-panel wnm-Zebra" data-session-id="Zebra"><textarea class="chat-input-textarea wnm-Zebra" id="Zebra" placeholder="Zebra"></textarea>
      <div class="session-panel-header-actions"><button class="session-panel-expand wnm-Zebra" id="Zebra" title="Zebra" aria-label="Zebra" data-testid="Zebra">Zebra</button></div></div></body></html>`)
    const box = document.querySelector('textarea')!
    ;(box as unknown as { value: string }).value = 'Zebra '.repeat(40)
    Object.defineProperty(document, 'activeElement', { configurable: true, get: () => box })
    vi.stubGlobal('document', document)
    vi.spyOn(performance, 'now').mockImplementation(() => clock)
    return { button: document.querySelector('button')! }
  }

  /** The budgets as the page has them (real cause and page readers), each line fitted as the logger gets it. */
  function seededBudgets() {
    const notes: Array<{ message: string; data: Record<string, unknown> }> = []
    const frames: Array<() => void> = []
    const tasks: Array<() => void> = []
    const b = createClientBudgets({
      note: (message, data) => { notes.push({ message, data: fitLine(data) }) }, now: () => clock, raf: (cb) => { frames.push(cb) }, task: (cb) => { tasks.push(cb) },
      hidden: () => false, send: () => {}, timing: (sp, then) => then(readFrameTiming(sp)),
    })
    const frame = (at: number, draw = 10) => {
      clock = at
      for (const cb of frames.splice(0)) cb()
      clock = at + draw
      for (const cb of tasks.splice(0)) cb()
    }
    return { b, notes, frame }
  }

  /** Every string a rule allows, and none of his words outside the strings these lines held before (PRE_EXISTING). */
  function expectAllowed(line: Record<string, unknown>) {
    expect(lineViolations(line)).toEqual([])
    const ours = lineLeaves(line).filter(([p]) => !PRE_EXISTING.has(p))
    expect(JSON.stringify(ours)).not.toMatch(/Zebra|zebra/)
  }

  it('a key line built from entries and a page that answer every string with his words holds only what its fields allow', () => {
    seedPage()
    const h = seededBudgets()
    const k: KeyStart = { at: 100, handledAt: 102, kind: keyClass({ key: 'Z' }), dispatchedAt: 121 }
    clock = 100
    h.b.start('key', k.at, keyDetail(k)).done()
    h.frame(160, 30)
    expect(h.notes).toHaveLength(1)
    const line = h.notes[0]!.data
    expect(line).toMatchObject({ key: 'char', page: { route: 'tasks', field: 'composer' }, eventTiming: { delay: 2 } })
    expect((line.loafs as unknown[]).length).toBeGreaterThan(0)
    expectAllowed(line)
    expect(JSON.stringify(line)).not.toMatch(/Zebra|zebra/)
  })

  it('so does a send line', () => {
    seedPage()
    const h = seededBudgets()
    clock = 100
    const m = h.b.start('send', 100)
    m.drew('ownWords')
    clock = 280
    m.mark('rpc')
    m.done()
    h.frame(300, 40)
    expect(h.notes.map((n) => n.message)).toEqual(['send over budget'])
    const line = h.notes[0]!.data
    expect(line).toMatchObject({ ownWords: expect.any(Number), steps: { rpc: 180 }, page: { route: 'tasks' } })
    expect((line.loafs as unknown[]).length).toBeGreaterThan(0)
    expect(line.wsEvents).toEqual(expect.arrayContaining([expect.stringMatching(/^other x2 /), expect.stringMatching(/^rpc session:send x1 /)]))
    expect(line.apiAnswers).toEqual(expect.arrayContaining([expect.stringMatching(/^GET unnamed x1 /), expect.stringMatching(/^GET \/api\/v1\/tasks\/:id x1 /)]))
    expectAllowed(line)
  })

  it('so does each until line: a page switch over budget, one left before it showed, a Cmd+N that never did', () => {
    seedPage()
    const h = seededBudgets()
    // A switch from a page whose path is his words: committed at 50 ms, shown at 350, filled at 510.
    clock = 100
    let shown = false
    let filled = false
    h.b.until('pageSwitch', 100, () => shown, { data: switchData('Zebra', 'tasks'), committed: 150, filled: () => filled })
    shown = true
    h.frame(440)
    filled = true
    h.frame(600)
    // A switch to such a page, left after 410 ms before it showed.
    clock = 1_000
    const left = h.b.until('pageSwitch', 1_000, () => false, { data: switchData('tasks', 'Zebra') })
    h.frame(1_400)
    left.stop(true)
    // A Cmd+N whose composer never came.
    clock = 2_000
    h.b.until('newTask', 2_000, () => false)
    for (let at = 3_000; at < 14_000; at += 1_000) h.frame(at)
    expect(h.notes.map((n) => n.message)).toEqual(['pageSwitch over budget', 'pageSwitch left before shown', 'newTask never ready'])
    expect(h.notes[0]!.data).toMatchObject({ ms: 350, from: 'other', to: 'tasks', steps: { commit: 50, present: 290, paint: 10 }, filled: 510 })
    expect(h.notes[1]!.data).toMatchObject({ from: 'tasks', to: 'other', waitedMs: 410 })
    for (const { data } of h.notes) expectAllowed(data)
  })

  it('so does a click line', () => {
    const { button } = seedPage()
    const notes: Array<Record<string, unknown>> = []
    const frames: Array<() => void> = []
    const paints: Array<(at: number, frameAt: number) => void> = []
    const c = createClickLatency({
      now: () => clock, raf: (cb) => { frames.push(cb) }, afterPaint: (then) => { paints.push(then) }, afterDispatch: () => () => {},
      recordClick: () => {}, chatDraws: () => ({ n: 0, renderMs: 0, commitMs: 0 }), hidden: () => false, record: () => {},
      note: (_m, data) => { notes.push(fitLine(data)) },
      cause: (since) => { const mark = markFrameCause(since, true); return () => frameCause(mark) },
      timing: readFrameTiming,
    })
    clock = 102
    c.onClick({ timeStamp: 100, target: button as unknown as EventTarget, isTrusted: true })
    clock = 250
    paints.splice(0).forEach((then) => then(250, 160))
    for (let i = 0; i < 30 && notes.length === 0; i++) { clock += 16; frames.splice(0).forEach((cb) => cb()) }
    expect(notes).toHaveLength(1)
    const line = notes[0]!
    expect(line).toMatchObject({ paintMs: 150, page: { route: 'tasks' } })
    expect((line.loafs as unknown[]).length).toBeGreaterThan(0)
    expectAllowed(line)
  })

  it('a field with no rule fails the line check', () => {
    expect(lineViolations({ ms: 60, budget: 50, newField: 'x' })).toEqual(['newField: no rule'])
    expect(lineViolations({ ms: 60, key: 'q' })).toEqual(['key: "q"'])
    expect(lineViolations({ ms: 60, loafs: [{ at: 0, topScript: 'event-listener DIV.Zebra.onclick (9ms)' }] })).toEqual(['loafs[].topScript: "event-listener DIV.Zebra.onclick (9ms)"'])
    // A record of numbers is checked by its keys too.
    expect(lineViolations({ ms: 60, steps: { rpc: 10, 'Zebra plan': 5 } })).toEqual(['steps.<key>: "Zebra plan"'])
    expect(lineViolations({ count: 2, by: { 'key over budget': 1, Zebra: 1 } })).toEqual(['by.<key>: "Zebra"'])
    expect(lineViolations({ ms: 400, from: 'Zebra', to: 'tasks' })).toEqual(['from: "Zebra"'])
  })

  it('the page shape of a page full of his words names none of them', () => {
    const { document } = parseHTML(`<!DOCTYPE html><html><head><title>${SECRET}</title></head><body>
      <div class="session-panel" data-session-id="${SECRET}"><h2>${SECRET}</h2>
        <textarea class="chat-input-textarea" placeholder="${SECRET}" id="${SECRET}"></textarea></div>
      <div class="session-panel"></div>
      <div class="org-chat-host"><textarea class="chat-input-textarea"></textarea></div>
      <textarea class="thread-card-input"></textarea>
      <input type="password" class="pw-input">
      <input type="text" class="settings-input">
      <div contenteditable="true">${SECRET}</div>
    </body></html>`)
    const boxes = document.querySelectorAll('textarea')
    ;(boxes[0] as unknown as { value: string }).value = `${SECRET} `.repeat(30)
    const at = (el: Element | null) => { Object.defineProperty(document, 'activeElement', { configurable: true, get: () => el }) }
    const path = `/tasks/${SECRET}/x?q=${SECRET}#${SECRET}`

    at(boxes[0]!)
    const panel = pageShape(document as unknown as Document, path, 1)
    expect(panel).toEqual({ route: 'tasks', panels: 2, nodes: '<5k', fullscreen: false, field: 'composer', fieldIn: 'panel', text: '<1k' })
    at(boxes[1]!)
    expect(pageShape(document as unknown as Document, '/org', 2)).toMatchObject({ route: 'org', field: 'composer', fieldIn: 'org', text: '0' })
    at(boxes[2]!)
    expect(pageShape(document as unknown as Document, `/${SECRET}`, 3)).toMatchObject({ route: 'other', field: 'thread-reply' })
    const pw = document.querySelector('input.pw-input')!
    ;(pw as unknown as { value: string }).value = SECRET
    at(pw)
    expect(pageShape(document as unknown as Document, '/', 4)).toEqual({ route: 'home', panels: 2, nodes: '<5k', fullscreen: false, field: 'input' })
    at(null)
    expect(pageShape(document as unknown as Document, '/', 5)).toMatchObject({ field: 'none' })

    // The whole line, from the real readers, on that page: none of his words.
    vi.stubGlobal('document', document)
    vi.stubGlobal('location', { pathname: path })
    at(boxes[0]!)
    vi.spyOn(performance, 'now').mockImplementation(() => clock)
    const line = { ...keyDetail({ at: clock - 80, handledAt: clock - 70, kind: keyClass({ key: 'z' }), dispatchedAt: clock - 60 })(clock, clock - 10), ...frameCause(markFrameCause(clock - 80)) }
    expect(line).toMatchObject({ key: 'char', page: { route: 'tasks', field: 'composer' } })
    expect(JSON.stringify(line)).not.toMatch(/zebra|sapphire/)
  })

  it('size classes', () => {
    expect(routeOf('/')).toBe('home')
    expect(routeOf('/settings/voice')).toBe('settings')
    expect(nodesClass(4_999)).toBe('<5k')
    expect(nodesClass(17_200)).toBe('15k')
    expect(nodesClass(29_100)).toBe('25k')
    expect(nodesClass(52_000)).toBe('40k+')
    expect(textClass(0)).toBe('0')
    expect(textClass(99)).toBe('<100')
    expect(textClass(12_000)).toBe('10k+')
  })
})

describe('a line stays whole within what the log carries', () => {
  it('its cap is the logger\'s', () => {
    const src = fs.readFileSync(path.resolve(__dirname, '../../web/src/utils/browser-logger.ts'), 'utf8')
    expect(src).toMatch(new RegExp(`export const MAX_ARGS_LEN = ${LINE_MAX}\\b`))
  })

  it('a line that fits is as it was; a long one loses its least telling fields first and names them', () => {
    const small = { ms: 70, budget: 50, key: 'char', parts: { delay: 1, handlers: 2, toFrame: 60 }, frame: 7 }
    expect(fitLine(small)).toBe(small)
    const frame = (ms: number) => ({ at: 0, ms, block: 0, work: 1, render: 2, styleLayout: 3, scriptMs: 4, forcedLayout: 0, scripts: 1, topScript: 'event-listener TEXTAREA.oninput x@index-0123456789.js:123456 (40ms)' })
    const long = {
      ...small,
      endedPhases: Array.from({ length: 10 }, (_, i) => `history-apply:chat-${i}(40ms)`),
      draws: 'SessionChatHistory:4 SessionPanelBody:4 MainPage:2 TasksProvider:1',
      slowCallbacks: ['port:onmessage function re(){if(M=!1,D){var $=e.unstable_now();se=$;va (36ms)'],
      page: { route: 'home', panels: 4, nodes: '15k', fullscreen: false, field: 'composer', fieldIn: 'panel', text: '<100' },
      loafs: [frame(60), frame(90), frame(55)],
    }
    expect(JSON.stringify(long).length).toBeGreaterThan(LINE_MAX)
    const fit = fitLine(long)
    expect(JSON.stringify(fit).length).toBeLessThanOrEqual(LINE_MAX)
    expect(fit).toMatchObject({ ms: 70, parts: small.parts, frame: 7, page: long.page, slowCallbacks: long.slowCallbacks, dropped: ['endedPhases'] })
    expect(fit.loafs).toHaveLength(3)
    // Tighter: the draws go, then the long frames but the two longest (in their order), then the rest of them.
    const tight = fitLine(long, 760)
    expect(JSON.stringify(tight).length).toBeLessThanOrEqual(760)
    expect(tight.dropped).toEqual(['endedPhases', 'draws', 'loafs+'])
    expect((tight.loafs as Array<{ ms: number }>).map((f) => f.ms)).toEqual([60, 90])
    // Tighter still: the longest of them alone, and only then none.
    const one = fitLine(long, 700)
    expect(one.dropped).toEqual(['endedPhases', 'draws', 'loafs+', 'loafs++'])
    expect((one.loafs as Array<{ ms: number }>).map((f) => f.ms)).toEqual([90])
    const none = fitLine(long, 520)
    expect(none.dropped).toEqual(['endedPhases', 'draws', 'loafs+', 'loafs++', 'loafs'])
    expect(none).not.toHaveProperty('loafs')
    expect(none).toMatchObject({ page: long.page, slowCallbacks: long.slowCallbacks })
  })

  it('the draws go before what the page handled', () => {
    const line = { ms: 600, budget: 50, draws: 'SessionPanelBody:4 ChatInput:1', wsEvents: ['session:status-changed x3 (92ms)'], apiAnswers: ['GET /api/v1/tasks/:id x1 (152ms)'], page: { route: 'home', panels: 4, nodes: '15k' } }
    const size = JSON.stringify(line).length
    expect(fitLine(line, size - 1)).toMatchObject({ wsEvents: line.wsEvents, apiAnswers: line.apiAnswers, dropped: ['draws'] })
    expect(fitLine(line, 200)).toMatchObject({ wsEvents: line.wsEvents, apiAnswers: line.apiAnswers, dropped: ['draws', 'page'] })
  })

  it('what the page handled is cut to its longest before a whole field goes', () => {
    const line = {
      ms: 600, budget: 50, wsEvents: ['session:status-changed x3 (92ms)', 'task:updated x1 (30ms)', 'other x1 (9ms)'], apiAnswers: ['GET /api/v1/tasks/:id x1 (152ms)', 'GET /api/v1/org x2 (40ms)'],
      afterTimers: ['timeout(0) @index-a1.js:12:3456 (254ms)', 'timeout(250) resolve (31ms)'], eventTiming: { delay: 1, handlers: 2, presented: 600 }, page: { route: 'home', panels: 4, nodes: '15k' }, loafs: [{ at: 0, ms: 300 }],
    }
    const cut = { ...line, wsEvents: [line.wsEvents[0]], apiAnswers: [line.apiAnswers[0]], afterTimers: [line.afterTimers[0]], dropped: ['afterTimers+', 'apiAnswers+', 'wsEvents+'] }
    // Room for the cut line and its own word of one more cut.
    expect(fitLine(line, JSON.stringify(cut).length + 20)).toEqual(cut)
  })

  it('a long list of callbacks is cut to its longest, before any other field goes; a click cut short keeps its own `cut`', () => {
    const callbacks = Array.from({ length: 14 }, (_, i) => `port:onmessage function re(){if(M=!1,D){var $=e.unstable_now();se=$;va (${30 + i}ms)`)
    const line = { ms: 600, budget: 50, cut: true, page: { route: 'home', panels: 4, nodes: '15k', fullscreen: false, field: 'composer' }, eventTiming: { delay: 1, handlers: 2, presented: 600 }, slowCallbacks: callbacks }
    const fit = fitLine(line)
    expect(JSON.stringify(fit).length).toBeLessThanOrEqual(LINE_MAX)
    expect(fit).toMatchObject({ cut: true, page: line.page, eventTiming: line.eventTiming, dropped: ['slowCallbacks+'] })
    expect(fit.slowCallbacks).toEqual([callbacks[12], callbacks[13]])
  })

  it('a line too long in fields of its own keeps its numbers and says so', () => {
    const fit = fitLine({ ms: 400, budget: 300, steps: { commit: 100, present: 200, paint: 100 }, from: 'x'.repeat(1_200) })
    expect(fit).toEqual({ ms: 400, budget: 300, steps: { commit: 100, present: 200, paint: 100 }, dropped: 'all' })
  })

  it('loafs go before the much smaller eventTiming', () => {
    const big = (ms: number) => ({ at: 0, ms, blocking: 0, work: 1, render: 2, styleLayout: 3, scriptMs: 4, forcedLayout: 0, scripts: 1, topScript: `event-listener TEXTAREA.oninput x@index-0123456789.js:123456 (${ms}ms)` })
    const line = { ms: 70, budget: 50, eventTiming: { delay: 1, handlers: 2, presented: 70 }, loafs: [big(60), big(90), big(55)], listWrite: 'shown' }
    const fit = fitLine(line, 300)
    expect(fit).toMatchObject({ eventTiming: line.eventTiming })
    expect(fit).not.toHaveProperty('loafs')
  })
})
