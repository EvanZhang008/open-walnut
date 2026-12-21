/**
 * An act of his that is still being laid out (web/src/hooks/scroll-anchor-changes.ts watchHisAct).
 * One press lays out in more than one step: the commit the press made, then what a child drew after
 * it, in the same frame. The scroll keeper read the second step as news (no input of his since the
 * row was read again) and held the part in the middle of his view, so a line drawn above that part
 * pushed the card he read up by its height (2026-12-21, a real Threads list at 1256 px: Clear all
 * folded a box behind the card's Earlier line and the first card moved 32 px).
 * The rule here: from his act until a frame has been drawn after it, the act is still his.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'

vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }))

type Mod = typeof import('../../web/src/hooks/scroll-anchor-changes')
let mod: Mod
let win: Window & typeof globalThis
/** The page's frame callbacks and the tasks after them, run by hand. */
let frames: Array<() => void> = []
let tasks: Array<() => void> = []
const drawFrame = () => { const f = frames; frames = []; for (const run of f) run(); const t = tasks; tasks = []; for (const run of t) run() }
const frame = (run: () => void) => { frames.push(run) }
const later = (run: () => void) => { tasks.push(run) }

beforeEach(async () => {
  const dom = parseHTML('<!doctype html><html><body><button id="key">Clear all</button><textarea id="field"></textarea></body></html>')
  win = dom.window as unknown as Window & typeof globalThis
  vi.stubGlobal('window', win)
  vi.stubGlobal('document', win.document)
  vi.stubGlobal('Element', (win as any).Element)
  vi.stubGlobal('Node', (win as any).Node)
  frames = []
  tasks = []
  mod = await import('../../web/src/hooks/scroll-anchor-changes')
})
afterEach(() => { vi.unstubAllGlobals() })

const fire = (id: string, type: string, key?: string) => {
  const e = new (win as any).Event(type, { bubbles: true }) as Event & { key?: string }
  if (key !== undefined) e.key = key
  win.document.getElementById(id)!.dispatchEvent(e)
}

describe('actsOnPage', () => {
  it('counts every press and every key outside a field; in a field only Enter', () => {
    const { actsOnPage } = mod
    expect(actsOnPage({ type: 'pointerup' })).toBe(true)
    expect(actsOnPage({ type: 'click', inField: true })).toBe(true)
    expect(actsOnPage({ type: 'keydown', key: 'Enter' })).toBe(true)
    expect(actsOnPage({ type: 'keyup', key: ' ' })).toBe(true)
    expect(actsOnPage({ type: 'keydown', key: 'a', inField: true })).toBe(false)
    expect(actsOnPage({ type: 'keyup', key: 'Backspace', inField: true })).toBe(false)
    expect(actsOnPage({ type: 'keydown', key: 'Enter', inField: true })).toBe(true)
  })
})

describe('watchHisAct', () => {
  it('is his from the act through every step laid out before a frame is drawn, and not after', () => {
    const w = mod.watchHisAct(frame, later)
    expect(w.acting()).toBe(false)
    fire('key', 'pointerup')
    fire('key', 'click')
    // The commit of the click, then a child's own render and the resize it makes: all before the frame.
    expect(w.acting()).toBe(true)
    // The frame callback itself runs before the frame's layout and its resize observers: still his.
    const f = frames; frames = []
    for (const run of f) run()
    expect(w.acting()).toBe(true)
    // The task after the frame was drawn: over.
    const t = tasks; tasks = []
    for (const run of t) run()
    expect(w.acting()).toBe(false)
    w.stop()
  })

  it('a second act before the first one\'s frame keeps it his until its own frame is drawn', () => {
    const w = mod.watchHisAct(frame, later)
    fire('key', 'keydown', 'Enter')
    const first = frames; frames = []
    fire('key', 'keyup', 'Enter')
    // The first act's frame comes and goes; the second act is still being laid out.
    for (const run of first) run()
    const t = tasks; tasks = []
    for (const run of t) run()
    expect(w.acting()).toBe(true)
    drawFrame()
    expect(w.acting()).toBe(false)
    w.stop()
  })

  it('a letter typed in a field is no act; Enter in it is', () => {
    const w = mod.watchHisAct(frame, later)
    fire('field', 'keydown', 'a')
    fire('field', 'keyup', 'a')
    expect(w.acting()).toBe(false)
    fire('field', 'keydown', 'Enter')
    expect(w.acting()).toBe(true)
    drawFrame()
    expect(w.acting()).toBe(false)
    w.stop()
  })

  it('listens for every event that ends an act, and for nothing after stop', () => {
    for (const type of mod.HIS_ACT_EVENTS) {
      const w = mod.watchHisAct(frame, later)
      fire('key', type, 'Enter')
      expect(w.acting(), type).toBe(true)
      w.stop()
      expect(w.acting(), `${type} after stop`).toBe(false)
      drawFrame()
    }
    // A wheel or a pointer move acts on nothing.
    const w = mod.watchHisAct(frame, later)
    fire('key', 'wheel')
    fire('key', 'pointermove')
    expect(w.acting()).toBe(false)
    w.stop()
    fire('key', 'click')
    expect(w.acting()).toBe(false)
  })
})

describe('the keeper asks it where the row he reads changed height', () => {
  it('useScrollAnchor passes the act to cutReadTop beside hisSince', async () => {
    const fs = await import('node:fs')
    const src = fs.readFileSync(new URL('../../web/src/hooks/useScrollAnchor.ts', import.meta.url), 'utf8')
    // Every cutReadTop call in the hook judges "his" with the act still being laid out.
    const calls = src.match(/cutReadTop\([^;]*;/g) ?? []
    expect(calls.length).toBeGreaterThan(0)
    for (const c of calls) expect(c, c).toMatch(/acting\.current\?\.\(\)\s*\|\|\s*hisSince\(/)
    expect(src).toMatch(/watchHisAct\(\)/)
  })
})
