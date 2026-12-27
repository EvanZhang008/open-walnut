/**
 * One turn answers and then corrects itself twice (2026-12-27: the two corrections stood as one text that said both, and the
 * first answer still asked him, drawn under them). On the List each is a message of its own in the order it was said, and
 * only the last asks him: one "Needs you", one Acknowledge, which leaves nothing to read. A real mock session writes every
 * reply. Invented garden data.
 */
import { expect, test, type Page, type TestInfo } from '@playwright/test'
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

const SIZES = [[1568, 900], [390, 844]] as const
const line = (words: string, how: string, n: number) => ['<walnut-card open="{it}"/>', words, `<walnut-card thread="{it}" state="answered" ${how} latest="Shed lamp ${n}"/>`, '']
type Chat = Awaited<ReturnType<typeof chatOf>>

/** The Request of the card's one answer so far. */
const reqOf = async (c: Chat) => (await c.thread().then((t) => t.messages.find((m) => m.replies?.length) as unknown as { req: number })).req
const kept = async (c: Chat) => (await c.thread()).messages.flatMap((m) => m.replies ?? []).map((r) => r.text)

/** The thread of `c` on the List of its task, opened, and the box of the Request that says `words`. */
async function onList(page: Page, info: TestInfo, c: Chat, [width, height]: (typeof SIZES)[number], words: string) {
  const sid = (await c.panel.getAttribute('data-session-id'))!, task = made.at(-1)!, id = (await c.thread()).id
  await api('PATCH', `/api/tasks/${task}`, { threads_only: true })
  await page.setViewportSize({ width, height })
  await seedColumns(page, [sid])
  await loadHome(page)
  const card = page.getByTestId('threads-only-view').locator(`[data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`)
  await expect(card).toHaveCount(1, { timeout: 60_000 })
  const show = card.getByTestId('org-thread-show')
  if (await show.count()) await show.first().click()
  const box = card.locator('[data-request]').filter({ hasText: words })
  await expect(box).toBeVisible()
  return {
    box, keys: box.getByRole('button', { name: 'Acknowledge', exact: true }), fold: box.getByTestId('org-request-read').filter({ hasText: 'Acknowledged' }),
    still: async (name: string) => { await card.evaluate((el) => el.scrollIntoView({ block: 'start' })); await page.screenshot({ path: info.outputPath(`${name}-${width}.png`) }) },
    /** These words stand on the box one under the other. */
    order: (...said: readonly string[]) => expect.poll(async () => { const text = await box.innerText(); let from = 0; return said.every((w) => { const n = text.indexOf(w, from); from = n + w.length; return n >= 0 }) }, { message: `in this order: ${said.join(' / ')}` }).toBe(true),
  }
}

for (const size of SIZES) test(`${size[0]}: an answer corrected twice in one turn asks him once, by its last words`, async ({ page }, info) => {
  test.setTimeout(300_000)
  page.setDefaultTimeout(20_000)
  const c = await chatOf(page, `Lamp ${size[0]}`, [FIRST]), req = await reqOf(c)
  await c.tell(SAID.flatMap((words, i) => line(words, `${i ? 'replaces' : 'continues'}="#${req}"`, i + 1)), 9)
  await expect.poll(() => kept(c), { timeout: 90_000 }).toEqual([FIRST, ...SAID])
  expect(await c.unread()).toEqual([FIRST, SAID[2]].sort())
  const { keys, fold, still, order } = await onList(page, info, c, size, SAID[2])
  await expect(keys, 'one key each for what he has not read').toHaveCount(2)
  await still('folded')
  // What was corrected is one line, before the words that stand.
  await order(FIRST, 'Acknowledged', SAID[2])
  await fold.click()
  await order(FIRST, ...SAID)
  await still('opened')
  await expect(keys, 'what was corrected has no key').toHaveCount(2)
  await keys.last().click()
  await expect.poll(c.unread, { message: 'one press read the answer with its corrections' }).toEqual([FIRST])
})

for (const size of SIZES) test(`${size[0]}: an answer a later turn corrects and then says again stands last`, async ({ page }, info) => {
  test.setTimeout(300_000)
  page.setDefaultTimeout(20_000)
  const c = await chatOf(page, `Lamp again ${size[0]}`, [SAID[0]]), how = `replaces="#${await reqOf(c)}"`
  await c.tell([...line(SAID[1], how, 2), ...line(SAID[0], how, 3)], 9)
  await expect.poll(() => kept(c), { timeout: 90_000 }).toEqual([SAID[0], SAID[1], SAID[0]])
  expect(await c.unread()).toEqual([SAID[0]])
  const { box, keys, fold, still, order } = await onList(page, info, c, size, SAID[0])
  await expect(keys, 'one key, for the words that stand').toHaveCount(1)
  await still('again-folded')
  await order('Acknowledged', SAID[0])
  await fold.click()
  await order(SAID[1], SAID[0])
  expect((await box.innerText()).split(SAID[1]).at(-1), 'under the words it took back stands the answer that asks him').toContain('Needs you')
  await still('again-opened')
  await keys.click()
  await expect.poll(c.unread).toEqual([])
})
