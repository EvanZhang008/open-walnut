/**
 * After his Undo the focus stays on the card he is on, whenever the server answers
 * (web/src/components/org/ack-stay-focus.ts focusThroughUndo). 2026-12-24: on a Threads list the grey
 * ends only with the server's answer, and with it the Undo key that held the focus: in the Time view the
 * focus fell to the page. Every way that key goes is a case of WAYS: a new one is added there.
 * Invented garden cards; the draws and frames are run by hand. In a browser: thread-focus-kept.spec.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'

const { focusThroughUndo } = await import('../../web/src/components/org/ack-stay-focus')

const UNDO = '<span data-testid="thread-ack-stay-slot"><button id="undo" data-testid="thread-ack-stay-undo">Undo</button></span>'
const card = (id: string, inner: string) => `<li id="${id}" data-testid="org-thread" data-thread-id="th-beds0001">${inner}</li>`
const LIVE = '<button id="snooze" data-testid="org-thread-snooze">Snooze</button>'
const NEXT = '<li id="next" data-testid="org-thread" data-thread-id="th-beds0002"><button data-testid="org-thread-head">Kale</button></li>'
/** A list of cards (List, Tree, Time by thread), and a conversation of the Time view: a row with no card around it. */
const ROWS: ReadonlyArray<{ view: string; html: string; redrawn: string }> = [
  { view: 'a card', html: card('was', UNDO), redrawn: card('anew', LIVE) },
  { view: 'a conversation of the Time view', html: `<li id="was" data-testid="thread-time-item" data-group="q1" data-thread-id="th-beds0001">${UNDO}</li>`, redrawn: `<li id="anew" data-testid="thread-time-item" data-group="q1" data-thread-id="th-beds0001">${LIVE}</li>` },
]

let frames: (() => void)[] = []
let watchers: (() => void)[] = []
const frame = () => { const run = frames; frames = []; for (const f of run) f() }
/** A draw of the page: what React changed, then what watches the list. */
const draw = (change: () => void) => { change(); for (const w of [...watchers]) w() }

function drawn(html: string) {
  const { window, document } = parseHTML(`<html><body><ul data-testid="org-threads">${html}${NEXT}</ul></body></html>`)
  let active: Element | null = null
  Object.defineProperty(document, 'activeElement', { get: () => (active?.isConnected ? active : document.body), configurable: true })
  ;(window as unknown as { HTMLElement: { prototype: { focus: () => void } } }).HTMLElement.prototype.focus = function (this: Element) { active = this }
  vi.stubGlobal('document', document)
  vi.stubGlobal('requestAnimationFrame', (f: () => void) => { frames.push(f); return frames.length })
  vi.stubGlobal('MutationObserver', class {
    constructor(private readonly run: () => void) {}
    observe() { watchers.push(this.run) }
    disconnect() { watchers = watchers.filter((w) => w !== this.run) }
  })
  const $ = (id: string) => document.getElementById(id) as unknown as HTMLElement
  const set = (el: Element | null) => { active = el }
  const event = (type: string, more: object) => document.dispatchEvent(Object.assign(new (window as unknown as { Event: typeof Event }).Event(type, { bubbles: true }), more))
  set($('undo'))
  return { document, $, set, event, focus: () => (document.activeElement as unknown as HTMLElement).id || 'page' }
}

describe('focusThroughUndo', () => {
  beforeEach(() => { frames = []; watchers = [] })
  afterEach(() => vi.unstubAllGlobals())

  for (const row of ROWS) {
    const live = (d: ReturnType<typeof drawn>) => { d.$('was').innerHTML = LIVE }
    const WAYS: ReadonlyArray<{ way: string; run: (d: ReturnType<typeof drawn>, settled: () => void) => void; on: string }> = [
      { way: 'the answer ends the grey', on: 'was', run: (d, settled) => { settled(); frame(); draw(() => live(d)) } },
      { way: 'a read ends it before the answer', on: 'was', run: (d) => draw(() => live(d)) },
      { way: 'the card is drawn anew as another element', on: 'anew', run: (d) => draw(() => { d.$('was').insertAdjacentHTML('afterend', row.redrawn); d.$('was').remove() }) },
      { way: 'the draw says "Undone"', on: 'undone', run: (d) => draw(() => { d.$('was').innerHTML = `${LIVE}<span id="undone" data-testid="thread-stay-undone">Undone</span>` }) },
      { way: 'the Undo key is drawn anew while it waits, then goes', on: 'was', run: (d) => { draw(() => { d.$('was').innerHTML = UNDO.replace('id="undo"', 'id="undo2"') }); expect(d.focus()).toBe('undo2'); draw(() => live(d)) } },
      { way: 'the row is moved in the list, then its key goes', on: 'was', run: (d) => { draw(() => d.set(null)); expect(d.focus(), 'back on the key that still stands').toBe('undo'); draw(() => live(d)) } },
    ]
    for (const w of WAYS) {
      it(`${row.view}: ${w.way}: the focus stays on it, in that same draw`, () => {
        const d = drawn(row.html)
        w.run(d, focusThroughUndo('th-beds0001'))
        expect(d.focus()).toBe(w.on)
        expect(watchers.length, 'placed: nothing watches on').toBe(0)
      })
    }

    it(`${row.view}: refused: the key stands and keeps the focus, and the watch ends`, () => {
      const d = drawn(row.html)
      focusThroughUndo('th-beds0001')()
      for (let i = 0; i < 25; i++) frame()
      expect(d.focus()).toBe('undo')
      expect(watchers.length).toBe(0)
    })

    it(`${row.view}: the focus he moved meanwhile is his: another card's key, or the page after his press or Tab`, () => {
      const to = drawn(row.html)
      focusThroughUndo('th-beds0001')
      to.set(to.$('next'))
      draw(() => live(to))
      expect(to.focus()).toBe('next')
      for (const [type, more] of [['pointerdown', {}], ['keydown', { key: 'Tab' }], ['keydown', { key: 'Escape' }]] as const) {
        const d = drawn(row.html)
        focusThroughUndo('th-beds0001')
        d.event(type, more)
        d.set(null)
        draw(() => live(d))
        expect(d.focus(), type).toBe('page')
      }
    })

    it(`${row.view}: a second press on the Undo key itself (a double click) is no move of his`, () => {
      const d = drawn(row.html)
      focusThroughUndo('th-beds0001')
      d.$('undo').dispatchEvent(new (d.document.defaultView as unknown as { Event: typeof Event }).Event('pointerdown', { bubbles: true }))
      draw(() => live(d))
      expect(d.focus()).toBe('was')
    })
  }

  it('a list whose Undo is live at once places the focus itself (focusAfterUndo)', () => {
    drawn(ROWS[0]!.html)
    focusThroughUndo('th-beds0001', { keys: '', list: '', cards: '', head: '', home: () => {} })
    expect(watchers.length).toBe(0)
  })
})
