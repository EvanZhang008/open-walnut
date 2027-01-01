/**
 * An error's words in a row give way to what stands beside them, however long a word is.
 *
 * The page breaks a word that is too long for its box (`body { overflow-wrap: break-word }`,
 * long-word-default-guard.test.ts), but that value leaves the least width of a box alone: a part
 * of a flex row is never narrower than its longest word, so a reason a server or a tool wrote
 * pushes the row's key and the row itself past the pane. Drawn in a 320 px box with a made-up
 * word of 178 letters, nine rows of the web app did that (the refresh strip of the changes view,
 * a chat's system line, the terminal's two errors, a session that could not start, a row of the
 * notification panel, the mail list's note, what a host answered, a sheet that could not render).
 *
 * A row named for an error therefore says one of two things: the part that holds the words may
 * shrink (`min-width: 0` on a child of the row, which then breaks the word by the page's rule),
 * or, when the words stand in the row itself or its parts are centred, the row says
 * `overflow-wrap: anywhere`.
 *
 * What this reads: every stylesheet of web/src for a rule that says `display: flex` or
 * `inline-flex` on a class whose name holds "error" or "fail", and whether one of the two is
 * said for it; the rows with no such words are listed below, each with its reason, and a listed
 * row that no sheet holds any more fails too. What it cannot see: a row whose own name says
 * nothing of an error (its flex is on a base class, or the error is a state class such as
 * `is-error`), a row whose words are cut on one line, and whether the words really fit: that is
 * measured in a browser.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { scanCss, walk, type Decl } from './css-scan'

const ROOT = join(__dirname, '..', '..')
const NAMED = /error|fail/
const STATE = /^(is|has)-/

/** Rows named for an error that hold no words a server wrote, or whose parts cannot be too wide. */
const LISTED: Record<string, string> = {
  'attachment-tile-failed': 'holds one key over a picture',
  'chat-send-failed': 'an alert line: the rule for every alert says it (alert-words-wrap-guard.test.ts)',
  'fr-failure-actions': 'a row of keys',
  'fv-save-error-actions': 'a row of keys, which wraps',
  'health-errors-detail': 'a column: its parts are as wide as the row',
  'health-errors-group-head': 'a category of the page and its counts',
  'health-errors-row-head': 'its title says it for itself (.health-errors-title)',
  'light-failed': 'a row of the thread sheets, kept by their own tests',
  'mail-row-flag-failed': 'one word of the page',
  'mail-rules-file-error': 'a column: its parts are as wide as the row',
  'mail-rules-file-error-actions': 'a row of keys, which wraps',
  'pending-session-error-icon': 'a mark',
  'plugin-error-boundary': 'a column: its parts are as wide as the box',
  'region-error': 'its detail says it for itself (.region-error-detail)',
  'region-error-actions': 'a row of keys',
  'rh-failure': 'a column: its parts are as wide as the row',
  'session-error-banner': 'a column: its parts are as wide as the banner',
  'session-host-error': 'a column: its parts are as wide as the bar',
}

/** Rows whose own name says nothing of an error, which the scan below cannot find: what each says. */
const SAID_BY_NAME: readonly [file: string, selector: string, prop: string, value: string][] = [
  ['web/src/styles/globals.css', '.session-system-text', 'min-width', '0'],
  ['web/src/styles/globals.css', '.notification-detail-value', 'min-width', '0'],
  ['web/src/styles/globals.css', '.pending-session-body', 'overflow-wrap', 'anywhere'],
  ['web/src/apps/mail/mail.css', '.mail-list-note', 'overflow-wrap', 'anywhere'],
]

const lastPart = (selector: string) => selector.split(/[\s>+~]+/).pop() ?? ''
const names = (part: string, cls: string) => new RegExp(`\\.${cls}(?![\\w-])`).test(part)

