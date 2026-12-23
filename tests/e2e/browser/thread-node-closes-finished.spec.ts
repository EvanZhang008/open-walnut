/**
 * A node closes its own finished thread without his click (experiment threads_node_closes_finished,
 * src/core/org/thread-node-close.ts), on a lead's Threads.
 *
 * The lead keeps three cards: one answered (a result in For your information), one waiting on his
 * decision (Needs you), and one whose newest question of his has no answer yet.
 *  1. The lead closes the answered one with its reason, through its own session: with no click of
 *     his, the card leaves For your information and shows in Done, its closed line saying why, with
 *     no Acknowledge.
 *  2. The lead's close of the decision card and of the card with his open question are refused, and
 *     both stay where they were.
 *  3. With the Done group not drawn (threads_done_group off on the page), a card the lead closes
 *     leaves For your information for Closed with its reason, never back in the list it left.
 *  4. With threads_ack_stays on (production's switches), five closes 2 s apart: each card stays greyed
 *     in its place saying who closed it, why and where it went, with Reopen, and no other card moves;
 *     at the stay's end (the list's one timer) they leave one "5 moved to Done" line with its Show.
 *  5. Reopen on such a greyed card brings it back open where it stood.
 *  6. Three such closes leave three "Moved to Done" lines.
 *  7. With threads_ack_stays off, five closes back to back leave their lines at once, folded to one.
 * The page's reads are never held back. Pictured at 1280x800. This file makes its own project and
 * tasks and puts its switches back.
 */
