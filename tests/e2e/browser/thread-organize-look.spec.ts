/**
 * How the Organize menu looks and where it stands (experiment threads_organize;
 * web/src/components/org/ThreadOrganizeMenu.tsx, web/src/styles/thread-organize.css). A review of the
 * real list found four things, each held here as its class:
 *
 *  - the menu is inside the window at every width the list is drawn in: nothing of it past an edge
 *    and nothing in it cut sideways; sideways it is inside the pane it belongs to wherever that pane
 *    is wide enough to hold it (on a phone the pane is as wide as the window). A menu taller than the
 *    room under its key scrolls inside, as every menu does;
 *  - a row with nothing to do is plainly quieter than a row he can run: its name, its line and its
 *    count are all drawn in the off colour, and its name loses the weight a live name has;
 *  - "View prompt" opens a dialog, so it is a key beside the row and no row: a quiet icon at the row's
 *    end (2026-12-23: a blue underlined link in every row read as a form), the secondary colour at
 *    rest, the text colour under the pointer, the icon key's own small fill and never a row's, the focus ring where the keyboard is;
 *  - the Organize key shows a keyboard focus ring only after a key closed the menu (Escape), never
 *    after a pointer press closed it (outside the menu, or on a control of a row).
 * Made-up threads only (thread-look-helpers.ts).
 */
import { expect, test, type Locator, type Page } from '@playwright/test'
import { framesDrawn } from './thread-close-motion-helpers'
import { RAIL, type View } from './thread-leave-stay-helpers'
import { cleanLook, note, openLook, paintOf, seedLook, shot, type Look } from './thread-look-helpers'

const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
let look: Look | undefined

test.setTimeout(300_000)
test.beforeAll(async ({ request }) => { look = await seedLook(request, 'Organize look', STAMP) })
test.afterAll(async ({ request }) => { await cleanLook(request, look) })

const key = (page: Page) => page.locator(`${RAIL} [data-testid="thread-organize-key"]`)
async function openMenu(page: Page): Promise<Locator> {
  await key(page).click()
  const menu = page.getByTestId('thread-organize-menu')
  await expect(menu.getByTestId('thread-organize-row').first()).toBeVisible({ timeout: 30_000 })
  await framesDrawn(page, 6)
  return menu
}

interface Layout { name: string; view: View; phone?: boolean; shot?: string }
/** Every width the list is drawn in: the Org page's side pane in a 1256 window, 800, and a phone at 390 and 359. */
const LAYOUTS: Layout[] = [
  { name: 'the side pane in a 1256 window', view: { width: 1256, height: 775, theme: 'light' } },
  { name: '800 wide', view: { width: 800, height: 775, theme: 'light' } },
  { name: 'a phone at 390', view: { width: 390, height: 844, theme: 'light' }, phone: true, shot: 'A1-390' },
  { name: 'a phone at 359', view: { width: 359, height: 780, theme: 'light' }, phone: true, shot: 'A1-359' },
]

/** The menu's box against the window and its pane, and what of it is cut sideways. */
const measure = (page: Page) => page.evaluate((rail) => {
  const menu = document.querySelector<HTMLElement>('[data-testid="thread-organize-menu"]')!
  const pane = document.querySelector<HTMLElement>(rail)!
  const box = (el: Element) => { const r = el.getBoundingClientRect(); return { left: Math.round(r.left * 10) / 10, right: Math.round(r.right * 10) / 10, top: Math.round(r.top * 10) / 10, bottom: Math.round(r.bottom * 10) / 10, width: Math.round(r.width * 10) / 10 } }
  const m = menu.getBoundingClientRect()
  const past = Array.from(menu.querySelectorAll<HTMLElement>('*')).filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && (r.right > m.right + 0.5 || r.left < m.left - 0.5) }).map((e) => `${e.tagName.toLowerCase()}.${e.getAttribute('class') ?? ''}`).slice(0, 6)
  const k = document.querySelector<HTMLElement>(`${rail} [data-testid="thread-organize-key"]`)!
  return { window: { width: window.innerWidth, height: window.innerHeight }, menu: box(menu), pane: box(pane), key: box(k), placement: pane.getAttribute('data-placement'), past, wide: menu.scrollWidth - menu.clientWidth, tall: menu.scrollHeight - menu.clientHeight }
}, RAIL)

for (const l of LAYOUTS) {
  test(`the menu is whole inside the window and its pane: ${l.name}`, async ({ page }) => {
    await openLook(page, look!, l.view, l.phone)
    const menu = await openMenu(page)
    const at = await measure(page)
    note(`A1 ${l.name}`, at)
    if (l.shot) await shot(page, page.locator('body'), l.shot, 0)
    expect.soft(at.menu.left, 'the menu starts inside the window').toBeGreaterThanOrEqual(0)
    expect.soft(at.menu.right, 'the menu ends inside the window').toBeLessThanOrEqual(at.window.width + 0.5)
    expect.soft(at.menu.top, 'the menu\'s top is inside the window').toBeGreaterThanOrEqual(0)
    expect.soft(at.menu.bottom, 'the menu\'s bottom is inside the window').toBeLessThanOrEqual(at.window.height + 0.5)
    // Inside its pane wherever the pane holds it; a pane narrower than the menu leaves it the window.
    if (at.pane.width >= at.menu.width) {
      expect.soft(at.menu.left, 'the menu starts inside its pane').toBeGreaterThanOrEqual(at.pane.left - 0.5)
      expect.soft(at.menu.right, 'the menu ends inside its pane').toBeLessThanOrEqual(at.pane.right + 0.5)
    }
    if (l.phone) expect.soft(at.pane.width, 'a phone\'s pane holds the menu').toBeGreaterThanOrEqual(at.menu.width)
    expect.soft(at.past, 'parts of the menu past its own edges').toEqual([])
    expect.soft(at.wide, 'the menu scrolls sideways by (px)').toBeLessThanOrEqual(1)
    await expect(menu).toBeVisible()
  })
}

