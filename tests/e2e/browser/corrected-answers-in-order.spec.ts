/**
 * One turn answers and then corrects itself twice (2026-12-27: the two corrections stood as one text that said both, and the
 * first answer still asked him, drawn under them). On the List each is a message of its own in the order it was said, and
 * only the last asks him: one "Needs you", one Acknowledge, which leaves nothing to read. A real mock session writes every
 * reply. Invented garden data.
 */
import { expect, test, type Locator } from '@playwright/test'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags'
import { api } from './card-stream-helpers'
import { chatsOf } from './chat-card-news-helpers'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask } from './thread-reply-card-helpers'

const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const FIRST = 'The shed is swept.'
const SAID = ['The lamp in the shed burns.', 'The lamp in the shed is out.', 'The lamp in the shed burns again, with a new bulb.'] as const
const made: string[] = []
const chatOf = chatsOf(STAMP, made)
let release: RestoreServerFlags | null = null

test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000)
  const { walnutHome } = await discoverBrowserFixture(Number(process.env.PW_TEST_PORT ?? 3457))
  release = await holdServerFlags(request, walnutHome, { ...LIVE_THREADS_FLAGS })
})
test.afterAll(async ({ request }) => {
  for (const id of made) await removeTask(request, id).catch(() => {})
  if (release) await release(request)
})

for (const [width, height] of [[1568, 900], [390, 844]] as const) test(`${width}: an answer corrected twice in one turn asks him once, by its last words`, async ({ page }, info) => {
  test.setTimeout(300_000)
  const still = async (card: Locator, name: string) => { await card.evaluate((el) => el.scrollIntoView({ block: 'start' })); await page.screenshot({ path: info.outputPath(`${name}-${width}.png`) }) }
  page.setDefaultTimeout(20_000)
  const c = await chatOf(page, `Lamp ${width}`, [FIRST])
  const req = (await c.thread().then((t) => t.messages.find((m) => m.replies?.length) as unknown as { req: number })).req
  await c.tell(SAID.flatMap((words, i) => ['<walnut-card open="{it}"/>', words, `<walnut-card thread="{it}" state="answered" ${i ? 'replaces' : 'continues'}="#${req}" latest="Shed lamp ${i + 1}"/>`, '']), 9)
  await expect.poll(async () => (await c.thread()).messages.flatMap((m) => m.replies ?? []).map((r) => r.text), { timeout: 90_000 }).toEqual([FIRST, ...SAID])
  expect(await c.unread()).toEqual([FIRST, SAID[2]].sort())

  const sid = (await c.panel.getAttribute('data-session-id'))!, task = made.at(-1)!, id = (await c.thread()).id
  await api('PATCH', `/api/tasks/${task}`, { threads_only: true })
  await page.setViewportSize({ width, height })
  await seedColumns(page, [sid])
  await loadHome(page)
  const card = page.getByTestId('threads-only-view').locator(`[data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`)
  await expect(card).toHaveCount(1, { timeout: 60_000 })
  const show = card.getByTestId('org-thread-show')
  if (await show.count()) await show.first().click()
  const box = card.locator('[data-request]').filter({ hasText: SAID[2] })
  await expect(box).toBeVisible()
  const keys = box.getByRole('button', { name: 'Acknowledge', exact: true })
  await expect(keys, 'one key each for what he has not read').toHaveCount(2)
  await still(card, 'folded')
  // What was corrected is one line, before the words that stand.
  const fold = box.getByTestId('org-request-read').filter({ hasText: 'Acknowledged' })
  const order = (...words: readonly string[]) => expect.poll(async () => { const text = await box.innerText(); return words.map((w) => text.indexOf(w)).every((n, i, all) => n >= 0 && (!i || n > all[i - 1]!)) }, { message: `in this order: ${words.join(' / ')}` }).toBe(true)
  await order(FIRST, 'Acknowledged', SAID[2])
  await fold.click()
  await order(FIRST, ...SAID)
  await still(card, 'opened')
  await expect(keys, 'what was corrected has no key').toHaveCount(2)
  await keys.last().click()
  await expect.poll(c.unread, { message: 'one press read the answer with its corrections' }).toEqual([FIRST])
})