import fs from 'node:fs'
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import { FOR_INFO_LABEL } from '../../../src/core/org/thread-group-label'
import { RING_AFTER_GONE } from '../../../web/src/components/org/stay-words'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { pinPageFlags } from './page-flags'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Herb beds ${STAMP}`
const SHOTS = process.env.NODE_CLOSES_SHOTS ?? `${process.env.WALNUT_TASK_DIR ?? 'test-results'}/node-closes`
const FLAGS = { brief_off: true, threads_one_card: true, threads_close_settled: true, threads_done_group: true, threads_node_closes_finished: true }
/** The page's switches: the stays off unless a test turns them on (STAYS), whatever another spec left on the server. */
const PAGE = { ...FLAGS, threads_ack_stays: false }
const STAYS = { ...FLAGS, threads_ack_stays: true, threads_close_motion: true }
const made: string[] = []
const ids = { lead: '', sid: '' }
let release: RestoreServerFlags | null = null

test.describe.configure({ mode: 'serial' })
test.setTimeout(180_000)
test.use({ viewport: { width: 1280, height: 800 } })

const rowKey = (project: string) => `project:${project.trim().toLowerCase()}`
const th = (n: number) => `th-f${String(n).padStart(9, '0')}`
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
const REASON = 'The canes arrived and all six beds are staked.'
/** Answered cards closed in tests 3 (the first) and 4 (the other five, at once). */
const BEDS: ReadonlyArray<readonly [number, string]> = [[4, 'mint bed'], [5, 'sage bed'], [6, 'basil bed'], [7, 'chive bed'], [8, 'dill bed'], [9, 'parsley bed'],
  // Closed with the stays on: 10 to 14 five at a time, 15 reopened, 16 to 18 three at a time.
  [10, 'leek row'], [11, 'onion row'], [12, 'garlic row'], [13, 'carrot row'], [14, 'beet row'], [15, 'pea row'], [16, 'radish row'], [17, 'turnip row'], [18, 'kale row']]

function writeThreads(home: string): void {
  const dir = `${home}/org/threads`
  fs.mkdirSync(dir, { recursive: true })
  const asked = (n: number, k: number, min: number, text: string, answer?: string) => ({
    id: `tm-f000000${n}${k}`, at: ago(min), text, via: 'chat', ...(answer ? { answer: { at: ago(min - 1), text: answer } } : {}),
  })
  fs.writeFileSync(`${dir}/${ids.lead}.json`, JSON.stringify({ version: 1, taskId: ids.lead, threads: [
    { id: th(1), title: 'Stakes for the tall tomatoes', titled: true, state: 'answered', createdAt: ago(40), updatedAt: ago(39), reply: 'Bamboo canes, tied every 30 cm; six bundles ordered.', replyAt: ago(39),
      messages: [asked(1, 1, 40, 'Which stakes hold the tall tomatoes?', 'Bamboo canes, tied every 30 cm; six bundles ordered.')] },
    { id: th(2), title: 'Rosemary: bed or pot', titled: true, state: 'needs', needsAt: ago(29), createdAt: ago(30), updatedAt: ago(29), ask: 'A pot or the bed for the rosemary?',
      reply: 'Pick where the rosemary goes. I recommend a pot: the bed stays wet all winter.', replyAt: ago(29),
      options: [{ id: 'pot', label: 'A pot', recommended: true }, { id: 'bed', label: 'The bed' }],
      messages: [asked(2, 1, 30, 'Where should the rosemary go?')] },
    { id: th(3), title: 'Watering the thyme', titled: true, state: 'answered', createdAt: ago(25), updatedAt: ago(10), reply: 'Water once a week; less in winter.', replyAt: ago(20),
      messages: [asked(3, 1, 25, 'How often should the thyme be watered?', 'Water once a week; less in winter.'), asked(3, 2, 10, 'And how much water each time?')] },
    ...BEDS.map(([n, bed]) => ({ id: th(n), title: `Mulch for the ${bed}`, titled: true, state: 'answered', createdAt: ago(50 + n), updatedAt: ago(45 + n), reply: `The ${bed} is mulched with straw.`, replyAt: ago(45 + n),
      messages: [asked(n, 1, 50 + n, `Should the ${bed} get mulch?`, `The ${bed} is mulched with straw.`)] })),
  ] }))
}

async function ok<T>(res: Awaited<ReturnType<APIRequestContext['get']>>, what: string): Promise<T> {
  expect(res.ok(), `${what}: ${await res.text()}`).toBe(true)
  return (await res.json()) as T
}

async function removeTask(request: APIRequestContext, id: string): Promise<void> {
  for (let i = 0; i < 10; i++) {
    const res = await request.delete(`/api/tasks/${id}?force=true`)
    if (res.ok() || res.status() === 404) return
    await new Promise((r) => setTimeout(r, 500))
  }
}

const group = (page: Page, g: string) => page.locator(`[data-testid="org-thread-group"][data-group="${g}"]`)
const cardOf = (page: Page, n: number) => page.locator(`[data-testid="org-thread"][data-thread-id="${th(n)}"]`)
/** The lead's close, through its own session (the node's thread_update). */
const nodeClose = (request: APIRequestContext, n: number, data: Record<string, unknown>) =>
  request.patch(`/api/v1/tasks/${ids.lead}/threads/${th(n)}`, { data, headers: { 'x-walnut-caller-sid': ids.sid } })

async function openLead(page: Page): Promise<void> {
  await page.getByTestId('sidebar-org').click()
  await expect(page.getByTestId('org-page')).toBeVisible()
  await page.locator(`[data-testid="org-channel"][data-key="${rowKey(PROJECT)}"]`).click()
  const detail = page.getByTestId('org-detail')
  await expect(detail).toHaveAttribute('data-key', rowKey(PROJECT))
  await expect(page.getByTestId('org-thread-groups')).toBeVisible({ timeout: 30_000 })
}

async function shot(page: Page, name: string, at: Locator): Promise<void> {
  fs.mkdirSync(SHOTS, { recursive: true })
  await at.evaluate((e) => e.scrollIntoView({ block: 'start' }))
  await page.waitForTimeout(300)
  await page.screenshot({ path: `${SHOTS}/${name}.png` })
}

test.beforeAll(async ({ request }) => {
  test.setTimeout(150_000)
  for (const title of [`Tomato bed ${STAMP}`, `Herb pots ${STAMP}`]) {
    made.push((await ok<{ task: { id: string } }>(await request.post('/api/tasks', { data: { title, project: PROJECT, source: 'local' } }), 'task')).task.id)
  }
  ids.lead = (await ok<{ task: { id: string } }>(await request.post('/api/v1/org/contact', { data: { to: PROJECT } }), 'lead')).task.id
  made.push(ids.lead)
  const { fixtureRoot, walnutHome } = await discoverBrowserFixture(TEST_PORT)
  await ok(await request.post('/api/sessions/quick-start', { data: { cwd: `${fixtureRoot}/projects/walnut`, message: 'snapshot-clean-turn:Started.', taskId: ids.lead } }), 'session')
  await expect.poll(async () => (ids.sid = (await (await request.get(`/api/tasks/${ids.lead}`)).json()).task?.session_id ?? ''), { timeout: 90_000 }).not.toBe('')
  release = await holdServerFlags(request, walnutHome, FLAGS)
  writeThreads(walnutHome)
})

test.afterAll(async ({ request }) => {
  await release?.(request)
  for (const id of made.reverse()) await removeTask(request, id)
})

test('the lead closes its finished card: it leaves For your information for Done with its reason, no Acknowledge, no click of his', async ({ page, request }) => {
  await pinPageFlags(page, PAGE)
  await isolateUiPrefs(page)
  await loadHome(page)
  await openLead(page)
  const read = group(page, 'read')
  await expect(read.getByTestId('org-thread-group-head')).toContainText(FOR_INFO_LABEL, { timeout: 15_000 })
  await expect(read.locator(`[data-thread-id="${th(1)}"]`)).toHaveCount(1)
  await expect(group(page, 'needs').locator(`[data-thread-id="${th(2)}"]`)).toHaveCount(1)
  await shot(page, '1-before', group(page, 'needs'))

  const closed = await nodeClose(request, 1, { close: 'acked', close_why: REASON })
  expect(closed.status(), await closed.text()).toBe(200)
  // No click of his: the page hears the change and the card moves.
  await expect(read.locator(`[data-thread-id="${th(1)}"]`)).toHaveCount(0, { timeout: 20_000 })
  const done = group(page, 'finished')
  await expect(done.getByTestId('org-thread-group-head')).toContainText('Done')
  if ((await done.getAttribute('data-open')) !== 'true') await done.getByTestId('org-thread-group-head').click()
  const card = done.locator(`[data-testid="org-thread"][data-thread-id="${th(1)}"]`)
  await expect(card).toHaveCount(1)
  await expect(card.getByTestId('org-thread-closed')).toContainText(REASON)
  await expect(card.getByTestId('org-thread-ack')).toHaveCount(0)
  // Nothing of his marked read: the stored answer has no read time.
  const stored = await ok<{ threads: Array<{ id: string; known?: unknown; messages: Array<{ readAt?: string }> }> }>(await request.get(`/api/v1/tasks/${ids.lead}/threads`), 'threads')
  const t1 = stored.threads.find((t) => t.id === th(1))!
  expect(t1.known).toBeUndefined()
  expect(t1.messages.every((m) => m.readAt === undefined)).toBe(true)
  await shot(page, '2-in-done', done)
})

test('a decision card and a card with his open question are refused and stay', async ({ page, request }) => {
  await pinPageFlags(page, PAGE)
  await isolateUiPrefs(page)
  await loadHome(page)
  await openLead(page)
  const needs = await nodeClose(request, 2, { close: 'dropped', close_why: 'No longer needed.' })
  expect(needs.status()).toBe(409)
  expect(await needs.text()).toContain('waits on his decision')
  const open = await nodeClose(request, 3, { close: 'acked', close_why: 'Watering is on the schedule.' })
  expect(open.status()).toBe(409)
  expect(await open.text()).toContain('no answer yet')
  await page.waitForTimeout(1_000)
  await expect(group(page, 'needs').locator(`[data-thread-id="${th(2)}"]`)).toHaveCount(1)
  // His open question keeps it open where its state puts it (a folded group when it waits on the node), never in Done.
  await expect(group(page, 'finished').locator(`[data-thread-id="${th(3)}"]`)).toHaveCount(0)
  const listed = await ok<{ threads: Array<{ id: string; closed?: unknown }> }>(await request.get(`/api/v1/tasks/${ids.lead}/threads`), 'threads')
  expect(listed.threads.find((t) => t.id === th(2))?.closed).toBeUndefined()
  expect(listed.threads.find((t) => t.id === th(3))?.closed).toBeUndefined()
  await shot(page, '3-refused-stay', cardOf(page, 2))
})

test('with the Done group not drawn, the closed card goes to Closed with its reason, never back in For your information', async ({ page, request }) => {
  await pinPageFlags(page, { ...PAGE, threads_done_group: false })
  await isolateUiPrefs(page)
  await loadHome(page)
  await openLead(page)
  const read = group(page, 'read')
  await expect(read.locator(`[data-thread-id="${th(4)}"]`)).toHaveCount(1, { timeout: 15_000 })
  const closed = await nodeClose(request, 4, { close: 'acked', close_why: 'The mint bed is mulched and watered in.' })
  expect(closed.status(), await closed.text()).toBe(200)
  await expect(read.locator(`[data-thread-id="${th(4)}"]`)).toHaveCount(0, { timeout: 20_000 })
  // No Done group is drawn: the card is in Closed (a folded group), its closed line saying why.
  await expect(group(page, 'finished')).toHaveCount(0)
  const shut = group(page, 'done')
  if ((await shut.getAttribute('data-open')) !== 'true') await shut.getByTestId('org-thread-group-head').click()
  const card = shut.locator(`[data-testid="org-thread"][data-thread-id="${th(4)}"]`)
  await expect(card).toHaveCount(1)
  await expect(card.getByTestId('org-thread-closed')).toContainText('The mint bed is mulched and watered in.')
  await expect(card.getByTestId('org-thread-ack')).toHaveCount(0)
  await shot(page, '4-no-done-group-closed', shut)
})

/** Where each card of For your information stands in the list (its top less the list's), by thread id. */
async function tops(page: Page): Promise<Record<string, { top: number; height: number }>> {
  return page.evaluate(() => {
    const root = document.querySelector('[data-testid="org-thread-groups"]')!.getBoundingClientRect().top
    const out: Record<string, { top: number; height: number }> = {}
    for (const el of Array.from(document.querySelectorAll<HTMLElement>('[data-testid="org-thread-group"][data-group="read"] [data-testid="org-thread"]:not([data-copy])'))) {
      const box = el.getBoundingClientRect()
      out[el.dataset.threadId!] = { top: box.top - root, height: box.height }
    }
    return out
  })
}

/** The largest move of a card listed in both, in px. */
const moved = (prior: Record<string, { top: number }>, later: Record<string, { top: number }>, ids: readonly string[]): number =>
  Math.max(0, ...ids.filter((id) => prior[id] && later[id]).map((id) => Math.abs(later[id]!.top - prior[id]!.top)))

/**
 * The list's timer runs out now: the page's clock (Date.now) moves past the latest end its greyed cards
 * carry, and the page hears visibilitychange, as when it is shown again (stay-clock.ts armDeadline).
 */
async function endStay(page: Page): Promise<void> {
  const count = await page.evaluate(() => {
    const ends = Array.from(document.querySelectorAll<HTMLElement>('[data-ack-until]')).map((e) => Number(e.dataset.ackUntil))
    if (!ends.length) return 0
    const w = window as unknown as { __stayReal?: () => number; __stayShift?: number }
    if (!w.__stayReal) { const real = Date.now.bind(Date); w.__stayReal = real; w.__stayShift = 0; Date.now = () => real() + w.__stayShift! }
    w.__stayShift! += Math.max(0, Math.max(...ends) + 50 - Date.now())
    document.dispatchEvent(new Event('visibilitychange'))
    return ends.length
  })
  expect(count).toBeGreaterThan(0)
}

const greyed = (page: Page, n: number) => group(page, 'read').locator(`[data-testid="org-thread"][data-thread-id="${th(n)}"][data-ack-stay]`)

/** The lead closes `n` while the page reads on: the card stays greyed in For your information with its words and Reopen. */
async function closeAndSeeGreyed(page: Page, request: APIRequestContext, n: number, why = `Row ${n} is thinned and weeded.`): Promise<void> {
  const r = await nodeClose(request, n, { close: 'acked', close_why: why })
  expect(r.status(), await r.text()).toBe(200)
  const card = greyed(page, n)
  await expect(card).toHaveCount(1, { timeout: 20_000 })
  const label = card.getByTestId('thread-ack-stay-label')
  await expect(label).toContainText('Closed by ')
  await expect(label).toContainText(why.slice(0, 40))
  await expect(label).toContainText('Moved to Done')
  // Cut at three lines, the whole reason is its hover text.
  expect(await label.getAttribute('title'), 'the label\'s hover text').toMatch(/^Closed by .+: /)
  expect((await label.getAttribute('title'))!.endsWith(`${why} Moved to Done`), 'the whole reason on hover').toBe(true)
  await expect(card.getByTestId('thread-stay-gone-key')).toBeEnabled()
}

test('with the stays on, five closes 2 s apart stay greyed with their reasons, then leave one "5 moved to Done" line', async ({ page, request }) => {
  await pinPageFlags(page, STAYS)
  await isolateUiPrefs(page)
  await loadHome(page)
  await openLead(page)
  const read = group(page, 'read')
  const five = [10, 11, 12, 13, 14]
  for (const n of [...five, 15]) await expect(read.locator(`[data-thread-id="${th(n)}"]`)).toHaveCount(1, { timeout: 15_000 })
  let greyMove = 0
  for (const n of five) {
    const prior = await tops(page)
    await closeAndSeeGreyed(page, request, n)
    const later = await tops(page)
    // Nothing moves as a card greys: not the others, not the card itself.
    greyMove = Math.max(greyMove, moved(prior, later, Object.keys(prior)), Math.abs(later[th(n)]!.height - prior[th(n)]!.height))
    if (n !== five.at(-1)) await page.waitForTimeout(2_000)
  }
  console.log(`[node-closes] largest move as a card greyed: ${greyMove}px`)
  expect(greyMove).toBeLessThan(0.5)
  await expect(read.getByTestId('org-thread-move-note')).toHaveCount(0)
  await expect(read.getByTestId('thread-ack-stay-head')).toContainText('5 closed')
  await expect(read.getByTestId('thread-ack-stay-head')).not.toContainText('acknowledged')
  // No Acknowledge of his greyed any: the ring's hover times them from the first close.
  await expect(read.getByTestId('thread-ack-stay-head')).toHaveAttribute('title', new RegExp(`${RING_AFTER_GONE}$`))
  await shot(page, '10-ring-hover', read.getByTestId('org-thread-group-head'))
  await shot(page, '6-five-greyed', greyed(page, 14))
  const before = await tops(page)
  await endStay(page)
  for (const n of five) await expect(read.locator(`[data-testid="org-thread"][data-thread-id="${th(n)}"]`)).toHaveCount(0, { timeout: 20_000 })
  const notes = read.getByTestId('org-thread-move-note')
  await expect(notes).toHaveCount(1)
  await expect(notes).toHaveAttribute('data-count', '5')
  await expect(notes).toContainText('5 moved to Done')
  const after = await tops(page)
  const rest = Object.keys(after)
  const rowHeight = await notes.evaluate((e) => e.getBoundingClientRect().height)
  const left = five.reduce((h, n) => h + before[th(n)]!.height, 0)
  console.log(`[node-closes] at the stay's end: cards below moved ${moved(before, after, rest)}px (five cards ${left}px, the line ${rowHeight}px)`)
  await shot(page, '7-five-folded', notes)
  await notes.getByTestId('org-thread-move-show').click()
  await expect(group(page, 'finished')).toHaveAttribute('data-open', 'true')
  const card = group(page, 'finished').locator(`[data-testid="org-thread"][data-thread-id="${th(10)}"]`)
  await expect(card).toHaveCount(1)
  await expect(card.getByTestId('org-thread-closed')).toContainText('Row 10 is thinned and weeded.')
})

