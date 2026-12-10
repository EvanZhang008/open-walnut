/**
 * The new Threads screen (threads_request_view) with production's flags: every press of his on an old
 * card in "From tasks below and approvals" keeps the card where it is, greyed, its height and the card
 * below it unmoved, for the whole stay, while the server files the press as taking the card out of the
 * section (QA recheck 2026-12-10: his choice moved the card far down the list, reading Waiting, within
 * half a second). Only the stay's end lets it go. Walked with real clicks at 800 and 390 px on invented
 * garden threads of tasks below popped up on a lead (the lead's Threads read as the server sends them,
 * each write answered as the server files it). The guard over every press kind is
 * tests/web/request-view-old-cards-stay.test.ts. Never production.
 */
import { expect, test, type Locator, type Page, type Route } from '@playwright/test'
import fs from 'node:fs'
import { discoverBrowserFixture } from './codex-test-audit'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask, send } from './thread-reply-card-helpers'
import { STAMP } from './threads-hold-changes'
import { PROD, endTimer, preparePage } from './thread-leave-stay-helpers'
import { loadHome } from './draft-helpers'
import { holdApprovalsLock } from './approvals-lock'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const PROJECT = `Potting shed ${STAMP}`
const STILLS = process.env.OLD_CARDS_STILLS ?? 'test-results/request-view-old-cards'
const made: string[] = []
let releaseServer: RestoreServerFlags | undefined
let walnutHomeOfRun = ''
const ids = { lead: '', below: '' }
const ABOVE = 'th-0c0000000a1'
const PRESSED = 'th-0c0000000a2'
const NEXT = 'th-0c0000000a3'
/** The lead's own thread the real-server walk asks a real approval on (its work is the task below). */
const REAL = 'th-0c0000000c1'
let cwdOfRun = ''

test.describe.configure({ mode: 'serial' })
test.setTimeout(300_000)
// Its approval cases read the approvals routes (answered in the page): the corner is this file's alone meanwhile.
holdApprovalsLock('file')

const at = (minAgo: number) => new Date(Date.now() - minAgo * 60_000).toISOString()

