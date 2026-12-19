/**
 * Helpers for the home task panel's status sections and layout designs
 * (web/src/components/tasks/status-sections.ts, StatusSections.tsx, panel-design.ts).
 *
 * With the Status filter at its default and no search, the panel draws its tasks
 * under status headings. Flat (the default): Watching, Needs you (no heading), Working,
 * Waiting and Completed, with no list. By project: Watching on top, the list
 * itself, and each project folding its own waiting and completed rows. These replaced the old footer ("N Waiting hidden", "N Complete hidden",
 * "N not available yet: show").
 */
import { expect, test, type APIRequestContext, type BrowserContext, type Locator, type Page } from '@playwright/test'

export type StatusSectionKey = 'watching' | 'needs' | 'working' | 'waiting' | 'notstarted' | 'background' | 'done'
/** 'status' is Flat (the product default), 'project' By project (what every page's storage starts with). */
export type PanelDesign = 'status' | 'project'

/** Keys must match panel-design.ts / status-sections.ts. */
export const LS_PANEL_DESIGN_KEY = 'walnut-todo-panel-design'
export const LS_STATUS_SECTIONS_KEY = 'walnut-todo-status-sections'

/**
 * Pick the panel layout before the first render: call BEFORE `page.goto()`.
 * Every page's storage starts with 'project' (playwright.config.ts storageState; By project, the list with its rows in their
 * tiers and projects); a spec about Flat presets 'status'. Takes a context too, so a second page of the same
 * context (an observer tab) gets the same layout. The key is ui-prefs mirrored, so
 * pair this with `isolateUiPrefs` (or `isolateUiPrefsContext`) to keep the pick out
 * of the shared fixture's preferences.
 */
export async function presetPanelDesign(target: Page | BrowserContext, design: PanelDesign): Promise<void> {
  await target.addInitScript(([key, value]) => {
    try { localStorage.setItem(key, value) } catch { /* storage off */ }
  }, [LS_PANEL_DESIGN_KEY, design] as const)
}

/**
 * A returning visitor's folds for a context the config's storageState does not reach (a
 * persistent context, the extension's own profile): the folds a first visit kept before, only
 * Parked folded, Watching and Needs you open (playwright.config.ts `storageState`). A first visit
 * folds every region of a board that holds work (first-visit-folds.ts). Set only when absent, so
 * a fold the spec makes survives its own reloads.
 */
export async function presetReturningFolds(target: Page | BrowserContext): Promise<void> {
  await target.addInitScript(([sections, status]) => {
    try {
      if (localStorage.getItem(sections) === null) localStorage.setItem(sections, '["wait"]')
      if (localStorage.getItem(status) === null) localStorage.setItem(status, '{}')
    } catch { /* storage off */ }
  }, ['walnut-todo-collapsed-sections', LS_STATUS_SECTIONS_KEY] as const)
}

/**
 * `isolateUiPrefs` for every page of a context: the boot GET answers the fixture's
 * one shared pref (the chat slot closed), and PUTs are dropped, so nothing this
 * context stores reaches another spec through the fixture server.
 */
export async function isolateUiPrefsContext(context: BrowserContext): Promise<void> {
  const prefs = { 'open-walnut-home-chat-visible': { v: 'false', ts: 1 } }
  await context.route('**/api/ui-prefs', async (route) => {
    const body = route.request().method() === 'GET' ? JSON.stringify({ prefs }) : '{"ok":true}'
    await route.fulfill({ status: 200, contentType: 'application/json', body })
  })
}

/** The section's heading (a div holding the one toggle button). */
export const statusSection = (scope: Page | Locator, key: StatusSectionKey): Locator => scope.getByTestId(`status-section-${key}`).first()
/** The heading's toggle: a button with aria-expanded. */
export const statusSectionToggle = (scope: Page | Locator, key: StatusSectionKey): Locator => statusSection(scope, key).locator('button[aria-expanded]')
export const statusSectionCount = (scope: Page | Locator, key: StatusSectionKey): Locator => scope.getByTestId(`status-section-${key}-count`).first()
/** The rows of an open section. */
export const statusSectionRows = (scope: Page | Locator, key: StatusSectionKey): Locator => scope.getByTestId(`status-section-${key}-rows`).first()
/** One task's card inside an open section. */
export const statusSectionCard = (scope: Page | Locator, key: StatusSectionKey, taskId: string): Locator =>
  statusSectionRows(scope, key).locator(`[data-task-id="${taskId}"]`)

/** The number the section's heading shows (waits for the heading to be drawn). */
export async function statusSectionCountOf(scope: Page | Locator, key: StatusSectionKey, timeout = 15_000): Promise<number> {
  const count = statusSectionCount(scope, key)
  await expect(count).toBeVisible({ timeout })
  return Number(((await count.textContent()) ?? '').trim())
}

