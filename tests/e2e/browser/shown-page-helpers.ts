/**
 * Home stays mounted behind every other page (web/src/utils/home-away.ts), and while it is away
 * its task list is held as it was (TasksHeldWhileAway): a row, or a card under a row, that a write
 * took away is still in the document until Home shows again. A selector asked of the whole document
 * finds that held copy, so an in-page wait for "it is gone" never ends
 * (thread-ask-row.spec.ts, 2026-12-12: its observer waited on the Org rail's card while hidden Home
 * held the same card, and never recorded the click).
 */

/** Hidden Home's wrapper (HOME_AWAY_CLASS in web/src/utils/home-away.ts; tests/web/browser-spec-gone-wait-guard.test.ts checks they agree). */
export const AWAY_HOME = '.main-page-wrapper-hidden'

/** `sel`, matched only on the page that shows: nothing inside Home held behind another page. */
export const onShownPage = (sel: string): string => `${sel}:not(${AWAY_HOME} *)`
