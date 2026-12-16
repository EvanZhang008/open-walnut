/**
 * The accent tint is a token: `--accent-subtle` under what is selected, current, on or dropped on, and
 * `--accent-subtle-hover` for its stronger step (standard.md, "Tokens": Accent). No stylesheet mixes a
 * tint of its own.
 *
 * 2026-12-11 UI audit: 48 fills mixed the accent with transparent by hand at nine strengths (6, 7, 8,
 * 9, 10, 11, 12, 14 and 16 %): the open conversation of the Org list at 12 %, a turn's selected file at
 * 10 % and its selected turn at 14 %, the notes tree's selected note at 12 %, six drop targets from 7 to
 * 12 %, a link's hover at 8 % here and 12 % there. The token is 8 % in the light theme and 12 % in the
 * dark one, so a hand-mixed 8 % was also the wrong strength in the dark theme.
 *
 * The class, in web/src and the shipped plugins: a `background` (or `background-color`) that mixes
 * `var(--accent)` with `transparent` at 6 % to 16 %, or that writes the token with a fallback mix.
 * The steps of a flash animation are not a resting fill and are left out. A stronger highlight (20 %
 * and more) and a tint mixed into a surface colour (an opaque fill, `var(--bg)`) are other things.
 *
 * And the tint is a state's fill, never the pointer's: under the pointer a fill is the grey
 * (`--bg-hover`). 2026-12-16 UI audit: thirty controls (a task card, a search result, the usage
 * table's rows, the health rows, the mic and + keys, a dozen hand-made text keys) answered the
 * pointer in the accent tint, as the menus did before the user picked the grey for them
 * (2026-12-15). The class, in the stylesheets of web/src (a plugin's styles are not scanned here): a
 * fill (`background`, `background-color`, or a custom property a fill is painted from) holding
 * `--accent-subtle` or `--accent-subtle-hover`, in a rule with `:hover`, where neither the element
 * under the pointer nor the element painted carries a state (a state class, or an ARIA or data state
 * that is not false). What is tinted at rest and steps up under the pointer is listed below with what
 * it is. The keyboard's own mark (`:focus-visible`) is not the pointer's and is not read.
 *
 * The same for words: under the pointer a key's words or icon turn `--fg`, and only a link's words
 * turn the accent, with an underline. 2026-12-16 UI audit: forty-six hover rules turned words or an
 * icon accent; the composer's mic and send caret, a dozen fold keys and seven bordered keys among
 * them read as switched on, while the family's keys (`.btn-icon`, `.btn-round`) turn `--fg`. The
 * class: a `color` holding `--accent`, `--accent-text` or `--accent-hover` in a rule with `:hover`
 * and no state on the element under the pointer or the one painted, unless the rule underlines
 * (`text-decoration` or `text-decoration-line` with `underline`) or paints an `a` element. The
 * underline is read in the hover rule itself, so a link underlined at rest says it again there. A
 * border that turns accent under the pointer is not read here.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { walk, scanCss, type Decl } from './css-scan'
import { WEB_SRC, pluginStyles } from './ui-standard-scan'

const MIX = /color-mix\(in srgb, var\(--accent\) (\d+(?:\.\d+)?)%, transparent\)/g
const FALLBACK = /var\(--accent-subtle(?:-hover)?\s*,/
const isFill = (d: Decl) => d.prop === 'background' || d.prop === 'background-color'
const isKeyframeStep = (d: Decl) => d.selectors.every((s) => /^(?:\d+(?:\.\d+)?%|from|to)$/.test(s.trim()))

/** `file:line selector` of every fill that mixes its own accent tint. */
export function ownAccentTints(sheets: [string, string][]): string[] {
  const out: string[] = []
  for (const [rel, text] of sheets) {
    for (const d of scanCss(rel, text)) {
      if (!isFill(d) || isKeyframeStep(d)) continue
      const own = [...d.value.matchAll(MIX)].some((m) => Number(m[1]) >= 6 && Number(m[1]) <= 16)
      if (own || FALLBACK.test(d.value)) out.push(`${rel}:${d.line} ${d.selectors.join(', ')}`)
    }
  }
  return out
}

