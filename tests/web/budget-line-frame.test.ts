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
import { lineViolations } from '../../web/src/utils/line-fields'
import { initInputLatencyMonitor, keyClass, keyDetail, type KeyStart } from '../../web/src/utils/input-latency-monitor'
import { nodesClass, pageShape, resetPageShapeForTests, routeOf, textClass } from '../../web/src/utils/page-shape'
import { fitLine, LINE_MAX } from '../../web/src/utils/line-fit'
import fs from 'node:fs'
import path from 'node:path'

let clock = 9_000_000
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  setFrameTimingForTests({ event: false, loaf: false })
  resetPageShapeForTests()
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

  it('every string of a line built from entries and a page that answer every string with his words is one its field allows', () => {
    // Secrets in each shape: bare, after a dot, after a colon, between ] and [, a URL's last segment with and without an extension.
    const shapes = ['Zebra', 'DIV#note.Zebra.onclick', 'DIV#task:Zebra.onclick', 'IMG[src="/f/a]Zebra[b.png"].onload', 'https://x.test/notes/Zebra.md', 'https://x.test/tasks/Zebra', 'https://other.test/assets/Zebra.js', 'Zebra fn']
    let n = 0
    const secret = () => shapes[n++ % shapes.length]!
    const NUMBERS: Record<string, number> = { startTime: 100, duration: 90, blockingDuration: 40, renderStart: 150, styleAndLayoutStart: 160, styleDuration: 3, layoutDuration: 4, presentationTime: 200, paintTime: 195, sourceCharPosition: 9, forcedStyleAndLayoutDuration: 2, executionStart: 101, pauseDuration: 0 }
    // Any string property read later is seeded too, with no change here.
    const seeded = (extra: Record<string, unknown>): unknown => new Proxy({}, {
      get: (_t, prop) => (typeof prop !== 'string' ? undefined : prop in extra ? extra[prop] : prop in NUMBERS ? NUMBERS[prop] : secret()),
    })
    const scripts = Array.from({ length: 8 }, (_, i) => seeded({ duration: 10 + i, invokerType: i % 2 ? 'event-listener' : 'classic-script' }))
    vi.stubGlobal('location', { ...PAGE, pathname: '/tasks/Zebra' })
    setFrameTimingForTests({ event: true, loaf: true },
      [{ name: 'keydown', start: 100, procStart: 102, procEnd: 120, duration: 96 }],
      [loafRec(seeded({ scripts }) as PerformanceEntry), loafRec(seeded({ scripts: scripts.slice(3) }) as PerformanceEntry)])
    const { document } = parseHTML(`<!DOCTYPE html><html><head><title>Zebra</title></head><body>
      <div class="session-panel wnm-Zebra" data-session-id="Zebra"><textarea class="chat-input-textarea wnm-Zebra" id="Zebra" placeholder="Zebra"></textarea></div></body></html>`)
    const box = document.querySelector('textarea')!
    ;(box as unknown as { value: string }).value = 'Zebra '.repeat(40)
    Object.defineProperty(document, 'activeElement', { configurable: true, get: () => box })
    vi.stubGlobal('document', document)
    clock += 10_000
    vi.spyOn(performance, 'now').mockImplementation(() => clock)
    const notes: Array<Record<string, unknown>> = []
    const frames: Array<() => void> = []
    const tasks: Array<() => void> = []
    const b = createClientBudgets({
      note: (_m, data) => { notes.push(fitLine(data)) }, now: () => clock, raf: (cb) => { frames.push(cb) }, task: (cb) => { tasks.push(cb) },
      hidden: () => false, send: () => {}, timing: (sp, then) => then(readFrameTiming(sp)),
    })
    const k: KeyStart = { at: 100, handledAt: 102, kind: keyClass({ key: 'Z' }), dispatchedAt: 121 }
    clock = 100
    b.start('key', k.at, keyDetail(k)).done()
    clock = 160
    for (const cb of frames.splice(0)) cb()
    clock = 190
    for (const cb of tasks.splice(0)) cb()
    expect(notes).toHaveLength(1)
    const line = notes[0]!
    expect(line).toMatchObject({ key: 'char', page: { route: 'tasks', field: 'composer' }, eventTiming: { delay: 2 } })
    expect((line.loafs as unknown[]).length).toBeGreaterThan(0)
    expect(lineViolations(line)).toEqual([])
    expect(JSON.stringify(line)).not.toMatch(/Zebra|zebra/)
  })

  it('a field with no rule fails the line check', () => {
    expect(lineViolations({ ms: 60, budget: 50, newField: 'x' })).toEqual(['newField: no rule'])
    expect(lineViolations({ ms: 60, key: 'q' })).toEqual(['key: "q"'])
    expect(lineViolations({ ms: 60, loafs: [{ at: 0, topScript: 'event-listener DIV.Zebra.onclick (9ms)' }] })).toEqual(['loafs[].topScript: "event-listener DIV.Zebra.onclick (9ms)"'])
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
    expect(fitLine(long, 700).dropped).toEqual(['endedPhases', 'draws', 'loafs+', 'loafs'])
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
