/**
 * The one rule of a Threads list's bar row (web/src/styles/thread-list-bar.css, thread-sweep.css):
 * its height depends only on its width and on which lines it has, never on the words in a line. The
 * browser walk that draws every wording at every width is
 * tests/e2e/browser/thread-list-bar-one-height.spec.ts; this reads the two sheets and the row's
 * modules, so the parts of the rule that are written down fail here in a second:
 *
 *  - the row is no query container (a size container inside a scroller loses the scroller's place
 *    in WebKit across a hidden ancestor: tests/web/scroller-size-container.test.ts); its layout
 *    follows one mark, `data-narrow`, and each threshold is written once, in the row's model;
 *  - no line of the row wraps: the count's line, the keys, and every line under the count by one
 *    rule on the line's place, whose words are cut on one line and whose keys keep their size;
 *  - the keys' line gives way down to nothing and only Clear all's words are cut;
 *  - on a phone every line of the row is a finger tall by one rule, not line by line;
 *  - the sweep's box draws nothing at every width (one value, no state that turns it on and off);
 *  - what the rule replaced stays gone: the measured fit and the unseen room for Clear all.
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { BAR_KEYS_BESIDE_PX, BAR_OLDER_BESIDE_PX, barNarrow } from '../../web/src/components/org/thread-list-bar-model'

const WEB = join(__dirname, '../../web/src')
const read = (rel: string): string => readFileSync(join(WEB, rel), 'utf8')
const plain = (css: string): string => css.replace(/\/\*[\s\S]*?\*\//g, '')
const BAR = plain(read('styles/thread-list-bar.css'))
const SWEEP = plain(read('styles/thread-sweep.css'))
const MODEL = read('components/org/thread-list-bar-model.ts')
const ROW_CODE = read('components/org/ThreadListBar.tsx')
/** Every rule of a sheet as [selector, body] (an at-rule's inner rules are found by the same walk). */
const rulesOf = (css: string): Array<[string, string]> => [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => [m[1]!.trim(), m[2]!])
const bodyOf = (css: string, selector: string): string => rulesOf(css).filter(([sel]) => sel.split(',').map((s) => s.trim()).includes(selector)).map(([, body]) => body).join(' ')