describe('the accent tint is the token', () => {
  it('finds a hand-mixed tint and passes the token, a flash step and a stronger highlight', () => {
    const mix = (n: number) => `color-mix(in srgb, var(--accent) ${n}%, transparent)`
    expect(ownAccentTints([['a.css', `.row.is-selected { background: ${mix(12)}; }`]])).toEqual(['a.css:1 .row.is-selected'])
    expect(ownAccentTints([['a.css', `.drop-over { background-color: ${mix(7)}; }`]])).toEqual(['a.css:1 .drop-over'])
    expect(ownAccentTints([['a.css', `.head.drop { background: linear-gradient(${mix(12)}, ${mix(12)}), var(--bg); }`]])).toEqual(['a.css:1 .head.drop'])
    expect(ownAccentTints([['a.css', `.chip:hover { background: var(--accent-subtle, ${mix(12)}); }`]])).toEqual(['a.css:1 .chip:hover'])
    expect(ownAccentTints([['a.css', '.row.is-selected { background: var(--accent-subtle); }\n.row.is-selected:hover { background: var(--accent-subtle-hover); }']])).toEqual([])
    expect(ownAccentTints([['a.css', `@keyframes flash { 0%, 20% { background-color: ${mix(12)}; } 100% { background-color: transparent; } }`]])).toEqual([])
    expect(ownAccentTints([['a.css', `.find-hit { background: ${mix(28)}; }\n.panel { background: ${mix(5)}; }\n.line { border-color: ${mix(12)}; }`]])).toEqual([])
    expect(ownAccentTints([['a.css', '.card.is-over { background: color-mix(in srgb, var(--accent) 8%, var(--bg)); }']])).toEqual([])
  })

  it('no stylesheet mixes an accent tint of its own', () => {
    const sheets: [string, string][] = [
      ...walk(WEB_SRC, ['.css']).sort().map((f) => [path.relative(WEB_SRC, f), fs.readFileSync(f, 'utf8')] as [string, string]),
      ...pluginStyles().map(([f, text]) => [path.relative(WEB_SRC, f), text] as [string, string]),
    ]
    expect(sheets.length).toBeGreaterThan(100)
    expect(ownAccentTints(sheets), 'write `background: var(--accent-subtle)` (or `--accent-subtle-hover` for the stronger step)').toEqual([])
  })
})

