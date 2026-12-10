/**
 * Home held behind another page reads no layout of its own (the class guard).
 *
 * Hidden Home skips its layout (`.main-page-wrapper-skipped`, content-visibility: hidden), so a read
 * of any box inside it (a rect, a size, a scroll offset, a computed style) lays the whole of Home
 * out again, the page in front waiting for it. On the user's page weight each such read cost 400
 * to 500 ms: an Org node pick went from 0.35 s to 0.7 to 1.3 s, and sometimes never showed the node
 * in 20 s (2026-12-10: the chat header's More button read its rect on every draw, HeaderFit.tsx; the
 * reading-place keeper read the box after every commit, useScrollAnchor.ts; auto-animate's poll read
 * the columns, web/patches; a chat still growing its window read its box each step,
 * SessionChatHistory.tsx). A new reader anywhere fails here with its stack.
 *
 * Allowed: `checkVisibility`, a style read the highlight registry makes so WebKit never paints a
 * hidden mark onto the page in front (highlight-visibility.ts).
 *
 * Chromium only: WebKit keeps laying hidden Home out (App.tsx leaves content-visibility off there,
 * as WebKit still reports size changes of skipped content to every resize watcher under it), so a
 * read there costs no layout of its own.
 */
import { test, expect, type Page } from '@playwright/test'
import { serveProductionBundle } from './production-bundle'
import { keepTaskFramesTo } from './task-list-stub'
import { isolateUiPrefs } from './todo-panel-helpers'
import { answerPanelCount, loadHome, REAL_PANEL, seedColumns } from './draft-helpers'
import { heavyOrg, withOrgWork } from './heavy-page'
import { HEAVY_HOME_SESSIONS } from './heavy-page-fixture'
import { WHALE_SESSION } from './whale-history-fixture'

test.use({ viewport: { width: 1600, height: 900 } })

const ORG_CHAT = '[data-testid="org-chat"] .markdown-body'

/** Counts every layout read of an element inside hidden Home, by kind and the first frames of its stack. */
async function countHiddenReads(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as { __hiddenReads: Record<string, number>; __readsOn: boolean }
    w.__hiddenReads = {}
    w.__readsOn = false
    const note = (el: unknown, what: string) => {
      if (!w.__readsOn || !(el instanceof Element) || !el.closest('.main-page-wrapper-hidden')) return
      const at = (new Error().stack ?? '').split('\n').slice(3, 6).map((x) => x.trim()).join(' < ')
      const k = `${what} :: ${at}`
      w.__hiddenReads[k] = (w.__hiddenReads[k] ?? 0) + 1
    }
    for (const n of ['getBoundingClientRect', 'getClientRects', 'checkVisibility', 'scrollIntoView'] as const) {
      const orig = Element.prototype[n] as (...a: unknown[]) => unknown
      Object.defineProperty(Element.prototype, n, { configurable: true, writable: true, value: function (this: Element, ...a: unknown[]) { note(this, n); return orig.apply(this, a) } })
    }
    const getters: Array<[object, string[]]> = [
      [HTMLElement.prototype, ['offsetWidth', 'offsetHeight', 'offsetTop', 'offsetLeft']],
      [Element.prototype, ['clientWidth', 'clientHeight', 'scrollWidth', 'scrollHeight', 'scrollTop', 'scrollLeft']],
    ]
    for (const [proto, names] of getters) {
      for (const n of names) {
        const d = Object.getOwnPropertyDescriptor(proto, n)
        if (!d?.get) continue
        const get = d.get
        Object.defineProperty(proto, n, { ...d, get(this: Element) { note(this, n); return get.call(this) } })
      }
    }
    const gcs = window.getComputedStyle
    window.getComputedStyle = function (el: Element, p?: string | null) { note(el, 'getComputedStyle'); return gcs.call(window, el, p) } as typeof window.getComputedStyle
  })
}

const readsOn = (page: Page, on: boolean) => page.evaluate((v) => { (window as unknown as { __readsOn: boolean }).__readsOn = v }, on)
const layoutReads = (page: Page) => page.evaluate(() => Object.entries((window as unknown as { __hiddenReads: Record<string, number> }).__hiddenReads)
  .filter(([k]) => !k.startsWith('checkVisibility ')))

test('Home to Org and picks between Org nodes read no box of hidden Home', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'hidden Home skips its layout only off WebKit (App.tsx)')
  test.setTimeout(240_000)
  const tasks = withOrgWork(heavyOrg())
  await serveProductionBundle(page)
  await isolateUiPrefs(page)
  // Three chats on Home: the fixture's own count is two.
  await answerPanelCount(page, '5')
  // The real list plus the heavy Org work; frames about tasks of other workers' specs stay out (task-list-stub.ts).
  const ours = new Set<string>()
  await page.route('**/api/tasks?*', async (route) => {
    const url = new URL(route.request().url())
    if (url.pathname !== '/api/tasks') return route.continue()
    const real = await (await route.fetch()).json() as { tasks: Array<{ id: string }> }
    const list = [...real.tasks, ...tasks]
    for (const t of list) ours.add(t.id)
    await route.fulfill({ json: { ...real, tasks: list } })
  })
  await keepTaskFramesTo(page, ours)
  // A big chat beside two others: its window still grows a step a frame when Home goes away.
  await seedColumns(page, ['pw-threads-dense-session', HEAVY_HOME_SESSIONS[0]!, WHALE_SESSION])
  await loadHome(page)
  await expect(page.locator(REAL_PANEL)).toHaveCount(3, { timeout: 30_000 })
  for (const panel of await page.locator(REAL_PANEL).all()) await expect(panel.locator('.markdown-body').first()).toBeVisible({ timeout: 60_000 })
  await countHiddenReads(page)

  // Home to Org: from the frame Home is hidden on.
  await readsOn(page, true)
  await page.getByTestId('sidebar-org').click()
  await page.getByRole('option', { name: 'CEO' }).click()
  await expect(page.locator(ORG_CHAT).first()).toBeVisible({ timeout: 30_000 })
  await page.waitForTimeout(2_000)
  // A VP, then Main again: each moves the address (?node=), with Home behind.
  await page.getByRole('option', { name: 'Project 1', exact: true }).click()
  await expect(page.locator('.org-detail-pane[aria-label="Project 1"]')).toBeVisible({ timeout: 30_000 })
  await page.waitForTimeout(1_500)
  await page.getByTestId('org-channel-main').click()
  await expect(page.locator(ORG_CHAT).first()).toBeVisible({ timeout: 30_000 })
  await page.waitForTimeout(1_500)
  await readsOn(page, false)

  expect(await layoutReads(page), 'layout reads of hidden Home (kind :: stack)').toEqual([])
})
