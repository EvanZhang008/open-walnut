/**
 * The developer switch "Show lines Walnut hides" (`ui.show_hidden_lines`, web/src/hooks/useShowHiddenLines.ts)
 * pinned for one page: its config read says the switch is `on` (undefined: unset) and, when given,
 * the server's `installDir`; its config writes go nowhere, so the shared fixture server's setting
 * never changes. Used by session-hidden-lines.spec.ts and hidden-card-lines.spec.ts.
 */
import type { Page } from '@playwright/test'

export async function pinHiddenLines(page: Page, on: boolean | undefined, installDir?: string | null): Promise<void> {
  await page.route('**/api/config', async (route) => {
    if (route.request().method() !== 'GET') {
      await route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' })
      return
    }
    const res = await route.fetch()
    const body = await res.json() as { config: { ui?: Record<string, unknown> }; installDir?: string | null }
    const ui = { ...(body.config.ui ?? {}) }
    if (on === undefined) delete ui.show_hidden_lines; else ui.show_hidden_lines = on
    body.config.ui = ui
    if (installDir !== undefined) body.installDir = installDir
    await route.fulfill({ response: res, json: body })
  })
}
