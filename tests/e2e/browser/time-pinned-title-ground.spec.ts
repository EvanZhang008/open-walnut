/**
 * By conversation, the title pinned at the top of a long answer has the ground of its box, greyed by his press too: his press
 * clears the grounds in that box, and the words that scrolled under the title showed through it (2026-12-29, 1568 px). In the
 * light and the dark theme, wide and at a phone's width. A made-up garden thread.
 */
import fs from 'node:fs'
import { expect, test, type APIRequestContext } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { holdServerFlags } from './server-flags'
import { framesDrawn } from './thread-close-motion-helpers'
import { openLead, preparePage } from './thread-leave-stay-helpers'
import { scroller, setScroll, shot } from './thread-look-helpers'
import { removeTask, send } from './thread-reply-card-helpers'
import { ago, cardBase, threadsOf } from './thread-sweep-helpers'
import { TIME_FLAGS, TIME_SERVER_ON, at } from './thread-time-helpers'

const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`, PROJECT = `Pinned title ${STAMP}`
/** One thread a walk: his press greys it once. */
const WALKS = [1568, 390].flatMap((width) => (['light', 'dark'] as const).map((theme) => ({ width, theme, name: `Beds ${width} ${theme}` })))
const idOf = (i: number) => `th-0fc00000000${i}`
const FLAGS = [...new Set([...TIME_FLAGS, 'threads_request_response', 'threads_conversation_status', 'threads_ack_stays', 'threads_ack_clear', 'threads_box_input', 'threads_time_view'])].filter((x) => x !== 'threads_light_card')
const TEXT = Array.from({ length: 60 }, (_, i) => `Bed ${i + 1} is dug and covered with straw for the winter.`).join('\n\n')
const made: string[] = [], undo: Array<(request: APIRequestContext) => Promise<unknown>> = []
test.setTimeout(180_000)

test.beforeAll(async ({ request }) => {
  const { walnutHome: home } = await discoverBrowserFixture(Number(process.env.PW_TEST_PORT ?? 3457))
  undo.push(await holdServerFlags(request, home, { ...TIME_SERVER_ON, threads_request_response: true, threads_reply_is_card: true }))
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Beds ${STAMP}`, project: PROJECT, source: 'local' })).task.id)
  const lead = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(lead)
  const reply = { name: 'A1', at: ago(20), filedAt: ago(20), kind: 'answer', from: 'answer', placed: true, text: TEXT }
  fs.mkdirSync(`${home}/org/threads`, { recursive: true })
  fs.writeFileSync(`${home}/org/threads/${lead}.json`, JSON.stringify({ version: 1, taskId: lead, threads: WALKS.map(({ name }, i) => ({ ...cardBase(STAMP, idOf(i), name, 'answered', 20),
    messages: [{ id: `tm-0fc00000000${i}`, at: ago(30), text: 'How are the beds?', asks: `${name} before winter`, via: 'chat', readsNothing: true, req: 1, round: 'A', replies: [{ ...reply, id: `rp-0fc00000000${i}` }], answer: { text: TEXT, at: ago(20) } }] })) }))
  await expect.poll(async () => (await threadsOf(request, lead)).length, { timeout: 30_000 }).toBe(WALKS.length)
})
test.afterAll(async ({ request }) => { for (const id of made.reverse()) await removeTask(request, id); for (const f of undo) await f(request) })

for (const [i, { width, theme, name }] of WALKS.entries()) test(`${width}, ${theme}: the pinned title of a greyed answer lets no words through`, async ({ page }) => {
  await preparePage(page, { width: 1568, height: 900, theme }, FLAGS)
  await openLead(page, PROJECT, idOf(i))
  await at(page, 'org-threads-view-time').click()
  await at(page, 'org-threads-time-conversation').click()
  if (width < 500) await page.setViewportSize({ width, height: 844 })
  const item = at(page, 'thread-time-item').filter({ hasText: `${name} before winter` }), title = item.locator('.org-request-title')
  await item.getByRole('button', { name: 'Acknowledge', exact: true }).click()
  await expect(item.locator('[data-ack-stay-box]')).toHaveCount(1)
  await item.evaluate((el) => el.scrollIntoView({ block: 'start' }))
  await setScroll(page, await scroller(page).evaluate((el) => el.scrollTop) + 600)
  await framesDrawn(page, 10)
  const look = await title.evaluate((el) => { const s = getComputedStyle(el), box = getComputedStyle(el.parentElement!), over = el.parentElement!.getBoundingClientRect().top; return { position: s.position, ground: s.backgroundColor, box: box.backgroundColor, pinned: el.getBoundingClientRect().top - over } })
  expect(look.pinned, 'its words went under it').toBeGreaterThan(100)
  expect(look).toMatchObject({ position: 'sticky', ground: look.box })
  expect(look.ground).not.toMatch(/rgba\(.*, 0\)|transparent/)
  await shot(page, scroller(page), `pinned-title-${width}-${theme}`)
})
