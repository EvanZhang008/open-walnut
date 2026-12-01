/**
 * A plugin's App under the notice stack (corner-stack-room.spec.ts walks Walnut's own pages; the
 * shared fixture installs no plugin). An App's route fills the content area and its box
 * (.plugin-native-app) is the page's scroller, so it asks for the stack's room after the App's own
 * content like every other scroller beside the rail: what the stack covers scrolls out from under
 * it, and nothing in the App moves when a notice comes or goes.
 *
 * An App that fills its box and scrolls inside itself (a chat App: a list over a composer) gets no
 * spacer: one there only adds its own height of scroll to a box that had none, so a wheel push
 * moves the whole App up and the page's ground shows under it (2026-12-01, the user, with a notice
 * up over such an App: "the bottom has some big white"). corner-stack-room.ts reads which it is from
 * the App itself at every look, so no App declares anything and one that changes shape is followed.
 *
 * Its own server with the Quick Note fixture plugin linked (plugin-mic-server.ts, an App with a
 * row on the rail).
 */
import { expect, test, type Page } from '@playwright/test'
import { usePluginFixture } from './plugin-fixture'
import { returningVisitorStorage } from './pw-storage'
import { closeToast, hideScrollbars, markLayout, movedSince, raiseToast, roomNow, routeSocket, unreachableUnderStack as unreachable } from './corner-stack-room'

const fixture = usePluginFixture('mic')
test.use({
  baseURL: async ({}, use) => { await use(fixture.base()) },
  storageState: async ({}, use) => { await use(returningVisitorStorage(fixture.base())) },
})
test.describe.configure({ mode: 'default', timeout: 120_000 })

const APP_PATH = '/apps/plugin-mic-fixture~main'

for (const height of [800, 560]) {
  test(`a plugin's App keeps what the stack covers reachable and still (1280x${height})`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height })
    await page.route('**/api/quiet*', (r) => r.fulfill({ json: { quiet: false } }))
    await hideScrollbars(page)
    const sock = await routeSocket(page)
    await page.goto('/')
    await expect(page.locator('.todo-panel').first()).toBeVisible({ timeout: 60_000 })
    await expect.poll(() => sock() !== null, { timeout: 30_000 }).toBe(true)
    // Its row on the rail, as a person opens it.
    const entry = page.locator(`.app-shell > .sidebar a[href="${APP_PATH}"]`).first()
    await expect(entry).toBeAttached({ timeout: 60_000 })
    await entry.click()
    await expect(page.getByTestId('mic-fixture-app')).toBeVisible({ timeout: 30_000 })

    await markLayout(page)
    const toast = await raiseToast(page, sock, `plugin ${height}`)
    let under = await unreachable(page)
    await expect.poll(async () => (under = await unreachable(page)).checked.some((n) => n.startsWith('div.plugin-native-app'))).toBe(true)
    expect(under.bad).toEqual([])
    expect(await movedSince(page), 'nothing in the App moves when a notice comes').toEqual([])
    await closeToast(page, toast)
    expect(await movedSince(page), 'nor when it goes').toEqual([])
  })
}

/** The shapes a real App takes in its box, given to the fixture App by its root's own style. */
type Shape = 'fills' | 'scrolls' | 'ends-under-stack'
async function shapeApp(page: Page, shape: Shape): Promise<void> {
  await page.getByTestId('mic-fixture-app').evaluate((root, shape) => {
    const el = root as HTMLElement
    el.querySelector('[data-shape-rows]')?.remove()
    Object.assign(el.style, { boxSizing: 'border-box', maxWidth: 'none', margin: '0', overflow: 'visible', height: 'auto' })
    if (shape === 'fills') {
      // As tall as the box, with a list of its own that scrolls inside it.
      Object.assign(el.style, { height: '100%', overflow: 'auto' })
      const rows = Object.assign(document.createElement('div'), { innerHTML: Array.from({ length: 120 }, (_, i) => `<p>row ${i}</p>`).join('') })
      rows.dataset.shapeRows = ''
      el.appendChild(rows)
    } else if (shape === 'scrolls') el.style.height = '2400px'
    // Not as tall as the box, and its end is where the stack is.
    else el.style.height = 'calc(100% - 30px)'
  }, shape)
}