/** Open or fold one section through its heading, the way a user does. */
export async function setStatusSectionOpen(scope: Page | Locator, key: StatusSectionKey, open: boolean): Promise<void> {
  const toggle = statusSectionToggle(scope, key)
  await expect(toggle).toBeVisible({ timeout: 15_000 })
  if ((await toggle.getAttribute('aria-expanded')) !== String(open)) await toggle.click()
  await expect(toggle).toHaveAttribute('aria-expanded', String(open))
}

/**
 * An open section draws its rows in batches of 30: click its "Show more" until the
 * task's card is drawn (the shared fixture board may hold many waiting or completed
 * tasks from other specs).
 */
/** A row's asks (ActionNeeded): drawn right under the row, never inside it (the row is a button). */
export const asksOf = (row: Locator): Locator => row.locator('xpath=following-sibling::*[1][@data-asks-for]')

/**
 * A task's ask block shows one ask at a time (web/src/components/actions/ask-pages.ts): page it from
 * its first page until `item` (a locator inside `block`) is the one shown.
 */
export async function pageToAsk(block: Locator, item: Locator, max = 12): Promise<Locator> {
  const prev = block.getByTestId('action-page-prev')
  const next = block.getByTestId('action-page-next')
  for (let i = 0; i < max && (await item.count()) === 0 && (await prev.count()) > 0 && !(await prev.isDisabled()); i++) await prev.click()
  for (let i = 0; i < max && (await item.count()) === 0 && (await next.count()) > 0 && !(await next.isDisabled()); i++) await next.click()
  await expect(item).toBeVisible({ timeout: 15_000 })
  return item
}

/** The task as the server stores it now: its phase and user status (null: no such task there, a routed one). */
async function storedStatusOf(request: APIRequestContext, taskId: string): Promise<{ phase?: string; state?: string } | null> {
  const response = await request.get(`/api/tasks/${taskId}`)
  if (response.status() === 404) return null
  expect(response.ok()).toBe(true)
  const task = ((await response.json()) as { task?: { phase?: string; user_status?: { state?: string } } }).task
  return task ? { phase: task.phase, state: task.user_status?.state } : null
}

/**
 * A turn's end moves the task's phase to NEED_ACTION at once, but the status sync stores its
 * hand-back HANDBACK_SETTLE_MS (20 s) later (src/core/user-status-sync.ts handBackSettlesAt): until
 * then its stored status, and with it its row, still reads Working or Waiting.
 */
const inHandBackHold = (s: { phase?: string; state?: string } | null): boolean =>
  !!s && s.phase === 'NEED_ACTION' && (s.state === 'working' || s.state === 'waiting')

/**
 * Wait out a task's hand-back hold (above), so a row looked for under Needs you right after its
 * turn gets its window from the store, not from the turn's end, which the hold outlasts. Returns
 * at once when the task is not held, or once `card` is drawn.
 */
export async function waitOutHandBackHold(request: APIRequestContext, taskId: string, card?: Locator): Promise<void> {
  if (!inHandBackHold(await storedStatusOf(request, taskId))) return
  // The calling test gets the hold on top of its own time, never a default timeout cut short.
  test.info().setTimeout(test.info().timeout + 60_000)
  await expect.poll(async () => (!!card && (await card.count()) > 0) || !inHandBackHold(await storedStatusOf(request, taskId)), {
    timeout: 60_000, message: `task ${taskId}: its turn's hand-back is stored (it still reads Working or Waiting)`,
  }).toBe(true)
}

const pageOf = (scope: Page | Locator): Page => typeof (scope as Locator).page === 'function' ? (scope as Locator).page() : scope as Page

export async function showSectionCard(scope: Page | Locator, key: StatusSectionKey, taskId: string, maxClicks = 40): Promise<Locator> {
  const card = statusSectionCard(scope, key, taskId)
  const more = scope.getByTestId(`status-section-${key}-more`).first()
  // A task whose turn just ended reaches Needs you only once its hand-back is stored.
  if (key === 'needs') await waitOutHandBackHold(pageOf(scope).request, taskId, card)
  for (let i = 0; i < maxClicks && (await card.count()) === 0; i++) {
    if ((await more.count()) === 0) break
    if (await more.isDisabled()) { await expect(more).toBeEnabled({ timeout: 15_000 }).catch(() => undefined); continue }
    // The row can go between the check and the click (the archive it asked for has
    // arrived and every row is drawn): a short click that may miss, then look again.
    await more.click({ timeout: 3_000 }).catch(() => undefined)
    await card.waitFor({ state: 'attached', timeout: 1_000 }).catch(() => undefined)
  }
  await expect(card).toBeVisible({ timeout: 15_000 })
  return card
}

