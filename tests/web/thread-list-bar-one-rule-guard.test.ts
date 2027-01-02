/**
 * The one rule of a Threads list's bar row (web/src/styles/thread-list-bar.css, thread-sweep.css):
 * its height depends only on its width and on which lines it has, never on the words in a line. The
 * browser walk that draws every wording at every width is
 * tests/e2e/browser/thread-list-bar-one-height.spec.ts; this reads the two sheets and the row's
 * modules, so the parts of the rule that are written down fail here in a second:
 *
 *  - the row is its own query container, and each threshold is written once, as a `min-width` (a row
 *    of a width between two whole pixels is on one side of it, never on neither); from the keys'
 *    threshold up the count's line and the keys are one line, at every width;
 *  - no line of the row wraps: the count's line, the keys, and every line under the count by one
 *    rule on the line's place, whose words are cut on one line and whose keys keep their size;
 *  - the keys' line is never wider than the row, and its keys and the count key keep their size;
 *  - the row holds no Clear all and keeps no room for one;
 *  - on a phone every line of the row is a finger tall by one rule, not line by line (the two keys
 *    of the older cards' confirm with them);
 *  - the sweep's box draws nothing at every width (one value, no state that turns it on and off);
 *  - what the rule replaced stays gone: the measured fit and the unseen room for Clear all.
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const WEB = join(__dirname, '../../web/src')
const read = (rel: string): string => readFileSync(join(WEB, rel), 'utf8')
const plain = (css: string): string => css.replace(/\/\*[\s\S]*?\*\//g, '')
const BAR = plain(read('styles/thread-list-bar.css'))
const SWEEP = plain(read('styles/thread-sweep.css'))
/** Every rule of a sheet as [selector, body] (an at-rule's inner rules are found by the same walk). */
const rulesOf = (css: string): Array<[string, string]> => [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => [m[1]!.trim(), m[2]!])
const bodyOf = (css: string, selector: string): string => rulesOf(css).filter(([sel]) => sel.split(',').map((s) => s.trim()).includes(selector)).map(([, body]) => body).join(' ')

