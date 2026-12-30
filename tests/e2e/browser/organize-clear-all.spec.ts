/**
 * "Clear all", the first row of the Organize menu (web/src/components/org/OrganizeClear.tsx; added
 * 2026-12-24). One press: a card greyed whole leaves the list, the greyed message of a card that still
 * needs the user folds, an unread card and one being typed in stay; its Undo, where the pointer is, puts
 * the same greyed ones back in their places. With nothing greyed the row says so.
 * Drawn in both looks: the Request cards of a thread, and as the plain boxes. Made-up threads only.
 */
import { expect, test, type Page } from '@playwright/test'
import { framesDrawn } from './thread-close-motion-helpers'
import { RAIL, openLead, preparePage } from './thread-leave-stay-helpers'
import { discoverBrowserFixture } from './codex-test-audit'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { FLAGS, T, cleanLook, scroller, seedLook, shot, type Look } from './thread-look-helpers'

const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const looks = new Map<string, Look>()
const WAYS = [
  { name: 'boxes', flags: FLAGS, view: { width: 1256, height: 775 } },
  { name: 'requests', flags: [...FLAGS, 'threads_keys_below', 'threads_reply_said', 'threads_request_response'], view: { width: 1256, height: 775 } },
  { name: 'phone', flags: FLAGS, view: { width: 390, height: 844 } },
] as const

test.setTimeout(300_000)
let release: RestoreServerFlags | undefined
test.beforeAll(async ({ request }) => {
  // Each message's status comes from the server, as it does for him: it says which card starts open.
  release = await holdServerFlags(request, (await discoverBrowserFixture(Number(process.env.PW_TEST_PORT ?? 3457))).walnutHome, { threads_conversation_status: true })
  for (const w of WAYS) looks.set(w.name, await seedLook(request, `Organize clear ${w.name}`, STAMP))
})
test.afterAll(async ({ request }) => {
  for (const l of [...looks.values()].reverse()) await cleanLook(request, l)
  await release?.(request)
})

const cardOf = (page: Page, id: string) => page.locator(`${RAIL} [data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`)
const order = (page: Page) => page.locator(`${RAIL} [data-testid="org-thread"]:not([data-copy])`).evaluateAll((all) => all.map((el) => (el as HTMLElement).dataset.threadId))
/** A card's words as they stand, its age aside. */
const wordsOf = async (page: Page, id: string) => (await cardOf(page, id).innerText()).replace(/\d+\s?\w+ ago|just now/g, '').replace(/\s+/g, ' ').trim()
const greyIn = (page: Page, id: string) => cardOf(page, id).locator('[data-ack-stay-box]')

for (const w of WAYS) {
  test(`${w.name}: one press clears what he dealt with and leaves the rest; Undo puts it back`, async ({ page }) => {
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    const look = looks.get(w.name)!
    const phone = w.name === 'phone'
    await preparePage(page, { ...(phone ? { width: 1256, height: 775 } : w.view), theme: 'light' }, [...w.flags])
    const rail = await openLead(page, look.project, T.pond)
    if (phone) await page.setViewportSize(w.view)
    await framesDrawn(page, 8)
    const key = rail.getByTestId('thread-organize-key'), menu = page.getByTestId('thread-organize-menu')
    const row = menu.getByTestId('thread-organize-clear-all'), said = row.getByTestId('thread-organize-count')

    // Nothing dealt with yet.
    await key.click()
    await expect(said).toHaveText('Nothing to do')
    await expect(row).toHaveAttribute('aria-disabled', 'true')
    await expect(menu.getByTestId('thread-organize-row').first()).toBeVisible({ timeout: 30_000 })
    await shot(page, menu, `${w.name}-1-nothing`)
    await page.keyboard.press('Escape')

    // A card whole, one message of a card with two, and a card he then types in.
    const ack = async (id: string) => {
      const wrote = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().includes(id), { timeout: 30_000 })
      await cardOf(page, id).getByRole('button', { name: 'Acknowledge', exact: true }).first().click()
      await wrote
    }
    await ack(T.pond)
    await expect(cardOf(page, T.pond)).toHaveAttribute('data-ack-stay', '')
    await ack(T.barrel)
    await expect(greyIn(page, T.barrel)).toHaveCount(1)
    await ack(T.beds[39]!)
    await expect(cardOf(page, T.beds[39]!)).toHaveAttribute('data-ack-stay', '')
    // In a Request the field is a plain box till he uses it.
    const box = cardOf(page, T.beds[39]!).locator('.reply-open-plain').last()
    if (await box.count()) await box.click()
    await cardOf(page, T.beds[39]!).locator('textarea').first().fill('Plant it on Sunday')
    await scroller(page).evaluate((el) => { el.scrollTop = 0 })
    await framesDrawn(page, 6)
    const before = await order(page)
    // Out of his sight since his presses, a Request he is through with may be a line by now: the Undo brings back what stood here.
    const stood = { pond: await wordsOf(page, T.pond), barrel: await wordsOf(page, T.barrel), grey: await greyIn(page, T.barrel).count() }
    await shot(page, page.locator('body'), `${w.name}-2-dealt-with`, 0)

    // The one press: the menu stays, with what it did.
    await key.click()
    await expect(said, 'the card he types in is not counted').toHaveText('2 cards')
    await expect(menu.getByTestId('thread-organize-row').first()).toBeVisible({ timeout: 30_000 })
    await shot(page, menu, `${w.name}-3-ready`)
    await row.click()
    await expect(said).toHaveText('Cleared 2 cards')
    await expect(cardOf(page, T.pond)).toHaveCount(0)
    await expect(greyIn(page, T.barrel)).toHaveCount(0)
    await expect(cardOf(page, T.barrel).getByRole('button', { name: 'Acknowledge', exact: true }), 'what he has not read there stays his').toHaveCount(1)
    await expect(cardOf(page, T.beds[39]!).locator('textarea').first(), 'his words stay').toHaveValue('Plant it on Sunday')
    expect(await order(page), 'every other card stays, in order').toEqual(before.filter((id) => id !== T.pond))
    await shot(page, page.locator('body'), `${w.name}-4-cleared`, 0)

    // Its Undo: greyed again, each in its place.
    await menu.getByTestId('thread-organize-clear-undo').click()
    await expect(said).toHaveText('2 cards')
    await expect(cardOf(page, T.pond)).toHaveAttribute('data-ack-stay', '')
    await expect(greyIn(page, T.barrel)).toHaveCount(stood.grey)
    await expect.poll(() => wordsOf(page, T.pond), 'whole or a line, as it was').toBe(stood.pond)
    await expect.poll(() => wordsOf(page, T.barrel), 'whole or a line, as it was').toBe(stood.barrel)
    expect(await order(page), 'each card where it was').toEqual(before)
    await shot(page, page.locator('body'), `${w.name}-5-undone`, 0)

    // One still in front of him as he clears it stood whole, so the Undo brings it back whole.
    await page.keyboard.press('Escape')
    const near = T.beds[38]!
    await ack(near)
    await expect(cardOf(page, near)).toHaveAttribute('data-ack-stay', '')
    const nearStood = await wordsOf(page, near)
    expect(nearStood, 'the walk starts from a card whose answer is in view').toContain('Bed 39 is planted next week.')
    await key.click()
    await row.click()
    await expect(cardOf(page, near)).toHaveCount(0)
    await menu.getByTestId('thread-organize-clear-undo').click()
    await expect.poll(() => wordsOf(page, near), 'whole, as it was').toBe(nearStood)
    expect(errors).toEqual([])
  })
}
