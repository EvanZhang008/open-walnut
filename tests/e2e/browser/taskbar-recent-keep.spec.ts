/**
 * Recent sessions moved onto the minimized bar, by a key or a drag (2026-12-17), and the blue
 * Minimize key of a panel that keeps its minimized state: the color shows that the state is saved
 * (2026-12-17). At the reported window size.
 */
import { test, expect, type Page } from '@playwright/test'
import { setPanelMode } from './draft-helpers'
import { holdPanelCountLock } from './panel-count-lock'
import { waitForBoardList } from './home-navigation-helpers'
import { pinTaskbarConfig } from './taskbar-settings-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'

holdPanelCountLock('test')
test.describe.configure({ timeout: 300_000 })
test.use({ viewport: { width: 1312, height: 740 } })

const beat = (page: Page) => (process.env.PW_VIDEO ? page.waitForTimeout(1500) : Promise.resolve())
const bar = (page: Page) => page.getByTestId('session-taskbar')
const chips = (page: Page) => bar(page).locator('.session-taskbar-chip')
const chip = (page: Page, sid: string) => bar(page).locator(`.session-taskbar-chip[data-session-id="${sid}"]`)
const pill = (page: Page, sid: string) => bar(page).locator(`.session-taskbar-recent-pill[data-session-id="${sid}"]`)
const column = (page: Page, sid: string) => page.locator(`.main-page-session-column .session-panel[data-session-id="${sid}"]`)
const chipOrder = (page: Page) => chips(page).evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.sessionId))

/** The chips stand where they stood 200 ms before: a full bar scrolls by itself while a drag is near its edge. */
async function chipsRest(page: Page) {
  const at = () => chips(page).evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().x)).join())
  let before = await at()
  await expect.poll(async () => { const now = await at(); const still = now === before; before = now; return still }, { intervals: [200] }).toBe(true)
}

async function sessions(page: Page, n: number): Promise<string[]> {
  const { tasks } = await (await page.request.get('/api/tasks')).json() as { tasks: Array<{ id: string; session_id?: string; phase?: string }> }
  const withSession = tasks.filter((t) => t.session_id && t.phase !== 'COMPLETE')
  const picked = [...withSession.filter((t) => t.id === 'pw-task-vscode'), ...withSession.filter((t) => t.id !== 'pw-task-vscode')].slice(0, n)
  expect(picked.length, `${n} fixture tasks with a session`).toBe(n)
  return picked.map((t) => t.session_id!)
}

async function home(page: Page, seed: { chips: string[]; recent: string[] }) {
  await isolateUiPrefs(page)
  await pinTaskbarConfig(page, { taskbar_hide_recent_only: false })
  await page.addInitScript((s) => {
    if (sessionStorage.getItem('pw-recent-keep-seeded')) return
    sessionStorage.setItem('pw-recent-keep-seeded', '1')
    localStorage.setItem('open-walnut-layout:home-minimized', JSON.stringify({ v: 1, value: s.chips }))
    localStorage.setItem('open-walnut-layout:home-recent', JSON.stringify({ v: 1, value: s.recent }))
    localStorage.setItem('open-walnut-layout:home-minimized-open', JSON.stringify({ v: 1, value: null }))
    localStorage.setItem('open-walnut-layout:home-columns', JSON.stringify({ v: 1, value: [] }))
    localStorage.removeItem('walnut.org.minimized-marks')
  }, seed)
  await setPanelMode(page, '3')
  await page.getByRole('link', { name: 'Home', exact: true }).click()
  await waitForBoardList(page)
  await expect(bar(page)).toBeVisible()
}