describe('the bar row of a Threads list: its height depends on its width and its lines alone', () => {
  it('the row is no query container: one mark of its width lays it out', () => {
    expect((BAR + SWEEP).match(/@container|container(-type|-name)?\s*:/g), 'a size container inside the list\'s scroller').toBeNull()
    // Every rule that reads the row's width reads the one mark, as a word of it.
    const marks = [...(BAR + SWEEP).matchAll(/\[data-narrow[^\]]*\]/g)].map((m) => m[0])
    expect(marks.length).toBeGreaterThan(0)
    expect([...new Set(marks)].sort()).toEqual(["[data-narrow~='keys']", "[data-narrow~='older']"])
    expect(MODEL).toMatch(/export const BAR_NARROW = 'data-narrow'/)
  })

  it('each threshold is written once, in the row\'s model: the keys\' and the older line\'s', () => {
    const px = (name: string): number[] => [...MODEL.matchAll(new RegExp(`export const ${name} = (\\d+);`, 'g'))].map((m) => Number(m[1]))
    expect(px('BAR_KEYS_BESIDE_PX')).toHaveLength(1)
    expect(px('BAR_OLDER_BESIDE_PX')).toHaveLength(1)
    expect(px('BAR_OLDER_BESIDE_PX')[0]!, 'a row too narrow for the older line is too narrow for the keys').toBeLessThan(px('BAR_KEYS_BESIDE_PX')[0]!)
    // No sheet and no other module of the row repeats a width: the mark is all they read.
    for (const n of [px('BAR_KEYS_BESIDE_PX')[0]!, px('BAR_OLDER_BESIDE_PX')[0]!]) {
      expect((BAR + SWEEP).includes(`${n}px`), `${n}px in the row's sheets`).toBe(false)
      expect(ROW_CODE.includes(String(n)), `${n} in the row's component`).toBe(false)
    }
  })

  it('the mark follows the thresholds, to the fraction of a pixel', () => {
    expect(barNarrow(BAR_KEYS_BESIDE_PX)).toBeNull()
    expect(barNarrow(BAR_KEYS_BESIDE_PX - 0.01)).toBe('keys')
    expect(barNarrow(BAR_OLDER_BESIDE_PX)).toBe('keys')
    expect(barNarrow(BAR_OLDER_BESIDE_PX - 0.01)).toBe('keys older')
    expect(barNarrow(1)).toBe('keys older')
    expect(barNarrow(4000)).toBeNull()
  })

  it('no line of the row wraps: the count\'s line, the keys, and every line under the count by one rule', () => {
    expect(bodyOf(SWEEP, '.thread-sweep-top')).toMatch(/flex-wrap:\s*nowrap/)
    expect(bodyOf(BAR, '.thread-list-bar-keys')).toMatch(/flex-wrap:\s*nowrap/)
    expect(rulesOf(BAR + SWEEP).filter(([, body]) => /flex-wrap:\s*wrap/.test(body)).map(([sel]) => sel)).toEqual([])
    // A line under the count is a line by its place, not by its name: a new one needs no rule.
    expect(bodyOf(SWEEP, '.thread-sweep > p')).toMatch(/flex-wrap:\s*nowrap/)
    expect(bodyOf(SWEEP, '.thread-sweep > p > button')).toMatch(/flex:\s*none/)
  })

  it('what is cut is cut on one line: the note, the words in the count\'s place, the words of every line under it, Clear all\'s', () => {
    for (const sel of ['.thread-sweep-note', '.thread-sweep-said', '.thread-sweep > p > span']) {
      const body = bodyOf(SWEEP, sel)
      expect(body, sel).toMatch(/white-space:\s*nowrap/)
      expect(body, sel).toMatch(/text-overflow:\s*ellipsis/)
      expect(body, sel).toMatch(/min-width:\s*0/)
    }
    // The words behind the check are a block of text: an ellipsis is not drawn for the words of a flex box.
    expect(bodyOf(SWEEP, '.thread-sweep-said')).not.toMatch(/display:/)
    expect(bodyOf(BAR, '.thread-list-clear > span')).toMatch(/text-overflow:\s*ellipsis/)
  })

  it('the keys\' line is never wider than the row: only Clear all gives way', () => {
    expect(bodyOf(BAR, '.thread-list-bar')).toMatch(/grid-template-columns:\s*minmax\(0, 1fr\) minmax\(0, auto\)/)
    const keys = bodyOf(BAR, '.thread-list-bar-keys')
    expect(keys).toMatch(/min-width:\s*0/)
    expect(keys).toMatch(/max-width:\s*100%/)
    expect(bodyOf(BAR, '.thread-list-bar-keys > *')).toMatch(/flex:\s*none/)
    expect(bodyOf(BAR, '.thread-list-bar-keys > .thread-list-clear')).toMatch(/flex:\s*0 1 auto/)
  })

  it('on a phone every line of the row is a finger tall by one rule', () => {
    const tall = rulesOf(BAR).filter(([, body]) => /min-height:\s*44px/.test(body)).map(([sel]) => sel.replace(/\s+/g, ' '))
    expect(tall).toEqual([':is(.app-shell-navigation, .is-phone-layer) .thread-list-bar > .thread-sweep > *, :is(.app-shell-navigation, .is-phone-layer) .thread-list-bar > .thread-sweep + .thread-list-bar-keys'])
  })

  it('the Organize key keeps one width: the room of its wider words, the spinner in the caret\'s place', () => {
    const key = read('components/org/ThreadOrganizeKey.tsx')
    expect(key).toMatch(/className="btn-reserve" data-r1=\{ORGANIZE_BUSY_WORDS\}/)
    expect(key).toMatch(/className="org-organize-mark">\{handle\.busy \? <span className="wn-spinner wn-spinner-sm" \/> : <MenuCaret \/>\}/)
  })

  it('the sweep\'s box draws nothing, at every width: one rule, no state', () => {
    const boxes = rulesOf(BAR + SWEEP).filter(([sel]) => sel.split(',').some((s) => /\.thread-sweep$/.test(s.trim())))
    expect(boxes.map(([sel]) => sel)).toEqual(['.thread-sweep'])
    expect(boxes[0]![1]).toMatch(/display:\s*contents/)
  })

  it('what the rule replaced stays gone: the measured fit and Clear all\'s unseen room', () => {
    expect(existsSync(join(WEB, 'components/org/useBarFit.ts'))).toBe(false)
    const code = ['components/org/ThreadListBar.tsx', 'components/org/ThreadSweepBar.tsx', 'components/org/ThreadOrganizeKey.tsx', 'components/org/thread-list-bar-model.ts'].map(read).join('\n')
    for (const gone of ['data-fit', 'data-clear-room', 'BarKeysTight', 'barFit', 'clearKeyRoom', 'btn-tight', 'getComputedStyle(el).width', 'scrollWidth']) {
      expect(code.includes(gone), `${gone} in the row's modules`).toBe(false)
      expect((BAR + SWEEP).includes(gone), `${gone} in the row's sheets`).toBe(false)
    }
  })
})
