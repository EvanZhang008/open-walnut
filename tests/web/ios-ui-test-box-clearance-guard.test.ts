/**
 * A phone UI test brings a control into sight above the chat box with a full touch target to spare.
 *
 * On a page whose list sits over the chat box (the Threads page), the box's panel starts above its
 * text field (`chat.composer`), and the list's visible area ends at the panel. A band that ended
 * 12 pt above the field let a control reach past the list's visible bottom: CI run 47307534860
 * (2026-12-04) judged the Kitchen tiles "Conversation" key (648 to 692, the field at 706, the list's
 * visible bottom at 684) in sight, tapped it, and the conversation never opened.
 *
 * Members of the class: every `bringIntoSight` helper in ios-native/WalnutUITests that bounds its
 * band by the box. Each ends its band at `boxClearance` (ListScroll.swift) above the field, never a
 * smaller number of its own.
 *
 * The same holds at a list's edges. iOS 26 lays a scroll-edge pocket over a list's top (to about
 * 55 pt under the navigation bar) and bottom (from about 65 pt over the tab bar), each a view holding
 * an `AdditionalDimmingOverlay` image. On CI (iOS 26.5) all five taps in 60 runs of main that did
 * nothing landed in one: Routines keys and rows at y 719 to 777 (the pocket from 726.2) and a thread's
 * Earlier button at 122 to 166 (the pocket to 170.8), each judged in sight by a band that ran from the
 * navigation bar to the tab bar (the last in run 48504834143). Members: `listBand`, every `bringIntoSight` helper, and every
 * `func ...Band(...) -> ClosedRange<CGFloat>` in ios-native/WalnutUITests. `listBand` moves its ends
 * off the pockets (`clearOfPockets` with `scrollPockets`); every other one is built on `listBand` or
 * clears the pockets itself.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const UI = path.resolve(import.meta.dirname, '../../ios-native/WalnutUITests')

/** The into-sight helpers of one source that bound their band by the box with their own number. */
export function shortClearances(src: string): string[] {
  const out: string[] = []
  for (const m of src.matchAll(/func bringIntoSight\b[\s\S]*?\n {4}\}/g)) {
    const body = m[0]
    if (!body.includes('"chat.composer"')) continue
    const own = /\.frame\.minY\s*-\s*(\d+(?:\.\d+)?)/.exec(body)
    if (own || !body.includes('boxClearance')) out.push(own ? own[0] : 'no boxClearance')
  }
  return out
}