test('a Recent session goes to the minimized bar by its key, by a drag onto a chip, and from "N more"', async ({ page }) => {
  const [c1, r1, r2, r3, r4, r5, r6] = await sessions(page, 7)
  await home(page, { chips: [c1!], recent: [r1!, r2!, r3!, r4!, r5!, r6!] })
  const more = page.getByTestId('session-taskbar-recent-more')
  const menu = page.getByTestId('session-taskbar-recent-more-menu')
  const row = (sid: string) => menu.locator(`.session-taskbar-more-row[data-session-id="${sid}"]`)
  await expect(pill(page, r1!)).toBeVisible()
  await expect(more).toHaveText(/4 more/)
  // A pill's two keys are round, however long its title (2026-12-18: each drew 16 x 18).
  for (const sid of [r1!, r2!]) {
    for (const key of ['.session-taskbar-keep', '.session-taskbar-close']) {
      const box = (await pill(page, sid).locator(key).boundingBox())!
      expect([Math.round(box.width), Math.round(box.height)], `${key} of a Recent pill`).toEqual([18, 18])
    }
  }
  await beat(page)

  // The key: r1 joins the chips at their end and leaves Recent.
  await pill(page, r1!).getByTestId('session-taskbar-keep').click()
  await expect(chip(page, r1!)).toBeVisible()
  await expect(pill(page, r1!)).toHaveCount(0)
  expect(await chipOrder(page)).toEqual([c1, r1])
  await beat(page)

  // A drag onto the first chip: r2 lands in its place, first.
  await pill(page, r2!).dragTo(chip(page, c1!))
  await expect(chip(page, r2!)).toBeVisible()
  await expect(pill(page, r2!)).toHaveCount(0)
  expect(await chipOrder(page)).toEqual([r2, c1, r1])
  await beat(page)

  // "N more": a row's key.
  await expect(more).toHaveText(/2 more/)
  await more.click()
  await row(r6!).getByTestId('session-taskbar-keep').click()
  await expect(chip(page, r6!)).toBeVisible()
  expect(await chipOrder(page)).toEqual([r2, c1, r1, r6])
  await beat(page)
  // A row dragged and let go over the menu itself: nothing moves, and the menu closes.
  await expect(row(r5!)).toBeVisible()
  const rowBox = (await row(r5!).boundingBox())!
  await row(r5!).hover()
  await page.mouse.down()
  await page.mouse.move(rowBox.x + rowBox.width / 2, rowBox.y + rowBox.height / 2 - 6, { steps: 6 })
  await expect(page.locator('.session-taskbar-chip.is-landing-after, .session-taskbar-chip.is-landing-before')).toHaveCount(0)
  await page.mouse.up()
  await expect(chip(page, r5!)).toHaveCount(0)
  await expect(menu).toHaveCount(0)
  // Dragged out onto the gap between the first two chips: it lands between them, and the menu closes.
  await more.click()
  await expect(row(r5!)).toBeVisible()
  await row(r5!).hover()
  await page.mouse.down()
  const c0 = (await chips(page).nth(0).boundingBox())!
  await page.mouse.move(c0.x + c0.width / 2, c0.y + c0.height / 2, { steps: 10 })
  // Measured once over the bar (a full bar scrolls while a drag nears its edge).
  const [g0, g1] = [(await chips(page).nth(0).boundingBox())!, (await chips(page).nth(1).boundingBox())!]
  await page.mouse.move((g0.x + g0.width + g1.x) / 2, g0.y + g0.height / 2, { steps: 4 })
  await expect(chips(page).nth(1)).toHaveClass(/is-landing-before/)
  await beat(page)
  await page.mouse.up()
  await expect(chip(page, r5!)).toBeVisible()
  expect(await chipOrder(page)).toEqual([r2, r5, c1, r1, r6])
  await expect(menu).toHaveCount(0)
  await beat(page)

  // Recent holds r3 and r4 now, both pills: drag r4 past the last chip, step by step.
  await expect(more).toHaveCount(0)
  const box = (await bar(page).boundingBox())!
  await pill(page, r4!).hover()
  await page.mouse.down()
  const mid = (await chips(page).nth(1).boundingBox())!
  await page.mouse.move(mid.x + mid.width / 2, box.y + box.height / 2, { steps: 8 })
  // The right half of the last chip (a full bar has no empty room after it): the mark after it.
  const lastChip = (await chips(page).last().boundingBox())!
  await page.mouse.move(lastChip.x + lastChip.width * 0.8, box.y + box.height / 2, { steps: 4 })
  await expect(chips(page).last()).toHaveClass(/is-landing-after/)
  await beat(page)
  // The left half of the second chip: the mark before it instead. The bar scrolled to its end under
  // the pointer: brought to its start and at rest first, or the place read is one it has left.
  await page.mouse.move(box.x + 6, box.y + box.height / 2, { steps: 8 })
  await chipsRest(page)
  // Aimed again while the bar still moves: its scroll starts a moment after the pointer is at the edge,
  // so chips read at rest before that are gone from there when the pointer arrives.
  let second = (await chips(page).nth(1).boundingBox())!
  await expect(async () => {
    second = (await chips(page).nth(1).boundingBox())!
    await page.mouse.move(second.x + 10, second.y + second.height / 2, { steps: 8 })
    await expect(chips(page).nth(1)).toHaveClass(/is-landing-before/, { timeout: 1_000 })
  }).toPass({ timeout: 15_000 })
  await expect(chips(page).last()).not.toHaveClass(/is-landing-after/)
  // Off the bar (up over the page): no landing shows.
  await page.mouse.move(second.x + 10, box.y - 120, { steps: 8 })
  await expect(page.locator('.session-taskbar-chip.is-landing-before')).toHaveCount(0)
  const end = (await chips(page).last().boundingBox())!
  await page.mouse.move(end.x + end.width * 0.8, box.y + box.height / 2, { steps: 8 })
  await expect(chips(page).last()).toHaveClass(/is-landing-after/)
  await page.mouse.up()
  await expect(chip(page, r4!)).toBeVisible()
  await expect(page.locator('.session-taskbar-chip.is-landing-after, .session-taskbar-chip.is-landing-before')).toHaveCount(0)
  expect(await chipOrder(page)).toEqual([r2, r5, c1, r1, r6, r4])
  // A drop on Recent itself keeps it there.
  await pill(page, r3!).dragTo(bar(page).getByTestId('session-taskbar-recent'))
  await expect(pill(page, r3!)).toBeVisible()
  await expect(chip(page, r3!)).toHaveCount(0)
  await beat(page)

  // A reload keeps them on the chips.
  await page.reload()
  await waitForBoardList(page)
  expect(await chipOrder(page)).toEqual([r2, r5, c1, r1, r6, r4])
  await expect(pill(page, r3!)).toBeVisible()
  await page.unrouteAll({ behavior: 'ignoreErrors' })
  await isolateUiPrefs(page) // the page still writes its prefs after the routes are gone: keep it cut off
})

