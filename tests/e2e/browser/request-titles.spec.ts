/**
 * A Request exists only once the agent has given it a title (experiment threads_request_response; on 2026-12-25
 * Requests were seen with no title). A node's Threads-only view, real server, invented garden threads, the switches as
 * production has them:
 *
 *  1. His words with no title stand in the Request that was going on as he wrote them, the first there is before any; the titled one alone has a number.
 *  2. The agent titles them by thread_update `request` while he looks: each is a Request of its own at once, as on a page just loaded, and what
 *     asks him to read still does.
 *  3. Titled again, with a description: only its head line changes, one grey line under the title; the thread's own fields are as they were.
 *  4. The same in Time, by conversation.
 *
 * Stills: test-results/request-titles/<step>-<width>.png.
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
import { openRest } from './thread-time-helpers'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Request titles ${STAMP}`
const STILLS = process.env.REQUEST_TITLES_STILLS ?? 'test-results/request-titles'
const PAGE_ON = [...PROD, 'threads_cards_tree', 'threads_conversation_status', 'threads_requests', 'threads_holding_ack', 'threads_leave_at_once', 'threads_keys_below', 'threads_time_view', 'threads_choice_reads_box', 'threads_request_response']
const SERVER_ON = { threads_kept_by_walnut: true, threads_card_stream: true, threads_reply_is_card: true, threads_reply_tag: true, threads_one_matter: true, threads_box_input: true, threads_card_boxes: true, threads_conversation_status: true, threads_requests: true, threads_holding_ack: true, threads_ack_stays: true, threads_reply_said: true, threads_request_response: true }
const SIZES = [{ w: 1568, h: 980, tag: 'a' }, { w: 390, h: 844, tag: 'b' }] as const
type Size = (typeof SIZES)[number]
const threadId = (s: Size) => `th-0000003e${s.tag}010`
const now = Date.now()
const at = (minAgo: number) => new Date(now - minAgo * 60_000).toISOString()
const made: string[] = []
const lead = { task: '', sid: '' }
let releaseServer: RestoreServerFlags | undefined

type Said = readonly [minAgo: number, text: string, read: boolean]
/** One message of his with the replies to it, as the store writes them. */
function asked(s: Size, n: number, req: number, minAgo: number, text: string, asks: string | null, replies: readonly Said[]) {
  return {
    id: `tm-0000003e${s.tag}0${n}`, at: at(minAgo), text, via: 'chat', req, round: 'A', readsNothing: true, ...(asks ? { asks } : {}),
    replies: replies.map(([m, words, read], k) => ({ name: `A${k + 1}`, id: `rp-0000003e${s.tag}${n}${k}`, at: at(m), filedAt: at(m), kind: 'answer', from: 'answer', placed: true, text: words, ...(read ? { acted: { how: 'ack', at: at(m - 1) } } : {}) })),
  }
}
const garden = (s: Size) => ({
  id: threadId(s), title: `The pond pump ${s.w} ${STAMP}`, titled: true, state: 'answered', createdAt: at(200), updatedAt: at(5), latest: 'The new belt is on',
  messages: [
    asked(s, 0, 9, 195, 'Is the net back over the pond?', null, [[194, 'It is, since Monday.', true]]),
    asked(s, 1, 1, 190, 'Why does the pump stop at night?', null, [[185, 'The wheel and the pump start together and the wheel stalls.', false]]),
    asked(s, 2, 2, 120, 'Did the fish mind the cold night?', 'The fish after the cold night', [[115, 'No. All nine are fine.', false]]),
    asked(s, 3, 3, 60, 'When does the new belt come?', null, [[55, 'In eleven days.', false]]),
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
const still = async (page: Page, name: string, s: Size) => { fs.mkdirSync(STILLS, { recursive: true }); await page.screenshot({ path: `${STILLS}/${name}-${s.w}.png`, animations: 'disabled' }) }
const top = (el: Locator) => el.evaluate((x) => x.getBoundingClientRect().top)

for (const s of SIZES) {
  test(`words with no title are no Request, and a title that comes changes the head line alone (${s.w})`, async ({ page }) => {
    type Row = { id: string; updatedAt: string; status5?: unknown; requests?: unknown; messages: Array<Record<string, unknown>> }
    const row = async (): Promise<Row> => ((await (await page.request.get(`/api/v1/tasks/${lead.task}/threads?rows=whole&limit=100`)).json()) as { threads: Row[] }).threads.find((t) => t.id === threadId(s))!
    const bare = async () => { const { requests: _r, ...t } = await row(); return { ...t, messages: t.messages.map(({ asks: _a, asksAbout: _b, ...m }) => m) } }
    const title = async (request: unknown) => expect((await page.request.patch(`/api/v1/tasks/${lead.task}/threads/${threadId(s)}`, { data: { request } })).status()).toBe(200)
    const card = await openCard(page, s)
    const names = () => card.locator('.org-request-name').allTextContents()
    const boxes = card.locator('[data-request]')
    const [pump, fish, belt] = [1, 2, 3].map((n) => card.locator(`[data-request="tm-0000003e${s.tag}0${n}"]`)) as [Locator, Locator, Locator]
    const words = ['The wheel and the pump start together', 'No. All nine are fine.', 'In eleven days.']
    await expect(boxes).toHaveCount(1)
    expect(await names()).toEqual(['Request 1'])
    for (const w of words) await expect(fish.getByText(w)).toBeVisible()
    await still(page, '1-untitled', s)

    // The line he reads, at the middle of the view: each Request takes a head and a field of its own, and what is over that line gives the room (2026-12-29).
    const parts = ['Why does the pump', words[0]!, 'Did the fish mind', words[1]!, 'When does the new belt', words[2]!].map((x) => card.getByText(x).first())
    const tops = () => Promise.all(parts.map(top)), view = (await page.locator('[data-testid="threads-only-view"]').boundingBox())!, middle = (Math.max(0, view.y) + Math.min(s.h, view.y + view.height)) / 2
    const row0 = await bare(), first = await tops(), reads = first.reduce((best, y, i) => (Math.abs(y - middle) < Math.abs(first[best]! - middle) ? i : best), 0)
    await title([{ in: '#1', title: 'Pump stops at night' }, { in: '#3', title: 'Day the belt comes' }])
    await expect.poll(async () => ((await row()).requests as unknown[] | undefined)?.length, { message: 'the store has them' }).toBe(3)
    await expect(boxes, 'each is its own at once').toHaveCount(3)
    expect(await names(), 'in the order he asked, with no reload').toEqual(['Request 1', 'Request 2', 'Request 3'])
    expect(Math.abs((await tops())[reads]! - first[reads]!), 'the line he reads keeps its place').toBeLessThan(1.5)
    await expect(card.getByRole('button', { name: 'Acknowledge', exact: true }), 'each still asks him to read').toHaveCount(3)
    await still(page, '2-titled-while-looking', s)
    await page.getByTestId('org-threads-view-time').first().click()
    await page.getByTestId('org-threads-view-list').first().click()
    await expect(boxes).toHaveCount(3)
    expect(await names()).toEqual(['Request 1', 'Request 2', 'Request 3'])
    for (const [i, box] of [pump, fish, belt].entries()) await expect(box.getByText(words[i]!)).toBeVisible()

    await pump.evaluate((el) => { (el as HTMLElement & { stood?: boolean }).stood = true })
    await title([{ in: '#1', title: 'Pump and wheel start together', about: 'Why the pond pump stops at night, and what keeps the two from starting together after a cold evening, without a new switch' }, { in: '#3', title: 'Day the new belt comes', about: 'The day the new belt comes.' }])
    await expect(pump.locator('.org-request-head')).toHaveText('Request 1 Pump and wheel start together')
    expect(await pump.evaluate((el) => (el as HTMLElement & { stood?: boolean }).stood), 'the same box').toBe(true)
    const about = pump.getByTestId('org-request-about')
    await expect(about).toBeVisible()
    expect((await about.boundingBox())!.height, 'one line').toBeLessThan(30)
    expect(await about.evaluate((el) => el.scrollWidth > el.clientWidth), 'cut where it is narrow').toBe(s.w < 500)
    await expect(belt.locator('.org-request-head')).toHaveText('Request 3 Day the new belt comes')
    await expect(belt.getByTestId('org-request-about'), 'as the agent wrote it').toHaveText('The day the new belt comes.')
    expect(await bare(), 'a title is no message').toEqual(row0)
    // What a title does change on the row: the list of its Requests, each one that has a title and no other (ef150bd236).
    expect(((await row()).requests as Array<{ title: string; ids: string[] }>).map((r) => [r.title, r.ids]), 'the Requests the row serves').toEqual([
      ['Pump and wheel start together', [`tm-0000003e${s.tag}01`]], ['The fish after the cold night', [`tm-0000003e${s.tag}02`]], ['Day the new belt comes', [`tm-0000003e${s.tag}03`]],
    ])
    await still(page, '3-titled-again', s)

    await pump.getByRole('button', { name: 'Acknowledge', exact: true }).click()
    const colour = (el: Locator) => el.evaluate((x) => getComputedStyle(x).color)
    await expect.poll(async () => (await colour(about)) === (await colour(pump.getByTestId('thread-ack-stay-label').first())), { message: 'greyed, its description is as grey as its word' }).toBe(true)
    await still(page, '3b-greyed', s)

    await page.getByTestId('org-threads-view-time').first().click()
    await page.getByTestId('org-threads-time-conversation').first().click()
    const items = page.locator(`[data-testid="threads-only-view"] [data-thread-id="${threadId(s)}"]`)
    // He is through with it, so it stands under the list's last line, not above it (time-for-him.ts).
    await expect(items.filter({ hasText: 'Pump and wheel start together' })).toHaveCount(0)
    const only = '[data-testid="threads-only-view"]'
    await openRest(page, { root: only, list: page.locator(only) })
    // There it is a line of its own, by its Request's title; opened, that is named as on its card.
    await items.getByTestId('thread-time-line').filter({ hasText: 'Pump and wheel start together' }).click()
    await expect(items.locator('.org-request-head', { hasText: 'Request 1 Pump and wheel start together' })).toBeVisible({ timeout: 15_000 })
    await still(page, '4-time', s)
  })
}