test('with the stays on, Reopen on a greyed card brings it back open', async ({ page, request }) => {
  await pinPageFlags(page, STAYS)
  await isolateUiPrefs(page)
  await loadHome(page)
  await openLead(page)
  await expect(group(page, 'read').locator(`[data-thread-id="${th(15)}"]`)).toHaveCount(1, { timeout: 15_000 })
  // A reason too long for the label's three lines: it is cut there and read whole on hover.
  await closeAndSeeGreyed(page, request, 15, 'Row 15 is thinned to one seedling every ten centimetres, weeded by hand along both edges, watered in from the rain barrel, mulched with straw against slugs, and netted against the pigeons.')
  await shot(page, '8-greyed-reopen', greyed(page, 15))
  await greyed(page, 15).getByTestId('thread-stay-gone-key').click()
  const card = group(page, 'read').locator(`[data-testid="org-thread"][data-thread-id="${th(15)}"]`)
  await expect(card).toHaveCount(1)
  await expect(card).not.toHaveAttribute('data-ack-stay', '', { timeout: 15_000 })
  await expect(card.getByTestId('thread-ack-stay-label')).toHaveCount(0)
  // The page draws the reopen before the server answers (thread-drawn-now.ts), so the server is read until it took it.
  await expect.poll(async () => {
    const listed = await ok<{ threads: Array<{ id: string; closed?: unknown }> }>(await request.get(`/api/v1/tasks/${ids.lead}/threads`), 'threads')
    return listed.threads.find((t) => t.id === th(15))?.closed
  }, { timeout: 10_000 }).toBeUndefined()
})

