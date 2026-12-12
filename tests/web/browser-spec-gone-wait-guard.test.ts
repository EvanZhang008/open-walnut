/**
 * A browser spec that waits inside the page for something to be gone asks only the page that shows.
 *
 * Home stays mounted behind every other page, and its task list is held as it was while it is away
 * (web/src/utils/home-away.ts, TasksHeldWhileAway). A selector handed into the page and asked of the
 * whole document (`document.querySelector(sel)`) also finds what hidden Home still holds, so an
 * observer that returns while it finds something never ends. 2026-12-12: thread-ask-row.spec.ts
 * watched the Org rail's card leave with such an observer; hidden Home held the same card, the
 * observer never recorded the click, and the spec failed on main from the commit that began holding
 * Home's list.
 *
 * The rule: a spec that makes a MutationObserver and asks the document for a selector handed in from
 * outside (its scope cannot be read where it is asked) builds that selector with `onShownPage`
 * (tests/e2e/browser/shown-page-helpers.ts) or names hidden Home's class itself. The specs written
 * before this guard are listed with what their selector is; the list only shrinks.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { AWAY_HOME, onShownPage } from '../e2e/browser/shown-page-helpers'

const ROOT = path.resolve(import.meta.dirname, '..', '..')
const DIR = path.join(ROOT, 'tests/e2e/browser')
const OBSERVER = /new MutationObserver\(/
/** The document asked for a selector held in a name: handed in, so its scope is not on this line. */
const HANDED_IN = /document\.querySelector(All)?\(\s*[A-Za-z_$][\w$.]*\s*\)/
const SHOWN_ONLY = /onShownPage\(|main-page-wrapper-hidden/

/** Written before this guard: what each one's handed-in selector is, so hidden Home cannot hold a copy. */
const BEFORE: Record<string, string> = {
  'at-rest-main-thread.spec.ts': 'adds text to rows and reads them on Home itself; it waits for nothing to leave',
  'mail-grouping.spec.ts': 'measures the mail console\'s panes; it waits for nothing to leave',
  'org-alert-answer.spec.ts': 'an org-alert row, drawn only by the Org rail (OrgTaskRail.tsx), never by Home',
  'org-brief.spec.ts': 'measures boxes of the Brief; it waits for nothing to leave',
  'thread-close-motion.spec.ts': 'a card of the Threads pane, its selector starts at the pane',
  'thread-leaves-at-once.spec.ts': 'a card of the session\'s Threads pane (.session-threads-pane)',
}

/** A spec whose in-page wait asks the whole document for a handed-in selector and never names the page that shows. */
function asksWholeDocument(src: string): boolean {
  return OBSERVER.test(src) && HANDED_IN.test(src) && !SHOWN_ONLY.test(src)
}

describe('a browser spec\'s in-page wait asks the page that shows', () => {
  it('no spec hands a selector to an observer that asks the whole document, beyond the listed ones', () => {
    const found = fs.readdirSync(DIR).filter((f) => /\.spec\.ts$/.test(f))
      .filter((f) => asksWholeDocument(fs.readFileSync(path.join(DIR, f), 'utf8')))
    expect(found.filter((f) => !(f in BEFORE)), 'build the selector with onShownPage (tests/e2e/browser/shown-page-helpers.ts): hidden Home holds its task list as it was').toEqual([])
    // The list only shrinks: one that no longer does it, or is gone, leaves it.
    expect(Object.keys(BEFORE).filter((f) => !found.includes(f))).toEqual([])
  })

  it('the helper names hidden Home as the app does', () => {
    const app = fs.readFileSync(path.join(ROOT, 'web/src/utils/home-away.ts'), 'utf8')
    expect(/HOME_AWAY_CLASS = '([\w-]+)'/.exec(app)?.[1]).toBe(AWAY_HOME.slice(1))
    expect(onShownPage('[data-testid="card"][data-task-id="t1"]')).toBe('[data-testid="card"][data-task-id="t1"]:not(.main-page-wrapper-hidden *)')
  })

  it('catches the shape that failed', () => {
    const failed = 'await page.evaluate(({ card }) => {\n  const obs = new MutationObserver(() => {\n    if (document.querySelector(card)) return\n    obs.disconnect()\n  })\n}, { card: CARD() })'
    expect(asksWholeDocument(failed)).toBe(true)
    expect(asksWholeDocument(failed.replace('CARD()', 'onShownPage(CARD())'))).toBe(false)
    expect(asksWholeDocument('new MutationObserver(() => { if (document.querySelector(\'[data-testid="org-rail"] .card\')) return })')).toBe(false)
    expect(asksWholeDocument('const el = document.querySelector(sel)')).toBe(false)
  })
})
