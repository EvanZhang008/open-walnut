/**
 * A list's selected row is one look: the light accent fill (`--accent-subtle`) under the row's own
 * words, or its name in `--accent-text` (standard.md, "Choice controls": a list's selected row).
 *
 * 2026-12-12 UI audit: the item open beside its list was light blue in some twenty lists (mail, the
 * Org list, the thread tree, the notes tree, file history), grey with a blue bar at its edge in the
 * Inbox letters list, and solid blue under white words in the vault's list. The user's pick,
 * 2026-12-15: every one of them the light blue.
 *
 * The class, in web/src (a plugin's styles, strings in its own source, are not scanned): a
 * `background` on a row (a class named row, item, entry, node, file, opt, option or line) in a
 * selected state: a state class (selected, active, on, current, with or without `is-`,
 * or a class that ends in one) or `aria-selected` / `aria-current`. A fill that is another kind of
 * state is listed below with what it is; a new one fails here. The row the arrows are on
 * (`data-active`) is the Picked row's highlight: tests/web/list-highlight-guard.test.ts.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { walk, scanCss } from './css-scan'
import { WEB_SRC } from './ui-standard-scan'

const STATE_CLASS = /^(?:is-)?(?:selected|active|on|current)$|(?:-|--)(?:selected|active|current)$/
const STATE_ATTR = /\[aria-(?:selected|current)(?:=['"]?(?:true|page)['"]?)?\]/
const ROWISH = /(?:^|-)(?:row|item|entry|node|file|opt|option|line)(?:$|-)/
/** The selected row's fill, and its stronger step under the pointer. */
const SELECTED_FILLS = new Set(['var(--accent-subtle)', 'var(--accent-subtle-hover)'])

/** Fills on a row in a state the scan reads as selected that are another kind of state. `file | selector`. */
const KNOWN: Record<string, string> = {
  'components/common/option-label.css | :is(.qp-options .qp-option.qp-option-selected, .nfc-answer-opts .nfc-answer-opt.nfc-picked):disabled':
    'the answer picked on an ask once it is sent: an option key in the off fill, not a row of a list',
  'styles/globals.css | .qp-option-selected': 'the answer picked on an ask: an option key, opaque over its card',
  'styles/draft-v6-menus.css | .draft-v6-wm-row.is-active': 'the row the arrows or the pointer are on in the new-task menus: a highlight, not a selection',
  'styles/draft-v6-where.css | .draft-v6-wc-item.is-on': 'the parents of the folder being browsed, in the quiet fill of a path; the folder itself is the light accent',
  'styles/globals.css | .stt-model-row-active': 'the speech model in use: a settings row marked in the success tint',
  'styles/globals.css | .session-diff-tree-file.is-selected': 'the changed-files tree keeps its stronger fill and bold name: among its coloured names the light fill was hard to find (the design review of 2026-12-12, said to the user with the question)',
  "styles/phone-settings.css | .app-shell-navigation .settings-container .settings-layout[data-phone-settings] .settings-nav-item[aria-current='page']":
    'the phone’s settings list is a list of links to pages: no page is open beside it',
  'styles/trigger-picker.css | .trigger-picker-option[aria-selected="true"]': 'a browse list: aria-selected is the row the arrows are on (the Picked row’s highlight)',
  'styles/walnut-agent.css | .ask-walnut-agent-item.is-selected': 'the Walnut agent’s own accent (--walnut-accent) at the same light strength',
  'styles/walnut-agent.css | .ask-walnut-drawer-item.is-selected': 'the Walnut agent’s own accent (--walnut-accent) at the same light strength',
}

/** The last compound of a selector with its `:not(...)` taken out: the element the rule paints. */
function painted(selector: string): string {
  let depth = 0
  let cut = 0
  for (let i = 0; i < selector.length; i++) {
    const ch = selector[i]
    if (ch === '(') depth++
    else if (ch === ')') depth--
    else if (depth === 0 && ' >+~'.includes(ch)) cut = i + 1
  }
  return selector.slice(cut).replace(/:not\([^()]*\)/g, '')
}

