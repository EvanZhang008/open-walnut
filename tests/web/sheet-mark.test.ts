/**
 * The marks on a full screen sheet that say what a `:has()` on the sheet used to look for
 * (web/src/hooks/useSheetMark.ts; the rules: web/src/styles/fullscreen-tab.css).
 *
 * `.open-walnut-fullscreen:has(.x)` matched every sheet that held an `.x`, the moment the `.x` was
 * there and the moment a box around it became a sheet. The mark has to say the same at the same
 * moments, or the sheet is drawn at another width, or one under another shows through:
 *  - every sheet around the element carries it, the element itself never;
 *  - it is counted: two chats of one sheet both say it, and the sheet keeps it until both let go;
 *  - a box that becomes a sheet while the element holds its state gets it, one that stops being a
 *    sheet loses it;
 *  - the two components that open a sheet over a sheet mark the one under before they re-check
 *    the marks it paints (the re-check reads what the mark hides);
 *  - the hook writes it with the commit's DOM changes, before any layout effect of that commit: a
 *    descendant that measures in the commit (the review column placing its cards) finds the sheet
 *    as `:has()` showed it. Written in a layout effect of the chat it came after the column had
 *    laid the whole chat out at a width no frame draws (2026-12-21, review of the first writing);
 *  - a chat React hides and keeps (a Suspense boundary showing its fallback again) keeps its mark:
 *    its DOM is still under the sheet, where `:has()` went on matching it.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
// linkedom is in the repo root's node_modules (a transitive dependency), as dom-setup.ts reads it.
import { parseHTML } from '../../node_modules/linkedom/esm/index.js'
import { StrictMode, Suspense, act, createElement, useLayoutEffect, useRef } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'
import { REVIEW_OPEN_ATTR, UNDER_SHEET_ATTR, markSheetsAround, useSheetMark } from '../../web/src/hooks/useSheetMark'

const SRC = path.resolve(__dirname, '../../web/src')

/** A MutationObserver the test delivers by hand: what was asked to be watched, and the callback. */
class Watch {
  static all: Watch[] = []
  watched: Array<{ target: Element; options: MutationObserverInit }> = []
  on = true
  constructor(readonly callback: () => void) { Watch.all.push(this) }
  observe(target: Element, options: MutationObserverInit): void { this.watched.push({ target, options }) }
  disconnect(): void { this.on = false }
  /** A class changed on `target`: every live watch of it hears, as a browser tells them a microtask later. */
  static classChanged(target: Element): void {
    for (const w of Watch.all) if (w.on && w.watched.some((x) => x.target === target)) w.callback()
  }
}

const real = globalThis.MutationObserver
beforeAll(() => { (globalThis as { MutationObserver: unknown }).MutationObserver = Watch })
afterAll(() => { (globalThis as { MutationObserver: unknown }).MutationObserver = real })

/** body > outer > panel > body-box > chat (and a second chat beside it), nothing a sheet yet. */
function page() {
  const { document } = parseHTML('<!DOCTYPE html><html><body><div id="outer"><div id="panel"><div id="box"><div id="chat"></div><div id="other"></div></div></div></div></body></html>')
  const el = (id: string) => document.getElementById(id) as unknown as Element
  return { document, outer: el('outer'), panel: el('panel'), box: el('box'), chat: el('chat'), other: el('other') }
}
const sheet = (el: Element, on: boolean) => { el.classList.toggle('open-walnut-fullscreen', on); Watch.classChanged(el) }

