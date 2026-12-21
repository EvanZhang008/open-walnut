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
 *    the marks it paints (the re-check reads what the mark hides).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
// linkedom is in the repo root's node_modules (a transitive dependency), as dom-setup.ts reads it.
import { parseHTML } from '../../node_modules/linkedom/esm/index.js'
import { REVIEW_OPEN_ATTR, UNDER_SHEET_ATTR, markSheetsAround } from '../../web/src/hooks/useSheetMark'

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
    expect(edges).not.toMatch(/subtree: true/)
    expect(edges).not.toMatch(/querySelector\(/)
  })
})
