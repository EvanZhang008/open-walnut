/**
 * The line under a sent message that says its state is one caption (globals.css, the rule that
 * names every `.session-msg-*-badge`).
 *
 * 2026-12-24, the UI audit, measured in the page on a made-up chat column: "Queued" was 11 px,
 * weight 600, in capitals with 0.44 px tracking, 4 px in from the bubble's edge; "Delivered" 11 px,
 * weight 400, muted, 8 px in, in a box 22.5 px tall; a failed send 12 px, weight 500, red, 4 px in;
 * a send waiting for the connection 11 px, muted, 4 px in. The note beside them
 * (`.thread-queue-note`) and the phone's delivery line (`.session-delivery-meta`) were already the
 * caption: 12 px, weight 400, muted, right-aligned to the bubble's edge, 2 px under it.
 *
 * The class: a `session-msg-<state>-badge` the chat writes under a message.
 *  1. the family rule names each one the TSX writes, and declares exactly the caption;
 *  2. no other rule gives one a size, weight, case, tracking, alignment, inset or colour of its
 *     own, but those in OWN with why (hiding one is not a look).
 *
 * What it cannot see: a state line written with another class name, and a look set from script.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { scanCss, walk } from './css-scan'
import { WEB_SRC } from './ui-standard-scan'

const LINE = /(?<![\w-])session-msg-[\w]+(?:-[\w]+)*-badge(?![\w-])/g
const FAMILY_FILE = 'styles/globals.css'
/** The caption: what the family rule declares, and nothing else. */
const CAPTION: Record<string, string> = {
  'margin-top': '2px',
  'font-size': 'var(--font-size-sm)',
  color: 'var(--fg-muted)',
  'text-align': 'right',
}
/** What makes the caption's look: a rule that sets one of these on a state line draws it another way. */
const LOOK = /^(font(-size|-weight|-family|-style)?|line-height|text-transform|letter-spacing|text-align|color|opacity|padding(-(top|right|bottom|left|inline|block))?|margin(-(top|right|bottom|left|inline|block))?)$/

/** `file: selectors` of a rule that gives a state line a look of its own, and why. */
const OWN: Record<string, string> = {
  'styles/globals.css: .session-msg-failed-badge': 'a send that failed is red and a notch heavier (weight 500): the one state that needs the person',
}

const clean = (v: string) => v.replace(/\s*!important$/, '').replace(/\s+/g, ' ').trim()
const namesLine = (selector: string) => (selector.trim().split(/[\s>+~]+/).pop() ?? '').match(LINE) !== null

/** The family rule: the one whose selectors are all bare state line classes, more than one of them. */
export function familyRule(sheets: [string, string][]): { selectors: string[]; decls: Record<string, string> } | undefined {
  for (const [rel, text] of sheets) {
    const rules = new Map<string, { selectors: string[]; decls: Record<string, string> }>()
    for (const d of scanCss(rel, text)) {
      const key = d.selectors.join(', ')
      const rule = rules.get(key) ?? { selectors: d.selectors.map((s) => s.trim()), decls: {} }
      rule.decls[d.prop] = clean(d.value)
      rules.set(key, rule)
    }
    for (const rule of rules.values()) {
      if (rule.selectors.length > 1 && rule.selectors.every((s) => /^\.session-msg-[\w-]+-badge$/.test(s))) return rule
    }
  }
  return undefined
}

/** `file: selectors` of every other rule that sets a part of the caption's look on a state line. */
export function otherLooks(sheets: [string, string][], family: string[]): string[] {
  const out = new Set<string>()
  const familyKey = family.join(', ')
  for (const [rel, text] of sheets) {
    for (const d of scanCss(rel, text)) {
      if (!LOOK.test(d.prop)) continue
      const selectors = d.selectors.map((s) => s.trim())
      if (selectors.join(', ') === familyKey || !selectors.some(namesLine)) continue
      out.add(`${rel}: ${selectors.join(', ')}`)
    }
  }
  return [...out].sort()
}

const read = (exts: string[]) => walk(WEB_SRC, exts).sort().map((f) => [path.relative(WEB_SRC, f).split(path.sep).join('/'), fs.readFileSync(f, 'utf8')] as [string, string])

describe('the line under a sent message that says its state is one caption', () => {
  const sheets = read(['.css'])
  const family = familyRule(sheets.filter(([rel]) => rel === FAMILY_FILE))
  const written = [...new Set(read(['.tsx']).flatMap(([, src]) => src.match(LINE) ?? []))].sort()
  const others = otherLooks(sheets, family?.selectors ?? [])

  it('finds the family rule and a look of its own, and passes a rule that only hides a line', () => {
    const css = '.session-msg-a-badge, .session-msg-b-badge { font-size: var(--font-size-sm); }\n.x .session-msg-a-badge { display: none; }\n.session-msg-b-badge { text-transform: uppercase; }\n.session-msg-b-badge-row { color: red; }'
    const found = familyRule([['a.css', css]])
    expect(found?.selectors).toEqual(['.session-msg-a-badge', '.session-msg-b-badge'])
    expect(otherLooks([['a.css', css]], found!.selectors)).toEqual(['a.css: .session-msg-b-badge'])
  })

  it('the family rule declares exactly the caption', () => {
    expect(family, `a rule in ${FAMILY_FILE} whose selectors are the state lines`).toBeTruthy()
    expect(family!.decls).toEqual(CAPTION)
  })

  it('every state line the chat writes is in the family rule', () => {
    expect(written.length, 'the scan found the state lines in the TSX').toBeGreaterThanOrEqual(4)
    expect(written.filter((c) => !family!.selectors.includes(`.${c}`)), 'a new state line joins the family rule in globals.css').toEqual([])
    expect(family!.selectors.filter((s) => !written.includes(s.slice(1))), 'the family rule names a line no screen writes').toEqual([])
  })

  it('no other rule draws a state line its own way, but the listed ones', () => {
    expect(others.filter((key) => !OWN[key]), 'a state line takes the caption; a state that must differ joins OWN with why').toEqual([])
    expect(Object.keys(OWN).filter((key) => !others.includes(key)), 'listed, and gone from the sheets').toEqual([])
  })
})
