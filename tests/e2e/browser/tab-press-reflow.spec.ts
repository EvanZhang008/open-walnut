/**
 * A tab pressed while its bar reflows opens the tab the press went down on (2026-11-29, Settings >
 * Phones & Cloud: the tabs' tags and counts arrived between the press and the release, the release
 * came up on the next tab, and the browser clicked neither, so no tab opened;
 * cloud-host-silent-link.spec.ts failed on it about one run in three). The shared Tab keeps its
 * press (web/src/components/controls/press-keeps-target.ts); guard:
 * tests/web/shared-controls-keep-press.test.ts.
 *
 * Every navigation is a click (the app is entered through a link).
 */
import { expect, test, type Locator, type Page } from '@playwright/test'
import { presetTierViewModes } from './draft-surface-helpers'
import { isolateUiPrefs, presetPanelView } from './todo-panel-helpers'

test.setTimeout(120_000)

async function openPhonesCloud(page: Page, baseURL: string | undefined) {
  await page.setContent(`<a href="${new URL('/', baseURL).href}">Open Walnut</a>`)
  await page.getByRole('link', { name: 'Open Walnut' }).click()
  await page.waitForLoadState('domcontentloaded')
  await page.getByRole('link', { name: /settings/i }).first().click()
  await expect(page.getByRole('heading', { name: 'Settings', exact: true })).toBeVisible({ timeout: 30_000 })
  await page.getByTestId('settings-nav-devices').click()
  await expect(page.getByTestId('pc-tabs')).toBeVisible({ timeout: 30_000 })
}

test('a press on a tab opens it though the bar reflows before the release', async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 1200, height: 900 })
  await openPhonesCloud(page, baseURL)
  const devices = page.getByTestId('pc-tab-devices-phones')
  await expect(devices).toBeVisible({ timeout: 30_000 })
  // Wait for the landing to settle on a tab other than All devices, so the press must move it.
  await expect(page.locator('[data-testid^="pc-tab-"][aria-selected="true"]')).toHaveCount(1, { timeout: 30_000 })
  if ((await devices.getAttribute('aria-selected')) === 'true') {
    await page.getByTestId('pc-tab-cloud').click()
    await expect(page.locator('#cloud')).toBeVisible({ timeout: 30_000 })
  }
  const box = (await devices.boundingBox())!
  const x = box.x + box.width / 2
  const y = box.y + box.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  // The bar reflows under the still pointer, as a tag arriving on an earlier tab does: the tab
  // the press went down on moves away and another takes its place.
  await page.evaluate(() => {
    const first = document.querySelector('[data-testid="pc-tabs"] [role="tab"]')
    const wide = document.createElement('span')
    wide.style.display = 'inline-block'
    wide.style.width = '400px'
    wide.textContent = 'Not answering'
    first?.appendChild(wide)
  })
  const under = await page.evaluate(([px, py]) => document.elementFromPoint(px, py)?.closest('[data-testid]')?.getAttribute('data-testid'), [x, y])
  expect(under, 'the tab moved out from under the pointer').not.toBe('pc-tab-devices-phones')
  await page.mouse.up()
  await expect(page.locator('#devices-phones')).toBeVisible({ timeout: 10_000 })
  await expect(devices).toHaveAttribute('aria-selected', 'true')
})

/**
 * A press down just inside a fold chevron's right edge and up 5px to the right: off it, on its
 * header row, and within a press's slop (SLOP_PX, 6), so the chevron keeps the press. It folds once.
 */
async function slipOffChevron(page: Page, chevron: Locator) {
  const before = await chevron.getAttribute('aria-expanded')
  const after = before === 'true' ? 'false' : 'true'
  // Onto it once it stands still (hover waits for that), and its place is read then: rows that load above
  // it move it, and a press at its earlier place is another row's.
  const size = (await chevron.boundingBox())!
  await chevron.hover({ position: { x: size.width - 2, y: size.height / 2 } })
  const box = (await chevron.boundingBox())!
  const y = box.y + box.height / 2
  expect(await page.evaluate(([px, py]) => !!document.elementFromPoint(px, py)?.closest('.collapse-chevron'), [box.x + box.width - 2, y]), 'the press is on the chevron').toBe(true)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width + 3, y)
  expect(await page.evaluate(([px, py]) => !!document.elementFromPoint(px, py)?.closest('.collapse-chevron'), [box.x + box.width + 3, y]), 'the release is off the chevron').toBe(false)
  await page.mouse.up()
  await expect(chevron).toHaveAttribute('aria-expanded', after)
  await page.waitForTimeout(500)
  await expect(chevron, 'one press folds once, never back').toHaveAttribute('aria-expanded', after)
}

/**
 * Home with the All view grouped by project, and none of the list prefs other specs left on the
 * shared fixture server (they pick which chevron comes first and whether a tier draws labels).
 */
