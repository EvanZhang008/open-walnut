import { test, expect } from './shortcut-test-fixture'
import { type Page } from '@playwright/test'

/**
 * The APP sidebar carries ONLY daily surfaces. Management pages (Agents, Skills,
 * Commands, Memory, Hooks) moved into the SETTINGS sidebar's "Manage"
 * group, audio recording moved into Settings → Audio Capture, and the collapsible
 * "Other" group is gone.
 *
 * The Tasks table is deliberately NOT in that group: it briefly lived behind Settings
 * during the declutter and came back out, because it is a surface a user visits daily,
 * not configuration.
 *
 * This pins the shape so the icon wall can't grow back: the app sidebar was a
 * 13-item column of unlabelled glyphs when collapsed (the default), which is
 * exactly the state a user reported as unreadable.
 *
 * Plugin apps are the one sanctioned dynamic group. The list Walnut SHIPS is
 * still exactly the 9 core entries, and installed apps may only appear as a
 * contiguous group between Routines and Apps, so the assertion below pins
 * the core prefix, the Apps and Settings suffix, and the fact that anything extra
 * is a plugin app link (`/apps/…`), never another core page sneaking back in.
 * Apps (/apps, the page that manages everything on the rail) sits right above
 * Settings.
 */

/** Expand the sidebar so the labels (not just glyphs) are assertable. */
async function expandSidebar(page: Page): Promise<void> {
  const sidebar = page.locator('.sidebar')
  await expect(sidebar).toBeVisible({ timeout: 30_000 })
  if ((await page.locator('.sidebar.collapsed').count()) > 0) {
    await page.locator('.sidebar-collapse-btn').click()
    await expect(page.locator('.sidebar.collapsed')).toHaveCount(0)
  }
}

test('app sidebar shows only the daily surfaces — no management pages, no Other group', async ({ page }) => {
  await page.goto('/settings')
  await expect(page.locator('.settings-nav')).toBeVisible({ timeout: 30_000 })
  await expandSidebar(page)

  // Org is a page of its own and the rail's first row (2026-11-20), not one of Home's panel
  // toggles. Agenda and Scratchpad open beside any page, so they are a Side bar group of their
  // own after Home's (d5d8b3cfe), no longer inside Home's group.
  // Passwords is a built-in app of its own (309a0ecbb, web/src/apps/core-apps.tsx order 60).
  const CORE_PREFIX = ['Org', 'Home', 'Task panel', 'Quick question', 'Agenda', 'Scratchpad', 'Notes', 'Calendar', 'Mail', 'Tasks', 'Routines', 'Passwords']
  // The quick bar's magnifier (experiment quick_bar) is a tool like the bell, not an app: it sits
  // right above the bell, outside this list (2026-11-20).
  await expect(page.locator('.sidebar-nav [data-testid="sidebar-quick-bar"]')).toHaveCount(0)
  const labels = (await page.locator('.sidebar-nav .sidebar-link').allTextContents()).map((t) => t.trim())

  // The core entries come first, in this exact order, and Apps then Settings always close it.
  const CORE_SUFFIX = ['Apps', 'Settings']
  expect(labels.slice(0, CORE_PREFIX.length)).toEqual(CORE_PREFIX)
  expect(labels.slice(-CORE_SUFFIX.length)).toEqual(CORE_SUFFIX)
  await expect(page.getByTestId('sidebar-core-app-apps')).toHaveAttribute('href', '/apps')

  // Anything between Passwords and Apps must be a plugin app entry, i.e. a link
  // into /apps/… carrying a sidebar-app-<id> test id. This is what keeps a new
  // core page from being smuggled into the column via this allowance.
  const middle = labels.slice(CORE_PREFIX.length, labels.length - CORE_SUFFIX.length)
  const appLinks = page.locator('.sidebar-nav a[href^="/apps/"]')
  const appLabels = (await appLinks.allTextContents()).map((t) => t.trim())
  expect(appLabels).toEqual(middle)
  for (let i = 0; i < middle.length; i++) {
    await expect(appLinks.nth(i)).toHaveAttribute('data-testid', /^sidebar-app-/)
  }

  // The removed group and the removed recording entry.
  await expect(page.getByRole('button', { name: /^Other$/ })).toHaveCount(0)
  await expect(page.locator('.sidebar-recording-btn')).toHaveCount(0)

  // No sidebar route into the management pages any more.
  for (const href of ['/agents', '/skills', '/commands', '/memory', '/repos', '/hooks']) {
    await expect(page.locator(`.sidebar a[href="${href}"]`)).toHaveCount(0)
  }

  // Tasks, by contrast, IS top level — the one that came back out of Settings.
  await expect(page.locator('.sidebar a[href^="/tasks"]')).toHaveCount(1)
})

