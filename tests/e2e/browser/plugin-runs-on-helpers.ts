/**
 * What the plugin "Runs on" specs share (plugin-runs-on.spec.ts, plugin-runs-on-review-shots.spec.ts):
 * the JSON answer of a page.route, this window's reading of the experiment, and the way to the Apps page.
 */
import { expect, type Page, type Route } from '@playwright/test'

export const json = (route: Route, body: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })

/** Only this window reads the experiment as given; the server's own switch is never written. */
export async function experiment(page: Page, on: boolean): Promise<void> {
  await page.route((url) => url.pathname === '/api/config', async (route) => {
    if (route.request().method() !== 'GET') return route.continue()
    const response = await route.fetch()
    const body = await response.json() as { config?: { experimental?: Record<string, boolean> } }
    body.config = { ...body.config, experimental: { ...(body.config?.experimental ?? {}), plugin_backend_on_host: on } }
    await route.fulfill({ response, json: body })
  })
}

/** The Apps page, the way a person gets there: the app's own row in the side bar. */
export async function openApps(page: Page): Promise<void> {
  await page.goto('/')
  await expect(page.getByTestId('sidebar-core-app-apps')).toBeVisible({ timeout: 60_000 })
  await page.waitForLoadState('networkidle')
  // A click while the app still mounts can be lost: click again until the page is there.
  await expect(async () => {
    await page.getByTestId('sidebar-core-app-apps').click()
    await expect(page.getByTestId('apps-page')).toBeVisible({ timeout: 10_000 })
  }).toPass({ timeout: 60_000 })
}