test('a panel that keeps its minimized state wears a blue Minimize key; a × or a Minimize takes it off', async ({ page }) => {
  const [a, b] = await sessions(page, 2)
  await home(page, { chips: [a!, b!], recent: [] })
  // Opened back from its chip: the mark, so its Minimize key is blue.
  await chip(page, a!).locator('.session-taskbar-open').click()
  const keyA = column(page, a!).locator('.session-panel-window-controls [data-header-id="minimize"]')
  await expect(keyA).toBeVisible({ timeout: 30_000 })
  await expect(keyA).toHaveAttribute('data-kept', 'true')
  const blue = await keyA.evaluate((el) => getComputedStyle(el).color)
  await beat(page)
  // b, opened back from its chip too, is blue as well.
  await chip(page, b!).locator('.session-taskbar-open').click()
  const keyB = column(page, b!).locator('.session-panel-window-controls [data-header-id="minimize"]')
  await expect(keyB).toHaveAttribute('data-kept', 'true')
  // × on b's panel lets it go: to Recent, and opened again from Recent it is plain.
  await column(page, b!).getByRole('button', { name: 'Close session panel' }).click()
  await expect(pill(page, b!)).toBeVisible()
  await pill(page, b!).locator('.session-taskbar-open').click()
  await expect(keyB).toBeVisible({ timeout: 30_000 })
  await expect(keyB).not.toHaveAttribute('data-kept', 'true')
  expect(await keyB.evaluate((el) => getComputedStyle(el).color)).not.toBe(blue)
  await beat(page)
  // Minimize on a: a chip again (no panel, nothing to highlight); opened back: blue again.
  await keyA.click()
  await expect(chip(page, a!)).toBeVisible()
  await chip(page, a!).locator('.session-taskbar-open').click()
  await expect(keyA).toHaveAttribute('data-kept', 'true', { timeout: 30_000 })
  await beat(page)
  await page.unrouteAll({ behavior: 'ignoreErrors' })
  await isolateUiPrefs(page) // the page still writes its prefs after the routes are gone: keep it cut off
})
