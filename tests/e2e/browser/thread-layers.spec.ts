/**
 * Threads under a parent (experiment threads_layers; core/org/thread-layers-view.ts `parentLines`,
 * web/src/components/org/ThreadParentLine.tsx). Nothing is nested (2026-12-03): every thread is its
 * own card in the list its own state gives it, and a thread under another carries one quiet line,
 * "Parent: <parent title>", the title a button to the parent's card. Real clicks only after the first
 * load, in a node's grouped Threads (brief_off, the view the user runs, with his switches:
 * every_experiment and the Done group on, so results stand in Needs you beside the decisions), at 1440x900 and at
 * 800 wide:
 *  - a parent with a branch waiting on him, two with a result and two in progress: seven cards, each
 *    in the group its own state gives it, none inside another; each branch card carries the line, the
 *    parent's card carries none, and a group's count counts threads;
 *  - a click on the title brings the parent's card into view and marks it; a folded group it sits in
 *    (Working, Acknowledged) opens first; in the flat layout (the Brief on) the same for a folded list;
 *  - Acknowledge on a branch card leaves by the one leave path, alone: the parent stays;
 *  - the card menu's Move under... and Ungroup change the line and leave the card where it is, with no
 *    toast; a named parent has no card to go to, its name is plain text;
 *  - a 90-character parent title is never cut: it wraps inside the card, in the same small type, and
 *    nothing of it sits over the card's close button or actions, at 1440 and 800 wide, light and dark;
 *  - off: no line anywhere and the stored parents are kept;
 *  - with the close motion on too (threads_close_motion): Move under and Ungroup change a card's line
 *    and never make it leave, so no grey copy is drawn in any frame.
 * The fixture is shared: this file makes its own projects and tasks; the switches that choose what
 * the page draws are pinned on its own pages (page-flags.ts), and the one the server acts on (the
 * move route's threads_layers gate) is held with every other spec that needs it (server-flags.ts).
 */
import fs from 'node:fs'
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome } from './draft-helpers'
import { pinPageFlags, type PageFlags } from './page-flags'
import { isolateUiPrefs } from './todo-panel-helpers'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { PARENT_LABEL } from '../../../src/core/org/thread-card-words'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const made: string[] = []
const SHOTS = 'test-results/thread-layers-shots'

test.describe.configure({ mode: 'serial' })
test.setTimeout(240_000)
// Video: run with PW_VIDEO=1 (tests/e2e/browser/pw-video.ts).
test.use({ viewport: { width: 1440, height: 900 } })

const rowKey = (project: string) => `project:${project.trim().toLowerCase()}`
const hex = (n: number) => n.toString(16).padStart(4, '0')
const P = 'th-00000000a000'
const P_TITLE = 'Release the spring catalogue'
const NEEDS = 'th-00000000a001'
const RESULTS = ['th-00000000a002', 'th-00000000a003']
const WORKING = ['th-00000000b000', 'th-00000000b001']
const NAMED = 'tp-00000000c000'
const VAN = 'th-00000000c001'
const DESKS = 'th-00000000c002'
/** A parent he already acknowledged, with one branch with a result: the parent sits in the folded Acknowledged group. */
const TOUR = 'th-00000000d100'
const ROUTE = 'th-00000000d101'
const PLAIN = 'th-00000000d001'
/** A parent whose title is 90 characters, with one branch with a result. */
const LONG_TITLE = 'Decide how the autumn shipment of garden tools is split between the 3 regional warehouses?'
const LONG_P = 'th-00000000e100'
const LONG_B = 'th-00000000e101'
const LONE = 'th-00000000e001'
const GARDEN = 'tp-00000000e000'

async function send<T>(request: APIRequestContext, method: 'post' | 'put' | 'patch', url: string, data: unknown): Promise<T> {
  const res = await request[method](url, { data })
  expect(res.ok(), `${url}: ${await res.text()}`).toBe(true)
  return (await res.json()) as T
}

async function removeTask(request: APIRequestContext, id: string): Promise<void> {
  for (let i = 0; i < 10; i++) {
    const res = await request.delete(`/api/tasks/${id}?force=true`)
    if (res.ok() || res.status() === 404) return
    await new Promise((r) => setTimeout(r, 500))
  }
}


interface Stored { id: string; title?: string; closed?: unknown; ackedAt?: string; branchOf?: { id: string; name?: string; by: string } }
/** He acknowledged it: closed, or (ack_means_known, one of his switches) Acknowledged while its work is open. */
const acked = (t: Stored | undefined) => !!t?.closed || !!t?.ackedAt
async function stored(request: APIRequestContext, lead: string): Promise<Stored[]> {
  return ((await (await request.get(`/api/v1/tasks/${lead}/threads?closed=all`)).json()) as { threads: Stored[] }).threads
}
/** Whether `id` hangs under the parent named NAMED, beside VAN: by the id both hold, as the first write there makes a named parent a thread with an id of its own. */
async function underNamed(request: APIRequestContext, lead: string, id: string): Promise<boolean> {
  const all = await stored(request, lead)
  const up = (x: string) => all.find((t) => t.id === x)?.branchOf
  const parent = up(VAN)?.id
  return !!parent && up(id)?.id === parent && (parent === NAMED || all.find((t) => t.id === parent)?.title === 'Office move')
}