test('a row with nothing to do is quieter than a live one, View prompt is a quiet icon key, and only a key leaves a focus ring on the Organize key', async ({ page }) => {
  await openLook(page, look!, { width: 1280, height: 900, theme: 'light' })
  const menu = await openMenu(page)
  const live = menu.locator('[data-testid="thread-organize-row"]:not([data-nothing])').first()
  const off = menu.locator('[data-testid="thread-organize-row"][data-nothing="true"]').first()
  await expect(live, 'the fixture has a row that can run').toBeVisible()
  await expect(off, 'the fixture has a row with nothing to do').toBeVisible()
  const paint = (row: Locator) => row.locator('.org-organize-act').evaluate((act) => {
    const of = (sel: string) => { const cs = getComputedStyle(act.querySelector(sel)!); return { colour: cs.color, weight: cs.fontWeight } }
    return { name: of('.org-organize-act-name'), line: of('.org-organize-act-line'), count: of('.org-organize-act-count') }
  })
  const [liveLook, offLook, offText, fg] = [await paint(live), await paint(off), await paintOf(page, '--btn-off-text'), await paintOf(page, '--fg')]
  note('A2 the rows', { live: liveLook, off: offLook, offText, fg })
  await shot(page, menu, 'A2-A3')
  // A2: every word of the dimmed row in the off colour, none as dark as a live name, and its name not in a live name's weight.
  expect.soft(liveLook.name.colour, 'a live row\'s name is the text colour').toBe(fg)
  for (const part of ['name', 'line', 'count'] as const) expect.soft(offLook[part].colour, `the dimmed row's ${part}`).toBe(offText)
  expect.soft(Number(offLook.name.weight), 'the dimmed name is lighter than a live name').toBeLessThan(Number(liveLook.name.weight))
  // A3: "View prompt" is a quiet icon key: the secondary colour at rest, no underline.
  const prompts = await menu.getByTestId('thread-organize-view-prompt').evaluateAll((all) => all.map((el) => { const cs = getComputedStyle(el); return { colour: cs.color, line: cs.textDecorationLine, classes: el.className } }))
  const quiet = await paintOf(page, '--fg-secondary')
  note('A3 View prompt', { prompts: prompts[0], quiet })
  expect(prompts.length).toBeGreaterThan(0)
  for (const p of prompts) {
    expect.soft(p.colour, 'View prompt is in the secondary colour').toBe(quiet)
    expect.soft(p.line, 'View prompt is not underlined').not.toContain('underline')
    expect.soft(p.classes, 'the family\'s icon key, no style of its own').toContain('btn-icon')
  }
  // Under the pointer it takes the text colour (the icon key's own small fill, never a row's), and the keyboard's place on it is the focus ring.
  const first = menu.getByTestId('thread-organize-view-prompt').first()
  await first.hover()
  // The colour eases in: read it once it has arrived.
  await expect.poll(() => first.evaluate((el) => getComputedStyle(el).color), { message: 'View prompt takes the text colour under the pointer' }).toBe(fg)
  const hovered = await first.evaluate((el) => { const cs = getComputedStyle(el); return { colour: cs.color, line: cs.textDecorationLine, fill: cs.backgroundColor } })
  await page.mouse.move(8, 300)
  await menu.getByTestId('thread-organize-run').first().focus()
  await page.keyboard.press('ArrowRight')
  // The pointer's fill eases out: read the key once it is gone.
  await expect.poll(() => first.evaluate((el) => getComputedStyle(el).backgroundColor), { message: 'the icon key keeps no fill once the pointer left' }).toBe('rgba(0, 0, 0, 0)')
  const focused = await first.evaluate((el) => { const cs = getComputedStyle(el); return { on: document.activeElement === el, ring: cs.outlineStyle, fill: cs.backgroundColor } })
  note('A3 View prompt under the pointer and the keyboard', { hovered, focused })
  expect.soft(hovered.colour, 'View prompt takes the text colour under the pointer').toBe(fg)
  expect.soft(focused, 'the keyboard\'s place on View prompt is the focus ring').toEqual({ on: true, ring: 'solid', fill: 'rgba(0, 0, 0, 0)' })
  await page.keyboard.press('ArrowLeft')

  // A4: the ring on the key after each way the menu closes.
  const ring = () => key(page).evaluate((el) => ({ focused: document.activeElement === el, ring: el.matches(':focus-visible') }))
  await page.mouse.click(8, 300)
  await expect(menu).toHaveCount(0)
  const outside = await ring()
  await openMenu(page)
  await page.getByTestId('thread-organize-view-prompt').first().click()
  const dialog = page.getByTestId('thread-organize-prompt')
  await expect(dialog).toBeVisible()
  await dialog.getByTestId('thread-organize-prompt-close').click()
  await expect(dialog).toHaveCount(0)
  const onRow = await ring()
  await openMenu(page)
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('thread-organize-menu')).toHaveCount(0)
  const escape = await ring()
  note('A4 the key after a close', { outside, onRow, escape })
  expect.soft(outside.ring, 'a press outside the menu leaves no ring on the key').toBe(false)
  expect.soft(onRow.ring, 'a press on a row\'s control leaves no ring on the key').toBe(false)
  expect.soft(escape, 'Escape gives the key the focus, with its ring').toEqual({ focused: true, ring: true })
})