async function openHome(page: Page, baseURL: string | undefined, tierModes: Record<string, 'project'> = {}) {
  await isolateUiPrefs(page)
  await presetPanelView(page, { section: 'all', project: '' })
  await presetTierViewModes(page, tierModes)
  await page.addInitScript(() => {
    try { localStorage.setItem('walnut-todo-groupBy', 'project') } catch { /* storage off */ }
  })
  await page.setViewportSize({ width: 1200, height: 900 })
  await page.setContent(`<a href="${new URL('/', baseURL).href}">Open Walnut</a>`)
  await page.getByRole('link', { name: 'Open Walnut' }).click()
  await page.waitForLoadState('load') // the dev server holds load until the console's modules are in
}

test('a press that slips off a small control onto its clickable row acts once', async ({ page, baseURL }) => {
  // The review of the change above (2026-11-29): the browser's click for a press that went down on
  // the project header's 13px fold chevron and came up beside it goes to the header row, which
  // folds too; a kept press that also clicked the chevron folded and unfolded in one press.
  // The main list's project header (its drag is dnd-kit's, armed past 5px).
  await openHome(page, baseURL)
  const chevron = page.locator('.todo-panel .todo-group-project-header .collapse-chevron').first()
  await expect(chevron).toBeVisible({ timeout: 60_000 })
  await slipOffChevron(page, chevron)
})

test.describe('a pinned tier', () => {
  const API = `http://localhost:${process.env.PW_TEST_PORT ?? 3457}`
  const made = { tasks: [] as string[], tier: '', projects: [] as string[] }

  test.afterEach(async () => {
    // Unpin before deleting, then the tier, then the projects the tasks made.
    for (const id of made.tasks) {
      await fetch(`${API}/api/focus/tasks/${id}`, { method: 'DELETE' }).catch(() => undefined)
      await fetch(`${API}/api/tasks/${id}`, { method: 'DELETE' }).catch(() => undefined)
    }
    if (made.tier) await fetch(`${API}/api/focus/tiers/${made.tier}`, { method: 'DELETE' }).catch(() => undefined)
    for (const name of made.projects) await fetch(`${API}/api/projects/${encodeURIComponent(name)}`, { method: 'DELETE' }).catch(() => undefined)
    made.tasks = []
    made.tier = ''
    made.projects = []
  })

  /** A pinned tier holding two projects, the Home list open on it by project: the first one's label. */
  async function openTierWithTwoProjects(page: Page, baseURL: string | undefined) {
    const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
    // A tier nobody else pins into, holding two projects: the fewest that draw project labels.
    const tierRes = await fetch(`${API}/api/focus/tiers`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ label: `Slip ${stamp}` }) })
    expect(tierRes.ok).toBe(true)
    made.tier = ((await tierRes.json()) as { tier: { id: string } }).tier.id
    const projects = [`SlipAlpha${stamp}`, `SlipBeta${stamp}`]
    made.projects.push(...projects)
    for (const project of projects) {
      const res = await fetch(`${API}/api/tasks`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title: `Slip ${project}`, source: 'local', pinned: false, project }) })
      expect(res.ok).toBe(true)
      const id = ((await res.json()) as { task: { id: string } }).task.id
      made.tasks.push(id)
      expect((await fetch(`${API}/api/focus/tasks/${id}`, { method: 'POST' })).ok).toBe(true)
      expect((await fetch(`${API}/api/focus/tasks/${id}/tier`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tier: made.tier }) })).ok).toBe(true)
    }
    await openHome(page, baseURL, { [made.tier]: 'project' })
    const label = page.locator(`.todo-panel [data-drop-zone="${made.tier}-drop-zone"] .tier-project-label[data-project="${projects[0]}"]`)
    await expect(label.locator('.collapse-chevron')).toBeVisible({ timeout: 60_000 })
    await label.locator('.collapse-chevron').scrollIntoViewIfNeeded()
    return label
  }

  test('a press that slips off a project label\'s chevron onto the label folds it once and drags nothing', async ({ page, baseURL }) => {
    // 2026-12-01, CI: the case above read whichever chevron came first, and on the fixture server
    // other specs share, that was a pinned tier's project label. The label is a native drag handle
    // for project reorder; the chevron turned its drag off while the pointer was on it and back on
    // as the pointer left, so the slip started a project drag, the browser sent no click, and
    // nothing folded (it failed there in most runs and passed alone).
    const label = await openTierWithTwoProjects(page, baseURL)
    const chevron = label.locator('.collapse-chevron')
    expect(await label.evaluate((el) => (el as HTMLElement).draggable), 'the label is a drag handle').toBe(true)
    await page.evaluate(() => {
      const w = window as unknown as { slipDrags: number }
      w.slipDrags = 0
      document.addEventListener('dragstart', () => { w.slipDrags += 1 }, true)
    })
    await slipOffChevron(page, chevron)
    expect(await page.evaluate(() => (window as unknown as { slipDrags: number }).slipDrags), 'the slip started no project drag').toBe(0)
    expect(await label.evaluate((el) => (el as HTMLElement).draggable), 'the label drags again once the press ended').toBe(true)
  })

  test('a press that began on a project label\'s "···" and ended on the label never folds it', async ({ page, baseURL }) => {
    // 2026-12-01, the sibling of the chevron case: the browser's click for a press that went down on
    // the "···" and came up on the label row goes to the row (the nearest element holding both), and
    // the row folds the project. A press that began on a control of the label is that control's.
    const label = await openTierWithTwoProjects(page, baseURL)
    const chevron = label.locator('.collapse-chevron')
    const expanded = await chevron.getAttribute('aria-expanded')
    await label.hover()
    const dots = label.locator('.navigation-more')
    await expect(dots).toBeVisible()
    const box = (await dots.boundingBox())!
    const y = box.y + box.height / 2
    // Down just inside the button's left edge, up 6px to the left: off the button and off the
    // actions area, on the row itself.
    await page.mouse.move(box.x + 2, y)
    await page.mouse.down()
    await page.mouse.move(box.x - 4, y)
    expect(await page.evaluate(([px, py]) => {
      const at = document.elementFromPoint(px, py)
      return !!at?.closest('.tier-project-label') && !at.closest('.tier-project-label-actions')
    }, [box.x - 4, y]), 'the release is on the row, outside the actions').toBe(true)
    await page.mouse.up()
    await page.waitForTimeout(500)
    await expect(chevron, 'the press began on the "···": the row never folds').toHaveAttribute('aria-expanded', expanded!)
    // A plain click on the row still folds it.
    await label.locator('.tier-project-label-name').click()
    await expect(chevron).toHaveAttribute('aria-expanded', expanded === 'true' ? 'false' : 'true')
  })
})