describe('markSheetsAround', () => {
  it('marks every sheet around the element and no other box, and takes the marks back', () => {
    const p = page()
    p.panel.classList.add('open-walnut-fullscreen')
    p.outer.classList.add('open-walnut-fullscreen')
    const release = markSheetsAround(p.chat, REVIEW_OPEN_ATTR)
    expect([p.outer, p.panel, p.box, p.chat, p.other].map((e) => e.hasAttribute(REVIEW_OPEN_ATTR))).toEqual([true, true, false, false, false])
    release()
    expect([p.outer, p.panel].map((e) => e.hasAttribute(REVIEW_OPEN_ATTR))).toEqual([false, false])
  })

  it('never marks the element itself, sheet or not: a rule on a sheet looked inside it', () => {
    const p = page()
    p.chat.classList.add('open-walnut-fullscreen')
    p.panel.classList.add('open-walnut-fullscreen')
    const release = markSheetsAround(p.chat, UNDER_SHEET_ATTR)
    expect(p.chat.hasAttribute(UNDER_SHEET_ATTR)).toBe(false)
    expect(p.panel.hasAttribute(UNDER_SHEET_ATTR)).toBe(true)
    release()
  })

  it('counts: a sheet two chats mark keeps the mark until both let go', () => {
    const p = page()
    p.panel.classList.add('open-walnut-fullscreen')
    const a = markSheetsAround(p.chat, REVIEW_OPEN_ATTR)
    const b = markSheetsAround(p.other, REVIEW_OPEN_ATTR)
    a()
    expect(p.panel.hasAttribute(REVIEW_OPEN_ATTR), 'the other chat still holds the open column').toBe(true)
    b()
    expect(p.panel.hasAttribute(REVIEW_OPEN_ATTR)).toBe(false)
    // Let go twice, a release changes nothing more.
    const c = markSheetsAround(p.chat, REVIEW_OPEN_ATTR)
    b()
    expect(p.panel.hasAttribute(REVIEW_OPEN_ATTR)).toBe(true)
    c()
  })

  it('keeps two marks of one sheet apart', () => {
    const p = page()
    p.panel.classList.add('open-walnut-fullscreen')
    const review = markSheetsAround(p.chat, REVIEW_OPEN_ATTR)
    const under = markSheetsAround(p.other, UNDER_SHEET_ATTR)
    review()
    expect([p.panel.hasAttribute(REVIEW_OPEN_ATTR), p.panel.hasAttribute(UNDER_SHEET_ATTR)]).toEqual([false, true])
    under()
    expect(p.panel.hasAttribute(UNDER_SHEET_ATTR)).toBe(false)
  })

  it('follows a box that becomes a sheet later, and one that stops being a sheet', () => {
    const p = page()
    const release = markSheetsAround(p.chat, REVIEW_OPEN_ATTR)
    expect(p.panel.hasAttribute(REVIEW_OPEN_ATTR), 'no sheet around it yet').toBe(false)
    sheet(p.panel, true)
    expect(p.panel.hasAttribute(REVIEW_OPEN_ATTR), 'the panel went full screen with the column open').toBe(true)
    sheet(p.outer, true)
    expect(p.outer.hasAttribute(REVIEW_OPEN_ATTR), 'a sheet around the sheet').toBe(true)
    sheet(p.panel, false)
    expect([p.outer.hasAttribute(REVIEW_OPEN_ATTR), p.panel.hasAttribute(REVIEW_OPEN_ATTR)]).toEqual([true, false])
    release()
    expect(p.outer.hasAttribute(REVIEW_OPEN_ATTR)).toBe(false)
    // Let go, it follows nothing more.
    sheet(p.panel, true)
    expect(p.panel.hasAttribute(REVIEW_OPEN_ATTR)).toBe(false)
  })

  it('counts through a change of sheets: one chat\'s sheet going leaves the other chat\'s mark', () => {
    const p = page()
    p.panel.classList.add('open-walnut-fullscreen')
    const a = markSheetsAround(p.chat, REVIEW_OPEN_ATTR)
    const b = markSheetsAround(p.other, REVIEW_OPEN_ATTR)
    sheet(p.panel, false)
    expect(p.panel.hasAttribute(REVIEW_OPEN_ATTR)).toBe(false)
    sheet(p.panel, true)
    expect(p.panel.hasAttribute(REVIEW_OPEN_ATTR)).toBe(true)
    a()
    expect(p.panel.hasAttribute(REVIEW_OPEN_ATTR)).toBe(true)
    b()
    expect(p.panel.hasAttribute(REVIEW_OPEN_ATTR)).toBe(false)
  })

  it('watches the class of every box around the element, and nothing else of them', () => {
    const p = page()
    const before = Watch.all.length
    const release = markSheetsAround(p.chat, REVIEW_OPEN_ATTR)
    const watch = Watch.all[before]!
    expect(watch.watched.map((w) => (w.target as Element).id || (w.target as Element).localName)).toEqual(['box', 'panel', 'outer', 'body', 'html'])
    for (const w of watch.watched) expect(w.options).toEqual({ attributes: true, attributeFilter: ['class'] })
    release()
    expect(watch.on).toBe(false)
  })
})

