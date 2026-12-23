/**
 * What only a key could do has a twin to tap on a touch screen (standard.md: "What only a key
 * could do there gets a twin to tap").
 *
 * 2026-12-23, the UI audit at 393 px on a touch screen: the mention palette (type "@" in a
 * composer) closed by Esc and went up a folder by the left arrow. A finger had neither, and a tap
 * beside the palette did not close it. A folder row's Select showed on hover, or on the row the
 * arrows were on. The file popup beside it had a toolbar with a key up and a close key.
 *
 * The rule (overlay-family.css): a control marked `wn-touch-only` is drawn under `pointer: coarse`
 * alone, so a fine pointer keeps the look it had. This fails when
 *  - a menu's foot says a key closes it (a KeyHints pair whose word is `close`) and its file draws
 *    no close key, unless the file is listed below with the way a finger closes it;
 *  - a menu's foot says a key goes up a folder (`parent`) and its file draws no key or row up;
 *  - the mention palette's twins lose the mark (they would show beside the keys), or a Select key
 *    of the two mention menus shows on hover alone again.
 *
 * What it cannot see: a key that acts with no hint in a foot, a foot that is no KeyHints or says
 * it in another word ("dismiss"), a file whose close icon belongs to something else, and whether
 * the twin is reachable (the browser test in tests/e2e/browser/phone-portal-layers.spec.ts taps
 * them).
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { scanCss, walk } from './css-scan'

const WEB = path.resolve(__dirname, '../../web/src')
const rel = (file: string) => path.relative(WEB, file).split(path.sep).join('/')
const read = (name: string) => fs.readFileSync(path.join(WEB, name), 'utf-8')

/** A menu whose foot names a closing key and that a finger closes another way. */
const CLOSES_ANOTHER_WAY: Record<string, string> = {
  'components/notes/CommandPalette.tsx': 'a centred dialog: a tap on its scrim closes it',
}

/** Files that hand KeyHints a pair with this word (the last word of a pair, a condition's too). */
const footsThatSay = (word: string) => walk(WEB, ['.tsx'])
  .filter((file) => {
    const src = fs.readFileSync(file, 'utf-8')
    return src.includes('<KeyHints') && new RegExp(`'${word}'\\s*\\]`).test(src)
  })
  .map(rel)
  .sort()

const COARSE = /^@media \(pointer:\s*coarse\)$/
const FINE = /^@media not all and \(pointer:\s*coarse\)$/

describe('what only a key could do has a twin to tap', () => {
  it('the family rule draws the mark on a touch screen alone', () => {
    const decls = scanCss('styles/overlay-family.css', read('styles/overlay-family.css'))
    const gone = decls.filter((d) => d.prop === 'display' && /^none\s*!important$/.test(d.value) && d.atRules.some((a) => FINE.test(a)))
    expect(gone.flatMap((d) => d.selectors)).toEqual(['html .wn-touch-only'])
  })

  it('a menu whose foot says a key closes it draws a close key', () => {
    const feet = footsThatSay('close')
    expect(feet.length, 'the scan still finds the feet it is here for').toBeGreaterThan(2)
    const off = feet.filter((file) => !CLOSES_ANOTHER_WAY[file] && !/\{ICON_CLOSE\}/.test(read(file)))
    expect(off, 'give the menu a close key (wn-touch-only when a fine pointer must not see it), or list how a finger closes it').toEqual([])
    expect(Object.keys(CLOSES_ANOTHER_WAY).filter((file) => !feet.includes(file)), 'its foot names no closing key now: drop it from the list').toEqual([])
  })

  it('a menu whose foot says a key goes up a folder draws a way up', () => {
    const feet = footsThatSay('parent')
    expect(feet.length, 'the scan still finds the feet it is here for').toBeGreaterThan(1)
    expect(feet.filter((file) => !/\{ICON_ARROW_UP\}/.test(read(file))), 'give the menu a key or a row that goes up a folder').toEqual([])
  })

  it('the mention palette\'s twins are for a touch screen alone', () => {
    const src = read('components/chat/MentionPalette.tsx')
    expect(src).toMatch(/className="btn btn-icon btn-sm mention-close wn-touch-only"/)
    expect(src).toMatch(/className="btn btn-icon btn-sm mention-up wn-touch-only"/)
    // With no tabs the head holds the close key alone: it goes with it.
    expect(src).toMatch(/mention-head\$\{tabs\.length > 1 \? '' : ' wn-touch-only'\}/)
  })

  it('a Select key that showed on hover shows on every row of a touch screen', () => {
    const decls = scanCss('styles/globals.css', read('styles/globals.css'))
    const onTouch = (selector: string, prop: string, value: string) => decls.filter((d) =>
      d.prop === prop && d.value === value && d.selectors.includes(selector) && d.atRules.some((a) => COARSE.test(a))).length
    expect(onTouch('.mention-row .mention-pick-btn', 'display', 'inline-flex'), 'the mention palette\'s folder rows').toBe(1)
    expect(onTouch('.file-mention-item .fmp-pick', 'opacity', '1'), 'the file popup\'s rows').toBe(1)
    // One key in both menus: the family's small key, which takes a finger on a phone by itself.
    expect(read('components/chat/FileMentionPopup.tsx').match(/className="btn btn-sm btn-dense fmp-pick"/g)?.length).toBe(2)
    expect(read('components/chat/MentionPalette.tsx')).toContain('className="btn btn-sm mention-pick-btn"')
  })
})
