/**
 * The lighter cards (threads_light_card) as others write on them, at 1440 and 390 px, made-up threads:
 *  1. A card another task merged into another stays greyed in its place: no message of it has the red dot or an Acknowledge.
 *     With that switch off too: one rule for both looks.
 *  2. A question another task snoozed and took back has no dot either, and the card says once what happened, with one key. His own Snooze of one is said once too.
 *  3. By conversation: an answer that comes into the item above moves nothing of the one under his pointer.
 */
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { dailyPageFlags } from './page-flags'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { framesDrawn } from './thread-close-motion-helpers'
import { openEndField } from './thread-end-field'
import { openLead, preparePage } from './thread-leave-stay-helpers'
import { T, cleanLook, scroller, seedLook, setScroll, type Look } from './thread-look-helpers'
import { nodeSays, startNode } from './thread-reply-card-helpers'
import { at } from './thread-time-helpers'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags'

const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const WIDTHS = [1440, 390] as const
type Width = (typeof WIDTHS)[number]
const ID = (what: 'gone' | 'into' | 'asks' | 'old' | 'mine', w: Width) => `th-0f8${{ gone: 1, into: 2, asks: 3, old: 4, mine: 5 }[what]}${w === 390 ? 2 : 1}0000000`
const OPTIONS = [{ id: 'o1', label: 'Green', detail: 'as the gate is', recommended: true }, { id: 'o2', label: 'Black' }]
let look: Look | undefined
let release: RestoreServerFlags | undefined
/** The session of another task, which writes on the lead's threads. */
let other = ''
test.setTimeout(150_000)
test.beforeAll(async ({ request }) => {
  test.setTimeout(240_000)
  const now = Date.now(), ago = (min: number) => new Date(now - min * 60_000).toISOString()
  look = await seedLook(request, 'Light taken', STAMP, ({ q, thread }) => WIDTHS.flatMap((w) => {
    const c = w === 390 ? 2 : 1, askOf = (i: number) => ({ ask: `Which colour for the ${['shed', 'barn'][i]} door?`, askId: `ak-0f8${c}${i}` })
    return [
      thread(ID('gone', w), `Back fence ${w}`, [q(9, 'Are the posts in?', 'The posts are in.'), q(8, 'And the rails?', 'The rails come on Friday.')], 8),
      thread(ID('into', w), `Garden walls ${w}`, [q(12, 'Is the wall dry?', 'The wall is dry.')], 11),
      thread(ID('old', w), `Side gate ${w}`, [q(7, 'Is the latch on?', 'The latch is on.'), q(6.5, 'And the spring?', 'The spring comes on Monday.')], 6),
      ...(['asks', 'mine'] as const).map((what, i) => ({ ...thread(ID(what, w), `${['Shed', 'Barn'][i]} door ${w}`, [{ id: `tm-0f8${c}0000b${i + 1}`, at: ago(6), text: 'Please paint the door.', via: 'chat', readsNothing: true, req: 1, round: 'A', readAt: ago(4),
        replies: [{ id: `rp-0f8${c}0000b${i + 1}`, name: 'A1', at: ago(5), filedAt: ago(5), kind: 'ask', text: 'Both paints are on the shelf.', from: 'ask', placed: true, ...askOf(i), options: ['Green', 'Black'], choices: OPTIONS }] }], 5),
        state: 'needs', ...askOf(i), needsAt: ago(5), options: OPTIONS })),
    ]
  }) as never)
  release = await holdServerFlags(request, (await discoverBrowserFixture(Number(process.env.PW_TEST_PORT ?? 3457))).walnutHome, { ...LIVE_THREADS_FLAGS, threads_light_card: true })
  await startNode(request, look.lead)
  other = await startNode(request, look.made[0]!)
})
test.afterAll(async ({ request }) => { await release?.(request); await cleanLook(request, look) })

async function open(page: Page, width: Width, light = true): Promise<void> {
  await preparePage(page, width === 390 ? { width: 1256, height: 775, theme: 'light' } : { width, height: 900, theme: 'light' }, { ...dailyPageFlags(['threads_time_view']), threads_light_card: light })
  await openLead(page, look!.project, T.beds[38]!)
  if (width === 390) await page.setViewportSize({ width, height: 844 })
  await framesDrawn(page, 8)
}
async function asOther(request: APIRequestContext, method: 'patch' | 'post', url: string, data: object): Promise<void> {
  const res = await request[method](url, { data, headers: { 'x-walnut-caller-sid': other } })
  expect(res.ok(), `${url}: ${await res.text()}`).toBe(true)
}
/** The card `id`, in his view. */
async function seen(page: Page, id: string): Promise<Locator> {
  const card = at(page, 'org-thread').and(page.locator(`[data-thread-id="${id}"]`)).first()
  await expect(card).toBeAttached({ timeout: 30_000 })
  await card.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await framesDrawn(page, 10)
  return card
}
/** How tall the card is; `same`: as tall as it was, so nothing under it moved. */
const tall = async (card: Locator): Promise<number> => (await card.boundingBox())!.height
const same = async (card: Locator, was: number, name: string): Promise<void> => {
  if (process.env.LOOK_SHOTS) await card.screenshot({ path: `${process.env.LOOK_SHOTS}/${name}.png` })
  expect.soft(Math.abs((await tall(card)) - was), 'px taller or lower').toBeLessThanOrEqual(1)
}
const shown = (l: Locator) => l.filter({ visible: true })
const KEYS = '[data-testid="org-response-ack"], [data-testid="org-thread-entry-ack"], [data-testid="org-thread-decision-ack"]'

