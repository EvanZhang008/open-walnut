/**
 * "Still needs him" is ONE number on a node's Threads (web/src/components/org/thread-needs-him.ts; a
 * first-use walk, 2026-12-23: the tab read "Threads 20", the filter "All 21" and the bar "15 to
 * acknowledge" on one screen, and after ten cards were read 10, 20 and 5).
 *
 * A lead with four results and a decision of its own, and three decisions of two tasks below it:
 * eight cards need him. On its Threads on the Org page:
 *  - the Threads tab, the header's "N threads", All in the list of places (the Filter key,
 *    ThreadPlaces.tsx), the head of Needs you and the bar's key ("8 need you") all say 8, and the places
 *    under All add up to it;
 *  - he acknowledges two results: the cards stay, greyed, and every one of those places says 6;
 *  - with one task below chosen there, the bar and the head say that place's number, the bar how many of the whole, and the tab keeps
 *    the whole.
 * Read at 1440 and at 390 wide; a picture of each, before and after, goes to ONE_OUT.
 * Invented garden data. Condition waits only. Never production.
 */
import fs from 'node:fs'
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask, send } from './thread-reply-card-helpers'
import { framesDrawn } from './thread-close-motion-helpers'
import { PROD, openLead, preparePage, type View } from './thread-leave-stay-helpers'
import { asked, card, cardBase, greyed, holdSweepMoment, key, rail, railShot, threadsOf } from './thread-sweep-helpers'
import { OWN_PLACE, closePlaces, openPlaces, placeNumbers, placeRow, showPlace, taskPlace } from './thread-places-helpers'
import { SWEEP_ID } from '../../../src/core/org/thread-sweep'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const OUT = process.env.ONE_OUT ?? 'test-results/threads-one-number'
const V: View = { width: 1440, height: 900, theme: 'light' }
const ON = [...PROD, SWEEP_ID]
const SERVER_ON = { threads_reply_is_card: true, threads_reply_tag: true, threads_one_matter: true, threads_pop_up: true, [SWEEP_ID]: true }
const hx = (n: number) => n.toString(16).padStart(12, '0')

const PROJECT = `Garden plots ${STAMP}`
const OWN = { results: [1, 2, 3, 4].map((n) => `th-${hx(0xe1a0 + n)}`), need: `th-${hx(0xe1d1)}` }
const SOIL = [1, 2].map((n) => `th-${hx(0xe2d0 + n)}`)
const SEEDS = [`th-${hx(0xe3d1)}`]
const ROWS = ['Bean row', 'Pea row', 'Chard row', 'Kale row']
const PICK = [
  { id: 'o-now', label: 'Now, before the frost', detail: 'The ground is still soft', recommended: true },
  { id: 'o-spring', label: 'In spring', detail: 'After the last frost' },
]

const made: string[] = []
const ids = { lead: '', soil: '', seeds: '' }
let home = ''
let releaseServer: RestoreServerFlags | undefined
let releaseMoment: ((later: APIRequestContext) => Promise<void>) | undefined

test.describe.configure({ mode: 'serial' })
test.setTimeout(300_000)
test.use({ viewport: { width: V.width, height: V.height } })

const base = (id: string, title: string, state: string, minAgo: number) => cardBase(STAMP, id, title, state, minAgo)
/** A result with one answer he has not read. */
const result = (id: string, title: string, minAgo: number) => ({ ...base(id, title, 'answered', minAgo), messages: [
  asked(`tm-${id.slice(3)}`, minAgo + 3, 'Is the row sown?', { text: `Yes: the ${title.toLowerCase()} is sown and netted.`, minAgo }),
] })
/** A card that waits on his decision, nothing on it to acknowledge. */
const decision = (id: string, title: string, minAgo: number) => ({ ...base(id, title, 'needs', minAgo), reply: `${title}: dig it now or in spring?`, replyAt: new Date(Date.now() - (minAgo + 2) * 60_000).toISOString(), options: PICK, messages: [
  asked(`tm-${id.slice(3)}`, minAgo + 6, `Plan the ${title.toLowerCase()}.`),
] })
const fileOf = (task: string) => `${home}/org/threads/${task}.json`

