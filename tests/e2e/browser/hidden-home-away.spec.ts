/**
 * Home behind another page is away for everything that asks, not only for the eye.
 *
 * It is moved out of the window at its own size, not hidden (web/src/utils/home-away.ts: hiding it
 * with an inherited property restyled all of it on every switch), so what `visibility: hidden` and
 * its height-0 clip did by themselves is checked here (2026-12-11 review):
 * - an IntersectionObserver of the window sees its elements leave (a thread card's answer counts
 *   as read only while it is on screen: thread-seen-write.ts);
 * - code that focuses one of its elements neither keeps the focus there nor moves the page shown;
 * - a copy of the page shown (Select All) holds none of its words;
 * - the page area does not scroll sideways to Home's held width when it is narrower than Home;
 * - its scroll boxes stay the same elements and scroll containers, at the same place (in the Mac
 *   app a box hidden by visibility lost its scrolling node, and a wheel-scrolled one left it behind);
 * - a popover open in it (the top layer, which no transform of Home reaches) is not drawn;
 * - every box in it measures what it does on show (its size, a row's place in its box): drawn at no
 *   size, each measured 0, and a chat that grew while Home was away put its reader on another row.
 */
import { test, expect, type Page } from '@playwright/test'
import { serveProductionBundle } from './production-bundle'
import { isolateUiPrefs } from './todo-panel-helpers'
import { loadHome, REAL_PANEL, seedColumns } from './draft-helpers'
import { HEAVY_HOME_SESSIONS } from './heavy-page-fixture'

test.use({ viewport: { width: 1600, height: 700 } })

const SID = HEAVY_HOME_SESSIONS[0]
const PANEL = `.main-page-session-column[data-column-id="${SID}"] .session-panel`
const BOX = `${PANEL} .session-history`

/** The Home chat's scroll box: the mark only the same element keeps, its overflow and place. */
const boxState = (page: Page) => page.evaluate((sel) => {
  const box = document.querySelector<HTMLElement & { keptMark?: number }>(sel)!
  const s = getComputedStyle(box)
  return { same: box.keptMark === 1, overflowY: s.overflowY, visibility: s.visibility, scrolls: box.scrollHeight > box.clientHeight, scrollTop: Math.round(box.scrollTop) }
}, BOX)

/** What the Home chat's box measures: its size, and the row at its top edge with that row's place. */
const measures = (page: Page) => page.evaluate((sel) => {
  const box = document.querySelector<HTMLElement>(sel)!
  const b = box.getBoundingClientRect()
  const row = [...box.querySelectorAll<HTMLElement>('[data-msg-index]')].find((r) => r.getBoundingClientRect().bottom > b.top + 1)
  const r = row?.getBoundingClientRect()
  return { width: Math.round(b.width), height: Math.round(b.height), row: row?.dataset.msgIndex ?? null, offset: r ? Math.round(r.top - b.top) : null, rowHeight: r ? Math.round(r.height) : null }
}, BOX)

/** Whether a fresh IntersectionObserver of the window sees the element in view. */
const inView = (page: Page, sel: string) => page.evaluate((s) => new Promise<boolean>((done) => {
  const el = document.querySelector(s)
  if (!el) throw new Error(`${s} not found`)
  const io = new IntersectionObserver((entries) => { io.disconnect(); done(entries[entries.length - 1]!.isIntersecting) })
  io.observe(el)
}), sel)

