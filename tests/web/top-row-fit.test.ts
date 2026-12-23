/**
 * The one-row top of a chat fits any column the app can draw (web/src/components/org/top-row-fit.ts).
 * Home's columns have no floor once the row cannot hold every column at 280 px (globals.css "Floors":
 * past it they split what is left evenly), so a 1180 px window with the Ask Walnut slot and three chats
 * drew 187 px columns, and the row ran 66 px past its column with Show all out of sight (2026-12-15).
 * The rule: the title's words give way first (never under a floor of about six letters), then the
 * decision key's words, then the counts, then the title's words, then the pager's "1 / N" (its two
 * arrows stay, so he pages back as well as on), then the decision key, then the title; Show all and
 * both arrows always stay; nothing runs past, and a row at a level's edge stands at one level.
 * The browser case is tests/e2e/browser/top-thread-fit.spec.ts.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { ROW_LEVELS, TITLE_WORDS_FLOOR, rowLevel, rowNeed, type RowParts } from '../../web/src/components/org/top-row-fit'

const ROOT = path.join(__dirname, '../..')
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8')

/** The row's parts about as Chromium draws them at the desk's 12 px (a long title, "3 more"). */
const PLAIN: RowParts = { pad: 12, gap: 8, pager: 87, pagerShort: 59, chrome: 35, words: 330, counts: 36, key: 0, keyShort: 0, whole: 44 }
/** The same with a decision key ("Decision on 3 / 4"). */
const KEYED: RowParts = { ...PLAIN, key: 122, keyShort: 27 }
/** The widths to hold: the old floor (280), a 1440 window's four columns (252), 1180's (187), and narrower. */
const WIDTHS = [160, 187, 220, 252, 280, 320, 421, 640]
const at = (name: (typeof ROW_LEVELS)[number]) => ROW_LEVELS.indexOf(name)

describe('the row fits its column at every width', () => {
  for (const [label, parts] of [['plain', PLAIN], ['with a decision key', KEYED]] as const) {
    it(`${label}: nothing runs past the row, and Show all and a pager key stay`, () => {
      for (const width of WIDTHS) {
        const level = rowLevel(parts, width)
        expect(rowNeed(parts, level), `${label} at ${width}: ${ROW_LEVELS[level]}`).toBeLessThanOrEqual(width)
      }
    })

    it(`${label}: a narrower row never shows more than a wider one`, () => {
      const levels = WIDTHS.map((w) => rowLevel(parts, w))
      for (let i = 1; i < levels.length; i++) expect(levels[i]!).toBeLessThanOrEqual(levels[i - 1]!)
      // Each level needs no more than the one before it.
      for (let l = 1; l < ROW_LEVELS.length; l++) expect(rowNeed(parts, l)).toBeLessThanOrEqual(rowNeed(parts, l - 1))
    })
  }

  it('the old least (280 px) keeps a readable part of the title, never two letters', () => {
    for (const parts of [PLAIN, KEYED]) {
      const level = rowLevel(parts, 280)
      expect(level).toBeLessThan(at('no-words'))
      // What is left for the words past the others' need is at least the floor.
      expect(280 - rowNeed(parts, level) + Math.min(parts.words, TITLE_WORDS_FLOOR)).toBeGreaterThanOrEqual(TITLE_WORDS_FLOOR)
    }
  })

  it('a 1180 px window\'s 187 px column drops the pager\'s "1 / N", both arrows and the title still there', () => {
    expect(ROW_LEVELS[rowLevel(PLAIN, 187)]).toBe('no-pos')
    expect(rowLevel(KEYED, 187)).toBeLessThan(at('no-title'))
  })

  it('a row a pixel either side of each level\'s edge stands at one level that fits, never past it', () => {
    for (const parts of [PLAIN, KEYED]) {
      for (let l = 0; l < ROW_LEVELS.length; l++) {
        const edge = rowNeed(parts, l)
        const [over, on, under] = [edge + 1, edge, edge - 1].map((w) => rowLevel(parts, w))
        // The level at the edge is that level or one that shows more; a pixel less never shows more.
        expect(on).toBeLessThanOrEqual(l)
        expect(over).toBeLessThanOrEqual(on)
        expect(under).toBeGreaterThanOrEqual(on)
        for (const [w, lv] of [[edge + 1, over], [edge, on], [edge - 1, under]] as const) {
          if (lv < ROW_LEVELS.length - 1) expect(rowNeed(parts, lv), `${w} px`).toBeLessThanOrEqual(w + 0.5)
        }
      }
    }
  })

  it('both arrows stay at every level: the pager loses only its "1 / N"', () => {
    for (let l = 0; l < ROW_LEVELS.length; l++) {
      const without = rowNeed({ ...PLAIN, pager: 0, pagerShort: 0 }, l)
      expect(rowNeed(PLAIN, l) - without).toBe(l >= at('no-pos') ? PLAIN.pagerShort : PLAIN.pager)
    }
  })

  it('a wide row shows every part whole, the count beside the title', () => {
    expect(ROW_LEVELS[rowLevel(PLAIN, 421)]).toBe('full')
    expect(ROW_LEVELS[rowLevel(KEYED, 640)]).toBe('full')
  })

  it('the count goes before the title\'s words; the decision key\'s words before the count', () => {
    // A width where only one more thing must go: the order of the levels says which.
    expect(ROW_LEVELS.slice(0, 4)).toEqual(['full', 'key-short', 'no-count', 'no-words'])
    const keyGone = rowNeed(KEYED, at('key-short'))
    expect(ROW_LEVELS[rowLevel(KEYED, keyGone)]).toBe('key-short')
  })
})