describe('useSheetMark', () => {
  // React on a linkedom page (the house way: tests/web/after-layout.test.ts).
  const g = globalThis as unknown as Record<string, unknown>
  const GLOBALS = ['window', 'document', 'HTMLElement', 'Element', 'Node', 'IS_REACT_ACT_ENVIRONMENT']
  const saved: Record<string, unknown> = {}
  let doc: Document
  beforeAll(() => {
    const { window, document } = parseHTML('<!doctype html><html><body></body></html>')
    for (const k of GLOBALS) saved[k] = g[k]
    const w = window as unknown as Record<string, unknown>
    Object.assign(g, { window, document, HTMLElement: w.HTMLElement, Element: w.Element, Node: w.Node, IS_REACT_ACT_ENVIRONMENT: true })
    doc = document as unknown as Document
  })
  afterAll(() => { for (const k of GLOBALS) g[k] = saved[k] })

  /**
   * A sheet that holds a chat (the caller of the hook, its box the ref) and, inside the chat, a
   * column whose own layout effect reads the sheet in every commit, as the review column measures
   * where its cards go (ThreadReviewSidebar.tsx `place`). `seen`: what the column found on the
   * sheet, a value for each run of its effect; `after`: the same for a layout effect the chat
   * declares after the hook. `hide` has the boundary around the chat show its fallback (React hides
   * what the chat drew and lets its layout effects go), `show` brings it back.
   */
  function scene(strict: boolean, mountsBox = true) {
    const host = doc.createElement('div')
    host.className = 'open-walnut-fullscreen'
    doc.body.append(host)
    const seen: boolean[] = []
    const after: boolean[] = []
    /** Layout effects of the column that React took back (a draw takes one back and runs it again; a hide only takes back). */
    let letGo = 0
    const marked = () => host.hasAttribute(REVIEW_OPEN_ATTR)
    function Column(): null {
      useLayoutEffect(() => { seen.push(marked()); return () => { letGo++ } })
      return null
    }
    function Chat({ on, box }: { on: boolean; box: boolean }) {
      const ref = useRef<HTMLDivElement | null>(null)
      useSheetMark(ref, REVIEW_OPEN_ATTR, on)
      useLayoutEffect(() => { after.push(marked()) })
      return box ? createElement('div', { ref }, createElement(Column)) : null
    }
    /** Set to a promise, what stands beside the chat suspends: the boundary shows its fallback. */
    let wait: Promise<void> | null = null
    let wake = () => {}
    function Beside(_: { n: number }): null {
      if (wait) throw wait
      return null
    }
    const root = createRoot(host)
    let last: { on: boolean; box: boolean } | null = null
    let n = 0
    const render = async (): Promise<void> => {
      const chat = last ? createElement(Suspense, { fallback: null }, createElement(Chat, last), createElement(Beside, { n: ++n })) : null
      await act(async () => { root.render(strict && chat ? createElement(StrictMode, null, chat) : chat) })
    }
    const draw = async (on: boolean | null, box = mountsBox): Promise<{ seen: boolean[]; after: boolean[]; marked: boolean }> => {
      seen.length = 0
      after.length = 0
      last = on === null ? null : { on, box }
      await render()
      return { seen: [...seen], after: [...after], marked: marked() }
    }
    /** The chat hidden and kept: how many of the column's layout effects React took back, how many it ran, and the mark. */
    const hide = async (): Promise<{ letGo: number; ran: number; marked: boolean }> => {
      const before = letGo
      seen.length = 0
      wait = new Promise<void>((r) => { wake = r })
      await render()
      return { letGo: letGo - before, ran: seen.length, marked: marked() }
    }
    const show = async (): Promise<{ ran: number; marked: boolean }> => {
      seen.length = 0
      wait = null
      await act(async () => { wake(); await Promise.resolve() })
      await act(async () => { await Promise.resolve() })
      return { ran: seen.length, marked: marked() }
    }
    return { host, draw, hide, show }
  }

  for (const strict of [false, true]) {
    const how = strict ? ', under StrictMode' : ''
    it(`the sheet carries the mark before any layout effect of the commit that turns it on, a descendant's included${how}`, async () => {
      const s = scene(strict)
      expect((await s.draw(false)).marked).toBe(false)
      const opened = await s.draw(true)
      expect(opened.seen.length, 'the column\'s layout effect ran in that commit').toBeGreaterThan(0)
      // A layout effect of the chat itself runs after every descendant's: the column would measure a sheet not yet told.
      expect(opened.seen, 'what the column inside the chat found on the sheet as it measured').toEqual(opened.seen.map(() => true))
      expect(opened.after, 'and an effect the chat declares after the hook').toEqual(opened.after.map(() => true))
      expect(opened.marked).toBe(true)
      const closed = await s.draw(false)
      expect(closed.seen, 'taken back before any layout effect of the commit that turns it off').toEqual(closed.seen.map(() => false))
      expect(closed.marked).toBe(false)
      expect((await s.draw(true)).seen.every(Boolean), 'and on again').toBe(true)
      expect((await s.draw(null)).marked, 'the chat gone, the sheet still there').toBe(false)
    })

    it(`a box that mounts in the commit that turns the mark on is marked before the frame, and lets go once${how}`, async () => {
      const s = scene(strict)
      // No ref yet when the commit's DOM changes are made: the mark is written with the layout effects.
      const mounted = await s.draw(true)
      expect(mounted.marked).toBe(true)
      expect(mounted.after.at(-1), 'an effect declared after the hook reads it').toBe(true)
      // Counted once: one turn off takes it back, whatever StrictMode ran twice at the mount.
      expect((await s.draw(false)).marked).toBe(false)
      expect((await s.draw(true)).seen.every(Boolean), 'the box is there by now: before the column measures').toBe(true)
      expect((await s.draw(null)).marked).toBe(false)
    })

    it(`a chat React hides and keeps holds its mark, as :has() went on matching it, and lets go once${how}`, async () => {
      // The mark written with the DOM changes (the box was there), then the one written as the box mounted.
      for (const boxMountsWithTheMark of [false, true]) {
        const s = scene(strict)
        const which = boxMountsWithTheMark ? 'the box mounted in the commit that turned the mark on' : 'the box was there before the mark'
        if (!boxMountsWithTheMark) await s.draw(false)
        expect((await s.draw(true)).marked, which).toBe(true)
        const hidden = await s.hide()
        // Hidden for real: React took the column's layout effect back and ran none.
        expect({ letGo: hidden.letGo > 0, ran: hidden.ran }, `React hid what the chat drew (${which})`).toEqual({ letGo: true, ran: 0 })
        expect(hidden.marked, `hidden, the chat's DOM is still under the sheet (${which})`).toBe(true)
        const shown = await s.show()
        expect(shown.ran, `shown again, the column's layout effect runs again (${which})`).toBeGreaterThan(0)
        expect(shown.marked, which).toBe(true)
        // Held once through the hide and the show: one turn off takes it back.
        expect((await s.draw(false)).marked, which).toBe(false)
        expect((await s.draw(true)).marked, which).toBe(true)
        // Hidden, then taken out while hidden: nothing is left on the sheet.
        await s.hide()
        expect((await s.draw(null)).marked, `taken out while hidden (${which})`).toBe(false)
      }
    })

    it(`a chat that draws no box marks nothing${how}`, async () => {
      const s = scene(strict, false)
      expect((await s.draw(true)).marked, 'the ref holds nothing').toBe(false)
      expect((await s.draw(false)).marked).toBe(false)
      expect((await s.draw(null)).marked).toBe(false)
    })
  }
})