/** One node's threads: a parent with a branch waiting on him, two with a result and two in progress; a named parent of two; an acknowledged parent with a branch; a long-titled parent; a plain thread. */
function threadsFile(lead: string) {
  const { at, old, under, thread } = threadMaker()
  return { version: 1, taskId: lead, threads: [
    thread(P, P_TITLE, 'working', 40),
    thread(NEEDS, 'Pick the cover photo', 'needs', 90, under(P)),
    thread(RESULTS[0], 'Check the print costs', 'answered', 80, under(P)),
    thread(RESULTS[1], 'Proof the index pages', 'answered', 70, under(P)),
    ...WORKING.map((id, i) => thread(id, `Translate chapter ${i + 1}`, 'working', 20 + i, under(P))),
    thread(VAN, 'Book the van', 'answered', 50, under(NAMED, 'Office move')),
    thread(DESKS, 'Measure the desks', 'pending', 45, under(NAMED, 'Office move')),
    thread(TOUR, 'Plan the spring tour', 'answered', 20, { closed: { how: 'acked', at: at(30), by: 'human' } }),
    thread(ROUTE, 'Which route for the second day', 'answered', 95, under(TOUR)),
    thread(LONG_P, LONG_TITLE, 'working', 42),
    thread(LONG_B, 'Which carrier for the pallets', 'answered', 85, under(LONG_P)),
    thread(LONE, 'Water the seedlings', 'working', 35, under(GARDEN, 'Garden plans')),
    thread(PLAIN, 'Rename the phone tab', 'answered', 55),
  ] }
}

/** The helpers every seeded node builds its threads with: a time `min` minutes after three hours ago, a branch mark, and a thread. */
function threadMaker() {
  const t0 = Date.now() - 3 * 60 * 60_000
  const at = (min: number) => new Date(t0 + min * 60_000).toISOString()
  const old = new Date(Date.now() - 2 * 24 * 60 * 60_000).toISOString()
  const under = (id: string, name?: string, when = old) => ({ branchOf: { id, ...(name ? { name } : {}), by: 'node', at: when, via: 'said' } })
  const thread = (id: string, title: string, state: string, min: number, extra: Record<string, unknown> = {}) => ({
    id, title, titled: true, state, reply: `${title}: where it stands now.`, createdAt: at(0), updatedAt: at(min),
    messages: [{ id: id.replace('th-', 'tm-'), at: at(min - 1), text: `${title}?`, via: 'chat', ...(state === 'answered' ? { answer: { at: at(min), text: `${title}: the answer is in.` } } : {}) }],
    ...extra,
  })
  return { at, old, under, thread }
}