test('with the stays on, three closes leave three "Moved to Done" lines', async ({ page, request }) => {
  await pinPageFlags(page, STAYS)
  await isolateUiPrefs(page)
  await loadHome(page)
  await openLead(page)
  const read = group(page, 'read')
  for (const n of [16, 17, 18]) await expect(read.locator(`[data-thread-id="${th(n)}"]`)).toHaveCount(1, { timeout: 15_000 })
  for (const n of [16, 17, 18]) await closeAndSeeGreyed(page, request, n)
  const before = await tops(page)
  await endStay(page)
  for (const n of [16, 17, 18]) await expect(read.locator(`[data-testid="org-thread"][data-thread-id="${th(n)}"]`)).toHaveCount(0, { timeout: 20_000 })
  const notes = read.getByTestId('org-thread-move-note')
  await expect(notes).toHaveCount(3)
  for (let i = 0; i < 3; i++) await expect(notes.nth(i)).toContainText('Moved to Done')
  await expect(read.locator('[data-testid="org-thread-move-note"][data-count]')).toHaveCount(0)
  const after = await tops(page)
  console.log(`[node-closes] three lines at the stay's end: cards moved ${moved(before, after, Object.keys(after))}px`)
  await shot(page, '9-three-lines', notes.first())
})

test('with the stays off, five closes 2 s apart leave their lines at once, folded to one "5 moved to Done"', async ({ page, request }) => {
  await pinPageFlags(page, PAGE)
  await isolateUiPrefs(page)
  await loadHome(page)
  await openLead(page)
  const read = group(page, 'read')
  const five = BEDS.slice(1, 6).map(([n]) => n)
  for (const n of five) await expect(read.locator(`[data-thread-id="${th(n)}"]`)).toHaveCount(1, { timeout: 15_000 })
  // The page reads on as each close comes, 2 s apart as in the test above, so each comes in a read of
  // its own: the lines fold by what stands, not by the read that brought them.
  for (const n of five) {
    const r = await nodeClose(request, n, { close: 'acked', close_why: `Bed ${n} is mulched.` })
    expect(r.status(), await r.text()).toBe(200)
    await expect(read.locator(`[data-thread-id="${th(n)}"]`)).toHaveCount(0, { timeout: 20_000 })
    if (n !== five.at(-1)) await page.waitForTimeout(2_000)
  }
  const notes = read.getByTestId('org-thread-move-note')
  await expect(notes).toHaveCount(1)
  await expect(notes).toHaveAttribute('data-count', '5')
  await expect(notes).toContainText('5 moved to Done')
  await shot(page, '5-folded-moves', read)
  await notes.getByTestId('org-thread-move-show').click()
  await expect(group(page, 'finished')).toHaveAttribute('data-open', 'true')
  await expect(group(page, 'finished').locator(`[data-testid="org-thread"][data-thread-id="${th(five[0]!)}"]`)).toHaveCount(1)
})
