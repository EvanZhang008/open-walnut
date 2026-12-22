/**
 * One card alone in a Threads list that cannot scroll, with "Clear all" on (experiment
 * threads_ack_clear), as a QA walk of the deployed build measured it on 2026-12-16 (Chromium
 * 1440 x 900): the walk saw the card's top go from 145 to 189 px, the Undo under his pointer with it,
 * 1.5 to 3 s after his Acknowledge. Here his write is answered 2 s late, and the card and its Undo are
 * read every frame from the press until 4.5 s after the answer, and stand still; the card greyed
 * offers its own Clear all, and the list's bar row offers none (Clear all lives on the greyed cards).
 * Invented garden data. Condition waits only, but for the 4.5 s the place is read. Never production.
 */
import fs from 'node:fs'
import { expect, test, type Route } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask, send } from './thread-reply-card-helpers'
import { PROD, cardSel, openCard, openLead, preparePage, type View } from './thread-leave-stay-helpers'
import { acknowledge, cardClear, hx, noBarClear, placeAfter, plainOf, rail, scroller, shotOf, threadsOf } from './thread-clear-all-top-helpers'
import { SWEEP_ID } from '../../../src/core/org/thread-sweep'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT_ONE = `Garden gate ${STAMP}`
const OUT = process.env.CLEAR_OUT ?? 'test-results/thread-clear-all-top'
const V: View = { width: 1440, height: 900, theme: 'light' }
const ON = [...PROD, 'threads_ack_clear']
const SERVER_ON = { threads_reply_is_card: true, threads_reply_tag: true, threads_one_matter: true, threads_pop_up: true, [SWEEP_ID]: true, threads_one_card: true, threads_ack_stays: true }

/** A lead with one card. */
const ONE = `th-${hx(0xc7a1)}`

const made: string[] = []
let home = ''
let releaseServer: RestoreServerFlags | undefined
const plain = plainOf(STAMP)
const fileOf = (task: string) => `${home}/org/threads/${task}.json`

test.describe.configure({ mode: 'serial' })
test.setTimeout(400_000)
test.use({ viewport: { width: V.width, height: V.height } })

test.beforeAll(async ({ request }) => {
  test.setTimeout(400_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  home = (await discoverBrowserFixture(TEST_PORT)).walnutHome
  fs.mkdirSync(`${home}/org/threads`, { recursive: true })
  releaseServer = await holdServerFlags(request, home, SERVER_ON)
  const seed = async (project: string, work: string, threads: unknown[], last: string): Promise<string> => {
    made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `${work} ${STAMP}`, project, source: 'local' })).task.id)
    const task = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: project })).task.id
    made.push(task)
    // Seeded once, before the server first reads the node.
    fs.writeFileSync(fileOf(task), JSON.stringify({ version: 1, taskId: task, threads }))
    await expect.poll(async () => (await threadsOf(request, task)).some((t) => t.id === last), { timeout: 30_000 }).toBe(true)
    return task
  }
  await seed(PROJECT_ONE, 'Oil the gate', [plain(ONE, 'The gate', 9, 'Yes: the gate is oiled and swings shut.')], ONE)
  fs.mkdirSync(OUT, { recursive: true })
})

test.afterAll(async ({ request }) => {
  await releaseServer?.(request)
  for (const id of made) await removeTask(request, id)
})

test('one card alone in a list that cannot scroll: the card and the Undo under his pointer stand still for 4.5 s after his Acknowledge', async ({ page }) => {
  await preparePage(page, V, ON, [SWEEP_ID])
  await openLead(page, PROJECT_ONE, ONE)
  expect(await scroller(page).evaluate((el) => el.scrollHeight - el.clientHeight), 'the list does not scroll').toBeLessThanOrEqual(0)
  await openCard(page, ONE)
  // His write answered 2 s late, as on the walk's busy host: a box greys at the press, the card greys whole only
  // at the answer, which redraws what is under his still pointer (the moment the old row's hold let go).
  await page.route(new RegExp(ONE), async (route: Route) => { if (route.request().method() === 'PATCH') await new Promise((r) => setTimeout(r, 2_000)); await route.continue() })
  // When his write was answered and the card greyed, from the press (the test's own clock: about, not to the frame).
  let answered = 0
  const came = await placeAfter(page, { card: cardSel(ONE), undo: `${cardSel(ONE)} [data-testid="thread-ack-stay-undo"]` }, async () => { const from = Date.now(); await acknowledge(page, ONE); answered = Date.now() - from })
  // The greyed card offers its own Clear all; the bar row offers none.
  await expect(cardClear(page, ONE)).toBeVisible({ timeout: 30_000 })
  await noBarClear(page)
  console.log(`clear-all-top-keys: one card, 4.5 s from the press: its top stood at ${came.of.card!.top} and moved at most ${came.of.card!.moved} px (first at ${came.of.card!.at ?? 'no'} ms); its Undo at ${came.of.undo!.top}, at most ${came.of.undo!.moved} px (first at ${came.of.undo!.at ?? 'no'} ms); his write answered and the card greyed about ${answered} ms after it; the list's scroll (ms: px): ${came.scroll}`)
  expect(came.of.card!.moved, 'the card keeps its place after his Acknowledge (px, every frame for 4.5 s)').toBeLessThanOrEqual(2)
  expect(came.of.undo!.top, 'the Undo was drawn').not.toBeNull()
  expect(came.of.undo!.moved, 'the Undo under his pointer keeps its place (px, every frame for 4.5 s)').toBeLessThanOrEqual(2)
  await shotOf(page, rail(page), `${OUT}/one-card-after-acknowledge.png`)
})
