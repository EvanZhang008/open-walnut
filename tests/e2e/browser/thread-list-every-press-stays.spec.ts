/**
 * The Threads list (threads_request_view off, the screen in use today) with production's flags: his
 * Follow up and his Snooze grey the card in place for the whole stay, its height and the card below it
 * unmoved every frame for 4 s, while the server files the press (the node's turn; put aside till later);
 * only the stay's end lets the card go, as his Acknowledge does (the user, 2026-12-10: every card he
 * acted on stays where it is, greyed, the list not jumping; web/src/components/org/OrgThreads.tsx passes
 * useAckStay `every`). Snooze's Undo brings the card back live in its place, its keys taking a press; on
 * a card snoozed already, the Undo of a new time puts the old time back. His Approve greys only that
 * approval, the card's Follow up still his (`approvalAlone`). A Follow up that does not go leaves the
 * card live, its words back, no height held; sent again, it greys. Walked with real
 * clicks at 800 and 390 px on invented garden threads of a lead, every write to the real test server
 * (the approval alone answered in the page). The guard over the option is
 * tests/web/thread-list-stay-every-guard.test.ts. Never production.
 */
import { expect, test, type Locator, type Page, type Route, type WebSocketRoute } from '@playwright/test'
import fs from 'node:fs'
import { discoverBrowserFixture } from './codex-test-audit'
import { removeTask, send } from './thread-reply-card-helpers'
import { PROD, cardSel, endTimer, openCard, preparePage, resting } from './thread-leave-stay-helpers'
import { loadHome } from './draft-helpers'
import { holdApprovalsLock } from './approvals-lock'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const STILLS = process.env.OLDLIST_STILLS ?? 'test-results/thread-list-every-press'
const made: string[] = []
type How = 'follow-up' | 'snooze' | 'snooze-undo' | 'resnooze' | 'approval' | 'follow-fail'
const WIDTHS = [800, 390] as const
const HOWS: readonly How[] = ['follow-up', 'snooze', 'snooze-undo', 'resnooze', 'approval', 'follow-fail']
/** Threads he acknowledged, their answers read: the card's own Follow up field, no box of its own. */
const FOLLOWS: ReadonlySet<How> = new Set(['follow-up', 'approval', 'follow-fail'])
/** Leads whose session his words go to (a Follow up, a choice). */
const SESSIONS: ReadonlySet<How> = new Set(['follow-up', 'snooze-undo', 'approval', 'follow-fail'])
const leads = new Map<string, { project: string; lead: string; below: string; ids: [string, string, string]; until?: string }>()
const keyOf = (width: number, how: How) => `${width}-${how}`

test.describe.configure({ mode: 'default' })
test.setTimeout(300_000)
// Its approval case serves the approvals routes in the page: the corner is each test's alone meanwhile.
holdApprovalsLock('test')

