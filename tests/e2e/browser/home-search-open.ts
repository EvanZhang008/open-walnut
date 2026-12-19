/**
 * Reach a task's row, or open its session's panel, from Home the way a person finds it: the task
 * search, then the row. One place for the wait every spec doing this needs
 * (tests/scripts/home-search-open-ratchet.test.ts counts the specs that still type and wait on their own).
 *
 * The wait is a readiness wait, not an assertion about speed. The board search answers in well
 * under a second on an idle machine, but the row is drawn only once the page has its task list:
 *  - WebKit at load 70 missed a 5 s wait repeatedly;
 *  - 2026-12-16, Chromium at load 138: the server answered the list in 22 ms and the search in
 *    70 ms, and the page still read "Loading tasks..." 15 s later, so ask-about-this-focus.spec.ts
 *    failed all four tests on its first step with a single 15 s wait.
 * A query typed right after mount can also be wiped by a late state load, so it is typed again
 * until the row is there.
 */
import { expect, type APIRequestContext, type Locator, type Page } from '@playwright/test'

export interface OpenFromSearchOpts {
  /** How long the page may take to draw the row (and open the panel): default 30 s. */
  readyMs?: number
}

const searchField = (page: Page): Locator => page.locator('.todo-search-input')

/** The Home list's row of task `taskId`. */
export const taskRow = (page: Page, taskId: string): Locator => page.locator(`.todo-panel-item[data-task-id="${taskId}"]`)

/** Runs `step` until it passes or `readyMs` ran out, then says how the page has the task search. */
async function untilReady(page: Page, opts: OpenFromSearchOpts, step: () => Promise<void>): Promise<void> {
  try {
    await expect(step).toPass({ timeout: opts.readyMs ?? 30_000 })
  } catch (err) {
    throw new Error(`${err instanceof Error ? err.message : String(err)}\n\nThe task search, as the page has it: ${await describeSearchField(page)}`)
  }
}

/**
 * One pass: the query is in the task search (typed again if a late state load wiped it) and the
 * row shows. Every step is bounded: an unbounded inputValue/fill that waits on a field it cannot
 * use never returns, so toPass neither retried nor said why (CI, 2026-11-15: an 800px window
 * failed with only "Timeout ... waiting on the predicate" and no search ever reached the server).
 */
async function rowShows(page: Page, query: string, row: Locator): Promise<void> {
  const search = searchField(page)
  if (await search.inputValue({ timeout: 5_000 }) !== query) await search.fill(query, { timeout: 5_000 })
  await expect(row).toBeVisible({ timeout: 5_000 })
}

/**
 * Types `query` in Home's task search and returns the row of task `taskId` once the page drew it.
 * What a spec does with the row (its title, its menu, its checkbox) is the spec's own.
 */
export async function taskRowFromSearch(page: Page, query: string, taskId: string, opts: OpenFromSearchOpts = {}): Promise<Locator> {
  const row = taskRow(page, taskId)
  await untilReady(page, opts, () => rowShows(page, query, row))
  return row
}

/**
 * Types `sessionId` in Home's task search, clicks the title of task `taskId` and waits for `panel`.
 * A panel already open is left alone (clicking its task again would close it).
 *
 * The panel can also come back by itself after a reload (a full-screen one is kept:
 * hooks/fullscreen-owner.ts), mounting after networkidle and over the task row; every pass checks
 * for it first, so the row's click never waits on a sheet that covers it.
 */
export async function openSessionFromTaskSearch(
  page: Page, sessionId: string, taskId: string, panel: Locator, opts: OpenFromSearchOpts = {},
): Promise<void> {
  const row = taskRow(page, taskId)
  await untilReady(page, opts, async () => {
    if (await panel.isVisible()) return
    await rowShows(page, sessionId, row)
    if (await panel.isVisible()) return
    await row.locator('.todo-item-title').click({ timeout: 5_000 })
    // A click that went through opens it: wait here, never click the row a second time.
    await expect(panel).toBeVisible({ timeout: 20_000 })
  })
}

/**
 * Waits until task `taskId` names session `sessionId` on the server. A start through the API
 * (POST /api/sessions/quick-start) answers with the session's id before its CLI is up; the task
 * names its session only once the spawn is confirmed (src/core/sessions/start-link.ts), which a
 * loaded host takes seconds to do. A click on the task's row before the page has that link only
 * selects the task, and its session's panel never opens (2026-12-19, CI: the Drawing spec's click
 * left Home on its first-start draft). Call it before Home loads, so the page reads its task list
 * with the link in it. tests/scripts/api-start-row-click-ratchet.test.ts holds the specs to it.
 */
export async function waitForSessionLink(request: APIRequestContext, taskId: string, sessionId: string, opts: OpenFromSearchOpts = {}): Promise<void> {
  await expect.poll(async () => {
    const res = await request.get(`/api/tasks/${encodeURIComponent(taskId)}`)
    if (!res.ok()) return `GET /api/tasks/${taskId}: ${res.status()}`
    // session_id: the field a row's click reads first (resolveTaskSessionId).
    const { task } = await res.json() as { task?: { session_id?: string } }
    return task?.session_id === sessionId ? 'linked' : `names ${task?.session_id ?? 'no session'}`
  }, { timeout: opts.readyMs ?? 60_000, message: `task ${taskId} names its session ${sessionId}` }).toBe('linked')
}

/** Why the Home task search could not be used: how many fields, the first one's box, value and
 *  hiding ancestors, the task panel's width and class, the viewport, and what holds the focus. */
async function describeSearchField(page: Page): Promise<string> {
  // A page whose main thread never yields answers nothing: say so instead of waiting out the test.
  const frozen = new Promise<string>((resolve) => setTimeout(() => resolve('no answer from the page in 3s (its main thread is busy)'), 3_000))
  try {
    return await Promise.race([frozen, page.evaluate(() => {
      const fields = document.querySelectorAll<HTMLInputElement>('.todo-search-input')
      const input = fields[0]
      const panel = document.querySelector<HTMLElement>('.main-page-todo')
      const box = (el: Element | null | undefined) => {
        if (!el) return 'none'
        const r = el.getBoundingClientRect()
        return `${Math.round(r.x)},${Math.round(r.y)} ${Math.round(r.width)}x${Math.round(r.height)}`
      }
      const hidden = input?.closest('[inert], .collapsed, [aria-hidden="true"]')
      const style = input ? getComputedStyle(input) : null
      const active = document.activeElement
      return JSON.stringify({
        fields: fields.length,
        field: box(input),
        value: input?.value ?? null,
        display: style?.display ?? null,
        visibility: style?.visibility ?? null,
        checkVisibility: input && 'checkVisibility' in input ? input.checkVisibility() : null,
        hiddenBy: hidden ? `${hidden.tagName.toLowerCase()}.${[...hidden.classList].join('.')}` : null,
        toolbar: box(document.querySelector('.todo-panel-toolbar')),
        panel: panel ? `${box(panel)} ${panel.className}` : 'none',
        rows: document.querySelectorAll('.todo-panel-item[data-task-id]').length,
        loading: !!document.querySelector('[data-testid="todo-loading"]'),
        viewport: `${innerWidth}x${innerHeight}`,
        active: active ? `${active.tagName.toLowerCase()}${active.className ? `.${String(active.className).split(' ').join('.')}` : ''}` : null,
        path: location.pathname,
      })
    })])
  } catch (err) {
    return `unreadable (${err instanceof Error ? err.message : String(err)})`
  }
}
