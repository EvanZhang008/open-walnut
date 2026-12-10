/**
 * What the specs of a reply streamed onto its thread's card share (card-stream.spec.ts,
 * thread-room-lets-go.spec.ts): a mock session's task with Threads on, its Threads view open beside
 * the chat, the words its session says (the mock CLI's directive), a gate file that pauses them, and
 * the task's Threads only view (card-stream-onscreen.spec.ts).
 */
import fs from 'node:fs'
import { expect, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { REAL_PANEL, draftComposer, openDraftOnCwd } from './draft-helpers'
import { isolateUiPrefs, presetPanelView } from './todo-panel-helpers'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
export const API = `http://localhost:${TEST_PORT}`

export async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${API}${path}`, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status} ${await res.text()}`)
  return (res.status === 204 ? undefined : await res.json()) as T
}

export async function openHome(page: Page): Promise<void> {
  await page.setContent(`<a href="${API}/">Open Walnut</a>`)
  await page.getByRole('link', { name: 'Open Walnut', exact: true }).click()
  await page.waitForLoadState('load') // the dev server holds load until the console's modules are in
  await expect(page.locator('.todo-panel')).toBeVisible({ timeout: 90_000 })
}

/**
 * The words the session says, as the mock CLI reads them (`{thread}` is the thread his message went
 * to): 60 ms a chunk, paused at `[[gate]]` until `gate` is written.
 */
export function sayDirective(lines: readonly string[], gate: string): string {
  return `chunk-delay:60 stream-partial-say:${Buffer.from(lines.join('\n')).toString('base64url')} gate:${gate}`
}

/** Gate files of a spec: one per stream, removed with `clear`. */
export function gates(stamp: string) {
  const made: string[] = []
  let root = ''
  return {
    async make(name: string): Promise<string> {
      root ||= (await discoverBrowserFixture(TEST_PORT)).fixtureRoot
      const gate = `${root}/card-stream-gate-${stamp}-${name}`
      fs.rmSync(gate, { force: true })
      made.push(gate)
      return gate
    },
    open: (gate: string) => fs.writeFileSync(gate, 'open'),
    clear: () => { for (const gate of made) fs.rmSync(gate, { force: true }) },
  }
}

/** A mock session's task with Threads on, its Threads view open beside the chat (`made` takes the task to clean up). */
export async function helperWithThreads(page: Page, made: string[], title: string): Promise<{ panel: Locator; pane: Locator; sessionId: string; taskId: string }> {
  await isolateUiPrefs(page)
  await presetPanelView(page, { section: 'all', project: '' })
  await openHome(page)
  const { fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  await openDraftOnCwd(page, `${fixtureRoot}/projects/walnut`, { engine: 'Claude' })
  const started = page.waitForResponse((r) => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/sessions/quick-start')
  await draftComposer(page).fill('snapshot-clean-turn:Garden helper ready')
  await draftComposer(page).press('Enter')
  const { taskId, sessionId } = (await (await started).json()) as { taskId: string; sessionId: string }
  made.push(taskId)
  await api('PATCH', `/api/tasks/${taskId}`, { title })
  const panel = page.locator(`${REAL_PANEL}[data-session-id="${sessionId}"]`)
  await expect(panel.getByText('Garden helper ready', { exact: true }).first()).toBeVisible({ timeout: 60_000 })

  // Threads on for the task (his switch), then its chip opens the view beside the chat.
  await api('PATCH', `/api/tasks/${taskId}`, { threads_on: true })
  const chip = panel.getByTestId('session-threads-chip')
  await expect(chip).toBeVisible({ timeout: 30_000 })
  // The chip toggles the view: clicked only while the view is not there (the panel may open it as
  // Threads come on, and a click would close it), until it is.
  const pane = page.getByTestId('session-threads-pane')
  await expect(async () => {
    if (!(await pane.isVisible())) await chip.click()
    await expect(pane).toBeVisible({ timeout: 5_000 })
  }).toPass({ timeout: 30_000 })
  return { panel, pane, sessionId, taskId }
}

/** The page is the task's Threads (Threads only), picked from the composer's + menu. */
export async function threadsOnlyView(page: Page, panel: Locator): Promise<Locator> {
  await panel.locator('.session-panel-input .chat-plus-btn').first().click()
  await panel.locator('.session-panel-input .chat-plus-group > .chat-plus-menu').getByTestId('plus-choice-threads').click()
  const flyout = page.getByRole('menu', { name: 'Threads' })
  await expect(flyout).toBeVisible()
  await flyout.getByRole('menuitemradio', { name: /^Threads only/ }).click()
  const view = panel.getByTestId('threads-only-view')
  await expect(view).toBeVisible({ timeout: 15_000 })
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  return view
}
