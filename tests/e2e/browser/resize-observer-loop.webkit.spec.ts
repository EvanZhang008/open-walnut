/**
 * No ResizeObserver callback resizes a box outside the ones it was told about, on the pages that
 * stay open for long, in WebKit (the Mac app's engine).
 *
 * Sending a message from a session column on Home or a node's chat on Org must not raise
 * "ResizeObserver loop completed with undelivered notifications". If the glass composer's height
 * observer (useHeightVar, experiment chat_glass_edges) writes the panel's padding variable inside
 * its callback, the transcript beside the composer changes size in the observer's own
 * delivery. Whether the browser then raises the error depends on how deep each box sits, which
 * differs between this fixture and a real window, so this spec checks the cause
 * (resize-observer-culprits.ts) on every observer the pages make, not only the composer's:
 * with every experiment on, three columns (one streaming), a window resized from
 * wide to narrow, a long dictated message filled and sent in each column twice, and Org's nodes.
 */
import { devices, expect, test, type APIRequestContext } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { installResizeLoopProbe, resizeLoopReport } from './resize-observer-culprits'
import { isolateUiPrefs } from './todo-panel-helpers'
import { serverFlags } from './server-flags'

test.use({ browserName: 'webkit', userAgent: devices['Desktop Safari'].userAgent, viewport: { width: 1512, height: 900 } })

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const made: string[] = []
const flags = serverFlags()

async function post<T>(request: APIRequestContext, url: string, data: unknown): Promise<T> {
  const res = await request.post(url, { data })
  expect(res.ok(), `${url}: ${await res.text()}`).toBe(true)
  return (await res.json()) as T
}

test.afterAll(async ({ request }) => {
  await flags.restore(request)
  for (const id of made) await request.delete(`/api/tasks/${id}?force=true`).catch(() => undefined)
})

test('really runs in WebKit', async ({ browserName }) => {
  expect(browserName).toBe('webkit')
})