/** The classes named for an error whose rule lays its parts in a row or a column: class -> `file:line`. */
export function errorRows(decls: readonly Decl[]): Map<string, string> {
  const rows = new Map<string, string>()
  for (const d of decls) {
    if (d.prop !== 'display' || !/^(inline-)?flex$/.test(d.value)) continue
    for (const s of d.selectors) {
      const part = lastPart(s)
      if (/::?(before|after)/.test(part)) continue
      for (const m of part.matchAll(/\.([\w-]+)/g)) if (NAMED.test(m[1]) && !STATE.test(m[1]) && !rows.has(m[1])) rows.set(m[1], `${d.file}:${d.line}`)
    }
  }
  return rows
}

/** Does a sheet let the words of this row give way: the row breaks anywhere, or a part of it may shrink? */
export function wordsGiveWay(decls: readonly Decl[], cls: string): boolean {
  const inside = new RegExp(`\\.${cls}(?![\\w-])[^\\s>+~]*\\s*[\\s>]\\s*\\S`)
  return decls.some((d) => {
    if (d.prop === 'overflow-wrap' && d.value === 'anywhere') return d.selectors.some((s) => names(lastPart(s), cls))
    if (d.prop === 'min-width' && /^0(px)?$/.test(d.value)) return d.selectors.some((s) => inside.test(s) || new RegExp(`\\.${cls}-[\\w-]+`).test(lastPart(s)))
    return false
  })
}

describe('an error in a row lets its words give way', () => {
  it('reads made-up sheets', () => {
    const sheet = scanCss('a.css', `
      .made-up-error { display: flex; gap: 8px; }
      .made-up-error > span { min-width: 0; }
      .made-up-failure { display: inline-flex; overflow-wrap: anywhere; }
      .made-up-save-error { display: flex; }
      .made-up-save-error-text { flex: 1 1 200px; min-width: 0; }
      .made-up-card .made-up-load-failed { display: flex; }
      .made-up-note.is-error { display: flex; }
      .made-up-error-mark::before { display: flex; }
      .made-up-errors-list { display: grid; }`)
    const rows = errorRows(sheet)
    expect([...rows.keys()]).toEqual(['made-up-error', 'made-up-failure', 'made-up-save-error', 'made-up-load-failed'])
    expect(rows.get('made-up-load-failed')).toBe('a.css:7')
    expect([...rows.keys()].filter((c) => !wordsGiveWay(sheet, c))).toEqual(['made-up-load-failed'])
    // A part that may shrink is a part of this row, not of a row whose name only begins the same.
    expect(wordsGiveWay(scanCss('b.css', '.made-up-errors > span { min-width: 0; }'), 'made-up-error')).toBe(false)
    expect(wordsGiveWay(scanCss('b.css', '.made-up-error.is-wide > .made-up-words { min-width: 0; }'), 'made-up-error')).toBe(true)
    expect(wordsGiveWay(scanCss('b.css', '.made-up-error { overflow-wrap: break-word; }'), 'made-up-error')).toBe(false)
  })

  it('every row named for an error says it, or is listed with its reason', () => {
    const sheets = walk(join(ROOT, 'web', 'src'), ['.css'])
    expect(sheets.length).toBeGreaterThan(200)
    const decls = sheets.flatMap((f) => scanCss(relative(ROOT, f), readFileSync(f, 'utf8')))
    const rows = errorRows(decls)
    expect(rows.size).toBeGreaterThan(20)
    const open = [...rows].filter(([cls]) => !(cls in LISTED) && !wordsGiveWay(decls, cls)).map(([cls, at]) => `${at}: .${cls}`)
    expect(open, 'the words of these rows cannot give way, so a long word pushes the row past its pane: say min-width: 0 on the part that holds the words, or overflow-wrap: anywhere on the row when the words stand in it').toEqual([])
    expect(Object.keys(LISTED).filter((cls) => !rows.has(cls)), 'listed rows that no sheet lays out as a row any more: take them off the list').toEqual([])
    const gone = SAID_BY_NAME.filter(([file, selector, prop, value]) => !decls.some((d) => d.file === file && d.atRules.length === 0 && d.prop === prop && d.value === value && d.selectors.includes(selector)))
    expect(gone.map(([file, selector, prop, value]) => `${file}: ${selector} { ${prop}: ${value} }`), 'these rows hold a reason a server wrote: without this their words push the row past its pane').toEqual([])
  })
})