test.beforeAll(async ({ request }) => {
  test.setTimeout(400_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  home = (await discoverBrowserFixture(TEST_PORT)).walnutHome
  releaseServer = await holdServerFlags(request, home, SERVER_ON)
  releaseMoment = await holdSweepMoment(request, home)
  fs.mkdirSync(`${home}/org/threads`, { recursive: true })
  const task = async (title: string) => { const id = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { source: 'local', title, project: PROJECT })).task.id; made.push(id); return id }
  ids.soil = await task(`Soil beds ${STAMP}`)
  ids.seeds = await task(`Seed order ${STAMP}`)
  for (const id of [ids.soil, ids.seeds]) await send(request, 'patch', `/api/tasks/${id}`, { threads_on: true })
  ids.lead = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(ids.lead)
  // Every card is seeded once, before the server first reads its node: a file is never rewritten under it.
  fs.writeFileSync(fileOf(ids.soil), JSON.stringify({ version: 1, taskId: ids.soil, threads: SOIL.map((id, i) => decision(id, i ? 'Compost bay' : 'Raised bed', 34 - i)) }))
  fs.writeFileSync(fileOf(ids.seeds), JSON.stringify({ version: 1, taskId: ids.seeds, threads: [decision(SEEDS[0]!, 'Seed potatoes', 32)] }))
  fs.writeFileSync(fileOf(ids.lead), JSON.stringify({ version: 1, taskId: ids.lead, threads: [
    decision(OWN.need, 'Herb border', 30),
    ...OWN.results.map((id, i) => result(id, ROWS[i]!, 20 - i)),
  ] }))
  await expect.poll(async () => (await threadsOf(request, ids.lead)).map((t) => t.id).filter((id) => [...OWN.results, OWN.need, ...SOIL, ...SEEDS].includes(id)).length, { timeout: 60_000 }).toBe(8)
  fs.mkdirSync(OUT, { recursive: true })
})

test.afterAll(async ({ request }) => {
  await releaseMoment?.(request)
  await releaseServer?.(request)
  for (const id of made) await removeTask(request, id)
})

const num = (s: string | null | undefined) => Number(/\d+/.exec(s ?? '')?.[0] ?? 0)
const head = (p: Page, group: string) => rail(p).locator(`[data-testid="org-thread-group"][data-group="${group}"] [data-testid="org-thread-group-count"]`)
const text = async (p: Page, l: ReturnType<Page['locator']>) => ((await l.count()) ? await l.first().textContent() : null)

/** Every place of the page that says how many cards still need him, as he reads them now. */
async function said(p: Page, list: Locator) {
  const inPlaces = await placeNumbers(list)
  const tab = rail(p).getByTestId('org-top-threads')
  return {
    // The tab draws no number at zero; the header's pill is on wide windows only.
    tab: (await tab.count()) ? num(await text(p, tab.locator('.org-top-count'))) : null,
    pill: (await p.getByTestId('org-pill-threads').count()) ? Number(await p.getByTestId('org-pill-threads').first().getAttribute('data-threads')) : null,
    all: inPlaces.all,
    parts: inPlaces.rows.reduce((n, c) => n + c, 0),
    heads: num(await text(p, head(p, 'needs'))),
    bar: num(await text(p, key(p))),
  }
}

/** Every place says `n`, and the rows under All add up to it. */
async function allSay(p: Page, n: number, label: string): Promise<void> {
  const list = await openPlaces(rail(p))
  await expect.poll(async () => { const at = await said(p, list); return [at.tab ?? n, at.pill ?? n, at.all, at.parts, at.heads, at.bar] }, { timeout: 30_000, message: label }).toEqual([n, n, n, n, n, n])
  await closePlaces(p)
}