test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  const { walnutHome, fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  walnutHomeOfRun = walnutHome
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  ids.below = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Repot the seedlings ${STAMP}`, project: PROJECT, source: 'local' })).task.id
  made.push(ids.below)
  ids.lead = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(ids.lead)
  // One thread of the lead's own, so its list is drawn as the new screen's groups.
  const own = {
    id: 'th-0c0000000b1', title: `Compost turn ${STAMP}`, titled: true, state: 'answered', tno: 31, createdAt: at(90), updatedAt: at(30),
    messages: [{ id: 'tm-0c00b001', at: at(90), text: 'Is the compost ready to turn?', via: 'chat', readsNothing: true, req: 11, round: 'A',
      replies: [{ name: 'A1', at: at(30), filedAt: at(30), kind: 'update', text: 'Turned it this morning; it is warm inside.', from: 'answer' }] }],
  }
  // The real-server walk's thread: the task below works for it, nothing on it is his until an approval comes.
  const real = {
    id: REAL, title: `Seed order ${STAMP}`, titled: true, state: 'working', tno: 32, createdAt: at(80), updatedAt: at(20), tasks: [ids.below],
    messages: [{ id: 'tm-0c00c001', at: at(80), text: 'Order the basil seeds.', via: 'chat', answer: { text: 'Ordering them now.', at: at(20) }, readAt: at(19) }],
  }
  fs.writeFileSync(`${walnutHome}/org/threads/${ids.lead}.json`, JSON.stringify({ version: 1, taskId: ids.lead, threads: [own, real] }))
  cwdOfRun = `${fixtureRoot}/projects/walnut`
  await send(request, 'post', '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: 'snapshot-clean-turn:Started.', taskId: ids.lead })
  await expect.poll(async () => (await (await request.get(`/api/tasks/${ids.lead}`)).json()).task?.session_id ?? '', { timeout: 90_000 }).not.toBe('')
})

test.beforeEach(async ({ request }) => {
  releaseServer = await holdServerFlags(request, walnutHomeOfRun, { threads_requests: true, threads_reply_is_card: true, threads_one_card: true, threads_ack_stays: true, threads_pop_up: true })
})
test.afterEach(async ({ request }) => {
  await releaseServer?.(request)
  releaseServer = undefined
})
test.afterAll(async ({ request }) => {
  for (const id of made) await removeTask(request, id)
})

/** `approval`: the lead's own thread an approval waits on, its choice his too; `approval-only`: nothing else on it is his. */
type Kind = 'needs' | 'carries' | 'approval' | 'approval-only'
/** The invented approval the lead's own thread PRESSED waits on (kind 'approval'): its task is the task below, which only that thread names. */
const APPROVAL_ID = 'ap-0c0000000001'
function approval(): Record<string, unknown> {
  return {
    id: APPROVAL_ID, what: `Send the seed order to the garden centre ${STAMP}`, digest: 'dg-0c00000001', mode: 'tap', status: 'pending',
    requester: { host: '__local__', taskId: ids.below, taskTitle: `Repot the seedlings ${STAMP}` },
    context: { why: 'The basil seedlings need new pots before Friday.' },
    createdAt: new Date(Date.now() - 60_000).toISOString(), expiresAt: new Date(Date.now() + 3600_000).toISOString(),
  }
}
/** The lead's own thread an approval waits on (its work is the task below): drawn with its old card for the approval's keys. */
function waitsOnApproval(id: string, title: string, minAgo: number, only = false): Record<string, unknown> {
  const ask = `${title}: clay pots or wooden crates?`
  if (only) {
    return { id, title: `${title} ${STAMP}`, titled: true, state: 'working', createdAt: at(60), updatedAt: at(minAgo), tasks: [ids.below],
      messages: [{ id: `tm-${id.slice(3, 11)}`, at: at(60), text: `Order the seeds for the ${title.toLowerCase()}.`, via: 'chat', readAt: at(minAgo), answer: { text: 'Ordering them now.', at: at(minAgo), readAt: at(minAgo) } }] }
  }
  return { id, title: `${title} ${STAMP}`, titled: true, state: 'needs', createdAt: at(60), updatedAt: at(minAgo), needsAt: at(minAgo), tasks: [ids.below], reply: ask, ask,
    options: [{ id: 'o-clay', label: 'Clay pots', recommended: true }, { id: 'o-wood', label: 'Wooden crates' }],
    messages: [{ id: `tm-${id.slice(3, 11)}`, at: at(60), text: `How should the ${title.toLowerCase()} be potted?`, via: 'chat' }] }
}
/** A thread of the task below popped up on the lead: waiting on his choice, or carrying its result for his thread (Acknowledge). */
function popped(id: string, title: string, kind: Kind, minAgo: number): Record<string, unknown> {
  // Beside an approval's thread, its neighbours are of another task below (one the server cannot read), so the approval names only that thread.
  const owner = kind === 'approval' || kind === 'approval-only' ? { task_id: 'mx9other-0001', title: 'mx9other-0001' } : { task_id: ids.below, title: `Repot the seedlings ${STAMP}` }
  const base = { id, title: `${title} ${STAMP}`, titled: true, createdAt: at(60), updatedAt: at(minAgo), owner }
  const ask = `${title}: clay pots or wooden crates?`
  return kind !== 'carries'
    ? { ...base, state: 'needs', needsAt: at(minAgo), reply: ask, ask, options: [{ id: 'o-clay', label: 'Clay pots', recommended: true }, { id: 'o-wood', label: 'Wooden crates' }],
        messages: [{ id: `tm-${id.slice(3, 11)}`, at: at(60), text: `How should the ${title.toLowerCase()} be potted?`, via: 'chat' }] }
    : { ...base, state: 'answered', carries: 'th-0c0000000b1', reply: `The ${title.toLowerCase()} are in clay pots now.`,
        messages: [{ id: `tm-${id.slice(3, 11)}`, at: at(60), text: `Pot the ${title.toLowerCase()}?`, via: 'chat', answer: { text: `The ${title.toLowerCase()} are in clay pots now.`, at: at(minAgo) } }] }
}
/** As the server files his press: no longer a thread popped up here (its owner gone from the row), the node's turn. */
function filedOf(t: Record<string, unknown>, how: 'words' | 'ack' | 'snooze'): Record<string, unknown> {
  const { owner: _o, needsAt: _n, ask: _a, options: _p, carries: _c, ...rest } = t
  return {
    ...rest, state: 'waiting', updatedAt: new Date().toISOString(),
    ...(how === 'ack' ? { closed: { how: 'acked', at: new Date().toISOString(), by: 'human' } } : {}),
    ...(how === 'snooze' ? { snoozed: { until: new Date(Date.now() + 2 * 3600_000).toISOString(), at: new Date().toISOString(), by: 'human' } } : {}),
  }
}

/** The lead's Threads with three popped threads; each write to PRESSED answered as filed, and read so from then on. */
async function serve(page: Page, kind: Kind, opts: { refuse?: number } = {}): Promise<{ writes: () => number }> {
  const approves = kind === 'approval' || kind === 'approval-only'
  let pressed = approves ? waitsOnApproval(PRESSED, 'Basil seedlings', 4, kind === 'approval-only') : popped(PRESSED, 'Basil seedlings', kind, 4)
  let writes = 0
  if (approves) {
    // The invented approval as a server would list it, until he answers it in the page; his answer is
    // answered here as a server files it (the test server never sees the approval or the answer).
    let answered: string | null = null
    await page.route('**/api/v1/approvals**', async (route: Route) => {
      const req = route.request()
      if (req.method() === 'GET') return route.fulfill({ json: { approvals: answered ? [] : [approval()], askMe: true } })
      if (req.method() === 'POST' && req.url().includes(`/${APPROVAL_ID}/`)) {
        writes++
        // His first answers refused (`refuse`), as a server refuses one whose request changed meanwhile.
        if (writes <= (opts.refuse ?? 0)) return route.fulfill({ status: 409, json: { error: 'The seed order changed since it was shown.' } })
        const decision = (req.postDataJSON() as { decision: 'approve' | 'deny' }).decision
        answered = decision
        return route.fulfill({ json: { approval: { ...approval(), status: decision === 'approve' ? 'approved' : 'denied', answer: { decision, at: new Date().toISOString(), mode: 'tap', device: { name: 'Chromium', kind: 'web' } } } } })
      }
      return route.continue()
    })
  }
  const list = () => [popped(ABOVE, 'Tomato seedlings', kind, 2), pressed, popped(NEXT, 'Pepper seedlings', kind, 6)]
  await page.route(`**/api/v1/tasks/${ids.lead}/threads**`, async (route: Route) => {
    const req = route.request()
    const url = new URL(req.url())
    if (req.method() === 'GET' && url.pathname.endsWith('/threads')) {
      const res = await route.fetch()
      const body = await res.json() as { threads?: unknown[] }
      return route.fulfill({ response: res, json: { ...body, threads: [...(body.threads ?? []), ...list()] } })
    }
    const data = req.postDataJSON() as Record<string, unknown> | null
    // His reply or choice on a thread of a task below (replyOnOrgThread).
    if (req.method() === 'POST' && url.pathname.endsWith('/threads') && data?.thread === PRESSED) {
      writes++
      const message = { id: 'tm-0c0his01', at: new Date().toISOString(), text: String(data.text), via: 'chat' }
      pressed = filedOf(pressed, 'words')
      pressed = { ...pressed, messages: [...(pressed.messages as unknown[]), message] }
      return route.fulfill({ json: { thread: pressed, message } })
    }
    if (req.method() === 'PATCH' && url.pathname.endsWith(`/threads/${PRESSED}`)) {
      writes++
      if (data && 'snooze' in data && data.snooze === '') { pressed = popped(PRESSED, 'Basil seedlings', kind, 4); return route.fulfill({ json: { thread: pressed } }) }
      pressed = filedOf(pressed, data && 'snooze' in data ? 'snooze' : 'ack')
      return route.fulfill({ json: { thread: pressed } })
    }
    return route.continue()
  })
  return { writes: () => writes }
}

async function openLeadThreads(page: Page, width: number): Promise<Locator> {
  // A phone has no sidebar: the Org page is opened wide, then the window narrowed (as thread-request-view-qa.spec.ts does).
  await preparePage(page, { width: Math.max(width, 800), height: 900, theme: 'light' }, [...PROD, 'threads_request_view'], [])
  await loadHome(page)
  await page.getByTestId('sidebar-org').click()
  await expect(page.getByTestId('org-page')).toBeVisible()
  const key = `project:${PROJECT.trim().toLowerCase()}`
  await page.locator(`[data-testid="org-channel"][data-key="${key}"]`).click()
  const detail = page.getByTestId('org-detail')
  await expect(detail).toHaveAttribute('data-key', key)
  if ((await detail.getByTestId('org-top').getAttribute('data-view')) !== 'threads') await detail.getByTestId('org-top-threads').click()
  const view = page.getByTestId('org-rail').locator('[data-testid="org-requests"][data-view="list"]')
  await expect(view).toBeVisible({ timeout: 30_000 })
  if (width < 800) await page.setViewportSize({ width, height: 844 })
  return view
}

const oldCard = (view: Locator, id: string) => view.getByTestId('org-request-old').locator(`[data-testid="org-thread"][data-thread-id="${id}"]`)
/** Where a card stands (its top and height, in the page's coordinates, so a scroll of the list moves nothing). */
const placeOf = (card: Locator) => card.evaluate((el) => { const r = el.getBoundingClientRect(); const box = el.closest('.org-requests')!.getBoundingClientRect(); return { top: Math.round(r.top - box.top), height: Math.round(r.height) } })

/** A still of the side panel as he sees it (the section scrolls inside it). */
async function still(page: Page, name: string): Promise<void> {
  fs.mkdirSync(STILLS, { recursive: true })
  await page.getByTestId('org-rail').screenshot({ path: `${STILLS}/${name}.png` })
}

/**
 * Every frame from now for `ms`: how far the card's top and height and the next card's top strayed
 * from where they stood (px), read in the page so no frame between two reads is missed.
 */
async function watchPlace(page: Page, ids: { card: string; next: string }, ms: number): Promise<void> {
  await page.evaluate(([card, next, ms]) => {
    const sel = (id: string) => `[data-testid="org-request-old"] [data-testid="org-thread"][data-thread-id="${id}"]`
    const place = (id: string) => { const el = document.querySelector<HTMLElement>(sel(id)); const box = el?.closest('.org-requests')?.getBoundingClientRect(); const r = el?.getBoundingClientRect(); return el && box && r ? { top: r.top - box.top, height: r.height } : null }
    const a0 = place(card)!
    const b0 = place(next)!
    const w = window as unknown as { __placeDrift?: { card: number; height: number; next: number; gone: number } }
    const d = (w.__placeDrift = { card: 0, height: 0, next: 0, gone: 0 })
    const end = performance.now() + ms
    const tick = () => {
      const a = place(card)
      const b = place(next)
      if (!a || !b) d.gone++
      else { d.card = Math.max(d.card, Math.abs(a.top - a0.top)); d.height = Math.max(d.height, Math.abs(a.height - a0.height)); d.next = Math.max(d.next, Math.abs(b.top - b0.top)) }
      if (performance.now() < end) requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  }, [ids.card, ids.next, ms] as const)
}
const driftOf = (page: Page) => page.evaluate(() => (window as unknown as { __placeDrift: { card: number; height: number; next: number; gone: number } }).__placeDrift)

interface Act { name: string; kind: Kind; writes: boolean; press: (card: Locator, page: Page) => Promise<void>; greys?: (card: Locator) => Locator }
/** His answer greys that approval alone while the card's choice is still his (review M1): drawn as at his press (M2). */
const heldApproval = (card: Locator) => card.locator('[data-testid="thread-approval"][data-approval-held][data-ack-stay-box]')
/** Every key an old card of a task below offers him (the guard over every press kind is the unit test named above). */
const ACTS: readonly Act[] = [
  // An invented approval on the lead's own thread: Approve, Deny, and "Approve, and stop asking me" (the switch's write answered in the page, never made).
  { name: 'approve', kind: 'approval', writes: true, greys: heldApproval, press: async (card) => { await card.getByTestId('thread-approval').getByTestId('approval-approve').click() } },
  { name: 'deny', kind: 'approval', writes: true, greys: heldApproval, press: async (card) => { await card.getByTestId('thread-approval').getByRole('button', { name: 'Deny', exact: true }).click() } },
  { name: 'stop-asking', kind: 'approval', writes: true, greys: heldApproval, press: async (card, page) => {
    await page.route('**/api/config', async (route) => (route.request().method() === 'PUT' ? route.fulfill({ json: { ok: true } }) : route.fallback()))
    await card.getByTestId('thread-approval').getByTestId('approval-stop-asking').click()
  } },
  // Nothing else on the card is his: it greys whole, the approval drawn in it as at his press.
  { name: 'approve-only', kind: 'approval-only', writes: true, press: async (card) => { await card.getByTestId('thread-approval').getByTestId('approval-approve').click() } },
  // From the dialog its title opens (mounted under App, outside the card): the card greys all the same (review M3).
  { name: 'approve-in-dialog', kind: 'approval-only', writes: true, press: async (card, page) => {
    await card.getByTestId('thread-approval').getByTestId('approval-what').click()
    await page.getByTestId('approval-dialog').getByTestId('approval-approve').click()
  } },
  { name: 'option', kind: 'needs', writes: true, press: async (card) => { await card.getByTestId('org-answer-option').filter({ hasText: 'Clay pots' }).click() } },
  { name: 'reply', kind: 'needs', writes: true, press: async (card) => {
    const box = card.getByTestId('org-thread-popped-input').first()
    await box.click()
    await box.pressSequentially('Use the crates by the water butt')
    await card.getByTestId('org-thread-popped-send').first().click()
  } },
  { name: 'acknowledge', kind: 'carries', writes: true, press: async (card) => { await card.getByTestId('org-thread-ack').click() } },
  { name: 'snooze', kind: 'needs', writes: true, press: async (card, page) => {
    await card.getByTestId('org-thread-snooze').click()
    await page.getByTestId('org-thread-snooze-menu').getByRole('button', { name: '2h', exact: true }).click()
  } },
]

for (const width of [800, 390]) {
  for (const a of ACTS) {
    test(`on, ${width} px: ${a.name} on an old card greys it in place for the stay, then it leaves`, async ({ page }) => {
      const served = await serve(page, a.kind)
      const view = await openLeadThreads(page, width)
      const card = oldCard(view, PRESSED)
      await expect(card).toBeVisible({ timeout: 30_000 })
      await card.scrollIntoViewIfNeeded()
      await still(page, `${width}-${a.name}-1-before`)
      await watchPlace(page, { card: PRESSED, next: NEXT }, 4_000)
      await a.press(card, page)
      await expect(a.greys?.(card) ?? card, 'greyed in place').toHaveAttribute(a.greys ? 'data-ack-stay-box' : 'data-ack-stay', '', { timeout: 2_000 })
      if (a.writes) await expect.poll(served.writes, { timeout: 10_000 }).toBeGreaterThan(0)
      await still(page, `${width}-${a.name}-2-pressed`)
      // The server filed it as no card of this section, the node's turn: every frame, the card holds its place and height, and the card below it stays.
      await page.waitForTimeout(4_200)
      const drift = await driftOf(page)
      expect(drift.gone, 'never out of the section').toBe(0)
      expect(drift, 'its place and height, and the card below it (px, every frame for 4 s)').toEqual({ card: 0, height: 0, next: 0, gone: 0 })
      await expect(view.locator(`[data-testid="org-request-group"] [data-thread-id="${PRESSED}"]`), 'never drawn in a group meanwhile').toHaveCount(0)
      await expect(card.getByTestId('thread-ack-stay-label')).toBeVisible()
      // Drawn as at his press, never an empty box (review M2): the request he answered is still there to read.
      if (a.kind !== 'needs' && a.kind !== 'carries') await expect(card.getByTestId('thread-approval').getByTestId('approval-what')).toContainText('Send the seed order')
      if (a.greys) {
        // Only that approval greys: the card's own choice is still his (review M1).
        await expect(card).not.toHaveAttribute('data-ack-stay', '')
        await expect(a.greys(card).getByTestId('thread-ack-stay-label')).toContainText(a.name === 'deny' ? 'Denied' : 'Approved')
      }
      await still(page, `${width}-${a.name}-3-stay`)
      // The stay's end lets it go (the clock moved past it, as thread-ack-stays.spec.ts does).
      expect(await endTimer(page)).toBeGreaterThan(0)
      await expect(card, 'gone from the section once the stay ends').toHaveCount(0, { timeout: 10_000 })
      await still(page, `${width}-${a.name}-4-after`)
    })
  }

  test(`on, ${width} px: after his Approve on a card whose choice is still his, the choice greys it in place`, async ({ page }) => {
    const served = await serve(page, 'approval')
    const view = await openLeadThreads(page, width)
    const card = oldCard(view, PRESSED)
    await expect(card).toBeVisible({ timeout: 30_000 })
    await card.scrollIntoViewIfNeeded()
    await card.getByTestId('thread-approval').getByTestId('approval-approve').click()
    await expect(heldApproval(card)).toBeVisible({ timeout: 2_000 })
    await expect.poll(served.writes, { timeout: 10_000 }).toBe(1)
    const was = await placeOf(card)
    // The lead's own thread: his choice goes to the lead's session as his words (the test server's own path, not the mocked route).
    await card.getByTestId('org-answer-option').filter({ hasText: 'Clay pots' }).click()
    await expect(card.locator('[data-testid="thread-ack-stay-label"]').filter({ hasText: 'Chose' })).toBeVisible({ timeout: 5_000 })
    expect((await placeOf(card)).top).toBe(was.top)
    await still(page, `${width}-approve-then-option`)
  })

  test(`on, ${width} px: an Approve the server refuses says so on the card, which can be pressed again (review M-B)`, async ({ page }) => {
    const served = await serve(page, 'approval-only', { refuse: 1 })
    const view = await openLeadThreads(page, width)
    const card = oldCard(view, PRESSED)
    await expect(card).toBeVisible({ timeout: 30_000 })
    await card.scrollIntoViewIfNeeded()
    const was = await placeOf(card)
    await card.getByTestId('thread-approval').getByTestId('approval-approve').click()
    await expect.poll(served.writes, { timeout: 10_000 }).toBe(1)
    // Refused: never "Approved"; the card is live in its place, the refusal said on it, its keys live.
    await expect(card.getByTestId('thread-approval').locator('.approval-error')).toContainText('changed since it was shown', { timeout: 5_000 })
    await expect(card).not.toHaveAttribute('data-ack-stay', '')
    await expect(card.getByTestId('thread-ack-stay-label')).toHaveCount(0)
    expect((await placeOf(card)).top).toBe(was.top)
    await still(page, `${width}-refused-1-error`)
    await card.getByTestId('thread-approval').getByTestId('approval-approve').click()
    await expect(card).toHaveAttribute('data-ack-stay', '', { timeout: 5_000 })
    await expect(card.getByTestId('thread-ack-stay-label')).toContainText('Approved')
    expect(served.writes()).toBe(2)
    expect((await placeOf(card)).top).toBe(was.top)
    await still(page, `${width}-refused-2-approved`)
  })

  test(`on, ${width} px: "Approve, and stop asking me" whose switch cannot be turned off says so on the greyed card (review M-B)`, async ({ page }) => {
    const served = await serve(page, 'approval-only')
    const view = await openLeadThreads(page, width)
    // After the page's own routes (preparePage routes the config too): the switch's write refused here, never made.
    await page.route('**/api/config', async (route) => (route.request().method() === 'PUT' ? route.fulfill({ status: 500, json: { error: 'The settings file is read only.' } }) : route.fallback()))
    const card = oldCard(view, PRESSED)
    await expect(card).toBeVisible({ timeout: 30_000 })
    await card.scrollIntoViewIfNeeded()
    await card.getByTestId('thread-approval').getByTestId('approval-stop-asking').click()
    await expect.poll(served.writes, { timeout: 10_000 }).toBe(1)
    // Approved (true), greyed whole in place; the switch's failure is read on it, never hidden under the picture.
    await expect(card).toHaveAttribute('data-ack-stay', '', { timeout: 5_000 })
    await expect(card.getByTestId('thread-ack-stay-label')).toContainText('Approved')
    await expect(card.getByTestId('thread-approval').locator('.approval-error')).toContainText('could not be turned off', { timeout: 5_000 })
    // The keys of the approval drawn as at his press are hidden under the grey (review L-d).
    await expect(card.getByTestId('thread-approval').getByTestId('approval-approve')).toBeHidden()
    await still(page, `${width}-stop-asking-failed`)
  })

  test(`on, ${width} px, the real server: his Approve greys the card in place; the node's words after it end the grey, never its place`, async ({ page, request }) => {
    test.skip(width !== 800, 'one walk: the server paths are the same at every width')
    // A real approval from the task below's own session (no route answered in the page).
    const { sessionId } = await send<{ sessionId: string }>(request, 'post', '/api/sessions/quick-start', { cwd: cwdOfRun, message: 'snapshot-clean-turn:Started.', taskId: ids.below })
    const asked = await request.post('/api/v1/approvals', { data: { what: `Send the seed order to the garden centre ${STAMP}`, why: 'The basil needs sowing this week.' }, headers: { 'x-walnut-caller-sid': sessionId } })
    expect(asked.ok(), await asked.text()).toBe(true)
    const askedId = ((await asked.json()) as { approval: { id: string } }).approval.id
    const view = await openLeadThreads(page, width)
    const card = oldCard(view, REAL)
    await expect(card).toBeVisible({ timeout: 30_000 })
    await card.scrollIntoViewIfNeeded()
    await still(page, `${width}-real-1-before`)
    await card.getByTestId('thread-approval').getByTestId('approval-approve').click()
    await expect(card, 'greyed in place').toHaveAttribute('data-ack-stay', '', { timeout: 5_000 })
    await expect(card.getByTestId('thread-ack-stay-label')).toContainText('Approved')
    // Settled on the server: no approval waits on the thread now, and the card is still in the section, greyed.
    await expect.poll(async () => ((await (await request.get('/api/v1/approvals')).json()) as { approvals?: Array<{ id: string }> }).approvals?.some((a) => a.id === askedId) ?? false, { timeout: 15_000 }).toBe(false)
    await page.waitForTimeout(3_000)
    await expect(card).toHaveAttribute('data-ack-stay', '')
    await still(page, `${width}-real-2-stay`)
    // A second approval comes on the card greyed whole: news for him (review M-C). Its grey ends, the card
    // keeps its place, and the new approval is drawn live and answered there.
    // Its place in the section: the old cards' order (the new approval may scroll the list to it: useRevealApprovalThreads).
    const order = () => view.getByTestId('org-request-old').locator('[data-testid="org-thread"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-thread-id')))
    const placed = await order()
    const again = await request.post('/api/v1/approvals', { data: { what: `Pay for the seed order ${STAMP}`, why: 'The garden centre wants it before Friday.' }, headers: { 'x-walnut-caller-sid': sessionId } })
    expect(again.ok(), await again.text()).toBe(true)
    const againId = ((await again.json()) as { approval: { id: string } }).approval.id
    await expect(card, 'the new approval ends its grey').not.toHaveAttribute('data-ack-stay', '', { timeout: 15_000 })
    const fresh = card.locator(`[data-testid="thread-approval"][data-approval-id="${againId}"]`)
    await expect(fresh).toContainText('Pay for the seed order')
    expect(await order(), 'in its place').toEqual(placed)
    await expect(view.locator(`[data-testid="org-request-group"] [data-thread-id="${REAL}"]`)).toHaveCount(0)
    await still(page, `${width}-real-2b-new-approval`)
    await fresh.getByTestId('approval-approve').click()
    await expect(card, 'his Approve of it greys the card again').toHaveAttribute('data-ack-stay', '', { timeout: 5_000 })
    await expect.poll(async () => ((await (await request.get('/api/v1/approvals')).json()) as { approvals?: Array<{ id: string }> }).approvals?.some((a) => a.id === againId) ?? false, { timeout: 15_000 }).toBe(false)
    expect(await order()).toEqual(placed)
    await still(page, `${width}-real-2c-approved-again`)
    // When the stay ends, read while the card still says it (a card live in its place carries no grey to read it from).
    const until = Number(await card.getAttribute('data-ack-until'))
    expect(until).toBeGreaterThan(Date.now())
    // The node writes on the thread (as the session that asked does once told the answer): news for him.
    const lead = (await (await request.get(`/api/tasks/${ids.lead}`)).json()).task?.session_id as string
    const wrote = await request.patch(`/api/v1/tasks/${ids.lead}/threads/${REAL}`, { data: { reply: `Seed order sent ${STAMP}: basil and coriander, here Friday.` }, headers: { 'x-walnut-caller-sid': lead } })
    expect(wrote.ok(), await wrote.text()).toBe(true)
    await expect(card, 'the news ends its grey').not.toHaveAttribute('data-ack-stay', '', { timeout: 15_000 })
    await expect(card, 'drawn live, in its place in the section').toContainText('Seed order sent')
    await expect(view.locator(`[data-testid="org-request-group"] [data-thread-id="${REAL}"]`), 'never drawn in a group meanwhile').toHaveCount(0)
    await still(page, `${width}-real-3-news`)
    // The page's clock moved past the stay's end (as endTimer does).
    await page.evaluate((end) => {
      const w = window as unknown as { __ackReal?: () => number; __ackShift?: number }
      if (!w.__ackReal) { const real = Date.now.bind(Date); w.__ackReal = real; w.__ackShift = 0; Date.now = () => real() + w.__ackShift! }
      w.__ackShift! += Math.max(0, end + 50 - Date.now())
      document.dispatchEvent(new Event('visibilitychange'))
    }, until)
    await expect(card, 'gone from the section once the stay ends').toHaveCount(0, { timeout: 10_000 })
    await still(page, `${width}-real-4-after`)
    // Closed, so the invented approvals of the cases after it go to their own thread (one card per approval: the newest thread).
    const closed = await request.patch(`/api/v1/tasks/${ids.lead}/threads/${REAL}`, { data: { close: 'acked' } })
    expect(closed.ok(), await closed.text()).toBe(true)
  })

  test(`on, ${width} px: the old card's x folds it to one line in its place, and his Undo of a Snooze brings it back live`, async ({ page }) => {
    const served = await serve(page, 'needs')
    const view = await openLeadThreads(page, width)
    const card = oldCard(view, PRESSED)
    await expect(card).toBeVisible({ timeout: 30_000 })
    await card.scrollIntoViewIfNeeded()
    // Snooze, then its Undo: the snooze taken off, the card live again where it was.
    const was = await placeOf(card)
    await card.getByTestId('org-thread-snooze').click()
    await page.getByTestId('org-thread-snooze-menu').getByRole('button', { name: '2h', exact: true }).click()
    await expect(card).toHaveAttribute('data-ack-stay', '', { timeout: 2_000 })
    await expect(card.getByTestId('thread-ack-stay-label')).toContainText('Snoozed')
    await card.getByTestId('thread-ack-stay-undo').click()
    await expect(card).not.toHaveAttribute('data-ack-stay', '', { timeout: 10_000 })
    expect(served.writes()).toBe(2)
    expect((await placeOf(card)).top).toBe(was.top)
    await expect(card.getByTestId('org-answer-option').filter({ hasText: 'Clay pots' })).toBeVisible()
    // Its x: one line in this list, in the same place (it writes nothing).
    await card.getByTestId('org-thread-close').click()
    const line = view.getByTestId('org-request-old').locator(`[data-thread-id="${PRESSED}"]`).first()
    await expect(line).toBeVisible()
    expect((await placeOf(line)).top).toBe(was.top)
    expect(served.writes()).toBe(2)
  })
}
