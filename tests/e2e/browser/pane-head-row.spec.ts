/**
 * The head of every list column stands on the shell's header row (standard.md "Page heads";
 * web/src/styles/page-head.css, `.pane-head`; pane-head-row.ts says what is measured and why).
 * Passwords' two heads are measured where its vault is open, in passwords.spec.ts.
 */
import { test, expect, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { isolateUiPrefsContext } from './status-section-helpers'
import { expectHeadOnShellRow, expectKeysOnShellRow, expectPaneHeadOnShellRow } from './pane-head-row'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)

// It opens the sidebar, a synced layout pref: kept off the shared fixture.
test.beforeEach(async ({ context }) => { await isolateUiPrefsContext(context) })

async function openFromSidebar(page: Page, href: string) {
  await page.locator(`a.sidebar-link[href="${href}"]`).first().click()
  await expect(page).toHaveURL(new RegExp(`${href}(/|$|\\?|#)`))
}

test('Org, Settings, Memory, Notes and Tasks put their column heads on the shell row', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.goto('/')
  await page.waitForLoadState('domcontentloaded')
  if ((await page.locator('.sidebar.collapsed').count()) > 0) await page.locator('.sidebar-collapse-btn').click()
  await expect(page.locator('.sidebar-header')).toBeVisible()

  await page.getByTestId('sidebar-org').click()
  await expect(page.getByTestId('org-page')).toBeVisible()
  await expectPaneHeadOnShellRow(page.locator('.org-list-head'), "Org's list")
  // The search under a head starts 8 px below it.
  const gap = async (head: string, field: string) => {
    const h = await page.locator(head).boundingBox()
    const f = await page.locator(field).first().boundingBox()
    return f!.y - (h!.y + h!.height)
  }
  expect(await gap('.org-list-head', '.org-search-field')).toBe(8)

  await openFromSidebar(page, '/settings')
  await expectPaneHeadOnShellRow(page.locator('.settings-nav-title'), "Settings' list")
  expect(await gap('.settings-nav-title', '.settings-filter-wrap .wn-field')).toBe(8)

  // Memory has no sidebar entry: Settings' own row opens it.
  await page.locator('.settings-nav-item', { hasText: /^\s*Memory/ }).first().click()
  await expect(page).toHaveURL(/\/memory/)
  await expectPaneHeadOnShellRow(page.locator('.memory-tree-header'), "Memory's list")
  expect(await gap('.memory-tree-header', '.memory-tree-filter .wn-field')).toBe(8)

  // The Tasks page has no pane title: its toolbar and its Projects label are the two heads.
  await openFromSidebar(page, '/tasks')
  await expectPaneHeadOnShellRow(page.locator('.tp-toolbar'), "the Tasks page's toolbar")
  await expectPaneHeadOnShellRow(page.locator('.tp-rail-title'), "the Tasks page's Projects label")

  await openFromSidebar(page, '/notes')
  await expectPaneHeadOnShellRow(page.locator('.notes-tree-header'), "Notes' list")
  expect(await gap('.notes-tree-header', '.notes-tree-search .wn-field')).toBe(8)
})

test("Home: the task panel's toolbar and an open session's tools stand on the shell row", async ({ page, request }) => {
  // A real session of the fixture's mock CLI: quick-start with an empty message boots it and it waits.
  const { fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  const res = await request.post('/api/sessions/quick-start', { data: { cwd: `${fixtureRoot}/projects/walnut`, message: '' } })
  expect(res.ok(), await res.text()).toBeTruthy()
  const { sessionId } = await res.json() as { sessionId: string }

  await page.setViewportSize({ width: 1280, height: 800 })
  await page.setContent('<a id="fixture-deep-link">Open the session</a>')
  await page.locator('#fixture-deep-link').evaluate((element, href) => { (element as HTMLAnchorElement).href = href }, `http://localhost:${TEST_PORT}/sessions?id=${sessionId}`)
  await page.locator('#fixture-deep-link').click()
  await page.waitForLoadState('load')
  const panel = page.locator(`.session-panel[data-session-id="${sessionId}"]`)
  await expect(panel).toBeVisible({ timeout: 30_000 })
  if ((await page.locator('.sidebar.collapsed').count()) > 0) await page.locator('.sidebar-collapse-btn').click()
  await expect(page.locator('.sidebar-header')).toBeVisible()

  // Neither is a pane head (an overlay toolbar; a header of two rows): both take the row's padding.
  await expectKeysOnShellRow(page.locator('.todo-panel-toolbar'), "Home's task panel toolbar")
  await expectKeysOnShellRow(panel.locator('.session-meta-row-2'), "the session header's tools row")
  // The header starts at the window's top, as the shell's does.
  const top = await panel.locator('.session-panel-header').evaluate((el) => el.getBoundingClientRect().top - (document.querySelector('.sidebar-header')?.getBoundingClientRect().top ?? 0))
  expect(Math.abs(top), `the session header starts ${top} px from the shell header's top`).toBeLessThanOrEqual(0.5)
})

test("Home: a draft alone in the strip has a header of one row, the shell's row whole", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.goto('/')
  await page.waitForLoadState('domcontentloaded')
  if ((await page.locator('.sidebar.collapsed').count()) > 0) await page.locator('.sidebar-collapse-btn').click()
  await expect(page.locator('.sidebar-header')).toBeVisible()
  // The isolated prefs open no session column, so the draft stands alone.
  await expect(page.locator('.main-page-session-column .session-panel:not(.draft-session-panel)')).toHaveCount(0)
  if ((await page.locator('.main-page-session-column .draft-session-panel').count()) === 0) await page.locator('.new-launcher-btn').click()
  const header = page.locator('.main-page-session-column .draft-session-panel > .session-panel-header')
  await expect(header.locator('.draft-header-tool-row')).toBeHidden()
  // Its title, its close and its line: where the sidebar's header and the task panel's toolbar have theirs.
  await expectHeadOnShellRow(header, "a draft's header alone in the strip")
})