test('the Settings SIDEBAR carries every management entry, no Tasks table', async ({ page }) => {
  await page.goto('/settings')
  const nav = page.locator('.settings-nav')
  await expect(nav).toBeVisible({ timeout: 30_000 })

  // They live IN the settings sidebar (not as cards in the content area), above
  // the section list, under a "Manage" caption.
  await expect(nav.locator('.settings-nav-group-label', { hasText: 'Manage' })).toBeVisible()
  await expect(nav.locator('.settings-nav-group-label', { hasText: 'Configure' })).toBeVisible()

  // Full pages: real anchors, so they route away rather than scrolling.
  for (const id of ['agents', 'commands', 'memory']) {
    const link = nav.getByTestId(`settings-nav-${id}`)
    await expect(link).toBeVisible()
    await expect(link).toHaveAttribute('href', /./)
  }
  // Hooks joined the group as a page SECTION (a button, not a link) — it is a
  // browse-and-edit list, not a knob. (Repositories is hidden until it is ready.)
  for (const id of ['hooks']) {
    const btn = nav.getByTestId(`settings-nav-${id}`)
    await expect(btn).toBeVisible()
    await expect(btn).toHaveJSProperty('tagName', 'BUTTON')
  }
  // The Tasks table went back to the app sidebar and must not reappear here as a
  // page LINK. (Configure → Tasks is a settings section, a button, and is fine.)
  await expect(nav.locator('a[data-testid="settings-nav-tasks"]')).toHaveCount(0)
  await expect(nav.getByTestId('settings-nav-repositories')).toHaveCount(0)

  // A page link actually navigates (real click, no page.goto).
  await nav.getByTestId('settings-nav-memory').click()
  await expect(page).toHaveURL(/\/memory$/)
  // The Skills page is gone (2026-10-31): no nav link to it.
  await page.goBack()
  await expect(nav.getByTestId('settings-nav-skills')).toHaveCount(0)

  // And a Manage SECTION opens its own pane on the settings page itself.
  await page.locator('.sidebar a[href^="/settings"]').click()
  await expect(nav).toBeVisible({ timeout: 30_000 })
  await nav.getByTestId('settings-nav-hooks').click()
  await expect(page).toHaveURL(/\/settings#hooks$/)
  await expect(page.locator('#hooks')).toBeVisible()
  await expect(nav.getByTestId('settings-nav-hooks')).toHaveAttribute('aria-current', 'page')
})

test('recording starts from Settings → Audio Capture, not the sidebar', async ({ page }) => {
  await page.goto('/settings')
  // Pane mode: Audio Capture is not mounted until its nav entry opens it.
  await expect(page.locator('.settings-nav')).toBeVisible({ timeout: 30_000 })
  await expect(page.locator('#audio-capture')).toHaveCount(0)
  await page.getByTestId('settings-nav-audio-capture').click()

  const section = page.locator('#audio-capture')
  await expect(section).toBeVisible()
  // Either the toggle (capture available) or the unavailable note — never nothing.
  const toggle = page.getByTestId('settings-recording-toggle')
  const unavailable = section.getByText('System audio capture is not available on this machine.')
  await expect
    .poll(async () => (await toggle.count()) + (await unavailable.count()), { timeout: 20_000 })
    .toBeGreaterThan(0)
  if ((await toggle.count()) > 0) {
    await expect(toggle).toHaveText(/Start recording|Stop recording|Starting/)
  }
})
