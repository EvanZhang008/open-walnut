/**
 * What he types in a Request is a message of that Request (experiment threads_request_response; 2026-12-25, a check at
 * 2504 and 390 wide: his Reply stood as bare words under the Reply key with no time, and after a reload it was an
 * untitled "Request 6" at the thread's end). A node's Threads-only view, real server, his real keys, invented garden
 * threads, the switches as production has them:
 *
 *  1. His words stand as a bubble with their time over the Request's last row, at once; what is under the Request stays.
 *  2. The page opened anew: the same bubble, in the same Request, and no Request more.
 *
 * Stills: test-results/request-reply/<step>-<width>.png.
 */
import fs from 'node:fs'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { pinPageFlags } from './page-flags'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask, send, writeLeadThreads } from './thread-reply-card-helpers'
import { PROD } from './thread-leave-stay-helpers'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Reply in place ${STAMP}`
const STILLS = process.env.REQUEST_REPLY_STILLS ?? 'test-results/request-reply'
const PAGE_ON = [...PROD, 'threads_cards_tree', 'threads_conversation_status', 'threads_requests', 'threads_holding_ack', 'threads_leave_at_once', 'threads_keys_below', 'threads_time_view', 'threads_choice_reads_box', 'threads_request_response']
const SERVER_ON = { threads_kept_by_walnut: true, threads_card_stream: true, threads_reply_is_card: true, threads_reply_tag: true, threads_one_matter: true, threads_box_input: true, threads_card_boxes: true, threads_conversation_status: true, threads_requests: true, threads_holding_ack: true, threads_ack_stays: true, threads_reply_said: true, threads_request_response: true }
const SIZES = [{ w: 2504, h: 1363, tag: 'a' }, { w: 390, h: 844, tag: 'b' }] as const
type Size = (typeof SIZES)[number]
const threadId = (s: Size) => `th-0000001e${s.tag}010`
const now = Date.now()
const at = (minAgo: number) => new Date(now - minAgo * 60_000).toISOString()
const made: string[] = []
const lead = { task: '', sid: '' }
let releaseServer: RestoreServerFlags | undefined

type Said = readonly [minAgo: number, text: string, read: boolean]
/** One message of his with the replies to it, as the store writes them. */
function asked(s: Size, n: number, req: number, minAgo: number, text: string, asks: string, replies: readonly Said[]) {
  return {
    id: `tm-0000001e${s.tag}0${n}`, at: at(minAgo), text, via: 'chat', req, round: 'A', readsNothing: true, asks,
    replies: replies.map(([m, words, read], k) => ({ name: `A${k + 1}`, id: `rp-0000001e${s.tag}${n}${k}`, at: at(m), filedAt: at(m), kind: 'answer', from: 'answer', placed: true, text: words, ...(read ? { acted: { how: 'ack', at: at(m - 1) } } : {}) })),
  }
}
const garden = (s: Size) => ({
  id: threadId(s), title: `The pond pump ${s.w} ${STAMP}`, titled: true, state: 'answered', createdAt: at(200), updatedAt: at(5), latest: 'The new belt is on',
  messages: [
    asked(s, 1, 1, 190, 'why does the pump stop at night', 'Why does the pump stop at night?', [[185, 'The heater and the pump start together and the switch cuts out.', false]]),
    asked(s, 2, 2, 120, 'did the fish mind', 'Did the fish mind?', [[115, 'No. All nine are fine.', false], [100, 'One had a torn fin; it heals.', false]]),
    asked(s, 3, 3, 60, 'what does a new belt cost', 'What does a new belt cost?', [[55, 'Eleven euros.', false]]),
  ],
})

test.setTimeout(240_000)
test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  const { walnutHome, fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  releaseServer = await holdServerFlags(request, walnutHome, SERVER_ON)
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Pond ${STAMP}`, project: PROJECT, source: 'local' })).task.id)
  lead.task = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(lead.task)
  writeLeadThreads(walnutHome, lead.task, SIZES.map(garden))
  await send(request, 'post', '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: 'snapshot-clean-turn:Started.', taskId: lead.task })
  await expect.poll(async () => (lead.sid = (await (await request.get(`/api/tasks/${lead.task}`)).json()).task?.session_id ?? ''), { timeout: 90_000 }).not.toBe('')
  await send(request, 'patch', `/api/tasks/${lead.task}`, { threads_only: true })
})
test.afterAll(async ({ request }) => {
  await releaseServer?.(request)
  for (const id of [...made].reverse()) await removeTask(request, id)
})