test.beforeAll(async ({ request }) => {
  test.setTimeout(600_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  const { walnutHome, fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  const now = Date.now()
  const at = (minAgo: number) => new Date(now - minAgo * 60_000).toISOString()
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  let i = 0
  for (const width of WIDTHS) {
    for (const how of HOWS) {
      i++
      const project = `Orchard ${how} ${width} ${STAMP}`
      const below = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Orchard work ${i} ${STAMP}`, project, source: 'local' })).task.id
      made.push(below)
      const lead = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: project })).task.id
      made.push(lead)
      const id = (n: number) => `th-${`0f${i}a${n}`.padStart(12, '0')}`
      const tm = (n: number) => `tm-${`0f${i}b${n}`.padStart(8, '0')}`
      const trees = ['apple tree', 'pear tree', 'plum tree']
      // Follow up: three threads he acknowledged, their answers read (the card's own Follow up field, no box of its own),
      // the middle one's work the task an approval comes from (kind 'approval');
      // Snooze: three threads waiting on his choice, the last two snoozed already (kind 'resnooze').
      const until = (h: number) => new Date(now + h * 3600_000).toISOString()
      const threads = trees.map((tree, n) => FOLLOWS.has(how)
        ? { id: id(n), title: `The ${tree} ${STAMP}`, titled: true, state: 'answered', createdAt: at(90 - n), updatedAt: at(30 + n), ackedAt: at(20),
            ...(how === 'approval' && n === 1 ? { tasks: [below] } : {}),
            messages: [{ id: tm(n), at: at(60), text: `Is the ${tree} pruned?`, via: 'chat', readAt: at(20), answer: { text: `The ${tree} is pruned; the cuts are sealed.`, at: at(30 + n), readAt: at(20) } }] }
        : { id: id(n), title: `The ${tree} ${STAMP}`, titled: true, state: 'needs', createdAt: at(90 - n), updatedAt: at(10 + n), needsAt: at(10 + n),
            reply: `Prune the ${tree} this week or after the frost?`, ask: `Prune the ${tree} this week or after the frost?`,
            options: [{ id: 'o-now', label: 'This week', recommended: true }, { id: 'o-later', label: 'After the frost' }],
            ...(how === 'resnooze' && n > 0 ? { snoozed: { until: until(4 + n), at: at(1), by: 'human' } } : {}),
            messages: [{ id: tm(n), at: at(60), text: `When should the ${tree} be pruned?`, via: 'chat' }] })
      fs.writeFileSync(`${walnutHome}/org/threads/${lead}.json`, JSON.stringify({ version: 1, taskId: lead, threads }))
      // The lead's session, which his Follow up and his choice are sent to.
      if (SESSIONS.has(how)) await send(request, 'post', '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: 'snapshot-clean-turn:Started.', taskId: lead })
      leads.set(keyOf(width, how), { project, lead, below, ids: [id(0), id(1), id(2)], ...(how === 'resnooze' ? { until: until(5) } : {}) })
    }
  }
  for (const [k, l] of leads) {
    if (!SESSIONS.has(k.slice(k.indexOf('-') + 1) as How)) continue
    await expect.poll(async () => (await (await request.get(`/api/tasks/${l.lead}`)).json()).task?.session_id ?? '', { timeout: 90_000 }).not.toBe('')
  }
  fs.mkdirSync(STILLS, { recursive: true })
})

test.afterAll(async ({ request }) => {
  for (const id of made) await removeTask(request, id)
})

async function open(page: Page, width: number, how: How): Promise<{ rail: Locator; ids: [string, string, string]; lead: string; below: string; until?: string }> {
  const l = leads.get(keyOf(width, how))!
  // A phone has no sidebar: the Org page is opened wide, then the window narrowed (as thread-request-view-qa.spec.ts does).
  await preparePage(page, { width: Math.max(width, 800), height: 900, theme: 'light' }, PROD, ['threads_request_view'])
  await loadHome(page)
  await page.getByTestId('sidebar-org').click()
  await expect(page.getByTestId('org-page')).toBeVisible()
  const key = `project:${l.project.trim().toLowerCase()}`
  await page.locator(`[data-testid="org-channel"][data-key="${key}"]`).click()
  const detail = page.getByTestId('org-detail')
  await expect(detail).toHaveAttribute('data-key', key)
  if ((await detail.getByTestId('org-top').getAttribute('data-view')) !== 'threads') await detail.getByTestId('org-top-threads').click()
  const rail = page.getByTestId('org-rail')
  await expect(rail.getByTestId('org-thread-groups')).toBeVisible({ timeout: 30_000 })
  await expect(rail.getByTestId('org-requests'), 'the Threads list, not the new screen').toHaveCount(0)
  // Threads he acknowledged are drawn in a group that starts folded: he opens it, as he would.
  await expect(rail.locator('[data-testid="org-thread-group"]').first()).toBeVisible({ timeout: 30_000 })
  await page.waitForTimeout(1_000)
  await reveal(page, rail, l.ids[1])
  await resting(page, rail)
  if (width < 800) await page.setViewportSize({ width, height: 844 })
  return { rail, ids: l.ids, lead: l.lead, below: l.below, ...(l.until ? { until: l.until } : {}) }
}

/** The card `id` brought into sight, as he would: the snoozed list opened, else each folded group in turn. */
async function reveal(page: Page, rail: Locator, id: string): Promise<void> {
  const card = page.locator(cardSel(id))
  const snoozed = rail.getByTestId('org-threads-snoozed')
  if (!(await card.count()) && (await snoozed.count()) && !(await rail.getByTestId('org-thread-list-snoozed').count())) await snoozed.click()
  for (let i = 0; i < 6 && !(await card.count()); i++) {
    const folded = rail.locator('[data-testid="org-thread-group"][data-open="false"]')
    if (!(await folded.count())) break
    await folded.nth(Math.min(i, (await folded.count()) - 1)).getByRole('button').first().click()
    await page.waitForTimeout(300)
  }
  await expect(card).toBeVisible({ timeout: 30_000 })
}

/** A still of the side panel as he sees it. */
async function still(page: Page, name: string): Promise<void> {
  await page.getByTestId('org-rail').screenshot({ path: `${STILLS}/${name}.png` })
}

/**
 * Every frame from now for `ms`: how far the card's top and height and the next card's top strayed from
 * where they stood (px, in the list's content, so a scroll moves nothing), read in the page.
 */
async function watchPlace(page: Page, card: string, next: string, ms: number): Promise<void> {
  await page.evaluate(([card, next, ms, sel]) => {
    const scroller = (el: Element): Element => { let s = el.parentElement; while (s && !/auto|scroll/.test(getComputedStyle(s).overflowY)) s = s.parentElement; return s ?? document.documentElement }
    const place = (id: string) => {
      const el = document.querySelector<HTMLElement>(sel.replace('ID', id))
      if (!el) return null
      const box = scroller(el)
      const r = el.getBoundingClientRect()
      return { top: r.top - box.getBoundingClientRect().top + box.scrollTop, height: r.height }
    }
    const a0 = place(card)!
    const b0 = place(next)!
    const d = ((window as unknown as { __drift: Record<string, number> }).__drift = { card: 0, height: 0, next: 0, gone: 0 })
    const end = performance.now() + ms
    const tick = () => {
      const a = place(card)
      const b = place(next)
      if (!a || !b) d.gone++
      else { d.card = Math.max(d.card, Math.round(Math.abs(a.top - a0.top))); d.height = Math.max(d.height, Math.round(Math.abs(a.height - a0.height))); d.next = Math.max(d.next, Math.round(Math.abs(b.top - b0.top))) }
      if (performance.now() < end) requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  }, [card, next, ms, cardSel('ID')] as const)
}
const driftOf = (page: Page) => page.evaluate(() => (window as unknown as { __drift: Record<string, number> }).__drift)

async function snooze(page: Page, card: Locator): Promise<void> {
  await card.getByTestId('org-thread-snooze').click()
  await page.getByTestId('org-thread-snooze-menu').getByRole('button', { name: '2h', exact: true }).click()
}

for (const width of WIDTHS) {
  for (const how of ['follow-up', 'snooze'] as const) {
    test(`${width} px: his ${how === 'follow-up' ? 'Follow up' : 'Snooze'} greys the card in place for the stay, then it leaves`, async ({ page, request }) => {
      const { ids: [, pressed, next], lead } = await open(page, width, how)
      // A card of Waiting is drawn as one line: he shows it whole first.
      const card = await openCard(page, pressed)
      // The group it is drawn in at his press: it stays there for the stay, and leaves it after.
      const from = await card.evaluate((el) => el.closest<HTMLElement>('[data-testid="org-thread-group"]')!.dataset.group!)
      const inFrom = page.locator(`[data-testid="org-thread-group"][data-group="${from}"] [data-testid="org-thread"][data-thread-id="${pressed}"]:not([data-copy])`)
      await still(page, `${width}-${how}-1-before`)
      if (how === 'follow-up') {
        const field = card.getByTestId('org-thread-follow-input')
        await field.click()
        await field.pressSequentially('Did the frost get the buds?')
        // His press is the send: from it on nothing moves, the box keeping the height his words gave it.
        await watchPlace(page, pressed, next, 4_000)
        await card.getByTestId('org-thread-follow-send').click()
      } else {
        await watchPlace(page, pressed, next, 4_000)
        await snooze(page, card)
      }
      await expect(inFrom, 'greyed in place, in its group').toHaveAttribute('data-ack-stay', '', { timeout: 2_000 })
      await still(page, `${width}-${how}-2-pressed`)
      // The server filed it: every frame, the card holds its place and height, and the card below it stays.
      await page.waitForTimeout(4_200)
      expect(await driftOf(page), 'its place and height, and the card below it (px, every frame for 4 s)').toEqual({ card: 0, height: 0, next: 0, gone: 0 })
      await expect(card.getByTestId('thread-ack-stay-label')).toContainText(how === 'follow-up' ? 'Replied' : 'Snoozed')
      // Filed on the server as he pressed it.
      const row = async () => ((await (await request.get(`/api/v1/tasks/${lead}/threads`)).json()) as { threads: Array<{ id: string; snoozed?: unknown; messages: Array<{ text: string }> }> }).threads.find((t) => t.id === pressed)
      if (how === 'snooze') await expect.poll(async () => !!(await row())?.snoozed, { timeout: 10_000 }).toBe(true)
      else await expect.poll(async () => (await row())?.messages.some((m) => m.text.includes('frost get the buds')) ?? false, { timeout: 15_000 }).toBe(true)
      await still(page, `${width}-${how}-3-stay`)
      // The stay's end lets it go (the clock moved past it, as thread-ack-stays.spec.ts does).
      expect(await endTimer(page)).toBeGreaterThan(0)
      await expect(inFrom, 'it leaves its group once the stay ends').toHaveCount(0, { timeout: 10_000 })
      await page.waitForTimeout(800)
      await still(page, `${width}-${how}-4-after`)
    })
  }

  test(`${width} px: his Undo of a Snooze brings the card back live in its place`, async ({ page, request }) => {
    const { ids: [, pressed], lead } = await open(page, width, 'snooze-undo')
    const card = page.locator(cardSel(pressed))
    await card.evaluate((el) => el.scrollIntoView({ block: 'center' }))
    // Where it stands in the list's content (a scroll of the list moves nothing).
    const placeOf = () => card.evaluate((el) => {
      let s = el.parentElement
      while (s && !/auto|scroll/.test(getComputedStyle(s).overflowY)) s = s.parentElement
      const box = s ?? document.documentElement
      return Math.round(el.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop)
    })
    const was = await placeOf()
    await snooze(page, card)
    await expect(card).toHaveAttribute('data-ack-stay', '', { timeout: 2_000 })
    await expect(card.getByTestId('thread-ack-stay-label')).toContainText('Snoozed')
    await still(page, `${width}-snooze-undo-1-stay`)
    await card.getByTestId('thread-ack-stay-undo').click()
    await expect(card, 'live again').not.toHaveAttribute('data-ack-stay', '', { timeout: 10_000 })
    expect(await placeOf(), 'in its place').toBe(was)
    const row = async () => ((await (await request.get(`/api/v1/tasks/${lead}/threads`)).json()) as { threads: Array<{ id: string; snoozed?: unknown }> }).threads.find((t) => t.id === pressed)
    await expect.poll(async () => !!(await row())?.snoozed, { timeout: 10_000 }).toBe(false)
    await still(page, `${width}-snooze-undo-2-back`)
    // Usable: his choice on it is pressed, and it greys in place saying what he chose.
    await card.getByTestId('org-answer-option').filter({ hasText: 'This week' }).click()
    await expect(card).toHaveAttribute('data-ack-stay', '', { timeout: 5_000 })
    await expect(card.getByTestId('thread-ack-stay-label')).toContainText('Chose')
    expect(await placeOf(), 'in its place').toBe(was)
  })

  test(`${width} px: a new time on a card snoozed already, then Undo: the old time is back, never no snooze (review M1)`, async ({ page, request }) => {
    const { ids: [, pressed, next], lead, until } = await open(page, width, 'resnooze')
    const card = await openCard(page, pressed)
    await expect(card.getByTestId('org-thread-snooze')).toHaveAttribute('data-snoozed', 'true')
    await watchPlace(page, pressed, next, 2_000)
    await snooze(page, card)
    await expect(card).toHaveAttribute('data-ack-stay', '', { timeout: 2_000 })
    const row = async () => ((await (await request.get(`/api/v1/tasks/${lead}/threads`)).json()) as { threads: Array<{ id: string; snoozed?: { until: string } }> }).threads.find((t) => t.id === pressed)
    // Filed at the new time (2h, sooner than the old 5h).
    await expect.poll(async () => Date.parse((await row())?.snoozed?.until ?? '0') < Date.parse(until!) - 3600_000, { timeout: 10_000 }).toBe(true)
    await page.waitForTimeout(2_200)
    expect(await driftOf(page), 'its place and height, and the card below it (px, every frame for 2 s)').toEqual({ card: 0, height: 0, next: 0, gone: 0 })
    await still(page, `${width}-resnooze-1-stay`)
    await card.getByTestId('thread-ack-stay-undo').click()
    await expect(card, 'live again').not.toHaveAttribute('data-ack-stay', '', { timeout: 10_000 })
    await expect.poll(async () => (await row())?.snoozed?.until ?? 'none', { timeout: 10_000 }).toBe(until)
    await expect(card.getByTestId('org-thread-snooze'), 'still snoozed, in the snoozed list').toHaveAttribute('data-snoozed', 'true')
    await still(page, `${width}-resnooze-2-back`)
  })

  test(`${width} px: his Approve greys only that approval; his Follow up on the same card then greys it (review M3)`, async ({ page }) => {
    const l = leads.get(keyOf(width, 'approval'))!
    const APPROVAL = `ap-0f${width}00000001`.slice(0, 15)
    const approval = () => ({
      id: APPROVAL, what: `Order the grafting wax ${STAMP}`, digest: 'dg-0f00000001', mode: 'tap', status: 'pending',
      requester: { host: '__local__', taskId: l.below, taskTitle: `Orchard work ${STAMP}` }, context: { why: 'The pear tree is grafted on Friday.' },
      createdAt: new Date(Date.now() - 60_000).toISOString(), expiresAt: new Date(Date.now() + 3600_000).toISOString(),
    })
    // The invented approval as a server lists it, until he answers it; his answer counted and answered as a server files it.
    let answered: string | null = null
    let answers = 0
    await page.route('**/api/v1/approvals**', async (route: Route) => {
      const req = route.request()
      if (req.method() === 'GET') return route.fulfill({ json: { approvals: answered ? [] : [approval()], askMe: true } })
      if (req.method() === 'POST' && req.url().includes(`/${APPROVAL}/`)) {
        answers++
        const decision = (req.postDataJSON() as { decision: 'approve' | 'deny' }).decision
        answered = decision
        return route.fulfill({ json: { approval: { ...approval(), status: decision === 'approve' ? 'approved' : 'denied', answer: { decision, at: new Date().toISOString(), mode: 'tap', device: { name: 'Chromium', kind: 'web' } } } } })
      }
      return route.continue()
    })
    const { ids: [, pressed, next] } = await open(page, width, 'approval')
    const card = await openCard(page, pressed)
    await expect(card.getByTestId('thread-approval').getByTestId('approval-what')).toContainText('Order the grafting wax', { timeout: 15_000 })
    await card.getByTestId('thread-approval').getByTestId('approval-approve').click()
    const held = card.locator('[data-testid="thread-approval"][data-approval-held][data-ack-stay-box]')
    await expect(held, 'that approval greyed').toBeVisible({ timeout: 2_000 })
    await expect(held.getByTestId('thread-ack-stay-label')).toContainText('Approved')
    await expect(card, 'the card still his').not.toHaveAttribute('data-ack-stay', '')
    await expect.poll(() => answers, { timeout: 10_000 }).toBe(1)
    await still(page, `${width}-approval-1-approved`)
    // His Follow up on the same card: the card greys whole in place.
    const field = card.getByTestId('org-thread-follow-input')
    await field.click()
    await field.pressSequentially('Is the grafting wax enough for both trees?')
    await watchPlace(page, pressed, next, 3_000)
    await card.getByTestId('org-thread-follow-send').click()
    await expect(card, 'his Follow up greys it in place').toHaveAttribute('data-ack-stay', '', { timeout: 5_000 })
    await expect(card.getByTestId('thread-ack-stay-label').filter({ hasText: 'Replied' })).toBeVisible()
    await page.waitForTimeout(3_200)
    expect(await driftOf(page), 'its place and height, and the card below it (px, every frame for 3 s)').toEqual({ card: 0, height: 0, next: 0, gone: 0 })
    expect(answers, 'the approval answered once').toBe(1)
    await still(page, `${width}-approval-2-followed`)
  })

  test(`${width} px: a Follow up that does not go leaves the card live with his words; sent again, it greys`, async ({ page }) => {
    const WORDS = `Did the hail bruise the pears ${STAMP}?`
    // His words' send refused by the server while `refusing` (the session:send RPC answered not ok), as a node that cannot take them refuses it.
    let refusing = true
    let refused = 0
    await page.routeWebSocket(/\/ws(\?|$)/, (ws: WebSocketRoute) => {
      const server = ws.connectToServer()
      ws.onMessage((message) => {
        const text = typeof message === 'string' ? message : message.toString('utf8')
        let frame: { type?: string; id?: string; method?: string } | null = null
        try { frame = JSON.parse(text) } catch { /* not JSON */ }
        if (refusing && frame?.type === 'req' && frame.method === 'session:send' && frame.id && text.includes(WORDS.slice(0, 24))) {
          refused++
          ws.send(JSON.stringify({ type: 'res', id: frame.id, ok: false, error: 'The node refused the message.' }))
          return
        }
        server.send(message)
      })
    })
    const { ids: [, pressed] } = await open(page, width, 'follow-fail')
    const card = await openCard(page, pressed)
    const field = card.getByTestId('org-thread-follow-input')
    await field.click()
    await field.pressSequentially(WORDS)
    await card.getByTestId('org-thread-follow-send').click()
    await expect.poll(() => refused, { timeout: 10_000 }).toBe(1)
    await expect(card, 'not sent: live').not.toHaveAttribute('data-ack-stay', '', { timeout: 5_000 })
    await expect(field, 'his words back in the box').toHaveValue(WORDS)
    expect(await card.getByTestId('reply-composer').first().evaluate((el) => (el as HTMLElement).style.minHeight), 'no height held').toBe('')
    await still(page, `${width}-follow-fail-1-refused`)
    refusing = false
    await card.getByTestId('org-thread-follow-send').click()
    await expect(card, 'sent: greyed in place').toHaveAttribute('data-ack-stay', '', { timeout: 5_000 })
    await still(page, `${width}-follow-fail-2-sent`)
  })
}