/** The functions of one source that make an into-sight band, by name, with their bodies. */
function bandFunctions(src: string): Array<{ name: string; body: string }> {
  const out: Array<{ name: string; body: string }> = []
  for (const m of src.matchAll(/func (bringIntoSight|\w*[bB]and)\(/g)) {
    const sig = src.slice(m.index!, src.indexOf('{', m.index!))
    if (m[1] !== 'bringIntoSight' && !/->\s*ClosedRange<CGFloat>/.test(sig)) continue
    const open = m.index! + sig.length
    let depth = 0
    let end = src.length
    for (let i = open; i < src.length; i++) {
      if (src[i] === '{') depth++
      else if (src[i] === '}' && --depth === 0) { end = i + 1; break }
    }
    out.push({ name: m[1], body: src.slice(open, end) })
  }
  return out
}

/** The into-sight bands of one source that ignore the scroll-edge pockets. */
export function pocketBlindBands(src: string): string[] {
  return bandFunctions(src)
    .filter(({ name, body }) => name === 'listBand'
      ? !(body.includes('clearOfPockets(') && body.includes('scrollPockets('))
      : !(body.includes('listBand(') || body.includes('clearOfPockets(')))
    .map(({ name }) => name)
}

describe('a phone UI test keeps a control a full touch target above the chat box', () => {
  it('the clearance is a full touch target', () => {
    const src = fs.readFileSync(path.join(UI, 'ListScroll.swift'), 'utf8')
    const m = /let boxClearance: CGFloat = (\d+)/.exec(src)
    expect(m, 'ListScroll.swift defines boxClearance').not.toBeNull()
    expect(Number(m![1])).toBeGreaterThanOrEqual(44)
  })

  it('every into-sight band ends at it', () => {
    const files = fs.readdirSync(UI).filter((f) => f.endsWith('.swift'))
    const bad = files.flatMap((f) => shortClearances(fs.readFileSync(path.join(UI, f), 'utf8')).map((x) => `${f}: ${x}`))
    expect(bad, 'end the band at box.frame.minY - boxClearance').toEqual([])
    // The Threads page helpers are found (the scan reads them).
    const found = files.filter((f) => /func bringIntoSight[\s\S]*?"chat\.composer"/.test(fs.readFileSync(path.join(UI, f), 'utf8')))
    expect(found).toEqual(expect.arrayContaining(['ThreadsModesUITests.swift', 'ThreadsDoneGroupUITests.swift']))
  })

  it('the scan catches the old form (self-check)', () => {
    const old = [
      '    private func bringIntoSight(_ app: XCUIApplication, _ el: XCUIElement) -> Bool {',
      '        let box = element(app, "chat.composer")',
      '        return list.lowerBound...min(list.upperBound, box.frame.minY - 12)',
      '    }',
    ].join('\n')
    expect(shortClearances(old)).toEqual(['.frame.minY - 12'])
    expect(shortClearances(old.replace('box.frame.minY - 12', 'box.frame.minY - boxClearance'))).toEqual([])
  })
})

describe('a phone UI test brings a control clear of the scroll-edge pockets', () => {
  const files = fs.readdirSync(UI).filter((f) => f.endsWith('.swift'))
  const helper = fs.readFileSync(path.join(UI, 'ListScroll.swift'), 'utf8')

  it('the pockets are read from the app, by the overlay they hold', () => {
    expect(helper).toMatch(/func scrollPockets\(_ app: XCUIApplication\)[\s\S]*?"AdditionalDimmingOverlay"/)
    expect(helper).toMatch(/func clearOfPockets\(/)
  })

  it('every into-sight band clears them', () => {
    const bad = files.flatMap((f) => pocketBlindBands(fs.readFileSync(path.join(UI, f), 'utf8')).map((x) => `${f}: ${x}`))
    expect(bad, 'build the band on listBand, or pass it through clearOfPockets(band, scrollPockets(app))').toEqual([])
    // The scan finds the shared band and the pages' own (it reads them).
    const found = files.flatMap((f) => bandFunctions(fs.readFileSync(path.join(UI, f), 'utf8')).map((b) => `${f}: ${b.name}`))
    expect(found).toEqual(expect.arrayContaining([
      'ListScroll.swift: listBand',
      'ThreadCardBoxesUITests.swift: bringIntoSight',
      'TaskAnchorTapUITests.swift: visibleBand',
      'SegmentedSwitchBandUITests.swift: sheetBand',
    ]))
  })

  it('the scan catches a band that ends at the bars (self-check)', () => {
    const old = [
      'func listBand(_ app: XCUIApplication, clearOfTabBar: CGFloat = 8) -> ClosedRange<CGFloat> {',
      '    let nav = app.navigationBars.firstMatch',
      '    let top = nav.exists ? nav.frame.maxY : app.frame.minY',
      '    let bottom = app.tabBars.firstMatch.frame.minY - clearOfTabBar',
      '    return top...max(top + 1, bottom)',
      '}',
      'private func sheetBand(_ app: XCUIApplication, _ bar: XCUIElement) -> ClosedRange<CGFloat> {',
      '    return bar.frame.maxY...(app.frame.maxY - 42)',
      '}',
      'func distanceIntoBand(_ frame: CGRect, _ band: ClosedRange<CGFloat>) -> CGFloat {',
      '    return 0',
      '}',
    ].join('\n')
    expect(pocketBlindBands(old)).toEqual(['listBand', 'sheetBand'])
    const fixed = old
      .replace('return top...max(top + 1, bottom)', 'return clearOfPockets(top...max(top + 1, bottom), scrollPockets(app))')
      .replace('return bar.frame.maxY...(app.frame.maxY - 42)', 'return clearOfPockets(bar.frame.maxY...(app.frame.maxY - 42), scrollPockets(app))')
    expect(pocketBlindBands(fixed)).toEqual([])
  })
})
