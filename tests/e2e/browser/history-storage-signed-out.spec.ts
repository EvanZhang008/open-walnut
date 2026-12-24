/**
 * A conversation kept in the history storage while Walnut is signed out of it (2026-12-24: the page
 * said "Its machine did not answer" and he would think it was lost). Opening it says what is true,
 * and once the storage signs in the conversation shows with no reload (a message that waits to
 * continue one says the same: parked-auto-retry-words.spec.ts). The storage is the remote history fixture's; its session's recorded profile is unknown
 * here, and the spec points the setting at an unknown one too, then back at the working one.
 */
import { test, expect, type Page } from '@playwright/test'
import { ARCHIVED_LAST_ANSWER } from './archived-history-fixture'
import { REMOTE_PROFILE, SIGNED_OUT_IDS, SIGNED_OUT_PROFILE } from './remote-history-fixture'
import { waitForBoardList } from './home-navigation-helpers'
import { taskRowFromSearch } from './home-search-open'
import { HISTORY_STORAGE_SIGNED_OUT } from '../../../src/core/history-remote/stored-history-words'

const SHOTS = process.env.HISTORY_SHOTS

async function setProfile(page: Page, profile: string): Promise<void> {
  const config = (await (await page.request.get('/api/config')).json()) as { config?: { session?: { history_remote?: object } }; session?: { history_remote?: object } }
  const now = (config.config ?? config).session?.history_remote
  expect(now).toBeTruthy()
  const res = await page.request.put('/api/config', {
    headers: { 'x-walnut-config-write': 'merge' },
    data: { session: { history_remote: { ...now, auth: { method: 'profile', profile } } } },
  })
  expect(res.ok()).toBeTruthy()
}

test('signed out of the history storage: opening says so, and the conversation shows by itself after the sign-in', async ({ page }) => {
  test.setTimeout(150_000)
  await setProfile(page, SIGNED_OUT_PROFILE)
  try {
    await page.goto('/')
    await waitForBoardList(page)
    const row = await taskRowFromSearch(page, SIGNED_OUT_IDS.title, SIGNED_OUT_IDS.task)
    await row.locator('.todo-item-title').click()
    const panel = page.locator(`.session-panel[data-session-id="${SIGNED_OUT_IDS.sid}"]`)
    const card = panel.getByTestId('history-not-readable-conversation')
    await expect(card).toBeVisible({ timeout: 30_000 })
    await expect(card).toContainText("This conversation can't be loaded right now")
    await expect(card).toContainText(HISTORY_STORAGE_SIGNED_OUT)
    await expect(panel.getByText('No messages yet', { exact: false })).toHaveCount(0)
    await expect(panel.locator('.session-history-stale-banner')).toHaveCount(0)
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/open.png` })
    // Still signed out: Try again keeps the same words.
    await card.getByTestId('history-not-readable-retry').click()
    await expect(card).toContainText(HISTORY_STORAGE_SIGNED_OUT)

    await setProfile(page, REMOTE_PROFILE)
    // A failed sign-in is asked again within CREDENTIAL_RETRY_MS, and the page asks every ten seconds.
    await expect(panel.getByText(ARCHIVED_LAST_ANSWER)).toBeVisible({ timeout: 75_000 })
    await expect(card).toHaveCount(0)
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/after-sign-in.png` })
  } finally {
    await setProfile(page, REMOTE_PROFILE)
  }
})
