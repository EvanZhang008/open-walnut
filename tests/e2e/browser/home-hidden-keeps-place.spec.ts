/**
 * Home, hidden behind another page, comes back as it was left: each chat column where its reader
 * was, the same row at the top of the box.
 *
 * In either engine nothing of hidden Home is read while it is away (useScrollAnchor,
 * SessionChatHistory). That must cost nothing he sees: the boxes keep their
 * scroll places, in both engines (the Mac app is WebKit).
 */
import { test, expect, type Page } from '@playwright/test'
import { serveProductionBundle } from './production-bundle'
import { isolateUiPrefs } from './todo-panel-helpers'
import { answerConfig, loadHome, REAL_PANEL, seedColumns } from './draft-helpers'
import { HEAVY_HOME_SESSIONS } from './heavy-page-fixture'

test.use({ viewport: { width: 1600, height: 900 } })

const SID = HEAVY_HOME_SESSIONS[0]
const BOX = `.main-page-session-column[data-column-id="${SID}"] .session-history`

/** The box's scroll place and the message row at its top edge. */
const placeOf = (page: Page) => page.locator(BOX).evaluate((box) => {
  const top = box.getBoundingClientRect().top
  const row = [...box.querySelectorAll<HTMLElement>('[data-msg-index]')].find((r) => r.getBoundingClientRect().bottom > top + 1)
  return { scrollTop: Math.round(box.scrollTop), row: row?.dataset.msgIndex ?? null, offset: row ? Math.round(row.getBoundingClientRect().top - top) : null }
})

/** Read once the chat's window stops growing: a step a frame adds rows above the reader while the
 *  box is still (SessionChatHistory), and after a scroll up it goes on for seconds in WebKit. Each
 *  step holds the reader's row where it was and moves scrollTop by the rows it added (2026-12-11 on
 *  a dev host, with no page switch at all: 9,524 to 13,134 in 1.5 s, row 329 at -1175 both times),
 *  so a place read before it ends is not the place the chat comes back to, whatever the switch did. */
async function grown(page: Page): Promise<void> {
  const size = () => page.locator(BOX).evaluate((box) => `${box.querySelectorAll('[data-msg-index]').length}:${box.scrollHeight}`)
  await expect.poll(async () => {
    const a = await size()
    await page.waitForTimeout(1_500)
    return (await size()) === a
  }, { timeout: 60_000, intervals: [0], message: 'the chat\'s window stopped growing' }).toBe(true)
}

test('a Home chat scrolled up keeps its place and its top row through a visit to Org', async ({ page }) => {
  test.setTimeout(150_000)
  await serveProductionBundle(page)
  await isolateUiPrefs(page)
  await seedColumns(page, [SID])
  await loadHome(page)
  await expect(page.locator(`${REAL_PANEL} .markdown-body`).first()).toBeVisible({ timeout: 30_000 })
  const box = page.locator(BOX)
  // Its window fully drawn first (it grows a step a frame), then read from part way up, as a person does.
  await expect.poll(() => box.evaluate((el) => el.scrollHeight), { timeout: 30_000 }).toBeGreaterThan(8_000)
  await page.waitForTimeout(2_000)
  await box.hover()
  for (let i = 0; i < 6; i++) { await page.mouse.wheel(0, -900); await page.waitForTimeout(150) }
  await page.waitForTimeout(800)
  await grown(page)
  const before = await placeOf(page)
  expect(before.row, 'a row is at the top of the box').not.toBeNull()
  expect(before.scrollTop, 'the reader is part way up').toBeGreaterThan(1_000)

  await page.getByTestId('sidebar-org').click()
  await expect(page.getByTestId('org-page')).toBeVisible({ timeout: 30_000 })
  await page.waitForTimeout(1_500)
  await page.locator('.sidebar-home-group a[href="/"]').click()
  await expect(box).toBeInViewport({ timeout: 30_000 })
  await page.waitForTimeout(800)

  const after = await placeOf(page)
  expect(after, `before: ${JSON.stringify(before)}`).toEqual(before)
})