/** The box now: how far it scrolls, the spacer it was given, where it is scrolled to, and the
 *  strip of the page's ground between the App's end and the box's end. */
const boxNow = (page: Page) => page.getByTestId('app-host-native').evaluate((box) => ({
  scrolls: box.scrollHeight - box.clientHeight,
  spacer: (box as HTMLElement).style.getPropertyValue('--corner-stack-spacer'),
  scrolledTo: Math.round(box.scrollTop),
  groundUnderApp: Math.round(box.getBoundingClientRect().bottom - box.firstElementChild!.getBoundingClientRect().bottom),
}))
const STILL = { scrolls: 0, spacer: '', scrolledTo: 0, groundUnderApp: 0 }

test('an App that fills its box gets no scroll from a notice; one that scrolls in its box, or ends under the stack, gets the room', async ({ page }) => {
  // The window of the report.
  await page.setViewportSize({ width: 1568, height: 880 })
  await page.route('**/api/quiet*', (r) => r.fulfill({ json: { quiet: false } }))
  await hideScrollbars(page)
  const sock = await routeSocket(page)
  await page.goto('/')
  await expect(page.locator('.todo-panel').first()).toBeVisible({ timeout: 60_000 })
  await expect.poll(() => sock() !== null, { timeout: 30_000 }).toBe(true)
  const entry = page.locator(`.app-shell > .sidebar a[href="${APP_PATH}"]`).first()
  await expect(entry).toBeAttached({ timeout: 60_000 })
  await entry.click()
  const app = page.getByTestId('mic-fixture-app')
  await expect(app).toBeVisible({ timeout: 30_000 })
  const box = page.getByTestId('app-host-native')

  await shapeApp(page, 'fills')
  expect(await boxNow(page), 'before any notice').toEqual(STILL)
  const toast = await raiseToast(page, sock, 'fills')
  const room = Number(await roomNow(page))
  expect(room).toBeGreaterThan(0)
  // The stack looks twice a second while it holds a notice: past two looks, still no spacer.
  await page.waitForTimeout(1200)
  expect(await boxNow(page), 'a notice over an App that fills its box').toEqual(STILL)
  // A wheel push to the end of the App's own list, then past it: the box stays where it is.
  const at = (await app.boundingBox())!
  await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2)
  for (let i = 0; i < 3; i++) { await page.mouse.wheel(0, 20_000); await page.waitForTimeout(250) }
  expect(await app.evaluate((el) => el.scrollTop), "the App's own list scrolled").toBeGreaterThan(0)
  expect(await boxNow(page), "after wheeling past the end of the App's list").toEqual(STILL)

  // The same App grown past its box while the notice is up: it scrolls in the box now, and takes the room.
  await shapeApp(page, 'scrolls')
  await expect.poll(async () => (await boxNow(page)).spacer, { timeout: 5_000 }).toBe(`${room}px`)
  expect((await boxNow(page)).scrolls, "the room after the App's own end").toBe(await box.evaluate((el) => 2400 - el.clientHeight) + room)
  // Back to filling its box: the spacer goes, and with it the scroll.
  await shapeApp(page, 'fills')
  await expect.poll(() => boxNow(page), { timeout: 5_000 }).toEqual(STILL)
  // An App that ends 30px above its box's end, where the stack is: its end still scrolls clear.
  await shapeApp(page, 'ends-under-stack')
  await expect.poll(async () => (await boxNow(page)).spacer, { timeout: 5_000 }).toBe(`${room}px`)
  expect((await boxNow(page)).scrolls).toBe(room - 30)

  await shapeApp(page, 'fills')
  await closeToast(page, toast)
  expect(await boxNow(page), 'the notice gone').toEqual(STILL)
})