async function seedLead(request: APIRequestContext, project: string, threads: (lead: string) => unknown = threadsFile): Promise<string> {
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Print the catalogue ${STAMP}`, project, source: 'local' })).task.id)
  const lead = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: project })).task.id
  made.push(lead)
  const { walnutHome } = await discoverBrowserFixture(TEST_PORT)
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  fs.writeFileSync(`${walnutHome}/org/threads/${lead}.json`, JSON.stringify(threads(lead)))
  return lead
}

const HIS = { every_experiment: true, threads_close_settled: true, threads_done_group: true, threads_layers: true }
const group = (page: Page, g: string) => page.locator(`section[data-testid="org-thread-group"][data-group="${g}"]`)
const card = (page: Page, id: string) => page.locator(`[data-testid="org-thread"][data-thread-id="${id}"]`).first()
const lineOf = (page: Page, id: string) => card(page, id).getByTestId('org-thread-parent-line')
/** The ids of the cards a group draws, in order. */
const cardsIn = (page: Page, g: string) => group(page, g).locator('[data-testid="org-thread"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-thread-id')))
/** A folded group opened by its head (it stays as it is when already open). */
async function openGroup(page: Page, g: string): Promise<void> {
  const head = group(page, g).getByTestId('org-thread-group-head')
  if ((await group(page, g).getAttribute('data-open')) !== 'true') await head.click()
  await expect(group(page, g)).toHaveAttribute('data-open', 'true')
}

/** The flat layout's node (the Brief on): a parent and a branch put aside till tomorrow, one branch waiting on him. */
function flatFile(lead: string) {
  const full = threadsFile(lead)
  const until = new Date(Date.now() + 24 * 60 * 60_000).toISOString()
  const quiet = (t: Record<string, unknown>) => ({ ...t, snoozed: { until, at: new Date().toISOString(), by: 'human' } })
  return { ...full, threads: full.threads.filter((t) => [P, NEEDS, WORKING[0]].includes(t.id)).map((t) => (t.id === NEEDS ? t : quiet(t))) }
}

async function openLead(page: Page, project: string, groups = true): Promise<void> {
  await page.getByTestId('sidebar-org').click()
  await expect(page.getByTestId('org-page')).toBeVisible()
  await page.locator(`[data-testid="org-channel"][data-key="${rowKey(project)}"]`).click()
  const detail = page.getByTestId('org-detail')
  await expect(detail).toHaveAttribute('data-key', rowKey(project))
  if ((await detail.getByTestId('org-top').getAttribute('data-view')) !== 'threads') await detail.getByTestId('org-top-threads').click()
  await expect(page.getByTestId(groups ? 'org-thread-groups' : 'org-threads')).toBeVisible({ timeout: 20_000 })
}


async function shot(page: Page, name: string, el?: ReturnType<Page['locator']>): Promise<void> {
  fs.mkdirSync(SHOTS, { recursive: true })
  const w = page.viewportSize()?.width ?? 0
  await (el ?? page.getByTestId('org-detail')).screenshot({ path: `${SHOTS}/${name}-${w}.png` })
}

/** The viewport as he sees it, at most 1280 wide (it is never wider here). */
async function viewShot(page: Page, name: string): Promise<void> {
  fs.mkdirSync(SHOTS, { recursive: true })
  await page.screenshot({ path: `${SHOTS}/${name}-${page.viewportSize()?.width ?? 0}.png` })
}


/** The card's menu open on its Move under... list (a listbox of its own, with a filter box once long). */
async function openPlaces(page: Page, threadId: string) {
  const card = page.locator(`[data-testid="org-thread"][data-thread-id="${threadId}"]`).first()
  await card.scrollIntoViewIfNeeded()
  await card.getByTestId('org-thread-layer-menu-btn').click()
  await page.getByTestId('org-thread-layer-menu').locator('[role^="menuitem"]', { hasText: 'Move under' }).click()
  const list = page.getByRole('listbox', { name: /^Put ".*" under$/ })
  await expect(list).toBeVisible()
  return list
}

/** Pick `label` from the card's menu: a place from the Move under... list, or the Ungroup row. */
async function menuPick(page: Page, threadId: string, label: string): Promise<void> {
  if (label === 'Ungroup') {
    const card = page.locator(`[data-testid="org-thread"][data-thread-id="${threadId}"]`).first()
    await card.scrollIntoViewIfNeeded()
    await card.getByTestId('org-thread-layer-menu-btn').click()
    await page.getByTestId('org-thread-layer-menu').locator('[role^="menuitem"]', { hasText: label }).click()
    return
  }
  const list = await openPlaces(page, threadId)
  await list.getByRole('option', { name: label }).click()
}


/** A node with 30 open threads, long titles, each answered (so each is a card in Needs you). */
const MANY = Array.from({ length: 30 }, (_, i) => `th-00000000f${hex(i).slice(1)}`)
const manyTitle = (i: number) => `Order batch ${i + 1}: confirm the delivery window with the supplier and check the invoice against the quote`
function manyFile(lead: string) {
  const t0 = Date.now() - 3 * 60 * 60_000
  const at = (min: number) => new Date(t0 + min * 60_000).toISOString()
  return { version: 1, taskId: lead, threads: MANY.map((id, i) => ({
    id, title: manyTitle(i), titled: true, state: 'answered', reply: `Batch ${i + 1}: where it stands now.`, createdAt: at(0), updatedAt: at(10 + i),
    messages: [{ id: id.replace('th-', 'tm-'), at: at(9 + i), text: `Batch ${i + 1}?`, via: 'chat', answer: { at: at(10 + i), text: `Batch ${i + 1}: the answer is in.` } }],
  })) }
}


/** Where two boxes meet (in pixels, both ways): zero or less when they are apart. */
const overlap = (a: { x: number; y: number; width: number; height: number }, b: { x: number; y: number; width: number; height: number }) =>
  Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x) > 0 && Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y) > 0

/**
 * The line is whole: the parent's title is never cut (no ellipsis, nothing clipped: its whole text is
 * in the card), a long one wraps inside the card in the same small type, and nothing of the line sits
 * over the card's close button or its actions.
 */
async function expectWholeLine(page: Page, id: string, title: string, wraps: boolean): Promise<void> {
  const c = card(page, id)
  await c.scrollIntoViewIfNeeded()
  // The list may still settle after the scroll (measured 2026-12-09, the same on main: a card above grows
  // and this one moves 120 px a frame later); measure the line and the controls only once the card rests.
  let last = ''
  await expect.poll(async () => { const b = JSON.stringify(await c.boundingBox()); const rests = b === last; last = b; return rests }, { timeout: 15_000, intervals: [250] }).toBe(true)
  const line = c.getByTestId('org-thread-parent-line')
  await expect(line).toBeVisible()
  const link = line.getByTestId('org-thread-parent-link')
  await expect(link).toHaveText(title)
  const look = await link.evaluate((el) => { const s = getComputedStyle(el); return { cut: s.textOverflow === 'ellipsis', clip: s.overflow !== 'visible', size: s.fontSize } })
  expect(look.cut, 'no ellipsis').toBe(false)
  expect(look.clip, 'nothing clipped').toBe(false)
  expect(look.size, 'the same small type as the line').toBe(await line.evaluate((el) => getComputedStyle(el).fontSize))
  const box = (await line.boundingBox())!
  expect(box.height > 26, wraps ? 'a long title wraps' : 'a short title stays on one line').toBe(wraps)
  const cardBox = (await c.boundingBox())!
  const rects = await link.evaluate((el) => Array.from(el.getClientRects()).map((r) => ({ x: r.x, y: r.y, width: r.width, height: r.height })))
  for (const r of rects) expect(r.x >= cardBox.x - 1 && r.x + r.width <= cardBox.x + cardBox.width + 1, 'every line of the title is inside the card').toBe(true)
  for (const other of [c.getByTestId('org-thread-close'), c.locator('.org-thread-actions')]) {
    // boundingBox waits for the element, so only a control that is drawn is measured
    const o = (await other.count()) > 0 ? await other.first().boundingBox({ timeout: 2000 }).catch(() => null) : null
    if (o) expect(overlap(box, o), 'clear of the card\'s close button and actions').toBe(false)
  }
}

async function walk(page: Page, request: APIRequestContext, project: string, lead: string, full: boolean, flags: PageFlags): Promise<void> {
  const errors: string[] = []
  page.on('pageerror', (err) => errors.push(err.message))
  await openLead(page, project)

  // Every thread is its own card in the group its own state gives it: the one waiting on him and the ones with a result in Needs you.
  await expect(group(page, 'needs').locator(`[data-testid="org-thread"][data-thread-id="${NEEDS}"]`)).toBeVisible()
  for (const id of RESULTS) await expect(group(page, 'needs').locator(`[data-testid="org-thread"][data-thread-id="${id}"]`)).toBeVisible()
  await expect(group(page, 'needs').locator('.org-thread-group-label')).toHaveText('Needs you')
  expect(await cardsIn(page, 'needs')).toEqual(expect.arrayContaining([...RESULTS, VAN, PLAIN, LONG_B]))
  // A group's count counts threads, one per card.
  await expect(group(page, 'needs').getByTestId('org-thread-group-count')).toHaveText(String((await cardsIn(page, 'needs')).length))
  // The ones in progress are in Working, folded until opened, the parent's own card among them.
  await openGroup(page, 'working')
  for (const id of [P, ...WORKING]) await expect(group(page, 'working').locator(`[data-testid="org-thread"][data-thread-id="${id}"]`)).toBeVisible()
  // Nothing is drawn inside another card, and no parent card or branch row exists.
  expect(await page.locator('[data-testid="org-thread"] [data-testid="org-thread"]').count()).toBe(0)
  await expect(page.locator('[data-testid="org-thread-parent"], [data-testid="org-thread-branch"], [data-testid="org-thread-branch-card"]')).toHaveCount(0)

  // Each branch card carries the line; the parent's own card and a plain thread carry none.
  for (const id of [NEEDS, ...RESULTS, ...WORKING]) await expect(lineOf(page, id)).toHaveText(`${PARENT_LABEL}: ${P_TITLE}`)
  await expect(lineOf(page, P)).toHaveCount(0)
  await expect(lineOf(page, PLAIN)).toHaveCount(0)
  // A named parent has no card: its name is still a button, and it goes to the other card under that name (thread-parent-line.spec.ts).
  await expect(lineOf(page, VAN)).toHaveText(`${PARENT_LABEL}: Office move`)
  await expect(lineOf(page, VAN).getByTestId('org-thread-parent-link')).toBeEnabled()
  await card(page, RESULTS[0]).scrollIntoViewIfNeeded()
  await viewShot(page, 'cards')

  // A click on the title brings the parent's card into view and marks it; the folded group it sits in opens first.
  await group(page, 'working').getByTestId('org-thread-group-head').click()
  await expect(group(page, 'working')).toHaveAttribute('data-open', 'false')
  await expect(card(page, P)).toHaveCount(0)
  await lineOf(page, RESULTS[0]).getByTestId('org-thread-parent-link').click()
  await expect(group(page, 'working')).toHaveAttribute('data-open', 'true')
  await expect(card(page, P)).toHaveAttribute('data-focused', 'true')
  await expect(card(page, P)).toBeInViewport()
  // The parent was acknowledged: it sits in a folded group (Acknowledged); the group opens, the card is in view and marked.
  await expect(card(page, TOUR)).toHaveCount(0)
  await lineOf(page, ROUTE).getByTestId('org-thread-parent-link').click()
  await expect(card(page, TOUR)).toBeVisible()
  await expect(card(page, TOUR)).toHaveAttribute('data-focused', 'true')
  await expect(card(page, TOUR)).toBeInViewport()
  // Only the latest destination is outlined.
  await expect(page.locator('[data-focused="true"]')).toHaveCount(1)

  // Acknowledge on a branch card leaves by the one leave path, alone: its sibling and the parent stay.
  await card(page, RESULTS[1]).getByTestId('org-thread-ack').click()
  // It leaves Needs you (acknowledged, it sits in the Acknowledged group, open since the jump above); its sibling stays.
  await expect.poll(() => cardsIn(page, 'needs')).not.toContain(RESULTS[1])
  await expect(group(page, 'needs').locator(`[data-testid="org-thread"][data-thread-id="${RESULTS[0]}"]`)).toBeVisible()
  await expect(card(page, P)).toHaveCount(1)
  await expect.poll(async () => acked((await stored(request, lead)).find((t) => t.id === RESULTS[1])), { timeout: 15_000 }).toBe(true)
  expect(acked((await stored(request, lead)).find((t) => t.id === P))).toBe(false)
  expect(acked((await stored(request, lead)).find((t) => t.id === RESULTS[0]))).toBe(false)
  if (!full) { expect(errors).toEqual([]); return }

  // Move under... from the card menu: the card stays in its group, its line says where it hangs, and no toast says it again.
  await expect(lineOf(page, PLAIN)).toHaveCount(0)
  await menuPick(page, PLAIN, 'Office move')
  await expect(lineOf(page, PLAIN)).toHaveText(`${PARENT_LABEL}: Office move`)
  await expect.poll(() => underNamed(request, lead, PLAIN), { timeout: 15_000 }).toBe(true)
  expect(await cardsIn(page, 'needs')).toContain(PLAIN)
  await expect(page.getByText('Moved under')).toHaveCount(0)
  // mod+z takes the move back (its undo is on the stack with no toast): the line goes, nothing is stored under it.
  await page.keyboard.press('ControlOrMeta+z')
  await expect(lineOf(page, PLAIN)).toHaveCount(0)
  await expect.poll(async () => (await stored(request, lead)).find((t) => t.id === PLAIN)?.branchOf, { timeout: 15_000 }).toBeUndefined()
  await menuPick(page, PLAIN, 'Office move')
  await expect(lineOf(page, PLAIN)).toHaveText(`${PARENT_LABEL}: Office move`)
  await expect.poll(() => underNamed(request, lead, PLAIN), { timeout: 15_000 }).toBe(true)
  await menuPick(page, PLAIN, 'Ungroup')
  await expect(lineOf(page, PLAIN)).toHaveCount(0)
  await expect.poll(async () => (await stored(request, lead)).find((t) => t.id === PLAIN)?.branchOf, { timeout: 15_000 }).toBeUndefined()
  expect(await cardsIn(page, 'needs')).toContain(PLAIN)
  // mod+z takes the Ungroup back: the line returns under its named parent, and the card did not move.
  await page.keyboard.press('ControlOrMeta+z')
  await expect(lineOf(page, PLAIN)).toHaveText(`${PARENT_LABEL}: Office move`)
  await expect.poll(() => underNamed(request, lead, PLAIN), { timeout: 15_000 }).toBe(true)
  expect(await cardsIn(page, 'needs')).toContain(PLAIN)
  await menuPick(page, PLAIN, 'Ungroup')
  await expect(lineOf(page, PLAIN)).toHaveCount(0)
  await expect.poll(async () => (await stored(request, lead)).find((t) => t.id === PLAIN)?.branchOf, { timeout: 15_000 }).toBeUndefined()
  // Moved under a thread of the list, its title is the link to that thread's card.
  await menuPick(page, PLAIN, P_TITLE)
  await expect(lineOf(page, PLAIN).getByTestId('org-thread-parent-link')).toHaveText(P_TITLE)
  await expect.poll(async () => (await stored(request, lead)).find((t) => t.id === PLAIN)?.branchOf?.id, { timeout: 15_000 }).toBe(P)
  await menuPick(page, PLAIN, 'Ungroup')
  await expect(lineOf(page, PLAIN)).toHaveCount(0)

  // Off (said alone: every_experiment never turns an experiment on that he set off): no line anywhere, and the stored parents kept.
  await flags.set({ threads_layers: false })
  await expect(page.getByTestId('org-thread-parent-line')).toHaveCount(0, { timeout: 20_000 })
  await expect(page.getByTestId('org-thread-layer-menu-btn')).toHaveCount(0)
  expect(await underNamed(request, lead, DESKS)).toBe(true)
  await flags.set({ threads_layers: true })
  await expect(lineOf(page, VAN)).toHaveText(`${PARENT_LABEL}: Office move`)
  expect(errors).toEqual([])
}

const PROJECTS = { wide: `Catalogue wide ${STAMP}`, narrow: `Catalogue narrow ${STAMP}`, flat: `Catalogue flat ${STAMP}`, many: `Catalogue many ${STAMP}`, long: `Catalogue long ${STAMP}`, moves: `Catalogue moves ${STAMP}` }
const leads = { wide: '', narrow: '', flat: '', many: '', long: '', moves: '' }
/** What these pages draw by: his switches and grouped Threads (the Brief off), pinned on each page (page-flags.ts). */
const VIEW = { ...HIS, brief_off: true }
let release: RestoreServerFlags | undefined

test.beforeAll(async ({ request }) => {
  leads.wide = await seedLead(request, PROJECTS.wide)
  leads.narrow = await seedLead(request, PROJECTS.narrow)
  leads.flat = await seedLead(request, PROJECTS.flat, flatFile)
  leads.many = await seedLead(request, PROJECTS.many, manyFile)
  leads.long = await seedLead(request, PROJECTS.long)
  leads.moves = await seedLead(request, PROJECTS.moves)
  // The one switch the server acts on here (its move route's gate), held with every spec that needs it (server-flags.ts).
  release = await holdServerFlags(request, (await discoverBrowserFixture(TEST_PORT)).walnutHome, { threads_layers: true })
})

test.afterAll(async ({ request }) => {
  await release?.(request)
  for (const id of made) await removeTask(request, id)
})

test('every thread is its own card at 1440x900: the line, its link, the menu moves, and off', async ({ page, request }) => {
  await isolateUiPrefs(page)
  const flags = await pinPageFlags(page, VIEW)
  await loadHome(page)
  await walk(page, request, PROJECTS.wide, leads.wide, true, flags)
})

test('the same cards at 800 wide', async ({ page, request }) => {
  await page.setViewportSize({ width: 800, height: 900 })
  await isolateUiPrefs(page)
  const flags = await pinPageFlags(page, VIEW)
  await loadHome(page)
  await walk(page, request, PROJECTS.narrow, leads.narrow, false, flags)
})

for (const scheme of ['light', 'dark'] as const) {
  for (const width of [1440, 800]) {
    test(`a 90-character parent title wraps whole inside the card at ${width} wide, ${scheme}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 })
      await page.emulateMedia({ colorScheme: scheme })
      await isolateUiPrefs(page)
      await pinPageFlags(page, VIEW)
      await loadHome(page)
      await openLead(page, PROJECTS.long)
      expect(LONG_TITLE.length).toBe(90)
      await expect(lineOf(page, LONG_B)).toHaveText(`${PARENT_LABEL}: ${LONG_TITLE}`)
      // The 90-character title wraps inside the card at either width; a short one stays on its one line.
      await expectWholeLine(page, LONG_B, LONG_TITLE, true)
      await expectWholeLine(page, NEEDS, P_TITLE, false)
      await shot(page, `long-title-${scheme}`, card(page, LONG_B))
      await viewShot(page, `long-title-${scheme}-view`)
    })
  }
}

