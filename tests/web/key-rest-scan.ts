/**
 * What a rule draws on a key at rest: shared by the guards that find a key drawn by hand
 * (main-key-family-guard, plain-key-family-guard).
 *
 * A key outside the family is a class written on a `<button>` (ui-standard-scan `bareKeyClasses`),
 * an `<a>` or a `role="button"` element, with no `btn` beside it. A rule draws it at rest when its
 * last compound names that class and neither a moment (the pointer, the keyboard, off) nor a state
 * (a picked tab or segment: a state class, an ARIA or data state): a state's look is the state's.
 */
import { compoundsOf } from './ui-off-key-scan'
import { openingTags, valueEnd } from './jsx-scan'

/** What a `:not()` or `:has()` names is not the element the rule draws. */
const strip = (s: string) => s.replace(/:(?:not|has)\((?:[^()]|\([^()]*\))*\)/g, '')
const MOMENT = /:(?:hover|active|focus|focus-visible|focus-within|disabled|checked)\b|::/
/** An attribute that says a state; `[type='submit']` says what the element is. */
const STATE_ATTR = /\[(?:aria-(?:pressed|selected|checked|current|expanded|disabled|busy|invalid)|data-[\w-]+|disabled|open)\b/
/** A class that says a state (picked, on, current): its look is the state's, not the key's. */
const STATE_CLASS = /^(?:is|has)-[\w-]+$|^(?:selected|active|on|current|checked|picked|pressed)$|-(?:selected|active|current|checked|picked|pressed)$/

/**
 * The classes of `keys` that a selector draws at rest: none when it names a moment or a state, or
 * when its last compound is the family's own key drawn in a scope (`.x-card .btn.btn-primary`).
 */
export function keysAtRest(selector: string, keys: Set<string>): string[] {
  if (MOMENT.test(strip(selector))) return []
  const last = strip(compoundsOf(selector.trim()).at(-1) ?? '')
  if (STATE_ATTR.test(last)) return []
  const classes = [...last.matchAll(/\.([\w-]+)/g)].map((m) => m[1]!)
  if (classes.includes('btn') || classes.some((c) => STATE_CLASS.test(c))) return []
  return classes.filter((c) => keys.has(c))
}

/** The classes written on an `<a>` or a `role="button"` element outside the family, in one TSX source. */
export function otherKeyClasses(src: string): string[] {
  const out: string[] = []
  for (const name of ['a', 'span', 'div', 'label', 'li']) {
    for (const tag of openingTags(src, name)) {
      if (name !== 'a' && !/\brole=["']button["']/.test(tag)) continue
      const at = tag.search(/\bclassName=/)
      if (at < 0) continue
      const start = at + 'className='.length
      const value = tag.slice(start, valueEnd(tag, start)).replace(/\$\{/g, ' ')
      if (/(^|[\s"'`{(])btn(?=$|[\s"'`}$])/.test(value)) continue
      for (const m of value.matchAll(/[A-Za-z][A-Za-z0-9_]*(?:-[A-Za-z0-9_]+)+/g)) out.push(m[0])
    }
  }
  return out
}
