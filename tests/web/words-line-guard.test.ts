/**
 * A line that crosses a conversation with words in its middle is one look: 11 px (`--font-size-xs`)
 * weight 500 `--fg-muted` words between two 1 px rules of `--border`, 10 px apart (standard.md,
 * "The chat transcript").
 *
 * 2026-12-26, the UI audit, measured in the running page at 1280 px: the fork line, the two
 * earlier-session lines and the gap line drew 11 px weight 500 between rules at 12 % (`--border`),
 * 10 px apart; the compaction line drew 12 px weight 400 between rules at 18 %
 * (`--border-strong`), 12 px apart; a topic's time 12 px weight 500 and Walnut's line in a topic
 * 12 px weight 400, both 12 px apart.
 *
 * What this reads (web/src's style sheets, css-scan.ts): for each line listed, what its base rules
 * (outside any at-rule) declare: the row's gap, the words' size, weight and colour, the rule's
 * colour and thickness. And every rule of the tree that draws such a line (a `::before` or
 * `::after` that takes the free room with `flex: 1` and is 1 px tall or carries a top border) must
 * be on the list.
 *
 * On a phone (the navigation shell at 768 px or less) the words of every listed line take one
 * step up, 12 px: 2026-12-26 only the earlier-session line's did.
 *
 * What it cannot see: a line built another way (a border on the row, an `<hr>`), and what a later
 * rule of more weight sets on a listed line.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { walk, scanCss, type Decl } from './css-scan'

const ROOT = join(__dirname, '..', '..')
const WEB = join(ROOT, 'web', 'src')

interface Line { name: string; row: string; words: string; rule: string; dashed?: boolean; phoneSheet?: string }
/** Every line with words: its row (the flex line), the element that sets the words, the rule. */
const LINES: Line[] = [
  { name: 'a fork', row: '.session-fork-divider', words: '.session-fork-divider-label', rule: '.session-fork-divider::before' },
  { name: 'a stretch left out', row: '.session-gap-divider', words: '.session-gap-divider-label', rule: '.session-gap-divider::before', dashed: true },
  { name: 'an earlier session', row: '.chat-earlier-divider', words: '.chat-earlier-divider span', rule: '.chat-earlier-divider::before' },
  { name: 'a compaction', row: '.chat-compaction-divider-header', words: '.chat-compaction-divider-text', rule: '.chat-compaction-divider-line' },
  // A topic's page may never load a session's panel, whose chunk carries phone-session.css: the
  // phone step of its two lines is in the sheet that draws them (2026-12-26: it was not, for a land).
  { name: "a topic's time", row: '.topic-time', words: '.topic-time', rule: '.topic-time::before', phoneSheet: 'web/src/styles/topics.css' },
  { name: "Walnut's line in a topic", row: '.topic-msg.is-walnut', words: '.topic-msg.is-walnut', rule: '.topic-msg.is-walnut::before', phoneSheet: 'web/src/styles/topics.css' },
]
/** A `::before`/`::after` of this shape that is not a line with words, and what it is. */
const OTHER_SHAPES: Record<string, string> = {
  '.session-show-earlier-btn::before': 'a key on a dashed line (Show earlier messages): words to press are a rank above a line that only names (12 px, --fg-secondary, darker under the pointer)',
  '.session-show-earlier-btn::after': 'the same key',
}

const decls: Decl[] = walk(WEB, ['.css']).flatMap((f) => scanCss(relative(ROOT, f), readFileSync(f, 'utf8')))
/** What the base rules naming exactly `selector` declare (the last one wins, as in the sheet). */
function declared(selector: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const d of decls) if (d.atRules.length === 0 && d.selectors.includes(selector)) out[d.prop] = d.value
  return out
}

describe('a line that crosses a conversation with words in its middle is one look', () => {
  it.each(LINES)('$name: 11 px weight 500 muted words, rules of --border, 10 px apart', (line) => {
    expect(declared(line.row).gap, `${line.row} gap`).toBe('10px')
    const words = declared(line.words)
    expect(words['font-size'], `${line.words} size`).toBe('var(--font-size-xs)')
    expect(words['font-weight'], `${line.words} weight`).toBe('500')
    expect(words.color, `${line.words} colour`).toBe('var(--fg-muted)')
    const rule = declared(line.rule)
    if (line.dashed) expect(rule['border-top'], `${line.rule} is a dashed hairline`).toBe('1px dashed var(--border)')
    else {
      expect(rule.height, `${line.rule} thickness`).toBe('1px')
      expect(rule.background, `${line.rule} colour`).toBe('var(--border)')
    }
  })

  it.each(LINES)('$name: on a phone its words take the phone step, 12 px', (line) => {
    const stepped = decls.some((d) => d.prop === 'font-size' && d.value === 'var(--font-size-sm)'
      && d.atRules.some((a) => /max-width:\s*768px/.test(a))
      && d.selectors.some((s) => s.startsWith('.app-shell-navigation') && s.includes(line.words))
      && (!line.phoneSheet || d.file === line.phoneSheet))
    expect(stepped, `${line.words} is 12 px under .app-shell-navigation in the phone layout, in ${line.phoneSheet ?? 'a sheet its view loads'}`).toBe(true)
  })

  it('every rule that draws such a line is on the list', () => {
    const known = new Set(LINES.flatMap((l) => [l.rule, l.rule.replace('::before', '::after')]))
    // The declarations of one rule, by its file and selector list.
    const rules = new Map<string, Decl[]>()
    for (const d of decls) {
      if (!d.selectors.some((s) => /::(before|after)$/.test(s))) continue
      const key = `${d.file} ${d.atRules.join(' ')} ${d.selectors.join(', ')}`
      rules.set(key, [...(rules.get(key) ?? []), d])
    }
    const hits: string[] = []
    const used = new Set<string>()
    let seen = 0
    for (const [key, ds] of rules) {
      const has = (prop: string, value: RegExp) => ds.some((d) => d.prop === prop && value.test(d.value))
      const takesRoom = has('flex', /^1(\s|$)/) || has('flex-grow', /^1$/)
      const hairline = has('height', /^1px$/) || has('border-top', /^1px /)
      if (!takesRoom || !hairline) continue
      seen++
      for (const s of ds[0].selectors) {
        if (known.has(s)) continue
        if (s in OTHER_SHAPES) used.add(s)
        else hits.push(`${key}: ${s}`)
      }
    }
    expect(seen, 'the scan sees the lines it guards').toBeGreaterThanOrEqual(4)
    expect(hits, 'a new line with words joins LINES (and takes its look), or OTHER_SHAPES with what it is').toEqual([])
    expect(Object.keys(OTHER_SHAPES).filter((k) => !used.has(k)), 'an entry that no longer matches goes').toEqual([])
  })
})
