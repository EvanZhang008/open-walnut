/**
 * An act of his that is still being laid out (web/src/hooks/scroll-anchor-changes.ts watchHisAct).
 * One press lays out in more than one step: the commit the press made, then what a child drew after
 * it, in the same frame. The scroll keeper read the second step as news (no input of his since the
 * row was read again) and held the part in the middle of his view, so a line drawn above that part
 * pushed the card he read up by its height (2026-12-21, a real Threads list at 1256 px, motion off:
 * Clear all folded a box behind the card's Earlier line and the first card moved 32 px).
 * The rule here: from his act until a frame has been drawn after it, the act has one number; a
 * keep while one is being laid out is his own doing (hisActKeep, read by useScrollAnchor.ts hisStill; the whole of it through the keeper is tests/e2e/browser/thread-clear-all-cut-card.spec.ts).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'

vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }))

type Mod = typeof import('../../web/src/hooks/scroll-anchor-changes')
let mod: Mod
let win: Window & typeof globalThis
/** The page's frame callbacks, the tasks after them and the timers, run by hand. */
let frames: Array<() => void> = []
let tasks: Array<() => void> = []
let timers: Array<{ run: () => void; ms: number }> = []
const runFrames = () => { const f = frames; frames = []; for (const run of f) run() }
const runTasks = () => { const t = tasks; tasks = []; for (const run of t) run() }
const drawFrame = () => { runFrames(); runTasks() }
const frame = (run: () => void) => { frames.push(run) }
const later = (run: () => void) => { tasks.push(run) }
const timer = (run: () => void, ms: number) => { timers.push({ run, ms }) }
const watch = () => mod.watchHisAct(frame, later, timer)

beforeEach(async () => {
  const dom = parseHTML('<!doctype html><html><body><button id="key">Hide all</button><textarea id="field"></textarea></body></html>')
  win = dom.window as unknown as Window & typeof globalThis
  vi.stubGlobal('window', win)
  vi.stubGlobal('document', win.document)
  vi.stubGlobal('Element', (win as any).Element)
  vi.stubGlobal('Node', (win as any).Node)
  frames = []
  tasks = []
  timers = []
  mod = await import('../../web/src/hooks/scroll-anchor-changes')
})
afterEach(() => { vi.unstubAllGlobals() })

const fire = (id: string, type: string, key?: string) => {
  const e = new (win as any).Event(type, { bubbles: true }) as Event & { key?: string }
  if (key !== undefined) e.key = key
  win.document.getElementById(id)!.dispatchEvent(e)
}

describe('actsOnPage', () => {
  it('counts every press and a key outside a field; in a field only Enter; never a modifier alone', () => {
    const { actsOnPage } = mod
    expect(actsOnPage({ type: 'pointerup' })).toBe(true)
    expect(actsOnPage({ type: 'click', inField: true })).toBe(true)
    expect(actsOnPage({ type: 'keydown', key: 'Enter' })).toBe(true)
    expect(actsOnPage({ type: 'keydown', key: ' ' })).toBe(true)
    expect(actsOnPage({ type: 'keydown', key: 'a', inField: true })).toBe(false)
    expect(actsOnPage({ type: 'keydown', key: 'Backspace', inField: true })).toBe(false)
    expect(actsOnPage({ type: 'keydown', key: 'Enter', inField: true })).toBe(true)
    for (const key of ['Shift', 'Control', 'Alt', 'Meta', 'CapsLock']) expect(actsOnPage({ type: 'keydown', key }), key).toBe(false)
  })
})

describe('hisActKeep', () => {
  it('input of his since the row was read is his, whatever else', () => {
    expect(mod.hisActKeep(true, false, 0)).toBe(true)
    expect(mod.hisActKeep(true, false, 2)).toBe(true)
  })
  it('a step of an act still being laid out is his with no input read: Enter on a key of the bar, the keep after the commit of a press', () => {
    expect(mod.hisActKeep(false, true, 0)).toBe(true)
  })
  it('news is news: no act being laid out', () => {
    expect(mod.hisActKeep(false, false, 0)).toBe(false)
  })
  it('with a part of a row pressed the act decides nothing: that part holds to the pixel', () => {
    expect(mod.hisActKeep(false, true, 1)).toBe(false)
  })
})

