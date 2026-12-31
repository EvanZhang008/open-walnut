/**
 * The row under his pointer stays put when a tall card above it goes in one commit
 * (web/src/components/org/useThreadsHold.ts somethingUnder, web/src/hooks/useScrollAnchor.ts keep;
 * the ackhold4 review, item 3, 2026-12-05). The keeper makes room at the top of a list shorter than
 * its box only while something of a row is under the pointer; read against the layout after the
 * commit, a pointer low on the last, short card rests past every row once the card above has gone
 * (the rows are drawn 200+ px higher until the keeper puts them back), and the row would slide up
 * from under it.
 *
 * A lead's Threads on the Org page, the close motion off (a leave is one commit): a tall answered
 * card, a short one under it, less scrolled above the short one than the tall one takes. The
 * pointer rests near the short card's bottom; the tall card is acknowledged by the server (not by
 * a press on the page). The short card's top is read in every frame from before the write until
 * the list rests, at 1440 and 800 wide: it moves 0 px. Invented garden data, written into the node's file before its first read.
 */
import fs from 'node:fs'
import { expect, test, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { pinPageFlags } from './page-flags'
import { removeTask, send } from './thread-reply-card-helpers'
import { framesDrawn } from './thread-close-motion-helpers'
import { settled, startSampling, stopSampling } from './threads-hold-page'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
// His Threads flags as on production, the close motion off.
const FLAGS = ['threads_reply_is_card', 'threads_reply_tag', 'threads_one_matter', 'brief_off', 'threads_one_card', 'threads_fold_by_state', 'threads_leave_at_once']
const RAIL = '[data-testid="org-rail"]'
const BOX = `${RAIL} .org-rail-body:has(> .org-threads)`
const cardSel = (id: string) => `${RAIL} [data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`
// `wheel`: his wheel is his last act, no move of the pointer after it (2026-12-30: the card slid 594 px).
const CASES = [{ width: 1440, last: 'move' }, { width: 800, last: 'move' }, { width: 1440, last: 'wheel' }] as const
const nodes = new Map<(typeof CASES)[number], { project: string; lead: string; tall: string; short: string }>()
const made: string[] = []

test.describe.configure({ mode: 'default' })
test.setTimeout(240_000)

test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  const { walnutHome } = await discoverBrowserFixture(TEST_PORT)
  const now = Date.now()
  const at = (minAgo: number) => new Date(now - minAgo * 60_000).toISOString()
  const card = (id: string, title: string, minAgo: number, text: string, answer: string) => ({
    id, title, titled: true, state: 'answered', createdAt: at(minAgo + 30), updatedAt: at(minAgo),
    messages: [{ id: `${id.replace('th-', 'tm-')}`, at: at(minAgo + 10), text, via: 'chat', answer: { text: answer, at: at(minAgo + 8) }, readsNothing: true }],
  })
  const tallAnswer = Array.from({ length: 5 }, (_, i) => `Bed ${i + 1}: the soil is moist, the seedlings are up and the netting holds against the birds after the storm.`).join('\n')
  for (const [i, c] of CASES.entries()) {
    const project = `Pointer low ${i} ${STAMP}`
    made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Beds ${i} ${STAMP}`, project, source: 'local' })).task.id)
    const lead = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: project })).task.id
    made.push(lead)
    const tall = `th-0000000${i}c100`
    const short = `th-0000000${i}c200`
    const threads = [
      card(tall, `Every bed after the storm ${STAMP}`, 2, 'How are the beds after the storm?', tallAnswer),
      card(short, `Shed key ${STAMP}`, 3, 'Where is the shed key?', 'On the hook by the door.'),
    ]
    fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
    fs.writeFileSync(`${walnutHome}/org/threads/${lead}.json`, JSON.stringify({ version: 1, taskId: lead, threads }))
    nodes.set(c, { project, lead, tall, short })
  }
})

test.afterAll(async ({ request }) => {
  for (const id of made) await removeTask(request, id)
})

async function openRail(page: Page, project: string, width: number): Promise<void> {
  // At 800 wide the rail stands over the detail: taller, so the short card shows under the tall one.
  await page.setViewportSize({ width, height: width < 1000 ? 1300 : 900 })
  await isolateUiPrefs(page)
  await page.addInitScript(() => { try { localStorage.setItem('walnut.motion', 'full') } catch { /* storage blocked */ } })
  await pinPageFlags(page, FLAGS)
  await loadHome(page)
  await page.getByTestId('sidebar-org').click()
  await expect(page.getByTestId('org-page')).toBeVisible()
  const key = `project:${project.trim().toLowerCase()}`
  await page.locator(`[data-testid="org-channel"][data-key="${key}"]`).click()
  const detail = page.getByTestId('org-detail')
  await expect(detail).toHaveAttribute('data-key', key)
  if ((await detail.getByTestId('org-top').getAttribute('data-view')) !== 'threads') await detail.getByTestId('org-top-threads').click()
  await expect(page.locator(RAIL).getByTestId('org-thread-groups')).toBeVisible({ timeout: 30_000 })
}

/** A card shown whole (a quiet card starts folded by its word: threads_fold_by_state). */
async function shown(page: Page, id: string): Promise<void> {
  const card = page.locator(cardSel(id))
  if (!(await card.count())) {
    for (const fold of await page.locator(`${RAIL} [data-testid="org-thread-group-head"][aria-expanded="false"]`).all()) {
      await fold.click()
      if (await card.count()) break
    }
  }
  await expect(card).toBeVisible({ timeout: 30_000 })
  if (await card.getByTestId('org-thread-folded').count()) await card.getByTestId('org-thread-show').click()
  await expect(card.getByTestId('org-thread-folded')).toHaveCount(0)
}

for (const c of CASES) {
  const { width, last } = c
  test(`${width} wide, last a ${last}: the pointer low on the last, short card; a tall card above it goes in one commit; the card under the pointer moves 0 px`, async ({ page, request }) => {
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    const n = nodes.get(c)!
    await openRail(page, n.project, width)
    await shown(page, n.tall)
    await shown(page, n.short)
    const tall = page.locator(cardSel(n.tall))
    const short = page.locator(cardSel(n.short))
    const tallBox = (await tall.boundingBox())!
    expect(tallBox.height, 'the card above is tall').toBeGreaterThanOrEqual(200)
    expect(tallBox.y, 'the tall card is above the short one').toBeLessThan((await short.boundingBox())!.y)
    // The short card in view, less scrolled above it than the tall card takes: no scroll can hold
    // the short card once the tall one goes, only room at the top.
    // First all of it is drawn: a row drawn late moves the card from under the place measured for the pointer.
    await settled(page, BOX)
    await short.evaluate((el) => el.scrollIntoView({ block: 'nearest' }))
    await framesDrawn(page, 2)
    const fit = await page.evaluate((b) => { const el = document.querySelector<HTMLElement>(b)!; return { scrollTop: el.scrollTop, scroll: el.scrollHeight, client: el.clientHeight } }, BOX)
    console.log(`pointer low ${width} ${last} before`, JSON.stringify({ ...fit, tall: tallBox.height }))
    expect(fit.scrollTop, 'less scrolled above than the tall card takes').toBeLessThan(tallBox.height - 20)
    // The pointer rests low on the short card, as on a line he reads (his last move).
    const s = (await short.boundingBox())!
    await page.mouse.move(s.x + s.width / 2, s.y + s.height - 6, { steps: 6 })
    if (last === 'wheel') await page.mouse.wheel(0, 2)
    await framesDrawn(page, 20)
    const y0 = (await short.boundingBox())!.y
    await startSampling(page, BOX, cardSel(n.short))
    // The server takes the tall card away (his Acknowledge from another surface): one commit here.
    const res = await request.patch(`/api/v1/tasks/${n.lead}/threads/${n.tall}`, { data: { close: 'acked' } })
    expect(res.ok(), await res.text()).toBe(true)
    await expect(tall).toHaveCount(0, { timeout: 15_000 })
    await settled(page, BOX)
    await framesDrawn(page, 30)
    const ys = await stopSampling(page)
    const moved = ys.map((y) => Math.round((y - y0) * 10) / 10)
    const worst = moved.reduce((m, d) => (Math.abs(d) > Math.abs(m) ? d : m), 0)
    console.log(`pointer low ${width} ${last}`, JSON.stringify({ frames: ys.length, worst, moves: [...new Set(moved)].slice(0, 20) }))
    expect(ys.length, 'frames read').toBeGreaterThan(10)
    expect(ys.every((y) => Number.isFinite(y)), 'the short card stands in every frame').toBe(true)
    expect(Math.abs(worst), `the card under the pointer moved ${worst} px`).toBeLessThan(1)
    expect(Math.abs((await short.boundingBox())!.y - y0), 'where it rests').toBeLessThan(1)
    expect(errors).toEqual([])
  })
}
