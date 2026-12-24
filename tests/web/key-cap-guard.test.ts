/**
 * A key named in a line of words is the family's key cap: `<kbd className="wn-key">`
 * (overlay-family.css; standard.md, "The button family", after the keyboard-only rule).
 *
 * 2026-12-24, the UI audit, measured in the page: the family's cap is 11 px, weight 500, the muted
 * grey, no fill, a 1 px hairline, a 4 px corner, 18 px tall. Beside it the composer's recall line
 * drew its arrows 12 px, weight 400, filled grey, 17 px tall; an empty state drew its key in a
 * monospace face on a grey fill, 14 px tall; the browser extension's install steps drew bare
 * monospace letters at 13 px with no cap at all, one `<kbd>` per key of a chord. menu-row-family
 * holds the caps of a menu's foot to the family; this holds every other `<kbd>`.
 *
 * The class, two ways in:
 *  1. a `<kbd>` in the TSX carries `wn-key`, or its file and classes are in OWN_CAPS with why;
 *  2. a rule whose selector ends on a `kbd` element and gives it an edge, a fill, a corner or a
 *     shadow is the family's own (overlay-family.css), or it is in OWN_RULES with why.
 *
 * What it cannot see: a key drawn in a `<span>`, a cap whose class is built in script, and the
 * look a class of OWN_CAPS draws (each is its own kind, named below).
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { scanCss, walk } from './css-scan'
import { openingTags } from './jsx-scan'
import { WEB_SRC } from './ui-standard-scan'

const FAMILY = 'wn-key'
const FAMILY_CSS = 'styles/overlay-family.css'

/** `file: classes` of a `<kbd>` that is not the family's cap, and why it is another kind. */
const OWN_CAPS: Record<string, string> = {
  'components/chat/ClassicDrawingPad.tsx: wn-keyboard-only': "a tool's letter inside its own key's label: words of that key, and a key holds no cap",
  'components/chat/MentionPalette.tsx: wn-keyboard-only': "the Return sign that opens a group's verb line: the line's own type, no cap",
  'components/common/NotificationToaster.tsx: notification-toast-kbd wn-keyboard-only': "the shortcut inside the Undo key's label: words of that key",
  'components/sessions/PromptCards.tsx: prompt-key wn-keyboard-only': "a choice's number on its own key: its edge follows the key's colour, white on a primary key",
  'components/sessions/ThreadPathBar.tsx: (bare)': "the Threads path bar's keys, drawn by its owner's sheet (tree-split.css)",
  'keyboard/ShortcutHint.tsx: shortcut-hint': 'a control\'s key shown over it while the modifier is held: a floating badge',
  'keyboard/ShortcutKeys.tsx: (bare)': 'the table of keys in the shortcuts help and in Settings: the key is the content, a larger filled cap',
  'pages/MainPage.tsx: (bare)': "a column's jump number, a large cap drawn while the modifier is held",
  'pages/MainPage.tsx: session-jump-badge-last': "the jump badge's second key, as its first",
}

/** `file: selectors` of a rule that draws a `kbd` box outside the family's sheet, and why. */
const OWN_RULES: Record<string, string> = {
  'styles/keyboard-shortcuts.css: .shortcuts-help kbd, .shortcuts-settings .shortcuts-help-keys kbd, .session-jump-badge kbd': 'the shortcuts table and the jump badge: the key is the content (22 px, filled, a 2 px foot)',
  'styles/keyboard-shortcuts.css: .session-jump-badge kbd': "the jump badge's large cap over a column",
  'styles/keyboard-shortcuts.css: .session-jump-badge kbd.session-jump-badge-last': "the jump badge's second key",
  'styles/keyboard-shortcuts.css: .main-page-session-column.is-current .session-jump-badge kbd:not(.session-jump-badge-last)': "the current column's jump badge in the accent",
  'styles/tree-split.css: .tree-path-hint kbd': "the Threads path bar's keys: its owner's sheet",
}

