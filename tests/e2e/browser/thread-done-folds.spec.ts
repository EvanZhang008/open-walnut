/**
 * What he is done with does not stay open (web/src/components/org/drawn-open.ts; 2026-12-28, the user, of grey Requests that stood open:
 * "why does it not hide? I press Clear all, it does not clear", "even if I opened it, it must collapse by itself, and there is a
 * button to collapse it"). Both looks of the card, at 1568 and 390 px, made-up garden threads:
 *  1. Clear all folds every one: opened by hand, by Expand all, handled just now.
 *  2. Handled in front of him, one only greys; once its card is out of his sight it is a line, and what he reads then stands still.
 *  3. Words he did not send keep the box they are in open, and that alone.
 *  4. A reload draws none open.
 */
import fs from 'node:fs'
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { holdServerFlags } from './server-flags'
import { framesDrawn } from './thread-close-motion-helpers'
import { moved } from './thread-light-helpers'
import { cardSel, openLead, preparePage } from './thread-leave-stay-helpers'
import { setScroll, shot } from './thread-look-helpers'
import { removeTask, send } from './thread-reply-card-helpers'
import { ago, cardBase, holdSweepMoment, threadsOf } from './thread-sweep-helpers'
import { TIME_FLAGS, TIME_SERVER_ON, at } from './thread-time-helpers'

const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const FLAGS = [...new Set([...TIME_FLAGS, 'threads_sweep', 'threads_organize', 'threads_request_response', 'threads_conversation_status', 'threads_ack_stays', 'threads_ack_clear', 'threads_fold_by_state', 'threads_box_input'])].filter((x) => x !== 'threads_light_card')
const RUNS = [[1568, false], [390, false], [1568, true], [390, true]] as const
const ID = (run: number, card: number) => `th-0fb${run}${card}0000000`
const project = (run: number) => `Done plan ${run} ${STAMP}`, lead: string[] = []
const made: string[] = [], undo: Array<(request: APIRequestContext) => Promise<unknown>> = []
test.setTimeout(180_000)

/** Request `n` of card `card`: his message with one answer, handled or not. */
const asked = (run: number, card: number, n: number, min: number, done: boolean) => {
  const code = `${run}${card}`, text = `Job ${n} is done. ${'The tools are back in the shed, and the path is swept. '.repeat(6)}`
  return { id: `tm-0fb${code}00000${n.toString(16)}0`, at: ago(min), text: `Please do job ${n}.`, asks: `Job ${n} of card ${card}`, via: 'chat', readsNothing: true, req: n, round: 'A', ...(done ? { readAt: ago(min - 2) } : {}),
    replies: [{ id: `rp-0fb${code}00000${n.toString(16)}`, name: 'A1', at: ago(min - 1), filedAt: ago(min - 1), kind: 'answer', from: 'answer', placed: true, text, ...(done ? { acted: { how: 'ack', at: ago(min - 2) } } : {}) }], answer: { text, at: ago(min - 1) } }
}
/** Card 0: three handled Requests, two to read. The rest are what he scrolls to. */
const cards = (run: number) => Array.from({ length: 6 }, (_, c) => ({ ...cardBase(STAMP, ID(run, c), c ? `Path ${c}` : 'Garden jobs', 'answered', 20 + c * 10), messages: Array.from({ length: c ? 3 : 5 }, (_x, i) => asked(run, c, i + 1, 60 + c * 10 - i * 3, !c && i < 3)) }))

