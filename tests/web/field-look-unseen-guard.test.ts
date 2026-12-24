/**
 * A field the UI standard ratchet does not see is still drawn as the family's field
 * (standard.md, "Field": the fill, a transparent edge that turns grey on focus, the family's
 * corner, and nothing more: no outline of its own, no accent edge).
 *
 * 2026-12-24, the UI audit: the ratchet reads a JSX tag without skipping the comments inside it
 * (tests/web/jsx-scan.ts says why it still does), so a field whose tag holds a comment with an
 * apostrophe is cut short and its class is never counted. Two such fields had a look of their own:
 * the find bar's field (its own fill, edge, corner and padding, and 12 px words beside 13 px in
 * every other field) and the file popup's path field (an accent edge at rest, which no field has,
 * 12 px words, 26 px tall beside a 28 px key).
 *
 * The class: a class written on an `<input>`, `<textarea>` or `<select>` that
 * `fieldClasses()` (the ratchet's list) does not hold, read with the comments skipped. No
 * stylesheet outside styles/input-box.css gives it a fill, an edge, a corner, a shadow, an
 * outline or a height, or it is listed in OWN with why.
 *
 * What it cannot see: a field the ratchet does see (its own baseline holds those), a class
 * built from a variable, and a look given through an element selector or an ancestor's rule.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { scanCss, walk, type Decl } from './css-scan'
import { openingTags } from './jsx-scan'
import { WEB_SRC, fieldClasses, lastCompoundClasses, restylesField, type FieldClasses } from './ui-standard-scan'

const NOT_A_FIELD = /\btype=["'{`]*(checkbox|radio|range|color|file|hidden|button|submit|reset|image)\b/
const STATE = /^(is-|has-|wn-)/

/** `file: selector` of a rule that draws such a field its own way, and why it may. */
const OWN: Record<string, string> = {
  'styles/globals.css: .fv-search-input': "the find bar is a grey ground: its field takes what the family gives a field on a ground, the card's white (--input-fill-on-ground) and the shared edge (--input-edge-shown), nothing else",
  'styles/globals.css: .fv-search-input[data-empty="true"]': 'the edge turns warm when nothing is found: a state the field says',
  'styles/globals.css: .cal-event-form-title': "the event form's title has no box of its own: the card it stands in is the field, and the card's edge turns on focus",
}

/** The class names a tag's `className` writes out (a `${...}` part is left out). */
export function classWords(tag: string): string[] {
  const m = /className=(?:"([^"]*)"|'([^']*)'|\{\s*`((?:[^`$]|\$\{[^}]*\})*)`\s*\}|\{\s*'([^']*)'\s*\}|\{\s*"([^"]*)"\s*\})/.exec(tag)
  if (!m) return []
  return (m[1] ?? m[2] ?? m[3] ?? m[4] ?? m[5] ?? '').replace(/\$\{[^}]*\}/g, ' ').split(/\s+/).filter((w) => /^[A-Za-z][A-Za-z0-9_-]*$/.test(w) && !STATE.test(w))
}

/** The field classes the ratchet's list does not hold. */
export function unseenFieldClasses(seen: Set<string>, sources: string[]): FieldClasses {
  const out: FieldClasses = new Set<string>()
  const lines = new Set<string>()
  for (const src of sources) {
    for (const name of ['input', 'textarea', 'select']) {
      for (const tag of openingTags(src, name, true)) {
        if (NOT_A_FIELD.test(tag)) continue
        for (const w of classWords(tag)) {
          if (seen.has(w)) continue
          out.add(w)
          if (name !== 'textarea') lines.add(w)
        }
      }
    }
  }
  out.areas = new Set([...out].filter((c) => !lines.has(c)))
  return out
}

/** `file: selector` of every rule that gives one of `fields` a look of its own. */
export function ownFieldLooks(sheets: [string, string][], fields: FieldClasses): string[] {
  const out: string[] = []
  for (const [rel, text] of sheets) {
    const byRule = new Map<string, Decl[]>()
    for (const d of scanCss(rel, text)) {
      const key = `${d.atRules.join('|')}|${d.selectors.map((s) => s.trim()).join(', ')}`
      byRule.set(key, [...(byRule.get(key) ?? []), d])
    }
    for (const decls of byRule.values()) {
      for (const selector of decls[0]!.selectors.map((s) => s.trim())) {
        if (!lastCompoundClasses(selector).some((c) => fields.has(c))) continue
        if (restylesField(selector, decls, fields)) out.push(`${rel}: ${selector}`)
      }
    }
  }
  return out
}

describe('a field the ratchet does not see is the family\'s field', () => {
  const sources = walk(WEB_SRC, ['.tsx']).sort().map((f) => fs.readFileSync(f, 'utf8'))
  const unseen = unseenFieldClasses(fieldClasses(), sources)
  const sheets = walk(WEB_SRC, ['.css']).sort()
    .map((f) => [path.relative(WEB_SRC, f).split(path.sep).join('/'), fs.readFileSync(f, 'utf8')] as [string, string])
    .filter(([rel]) => rel !== 'styles/input-box.css')
  const found = ownFieldLooks(sheets, unseen)

  it('reads a class past a comment in the tag, and finds an edge, a fill and a height of its own', () => {
    const src = "<div>\n<input\n  // The task's title\n  className=\"zz-title is-sm\"\n  value={a > b ? x : y}\n/>\n<input type=\"checkbox\" className=\"zz-tick\" />\n<textarea className={`zz-note ${on ? 'on' : ''}`} />\n</div>"
    const fields = unseenFieldClasses(new Set(), [src])
    expect([...fields].sort()).toEqual(['zz-note', 'zz-title'])
    expect([...(fields.areas ?? [])]).toEqual(['zz-note'])
    expect([...unseenFieldClasses(new Set(['zz-title']), [src])]).toEqual(['zz-note'])
    expect(ownFieldLooks([['a.css', '.zz-title { border: 1px solid var(--accent); }\n.zz-title:focus { border-color: var(--accent); }\n.zz-note { min-height: 80px; }\n.box .zz-title { flex: 1; min-width: 120px; font-family: monospace; }\n.zz-title[data-empty] { background: none; }']], fields))
      .toEqual(['a.css: .zz-title', 'a.css: .zz-title:focus'])
    expect(ownFieldLooks([['a.css', '.zz-title { height: 24px; }\n.zz-other { border: 1px solid red; }']], fields)).toEqual(['a.css: .zz-title'])
  })

  it('no such field has a look of its own', () => {
    expect(found.filter((key) => !(key in OWN)), 'A field takes the family\'s look (styles/input-box.css): drop the fill, edge, corner, outline or height of its own, or list the rule in OWN with why').toEqual([])
  })

  it('every listed look of its own is still drawn', () => {
    expect(Object.keys(OWN).filter((key) => !found.includes(key)), 'it is the family\'s field now, or is gone: take it off the list').toEqual([])
  })
})
