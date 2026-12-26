/**
 * His typed answer to a decision card is drawn on the card it greys (the Time view by thread, experiment
 * threads_time_view, with every message's keys at its foot: threads_keys_below). Before, the card turned grey
 * "Replied", its one field was empty and his words were nowhere in the list. Now they stand in the decision, where he wrote
 * them, once, as the last of its options, marked "Sending" then "Sent" (web/src/components/org/stay-said.tsx), and the
 * card stands where it was. Made-up threads only (thread-look-helpers.ts).
 */
import { expect, test, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { framesDrawn } from './thread-close-motion-helpers'
import { RAIL, openLead, preparePage } from './thread-leave-stay-helpers'
import { FLAGS as LOOK_FLAGS, T, cleanLook, seedLook, shot, type Look } from './thread-look-helpers'

/** With what a card of today is drawn by, beside the helper's own list: every message's keys at its foot, each card its Acknowledge. */
const FLAGS = [...LOOK_FLAGS, 'threads_keys_below', 'threads_ack_every_card', 'threads_holding_ack', 'ask_threads', 'threads_card_reasons', 'threads_reply_said', 'threads_explicit_open', 'threads_followup_joins', 'threads_apart_own_card']
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
/** The one decision of the lead's own, with choices; he has read what was said before it, so nothing else on the card is his. */
const PATH_THREAD = 'th-0ff500000000'
/** Two he acknowledged and closed, one per size. */
const CLOSED = ['th-0ff600000000', 'th-0ff700000000']
let look: Look | undefined
test.setTimeout(240_000)
let release: RestoreServerFlags | undefined
test.beforeAll(async ({ request }) => {
  look = await seedLook(request, 'Time view', STAMP, ({ q, thread }) => [{ ...thread(PATH_THREAD, 'Greenhouse path', [q(150, 'Gravel path or brick path?', 'Both fit. My pick is brick.', true)], 60), state: 'needs', needsAt: new Date(Date.now() - 60 * 60_000).toISOString(), ask: 'Gravel path or brick path?', options: [{ id: 'o1', label: 'Brick path', recommended: true }, { id: 'o2', label: 'Gravel path' }] },
    ...CLOSED.map((id, i) => ({ ...thread(id, `Compost bin ${i + 1}`, [q(240 - i, `Is bin ${i + 1} turned?`, `Bin ${i + 1} is turned.`, true)], 120), closed: { how: 'acked', at: new Date(Date.now() - 100 * 60_000).toISOString(), by: 'user' } }))])
  // The server keeps what an Acknowledge changed, so his Undo can name it. His own words on a decision end it, as production
  // has it: without that the decision stands after them and, a card's word going by what he did with each message since
  // 2026-12-24, the card is his again.
  release = await holdServerFlags(request, (await discoverBrowserFixture(Number(process.env.PW_TEST_PORT ?? 3457))).walnutHome, { threads_ack_stays: true, threads_answer_before_ask: true })
})
test.afterAll(async ({ request }) => { await release?.(request); await cleanLook(request, look) })

const at = (page: Page, id: string) => page.locator(`${RAIL} [data-testid="${id}"]`)

test('by thread, a decision answered in his own words: greyed where it stands, his words in it', async ({ page }) => {
  await preparePage(page, { width: 1440, height: 900, theme: 'light' }, [...FLAGS, 'threads_time_view'])
  await openLead(page, look!.project, T.pond)
  await at(page, 'org-threads-view-time').click()
  await at(page, 'org-threads-time-thread').click()
  const path = at(page, 'org-thread').and(page.locator(`[data-thread-id="${PATH_THREAD}"]`)).first()
  await path.scrollIntoViewIfNeeded({ timeout: 20_000 })
  await path.locator('textarea').first().click()
  await page.keyboard.type('Take the brick, with a gravel edge')
  await framesDrawn(page, 6)
  await shot(page, at(page, 'org-threads').first(), 'decision-typing')
  const was = (await path.boundingBox())!
  await page.keyboard.press('Enter')
  // His own answer is the last of the decision's options (bee29425ec): his words stand there, under the choices.
  const decision = path.locator('[data-testid="org-thread-entry"][data-kind="decision"]')
  const said = decision.getByTestId('thread-stay-said')
  for (const when of ['sent', 'later']) {
    await expect(said.getByTestId('thread-stay-said-words')).toHaveText('Take the brick, with a gravel edge')
    await page.waitForTimeout(when === 'sent' ? 500 : 5_000)
    await shot(page, at(page, 'org-threads').first(), `decision-${when}`)
    await expect(path, `greyed (${when})`).toHaveAttribute('data-ack-stay', '')
    await expect(path.getByTestId('thread-ack-stay-label').first()).toContainText('Replied')
    // Once: in the decision, never also as a message of the card or in a second line.
    expect(await path.evaluate((el) => (el as HTMLElement).innerText.split('Take the brick, with a gravel edge').length - 1), `his words drawn once (${when})`).toBe(1)
    if (when === 'later') await expect(decision.getByTestId('thread-stay-sent')).toHaveText('Sent')
    const box = (await path.boundingBox())!, words = (await said.boundingBox())!
    expect(words.x >= box.x && words.x + words.width <= box.x + box.width + 1 && words.y >= box.y && words.y + words.height <= box.y + box.height + 1, `his words inside the card (${when})`).toBe(true)
    expect(Math.abs(box.y - was.y) + Math.abs(box.height - was.height), `the item stands where it was (${when})`).toBeLessThan(2)
  }
})
