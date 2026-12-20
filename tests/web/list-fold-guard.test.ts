/**
 * A fold is the Disclosure control (standard.md, "Disclosure": `DisclosureButton`, a chevron that
 * turns and a label, `aria-expanded`), also at a list's end, where it shows the rest of the list
 * and folds it again.
 *
 * 2026-12-19, the UI audit: the key that unfolds a list drew four ways. A Kanban lane's "Show all
 * 23" / "Show fewer" was a link key at the lane's left; a notification group's "Show 1 more"
 * / "Show less" a hand-made line of 11 px grey words with no focus ring and no `aria-expanded`
 * (it closes with "Show fewer" now: cards are counted);
 * the phone's Needs you strip's "Show all N" a hand-made line of 15 px blue words; a thread
 * organizer's "Show all N" already the Disclosure control. The user, 2026-11-23: "everything
 * should be one".
 *
 * What this reads (every component file under web/src, comments removed; a plugin's own pages
 * are not read): each `<button>` whose words say it
 * folds again ("Show fewer", "Show less"). A fold says both ways in one key, so the closing words
 * find it.
 * 1. None is written outside the files listed in `STILL_A_BUTTON`, and that list only gets
 *    shorter.
 * 2. The three lists of that day draw a `DisclosureButton` with those words.
 *
 * What it cannot see: words held in a variable or built by a call (Mail's folder fold, "Show
 * fewer folders", a row of its folder list with its own mark), and a fold drawn by another
 * component (a settings row's `SettingsButton`). The key that brings MORE rows one way (Show more,
 * Load older) is the more row: tests/web/list-more-row-guard.test.ts.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { keyFiles } from './ui-standard-scan'
import { stripComments } from './source-text-scan'
import { elements } from './key-row-scan'

const ROOT = join(__dirname, '..', '..')
const WEB_SRC = join('web', 'src')
/** The same pattern as tests/web/list-more-row-guard.test.ts, which leaves such a key to this guard: change the two together. */
const FOLDS_AGAIN = /\bShow\s+(?:fewer|less)\b/

/** Files whose fold is still a `<button>` (relative to web/src), each with why it waits. */
const STILL_A_BUTTON: Record<string, string> = {
  'components/common/PermissionPromptControls.tsx': "a long command's fold inside a card's text: a link key (a text fold, TextFold's job)",
  'components/sessions/PromptCards.tsx': "the phone's fold of a long command inside a card's text (a text fold, TextFold's job)",
  'components/settings/sections/ApprovalsAskRow.tsx': "the unasked approvals' fold in a settings row: a link key, not walked yet",
}

/** `{ line, words }` of every element named `name` whose words say it folds again. */
export function findFolds(source: string, name: string): { line: number; words: string }[] {
  const src = stripComments(source)
  return elements(src)
    .filter((el) => el.name === name && el.innerEnd >= 0)
    .map((el) => ({ line: el.line, words: src.slice(el.innerStart, el.innerEnd).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim() }))
    .filter((key) => FOLDS_AGAIN.test(key.words))
    .map((key) => ({ line: key.line, words: key.words.slice(0, 70) }))
}

describe('a fold of a list is the Disclosure control', () => {
  const files = keyFiles()
    .map((file) => ({ file, rel: relative(join(ROOT, WEB_SRC), file).split('\\').join('/') }))
    .filter(({ rel }) => !rel.startsWith('..'))

  it('reads the component files of web/src', () => {
    expect(files.length, 'keyFiles() found no component files under web/src: this guard reads nothing').toBeGreaterThan(100)
  })

  it('no button folds a list or a text outside the listed files', () => {
    const found = files
      .filter(({ rel }) => !(rel in STILL_A_BUTTON))
      .flatMap(({ file, rel }) => findFolds(readFileSync(file, 'utf8'), 'button').map((key) => `${rel}:${key.line} "${key.words}"`))
    expect(found, 'A key that shows the rest of a list and folds it again is <DisclosureButton block expanded={open}>Show all N</DisclosureButton> (web/src/components/controls/Disclosure.tsx); the fold of a long text is TextFold').toEqual([])
  })

  it('the list of buttons that still fold only gets shorter', () => {
    const stale = Object.keys(STILL_A_BUTTON).filter((rel) => {
      const entry = files.find((f) => f.rel === rel)
      return !entry || findFolds(readFileSync(entry.file, 'utf8'), 'button').length === 0
    })
    expect(stale, 'These files no longer fold with a <button>: take them off STILL_A_BUTTON').toEqual([])
    // An exact count: an entry that leaves lowers it by hand, so a new one cannot take its place.
    expect(Object.keys(STILL_A_BUTTON).length).toBe(3)
  })

  it.each([
    'components/board/kanban/KanbanLane.tsx',
    'components/common/NotificationFeedCards.tsx',
    'components/tasks/PhoneNeedsYouStrip.tsx',
  ])('%s folds its list with a DisclosureButton', (rel) => {
    const src = readFileSync(join(ROOT, WEB_SRC, rel), 'utf8')
    expect(findFolds(src, 'DisclosureButton').length, `${rel}: no DisclosureButton says Show fewer or Show less`).toBeGreaterThan(0)
  })

  it('finds a fold drawn as a button, and leaves a Disclosure and a one-way more key alone', () => {
    const count = (src: string) => findFolds(src, 'button').length
    expect(count('<div><button className="btn btn-link btn-sm">{all ? \'Show fewer\' : `Show all ${list.length}`}</button></div>')).toBe(1)
    expect(count('<div><button className="notification-group-toggle">{open ? \'Show less\' : `Show ${n} more`}</button></div>')).toBe(1)
    expect(count('<div><DisclosureButton block expanded={all}>{all ? \'Show fewer\' : `Show all ${n}`}</DisclosureButton></div>')).toBe(0)
    expect(count('<div><button className="btn btn-sm">Show more</button></div>')).toBe(0)
    expect(findFolds('<div><DisclosureButton block expanded={all}>{all ? \'Show fewer\' : `Show all ${n}`}</DisclosureButton></div>', 'DisclosureButton').length).toBe(1)
  })
})
