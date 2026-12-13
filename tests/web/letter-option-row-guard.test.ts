/**
 * A letter's actions are the card family's option rows (standard.md, "The button family": Option is
 * "each choice of a question, a letter's actions, a Board choice").
 *
 * 2026-11-20, the user, of a choice's buttons: "it has to be unified ... it can always give an
 * option". The cards went to one row (AskOptions, drawn in components/actions/ask-card.css); the
 * Inbox reader's own action keys (LetterView.tsx, `.hib-action-btn`) stayed capsule keys with a
 * bold label, its why under it, until 2026-12-13.
 *
 * The row has ONE definition, so the two can not drift apart again:
 *  - every rule of ask-card.css that draws the card's option row (`.org-answer-options .btn` with a
 *    fill, an edge or a corner) names the letter's action in the same selector list;
 *  - no other stylesheet writes a rule for the letter's action or its parts;
 *  - LetterView.tsx loads that stylesheet and its action is a family key.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { scanCss, walk, type Decl } from './css-scan'
import { pluginStyles, WEB_SRC } from './ui-standard-scan'

const HOME = 'components/actions/ask-card.css'
const CARD_OPTION = '.ask-card-answer .org-answer-options .btn'
const LETTER_ACTION = '.hib-actions .btn.hib-action-btn'
/** What makes the row a row: its fill, its edge and its corner. */
const LOOK = /^(?:background(?:-color)?|box-shadow|border-radius)$/
const NAMES_LETTER = /\.hib-action-(?:btn|label|desc)\b/

/** Option row rules (plain or hovered, never a variant such as the recommended row) that leave the letter's action out. */
export function rowsWithoutLetter(decls: Decl[]): string[] {
  const out = new Set<string>()
  for (const d of decls) {
    if (!LOOK.test(d.prop)) continue
    for (const state of ['', ':hover:not(:disabled)']) {
      if (d.selectors.includes(CARD_OPTION + state) && !d.selectors.includes(LETTER_ACTION + state)) out.add(`${d.line}: ${CARD_OPTION}${state} { ${d.prop} }`)
    }
  }
  return [...out]
}

describe("a letter's actions are the card's option rows", () => {
  it('finds an option row rule that leaves the letter out, and passes one that names both', () => {
    const css = (sel: string) => scanCss('a.css', `${sel} { background: var(--bg); box-shadow: inset 0 0 0 1px var(--border); }`)
    expect(rowsWithoutLetter(css(CARD_OPTION))).toHaveLength(2)
    expect(rowsWithoutLetter(css(`${CARD_OPTION},\n${LETTER_ACTION}`))).toEqual([])
    expect(rowsWithoutLetter(css(`${CARD_OPTION}:hover:not(:disabled)`))).toHaveLength(2)
    expect(rowsWithoutLetter(css(`${CARD_OPTION}:hover:not(:disabled), ${LETTER_ACTION}:hover:not(:disabled)`))).toEqual([])
    // A variant of the row (the recommended one) and a rule with no look are not the row's definition.
    expect(rowsWithoutLetter(css(`${CARD_OPTION}.btn-primary`))).toEqual([])
    expect(rowsWithoutLetter(scanCss('a.css', `${CARD_OPTION} { flex: 1 1 100%; }`))).toEqual([])
  })

  it('every option row rule of the card stylesheet names the letter action too', () => {
    const decls = scanCss(HOME, fs.readFileSync(path.join(WEB_SRC, HOME), 'utf8'))
    // The scan reads the rules it guards.
    expect(decls.some((d) => d.selectors.includes(CARD_OPTION) && LOOK.test(d.prop))).toBe(true)
    expect(decls.some((d) => d.selectors.includes(`${CARD_OPTION}:hover:not(:disabled)`))).toBe(true)
    expect(rowsWithoutLetter(decls), `add \`${LETTER_ACTION}\` (with the same state) to the rule's selector list: the letter's action is the same row`).toEqual([])
  })

  it('no other stylesheet draws the letter action', () => {
    const sheets: [string, string][] = [
      ...walk(WEB_SRC, ['.css']).map((f): [string, string] => [path.relative(WEB_SRC, f), fs.readFileSync(f, 'utf8')]),
      ...pluginStyles(),
    ]
    const elsewhere = sheets
      .filter(([file]) => file !== HOME)
      .flatMap(([file, text]) => scanCss(file, text).filter((d) => d.selectors.some((s) => NAMES_LETTER.test(s))).map((d) => `${file}:${d.line}: ${d.selectors.join(', ')} { ${d.prop} }`))
    expect(elsewhere, `the letter's action is drawn in ${HOME}, its one home: change the row there, for the cards and the letter together`).toEqual([])
  })

  it('the Inbox reader loads the card stylesheet and its action is a family key', () => {
    const src = fs.readFileSync(path.join(WEB_SRC, 'components/inbox/LetterView.tsx'), 'utf8')
    expect(src).toMatch(/import '@\/components\/actions\/ask-card\.css'/)
    expect(src).toMatch(/className="btn btn-block hib-action-btn"/)
    expect(src).toMatch(/className="hib-actions"/)
  })
})