/** `file | selector` of every fill on a selected row that is not the light accent fill. */
export function ownSelectedFills(sheets: [string, string][]): string[] {
  const out: string[] = []
  for (const [rel, text] of sheets) {
    for (const d of scanCss(rel, text)) {
      if (d.prop !== 'background' && d.prop !== 'background-color') continue
      if (SELECTED_FILLS.has(d.value)) continue
      for (const sel of d.selectors) {
        const last = painted(sel)
        const classes = [...last.matchAll(/\.([\w-]+)/g)].map((m) => m[1])
        const selected = classes.some((c) => STATE_CLASS.test(c)) || STATE_ATTR.test(last)
        if (selected && classes.some((c) => ROWISH.test(c))) out.push(`${rel} | ${sel}`)
      }
    }
  }
  return out
}

describe('a list’s selected row is the light accent fill', () => {
  it('finds a grey row with a bar, a solid row and an ARIA row, and passes the light fill and other states', () => {
    expect(ownSelectedFills([['a.css', '.inbox-row.inbox-selected { background: var(--bg-secondary); box-shadow: inset 2px 0 var(--accent); }']])).toEqual(['a.css | .inbox-row.inbox-selected'])
    expect(ownSelectedFills([['a.css', '.vault-row.on { background: var(--accent-fill); color: var(--on-accent); }']])).toEqual(['a.css | .vault-row.on'])
    expect(ownSelectedFills([['a.css', ".list .note-item[aria-selected='true'] { background-color: var(--bg-tertiary); }"]])).toEqual(["a.css | .list .note-item[aria-selected='true']"])
    expect(ownSelectedFills([['a.css', '.task-row--selected, .task-row.is-current { background: #eef; }']])).toEqual(['a.css | .task-row--selected', 'a.css | .task-row.is-current'])
    expect(ownSelectedFills([['a.css', '.tree-file.is-selected { background: color-mix(in srgb, var(--accent) 18%, transparent); }']])).toEqual(['a.css | .tree-file.is-selected'])
    // The light fill, its stronger step under the pointer, and a selected row that sets no fill.
    expect(ownSelectedFills([['a.css', '.mail-row.selected { background: var(--accent-subtle); }\n.mail-row.selected:hover { background: var(--accent-subtle-hover); }\n.mail-row.selected { color: var(--fg); }']])).toEqual([])
    // Not a selected state: the pointer, the arrows, a row that is not the selected one.
    expect(ownSelectedFills([['a.css', ".menu-row:hover { background: var(--bg-hover); }\n.pick-row[data-active='true'] { background: var(--bg-hover); }\n.mail-row:not(.selected) { background: var(--bg); }"]])).toEqual([])
    // Not a row: a card, a tab, a key.
    expect(ownSelectedFills([['a.css', '.plan-card.is-selected { background: var(--card-bg); }\n.tab.active { background: var(--bg-tertiary); }']])).toEqual([])
  })

  it('no stylesheet fills a selected row with a look of its own', () => {
    const sheets = walk(WEB_SRC, ['.css']).sort().map((f) => [path.relative(WEB_SRC, f).split(path.sep).join('/'), fs.readFileSync(f, 'utf8')] as [string, string])
    expect(sheets.length).toBeGreaterThan(100)
    const found = ownSelectedFills(sheets)
    expect(found.filter((g) => !(g in KNOWN)), 'A selected row with a fill of its own: write `background: var(--accent-subtle)` and keep its words the row’s own (or its name in `--accent-text`). If the state is another kind (a highlight, an option key), list it in KNOWN with what it is').toEqual([])
    expect(Object.keys(KNOWN).filter((k) => !found.includes(k)), 'a listed fill no longer exists: remove its line').toEqual([])
  })
})