test('a press on a tab opens it though the pane swaps and draws the bar again before the release', async ({ page, baseURL }) => {
  // 2026-11-29: the page moved itself to the Cloud tab (Phones & Cloud's landing) just as a press
  // went down on All devices; the new pane drew its own tab bar, so the tab under the press was
  // gone at the release and nothing opened. The press goes to the tab drawn in its place.
  await page.setViewportSize({ width: 1200, height: 900 })
  await openPhonesCloud(page, baseURL)
  const devices = page.getByTestId('pc-tab-devices-phones')
  await expect(page.locator('[data-testid^="pc-tab-"][aria-selected="true"]')).toHaveCount(1, { timeout: 30_000 })
  if ((await devices.getAttribute('aria-selected')) === 'true') {
    await page.getByTestId('pc-tab-cloud').click()
    await expect(page.locator('#cloud')).toBeVisible({ timeout: 30_000 })
  }
  const box = (await devices.boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  const pressed = await devices.elementHandle()
  // The page moves itself to another pane (as a landing does): its own tab bar replaces this one.
  await page.evaluate(() => { window.location.hash = '#devices-tailscale' })
  await expect(page.locator('#devices-tailscale')).toBeVisible({ timeout: 10_000 })
  expect(await pressed!.evaluate((el) => el.isConnected), 'the tab the press went down on is gone').toBe(false)
  await page.mouse.up()
  await expect(page.locator('#devices-phones')).toBeVisible({ timeout: 10_000 })
})

test('a press whose tab was drawn again somewhere else opens nothing', async ({ page, baseURL }) => {
  // The review of the change above (2026-11-29): the tab drawn in place of the pressed one gets the
  // press only when the release came up on it; one testid can name another control elsewhere.
  await page.setViewportSize({ width: 1200, height: 900 })
  await openPhonesCloud(page, baseURL)
  const devices = page.getByTestId('pc-tab-devices-phones')
  await expect(page.locator('[data-testid^="pc-tab-"][aria-selected="true"]')).toHaveCount(1, { timeout: 30_000 })
  if ((await devices.getAttribute('aria-selected')) === 'true') {
    await page.getByTestId('pc-tab-cloud').click()
    await expect(page.locator('#cloud')).toBeVisible({ timeout: 30_000 })
  }
  const box = (await devices.boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  await page.evaluate(() => { window.location.hash = '#devices-tailscale' })
  await expect(page.locator('#devices-tailscale')).toBeVisible({ timeout: 10_000 })
  // The new bar is drawn lower: what is under the still pointer now is not the tab.
  await page.evaluate(() => {
    const bar = document.querySelector('[data-testid="pc-tabs"]')
    const block = document.createElement('div')
    block.style.height = '400px'
    bar?.parentElement?.insertBefore(block, bar)
  })
  await page.mouse.up()
  await page.waitForTimeout(500)
  await expect(page.locator('#devices-tailscale')).toBeVisible()
  await expect(page.locator('#devices-phones')).toHaveCount(0)
})