for (const width of WIDTHS) {
  for (const light of [true, false]) test(`${width} px: a card another task merged away asks for nothing${light ? '' : ', with the switch off'}`, async ({ page, request }) => {
    await open(page, width, light)
    const gone = ID(light ? 'gone' : 'old', width), card = await seen(page, gone)
    await expect(shown(card.locator('[data-needs-him]')), 'its answers wait for him').not.toHaveCount(0)
    const was = await tall(card)
    await asOther(request, 'patch', `/api/v1/tasks/${look!.lead}/threads/${gone}`, { merge_into: ID('into', width), left_open: 'none' })
    await expect(card).toHaveAttribute('data-ack-gone', '', { timeout: 20_000 })
    await framesDrawn(page, 10)
    await same(card, was, `merged-${width}-${light ? 'light' : 'off'}`)
    await expect.soft(shown(card.locator('[data-needs-him]')), 'no red dot').toHaveCount(0)
    await expect.soft(shown(card.locator(KEYS)), 'no Acknowledge').toHaveCount(0)
    await expect(shown(card.getByTestId('thread-ack-stay-label'))).toHaveText(/^Merged into .Garden walls/)
  })

  test(`${width} px: a question another task snoozed and took back has no dot, and says so once`, async ({ page, request }) => {
    await open(page, width)
    const id = ID('asks', width), card = await seen(page, id)
    await expect(shown(card.getByTestId('org-answer-option')), 'it asks').toHaveCount(2)
    await asOther(request, 'patch', `/api/v1/tasks/${look!.lead}/threads/${id}`, { state: 'pending', snooze: '3d' })
    await asOther(request, 'post', '/api/v1/org/organize/outdated', { node: look!.lead, thread: id, why: 'The door is sold.' })
    await expect(card).toHaveAttribute('data-ack-gone', '', { timeout: 20_000 })
    await framesDrawn(page, 10)
    await expect.soft(shown(card.locator('[data-needs-him]')), 'no red dot').toHaveCount(0)
    await expect.soft(shown(card.getByTestId('thread-ack-stay-label')), 'until when, once').toHaveCount(1)
    await expect.soft(shown(card.getByTestId('thread-stay-gone-key')), 'one key').toHaveCount(1)
    await expect(shown(card.getByTestId('thread-ack-stay-label')).first()).toHaveText(/^Snoozed until /)
  })

  test(`${width} px: his own Snooze of a question is said once`, async ({ page }) => {
    await open(page, width)
    const card = await seen(page, ID('mine', width)), was = await tall(card)
    await card.getByTestId('org-thread-menu-btn').click()
    await page.getByTestId('org-thread-menu').getByRole('menuitem', { name: 'Snooze\u2026' }).click()
    await page.getByTestId('org-thread-snooze-menu').locator('.dp-pill').first().click()
    await expect(card).toHaveAttribute('data-ack-stay', '')
    await framesDrawn(page, 10)
    await same(card, was, `mine-${width}`)
    await expect.soft(shown(card.locator('[data-needs-him]')), 'no red dot').toHaveCount(0)
    await expect.soft(shown(card.getByTestId('thread-ack-stay-label')), 'once').toHaveCount(1)
    await expect(shown(card.getByTestId('thread-ack-stay-undo')), 'one Undo').toHaveCount(1)
  })

  test(`${width} px, by conversation: an answer above moves nothing of what he points at`, async ({ page, request }) => {
    await open(page, width)
    await at(page, 'org-threads-view-time').click()
    const wide = shown(at(page, 'org-threads-time-conversation')), menu = shown(at(page, 'thread-time-way'))
    await expect(wide.or(menu).first()).toBeVisible()
    if (await wide.count()) await wide.first().click()
    else { await menu.first().click(); await page.getByTestId('thread-time-way-menu').getByText('By conversation').click() }
    const n = width === 390 ? 10 : 22, item = (i: number) => at(page, 'thread-time-item').and(page.locator(`[data-thread-id="${T.beds[i]!}"]`)).first()
    const wrote = item(n + 1), reads = item(n)
    await expect(async () => { await setScroll(page, 1e6); await expect(reads).toBeAttached({ timeout: 500 }) }).toPass({ timeout: 20_000 })
    await wrote.evaluate((el) => el.scrollIntoView({ block: 'center' }))
    await openEndField(wrote)
    await page.keyboard.type('Move it to Friday please')
    await page.keyboard.press('Enter')
    await expect(wrote).toContainText('Move it to Friday please')
    await reads.hover({ position: { x: 60, y: 20 } })
    await framesDrawn(page, 10)
    const stood = (await reads.boundingBox())!.y
    await nodeSays(request, look!.lead, T.beds[n + 1]!, { reply: 'Moved to Friday. The seeds are ready.', state: 'answered' })
    // It came: in the item, or behind the key that leads to it.
    await expect(wrote.getByText('Moved to Friday').or(scroller(page).getByRole('button', { name: 'New: go to it' })).first()).toBeVisible({ timeout: 30_000 })
    await framesDrawn(page, 20)
    expect(Math.abs((await reads.boundingBox())!.y - stood), 'px what he points at moved').toBeLessThan(2)
  })
}