test('the flat layout (the Brief on): the title takes him to the parent\'s card in a folded list, which opens first', async ({ page }) => {
  await isolateUiPrefs(page)
  await pinPageFlags(page, { ...VIEW, brief_off: false })
  await loadHome(page)
  await openLead(page, PROJECTS.flat, false)
  const big = card(page, P)
  // The parent sits in the folded Snoozed list: not drawn yet.
  await expect(page.getByTestId('org-thread-list-snoozed')).toHaveCount(0)
  await expect(big).toHaveCount(0)
  const needsCard = page.getByTestId('org-thread-list').locator(`[data-testid="org-thread"][data-thread-id="${NEEDS}"]`)
  await expect(needsCard.getByTestId('org-thread-parent-line')).toHaveText(`${PARENT_LABEL}: ${P_TITLE}`)
  await needsCard.getByTestId('org-thread-parent-link').click()
  await expect(page.getByTestId('org-thread-list-snoozed').locator(`[data-testid="org-thread"][data-thread-id="${P}"]`)).toBeVisible()
  await expect(big).toHaveAttribute('data-focused', 'true')
  await expect(big).toBeInViewport()
  // Its branch in the same list is its own card too, with the line.
  await expect(card(page, WORKING[0]).getByTestId('org-thread-parent-line')).toHaveText(`${PARENT_LABEL}: ${P_TITLE}`)
  expect(await page.locator('[data-testid="org-thread"] [data-testid="org-thread"]').count()).toBe(0)
  await viewShot(page, 'flat-reveal')
})