async function openCard(page: Page, s: Size): Promise<Locator> {
  await page.setViewportSize({ width: s.w, height: s.h })
  await isolateUiPrefs(page)
  await pinPageFlags(page, PAGE_ON, [])
  await seedColumns(page, [lead.sid])
  await loadHome(page)
  const view = page.locator(`.main-page-session-column .session-panel[data-session-id="${lead.sid}"]`).getByTestId('threads-only-view')
  await expect(view.locator('[data-testid="org-thread"]').first()).toBeVisible({ timeout: 30_000 })
  const card = view.locator(`[data-testid="org-thread"][data-thread-id="${threadId(s)}"]:not([data-copy])`)
  for (let i = 0; i < 6 && !(await card.count()); i++) {
    const shut = view.locator('[data-testid="org-thread-group-head"][aria-expanded="false"]')
    if (!(await shut.count())) break
    await shut.first().click()
    await card.first().waitFor({ timeout: 2_000 }).catch(() => undefined)
  }
  await expect(card).toHaveCount(1, { timeout: 15_000 })
  const show = card.getByTestId('org-thread-show')
  if (await show.count()) await show.first().click()
  await expect(card.getByTestId('org-thread-boxes')).toBeVisible()
  await card.evaluate((el) => el.scrollIntoView({ block: 'start' }))
  return card
}
const cardN = (card: Locator, n: number) => card.locator(`[data-request][data-n="${n}"]`)
const still = async (page: Page, name: string, s: Size) => { fs.mkdirSync(STILLS, { recursive: true }); await page.screenshot({ path: `${STILLS}/${name}-${s.w}.png`, animations: 'disabled' }) }
const top = (el: Locator) => el.evaluate((x) => x.getBoundingClientRect().top)

for (const s of SIZES) {
  test(`his Reply is a message of the Request he typed it in, then and after a reload (${s.w})`, async ({ page }) => {
    let card = await openCard(page, s)
    await expect(card.locator('[data-request]')).toHaveCount(3)
    const box = cardN(card, 2), row = box.locator('.org-thread-entry-meta')
    await row.getByRole('button', { name: 'Reply', exact: true }).click()
    const field = box.getByTestId('org-thread-box-reply-field')
    await expect(field).toBeVisible()
    const words = `Which one has the torn fin ${s.w}`
    await page.keyboard.type(words)
    await expect(field.locator('textarea')).toHaveValue(words)
    await still(page, '1-typed', s)
    const before = { name: await top(box), next: await top(cardN(card, 3)) }
    await page.keyboard.press('Enter')

    const mine = box.locator('.org-request-said').filter({ hasText: words })
    await expect(mine).toHaveCount(1)
    await expect(mine.getByTestId('org-thread-bubble')).toHaveText(words)
    await expect(mine.locator('.org-request-when'), 'its time, as under his other messages').toHaveText(/\d+:\d\d/)
    const place = async () => ({ mine: (await mine.boundingBox())!, row: (await row.boundingBox())!, last: (await box.getByText('One had a torn fin').boundingBox())! })
    const now = await place()
    expect(now.mine.y, 'after the answers before it').toBeGreaterThan(now.last.y)
    expect(now.mine.y + now.mine.height, 'over the row with Reply').toBeLessThanOrEqual(now.row.y + 1)
    const still0 = async () => { expect(Math.abs((await top(box)) - before.name), 'the Request he wrote in').toBeLessThan(1); expect(Math.abs((await top(cardN(card, 3))) - before.next), 'the Request under it').toBeLessThan(1) }
    await still0()
    // Filed: the server's own record says it is part of that Request, and the page as he left it stands.
    const stored = async () => (((await (await page.request.get(`/api/v1/tasks/${lead.task}/threads?rows=whole&limit=100`)).json()) as { threads: Array<{ id: string; messages: Array<{ text: string; sameAs?: string }> }> }).threads.find((t) => t.id === threadId(s))?.messages.find((m) => m.text === words)?.sameAs)
    await expect.poll(stored, { timeout: 30_000 }).toBe(`tm-0000001e${s.tag}02`)
    await expect(mine).toHaveCount(1)
    await still(page, '1-sent', s)

    // The page opened anew.
    card = await openCard(page, s)
    await expect(card.locator('[data-request]'), 'no Request more').toHaveCount(3)
    await expect(cardN(card, 2).locator('.org-request-said').filter({ hasText: words })).toHaveCount(1)
    await expect(card.getByText(words)).toHaveCount(1)
    await still(page, '2-reload', s)
  })
}
