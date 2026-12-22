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
import { createClientBudgets } from '../../web/src/utils/client-budgets'
import { frameCause, markFrameCause } from '../../web/src/utils/frame-cause'
import { codeName, describeScript, fileName, loafRec, readFrameTiming, setFrameTimingForTests, type FrameSpan, type LoafRec } from '../../web/src/utils/frame-timing'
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

  it('code names keep identifiers only', () => {
    expect(codeName('BUTTON#task-zebra.onclick')).toBe('BUTTON.onclick')
    expect(codeName('DIV[data-title="zebra"].onclick')).toBe('DIV.onclick')
    expect(codeName('Window.requestAnimationFrame')).toBe('Window.requestAnimationFrame')
    expect(codeName('TimerHandler:setTimeout')).toBe('TimerHandler:setTimeout')
    expect(codeName('https://x.test/a?q=zebra')).toBeUndefined()
    expect(codeName('zebra sapphire')).toBeUndefined()
    expect(fileName('https://x.test/assets/index-a1.js?q=zebra#h')).toBe('index-a1.js')
    expect(fileName('blob:https://x.test/0f0f')).toBeUndefined()
    expect(fileName('zebra')).toBeUndefined()
    expect(describeScript({ invokerType: 'classic-script', invoker: `https://x.test/${SECRET}.js?q=${SECRET}`, sourceURL: 'https://x.test/a/main.js?q=1' }))
      .toBe('classic-script main.js @main.js')
  })

  it('a long frame entry with the person\'s words in every string field keeps none of them', () => {
    const entry = {
      name: 'long-animation-frame', entryType: 'long-animation-frame', startTime: 100, duration: 90,
      blockingDuration: 40, renderStart: 150, styleAndLayoutStart: 160,
      scripts: [
        { duration: 60, invokerType: 'event-listener', invoker: `TEXTAREA#${SECRET}[value="${SECRET}"].oninput`, sourceFunctionName: `${SECRET} fn`, sourceURL: `https://x.test/${SECRET}/c.js?q=${SECRET}`, sourceCharPosition: 77, forcedStyleAndLayoutDuration: 9 },
        { duration: 5, invokerType: `${SECRET}`, invoker: SECRET, sourceFunctionName: SECRET, sourceURL: `data:${SECRET}` },
      ],
    } as unknown as PerformanceEntry
    const rec = loafRec(entry)
    setFrameTimingForTests({ event: false, loaf: true }, [], [rec])
    const out = JSON.stringify(readFrameTiming(span(100, 150, 200)))
    expect(out).not.toMatch(/zebra|sapphire/)
    expect(rec.top).toBe('event-listener TEXTAREA.oninput @c.js:77')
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
    expect(fit).toMatchObject({ ms: 70, parts: small.parts, frame: 7, page: long.page, slowCallbacks: long.slowCallbacks, cut: ['endedPhases'] })
    expect(fit.loafs).toHaveLength(3)
    // Tighter: the draws go, then every long frame but the longest.
    const tight = fitLine(long, 700)
    expect(JSON.stringify(tight).length).toBeLessThanOrEqual(700)
    expect(tight.cut).toEqual(['endedPhases', 'draws', 'loafs+'])
    expect((tight.loafs as Array<{ ms: number }>).map((f) => f.ms)).toEqual([90])
  })
})
