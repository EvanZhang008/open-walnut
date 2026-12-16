/**
 * A main key is the family's (standard.md, the button family: "`.btn-primary`: the one main action of
 * a view"). One drawn by hand copies the fill and misses the rest: the family's size, its off look,
 * its busy state, its focus ring and on a phone the 44 px tap.
 *
 * 2026-12-16 UI audit: fourteen keys filled themselves with the accent under white words by hand, in
 * twelve boxes (padding from 0 10 px to 8 px 12 px, three font sizes, a hover that was a brightness
 * filter here and a second fill there): the diff's Add comment and Submit review, the trigger
 * picker's Create trigger and Done, a dictated result's Send to AI, a file version's Restore, a team
 * chat's Send, the quick task's Create, a usage range's Apply, a project's code source Save, a
 * failed thread's Retry, a failed dictation's Retry, a workspace setup's Allow, the quick question
 * drawer's New. They are `btn btn-primary` now, and the plain keys in their rows the family's too.
 *
 * The class, read from the CSS and the TSX: a rule at rest, outside the family's own sheet, whose
 * last compound names a class written on a `<button>`, an `<a>` or a `role="button"` element outside
 * the family and fills it with the solid accent: `--accent-fill`, `--btn-primary-fill`, `--accent`
 * or the side panel's amber, alone, with a fallback, in a gradient or mixed toward black. A tint
 * (mixed with transparent or into a surface colour) is not a solid fill. A state's fill (a picked
 * tab or segment: a state class, an ARIA or data state) and a moment's (the pointer, the keyboard)
 * are not the key at rest. The few that stay are listed with what they are; the list only gets
 * shorter. Out of reach: a fill given through a custom property of the key's own, and an inline style.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { walk, scanCss } from './css-scan'
import { openingTags, valueEnd } from './jsx-scan'
import { compoundsOf } from './ui-off-key-scan'
import { WEB_SRC, FAMILY_CSS, pluginStyles, bareKeyClasses, keyFiles } from './ui-standard-scan'

const SOLID_TOKEN = /var\(--(?:accent-fill|accent-fill-hover|btn-primary-fill|btn-primary-fill-hover|accent|walnut-accent|walnut-accent-strong)\b(?!-)/
const TINT = /transparent|var\(--(?:bg|card|surface|page)/
const isSolidAccent = (value: string) => SOLID_TOKEN.test(value) && !TINT.test(value)
const FILL_PROP = /^background(?:-color|-image)?$/
/** What a `:not()` or `:has()` names is not the element the rule draws. */
const strip = (s: string) => s.replace(/:(?:not|has)\((?:[^()]|\([^()]*\))*\)/g, '')
const MOMENT = /:(?:hover|active|focus|focus-visible|focus-within|disabled|checked)\b|::/
/** An attribute that says a state; `[type='submit']` says what the element is. */
const STATE_ATTR = /\[(?:aria-(?:pressed|selected|checked|current|expanded|disabled|busy|invalid)|data-[\w-]+|disabled|open)\b/
/** A class that says a state (picked, on, current): its fill is the state's, not the key's. */
const STATE_CLASS = /^(?:is|has)-[\w-]+$|^(?:selected|active|on|current|checked|picked|pressed)$|-(?:selected|active|current|checked|picked|pressed)$/

/** The classes of keys outside the family that a rule at rest fills with the solid accent. */
export function handMadeMainKeys(sheets: [string, string][], keys: Set<string>): string[] {
  const out = new Set<string>()
  for (const [rel, text] of sheets) {
    if (rel.split(path.sep).join('/') === FAMILY_CSS) continue
    for (const d of scanCss(rel, text)) {
      if (!FILL_PROP.test(d.prop) || !isSolidAccent(d.value)) continue
      for (const s of d.selectors) {
        if (MOMENT.test(strip(s))) continue
        const last = strip(compoundsOf(s.trim()).at(-1) ?? '')
        if (STATE_ATTR.test(last)) continue
        const classes = [...last.matchAll(/\.([\w-]+)/g)].map((m) => m[1]!)
        // The family's own key drawn in a scope (a card's answer key) is the family's.
        if (classes.includes('btn') || classes.some((c) => STATE_CLASS.test(c))) continue
        for (const c of classes) if (keys.has(c)) out.add(c)
      }
    }
  }
  return [...out].sort()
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

/**
 * Keys still filled with the accent by hand, each with what it is. Only ever delete a name: make the
 * key `btn btn-primary` (an icon alone `btn btn-icon btn-primary`) and drop its rule.
 */
const STILL_HAND_MADE: Record<string, string> = {
  'ask-walnut-drawer-new': "the browser side panel's New key, in the drawer's head: it keeps the extension's amber",
  'cal-month-daynum': "today's number in the month grid, pressed to open the day: the mark of today, not an action",
  'mic-chevron-badge': "the mic's 22 px badge that opens the last dictation's menu: a mark on the mic key, an icon and no words",
  'session-browser-replay-play': "a browser replay's play circle, drawn over the picture",
  'voice-key': "the voice conversation bar's round talk key: the input box's key shape at the bar's size",
}

describe("a main key is the family's", () => {
  it('finds a main key drawn by hand, and passes a state, a moment, a tint and the family', () => {
    const keys = new Set(['x-save', 'x-tab', 'x-turn-on', 'btn-primary'])
    const found = (css: string, file = 'a.css') => handMadeMainKeys([[file, css]], keys)
    expect(found('.x-save { padding: 3px 10px; background: var(--accent-fill); color: var(--on-accent); }')).toEqual(['x-save'])
    expect(found('.x-pane .x-save { background-color: var(--accent) !important; }')).toEqual(['x-save'])
    expect(found('.x-save:not(:disabled) { background: var(--btn-primary-fill, var(--accent)); }')).toEqual(['x-save'])
    expect(found('.x-save { background: color-mix(in srgb, var(--accent) 86%, #000); }')).toEqual(['x-save'])
    expect(found('.x-save { background-image: linear-gradient(135deg, var(--accent), #7c3aed); }')).toEqual(['x-save'])
    expect(found(".x-save[type='submit'] { background: var(--accent-fill); }")).toEqual(['x-save'])
    expect(found('.x-turn-on { background: var(--accent-fill); }')).toEqual(['x-turn-on'])
    // A state's fill, a moment's, a tint, and a class that is on no hand-made key.
    expect(found('.x-tab.is-active { background: var(--accent-fill); }')).toEqual([])
    expect(found('.x-tab-selected { background: var(--accent-fill); }')).toEqual([])
    expect(found('.x-tab[aria-selected="true"] { background: var(--accent-fill); }')).toEqual([])
    expect(found('.x-tab[data-on] { background: var(--accent-fill); }')).toEqual([])
    expect(found('.x-save:hover { background: var(--accent-fill); }')).toEqual([])
    expect(found('.x-row:hover .x-save { background: var(--accent-fill); }')).toEqual([])
    expect(found('.x-save { background: var(--accent-subtle); }')).toEqual([])
    expect(found('.x-save { background: color-mix(in srgb, var(--accent) 8%, transparent); }')).toEqual([])
    expect(found('.x-save { background: color-mix(in srgb, var(--accent) 6%, var(--bg)); }')).toEqual([])
    expect(found('.x-dot { background: var(--accent-fill); }')).toEqual([])
    // The family's own key: in its sheet, and drawn in a scope.
    expect(found('.btn-primary { background: var(--btn-primary-fill); }', FAMILY_CSS)).toEqual([])
    expect(found('.x-card .btn.btn-primary { background: var(--btn-primary-fill); }')).toEqual([])
    expect(found('.x-card .btn-primary { background: var(--btn-primary-fill); }')).toEqual(['btn-primary'])
  })

  it('reads a key written on an anchor or a role="button" element, outside the family', () => {
    expect(otherKeyClasses('<a className="x-get" href={url}>Get</a>')).toEqual(['x-get'])
    expect(otherKeyClasses('<span role="button" tabIndex={0} className={`x-badge ${on ? "x-badge-on" : ""}`} onClick={() => a > b} />')).toEqual(['x-badge', 'x-badge-on'])
    expect(otherKeyClasses('<a className="btn btn-primary x-get" href={url}>Get</a>')).toEqual([])
    expect(otherKeyClasses('<span className="x-note">words</span><div className="x-box" />')).toEqual([])
  })

  it('no key outside the family fills itself with the accent, and the listed ones only get fewer', () => {
    const sheets: [string, string][] = [
      ...walk(WEB_SRC, ['.css']).sort().map((f): [string, string] => [path.relative(WEB_SRC, f), fs.readFileSync(f, 'utf8')]),
      ...pluginStyles(),
    ]
    const keys = bareKeyClasses()
    for (const file of keyFiles()) for (const c of otherKeyClasses(fs.readFileSync(file, 'utf8'))) keys.add(c)
    // The input box's send key and a field's keys are their own controls (standard.md, "Inputs").
    for (const own of ['wn-input-send', 'wn-field-key']) keys.delete(own)
    const found = handMadeMainKeys(sheets, keys)
    const listed = Object.keys(STILL_HAND_MADE)
    expect(found.filter((c) => !listed.includes(c)), "a main key drawn by hand: make it `btn btn-primary` and drop its rule").toEqual([])
    expect(listed.filter((c) => !found.includes(c)), 'no longer drawn by hand: delete its line from STILL_HAND_MADE').toEqual([])
  })
})