// A switch while the chat's window still grows: the steps that commit while Home is away hold the
// reader's row by its place in the box, so a box of hidden Home must measure what it does on show.
// Drawn at no size (scale(0)) every box there measured 0: 2026-12-11 in WebKit, every experiment
// on, row 361 at -331 came back as row 345 at -618. With the experiments off or all on (in WebKit
// the Mac app's own passes run too: this engine names itself as the Mac app).
for (const every of [false, true]) {
  test(`a Home chat keeps its top row through visits to Org made while its window grows, measured true while away${every ? ', every experiment on' : ''}`, async ({ page, browserName }) => {
    test.setTimeout(240_000)
    if (every) await answerConfig(page, { experimental: { every_experiment: true } })
    await serveProductionBundle(page)
    await isolateUiPrefs(page)
    await seedColumns(page, [SID])
    await loadHome(page)
    await expect(page.locator(`${REAL_PANEL} .markdown-body`).first()).toBeVisible({ timeout: 30_000 })
    const box = page.locator(BOX)
    await expect.poll(() => box.evaluate((el) => el.scrollHeight), { timeout: 30_000 }).toBeGreaterThan(8_000)
    type At = { row: string | null; offset: number | null }
    const places: Array<{ before: At; away: At; back: At; rows: [number, number] }> = []
    for (let round = 0; round < 3; round++) {
      await box.hover()
      for (let i = 0; i < 3; i++) { await page.mouse.wheel(0, -900); await page.waitForTimeout(120) }
      // Once the wheel has landed, which on a busy host can take a few hundred ms (the row at the
      // top stays put over 600 ms; a growth step moves only scrollTop): steps are under way still,
      // each after the 150 ms quiet that follows a scroll.
      let before = await placeOf(page)
      let still = 0
      await expect.poll(async () => {
        await page.waitForTimeout(200)
        const now = await placeOf(page)
        still = now.row === before.row && now.offset === before.offset ? still + 1 : 0
        before = now
        return still >= 3
      }, { timeout: 20_000, intervals: [0], message: 'the wheel landed' }).toBe(true)
      const growing = await box.evaluate((el) => el.querySelectorAll('[data-msg-index]').length)
      await page.getByTestId('sidebar-org').click()
      await expect(page.getByTestId('org-page')).toBeVisible({ timeout: 30_000 })
      await expect(page.locator('.main-page-wrapper-hidden')).toHaveCount(1)
      // Read in hidden Home: its row at its place, as on show.
      const away = await placeOf(page)
      await page.waitForTimeout(800)
      await page.locator('.sidebar-home-group a[href="/"]').click()
      await expect(box).toBeInViewport({ timeout: 30_000 })
      // The steps go on once Home shows, each holding the row: read where they end.
      await grown(page)
      const back = await placeOf(page)
      const grew = await box.evaluate((el) => el.querySelectorAll('[data-msg-index]').length)
      places.push({ before: { row: before.row, offset: before.offset }, away: { row: away.row, offset: away.offset }, back: { row: back.row, offset: back.offset }, rows: [growing, grew] })
    }
    // The switch met a growing window at least once: rows came after it. In WebKit the steps go on
    // for seconds after a scroll, so a switch always meets them; in Chromium they can be done by the
    // time the wheel has landed on a loaded host, and the rounds then check the measures alone.
    const grewAcross = places.some((p) => p.rows[1] > p.rows[0])
    if (browserName === 'webkit') expect(grewAcross, JSON.stringify(places)).toBe(true)
    else if (!grewAcross) test.info().annotations.push({ type: 'growth', description: `no switch met a growing window: ${JSON.stringify(places)}` })
    for (const p of places) {
      expect(p.away, `measured in hidden Home: ${JSON.stringify(places)}`).toEqual(p.before)
      expect(p.back, JSON.stringify(places)).toEqual(p.before)
    }
  })
}