/**
 * Open a tier's inline "Add to <Tier>…" row from the tier's "+" → New task. A tier
 * that holds tasks no longer draws the standing ghost row; the "+" is the way in.
 * `heading` is the tier's heading: the solo tier view's `tier-view-bar`, or a tier
 * sub-heading in the All view. Handles both shapes of the control: a "+" that opens
 * a menu, a "···" heading menu, and a "+" with one verb that acts at once.
 */
export async function openTierInlineAdd(page: Page, heading: Locator): Promise<Locator> {
  const input = page.locator('.focus-inline-add input')
  await expect(async () => {
    await heading.hover()
    const plus = heading.locator('[data-testid="plus-menu-trigger"], .navigation-more').first()
    await plus.click({ timeout: 3_000 })
    if ((await input.count()) === 0) {
      const item = page.locator('[data-testid="plus-menu"] .task-kebab-item, [role="menuitem"]').filter({ hasText: /^\s*New task\s*$/ }).first()
      await item.click({ timeout: 3_000 })
    }
    await expect(input).toBeVisible({ timeout: 3_000 })
  }).toPass({ timeout: 20_000 })
  return input
}

/**
 * A turn running now on `taskId` (the fixture's mock CLI holds a `slow:` turn), so the task
 * reads Working by its user status: Working is a turn that runs now (src/core/user-status.ts),
 * and a task only marked In progress waits. Returns the session id for endRunningTurn.
 */
export async function startRunningTurn(request: APIRequestContext, taskId: string, ms = 300_000): Promise<string> {
  const dirs = (await (await request.get('/api/sessions/working-dirs')).json()) as { dirs: Array<{ cwd: string }> }
  const cwd = dirs.dirs.find((d) => /\/ps-fixture\/projects\/walnut$/.test(d.cwd))?.cwd
  expect(cwd, 'ps-fixture/projects/walnut seed').toBeTruthy()
  const res = await request.post('/api/sessions/quick-start', { data: { cwd, message: `slow:${ms} running probe`, taskId } })
  expect(res.ok(), await res.text()).toBe(true)
  const { sessionId } = (await res.json()) as { sessionId: string }
  await expect.poll(async () => {
    const b = (await (await request.get(`/api/sessions/${sessionId}`)).json()) as { session?: { process_status?: string } }
    return b.session?.process_status
  }, { timeout: 90_000 }).toBe('running')
  await expect.poll(async () => {
    const b = (await (await request.get(`/api/tasks/${taskId}`)).json()) as { task?: { user_status?: { state?: string } }; user_status?: { state?: string } }
    return (b.task ?? b).user_status?.state
  }, { timeout: 60_000 }).toBe('working')
  return sessionId
}

/** End the turn only (an interrupt, which the mock CLI answers by ending it); the process stays, idle. */
export async function interruptTurn(request: APIRequestContext, sessionId: string): Promise<void> {
  await request.post(`/api/sessions/${sessionId}/interrupt`).catch(() => {})
  await expect.poll(async () => {
    const b = (await (await request.get(`/api/sessions/${sessionId}`)).json().catch(() => ({}))) as { session?: { process_status?: string } }
    return b.session?.process_status
  }, { timeout: 30_000 }).not.toBe('running').catch(() => {})
}

/** End the turn, then the session (cleanup). */
export async function endRunningTurn(request: APIRequestContext, sessionId: string): Promise<void> {
  await interruptTurn(request, sessionId)
  await request.post(`/api/sessions/${sessionId}/terminate`).catch(() => {})
}

/**
 * A live turn that ended with only its result handed the task back To read: its report came
 * (the mock answers Walnut's status question) and asked the user nothing, so the card is no
 * Needs you (session-status.ts taskNeedsAction) and the task never reads Waiting on that report.
 */
export async function expectHandedBackToRead(page: Page, taskId: string, card: Locator): Promise<void> {
  // The poll below may wait out the hand-back hold (HANDBACK_SETTLE_MS, 20 s) and work still
  // running: the calling test gets that time on top of its own, never a default timeout cut short.
  test.info().setTimeout(test.info().timeout + 60_000)
  // Until then it reads Working while work it started still runs (a background agent the turn
  // resumed can outlive the turn by tens of seconds), or Waiting a moment on its report.
  await expect.poll(async () => (await storedStatusOf(page.request, taskId))?.state, { timeout: 60_000 }).toBe('read')
  await expect(card).not.toHaveClass(/needs-action/)
}
