/**
 * A key drawn as blue words is one blue: `--accent-text`, the link key's colour (standard.md, the button
 * family: "`.btn-link`: an action inside text or at a row's end, `--accent-text`, no box, underline on
 * hover"). `--accent` is the accent as a fill, a ring or an icon: as words on white it reads 4.0:1 in
 * the light theme, under the 4.5:1 a key's words reach, and it is a second blue beside the link key.
 *
 * 2026-12-12 UI audit: 69 keys drawn outside the family were blue words with no fill ("Show all",
 * "Retry", "Load older", "Back", "Reset", "Copy"): 19 wrote `--accent-text`, the others `--accent`. 48
 * rules moved to `--accent-text`, and eleven keys that showed nothing under the pointer underline there,
 * as the link key does.
 *
 * The class: a rule whose last compound names a class written on a `<button>` outside the family, or
 * is the bare `button` of a scope (`.card-footer button`: 2026-12-13, a session's supervision card
 * drew "Retry recovery" so and this guard, reading classes only, never saw it) or the `summary` of a
 * disclosure, that sets
 * `color: var(--accent)` and draws no fill of its own. A rule for a state (`:hover`,
 * `[aria-pressed]`, a second class on the key such as `.is-on`) is not read: a picked key's look is the
 * picked row's or the chip's. A few rules keep `--accent`, listed below with their reasons.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { walk } from './css-scan'
import { WEB_SRC, pluginStyles, bareKeyClasses } from './ui-standard-scan'
import { wordsKeyRules } from './words-key-scan'

/** `file:line selector` of every rule that draws a key's words in `--accent` with no fill (the line is its `color`). */
export function accentWordKeys(sheets: [string, string][], keys: Set<string>): string[] {
  return wordsKeyRules(sheets, keys, /^var\(--accent\)$/).map((r) => `${r.file}:${r.line} ${r.selectors.join(', ')}`)
}

/**
 * Rules that keep `--accent`, as `file selector`, each with its reason. Never add a key of words here.
 * - icon: the accent is the colour of a drawing (a star, a filter mark), not of words.
 * - hue card: the key stands in a card that takes the theme's `--accent` back inside a grey chat
 *   (chat-palette.css: a pending prompt, the first thread, a decision box). `--accent-text` stays the
 *   chat's grey there, so the key would lose its blue; it moves when that card gives `--accent-text` back.
 */
const KEEPS_ACCENT: Record<string, 'icon' | 'hue card'> = {
  'styles/globals.css .vd-has-filter': 'icon',
  'styles/topics.css .topic-chip.is-host .topic-chip-host': 'icon',
  'styles/globals.css .permission-note-draft-clear': 'hue card',
  'styles/globals.css .permission-why > summary': 'hue card',
  'styles/org-threads.css .org-thread-link': 'hue card',
  'styles/phone-session.css .app-shell-navigation .permission-request-input-toggle, .app-shell-navigation .permission-command-showall': 'hue card',
  'styles/top-thread.css .top-thread-whole': 'hue card',
}

function shippedSheets(): [string, string][] {
  return [
    ...walk(WEB_SRC, ['.css']).sort().map((f) => [path.relative(WEB_SRC, f), fs.readFileSync(f, 'utf8')] as [string, string]),
    ...pluginStyles().map(([f, text]) => [path.relative(WEB_SRC, f), text] as [string, string]),
  ]
}

describe("a blue-word key's words are the link key's blue", () => {
  const keys = new Set(['row-more', 'show-all'])

  it('finds blue words in --accent on a key with no fill', () => {
    expect(accentWordKeys([['a.css', '.row-more { border: none; background: none; color: var(--accent); }']], keys)).toEqual(['a.css:1 .row-more'])
    expect(accentWordKeys([['a.css', '.list .show-all {\n  background: transparent;\n  color: var(--accent);\n}']], keys)).toEqual(['a.css:3 .list .show-all'])
    // A key drawn through its tag, a `:not()` on it included.
    expect(accentWordKeys([['a.css', '.card-footer button { border: 0; background: transparent; color: var(--accent); }']], keys)).toEqual(['a.css:1 .card-footer button'])
    expect(accentWordKeys([['a.css', '.card-actions > button:not(.btn) { color: var(--accent); }']], keys)).toEqual(['a.css:1 .card-actions > button:not(.btn)'])
    expect(accentWordKeys([['a.css', '.more > summary { color: var(--accent); }']], keys)).toEqual(['a.css:1 .more > summary'])
    // What a `:not()` leaves out is not a state: the key at rest is every key that is not off.
    expect(accentWordKeys([['a.css', '.fix .row-more:not(:disabled) { color: var(--accent); }']], keys)).toEqual(['a.css:1 .fix .row-more:not(:disabled)'])
  })

  it('passes --accent-text, a key with a fill, a state rule and a class that is not a key', () => {
    expect(accentWordKeys([['a.css', '.row-more { background: none; color: var(--accent-text); }']], keys)).toEqual([])
    expect(accentWordKeys([['a.css', '.row-more {\n  background: var(--accent-subtle);\n  color: var(--accent);\n}']], keys)).toEqual([])
    expect(accentWordKeys([['a.css', '.row-more:hover { color: var(--accent); }\n.row-more.is-on { color: var(--accent); }\n.row-more[aria-pressed="true"] { color: var(--accent); }']], keys)).toEqual([])
    expect(accentWordKeys([['a.css', '.value { color: var(--accent); }']], keys)).toEqual([])
    expect(accentWordKeys([['a.css', '.card-footer button:hover { color: var(--accent); }\n.card-footer button[aria-current="true"] { color: var(--accent); }\n.card-footer button { color: var(--accent-text); }']], keys)).toEqual([])
  })

  it('no key outside the family draws its words in --accent', () => {
    const sheets = shippedSheets()
    expect(sheets.length).toBeGreaterThan(100)
    const found = accentWordKeys(sheets, bareKeyClasses())
    const names = found.map((f) => f.replace(/^(\S+?):\d+ /, '$1 '))
    const words = found.filter((_, i) => !(names[i]! in KEEPS_ACCENT))
    expect(words, "write `color: var(--accent-text)`, or draw the key as the family's link key (`btn btn-link`)").toEqual([])
    const gone = Object.keys(KEEPS_ACCENT).filter((k) => !names.includes(k))
    expect(gone, 'these rules no longer draw in --accent: delete their lines from KEEPS_ACCENT').toEqual([])
  })
})