/** How hidden Home looks to the engine and to the reader while another page shows. */
const awayState = (page: Page) => page.evaluate((box) => {
  const wrapper = document.querySelector<HTMLElement>('.main-page-wrapper')!
  const el = document.querySelector<HTMLElement>(box)!
  const ws = getComputedStyle(wrapper)
  // Every point of the window lands on the page in front, never on Home.
  const hits = [[0.5, 0.5], [0.25, 0.3], [0.75, 0.7]].map(([x, y]) => document.elementFromPoint(innerWidth * x!, innerHeight * y!))
  const bs = getComputedStyle(el)
  return {
    wrapperVisibility: ws.visibility, wrapperOpacity: ws.opacity, inert: wrapper.inert,
    boxVisibility: bs.visibility, boxOverflow: bs.overflowY, boxOverflows: el.scrollHeight > el.clientHeight,
    sameBox: (el as HTMLElement & { keptMark?: number }).keptMark === 1,
    homeHit: hits.some((h) => !!h && wrapper.contains(h)),
  }
}, BOX)

// Hidden Home keeps its scroll boxes in every engine, with the experiment stable_chat_scrollers on
// (which hid it see-through and inert before) or off. WebKit here names itself as the Mac app does
// (the Desktop Safari device), so the Mac app's own passes run too.
for (const keep of [true, false]) {
test(`hidden Home keeps its scroll boxes through a visit to Org, unseen and out of reach, stable_chat_scrollers ${keep ? 'on' : 'off'}`, async ({ page }) => {
  test.setTimeout(150_000)
  await answerConfig(page, { experimental: { stable_chat_scrollers: keep } })
  await serveProductionBundle(page)
  await isolateUiPrefs(page)
  await seedColumns(page, [SID])
  await loadHome(page)
  await expect(page.locator(`${REAL_PANEL} .markdown-body`).first()).toBeVisible({ timeout: 30_000 })
  const box = page.locator(BOX)
  await expect.poll(() => box.evaluate((el) => el.scrollHeight), { timeout: 30_000 }).toBeGreaterThan(8_000)
  await page.waitForTimeout(2_000)
  await box.hover()
  for (let i = 0; i < 6; i++) { await page.mouse.wheel(0, -900); await page.waitForTimeout(150) }
  await page.waitForTimeout(800)
  await grown(page)
  const before = await placeOf(page)
  expect(before.scrollTop, 'the reader is part way up').toBeGreaterThan(1_000)
  // A mark only the same element keeps.
  await box.evaluate((el) => { (el as HTMLElement & { keptMark?: number }).keptMark = 1 })

  await page.getByTestId('sidebar-org').click()
  await expect(page.getByTestId('org-page')).toBeVisible({ timeout: 30_000 })
  await page.waitForTimeout(1_500)
  const away = await awayState(page)
  // Hidden by no inherited property (utils/home-away.ts): visible to the engine, out of the window.
  expect(away, 'Home behind Org: out of the window, its box still the same scroll box').toEqual({
    wrapperVisibility: 'visible', wrapperOpacity: '1', inert: false,
    boxVisibility: 'visible', boxOverflow: 'auto', boxOverflows: true, sameBox: true, homeHit: false,
  })
  // The keyboard never lands in hidden Home.
  for (let i = 0; i < 8; i++) {
    await page.keyboard.press('Tab')
    expect(await page.evaluate(() => !!document.activeElement?.closest('.main-page-wrapper')), `Tab ${i + 1}`).toBe(false)
  }

  await page.locator('.sidebar-home-group a[href="/"]').click()
  await expect(box).toBeInViewport({ timeout: 30_000 })
  await page.waitForTimeout(800)
  const back = await page.evaluate((sel) => {
    const wrapper = document.querySelector<HTMLElement>('.main-page-wrapper')!
    return { inert: wrapper.inert, opacity: getComputedStyle(wrapper).opacity, sameBox: (document.querySelector(sel) as HTMLElement & { keptMark?: number }).keptMark === 1 }
  }, BOX)
  expect(back).toEqual({ inert: false, opacity: '1', sameBox: true })
  expect(await placeOf(page), `before: ${JSON.stringify(before)}`).toEqual(before)
})
}
