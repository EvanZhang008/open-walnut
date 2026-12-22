/**
 * Home's keyboard hook hands React a state only when its value changes
 * (web/src/pages/useHomeKeyboard.ts, through web/src/hooks/useSetOnChange.ts).
 *
 * The hook tells Home which column the keys act on and whether the jump numbers are up. It set
 * both from listeners and effects that mostly set the value held: a press outside every column
 * while none is current (once for the pointerdown, once for the caret that moves), Home coming on
 * show, Home going out of sight. React renders nothing for such a call, but keeps it in the hook's
 * queue, and the home page's next render at another priority runs once more for it alone.
 * 2026-12-22, Home > Org in both engines: the home page's function ran again in the task that
 * mounts Org, for nothing it shows.
 *
 * Real React over linkedom. A host mounts the hook over a strip of columns, each with its
 * composer, and a link outside them. A press is what a browser sends for one: a pointerdown, then
 * a focusin on what took the caret. Each world has a document and the app's modules of its own
 * (the hook keeps where the person last pressed in its module), on a clock the test moves.
 *
 * Held:
 *  - the calls that change nothing leave no update in the host's queues (helpers/queued-updates.ts),
 *    and the host's body runs once in its next transition. The control runs the same steps on the
 *    hook as it was, on plain React state: the calls wait in its queues and the body runs twice.
 *  - random walks (presses on a composer, in a column, on the link; jumps and cycles by key; the
 *    numbers held up and let go; Home out of sight and back): after every step the hook reports
 *    the same current column and the same numbers as on plain state, and holds no update.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { watchQueuedUpdates } from './helpers/queued-updates'

// Before any react-dom loads: each copy looks for the commit hook once, as it loads.
const queued = watchQueuedUpdates()

const IDS = ['col-a', 'col-b', 'col-c']
/** useHomeKeyboard.ts HINT_DELAY_MS: how long the modifier is held before the numbers show. */
const HINT_DELAY_MS = 350
const SET_ON_CHANGE = '../../web/src/hooks/useSetOnChange'

/** One thing the person does, or the page does around the hook. */
type Op =
  | { do: 'box'; at: number }       // a press on a column's composer: the caret goes there
  | { do: 'column'; at: number }    // a press in a column outside its composer: the caret goes nowhere
  | { do: 'link'; caret: boolean }  // a press on the link outside every column; an engine gives it the caret or not
  | { do: 'jump'; n: number }       // the jump chord for the nth column (9: the last)
  | { do: 'cycle'; dir: -1 | 1 }    // the chord for the column before or after
  | { do: 'hold' }                  // the jump modifier held alone until the numbers are up
  | { do: 'release' }
  | { do: 'blur' }                  // the window loses the keyboard
  | { do: 'away' }                  // another page shows: Home stays mounted, out of sight
  | { do: 'back' }
  | { do: 'turn' }                  // the host renders in a transition, as the page does for a page switch

const say = (op: Op): string => Object.values(op).join(' ')

interface Seen { current: string | null; jumpHints: boolean }
interface World {
  /** What the hook reported when the host last rendered. */
  seen(): Seen
  /** How often the host's body ran. */
  runs(): number
  /** The updates waiting in the host's queues. */
  waiting(): number
  step(op: Op): Promise<void>
  end(): Promise<void>
}

