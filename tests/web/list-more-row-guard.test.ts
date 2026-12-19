/**
 * Home's row that brings more rows of a list is one component: ListMoreRow
 * (web/src/components/tasks/ListMoreRow.tsx).
 *
 * 2026-12-19, the UI audit: the key at a list's end drew three ways on Home. A project's "Show
 * more" was a muted full row; a status section's "Show N more" a small capsule 10 px left of its
 * rows' titles, with the browser's own focus ring; the board's "Show more completed tasks" a
 * bordered white row that did not answer the pointer. Each had a class of its own and they grew
 * apart file by file. The user, 2026-11-23: "everything should be one".
 *
 * What this reads (web/src/components/tasks, comments removed): every `<button>`.
 * 1. None says it brings more rows (Show more, Show N more, Show older ..., Load more, Load
 *    older ...): such a row is a `<ListMoreRow>`.
 * 2. ListMoreRow draws the family's small full-width key (`btn btn-sm btn-block`), quiet
 *    (`btn-ghost`) unless its list is a column of cards.
 * Left alone: a fold of rows already drawn (Show all N and Show fewer): that is the Disclosure
 * control (tests/web/list-fold-guard.test.ts).
 *
 * What it cannot see: words held in a variable or built by a call; a list outside Home (Mail's
 * Load older and a Kanban lane's Show all are link keys, not moved).
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { keyFiles } from './ui-standard-scan'
import { stripComments } from './source-text-scan'
import { className, elements, has } from './key-row-scan'

const ROOT = join(__dirname, '..', '..')
const HOME = join('web', 'src', 'components', 'tasks') + sep
const ROW = join(HOME, 'ListMoreRow.tsx')

/** Show more, Show 12 more, Show {n} more, Show older ..., Load more, Load older ... */
const BRINGS_MORE = /\b(?:Show|Load)\s+(?:\$?\{[^{}]*\}\s+|\d+\s+)?(?:more|older)\b/
const text = (inner: string) => inner.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()

/** `{ line, words }` of every `<button>` whose words say it brings more rows. */
export function findMoreKeys(source: string): { line: number; words: string }[] {
  const src = stripComments(source)
  return elements(src)
    .filter((el) => el.name === 'button' && el.innerEnd >= 0)
    .map((el) => ({ line: el.line, words: text(src.slice(el.innerStart, el.innerEnd)) }))
    .filter((key) => BRINGS_MORE.test(key.words))
    .map((key) => ({ line: key.line, words: key.words.slice(0, 60) }))
}

describe("Home's row that brings more rows of a list is ListMoreRow", () => {
  const files = keyFiles().filter((file) => relative(ROOT, file).startsWith(HOME))

  it('no button of Home says it brings more rows', () => {
    const found = files.flatMap((file) => findMoreKeys(readFileSync(file, 'utf8')).map((key) => `${relative(ROOT, file)}:${key.line} "${key.words}"`))
    expect(found, 'A row that brings more rows of a list is <ListMoreRow onClick={...}>Show more</ListMoreRow> (web/src/components/tasks/ListMoreRow.tsx): one key on every list, its words at the titles of the rows above').toEqual([])
  })

  it('the lists of Home use it', () => {
    const users = files.filter((file) => relative(ROOT, file) !== ROW && elements(stripComments(readFileSync(file, 'utf8'))).some((el) => el.name === 'ListMoreRow'))
    expect(users.length, 'No list of Home draws a ListMoreRow: this guard reads nothing').toBeGreaterThan(0)
  })

  it('ListMoreRow draws the small full-width family key, quiet unless plain', () => {
    const src = stripComments(readFileSync(join(ROOT, ROW), 'utf8'))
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
    expect(lines('<div><button className="btn btn-link btn-sm">{all ? \'Show fewer\' : `Show all ${list.length}`}</button></div>')).toBe(0)
    expect(lines('<div><ListMoreRow onClick={more}>Show more completed tasks</ListMoreRow></div>')).toBe(0)
  })
})
