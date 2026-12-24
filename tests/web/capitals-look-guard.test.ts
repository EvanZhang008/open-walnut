/**
 * Words in capitals are weighted and tracked one way: weight 600, letter spacing 0.04em
 * (standard.md, "Words", rule 10).
 *
 * 2026-12-24, the UI audit: 82 rules set words in capitals (a section's label, a rail's title, a
 * table's head, a field's key, a small tag), and they drew them 38 ways. Twelve trackings: 0.04em
 * in 34, then 0.03em, 0.5px, 0.06em, 0.05em, 0.02em, 0.3px, 0.4px, 0.8px and 0.08em. Four weights:
 * 600 in 55, none in 17 (so the label took the weight around it), 700 in six, 500 in four. On Home
 * alone the task panel's tier separator was 700 at 0.8px, its pinned sub-label 500 at 0.03em and
 * the sidebar's captions 600 at 0.04em.
 *
 * The class: a rule that declares `text-transform: uppercase`. It declares `font-weight: 600` and
 * `letter-spacing: 0.04em` itself, so the look does not hang on what the label stands in. A more
 * specific rule of the same element does not repeat the capitals. Which words are in capitals is
 * another rule (a menu's heading is sentence case: tests/web/menu-heading-look.test.ts).
 *
 * What it cannot see: the size and the colour (most are 11 px in --fg-muted; some titles are 12 or
 * 13 px, a few labels --fg-secondary), capitals typed into the source, and a weight or tracking a
 * later rule gives the same element without the capitals.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { scanCss, walk, type Decl } from './css-scan'
import { WEB_SRC } from './ui-standard-scan'

const LOOK: Record<string, string> = { 'font-weight': '600', 'letter-spacing': '0.04em' }

/** `file: selectors` of a rule in capitals with a look of its own, and why. */
const OWN: Record<string, string> = {
  'styles/thread-stack-chrome.css: .thread-strip-label': "the thread strip's label, tracked 0.03em in the Threads sheets: its owner's to move",
}

const clean = (v: string) => v.replace(/\s*!important$/, '').replace(/\s+/g, ' ').trim()

/** `file: selectors { what differs }` of every rule in capitals that is not the one look. */
export function otherCapitals(sheets: [string, string][]): { key: string; why: string }[] {
  const out: { key: string; why: string }[] = []
  for (const [rel, text] of sheets) {
    const byRule = new Map<string, Decl[]>()
    for (const d of scanCss(rel, text)) {
      const key = `${d.atRules.join('|')}|${d.selectors.map((s) => s.trim()).join(', ')}`
      byRule.set(key, [...(byRule.get(key) ?? []), d])
    }
    for (const decls of byRule.values()) {
      if (!decls.some((d) => d.prop === 'text-transform' && clean(d.value) === 'uppercase')) continue
      const off: string[] = []
      for (const [prop, want] of Object.entries(LOOK)) {
        const got = decls.filter((d) => d.prop === prop).pop()
        if (!got) off.push(`no ${prop}`)
        else if (clean(got.value) !== want) off.push(`${prop}: ${clean(got.value)}`)
      }
      if (off.length) out.push({ key: `${rel}: ${decls[0]!.selectors.map((s) => s.trim()).join(', ')}`, why: off.join(', ') })
    }
  }
  return out
}

describe('words in capitals are weighted and tracked one way', () => {
  const sheets = walk(WEB_SRC, ['.css']).sort().map((f) => [path.relative(WEB_SRC, f).split(path.sep).join('/'), fs.readFileSync(f, 'utf8')] as [string, string])
  const found = otherCapitals(sheets)

  it('finds another weight, another tracking and a rule that leaves one out, and passes the look', () => {
    expect(otherCapitals([['a.css', '.t { text-transform: uppercase; font-weight: 700; letter-spacing: 0.04em; }']])).toEqual([{ key: 'a.css: .t', why: 'font-weight: 700' }])
    expect(otherCapitals([['a.css', '.t, .u { text-transform: uppercase; font-weight: 600; letter-spacing: 0.5px; }']])).toEqual([{ key: 'a.css: .t, .u', why: 'letter-spacing: 0.5px' }])
    expect(otherCapitals([['a.css', '.t { text-transform: uppercase; }']])).toEqual([{ key: 'a.css: .t', why: 'no font-weight, no letter-spacing' }])
    expect(otherCapitals([['a.css', '.t { font-size: 11px; font-weight: 600; letter-spacing: 0.04em; text-transform: uppercase; }\n.v { text-transform: none; font-weight: 400; }\n.w { font-weight: 700; letter-spacing: 1px; }']])).toEqual([])
  })

  it('the scan reads the capitals of the app', () => {
    const all = sheets.flatMap(([rel, text]) => scanCss(rel, text)).filter((d) => d.prop === 'text-transform' && clean(d.value) === 'uppercase')
    expect(all.length).toBeGreaterThanOrEqual(70)
  })

  it('no rule draws capitals another way', () => {
    expect(found.filter((f) => !(f.key in OWN)).map((f) => `${f.key} { ${f.why} }`), 'A rule that sets words in capitals declares font-weight: 600 and letter-spacing: 0.04em itself, or is listed in OWN with why').toEqual([])
  })

  it('every listed look of its own is still drawn', () => {
    const keys = found.map((f) => f.key)
    expect(Object.keys(OWN).filter((key) => !keys.includes(key)), 'it draws the one look now, or is gone: take it off the list').toEqual([])
  })
})
