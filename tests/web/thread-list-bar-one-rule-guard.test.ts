/**
 * The one rule of a Threads list's bar row (web/src/styles/thread-list-bar.css, thread-sweep.css):
 * its height depends only on its width and on which lines it has, never on the words in a line. The
 * browser walk that draws every wording at every width is
 * tests/e2e/browser/thread-list-bar-one-height.spec.ts; this reads the two sheets and the row's
 * modules, so the parts of the rule that are written down fail here in a second:
 *
 *  - the row is its own query container, and each threshold is written once, as a `min-width` (a row
 *    of a width between two whole pixels is on one side of it, never on neither); between the keys'
 *    threshold and the one line's the decisions key is a line of its own, named, in a grid on the
 *    row's own columns, and the count's part under it has the row's whole width;
 *  - no line of the row wraps: the count's line, the keys, and every line under the count by one
 *    rule on the line's place, whose words are cut on one line and whose keys keep their size;
 *  - the keys' line is never wider than the row and its keys keep their size; in the count's line
 *    the decisions key is the one that gives way, its words cut with an ellipsis;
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

  it('each threshold is written once, as a min-width on the row: the keys\', the one line\'s and the older line\'s', () => {
    const queries = [...(BAR + SWEEP).matchAll(/@container\s+thread-list-bar\s*\(([^)]*)\)/g)].map((m) => m[1]!.replace(/\s+/g, ' ').trim())
    expect(queries).toHaveLength(3)
    for (const q of queries) expect(q).toMatch(/^min-width: \d+px$/)
    expect(new Set(queries).size, 'three thresholds, three widths').toBe(3)
    // No other query reads the row: a rule on its width is one of the three above, and none is a range.
    expect((BAR + SWEEP).match(/@container/g)).toHaveLength(3)
  })

  it('between the keys\' threshold and the one line\'s the decisions key is a line of its own, by its place: the line is a grid on the row\'s own columns there, never a wrapping flex, and the count\'s part under the decisions key has the row\'s whole width', () => {
    const blocks = [...BAR.matchAll(/@container thread-list-bar \(min-width: (\d+)px\) \{\n([\s\S]*?)\n\}/g)].map((m) => ({ at: Number(m[1]), body: m[2]! }))
    const keys = blocks.find((b) => b.body.includes('.thread-list-bar-keys'))!
    const one = blocks.find((b) => b.body.includes('align-self: stretch'))!
    expect(keys.at).toBeLessThan(one.at)
    // The keys' block lays the count's box out as a grid, the row's whole width (no column of its own:
    // every line of the sweep spans the row), on the row's own two columns.
    expect(keys.body).toMatch(/\.thread-sweep > \.thread-sweep-top \{[^}]*display:\s*grid/)
    expect(keys.body).not.toMatch(/\.thread-sweep > \.thread-sweep-top \{[^}]*grid-column/)
    expect(bodyOf(SWEEP, '.thread-sweep > *')).toMatch(/grid-column:\s*1 \/ -1/)
    expect(bodyOf(SWEEP, '.thread-sweep-top')).toMatch(/grid-template-columns:\s*subgrid/)
    // The decisions key, the box's first child, is the first line, in the first column: it ends before
    // the keys. The count's part stands in the first column too, beside the keys, and only after a
    // decisions key does it span the row: it falls on the line under it (no line is named), where
    // nothing stands beside it. 2026-12-23: kept to the first column there, its words were cut in a line half empty.
    expect(keys.body).toMatch(/\.thread-sweep-top > \.thread-sweep-open \{[^}]*grid-column:\s*1;/)
    expect(keys.body).toMatch(/\.thread-sweep-top > \.thread-sweep-count \{[^}]*grid-column:\s*1;[^}]*display:\s*flex/)
    expect(keys.body).toMatch(/\.thread-sweep-top > \.thread-sweep-open \+ \.thread-sweep-count \{\s*grid-column:\s*1 \/ -1;\s*\}/)
    expect(keys.body).not.toMatch(/grid-row:\s*2/)
    // The count's part is the element after the decisions key, and holds the count key (or the words) and the note.
    expect(read('components/org/ThreadSweepBar.tsx')).toMatch(/\{decisionsLine && <span className="thread-sweep-open"[^\n]*\n(?:\s*\{\/\*[\s\S]*?\*\/\}\n)?\s*<span className="thread-sweep-count">/)
    // The one line's block takes it back: one flex line in the first column, as under the keys' threshold, the count's part no box of its own.
    expect(one.body).toMatch(/\.thread-sweep > \.thread-sweep-top \{[^}]*grid-column:\s*1;[^}]*display:\s*flex/)
    expect(one.body).toMatch(/\.thread-sweep-top > \.thread-sweep-count \{\s*display:\s*contents;\s*\}/)
    expect(bodyOf(SWEEP, '.thread-sweep-count')).toMatch(/display:\s*contents/)
    // A phone 390 px wide (358 inside the row) is past the keys' threshold; the side pane (434 inside) past the one line's.
    expect(keys.at).toBeLessThanOrEqual(358)
    expect(one.at).toBeLessThanOrEqual(434)
  })

  it('no line of the row wraps: the count\'s line, the keys, and every line under the count by one rule', () => {
    expect(bodyOf(SWEEP, '.thread-sweep-top')).toMatch(/flex-wrap:\s*nowrap/)
    expect(bodyOf(BAR, '.thread-list-bar-keys')).toMatch(/flex-wrap:\s*nowrap/)
    expect(rulesOf(BAR + SWEEP).filter(([, body]) => /flex-wrap:\s*wrap/.test(body)).map(([sel]) => sel)).toEqual([])
    // A line under the count is a line by its place, not by its name: a new one needs no rule.
    expect(bodyOf(SWEEP, '.thread-sweep > p')).toMatch(/flex-wrap:\s*nowrap/)
    expect(bodyOf(SWEEP, '.thread-sweep > p > .btn')).toMatch(/flex:\s*none/)
  })

  it('what is cut is cut on one line: the note, the words in the count\'s place, the decisions key\'s, the words of every line under it', () => {
    for (const sel of ['.thread-sweep-note', '.thread-sweep-said', '.thread-sweep > p > .thread-sweep-words', '.thread-sweep-top .thread-sweep-open > .btn > .thread-sweep-open-words']) {
      const body = bodyOf(SWEEP, sel)
      expect(body, sel).toMatch(/white-space:\s*nowrap/)
      expect(body, sel).toMatch(/text-overflow:\s*ellipsis/)
      expect(body, sel).toMatch(/min-width:\s*0/)
    }
    // The words behind the check are a block of text: an ellipsis is not drawn for the words of a flex box.
    expect(bodyOf(SWEEP, '.thread-sweep-said')).not.toMatch(/display:/)
  })

  it('the keys\' line is never wider than the row and its keys keep their size; the decisions key gives way, never the count key', () => {
    expect(bodyOf(BAR, '.thread-list-bar')).toMatch(/grid-template-columns:\s*minmax\(0, 1fr\) minmax\(0, auto\)/)
    const keys = bodyOf(BAR, '.thread-list-bar-keys')
    expect(keys).toMatch(/min-width:\s*0/)
    expect(keys).toMatch(/max-width:\s*100%/)
    for (const key of ['.thread-list-bar-keys > .btn', '.thread-list-bar-keys > .wn-seg']) expect(bodyOf(BAR, key), key).toMatch(/flex:\s*none/)
    expect(bodyOf(SWEEP, '.thread-sweep-count > .btn')).toMatch(/flex:\s*none/)
    expect(bodyOf(SWEEP, '.thread-sweep-open')).toMatch(/flex:\s*0 [1-9]\d* auto/)
    expect(bodyOf(SWEEP, '.thread-sweep-top .thread-sweep-open > .btn')).toMatch(/min-width:\s*0/)
  })

  it('a row 442 px wide is one line: the keys\' threshold is its width inside, or less', () => {
    const keys = [...BAR.matchAll(/@container thread-list-bar \(min-width: (\d+)px\) \{([^}]*\}[^}]*)\}/g)].filter((m) => m[2]!.includes('.thread-list-bar-keys')).map((m) => Number(m[1]))
    expect(keys).toHaveLength(1)
    // The row's padding is 4 px a side (the same sheet): 442 px outside is 434 inside.
    expect(bodyOf(BAR, '.thread-list-bar')).toMatch(/padding:\s*4px/)
    expect(keys[0]!).toBeLessThanOrEqual(442 - 8)
  })

  it('the row measures nothing to lay out its keys: its one state is whether it is kept at the list\'s top', () => {
    // A layout picked in script from a measured width comes a frame after the width, by any name: the row grew and shrank under his press.
    const code = read('components/org/ThreadListBar.tsx')
    expect(code.match(/\buse(State|Reducer)\b(?=[<(])/g) ?? []).toEqual(['useState'])
    expect(code).toMatch(/const \[atTop, setAtTop\] = useState\(true\)/)
  })

  it('the row holds no Clear all and keeps no room for one', () => {
    const code = ['components/org/ThreadListBar.tsx', 'components/org/thread-list-bar-model.ts'].map(read).join('\n')
    for (const gone of ['thread-list-clear', 'thread-list-bar-room', 'clearKeyWords', 'keyMayCome', 'focusAfterClear', 'keepFocusAfterClear', 'letGoBy', 'pressLetGo', 'ClearDoor', 'StayListBar', 'useStayClear']) {
      expect(code.includes(gone), `${gone} in the row's modules`).toBe(false)
      expect((BAR + SWEEP).includes(gone), `${gone} in the row's sheets`).toBe(false)
    }
  })

  it('on a phone every line of the row is a finger tall by one rule, and so are the two keys of the older cards\' confirm', () => {
    const tall = rulesOf(BAR).filter(([, body]) => /min-height:\s*44px/.test(body)).map(([sel]) => sel.replace(/\s+/g, ' '))
    expect(tall).toEqual([':is(.app-shell-navigation, .is-phone-layer) .thread-list-bar > .thread-sweep > .thread-sweep-top, :is(.app-shell-navigation, .is-phone-layer) .thread-list-bar > .thread-sweep > p, :is(.app-shell-navigation, .is-phone-layer) .thread-list-bar > .thread-sweep + .thread-list-bar-keys, :is(.app-shell-navigation, .is-phone-layer) .thread-sweep-scope-acts > .btn:where(:not(.btn-icon))'])
  })

  it('the Organize key keeps one width: the room of its wider words, the spinner in the caret\'s place', () => {
    const key = read('components/org/ThreadOrganizeKey.tsx')
    expect(key).toMatch(/className="btn-reserve" data-r1=\{ORGANIZE_BUSY_WORDS\}/)
    expect(key).toMatch(/className="org-organize-mark">\{handle\.busy \? <span className="wn-spinner wn-spinner-sm" \/> : <MenuCaret \/>\}/)
  })

  it('what gives way in the count\'s line is written once, in the keys\' own sheet: the arrow first, then the word of Organize; those rules change a key, never a line', () => {
    const sheet = plain(read('styles/thread-organize.css'))
    const blocks = [...sheet.matchAll(/@container\s+thread-list-bar\s*([^{]*)\{\n([\s\S]*?)\n\}/g)].map((m) => ({ at: m[1]!.trim(), rules: rulesOf(m[2]!) }))
    expect(blocks.map((b) => b.at)).toEqual(['((min-width: 336px) and (max-width: 355.98px)) or ((min-width: 428px) and (max-width: 449.98px))', '(max-width: 335.98px)'])
    // The arrow's second place starts at the one line's threshold, where the decisions key may join the count's line.
    expect(BAR).toMatch(/@container thread-list-bar \(min-width: 428px\) \{\n[^}]*align-self: stretch/)
    expect(blocks[0]!.rules.map(([sel]) => sel)).toEqual(['.thread-sweep-count > .btn > .thread-sweep-go'])
    expect(blocks[1]!.rules).toHaveLength(2)
    for (const [sel] of blocks[1]!.rules) expect(sel, 'a rule under the word\'s threshold names the key\'s word or its icon').toMatch(/\.org-organize-key > \.(btn-reserve|org-organize-icon)$/)
    // The word is hidden from the eye only (the key's name is still its word), and the count key keeps its name with no arrow.
    expect(read('components/org/ThreadOrganizeKey.tsx')).toMatch(/className="org-organize-icon">\{ICON_SPARKLE\}/)
    expect(sheet).toMatch(/\.org-organize-icon \{[^}]*display: none/)
    expect(blocks[1]!.rules[0]![1]).not.toMatch(/display:\s*none|visibility/)
    expect(read('components/org/ThreadSweepBar.tsx')).toMatch(/aria-label=\{countKeyName\(words\.key\)\}/)
  })

  it('the sweep\'s box draws nothing, at every width: one rule, no state', () => {
    const boxes = rulesOf(BAR + SWEEP).filter(([sel]) => sel.split(',').some((s) => /\.thread-sweep$/.test(s.trim())))
    expect(boxes.map(([sel]) => sel)).toEqual(['.thread-sweep'])
    expect(boxes[0]![1]).toMatch(/display:\s*contents/)
  })

  it('what the rule replaced stays gone: the measured fit and Clear all\'s unseen room', () => {
    expect(existsSync(join(WEB, 'components/org/useBarFit.ts'))).toBe(false)
    const code = ['components/org/ThreadListBar.tsx', 'components/org/ThreadSweepBar.tsx', 'components/org/ThreadOrganizeKey.tsx', 'components/org/thread-list-bar-model.ts'].map(read).join('\n')
    for (const gone of ['data-fit', 'data-clear-room', 'BarKeysTight', 'barFit', 'clearKeyRoom', 'btn-tight', 'data-narrow']) {
      expect(code.includes(gone), `${gone} in the row's modules`).toBe(false)
      expect((BAR + SWEEP).includes(gone), `${gone} in the row's sheets`).toBe(false)
    }
  })
})