/** The list at its top, so a picture shows the bar. */
async function toTop(p: Page): Promise<void> {
  await rail(p).locator('.org-rail-body').evaluate((el) => { el.scrollTop = 0 })
  await framesDrawn(p, 6)
}
/** What each place says needs him. */
async function placesSay(p: Page, want: Record<string, string>): Promise<void> {
  const list = await openPlaces(rail(p))
  for (const [place, n] of Object.entries(want)) await expect((await placeRow(list, place)).locator('.thread-place-count'), place).toHaveText(n)
  await closePlaces(p)
}

async function acknowledge(p: Page, id: string): Promise<void> {
  const c = card(p, id)
  await c.scrollIntoViewIfNeeded()
  await c.locator('[data-testid="org-thread-entry-ack"], [data-testid="org-thread-ack"], [data-testid="org-thread-ack-all"]').first().click()
  await greyed(c)
}

test('the tab, the header, the places, the group heads and the bar say one number, before and after cards are acknowledged', async ({ page: p }) => {
  await preparePage(p, V, ON)
  await openLead(p, PROJECT, OWN.results[0]!)
  await expect(rail(p).getByTestId('thread-sweep')).toBeVisible({ timeout: 30_000 })
  await expect(rail(p).getByTestId('thread-places-key')).toBeVisible({ timeout: 30_000 })

  // Eight cards need him: four results, his own decision, three decisions from the tasks below.
  await allSay(p, 8, 'before any card is acknowledged')
  await expect(rail(p).getByTestId('org-top-threads').locator('.org-top-count'), 'the tab is drawn at 1440').toHaveText(/8/)
  await expect(p.getByTestId('org-pill-threads').first(), 'the header pill is drawn at 1440').toHaveAttribute('data-threads', '8')
  await expect(key(p)).toHaveText('8 need you')
  await placesSay(p, { [OWN_PLACE]: '5', [taskPlace(ids.soil)]: '2', [taskPlace(ids.seeds)]: '1' })
  await toTop(p)
  await railShot(p, OUT, 'before-1440')

  // Two results acknowledged: the cards stay, greyed, and every place falls by two.
  await acknowledge(p, OWN.results[0]!)
  await acknowledge(p, OWN.results[1]!)
  await allSay(p, 6, 'after two cards were acknowledged')
  await expect(card(p, OWN.results[0]!), 'the greyed card is still drawn').toBeVisible()
  await placesSay(p, { [OWN_PLACE]: '3' })
  await expect(key(p)).toHaveText('6 need you')
  await toTop(p)
  await railShot(p, OUT, 'after-1440')

  // One task below chosen: the bar and the head say that place's number, the bar beside it the whole, as the tab.
  await showPlace(rail(p), taskPlace(ids.soil))
  await expect(key(p)).toHaveText('2 of 6 need you', { timeout: 30_000 })
  const list = await openPlaces(rail(p))
  await expect.poll(async () => { const at = await said(p, list); return [at.tab, at.all, at.heads, at.bar] }, { timeout: 30_000 }).toEqual([6, 6, 2, 2])
  await showPlace(rail(p), null)
  await allSay(p, 6, 'back under All')

  // The same page at a phone's width: the same number in every place it draws there.
  await p.setViewportSize({ width: 390, height: 844 })
  await framesDrawn(p, 10)
  await allSay(p, 6, 'at 390 wide, after two cards were acknowledged')
  await toTop(p)
  await railShot(p, OUT, 'after-390')
})

test('at 390 wide from the start: one number before anything is acknowledged', async ({ page: p }) => {
  await preparePage(p, V, ON)
  await openLead(p, PROJECT, OWN.results[2]!)
  await p.setViewportSize({ width: 390, height: 844 })
  await framesDrawn(p, 10)
  await expect(rail(p).getByTestId('thread-sweep')).toBeVisible({ timeout: 30_000 })
  // The two results acknowledged above are read on the server, and a fresh page holds no greyed card: the same six.
  await allSay(p, 6, 'a fresh page at 390 wide')
  await toTop(p)
  await railShot(p, OUT, 'before-390')
  await acknowledge(p, OWN.results[2]!)
  await allSay(p, 5, 'at 390 wide, after one more card was acknowledged')
  await toTop(p)
  await railShot(p, OUT, 'after-390-one-more')
})