/** The hook mounted in a host, on a document of its own. `plain`: on React's own state, as the hook was. */
async function world(plain: boolean): Promise<World> {
  const { window: win, document: doc } = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  let active: Element | null = null
  const g = globalThis as unknown as Record<string, unknown>
  Object.assign(g, {
    window: win, document: doc, Node: win.Node, Element: win.Element, HTMLElement: win.HTMLElement,
    HTMLTextAreaElement: win.HTMLTextAreaElement, HTMLInputElement: win.HTMLInputElement,
    Event: win.Event, CustomEvent: win.CustomEvent, KeyboardEvent: win.Event, FocusEvent: win.Event,
    CSS: { escape: (s: string) => s },
    requestAnimationFrame: (f: () => void) => setTimeout(f, 0), cancelAnimationFrame: (t: number) => clearTimeout(t),
    IS_REACT_ACT_ENVIRONMENT: true,
  })
  if (!g.navigator) g.navigator = { platform: 'Linux', userAgent: 'node' }
  Object.defineProperty(doc, 'activeElement', { configurable: true, get: () => active ?? doc.body })
  /** The caret moves, as an engine moves it: the document hears a focusin from what took it. */
  const caretTo = (el: Element | null) => {
    if (active === el) return
    active = el
    el?.dispatchEvent(new win.Event('focusin', { bubbles: true }))
  }
  const takesCaret = <E extends Element>(el: E): E => {
    Object.assign(el, { focus: () => caretTo(el), blur: () => { if (active === el) active = null } })
    return el
  }
  const strip = doc.createElement('div')
  const boxes = IDS.map((id) => {
    const column = doc.createElement('div')
    column.className = 'main-page-session-column'
    column.setAttribute('data-column-id', id)
    Object.assign(column, { scrollIntoView: () => {} })
    const box = takesCaret(doc.createElement('textarea'))
    box.className = 'chat-input-textarea'
    column.appendChild(box)
    strip.appendChild(column)
    return box
  })
  const link = takesCaret(doc.createElement('a'))
  link.setAttribute('href', '/org')
  const host = doc.createElement('div')
  doc.body.append(strip, link, host)

  vi.resetModules()
  if (plain) {
    vi.doMock(SET_ON_CHANGE, async () => {
      const { useState } = await import('../../web/node_modules/react/index.js')
      return { useSetOnChange: <T>(initial: T) => useState(initial) }
    })
  } else vi.doUnmock(SET_ON_CHANGE)
  const { act, createElement, startTransition, useState } = await import('../../web/node_modules/react/index.js')
  const { createRoot } = await import('../../web/node_modules/react-dom/client.js')
  const { useHomeKeyboard } = await import('../../web/src/pages/useHomeKeyboard')

  let runs = 0
  let seen: Seen = { current: null, jumpHints: false }
  let env = 'other'
  let turn = () => {}
  const columnsRef = { current: IDS.map((id) => ({ id })) }
  function Host({ visible }: { visible: boolean }) {
    runs++
    const [, setTurn] = useState(0)
    turn = () => setTurn((n: number) => n + 1)
    const out = useHomeKeyboard({ visible, columnsRef: columnsRef as never, completeColumn: () => false, completeSelected: () => false, hint: () => {} })
    seen = { current: out.current, jumpHints: out.jumpHints }
    env = out.env
    return null
  }
  const root = createRoot(host)
  await act(async () => { root.render(createElement(Host, { visible: true })) })

  // The chords of the place the hook found itself in (keyboard/shortcuts.ts).
  const mod = () => (env === 'mac-app' ? { metaKey: true } : env === 'mac-browser' ? { ctrlKey: true } : { altKey: true })
  const modKey = () => (env === 'mac-app' ? 'Meta' : env === 'mac-browser' ? 'Control' : 'Alt')
  const key = (type: 'keydown' | 'keyup', init: Record<string, unknown>) => {
    const e = new win.Event(type, { bubbles: true, cancelable: true })
    Object.assign(e, { key: '', code: '', metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, repeat: false, isComposing: false, keyCode: 0, ...init })
    win.dispatchEvent(e)
  }
  const press = (el: Element) => { el.dispatchEvent(new win.Event('pointerdown', { bubbles: true })) }

  const step = async (op: Op) => {
    await act(async () => {
      switch (op.do) {
        case 'box': press(boxes[op.at]!); caretTo(boxes[op.at]!); break
        case 'column': press(boxes[op.at]!.parentElement!); caretTo(null); break
        case 'link': press(link); caretTo(op.caret ? link : null); break
        case 'jump': key('keydown', { key: String(op.n), code: `Digit${op.n}`, ...mod() }); break
        case 'cycle': key('keydown', { key: op.dir < 0 ? '{' : '}', code: op.dir < 0 ? 'BracketLeft' : 'BracketRight', shiftKey: true, ...mod() }); break
        case 'hold': key('keydown', { key: modKey(), ...mod() }); vi.advanceTimersByTime(HINT_DELAY_MS + 50); break
        case 'release': key('keyup', { key: modKey() }); break
        case 'blur': win.dispatchEvent(new win.Event('blur')); break
        case 'away': root.render(createElement(Host, { visible: false })); break
        case 'back': root.render(createElement(Host, { visible: true })); break
        case 'turn': startTransition(() => turn()); break
      }
    })
    // The frames and short timers the step set off (a caret asked for is given), then at rest.
    await act(async () => { vi.advanceTimersByTime(20) })
  }
  return {
    seen: () => seen,
    runs: () => runs,
    waiting: () => queued.read().filter((q) => q.component === 'Host').reduce((n, q) => n + q.lanes.length, 0),
    step,
    end: async () => { await act(async () => { root.unmount() }) },
  }
}