test.beforeAll(async ({ request }) => {
  test.setTimeout(240_000)
  const port = Number(process.env.PW_TEST_PORT ?? 3457)
  if (port === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  const { walnutHome: home } = await discoverBrowserFixture(port)
  undo.push(await holdServerFlags(request, home, { ...TIME_SERVER_ON, threads_request_response: true, threads_reply_is_card: true, threads_sweep: true }), await holdSweepMoment(request, home))
  fs.mkdirSync(`${home}/org/threads`, { recursive: true })
  for (const run of RUNS.keys()) {
    made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Done ${run} ${STAMP}`, project: project(run), source: 'local' })).task.id)
    lead[run] = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: project(run) })).task.id
    made.push(lead[run]!)
    fs.writeFileSync(`${home}/org/threads/${lead[run]}.json`, JSON.stringify({ version: 1, taskId: lead[run], threads: cards(run) }))
    await expect.poll(async () => (await threadsOf(request, lead[run]!)).length, { timeout: 30_000 }).toBeGreaterThanOrEqual(6)
  }
})
test.afterAll(async ({ request }) => { for (const id of made) await removeTask(request, id); for (const f of undo) await f(request) })

const card = (page: Page, run: number, c = 0) => page.locator(cardSel(ID(run, c)))
/** The words of a handled job of the first card that stand on the page. */
const jobs = (page: Page, run: number) => card(page, run).locator('[data-testid="org-thread-entry"]').evaluateAll((all) => all.flatMap((x) => /Job (\d) is done/.exec(x.textContent ?? '')?.[1] ?? []))
/** The one key of what is handled: the line of the card, or the lighter card's foot. */
const line = (page: Page, run: number, light: boolean) => card(page, run).getByTestId(light ? 'org-thread-handled' : 'org-request-read').first()
const expandAll = async (page: Page, run: number, light: boolean) => {
  if (light) await line(page, run, light).click()
  await card(page, run).getByTestId('org-request-all').click()
}
async function clearAll(page: Page, light: boolean, narrow: boolean): Promise<void> {
  if (light && !narrow) { await at(page, 'thread-light-clear').click(); return }
  const inBar = at(page, 'thread-light-clear')
  if (light && await inBar.isVisible()) { await inBar.click(); return }
  await at(page, 'thread-organize-key').click()
  await page.getByTestId('thread-organize-clear-all').click()
  await page.keyboard.press('Escape')
}

for (const [run, [w, light]] of RUNS.entries()) {
  const narrow = w < 500, look = `${w}${light ? ' lighter' : ''}`
  test(`${look}: what he is done with folds at Clear all, out of his sight and after a reload, and closes by a key that says so`, async ({ page }) => {
    const flags = [...FLAGS, ...(light ? ['threads_light_card'] : [])]
    await preparePage(page, narrow ? { width: 1256, height: 775, theme: 'light' } : { width: w, height: 900, theme: 'light' }, flags)
    await openLead(page, project(run), ID(run, 0))
    if (narrow) await page.setViewportSize({ width: w, height: 844 }); else await page.getByTestId('org-rail-fullscreen').click()
    await framesDrawn(page, 10)
    const UNREAD = ['4', '5']
    expect(await jobs(page, run), 'as it is opened').toEqual(UNREAD)

    // 1. Opened by hand it says how it closes, and closes.
    await line(page, run, light).click()
    await expect(line(page, run, light)).toContainText('Collapse')
    await shot(page, card(page, run), `done-folds-${look.replace(' ', '-')}-open`)
    await line(page, run, light).click()
    expect(await jobs(page, run)).toEqual(UNREAD)

    // Expand all, then Clear all.
    await expandAll(page, run, light)
    expect((await jobs(page, run)).sort()).toEqual(['1', '2', '3', '4', '5'])
    await clearAll(page, light, narrow)
    await expect.poll(() => jobs(page, run), { message: 'Clear all folds every one he is done with' }).toEqual(UNREAD)
    await expect(card(page, run).locator('[data-done-open]')).toHaveCount(0)

    // 2. Handled in front of him it greys where it stands.
    const fourth = card(page, run).getByTestId('org-thread-entry').filter({ hasText: 'Job 4 is done' }), ack = fourth.getByRole('button', { name: 'Acknowledge', exact: true })
    await ack.scrollIntoViewIfNeeded()
    expect(await moved(page, [fourth], async () => { await ack.click(); await expect(fourth).toContainText('Acknowledged') }), 'his press moves nothing').toEqual([0])
    expect(await jobs(page, run)).toEqual(UNREAD)
    await expandAll(page, run, light)
    // Out of his sight: lines, and the card he reads by then stands still.
    const next = card(page, run, 2)
    await next.evaluate((el) => el.scrollIntoView({ block: 'start' }))
    const top = () => next.evaluate((el) => el.getBoundingClientRect().top), stood = await top()
    await expect.poll(() => jobs(page, run), { message: 'out of his sight' }).toEqual(['5'])
    await framesDrawn(page, 20)
    expect(Math.abs(await top() - stood), 'what he reads').toBeLessThanOrEqual(1)

    // 3. Words he did not send: that box alone.
    await setScroll(page, 0)
    await framesDrawn(page, 10)
    await expandAll(page, run, light)
    const second = card(page, run).getByTestId('org-thread-entry').filter({ hasText: 'Job 2 is done' })
    await second.getByRole('button', { name: /^Reply/ }).first().click()
    await page.keyboard.type('And the gate?')
    await clearAll(page, light, narrow)
    await expect.poll(async () => (await jobs(page, run)).sort(), { message: 'the box his words are in' }).toEqual(['2', '5'])
    await expect(second.locator('textarea')).toHaveValue('And the gate?')
    await shot(page, card(page, run), `done-folds-${look.replace(' ', '-')}-words`)
    await second.locator('textarea').fill('')

    // 4. A reload.
    await expandAll(page, run, light)
    await page.reload()
    await expect(card(page, run)).toBeVisible({ timeout: 60_000 })
    await framesDrawn(page, 10)
    expect(await jobs(page, run), 'after a reload').toEqual(['5'])
  })
}