describe('the bar row of a Threads list: its height depends on its width and its lines alone', () => {
  it('the row is its own query container', () => {
    expect(bodyOf(BAR, '.thread-list-bar')).toMatch(/container:\s*thread-list-bar\s*\/\s*inline-size/)
  })

  it('each threshold is written once, as a min-width on the row: the keys\' and the older line\'s', () => {
    const queries = [...(BAR + SWEEP).matchAll(/@container\s+thread-list-bar\s*\(([^)]*)\)/g)].map((m) => m[1]!.replace(/\s+/g, ' ').trim())
    expect(queries).toHaveLength(2)
    for (const q of queries) expect(q).toMatch(/^min-width: \d+px$/)
    expect(new Set(queries).size, 'two thresholds, two widths').toBe(2)
    // No other query reads the row: a rule on its width is one of the two above, and none is a range.
    expect((BAR + SWEEP).match(/@container/g)).toHaveLength(2)
  })

  it('from the keys\' threshold up the count and the keys are one line: one number has no second key to put on a line of its own', () => {
    const blocks = [...BAR.matchAll(/@container thread-list-bar \(min-width: (\d+)px\) \{\n([\s\S]*?)\n\}/g)].map((m) => ({ at: Number(m[1]), body: m[2]! }))
    const keys = blocks.find((b) => b.body.includes('.thread-list-bar-keys'))!
    expect(keys.body).toMatch(/\.thread-sweep > \.thread-sweep-top \{[^}]*grid-column:\s*1;/)
    expect(keys.body).toMatch(/\.thread-list-bar-keys \{[^}]*grid-column:\s*2; grid-row:\s*1/)
    expect((BAR + SWEEP).match(/subgrid|thread-sweep-open|thread-sweep-count/g)).toBeNull()
    // One key at the head of the line, or the words in its place: no second number beside it (2026-12-24).
    expect(read('components/org/ThreadSweepBar.tsx').match(/data-testid="thread-sweep-(key|said|decisions)"/g)).toEqual(['data-testid="thread-sweep-key"', 'data-testid="thread-sweep-said"'])
    // A phone 390 px wide (358 inside the row) is past the keys' threshold.
    expect(keys.at).toBeLessThanOrEqual(358)
  })

  it('no line of the row wraps: the count\'s line, the keys, and every line under the count by one rule', () => {
    expect(bodyOf(SWEEP, '.thread-sweep-top')).toMatch(/flex-wrap:\s*nowrap/)
    expect(bodyOf(BAR, '.thread-list-bar-keys')).toMatch(/flex-wrap:\s*nowrap/)
    expect(rulesOf(BAR + SWEEP).filter(([, body]) => /flex-wrap:\s*wrap/.test(body)).map(([sel]) => sel)).toEqual([])
    // A line under the count is a line by its place, not by its name: a new one needs no rule.
    expect(bodyOf(SWEEP, '.thread-sweep > p')).toMatch(/flex-wrap:\s*nowrap/)
    expect(bodyOf(SWEEP, '.thread-sweep > p > .btn')).toMatch(/flex:\s*none/)
  })

  it('what is cut is cut on one line: the note, the words in the count\'s place, the words of every line under it', () => {
    for (const sel of ['.thread-sweep-note', '.thread-sweep-said', '.thread-sweep > p > .thread-sweep-words']) {
      const body = bodyOf(SWEEP, sel)
      expect(body, sel).toMatch(/white-space:\s*nowrap/)
      expect(body, sel).toMatch(/text-overflow:\s*ellipsis/)
      expect(body, sel).toMatch(/min-width:\s*0/)
    }
    // The words behind the check are a block of text: an ellipsis is not drawn for the words of a flex box.
    expect(bodyOf(SWEEP, '.thread-sweep-said')).not.toMatch(/display:/)
  })

  it('the keys\' line is never wider than the row and its keys keep their size, the count key too', () => {
    expect(bodyOf(BAR, '.thread-list-bar')).toMatch(/grid-template-columns:\s*minmax\(0, 1fr\) minmax\(0, auto\)/)
    const keys = bodyOf(BAR, '.thread-list-bar-keys')
    expect(keys).toMatch(/min-width:\s*0/)
    expect(keys).toMatch(/max-width:\s*100%/)
    for (const key of ['.thread-list-bar-keys > .btn', '.thread-list-bar-keys > .wn-seg']) expect(bodyOf(BAR, key), key).toMatch(/flex:\s*none/)
    expect(bodyOf(SWEEP, '.thread-sweep-top > .btn')).toMatch(/flex:\s*none/)
  })

  it('a row 442 px wide is one line: the keys\' threshold is its width inside, or less', () => {
    const keys = [...BAR.matchAll(/@container thread-list-bar \(min-width: (\d+)px\) \{([^}]*\}[^}]*)\}/g)].filter((m) => m[2]!.includes('.thread-list-bar-keys')).map((m) => Number(m[1]))
    expect(keys).toHaveLength(1)
    // The row's padding is 4 px a side (the same sheet): 442 px outside is 434 inside.
    expect(bodyOf(BAR, '.thread-list-bar')).toMatch(/padding:\s*4px/)
    expect(keys[0]!).toBeLessThanOrEqual(442 - 8)
  })

  it('the row measures nothing to lay out its keys: its one state is which of its lines are kept at the list\'s top', () => {
    // A layout picked in script from a measured width comes a frame after the width, by any name: the row grew and shrank under his press.
    const code = read('components/org/ThreadListBar.tsx')
    expect(code.match(/\buse(State|HeldState|Reducer)\b(?=[<(])/g) ?? []).toEqual(['useHeldState'])
    expect(code).toMatch(/const \[stands, , setStands\] = useHeldState<Stands>\(WHOLE, keepEqual\)/)
    // That state moves no line in the row: its rules say where a line sticks and what covers the ones that go, never a size, a column or a wrap.
    const tucked = rulesOf(BAR).filter(([sel]) => sel.includes('[data-tucks]'))
    expect(tucked.length).toBeGreaterThan(3)
    const laid = tucked.filter(([sel, body]) => !sel.endsWith('::before') && /(?:^|[;\s])(?:display|grid[\w-]*|flex[\w-]*|(?:min-|max-)?(?:width|height)|margin[\w-]*|padding[\w-]*|(?:row-|column-)?gap|order|visibility)\s*:/.test(body)).map(([sel]) => sel)
    expect(laid).toEqual([])
  })

  it('the row holds no Hide all and keeps no room for one', () => {
    const code = ['components/org/ThreadListBar.tsx', 'components/org/thread-list-bar-model.ts'].map(read).join('\n')
    for (const gone of ['thread-list-clear', 'thread-list-bar-room', 'clearKeyWords', 'keyMayCome', 'focusAfterClear', 'keepFocusAfterClear', 'letGoBy', 'pressLetGo', 'ClearDoor', 'StayListBar', 'useStayClear']) {
      expect(code.includes(gone), `${gone} in the row's modules`).toBe(false)
      expect((BAR + SWEEP).includes(gone), `${gone} in the row's sheets`).toBe(false)
    }
    // The bar over the lighter cards measures what gives way in its line (never the row's height); the older bar has no part of it.
    expect(code.includes('light-bar-gives') || code.includes('data-gives') || (BAR + SWEEP).includes('data-gives')).toBe(false)
  })

  it('on a phone every line of the row is a finger tall by one rule, and so are the two keys of the older cards\' confirm', () => {
    const tall = rulesOf(BAR).filter(([, body]) => /min-height:\s*44px/.test(body)).map(([sel]) => sel.replace(/\s+/g, ' '))
    expect(tall).toEqual([':is(.app-shell-navigation, .is-phone-layer) .thread-list-bar > .thread-sweep > .thread-sweep-top, :is(.app-shell-navigation, .is-phone-layer) .thread-list-bar > .thread-sweep > p, :is(.app-shell-navigation, .is-phone-layer) .thread-list-bar > .thread-sweep ~ .thread-list-bar-keys, :is(.app-shell-navigation, .is-phone-layer) .thread-sweep-scope-acts > .btn:where(:not(.btn-icon))'])
  })

  it('the Organize key keeps one width: the room of its wider words, the spinner in the caret\'s place', () => {
    const key = read('components/org/ThreadOrganizeKey.tsx')
    expect(key).toMatch(/className="btn-reserve" data-r1=\{ORGANIZE_BUSY_WORDS\}/)
    expect(key).toMatch(/className="org-organize-mark">\{handle\.busy \? <span className="wn-spinner wn-spinner-sm" \/> : <MenuCaret \/>\}/)
  })

  it('what gives way in the count\'s line is written once, in the keys\' own sheet: the arrow first, then the word of Organize; those rules change a key, never a line', () => {
    const sheet = plain(read('styles/thread-organize.css'))
    const blocks = [...sheet.matchAll(/@container\s+thread-list-bar\s*([^{]*)\{\n([\s\S]*?)\n\}/g)].map((m) => ({ at: m[1]!.trim(), rules: rulesOf(m[2]!) }))
    expect(blocks.map((b) => b.at)).toEqual(['(min-width: 336px) and (max-width: 355.98px)', '(max-width: 335.98px)'])
    expect(blocks[0]!.rules.map(([sel]) => sel)).toEqual(['.thread-sweep-top > .btn > .thread-sweep-go'])
    expect(blocks[1]!.rules).toHaveLength(2)
    for (const [sel] of blocks[1]!.rules) expect(sel, 'a rule under the word\'s threshold names the key\'s word or its icon').toMatch(/\.org-organize-key > \.(btn-reserve|org-organize-icon)$/)
    // The word is hidden from the eye only (the key's name is still its word), and the count key keeps its name with no arrow.
    expect(read('components/org/ThreadOrganizeKey.tsx')).toMatch(/className="org-organize-icon">\{ICON_SPARKLE\}/)
    expect(sheet).toMatch(/\.org-organize-icon \{[^}]*display: none/)
    expect(blocks[1]!.rules[0]![1]).not.toMatch(/display:\s*none|visibility/)
    expect(read('components/org/ThreadSweepBar.tsx')).toMatch(/aria-label=\{countKeyName\(words\.key, sweep\.talks\)\}/)
  })

  it('the sweep\'s box draws nothing, at every width: one rule, no state', () => {
    const boxes = rulesOf(BAR + SWEEP).filter(([sel]) => sel.split(',').some((s) => /\.thread-sweep$/.test(s.trim())))
    expect(boxes.map(([sel]) => sel)).toEqual(['.thread-sweep'])
    expect(boxes[0]![1]).toMatch(/display:\s*contents/)
  })

  it('what the rule replaced stays gone: the measured fit and Hide all\'s unseen room', () => {
    expect(existsSync(join(WEB, 'components/org/useBarFit.ts'))).toBe(false)
    const code = ['components/org/ThreadListBar.tsx', 'components/org/ThreadSweepBar.tsx', 'components/org/ThreadOrganizeKey.tsx', 'components/org/thread-list-bar-model.ts'].map(read).join('\n')
    for (const gone of ['data-fit', 'data-clear-room', 'BarKeysTight', 'barFit', 'clearKeyRoom', 'btn-tight', 'data-narrow']) {
      expect(code.includes(gone), `${gone} in the row's modules`).toBe(false)
      expect((BAR + SWEEP).includes(gone), `${gone} in the row's sheets`).toBe(false)
    }
  })
})
