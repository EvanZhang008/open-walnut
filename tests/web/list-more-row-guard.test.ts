/**
 * The row that brings more rows of a list is one component on every page: ListMoreRow
 * (web/src/components/common/ListMoreRow.tsx).
 *
 * 2026-12-19, the UI audit: the key at a list's end drew three ways on Home. A project's "Show
 * more" was a muted full row; a status section's "Show N more" a small capsule 10 px left of its
 * rows' titles, with the browser's own focus ring; the board's "Show more completed tasks" a
 * bordered white row that did not answer the pointer. Each had a class of its own and they grew
 * apart file by file. Mail's "Load older" was a fourth: blue words in the middle of its line.
 * The user, 2026-11-23: "everything should be one".
 *
 * What this reads (every component file under web/src, comments removed; a plugin's own pages
 * are not read): every `<button>`.
 * 1. None says it brings more rows (Show more, Show N more, Show older ..., Load more, Load
 *    older ...) outside the files listed in `STILL_A_BUTTON`, and that list only gets shorter:
 *    such a row is a `<ListMoreRow>`.
 * 2. ListMoreRow draws the family's small full-width key (`btn btn-sm btn-block`), quiet
 *    (`btn-ghost`) unless its list is a column of cards.
 * Left alone: a fold of rows already drawn (Show all N and Show fewer, Show N more and Show
 * fewer): that is the Disclosure control (tests/web/list-fold-guard.test.ts).
 *
 * What it cannot see: words held in a variable or built by a call, and a key drawn by another
 * component (a settings row's `SettingsButton`).
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { keyFiles } from './ui-standard-scan'
import { stripComments } from './source-text-scan'
import { className, elements, has } from './key-row-scan'

const ROOT = join(__dirname, '..', '..')
const WEB_SRC = join('web', 'src')
const ROW = 'components/common/ListMoreRow.tsx'

/** Files whose more key is still a `<button>` (relative to web/src), each with why it waits. */
const STILL_A_BUTTON: Record<string, string> = {
  'components/inbox/ItemTaskSelector.tsx': "the inbox task picker's Load more: the family's plain key under a count line, not walked yet",
  'components/sessions/SessionCommitRepo.tsx': 'more lines of one diff hunk: a link key under the hunk (lines of a text, not rows of a list)',
}

/** Show more, Show 12 more, Show {n} more, Show older ..., Load more, Load older ... */
const BRINGS_MORE = /\b(?:Show|Load)\s+(?:\$?\{[^{}]*\}\s+|\d+\s+)?(?:more|older)\b/
/** A key that also says how it folds again is a fold, the Disclosure control's job (the same
 *  pattern as tests/web/list-fold-guard.test.ts: change the two together). */
const FOLDS_AGAIN = /\bShow\s+(?:fewer|less)\b/
const text = (inner: string) => inner.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()

/** `{ line, words }` of every `<button>` whose words say it brings more rows. */
export function findMoreKeys(source: string): { line: number; words: string }[] {
  const src = stripComments(source)
  return elements(src)
    .filter((el) => el.name === 'button' && el.innerEnd >= 0)
    .map((el) => ({ line: el.line, words: text(src.slice(el.innerStart, el.innerEnd)) }))
    .filter((key) => BRINGS_MORE.test(key.words) && !FOLDS_AGAIN.test(key.words))
    .map((key) => ({ line: key.line, words: key.words.slice(0, 60) }))
}

describe('the row that brings more rows of a list is ListMoreRow', () => {
  const files = keyFiles()
    .map((file) => ({ file, rel: relative(join(ROOT, WEB_SRC), file).split('\\').join('/') }))
    .filter(({ rel }) => !rel.startsWith('..'))

  it('reads the component files of web/src', () => {
    expect(files.length, 'keyFiles() found no component files under web/src: this guard reads nothing').toBeGreaterThan(100)
  })

  it('no button says it brings more rows outside the listed files', () => {
    const found = files
      .filter(({ rel }) => !(rel in STILL_A_BUTTON))
      .flatMap(({ file, rel }) => findMoreKeys(readFileSync(file, 'utf8')).map((key) => `${rel}:${key.line} "${key.words}"`))
    expect(found, 'A row that brings more rows of a list is <ListMoreRow onClick={...}>Show more</ListMoreRow> (web/src/components/common/ListMoreRow.tsx): one key on every list, its words at the titles of the rows above').toEqual([])
  })

  it('the list of buttons that still bring more only gets shorter', () => {
    const stale = Object.keys(STILL_A_BUTTON).filter((rel) => {
      const entry = files.find((f) => f.rel === rel)
      return !entry || findMoreKeys(readFileSync(entry.file, 'utf8')).length === 0
    })
    expect(stale, 'These files no longer bring more rows with a <button>: take them off STILL_A_BUTTON').toEqual([])
    // An exact count: an entry that leaves lowers it by hand, so a new one cannot take its place.
    expect(Object.keys(STILL_A_BUTTON).length).toBe(2)
  })

  it.each([
    'components/tasks/TodoPanel.tsx',
    'components/tasks/StatusSections.tsx',
    'components/tasks/HomeBoardSheet.tsx',
    'apps/mail/MailMessageList.tsx',
    'apps/mail/MailGroupedList.tsx',
  ])('%s draws a ListMoreRow', (rel) => {
    const src = stripComments(readFileSync(join(ROOT, WEB_SRC, rel), 'utf8'))
    expect(elements(src).some((el) => el.name === 'ListMoreRow'), `${rel}: no <ListMoreRow>`).toBe(true)
  })

  it('ListMoreRow draws the small full-width family key, quiet unless plain', () => {
    const src = stripComments(readFileSync(join(ROOT, WEB_SRC, ROW), 'utf8'))
    const keys = elements(src).filter((el) => el.name === 'button')
    expect(keys.length).toBe(1)
    const cls = className(keys[0]!.attrs)
    for (const name of ['btn', 'btn-sm', 'btn-block', 'btn-ghost']) expect(has(cls, name), `${name} in ${cls}`).toBe(true)
  })

  it('finds a hand-made more row, and leaves a fold and a ListMoreRow alone', () => {
    const lines = (src: string) => findMoreKeys(src).length
    expect(lines('<div><button className="todo-list-show-more" onClick={more}>Show more</button></div>')).toBe(1)
    expect(lines('<div><button className="status-section-more">Show {more} more</button></div>')).toBe(1)
    expect(lines('<div><button className="btn btn-link btn-sm">{`Show ${left} more`}</button></div>')).toBe(1)
    expect(lines("<div><button disabled={asked}>{asked ? 'Loading older completed tasks' : 'Show older completed tasks'}</button></div>")).toBe(1)
    expect(lines('<div><button className="btn btn-link">Load more</button></div>')).toBe(1)
    expect(lines("<div><button className=\"btn btn-link btn-sm btn-block\">{loading ? 'Loading…' : 'Load older'}</button></div>")).toBe(1)
    expect(lines('<div><button className="btn btn-link btn-sm">{all ? \'Show fewer\' : `Show all ${list.length}`}</button></div>')).toBe(0)
    expect(lines('<div><button className="btn btn-link">{all ? \'Show fewer\' : `Show ${rest} more`}</button></div>')).toBe(0)
    expect(lines('<div><ListMoreRow onClick={more}>Show more completed tasks</ListMoreRow></div>')).toBe(0)
  })
})