describe('the row and its CSS say the same levels (source guard)', () => {
  const css = read('web/src/styles/top-thread-row.css')
  const row = read('web/src/components/org/TopThreadRow.tsx')
  /** The levels a rule hiding `part` names. */
  const hidingLevels = (part: string): string[] => {
    const rule = css.split('\n').find((l) => l.includes(part) && l.startsWith('.top-thread-row') && l.includes('data-fit'))
    expect(rule, part).toBeDefined()
    return [...rule!.matchAll(/data-fit="([a-z-]+)"/g)].map((m) => m[1]!)
  }

  it('each part is hidden from the level that drops it on, and shown in the measure', () => {
    const from = (name: string) => ROW_LEVELS.slice(ROW_LEVELS.indexOf(name as never))
    expect(hidingLevels('> .top-row-counts')).toEqual(from('no-count'))
    expect(hidingLevels('.top-row-title-words')).toEqual(from('no-words'))
    expect(hidingLevels('> .top-row-pager > .top-thread-pos')).toEqual(from('no-pos'))
    expect(hidingLevels('> .top-row-key:not(.top-row-whole)')).toEqual(from('no-key'))
    expect(hidingLevels('> .top-row-title ')).toEqual(from('no-title'))
    expect(hidingLevels('.top-thread-elsewhere-words')).toEqual(['measure', 'full'])
    expect(css).toMatch(/\.top-thread-row\[data-fit="measure"\] > \* \{ flex: none; \}/)
  })

  it('Show all is never hidden, and nothing in the row shrinks but the title', () => {
    for (const m of css.matchAll(/([^{}]+)\{([^}]*display: none[^}]*)\}/g)) {
      for (const sel of m[1]!.split(',')) expect(sel.trim(), 'a rule hides Show all').not.toMatch(/\.top-row-whole$/)
    }
    expect(css).toMatch(/\.wn-disclosure\.top-row-title \{[^}]*flex: 0 1 auto;[^}]*min-width: 0/)
    for (const part of ['.top-row-counts', '.top-row-key']) expect(css).toMatch(new RegExp(`\\${part} \\{[^}]*flex: none`))
    expect(css).toMatch(/\.top-row-pager \{[^}]*flex: none/)
    // No rule hides the pager or an arrow: he pages back as well as on at every width.
    for (const m of css.matchAll(/([^{}]+)\{([^}]*display: none[^}]*)\}/g)) {
      for (const sel of m[1]!.split(',')) expect(sel.trim()).not.toMatch(/top-thread-step|top-thread-prev|top-thread-next|> \.top-row-pager$/)
    }
  })

  it('the row measures its parts and takes its level from the model', () => {
    expect(row).toMatch(/rowLevel\(parts, row\.getBoundingClientRect\(\)\.width\)/)
    expect(row).toMatch(/data-fit=\{ROW_LEVELS\[level\]\}/)
    // A key that loses its words keeps them as its name and its tooltip (the family's, hover-tip.ts).
    expect(row).toMatch(/wordless \? \{ 'aria-label': named, 'data-hover-tip': named \}/)
    expect(row).toMatch(/const named = note\?\.refused \? `\$\{note\.word\}: \$\{t\.title\}` : t\.title;/)
    expect(row).toMatch(/useEffect\(installHoverTip, \[\]\)/)
    expect(row).toMatch(/pager\(level >= ROW_LEVELS\.indexOf\('no-pos'\)\)/)
    expect(row).toMatch(/elsewhere\(level >= ROW_LEVELS\.indexOf\('key-short'\)\)/)
  })

  it('every comment and string of the row is ASCII', () => {
    expect(row).toMatch(/^[\x00-\x7f]*$/)
  })
})