describe('watchHisAct', () => {
  it('one act keeps its number through every step laid out before a frame is drawn, and is over after', () => {
    const w = watch()
    expect(w.act()).toBe(0)
    fire('key', 'pointerup')
    fire('key', 'click')
    // The commit of the click, then a child's own render and the resize it makes: all before the frame.
    const act = w.act()
    expect(act).not.toBe(0)
    // The frame callback itself runs before the frame's layout and its resize observers: the same act.
    runFrames()
    expect(w.act()).toBe(act)
    // The task after the frame was drawn: over.
    runTasks()
    expect(w.act()).toBe(0)
    w.stop()
  })

  it('Enter in a field he writes in is a send, until a press joins it; no other act is one', () => {
    const w = watch()
    fire('field', 'keydown', 'Enter')
    expect(w.sends()).toBe(true)
    fire('key', 'click')
    expect(w.sends(), 'a press laid out with it').toBe(false)
    drawFrame()
    fire('key', 'keydown', 'Enter')
    expect(w.sends(), 'Enter on a key').toBe(false)
    drawFrame()
    fire('field', 'keydown', 'Enter')
    drawFrame()
    expect(w.sends(), 'it is over').toBe(false)
    w.stop()
  })

  it('a press and its click with no frame drawn between them are one act, over a frame after the last of them', () => {
    const w = watch()
    fire('key', 'pointerup')
    const act = w.act()
    const firstFrames = frames; frames = []
    fire('key', 'click')
    expect(w.act()).toBe(act)
    // The first event's frame comes and goes; the click is still being laid out.
    for (const run of firstFrames) run()
    runTasks()
    expect(w.act()).toBe(act)
    drawFrame()
    expect(w.act()).toBe(0)
    // The next act is another number, in another watcher too (a list drawn again).
    fire('key', 'click')
    const next = w.act()
    expect(next).not.toBe(0)
    expect(next).not.toBe(act)
    w.stop()
    const other = watch()
    fire('key', 'click')
    expect(other.act()).not.toBe(0)
    expect(other.act()).not.toBe(next)
    other.stop()
  })

  it('a letter typed in a field and a modifier alone are no act; Enter in a field is', () => {
    const w = watch()
    fire('field', 'keydown', 'a')
    fire('key', 'keydown', 'Meta')
    expect(w.act()).toBe(0)
    fire('field', 'keydown', 'Enter')
    expect(w.act()).not.toBe(0)
    drawFrame()
    expect(w.act()).toBe(0)
    w.stop()
  })

  it('with no frame drawn (a hidden window) the act ends on its timer, set after the task of the act, and at once as the page is hidden', () => {
    const w = watch()
    fire('key', 'click')
    const act = w.act()
    expect(act).not.toBe(0)
    // The bound is not running while the act's own task (a long commit) still is.
    expect(timers).toEqual([])
    runTasks()
    expect(timers.map((t) => t.ms)).toEqual([mod.HIS_ACT_MAX_MS])
    expect(w.act()).toBe(act)
    // No frame comes. The timer is the bound.
    timers[0]!.run()
    expect(w.act()).toBe(0)
    // An older event's timer never ends a newer act.
    fire('key', 'click')
    const newer = w.act()
    timers[0]!.run()
    expect(w.act()).toBe(newer)
    // The page is hidden: over.
    Object.defineProperty(win.document, 'visibilityState', { configurable: true, get: () => 'hidden' })
    win.document.dispatchEvent(new (win as any).Event('visibilitychange'))
    expect(w.act()).toBe(0)
    w.stop()
  })

  it('listens for every event that ends an act and for no other, and for nothing after stop', () => {
    for (const type of mod.HIS_ACT_EVENTS) {
      const w = watch()
      fire('key', type, 'Enter')
      expect(w.act(), type).not.toBe(0)
      w.stop()
      expect(w.act(), `${type} after stop`).toBe(0)
      drawFrame()
    }
    // A wheel, a pointer move and a key going up act on nothing.
    const w = watch()
    fire('key', 'wheel')
    fire('key', 'pointermove')
    fire('key', 'keyup', 'Enter')
    expect(w.act()).toBe(0)
    w.stop()
    fire('key', 'click')
    expect(w.act()).toBe(0)
  })
})