test('hidden Home is out of view for observers, takes no focus, is left out of a copy, and scrolls no page sideways', async ({ page }) => {
  test.setTimeout(150_000)
  await serveProductionBundle(page)
  await isolateUiPrefs(page)
  await seedColumns(page, [SID])
  await loadHome(page)
  await expect(page.locator(`${REAL_PANEL} .markdown-body`).first()).toBeVisible({ timeout: 30_000 })
  // The control: on Home the chat is in view.
  expect(await inView(page, PANEL), 'the chat is in view on Home').toBe(true)

  const homeWords = (await page.locator(`${PANEL} .markdown-body`).first().innerText()).trim().slice(0, 40)
  expect(homeWords.length, 'words of the Home chat to look for').toBeGreaterThan(10)
  await page.locator(BOX).evaluate((el) => { (el as HTMLElement & { keptMark?: number }).keptMark = 1 })
  expect(await boxState(page), 'the Home chat box on Home').toMatchObject({ same: true, overflowY: 'auto', visibility: 'visible', scrolls: true })
  // A popover open in Home, as a plugin or a peek opens one; and one that opens while it is away.
  const popover = (id = 'pw-home-popover') => page.evaluate((id) => {
    const pop = document.getElementById(id)!
    return { open: pop.matches(':popover-open'), display: getComputedStyle(pop).display }
  }, id)
  const openPopover = (id: string) => page.evaluate(({ panel, id }) => {
    const pop = document.createElement('div')
    pop.id = id
    pop.setAttribute('popover', 'manual')
    pop.textContent = 'a popover in Home'
    document.querySelector(panel)!.append(pop)
    pop.showPopover()
  }, { panel: PANEL, id })
  await openPopover('pw-home-popover')
  expect(await popover(), 'the popover on Home').toEqual({ open: true, display: 'block' })

  // Apps, at a height its page area scrolls at: the area itself is the scroller a focus into Home
  // would move.
  await page.setViewportSize({ width: 1600, height: 420 })
  await expect.poll(() => measures(page).then((m) => m.height), { message: 'the chat at the window\'s new height' }).toBeLessThan(420)
  const shown = await measures(page)
  expect(shown.row, 'a row at the top of the chat').not.toBeNull()
  await page.getByTestId('sidebar-core-app-apps').click()
  await expect(page.locator('.main-page-wrapper-hidden')).toHaveCount(1)
  await expect(page.locator('main.main-content[data-app-path="/apps"] .app-routed-page > *').first()).toBeVisible({ timeout: 30_000 })
  expect(await inView(page, PANEL), 'hidden Home\'s chat is out of view').toBe(false)
  // Out of the window up and left, where no page scrolls to; and at its own size, so every box in it
  // measures as it did on show.
  const wrapper = await page.locator('.main-page-wrapper').evaluate((el) => { const r = el.getBoundingClientRect(); return { right: r.right, bottom: r.bottom, width: Math.round(r.width) } })
  expect(wrapper.right < 0 && wrapper.bottom < 0, JSON.stringify(wrapper)).toBe(true)
  expect(wrapper.width, 'hidden Home keeps its width').toBeGreaterThan(1000)
  expect(await measures(page), 'the chat\'s box and its top row, measured while Home is away').toEqual(shown)
  // Its scroll box is the same element, still a scroll container, visible to the engine.
  const away = await boxState(page)
  expect(away, 'hidden Home\'s chat box').toMatchObject({ same: true, overflowY: 'auto', visibility: 'visible', scrolls: true })
  expect(await popover(), 'the popover while Home is away: open, not drawn').toEqual({ open: true, display: 'none' })
  await openPopover('pw-away-popover')
  expect(await popover('pw-away-popover'), 'a popover opened while Home is away: open, not drawn').toEqual({ open: true, display: 'none' })

  // Code that focuses an element of hidden Home: the focus is not kept there, and the page shown
  // stays where its reader put it: read when the code that focused has returned and again in the
  // next frame, the browser's own scroll to the field undone. The page made taller than its area
  // first, so the area scrolls whatever the fixture's Apps list holds.
  await page.evaluate(() => {
    const spacer = document.createElement('div')
    spacer.id = 'pw-tall-page'
    spacer.style.cssText = 'height:2000px;flex:none'
    document.querySelector('main.main-content[data-app-path="/apps"] .app-routed-page')!.append(spacer)
  })
  await expect.poll(() => page.evaluate(() => {
    const area = document.querySelector<HTMLElement>('.app-content-area')!
    return area.scrollHeight - area.clientHeight
  }), { timeout: 30_000, message: 'the Apps page is taller than its area' }).toBeGreaterThan(200)
  // Scrolled part way as a reader scrolls: its scroll event is out before anything focuses (a focus
  // in Chromium scrolls before its focusin, so Home's guard puts back the place of the last scroll).
  await page.evaluate(async () => {
    const area = document.querySelector<HTMLElement>('.app-content-area')!
    area.scrollTop = Math.min(200, area.scrollHeight - area.clientHeight)
    for (let i = 0; i < 2; i++) await new Promise((done) => requestAnimationFrame(done))
  })
  const focus = await page.evaluate(async (panel) => {
    const area = document.querySelector<HTMLElement>('.app-content-area')!
    const before = area.scrollTop
    const field = document.querySelector<HTMLElement>(`${panel} textarea`)!
    field.focus()
    await Promise.resolve()
    const after = area.scrollTop
    await new Promise((done) => requestAnimationFrame(done))
    const home = document.querySelector('.main-page-wrapper')!
    return { before, after, drawn: area.scrollTop, inHome: home.contains(document.activeElement) }
  }, PANEL)
  expect(focus.before, 'the page area is scrolled part way').toBeGreaterThan(0)
  expect(focus, 'a focus into hidden Home').toEqual({ before: focus.before, after: focus.before, drawn: focus.before, inHome: false })
  // The spacer is the test's own, in the box every page shares (.app-routed-page): it goes, or it
  // would stay below Home when Home shows and squeeze it to no height.
  await page.evaluate(() => document.getElementById('pw-tall-page')!.remove())

  // Select All and copy on this page: none of hidden Home's words.
  const copied = await page.evaluate(() => {
    getSelection()!.selectAllChildren(document.body)
    const data = new DataTransfer()
    document.dispatchEvent(new ClipboardEvent('copy', { clipboardData: data, bubbles: true, cancelable: true }))
    getSelection()!.removeAllRanges()
    return data.getData('text/plain')
  })
  expect(copied.length, 'the page\'s own words are copied').toBeGreaterThan(20)
  expect(copied, 'no word of hidden Home is copied').not.toContain(homeWords)

  // Nothing moved its reader while it was away (a focus, a copy): the same row at the same place in
  // the box. Not scrollTop, which the chat's own window moves while it grows or drops rows above the
  // reader, holding that row (WebKit: for seconds after a load). Read before the window narrows: rules
  // for the window's width (media queries) lay Home out anew then, as they would on show.
  expect(await measures(page), 'the chat\'s top row and its place, still, while away').toEqual(shown)

  // Narrower than Home while away (as with a side bar open beside the page): no sideways scroll.
  await page.setViewportSize({ width: 1000, height: 700 })
  await expect.poll(() => page.evaluate(() => {
    const area = document.querySelector<HTMLElement>('.app-content-area')!
    return area.scrollWidth - area.clientWidth
  }), { message: 'the page area scrolls sideways to hidden Home' }).toBeLessThanOrEqual(0)

  // Back on Home: in view, at the window's new width.
  await page.locator('.sidebar-home-group a[href="/"]').click()
  await expect(page.locator(PANEL)).toBeInViewport({ timeout: 30_000 })
  expect(await inView(page, PANEL), 'the chat is in view on Home again').toBe(true)
  expect(await popover(), 'the popover back on Home').toEqual({ open: true, display: 'block' })
  expect(await popover('pw-away-popover'), 'the one opened while away, back on Home').toEqual({ open: true, display: 'block' })
  const fits = await page.evaluate(() => {
    const home = document.querySelector<HTMLElement>('.main-page-wrapper')!
    return { right: Math.round(home.getBoundingClientRect().right), width: innerWidth, style: home.getAttribute('style') ?? '' }
  })
  expect(fits.right, JSON.stringify(fits)).toBeLessThanOrEqual(fits.width)
  expect(fits.style, 'nothing held once Home shows').not.toMatch(/width|height|margin/)
})
