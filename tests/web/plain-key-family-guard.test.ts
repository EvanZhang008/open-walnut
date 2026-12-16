/**
 * A plain key of words is the family's (standard.md, the button family: "`.btn`: any action (Save
 * draft, Edit, Retry)", small `btn-sm` in a row, a toolbar or a popover, dense `btn-sm btn-dense` on
 * a line of text or beside 24 px keys). One drawn by hand as a capsule with a hairline copies the
 * shape and misses the rest: the family's two small heights, its fill on every surface, its off
 * look, its focus ring and on a phone the 44 px tap.
 *
 * 2026-12-16 UI audit: over fifty classes drew a capsule with a hairline of their own on a
 * `<button>` (padding from 0 6 px to 6 px 12 px, three font sizes, heights of 18, 20, 22, 24, 26,
 * 28, 32 and 34 px or none, six fills). Twenty-six keys of words in eighteen files are the family's now: a
 * hidden event's Show, a fallback notice's Start on, the engine settings' Done and Copy path, an
 * SSH step's Copy, a letter's action keys, the find bar's Retry, a passage comment's Cancel and a
 * comment's Discard, a project's Use global defaults, the quick bar's Retry now, a pending diff
 * comment's Copy and Remove, a taskbar card's Open, a wait's No limit, the task pane's Complete,
 * Delete, Add and Open session, a code source's Make it a git worktree source, a workspace
 * setup's run keys.
 *
 * The class, read from the CSS and the TSX: a class written on a `<button>`, an `<a>` or a
 * `role="button"` element outside the family that rules at rest, outside the family's own sheet,
 * give both a hairline (a border that draws a line, shorthand or longhand, or an inset shadow of a
 * pixel or two) and the capsule corner (`--radius-full`, or a literal 999px). A state's look and a moment's are not the key at rest (key-rest-scan.ts). The
 * ones still drawn by hand are listed, and the list only gets shorter: menu triggers, chips that
 * show a state, keys that float over a document or a picture, and keys not moved yet.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { walk, scanCss } from './css-scan'
import { keysAtRest, otherKeyClasses } from './key-rest-scan'
import { WEB_SRC, FAMILY_CSS, pluginStyles, bareKeyClasses, keyFiles } from './ui-standard-scan'

/** A hairline: a border that draws a line (shorthand or longhand), or an inset shadow of a pixel or two used as one. */
function drawsEdge(prop: string, value: string): boolean {
  const v = value.replace(/\s*!important$/, '').trim()
  if (prop === 'border') return !/^(none|0|0px)(\s|$)/.test(v) && !/(^|\s)transparent$/.test(v)
  if (prop === 'border-width') return !/^(0|0px)$/.test(v)
  if (prop === 'border-style') return !/^(none|hidden)$/.test(v)
  if (prop === 'box-shadow') return /\binset\s+0\s+0\s+0\s+(0\.5|1|1\.5|2)px\b/.test(v)
  return false
}
/** The capsule corner: the token, or the literal it stands for. */
const isCapsule = (prop: string, value: string) => prop === 'border-radius' && /var\(--radius-full\b|\b9{3,4}px\b/.test(value)

/** The classes of keys outside the family that rules at rest draw as a capsule with a hairline. */
export function handMadeCapsules(sheets: [string, string][], keys: Set<string>): string[] {
  const edge = new Set<string>()
  const capsule = new Set<string>()
  for (const [rel, text] of sheets) {
    if (rel.split(path.sep).join('/') === FAMILY_CSS) continue
    for (const d of scanCss(rel, text)) {
      const into = drawsEdge(d.prop, d.value) ? edge : isCapsule(d.prop, d.value) ? capsule : undefined
      if (!into) continue
      for (const s of d.selectors) for (const c of keysAtRest(s, keys)) into.add(c)
    }
  }
  return [...edge].filter((c) => capsule.has(c)).sort()
}

/**
 * Keys still drawn as a capsule with a hairline by hand. Only ever delete a name: make the key
 * `btn btn-sm` (`btn btn-sm btn-dense` on a line of text or beside 24 px keys; a trigger keeps its
 * caret, `btn-with-caret`) and drop its rule.
 */
const STILL_HAND_MADE: string[] = [
  'agent-search-open-session', 'attachment-retry', 'bg-task-stop', 'bs-act', 'change-card-action',
  'change-card-refresh', 'dp-trigger',
  'drawing-quiet-button', 'fb-chip', 'fmp-pick', 'fv-ask-block', 'home-board-drag',
  'kanban-card-project', 'kanban-lane-strip-more', 'launch-source-note-action',
  'mail-compose-account', 'mail-rules-picker', 'pr-card-complete', 'pr-card-refresh', 'pw-ext-addr',
  'qb-to', 'session-diff-compare-trigger', 'session-servers-strip-all',
  'session-servers-strip-others', 'session-taskbar-more', 'thread-card-quote', 'thread-half-swap',
  'thread-stack-done', 'thread-stack-done-caret', 'thread-stack-not-yet', 'thread-stack-reopen',
  'topic-thread-open', 'vd-trigger', 'wf-card-fullscreen', 'wf-script-toggle',
  'wf-transcript-toggle',
]

describe("a plain key of words is the family's", () => {
  it('finds a capsule drawn by hand, in one rule or two, and passes a state, a moment and the family', () => {
    const keys = new Set(['x-retry', 'x-tab', 'x-open'])
    const found = (css: string, file = 'a.css') => handMadeCapsules([[file, css]], keys)
    expect(found('.x-retry { padding: 2px 10px; border: 1px solid var(--border); border-radius: var(--radius-full); }')).toEqual(['x-retry'])
    expect(found('.x-pane .x-retry { border: 1px dashed currentColor !important; border-radius: var(--radius-full, 999px); }')).toEqual(['x-retry'])
    // The hairline in one rule, the corner in another.
    expect(found('.x-retry, .x-open { border-radius: var(--radius-full); }\n.x-retry { border: 1px solid var(--border-strong); }')).toEqual(['x-retry'])
    expect(found('.x-open { border-radius: 0 var(--radius-full) var(--radius-full) 0; border: 1px solid var(--border); }')).toEqual(['x-open'])
    // The hairline drawn another way: a half pixel, a tinted line, longhands, an inset shadow, a literal corner.
    expect(found('.x-retry { border: 0.5px solid var(--border); border-radius: var(--radius-full); }')).toEqual(['x-retry'])
    expect(found('.x-retry { border: 1px solid color-mix(in srgb, var(--accent) 40%, transparent); border-radius: var(--radius-full); }')).toEqual(['x-retry'])
    expect(found('.x-retry { border-width: 1px; border-style: solid; border-radius: var(--radius-full); }')).toEqual(['x-retry'])
    expect(found('.x-retry { border: 0; box-shadow: inset 0 0 0 1px var(--border-strong); border-radius: var(--radius-full); }')).toEqual(['x-retry'])
    expect(found('.x-retry { border: 1px solid var(--border); border-radius: 999px; }')).toEqual(['x-retry'])
    // No hairline, a soft corner, a state's look, a moment's, and a class that is on no hand-made key.
    expect(found('.x-retry { border-width: 0; box-shadow: 0 1px 3px rgba(0, 0, 0, 0.12); border-radius: var(--radius-full); }')).toEqual([])
    expect(found('.x-retry { border: none; border-radius: var(--radius-full); }')).toEqual([])
    expect(found('.x-retry { border: 1px solid transparent; border-radius: var(--radius-full); }')).toEqual([])
    expect(found('.x-retry { border: 1px solid var(--border); border-radius: var(--radius-sm); }')).toEqual([])
    expect(found('.x-tab.is-active { border: 1px solid var(--accent); border-radius: var(--radius-full); }')).toEqual([])
    expect(found('.x-tab[aria-pressed="true"] { border: 1px solid var(--accent); border-radius: var(--radius-full); }')).toEqual([])
    expect(found('.x-retry:hover { border: 1px solid var(--border-strong); border-radius: var(--radius-full); }')).toEqual([])
    expect(found('.x-chip { border: 1px solid var(--border); border-radius: var(--radius-full); }')).toEqual([])
    // The family's own key: in its sheet, and beside a class of its own.
    expect(found('.x-retry { border: 1px solid var(--border); border-radius: var(--radius-full); }', FAMILY_CSS)).toEqual([])
    expect(found('.x-pane .btn.x-retry { border: 1px solid var(--border); border-radius: var(--radius-full); }')).toEqual([])
  })

  it('no key outside the family draws its own capsule, and the listed ones only get fewer', () => {
    const sheets: [string, string][] = [
      ...walk(WEB_SRC, ['.css']).sort().map((f): [string, string] => [path.relative(WEB_SRC, f), fs.readFileSync(f, 'utf8')]),
      ...pluginStyles(),
    ]
    const keys = bareKeyClasses()
    for (const file of keyFiles()) for (const c of otherKeyClasses(fs.readFileSync(file, 'utf8'))) keys.add(c)
    const found = handMadeCapsules(sheets, keys)
    expect(found.filter((c) => !STILL_HAND_MADE.includes(c)), 'a key of words drawn by hand: make it `btn btn-sm` and drop its rule').toEqual([])
    expect(STILL_HAND_MADE.filter((c) => !found.includes(c)), 'no longer drawn by hand: delete its name from STILL_HAND_MADE').toEqual([])
  })
})