/** A seeded generator (mulberry32): the same seed walks the same steps. */
function random(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6D2B79F5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** `steps` things a person does on Home, and the page around them: mostly on show, sometimes away and back. */
function walk(seed: number, steps: number): Op[] {
  const rand = random(seed)
  const pick = (n: number) => Math.floor(rand() * n)
  const ops: Op[] = []
  let away = false
  while (ops.length < steps) {
    if (away && rand() < 0.5) { away = false; ops.push({ do: 'back' }); continue }
    const kind = pick(20)
    if (kind < 3) ops.push({ do: 'box', at: pick(IDS.length) })
    else if (kind < 5) ops.push({ do: 'column', at: pick(IDS.length) })
    else if (kind < 8) ops.push({ do: 'link', caret: rand() < 0.5 })
    else if (kind < 11) ops.push({ do: 'jump', n: [1, 2, 3, 9][pick(4)]! })
    else if (kind < 13) ops.push({ do: 'cycle', dir: rand() < 0.5 ? -1 : 1 })
    else if (kind < 15) ops.push({ do: 'hold' })
    else if (kind < 17) ops.push({ do: 'release' })
    else if (kind < 18) ops.push({ do: 'blur' })
    else if (kind < 19 && !away) { away = true; ops.push({ do: 'away' }) }
    else ops.push({ do: 'turn' })
  }
  return ops
}

beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] }) })
afterEach(() => { vi.useRealTimers(); vi.doUnmock(SET_ON_CHANGE) })

/** A switch away from Home with no column current, and back: what waits in the host's queues, and how often its body runs. */
async function quietSwitch(plain: boolean): Promise<{ read: Record<string, number>; seen: Seen }> {
  const w = await world(plain)
  const read: Record<string, number> = {}
  read['waiting with Home on show, at rest'] = w.waiting()
  await w.step({ do: 'link', caret: true })
  read['waiting after a press on the link'] = w.waiting()
  const before = w.runs()
  await w.step({ do: 'turn' })
  read['runs of the body in the next transition'] = w.runs() - before
  await w.step({ do: 'away' })
  read['waiting with Home out of sight'] = w.waiting()
  await w.step({ do: 'back' })
  read['waiting with Home on show again'] = w.waiting()
  const seen = w.seen()
  await w.end()
  return { read, seen }
}

describe('Home\'s keyboard hook sets a state only when its value changes', () => {
  it('calls that change nothing leave no update waiting, and the body runs once in the next transition', async () => {
    const { read, seen } = await quietSwitch(false)
    expect(read).toEqual({
      'waiting with Home on show, at rest': 0,
      'waiting after a press on the link': 0,
      'runs of the body in the next transition': 1,
      'waiting with Home out of sight': 0,
      'waiting with Home on show again': 0,
    })
    expect(seen).toEqual({ current: null, jumpHints: false })
  })

  it('the control: on plain state the same steps leave the calls waiting, and the body runs twice', async () => {
    const { read, seen } = await quietSwitch(true)
    expect(read).toEqual({
      'waiting with Home on show, at rest': 1,
      'waiting after a press on the link': 3,
      'runs of the body in the next transition': 2,
      'waiting with Home out of sight': 1,
      'waiting with Home on show again': 1,
    })
    expect(seen).toEqual({ current: null, jumpHints: false })
  })

  for (const seed of [11, 23, 47]) {
    it(`seed ${seed}: 80 random steps, each reporting what plain state reports, with no update left waiting`, async () => {
      const ops = walk(seed, 80)
      const trace = async (plain: boolean) => {
        const w = await world(plain)
        const said: string[] = []
        const waiting: number[] = []
        for (const op of ops) {
          await w.step(op)
          const { current, jumpHints } = w.seen()
          said.push(`${say(op)}: ${current ?? 'no column'}${jumpHints ? ', numbers up' : ''}`)
          waiting.push(w.waiting())
        }
        await w.end()
        return { said, waiting }
      }
      const now = await trace(false)
      const was = await trace(true)
      expect(now.said, 'the current column and the numbers after each step').toEqual(was.said)
      expect(now.said.filter((_, i) => now.waiting[i]! > 0), 'the steps after which the host held an update').toEqual([])
      expect(was.waiting.some((n) => n > 0), 'the control: on plain state some step leaves a call waiting').toBe(true)
      // The walk went where it is meant to: columns current, none current, the numbers up.
      const columns = new Set(now.said.map((s) => /: (col-\w+)/.exec(s)?.[1]).filter(Boolean))
      expect(columns.size, `columns that were current: ${[...columns].join(', ')}`).toBeGreaterThanOrEqual(2)
      expect(now.said.some((s) => s.includes(': no column')), 'a step with no column current').toBe(true)
      expect(now.said.some((s) => s.endsWith('numbers up')), 'a step with the numbers up').toBe(true)
    })
  }
})