const classesOf = (tag: string): string[] => (/className=\{?\s*["'`]([^"'`]*)["'`]/.exec(tag)?.[1] ?? '').split(/\s+/).filter(Boolean)

/** `file: classes` of every `<kbd>` that does not carry the family's class. */
export function otherCaps(files: [string, string][]): string[] {
  const out = new Set<string>()
  for (const [rel, src] of files) {
    if (!src.includes('<kbd')) continue
    for (const tag of openingTags(src, 'kbd')) {
      const classes = classesOf(tag)
      if (!classes.includes(FAMILY)) out.add(`${rel}: ${classes.join(' ') || '(bare)'}`)
    }
  }
  return [...out].sort()
}

const BOX = /^(background(-color|-image)?|border(-(top|right|bottom|left))?(-(color|width|style))?|border(-(top|bottom)-(left|right))?-radius|box-shadow)$/
const NONE = /^(none|0|0px|transparent|inherit|initial|unset)(\s*!important)?$/
/** The selector's last compound names the `kbd` element. */
const endsOnKbd = (selector: string) => /(^|[^\w.#-])kbd(?![\w-])/.test(selector.trim().split(/[\s>+~]+/).pop() ?? '')

/** `file: selectors` of every rule outside the family's sheet that draws a `kbd` a box of its own. */
export function ownKbdBoxes(sheets: [string, string][]): string[] {
  const out = new Set<string>()
  for (const [rel, text] of sheets) {
    if (rel === FAMILY_CSS) continue
    for (const d of scanCss(rel, text)) {
      if (!BOX.test(d.prop) || NONE.test(d.value.trim())) continue
      const selectors = d.selectors.map((s) => s.trim())
      if (selectors.some(endsOnKbd)) out.add(`${rel}: ${selectors.join(', ')}`)
    }
  }
  return [...out].sort()
}

const read = (exts: string[]) => walk(WEB_SRC, exts).sort().map((f) => [path.relative(WEB_SRC, f).split(path.sep).join('/'), fs.readFileSync(f, 'utf8')] as [string, string])

describe('a key named in a line of words is the family key cap', () => {
  const caps = otherCaps(read(['.tsx']))
  const boxes = ownKbdBoxes(read(['.css']))

  it('finds a bare cap, a cap with a class of its own and a kbd box, and passes the family', () => {
    expect(otherCaps([['a.tsx', 'const a = <p>press <kbd>K</kbd> or <kbd className="my-key">J</kbd></p>']])).toEqual(['a.tsx: (bare)', 'a.tsx: my-key'])
    expect(otherCaps([['a.tsx', 'const a = <p><kbd className="wn-key">K</kbd><kbd className={`qb-key wn-key`}>J</kbd></p>']])).toEqual([])
    expect(ownKbdBoxes([['a.css', '.hint kbd { border: 1px solid var(--border); background: var(--bg-secondary); }']])).toEqual(['a.css: .hint kbd'])
    expect(ownKbdBoxes([['a.css', '.hint kbd { margin-right: 3px; font: inherit; border: none; background: none; }\n.kbd-row { border: 1px solid red; }']])).toEqual([])
    expect(ownKbdBoxes([[FAMILY_CSS, 'html kbd.wn-key { border: 1px solid var(--border); }']])).toEqual([])
  })

  it('every kbd in the app carries wn-key, or is listed with why', () => {
    expect(caps.filter((key) => !OWN_CAPS[key]), 'a key in words is <kbd className="wn-key">; another kind of key joins OWN_CAPS with why').toEqual([])
  })

  it('no sheet but the family\'s draws a kbd a box, but the listed ones', () => {
    expect(boxes.filter((key) => !OWN_RULES[key]), 'the cap is drawn once, in overlay-family.css (.wn-key); write the class on the kbd and drop the rule').toEqual([])
  })

  it('the lists hold nothing that is gone', () => {
    expect(Object.keys(OWN_CAPS).filter((key) => !caps.includes(key))).toEqual([])
    expect(Object.keys(OWN_RULES).filter((key) => !boxes.includes(key))).toEqual([])
  })

  it('the family draws its cap', () => {
    const family = fs.readFileSync(path.join(WEB_SRC, FAMILY_CSS), 'utf8')
    expect(family).toMatch(/html \.wn-key \{[^}]*border: 1px solid var\(--border\);[^}]*background: transparent;/)
  })
})
