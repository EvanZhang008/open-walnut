/**
 * A browser spec that starts a session through the API (POST /api/sessions/quick-start) and then
 * opens it by a click on its task's row waits for the task to name that session first
 * (`waitForSessionLink`, tests/e2e/browser/home-search-open.ts).
 *
 * The start answers with the session's id before its CLI is up; the task names its session only
 * once the spawn is confirmed (src/core/sessions/start-link.ts), seconds later on a loaded host. A
 * click on a row whose task names no session yet only selects the task (TodoPanel handleRowPress),
 * and nothing opens the session's panel when the link lands. 2026-12-19, CI: the Drawing spec's
 * "session pane saves under its task" clicked the row first, Home kept its first-start "New task"
 * draft, and the panel never came (its retry and a run at trunk tip the same).
 *
 * Read from the source: a file under tests/e2e/browser that posts to the quick-start route itself
 * (not one watching the page's own post with waitForResponse) and clicks a row's title
 * (`.todo-item-title`) calls waitForSessionLink. The files that did not yet are pinned below and
 * may only leave: move a spec to the wait, then take it off the list. A new file is not on it.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const DIR = path.resolve(__dirname, '../e2e/browser')

/** Files that start a session by the API and click its row without the wait, as of 2026-12-19. Only shrinks. */
const PINNED = new Set([
  'board-kanban.spec.ts',
  'notice-close.spec.ts',
  'pr-status-pill.spec.ts',
  'session-header-chips-hold-place.spec.ts',
  'session-header-labels.spec.ts',
  'session-header-title-row.spec.ts',
  'task-board-items.spec.ts',
  'task-board-view.spec.ts',
  'thread-id-links.spec.ts',
  'voice-mic-everywhere.spec.ts',
])

const ROUTE = /['"`]\/api\/sessions\/quick-start['"`]/g
/** The route named in a check of a request or response the page made (`pathname === '...'`, `url().includes(...)`). */
const WATCHED = /(?:pathname|url\(\)|url)\s*(?:===|==|\.includes\(|\.endsWith\()\s*$/
const TITLE_CLICK = /todo-item-title[^\n]*\.click\(/
const WAITS = /\bwaitForSessionLink\(/

/** The file posts to the quick-start route itself: a mention of the route that is not a check of the page's own request. */
export function startsByApi(text: string): boolean {
  for (const m of text.matchAll(ROUTE)) {
    const before = text.slice(Math.max(0, m.index! - 60), m.index!)
    if (!WATCHED.test(before)) return true
  }
  return false
}

/** The file is a member of the class and does not wait for the link. */
export function clicksBeforeLink(text: string): boolean {
  return startsByApi(text) && TITLE_CLICK.test(text) && !WAITS.test(text)
}

describe('a session started by the API is linked before its row is clicked', () => {
  it('reads the shapes', () => {
    const start = "const r = await page.request.post('/api/sessions/quick-start', { data })"
    const click = "await row.locator('.todo-item-title').click()"
    expect(clicksBeforeLink([start, click].join('\n'))).toBe(true)
    expect(clicksBeforeLink([start, 'await waitForSessionLink(page.request, taskId, sessionId)', click].join('\n'))).toBe(false)
    // The page's own start, watched: not a start by the API.
    expect(clicksBeforeLink(["page.waitForResponse((r) => new URL(r.url()).pathname === '/api/sessions/quick-start')", click].join('\n'))).toBe(false)
    expect(clicksBeforeLink([start, "await row.locator('.todo-item-content').click()"].join('\n'))).toBe(false)
  })

  it('every such spec waits for the link (the pinned ones may only leave the list)', () => {
    const members = fs.readdirSync(DIR).filter((f) => f.endsWith('.ts')).sort()
      .filter((f) => clicksBeforeLink(fs.readFileSync(path.join(DIR, f), 'utf8')))
    const fresh = members.filter((f) => !PINNED.has(f))
    expect(fresh, 'call waitForSessionLink (tests/e2e/browser/home-search-open.ts) after the start, before the row click').toEqual([])
    const gone = [...PINNED].filter((f) => !members.includes(f))
    expect(gone, 'these wait for the link now (or start no session by the API): take them off PINNED').toEqual([])
  })
})