const TINT = /var\(--accent-subtle(?:-hover)?\)/
const STATE_CLASS = /^(?:is-)?(?:selected|active|on|current|open|dragging|focused)$|(?:-|--)(?:selected|active|current|focused|target)$/
const STATE_ATTR = /\[(?:aria-(?:selected|pressed|checked|current|expanded)|data-(?:on|current|active|open))(?:\]|[~|^$*]?=(?!['"]?false))/
/** A selector's compounds, split at the combinators outside brackets and parentheses. */
function compounds(selector: string): string[] {
  const out: string[] = []
  let depth = 0
  let from = 0
  for (let i = 0; i < selector.length; i++) {
    const ch = selector[i]
    if (ch === '(' || ch === '[') depth++
    else if (ch === ')' || ch === ']') depth--
    else if (depth === 0 && ' >+~'.includes(ch)) { out.push(selector.slice(from, i)); from = i + 1 }
  }
  out.push(selector.slice(from))
  return out.map((c) => c.trim()).filter(Boolean)
}
const hasState = (compound: string) => [...compound.matchAll(/\.([\w-]+)/g)].some((m) => STATE_CLASS.test(m[1])) || STATE_ATTR.test(compound)

/** Tints under the pointer that stay, each with what it is. `file | selector`. */
const POINTER_TINTS: Record<string, string> = {
  'styles/globals.css | .markdown-body a.task-link:hover': 'a task link is an accent chip at rest: the pointer takes it to the stronger step',
  'styles/globals.css | .chat-tool-block-result a.task-link:hover': 'a task link is an accent chip at rest: the pointer takes it to the stronger step',
  'styles/globals.css | .chat-tool-block-pre a.task-link:hover': 'a task link is an accent chip at rest: the pointer takes it to the stronger step',
  'styles/globals.css | .notes-editor .tiptap a.task-link:hover': 'a task link is an accent chip at rest: the pointer takes it to the stronger step',
  'styles/globals.css | .task-group-header:hover': 'a header tinted at rest: the stronger step',
  'styles/globals.css | .task-group-header:disabled:hover': 'a header tinted at rest, kept as it is while off',
  'styles/thread-stack-page.css | .thread-quote-head:hover': 'a header tinted at rest: the stronger step',
  'styles/globals.css | .todo-tier-resize-handle:hover': 'a resize handle lights in the accent, as it does while dragged',
  'styles/globals.css | .global-notes-resize-handle:hover': 'a resize handle lights in the accent, as it does while dragged',
  'styles/globals.css | .chat-tool-block-header:hover': 'in the chat, where the accent tint is the chat’s own grey, over a header filled at rest',
  'styles/globals.css | .chat-tool-group-toggle:hover': 'in the chat, where the accent tint is the chat’s own grey, over a key filled at rest',
}

/** `file | selector` of every rule that fills with the accent tint under the pointer alone. */
export function pointerAccentTints(sheets: [string, string][]): string[] {
  const out: string[] = []
  for (const [rel, text] of sheets) {
    for (const d of scanCss(rel, text)) {
      if (!(isFill(d) || d.prop.startsWith('--')) || !TINT.test(d.value)) continue
      for (const sel of d.selectors) {
        const parts = compounds(sel.replace(/:not\([^()]*\)/g, ''))
        const hovered = parts.filter((c) => c.includes(':hover'))
        if (!hovered.length) continue
        // A state counts on the element under the pointer or on the one painted, not on an ancestor.
        if ([...hovered, parts[parts.length - 1]].some(hasState)) continue
        out.push(`${rel} | ${sel}`)
      }
    }
  }
  return out
}

describe('the accent tint is a state’s fill, never the pointer’s', () => {
  it('finds a tint under the pointer alone, and passes the grey and a state that also holds under the pointer', () => {
    expect(pointerAccentTints([['a.css', '.card:hover { background: var(--accent-subtle); }']])).toEqual(['a.css | .card:hover'])
    expect(pointerAccentTints([['a.css', '.key:hover:not(:disabled), .key.active:not(:disabled) { background-color: var(--accent-subtle); }']])).toEqual(['a.css | .key:hover:not(:disabled)'])
    expect(pointerAccentTints([['a.css', '.table tbody tr:hover td { background: var(--accent-subtle-hover); }']])).toEqual(['a.css | .table tbody tr:hover td'])
    expect(pointerAccentTints([['a.css', '.card:hover { background: var(--bg-hover); }\n.card.is-selected, .card.is-selected:hover { background: var(--accent-subtle); }']])).toEqual([])
    expect(pointerAccentTints([['a.css', ".tab[aria-selected='true']:hover, .row--selected:hover, .btn[data-on='true']:hover, .handle.dragging { background: var(--accent-subtle); }"]])).toEqual([])
    // A row that is not the selected one is still only under the pointer.
    expect(pointerAccentTints([['a.css', '.row:not(.is-selected):hover { background: var(--accent-subtle); }']])).toEqual(['a.css | .row:not(.is-selected):hover'])
    // A fill painted from a custom property, a layered fill, an important one.
    expect(pointerAccentTints([['a.css', '.row:hover { --row-fill: var(--accent-subtle); }\n.chip:hover { background: linear-gradient(var(--accent-subtle), var(--accent-subtle)), var(--bg); }\n.key:hover { background: var(--accent-subtle) !important; }']])).toEqual(['a.css | .row:hover', 'a.css | .chip:hover', 'a.css | .key:hover'])
    // A state on an ancestor, or a state that is false, is no state of the row.
    expect(pointerAccentTints([['a.css', ".panel.open .row:hover { background: var(--accent-subtle); }\n.row[aria-selected='false']:hover { background: var(--accent-subtle); }"]])).toEqual(['a.css | .panel.open .row:hover', "a.css | .row[aria-selected='false']:hover"])
    // The pointer on a parent of a row that carries the state: the state's fill.
    expect(pointerAccentTints([['a.css', '.item:hover > .row[data-current="true"] { background: var(--accent-subtle); }\n.task-focused:hover { --row-fill: var(--accent-subtle); }']])).toEqual([])
  })

  it('no stylesheet of web/src fills with the tint under the pointer alone', () => {
    const sheets = walk(WEB_SRC, ['.css']).sort().map((f) => [path.relative(WEB_SRC, f).split(path.sep).join('/'), fs.readFileSync(f, 'utf8')] as [string, string])
    const found = pointerAccentTints(sheets)
    expect(found.filter((g) => !(g in POINTER_TINTS)), 'Under the pointer a fill is `background: var(--bg-hover)`; the accent tint is for what is selected, current, on or dropped on. Split a rule that names the pointer and a state together. If the element is tinted at rest, list it in POINTER_TINTS with what it is').toEqual([])
    expect(Object.keys(POINTER_TINTS).filter((k) => !found.includes(k)), 'a listed tint no longer exists: remove its line').toEqual([])
  })
})

const ACCENT_WORDS = /var\(--accent(?:-text|-hover)?\)/
/** Accent words under the pointer that are no link, each with what it is. `file | selector`. */
const POINTER_ACCENT_WORDS: Record<string, string> = {
  'styles/globals.css | .task-checkbox:hover': 'a task’s status mark: a mark in the statuses’ colours, with no words',
  'styles/globals.css | .task-status-todo:hover': 'a task’s status mark: a press starts the task, and in progress is the accent',
  'styles/globals.css | .task-status-in_progress:hover': 'a task in progress wears the accent at rest: its status’s colour, kept under the pointer',
  'styles/globals.css | .model-picker-refresh.model-picker-refresh-refreshing:hover': 'the refresh key while it refreshes: its state’s colour, kept under the pointer',
}

/** `file | selector` of every rule that turns words accent under the pointer alone and is no link. */
export function pointerAccentWords(sheets: [string, string][]): string[] {
  const out: string[] = []
  for (const [rel, text] of sheets) {
    const decls = scanCss(rel, text)
    const ruleOf = (d: Decl) => `${d.atRules.join('|')}|${d.selectors.join(',')}`
    decls.forEach((d, i) => {
      if (d.prop !== 'color' || !ACCENT_WORDS.test(d.value)) return
      // The declarations of the same rule stand next to each other.
      let from = i
      while (from > 0 && ruleOf(decls[from - 1]) === ruleOf(d)) from--
      let to = i
      while (to + 1 < decls.length && ruleOf(decls[to + 1]) === ruleOf(d)) to++
      const underlines = decls.slice(from, to + 1).some((o) => /^text-decoration(?:-line)?$/.test(o.prop) && /\bunderline\b/.test(o.value))
      if (underlines) return
      for (const sel of d.selectors) {
        const parts = compounds(sel.replace(/:not\([^()]*\)/g, ''))
        const hovered = parts.filter((c) => c.includes(':hover'))
        if (!hovered.length) continue
        const painted = parts[parts.length - 1]
        if ([...hovered, painted].some(hasState) || /^a(?![\w-])/.test(painted)) continue
        out.push(`${rel} | ${sel}`)
      }
    })
  }
  return out
}

describe('accent words under the pointer are a link’s', () => {
  it('finds a key whose words turn accent, and passes the text colour, a link that underlines, an anchor and a state', () => {
    expect(pointerAccentWords([['a.css', '.fold:hover { color: var(--accent); }']])).toEqual(['a.css | .fold:hover'])
    expect(pointerAccentWords([['a.css', '.key:hover:not(:disabled) { border-color: var(--accent); color: var(--accent-text); }']])).toEqual(['a.css | .key:hover:not(:disabled)'])
    expect(pointerAccentWords([['a.css', '.card:hover .card-open { color: var(--accent-hover); }']])).toEqual(['a.css | .card:hover .card-open'])
    expect(pointerAccentWords([['a.css', '.fold:hover { color: var(--fg); }\n.fold.is-open:hover, .tab[aria-selected="true"]:hover { color: var(--accent); }']])).toEqual([])
    // A link underlines, in the same rule; an anchor is a link by its element.
    expect(pointerAccentWords([['a.css', '.title:hover { color: var(--accent); text-decoration: underline; }\n.part:hover { text-decoration-line: underline; color: var(--accent-text); }\na:hover, .list a:hover { color: var(--accent-hover); }']])).toEqual([])
    // An underline taken off, a decoration colour alone, and a class that only starts with "a" are no link.
    expect(pointerAccentWords([['a.css', '.k:hover { color: var(--accent); text-decoration: none; }\n.p:hover { color: var(--accent); text-decoration-color: currentColor; }\nabbr:hover { color: var(--accent); }']])).toEqual(['a.css | .k:hover', 'a.css | .p:hover', 'a.css | abbr:hover'])
    // The next rule's underline is not this rule's.
    expect(pointerAccentWords([['a.css', '.k:hover { color: var(--accent); }\n.l:hover { text-decoration: underline; }']])).toEqual(['a.css | .k:hover'])
    // At rest, or under the keys alone, the accent is not the pointer's.
    expect(pointerAccentWords([['a.css', '.link { color: var(--accent-text); }\n.key:focus-visible { color: var(--accent); }']])).toEqual([])
  })

  it('no stylesheet of web/src turns a key’s words accent under the pointer', () => {
    const sheets = walk(WEB_SRC, ['.css']).sort().map((f) => [path.relative(WEB_SRC, f).split(path.sep).join('/'), fs.readFileSync(f, 'utf8')] as [string, string])
    const found = pointerAccentWords(sheets)
    expect(found.filter((g) => !(g in POINTER_ACCENT_WORDS)), 'Under the pointer a key’s words are `color: var(--fg)`. Words in a line of text that open something (a title, a name, an id) are a link: keep the accent and write `text-decoration: underline` in the same rule. Split a rule that names the pointer and a state together').toEqual([])
    expect(Object.keys(POINTER_ACCENT_WORDS).filter((k) => !found.includes(k)), 'a listed rule no longer exists: remove its line').toEqual([])
  })
})