describe('the rules and their writers', () => {
  const read = (file: string) => fs.readFileSync(path.join(SRC, file), 'utf8')

  it('fullscreen-tab.css reads the two marks, each written twice for the weight its :has() had', () => {
    const css = read('styles/fullscreen-tab.css').replace(/\/\*[\s\S]*?\*\//g, '')
    expect(css).toMatch(/html \.open-walnut-fullscreen\[data-review-open\]\[data-review-open\] \{\s*--fullscreen-review-grow:/)
    expect(css).toMatch(/html \.open-walnut-fullscreen\[data-under-sheet\]\[data-under-sheet\] \{\s*visibility: hidden;/)
    expect(css).not.toMatch(/\.open-walnut-fullscreen:has\(/)
    expect([REVIEW_OPEN_ATTR, UNDER_SHEET_ATTR]).toEqual(['data-review-open', 'data-under-sheet'])
  })

  it('the chat marks the sheet while its box reserves the open column, by the same word the box carries', () => {
    const hook = read('hooks/useReviewSidebar.ts')
    expect(hook).toMatch(/useSheetMark\(containerRef, REVIEW_OPEN_ATTR, gutter === 'open'\)/)
    // The box's own attribute is that gutter, on the element of that ref.
    const chat = read('components/sessions/SessionChatHistory.tsx')
    expect(chat).toMatch(/ref=\{containerRef\}[\s\S]{0,700}\{\.\.\.\(review\.gutter \? \{ 'data-review-sidebar': review\.gutter \} : \{\}\)\}/)
  })

  it('a sheet opened over a sheet marks the one under before it re-checks the marks painted there', () => {
    const file = read('components/common/FileContentView.tsx')
    expect(file).toMatch(/useSheetMark\(contentRef, UNDER_SHEET_ATTR, fullscreen\)/)
    expect(file.indexOf('useSheetMark(contentRef')).toBeLessThan(file.indexOf('useHidesHighlights(fullscreen)'))
    // The class the rule looked for is on the element of that ref, by the same state.
    expect(file).toMatch(/className=\{`file-content-view\$\{fullscreen \? ' fv-fullscreen' : ''\}[^\n]*\n\s*ref=\{contentRef\}/)
    const side = read('components/sessions/SideQuestionDrawer.tsx')
    expect(side).toMatch(/useSheetMark\(popoverRef, UNDER_SHEET_ATTR, expanded && fullscreenClass !== ''\)/)
    expect(side.indexOf('useSheetMark(popoverRef')).toBeLessThan(side.indexOf('useHidesHighlights(isFullscreen && expanded)'))
    expect(side).toMatch(/\{expanded && \(\s*<div\s*ref=\{popoverRef\}\s*className=\{`side-question-popover side-question-popover--threads wn-overlay\$\{fullscreenClass\}`\}/)
  })

  it('the sheet\'s width is measured again when a mark comes or goes, and nothing under the sheet is watched for it', () => {
    const edges = read('components/sessions/SheetWidthEdges.tsx')
    expect(edges).toMatch(/attributeFilter: \['class', 'style', 'data-sheet-width', REVIEW_OPEN_ATTR, UNDER_SHEET_ATTR\]/)
    // The marks stand on the sheet: a watch of everything under it ran on every row that entered its chat.
    // No observer of the file asks for a subtree or for children, and nothing in it looks for an element under the sheet.
    expect(edges).not.toMatch(/\bsubtree\b/)
    expect(edges).not.toMatch(/\bchildList\b/)
    expect(edges).not.toMatch(/\b(?:querySelector(?:All)?|getElementsBy\w+|closest)\s*\(/)
  })
})
