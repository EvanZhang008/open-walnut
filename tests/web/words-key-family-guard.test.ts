/**
 * A key of blue words is the family's link key (standard.md, the button family: "`.btn-link`: an
 * action inside text or at a row's end, `--accent-text`, no box, underline on hover"; in a sentence
 * `.btn-link-inline`). One drawn by hand copies its look and misses what the family gives: the off
 * words, the focus ring, and on a phone the 44 px tap (buttons.css gives it to `.btn` alone).
 *
 * 2026-12-13, a walk of every Settings pane at a phone's width with a finger: Calendar's "Show all"
 * and "Hide all" took a 49x17 and a 43x17 tap, a host card's "Details" 37x18. Each was a `<button>`
 * with a class of its own drawn as blue words. Settings held eleven such keys; they are the
 * family's link key now.
 *
 * The class, read from the CSS and the TSX (words-key-scan.ts): a rule at rest that draws blue words
 * with no fill on a class written on a `<button>` outside the family.
 * - Settings and the Usage cards it shows draw none.
 * - The others (68 on that day) are listed, and the list only gets shorter: a new one fails here.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { walk } from './css-scan'
import { WEB_SRC, pluginStyles, bareKeyClasses, lastCompoundClasses, bareButtonScope, buttonTags, isBareButton } from './ui-standard-scan'
import { wordsKeyRules } from './words-key-scan'

const BLUE = /^var\(--accent(-text)?\)(\s*!important)?$/
/** Where Settings' own keys are written. */
const SETTINGS = /^components\/(settings|usage)\//

const word = (name: string) => new RegExp(`(^|[\\s"'\`{])${name}(?![\\w-])`)

/**
 * The keys drawn as blue words by hand, each with the TSX files that draw it: a class by the files
 * that write it on a `<button>` outside the family, a scope's bare `button` (named by its selector)
 * by the files that write the scope's class and hold such a button.
 */
export function handMadeWordsKeys(sheets: [string, string][], tsx: [string, string][], keys: Set<string>): Map<string, string[]> {
  const bare = tsx.map(([rel, text]): [string, string, string[]] => [rel, text, buttonTags(text).filter(isBareButton)])
  const out = new Map<string, string[]>()
  for (const rule of wordsKeyRules(sheets, keys, BLUE)) {
    for (const sel of rule.selectors) {
      const scope = bareButtonScope(sel)
      if (scope) {
        const name = sel.replace(/\s+/g, ' ').trim()
        if (out.has(name)) continue
        out.set(name, bare.filter(([, text, tags]) => tags.length > 0 && scope.every((c) => word(c).test(text))).map(([rel]) => rel))
        continue
      }
      const cls = lastCompoundClasses(sel)
      if (cls.length !== 1 || out.has(cls[0]!)) continue
      out.set(cls[0]!, bare.filter(([, , tags]) => tags.some((tag) => word(cls[0]!).test(tag))).map(([rel]) => rel))
    }
  }
  return out
}

/**
 * Keys still drawn in blue with no fill by hand, outside Settings (words, and a few that are an icon
 * or a number). Only ever delete a name: make the key `btn btn-link` (in a sentence
 * `btn btn-link btn-link-inline`) and drop its rule.
 */
const STILL_HAND_MADE: string[] = [
  'agent-search-open-session', 'am-link', 'approval-link', 'approval-what-open', 'apps-back', 'apps-card-add',
  'apps-detail-parent', 'apps-fact-copy', 'ask-object-inline-btn', 'chat-attachments-cancel', 'chat-queue-clear',
  'dm-text-btn', 'edit-diff-expand', 'engine-settings-status-more', 'error-suggestion-link', 'ext-panel-link',
  'fb-group-action', 'fr-link', 'launch-source-note-action', 'mail-correct-link', 'mail-invite-link',
  'mail-load-older', 'mail-route-link', 'mail-router-link', 'mail-row-strip-jump', 'nfc-cat-showall', 'nfc-cmd-more',
  'nfc-open-session', 'notes-phone-back', 'oc-link', 'org-thread-link', 'passage-comment-card-remove',
  'permission-command-showall', 'permission-note-draft-clear', 'permission-request-input-toggle',
  'phone-needs-you-more', 'phone-search-cancel', 'phone-status-row-btn', 'phone-topbar-text-btn',
  'project-scripts-add', 'project-scripts-link', 'quote-pin-popover-unpin', 'scd-link', 'session-cost-budget-edit',
  'session-diff-ai-retry', 'session-diff-comment-sendnow', 'session-diff-rendered-lineno',
  'session-msg-retry-btn', 'session-msg-send-now-btn', 'session-notes-action', 'session-toc-back', 'stale-build-pill-action',
  'task-kebab-walnut-pick', 'tdp-link', 'thread-asked-inline-btn', 'thread-map-back', 'thread-stack-back',
  'thread-toast-action', 'thread-tree-text-btn', 'top-thread-whole', 'topic-chip-host', 'tp-cols-reset',
  'trigger-jobs-link', 'unpaired-notice-text-btn', 'vd-has-filter', 'wf-script-toggle', 'wf-transcript-toggle',
  'wt-crumb',
]

