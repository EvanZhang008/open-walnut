/**
 * Words in capitals are drawn one way: 11 px (--font-size-xs), weight 600, letter spacing 0.04em,
 * in --fg-muted (standard.md, "Words", rule 10).
 *
 * 2026-12-24, the UI audit: 82 rules set words in capitals (a section's label, a rail's title, a
 * table's head, a field's key, a small tag), and they drew them 38 ways. Twelve trackings: 0.04em
 * in 34, then 0.03em, 0.5px, 0.06em, 0.05em, 0.02em, 0.3px, 0.4px, 0.8px and 0.08em. Four weights:
 * 600 in 55, none in 17 (so the label took the weight around it), 700 in six, 500 in four. On Home
 * alone the task panel's tier separator was 700 at 0.8px, its pinned sub-label 500 at 0.03em and
 * the sidebar's captions 600 at 0.04em.
 *
 * Later that day the size and the colour: nine labels were 12 or 13 px (a form's field title, the
 * calendar rail's title, the usage table's head, a repository's section) beside 68 at 11 px, and
 * seven were --fg-secondary or --fg beside 66 in --fg-muted, with nothing they said by it.
 *
 * The class: a rule that declares `text-transform: uppercase`. It declares the four values itself,
 * so the look does not hang on what the label stands in. A more specific rule of the same element
 * does not repeat the capitals. Which words are in capitals is another rule (a menu's heading is
 * sentence case: tests/web/menu-heading-look.test.ts). A colour that says a state, and a label
 * that takes the colour of what it stands in, are listed in OWN with why.
 *
 * What it cannot see: capitals typed into the source, and a size, weight, tracking or colour a
 * later rule gives the same element without the capitals.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { scanCss, walk, type Decl } from './css-scan'
import { WEB_SRC } from './ui-standard-scan'

const LOOK: Record<string, string> = {
  'font-size': 'var(--font-size-xs)',
  'font-weight': '600',
  'letter-spacing': '0.04em',
  color: 'var(--fg-muted)',
}

/** `file: selectors` of a rule in capitals with a look of its own, and why. */
const OWN: Record<string, string> = {
  'styles/thread-stack-chrome.css: .thread-strip-label': "the thread strip's label, 12 px, tracked 0.03em, --fg-secondary in the Threads sheets: its owner's to move",
  'styles/thread-stack-page.css: .thread-asked-heading': "12 px in the Threads sheets: its owner's to move",
  'styles/phone-pages.css: .phone-search-group-title': "13 px on the phone's search page, where every size is a step up",
  'styles/globals.css: .todo-pinned-label': "--fg-secondary: the head of a folding section on Home, a rank above the list's separators",
  'styles/globals.css: .global-notes-label:not(.pane-title)': "--fg-secondary: the head of a folding section on Home, as the pinned one",
  'styles/trigger-state.css: .trigger-jobs-state': "--fg-secondary with a dashed box of the same colour: a state's tag (paused), red when stopped",
  'styles/globals.css: .session-msg-received-badge': 'the accent says the message was received',
  'components/notes/notes-editor.css: .notes-backlink-ambiguous': 'the warning colour says the link is ambiguous',
  'components/notes/notes-editor.css: .notes-callout::before': "no colour: the callout's kind gives it",
  'styles/globals.css: .chat-message-role': "no colour: the message's role gives it",
  'styles/globals.css: .context-msg-header': "no colour: the message's kind gives it",
  'styles/subscription-limits.css: .subscription-limit-kicker': "no colour: it stands in a notice and takes the notice's",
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

describe('words in capitals are drawn one way', () => {
  const sheets = walk(WEB_SRC, ['.css']).sort().map((f) => [path.relative(WEB_SRC, f).split(path.sep).join('/'), fs.readFileSync(f, 'utf8')] as [string, string])
  const found = otherCapitals(sheets)

  it('finds another size, weight, tracking or colour and a rule that leaves one out, and passes the look', () => {
    const one = 'font-size: var(--font-size-xs); font-weight: 600; letter-spacing: 0.04em; color: var(--fg-muted);'
    const but = (prop: string, value: string) => one.replace(new RegExp(`(^| )${prop}: [^;]+;`), value ? `$1${prop}: ${value};` : '$1')
    expect(otherCapitals([['a.css', `.t { text-transform: uppercase; ${but('font-weight', '700')} }`]])).toEqual([{ key: 'a.css: .t', why: 'font-weight: 700' }])
    expect(otherCapitals([['a.css', `.t, .u { text-transform: uppercase; ${but('letter-spacing', '0.5px')} }`]])).toEqual([{ key: 'a.css: .t, .u', why: 'letter-spacing: 0.5px' }])
    expect(otherCapitals([['a.css', `.t { text-transform: uppercase; ${but('font-size', 'var(--font-size-sm)')} }`]])).toEqual([{ key: 'a.css: .t', why: 'font-size: var(--font-size-sm)' }])
    expect(otherCapitals([['a.css', `.t { text-transform: uppercase; ${but('color', 'var(--fg-secondary)')} }`]])).toEqual([{ key: 'a.css: .t', why: 'color: var(--fg-secondary)' }])
    expect(otherCapitals([['a.css', `.t { text-transform: uppercase; ${but('color', '')} }`]])).toEqual([{ key: 'a.css: .t', why: 'no color' }])
    expect(otherCapitals([['a.css', '.t { text-transform: uppercase; }']])).toEqual([{ key: 'a.css: .t', why: 'no font-size, no font-weight, no letter-spacing, no color' }])
    expect(otherCapitals([['a.css', `.t { ${one} text-transform: uppercase; }\n.v { text-transform: none; font-weight: 400; }\n.w { font-weight: 700; letter-spacing: 1px; }`]])).toEqual([])
  })

  it('the scan reads the capitals of the app', () => {
    const all = sheets.flatMap(([rel, text]) => scanCss(rel, text)).filter((d) => d.prop === 'text-transform' && clean(d.value) === 'uppercase')
    expect(all.length).toBeGreaterThanOrEqual(70)
  })

  it('no rule draws capitals another way', () => {
    expect(found.filter((f) => !(f.key in OWN)).map((f) => `${f.key} { ${f.why} }`), 'A rule that sets words in capitals declares font-size: var(--font-size-xs), font-weight: 600, letter-spacing: 0.04em and color: var(--fg-muted) itself, or is listed in OWN with why').toEqual([])
  })

  it('every listed look of its own is still drawn', () => {
    const keys = found.map((f) => f.key)
    expect(Object.keys(OWN).filter((key) => !keys.includes(key)), 'it draws the one look now, or is gone: take it off the list').toEqual([])
  })
})