/** A close motion copy drawn in a frame: which thread, the last action and how long ago it was. */
interface Seen { id: string; act: string; msSinceAct: number }

/** Every close motion copy (`thread-leaving`) drawn in a frame from now on, once each, with the last action. */
async function watchLeaving(page: Page): Promise<{ act: (what: string) => Promise<void>; seen: () => Promise<Seen[]> }> {
  await page.evaluate(() => {
    const w = window as unknown as { __leaving: Seen[]; __act: { what: string; at: number } }
    const seen: Seen[] = []
    w.__leaving = seen
    w.__act = { what: 'none', at: performance.now() }
    const noted = new WeakSet<Element>()
    const tick = () => {
      for (const g of Array.from(document.querySelectorAll<HTMLElement>('[data-testid="thread-leaving"]'))) {
        if (noted.has(g)) continue
        noted.add(g)
        const id = g.dataset.leavingId ?? g.querySelector<HTMLElement>('[data-leaving-id]')?.dataset.leavingId ?? '?'
        seen.push({ id, act: w.__act.what, msSinceAct: Math.round(performance.now() - w.__act.at) })
      }
      requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  })
  return {
    act: (what) => page.evaluate((what) => { (window as unknown as { __act: { what: string; at: number } }).__act = { what, at: performance.now() } }, what),
    seen: () => page.evaluate(() => [...(window as unknown as { __leaving: Seen[] }).__leaving]),
  }
}

// With the close motion on too: a thread whose line changed (Move under, Ungroup) stays the card it
// was, so no grey copy plays and nothing keeps its room.
test('with the close motion on, Move under and Ungroup change a line and play no leave', async ({ page, request }, info) => {
  // A node of its own each run (a repeat starts from the threads as seeded).
  const project = `Catalogue motion ${STAMP} ${info.repeatEachIndex}`
  const lead = await seedLead(request, project)
  await isolateUiPrefs(page)
  await page.addInitScript(() => { try { localStorage.setItem('walnut.motion', 'full') } catch { /* storage blocked */ } })
  await pinPageFlags(page, { ...VIEW, threads_close_motion: true })
  // A server that answers a move late: its redraw lands well after the click that asked for it.
  await page.route('**/threads/*', async (route) => {
    if (route.request().method() === 'PATCH') await new Promise((r) => setTimeout(r, 700))
    await route.continue()
  })
  await loadHome(page)
  await openLead(page, project)
  const leaving = await watchLeaving(page)
  const rested = async () => {
    await expect(page.locator('[data-leaving]')).toHaveCount(0)
    const seen = await leaving.seen()
    expect(seen, `a grey copy was drawn: ${JSON.stringify(seen)}`).toEqual([])
  }
  await leaving.act('Move under')
  await menuPick(page, PLAIN, 'Office move')
  await expect(lineOf(page, PLAIN)).toHaveText(`${PARENT_LABEL}: Office move`)
  await expect.poll(() => underNamed(request, lead, PLAIN), { timeout: 15_000 }).toBe(true)
  await page.waitForTimeout(800)
  await rested()
  await leaving.act('Ungroup')
  await menuPick(page, PLAIN, 'Ungroup')
  await expect(lineOf(page, PLAIN)).toHaveCount(0)
  await expect.poll(async () => (await stored(request, lead)).find((t) => t.id === PLAIN)?.branchOf, { timeout: 15_000 }).toBeUndefined()
  await page.waitForTimeout(800)
  await rested()
})

for (const width of [1440, 1100, 800]) {
  test(`the Move under list holds at most 8 rows and scrolls inside itself at ${width} wide`, async ({ page, request }) => {
    await page.setViewportSize({ width, height: 900 })
    await isolateUiPrefs(page)
    await pinPageFlags(page, VIEW)
    await loadHome(page)
    await openLead(page, PROJECTS.many)
    const list = await openPlaces(page, MANY[0])
    const view = page.viewportSize()!
    const box = (await list.boundingBox())!
    // 29 places, a filter box above them: never taller than 8 rows and the box, inside the window.
    expect(box.height).toBeLessThanOrEqual(8 * 30 + 44 + 8 + 2)
    expect(box.x >= 0 && box.y >= 0 && box.x + box.width <= view.width && box.y + box.height <= view.height).toBe(true)
    // It hangs against the card's ⋯ button (below it, or above it near the window's foot), not at the window's edge.
    const btn = (await page.locator(`[data-testid="org-thread"][data-thread-id="${MANY[0]}"]`).first().getByTestId('org-thread-layer-menu-btn').boundingBox())!
    expect(Math.min(Math.abs(box.y - (btn.y + btn.height)), Math.abs(btn.y - (box.y + box.height)))).toBeLessThanOrEqual(16)
    await expect(list.getByRole('option')).toHaveCount(29)
    // polled: under load the list's own height settles a frame after its rows
    await expect.poll(() => list.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true)
    await expect(list.getByRole('textbox')).toBeVisible()
    // The newest first, its full title readable (it wraps, never cut), and the last one reached by scrolling.
    await expect(list.getByRole('option').first()).toHaveText(manyTitle(29))
    const first = list.getByRole('option').first()
    expect(await first.locator('.wn-title').evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
    const last = list.getByRole('option').last()
    await last.scrollIntoViewIfNeeded()
    await expect(last).toHaveText(manyTitle(1))
    await expect(last).toBeInViewport()
    expect(await list.evaluate((el) => el.scrollTop > 0)).toBe(true)
    await viewShot(page, 'places')
    if (width !== 800) { await page.keyboard.press('Escape'); await expect(list).toHaveCount(0); return }
    // Typing narrows it; the arrow key goes down to the match and Enter takes it.
    await list.getByRole('textbox').fill('batch 7:')
    await expect(list.getByRole('option')).toHaveCount(1)
    await list.getByRole('textbox').press('ArrowDown')
    await expect(list.getByRole('option').first()).toBeFocused()
    await page.keyboard.press('Enter')
    await expect.poll(async () => (await stored(request, leads.many)).find((t) => t.id === MANY[0])?.branchOf?.id, { timeout: 15_000 }).toBe(MANY[6])
  })
}

// The page lays itself out under an open list: a node's chat arriving after its Threads drew gives
// every card its Follow up box, and the rail's scroll keeper holds the card under the pointer
// (2026-12-15, main CI: the list hung 83 px off its button, or closed under the hand). The list
// hangs from the ⋯ button and follows it; only his own wheel or a press outside closes it.
test('the Move under list stays on its button while the card grows and the rail scrolls under it', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await isolateUiPrefs(page)
  await pinPageFlags(page, VIEW)
  await loadHome(page)
  await openLead(page, PROJECTS.many)
  // A proof video (PW_VIDEO=1) holds each state long enough to see; a test run does not wait.
  const hold = () => page.waitForTimeout(process.env.PW_VIDEO ? 900 : 0)
  const list = await openPlaces(page, MANY[1])
  const btn = card(page, MANY[1]).getByTestId('org-thread-layer-menu-btn')
  const offset = async () => {
    const b = (await btn.boundingBox())!
    const l = (await list.boundingBox())!
    return Math.min(Math.abs(l.y - (b.y + b.height)), Math.abs(b.y - (l.y + l.height)))
  }
  // The rail that scrolls the card. The pointer goes off it, so its scroll keeper holds nothing, and
  // the browser's own scroll anchoring is off on it: growth above the button moves the button, with
  // no scroll, as it does in a rail at its top.
  const found = await card(page, MANY[1]).evaluate((el) => {
    let pane = el.parentElement
    while (pane && !(pane.scrollHeight > pane.clientHeight + 1 && /(auto|scroll)/.test(getComputedStyle(pane).overflowY))) pane = pane.parentElement
    if (!pane) return false
    pane.setAttribute('data-test-pane', '')
    pane.style.overflowAnchor = 'none'
    return true
  })
  expect(found).toBe(true)
  await page.mouse.move(2, 2)
  await hold()
  const before = (await btn.boundingBox())!.y
  // The card grows above its button, as a late Follow up box makes it.
  await card(page, MANY[1]).evaluate((el) => {
    const grow = document.createElement('div')
    grow.setAttribute('data-test-grow', '')
    grow.style.height = '120px'
    el.prepend(grow)
  })
  await expect.poll(async () => (await btn.boundingBox())!.y - before).toBeGreaterThan(100)
  await expect(list).toBeVisible()
  await expect.poll(offset).toBeLessThanOrEqual(16)
  await hold()
  // The rail scrolls under the open list, as its scroll keeper does: the button moves with it.
  const scrolled = await page.locator('[data-test-pane]').evaluate((pane) => {
    const from = pane.scrollTop
    pane.scrollTop = from > 60 ? from - 60 : from + 60
    return pane.scrollTop - from
  })
  expect(Math.abs(scrolled)).toBeGreaterThan(30)
  await expect(list).toBeVisible()
  await expect.poll(offset).toBeLessThanOrEqual(16)
  await hold()
  // His own wheel over the rail, away from the list, closes it.
  const pane = (await page.locator('[data-test-pane]').boundingBox())!
  const shown = (await list.boundingBox())!
  const y = shown.y + shown.height < pane.y + pane.height - 40 ? pane.y + pane.height - 20 : pane.y + 20
  await page.mouse.move(pane.x + 10, y)
  await page.mouse.wheel(0, 100)
  await expect(list).toHaveCount(0)
  await hold()
  await page.locator('[data-test-pane]').evaluate((pane) => {
    pane.querySelector('[data-test-grow]')?.remove()
    pane.style.overflowAnchor = ''
    pane.removeAttribute('data-test-pane')
  })
})
