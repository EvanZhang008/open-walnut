/**
 * A deferred search query never keeps a list in search mode after its field was emptied
 * (web/src/hooks/useDeferredQuery.ts).
 *
 * 2026-12-08, subtask-pill.spec.ts on CI: a locate cleared the Home task panel's search, but the
 * panel read search mode from a bare useDeferredValue, so the result rows stayed on screen and
 * clickable for about 700 ms after the field was empty. The Leader pill of one of those rows
 * opened its flyout, and the flyout closed itself when the deferred render swapped the results
 * for the full list. A cleared query is drawn at once; only typing is deferred.
 *
 * The ratchet: every useDeferredValue in web/src outside the hook is listed here with why it is
 * not a search query, so a new list that defers its query the bare way fails until it uses
 * useDeferredQuery (or says why it may lag).
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { blankComments } from '../helpers/source-literals'
import { shownQuery } from '../../web/src/hooks/useDeferredQuery'

describe('shownQuery', () => {
  it('follows the deferred query while the person types', () => {
    expect(shownQuery('token ex', 'token e')).toBe('token e')
    expect(shownQuery('token', 'token')).toBe('token')
  })

  it('leaves search at once when the field is emptied, whatever the deferred value still holds', () => {
    expect(shownQuery('', 'token expiry')).toBe('')
    // Spaces only search nothing either (callers trim): the live value, not the stale query.
    expect(shownQuery('   ', 'token expiry')).toBe('   ')
  })

  it('enters search through the deferred value, so the first keystroke paints the field first', () => {
    expect(shownQuery('t', '')).toBe('')
  })
})

const HOOK = 'web/src/hooks/useDeferredQuery.ts'
/** Deferred values that are not a search query, and why they may lag. */
const NOT_A_QUERY: Record<string, string> = {
  'web/src/components/calendar/CalendarTaskList.tsx': 'defers the task list itself (a big board paints after the calendar), no search field',
}

function walk(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walk(p, out)
    else if (/\.tsx?$/.test(e.name) && !/\.test\./.test(e.name)) out.push(p.split(path.sep).join('/'))
  }
  return out.sort()
}

describe('deferred search queries go through useDeferredQuery', () => {
  const files = walk('web/src').filter((f) => /\buseDeferredValue\s*\(/.test(blankComments(fs.readFileSync(f, 'utf8'))))

  it('no file but the hook and the listed ones calls useDeferredValue', () => {
    const bare = files.filter((f) => f !== HOOK && !(f in NOT_A_QUERY))
    expect(bare, 'defer a search query with useDeferredQuery (web/src/hooks/useDeferredQuery.ts), or list the file with why it is not one').toEqual([])
  })

  it('every listed file still defers a value (a stale entry goes)', () => {
    for (const f of Object.keys(NOT_A_QUERY)) expect(files, f).toContain(f)
  })

  it('the lists that filter by a search query use the hook', () => {
    for (const f of ['web/src/components/tasks/TodoPanel.tsx', 'web/src/components/sessions/ThreadTreeRows.tsx', 'web/src/components/sessions/DraftTaskMatches.tsx']) {
      expect(blankComments(fs.readFileSync(f, 'utf8')), f).toMatch(/\buseDeferredQuery\s*\(/)
    }
  })
})
