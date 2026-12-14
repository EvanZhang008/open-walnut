/**
 * Keys drawn as words by hand: a rule at rest whose last compound names a class written on a
 * `<button>` outside the family, or is the bare `button` of a scope or the `summary` of a
 * disclosure, that sets a colour and draws no fill. For blue-word-key-guard.test.ts (which blue) and
 * words-key-family-guard.test.ts (which keys are still hand-made).
 */
import { scanCss } from './css-scan'
import { lastCompoundClasses, bareTag } from './ui-standard-scan'

const STATE = /:(hover|active|focus|focus-visible|focus-within|disabled|checked|not|is|where|has)\b|\[|::/
/** A rule for the key at rest: what a `:not()` leaves out (`:not(:disabled)`, `button:not(.btn)`) is not a state of it. */
const atRest = (s: string) => !STATE.test(s.replace(/:not\((?:[^()]|\([^()]*\))*\)/g, ''))
/** A key drawn by its tag alone: a scope's `button`, a disclosure's `summary`. */
const KEY_TAGS = new Set(['button', 'summary'])

export interface WordsKeyRule { file: string; line: number; selectors: string[] }

/** Every rule that draws a key's words in a colour `colour` matches, with no fill (the line is its `color`). */
export function wordsKeyRules(sheets: [string, string][], keys: Set<string>, colour: RegExp): WordsKeyRule[] {
  const out: WordsKeyRule[] = []
  for (const [rel, text] of sheets) {
    // The declarations of one rule follow each other: a new selector list or at-rule starts the next rule.
    const rules: { id: string; selectors: string[]; decls: Map<string, { value: string; line: number }> }[] = []
    for (const d of scanCss(rel, text)) {
      const id = `${d.atRules.join('|')}|${d.selectors.join(', ')}`
      if (rules.at(-1)?.id !== id) rules.push({ id, selectors: d.selectors, decls: new Map() })
      rules.at(-1)!.decls.set(d.prop, { value: d.value.trim(), line: d.line })
    }
    for (const rule of rules) {
      const color = rule.decls.get('color')
      if (!color || !colour.test(color.value)) continue
      const fill = (rule.decls.get('background') ?? rule.decls.get('background-color'))?.value ?? 'none'
      if (!/^(none|transparent|0)\b/.test(fill)) continue
      const own = rule.selectors.filter((s) => {
        const last = lastCompoundClasses(s)
        return atRest(s) && ((last.length === 1 && keys.has(last[0]!)) || KEY_TAGS.has(bareTag(s) ?? ''))
      })
      if (own.length) out.push({ file: rel, line: color.line, selectors: own })
    }
  }
  return out
}