describe("a key of blue words is the family's link key", () => {
  const sheet = '.x-more { padding: 0; border: 0; background: none; color: var(--accent-text); }\n.x-more:hover { text-decoration: underline; }'
  it('finds a hand-made words key and where it is written, and passes the family\'s', () => {
    const keys = new Set(['x-more'])
    const bare: [string, string][] = [['components/settings/X.tsx', '<button type="button" className="x-more" onClick={go}>Show more</button>']]
    expect([...handMadeWordsKeys([['a.css', sheet]], bare, keys)]).toEqual([['x-more', ['components/settings/X.tsx']]])
    // A key with a fill, words that are not blue, a state rule alone, a class that is on no button.
    expect([...handMadeWordsKeys([['a.css', '.x-more { background: var(--bg-hover); color: var(--accent-text); }']], bare, keys)]).toEqual([])
    expect([...handMadeWordsKeys([['a.css', '.x-more { background: none; color: var(--fg-muted); }']], bare, keys)]).toEqual([])
    expect([...handMadeWordsKeys([['a.css', '.x-more:hover { color: var(--accent-text); }']], bare, keys)]).toEqual([])
    expect([...handMadeWordsKeys([['a.css', sheet]], bare, new Set<string>())]).toEqual([])
    // Its class after an arrow function in the tag, and a colour forced with !important.
    const late: [string, string][] = [['components/settings/Y.tsx', '<button type="button" onClick={() => go()} className="x-more">Show more</button>']]
    expect([...handMadeWordsKeys([['a.css', '.x-more { background: none; color: var(--accent-text) !important; }']], late, keys)]).toEqual([['x-more', ['components/settings/Y.tsx']]])
    // A key the family draws carries the class too: not hand-made.
    const family: [string, string][] = [['components/settings/Z.tsx', '<button type="button" className="btn btn-link x-more">Show more</button>']]
    expect([...handMadeWordsKeys([['a.css', sheet]], family, keys)]).toEqual([['x-more', []]])
    // A scope's bare button, by the files that write the scope and a button outside the family.
    const scoped: [string, string][] = [
      ['components/settings/Head.tsx', '<div className="cal-head"><button type="button" onClick={go}>Show all</button></div>'],
      ['components/tasks/Other.tsx', '<div className="other-head"><button type="button">Go</button></div>'],
    ]
    expect([...handMadeWordsKeys([['a.css', '.cal-head button { background: none; color: var(--accent-text); }']], scoped, new Set<string>())])
      .toEqual([['.cal-head button', ['components/settings/Head.tsx']]])
  })

  it('Settings draws no words key of its own, and the others only get fewer', () => {
    const sheets: [string, string][] = [
      ...walk(WEB_SRC, ['.css']).map((f): [string, string] => [path.relative(WEB_SRC, f), fs.readFileSync(f, 'utf8')]),
      ...pluginStyles(),
    ]
    const tsx = walk(WEB_SRC, ['.tsx']).map((f): [string, string] => [path.relative(WEB_SRC, f), fs.readFileSync(f, 'utf8')])
    const found = handMadeWordsKeys(sheets, tsx, bareKeyClasses())
    const inSettings = [...found].filter(([, files]) => files.some((f) => SETTINGS.test(f))).map(([c, files]) => `${c} (${files.join(', ')})`)
    expect(inSettings, "draw it as the family's link key: `btn btn-link`, in a sentence `btn btn-link btn-link-inline`").toEqual([])
    const names = [...found.keys()].sort()
    expect(names.filter((c) => !STILL_HAND_MADE.includes(c)), "a new words key drawn by hand: make it the family's link key").toEqual([])
    expect(STILL_HAND_MADE.filter((c) => !names.includes(c)), 'no longer drawn by hand: delete its line from STILL_HAND_MADE').toEqual([])
  })
})