test('sending from Home\'s columns and opening Org\'s nodes resizes no box outside an observer\'s own', async ({ page, request }) => {
  test.setTimeout(420_000)
  const { fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  const cwd = `${fixtureRoot}/projects/walnut`
  // Every experiment on, the glass chat among them, so all their observers run together.
  await flags.set(request, { every_experiment: true, chat_glass_edges: true })

  const sids: string[] = []
  for (const msg of ['snapshot-long-turn:120000:dense', 'snapshot-clean-turn:Resize column two finished', 'snapshot-clean-turn:Resize column three finished']) {
    const { task } = await post<{ task: { id: string } }>(request, '/api/tasks', { title: `Resize observer column ${sids.length + 1}`, project: 'Work', source: 'local' })
    made.push(task.id)
    const { sessionId } = await post<{ sessionId: string }>(request, '/api/sessions/quick-start', { cwd, message: msg, taskId: task.id })
    sids.push(sessionId)
  }

  // A long task list: its arrival while Home and Org load resizes boxes, which can start a loop
  // that has nothing to do with the composer.
  for (let i = 0; i < 150; i++) {
    const { task } = await post<{ task: { id: string } }>(request, '/api/tasks', { title: `Resize observer list row ${i + 1}`, project: 'Work', source: 'local' })
    made.push(task.id)
  }

  // The sidebar folds below: its open or shut pref stays in this page.
  await isolateUiPrefs(page)
  await installResizeLoopProbe(page)
  await page.goto(`/?s1=${sids[0]}&s2=${sids[1]}&s3=${sids[2]}`)
  const columns = page.locator('.main-page-session-column .session-panel.is-glass-chat')
  await expect(columns.first()).toBeVisible({ timeout: 60_000 })
  await page.waitForTimeout(3000)
  const culprits: string[] = []
  const collect = async (where: string) => {
    const r = await resizeLoopReport(page)
    culprits.push(...r.culprits.map((c) => `${where} (loops ${r.loops}): ${c.count}x told about ${c.told.join(', ')}; resized ${c.changed.join(', ')}`))
  }
  await collect('Home load')
  // A reload is a load with the list already cached; each one starts the probe again.
  await page.reload()
  await expect(columns.first()).toBeVisible({ timeout: 60_000 })
  await page.waitForTimeout(3000)
  await collect('Home reload')
  // The sidebar closing and opening again changes every column's width at once.
  const fold = page.locator('.sidebar-collapse-btn').first()
  if (await fold.isVisible()) {
    for (let i = 0; i < 2; i++) { await fold.click(); await page.waitForTimeout(800) }
  }

  for (const width of [1700, 1440, 1280, 1100, 980, 1512]) {
    await page.setViewportSize({ width, height: 900 })
    await page.waitForTimeout(500)
  }

  const composers = page.locator('.main-page-session-column .session-panel.is-glass-chat textarea')
  const count = await composers.count()
  expect(count, 'the columns have their composers').toBeGreaterThan(0)
  const dictated = Array.from({ length: 6 }, (_, k) => `snapshot-clean-turn:dictated line ${k} of a long spoken message that wraps across the column`).join('\n')
  for (let round = 0; round < 2; round++) {
    for (let i = 0; i < count; i++) {
      await composers.nth(i).fill(dictated)
      await page.waitForTimeout(300)
      // The padding under the glass follows the grown composer a frame later: a column that
      // followed its newest row still shows it, clear of the composer.
      if (round === 0 && i === 0) {
        const gap = await page.locator('.main-page-session-column .session-panel.is-glass-chat').nth(i).evaluate((panel) => {
          const history = panel.querySelector('.session-history') as HTMLElement | null
          const composer = panel.querySelector('.session-panel-input') as HTMLElement | null
          const rows = history?.querySelectorAll('.session-msg')
          const last = rows && rows.length ? rows[rows.length - 1] as HTMLElement : null
          if (!history || !composer || !last) return null
          return { follow: Math.round(history.scrollHeight - history.scrollTop - history.clientHeight), clear: Math.round(composer.getBoundingClientRect().top - last.getBoundingClientRect().bottom) }
        })
        if (gap) {
          expect(gap.follow, 'the column still follows its newest row').toBeLessThan(8)
          expect(gap.clear, 'the newest row is clear of the grown composer').toBeGreaterThanOrEqual(-1)
        }
      }
      await composers.nth(i).press('Enter')
      await expect(composers.nth(i)).toHaveValue('', { timeout: 10_000 })
      await page.waitForTimeout(800)
    }
  }

  await collect('Home')
  // Leaving Home with its columns open for an app page must not start a loop either.
  // Home stays mounted, folded to no height, so every observer on it runs as it
  // folds and again as it opens. Out to each app on the sidebar and back, by its own link.
  const apps = page.locator('.sidebar-nav > a[data-testid^="sidebar-core-app-"]:not([data-testid="sidebar-core-app-home"]), .sidebar-nav > a[data-testid^="sidebar-app-"]')
  const appIds = (await apps.evaluateAll((links) => links.map((l) => l.getAttribute('data-testid') ?? ''))).filter(Boolean)
  expect(appIds.length, 'the sidebar lists apps to leave Home for').toBeGreaterThan(2)
  console.log('[resize-loop] apps left Home for:', appIds.join(', '))
  // A wide, short window with a column locked to the right.
  await page.setViewportSize({ width: 1600, height: 850 })
  const lock = page.locator('.main-page-session-column .session-panel-lock').last()
  if (await lock.isVisible()) await lock.click()
  await page.waitForTimeout(800)
  for (let round = 0; round < 2; round++) {
    for (const id of appIds) {
      await page.getByTestId(id).first().click()
      await page.waitForTimeout(1200)
      await page.getByTestId('sidebar-core-app-home').first().click()
      await expect(columns.first()).toBeVisible({ timeout: 30_000 })
      await page.waitForTimeout(1200)
    }
  }
  await collect('Home to each app and back')
  // Home's findings are read before Org's load starts the probe again.
  await page.goto('/org')
  await expect(page.getByTestId('org-page')).toBeVisible({ timeout: 30_000 })
  const nodes = page.locator('[data-testid="org-channel"], [data-testid="org-channel-main"]')
  await expect(nodes.first()).toBeVisible({ timeout: 30_000 })
  const shown = Math.min(await nodes.count(), 3)
  for (let i = 0; i < shown; i++) { await nodes.nth(i).click(); await page.waitForTimeout(1200) }
  for (const width of [1300, 1000, 1512]) { await page.setViewportSize({ width, height: 900 }); await page.waitForTimeout(500) }
  await collect('Org')
  await page.reload()
  await expect(page.getByTestId('org-page')).toBeVisible({ timeout: 30_000 })
  await page.waitForTimeout(3000)
  await collect('Org reload')

  // The cause is asserted, not the browser's error: whether that fires depends on box depths.
  expect(culprits, 'a ResizeObserver callback resized a box outside the ones it was told about, or one of them: write it on the next frame, as useHeightVar.ts does').toEqual([])
})
