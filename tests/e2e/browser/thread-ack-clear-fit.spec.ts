/**
 * Clear all (experiment threads_ack_clear, web/src/components/org/stay-label.tsx StayLabel `clear`)
 * fits every greyed label of the Threads list it is drawn on, at the two widths the list is used at:
 * the Org page's side rail at its narrowest (OrgNodeDetail.tsx RAIL_MIN_PX, 300 px) and the rail laid
 * above the chat on a node narrower than RAIL_SIDE_MIN_WIDTH, where it takes the node's whole width
 * (a 1000 px window: about 600 px). On a lead's invented garden threads, with real clicks:
 * a card he acknowledged (greyed whole, Undo), one box of a card with two (greyed at its row's end,
 * Undo), a decision he chose on (no Undo), a card its node closed as finished (Reopen, no Undo), and
 * an approval he answered on a card still his (greyed alone, at its row's end, no Undo); the card he
 * acknowledged draws its Clear all in its tools row, beside Snooze and the menu, none over another. For each
 * label: the label and every key in it inside its card, overlapping no other visible thing on the
 * card, and nothing on the card pushed past the card's edge. A place where Clear all does not fit
 * draws none (tests/web/ack-clear-guard.test.ts EXEMPT says why), and the card-level label of the
 * same list still offers it. Stills of each, light theme, in test-results/ackclear-fit.
 *
 * And his Clear all on a card his choice greyed in Needs you, whose real group is now another (the
 * groups it may go to opened, so it lands on screen): the card goes with no "Moved to" line where it
 * stood (thread-moves.ts releasedBetween; 2026-12-11, measured on the deployed build: the line went 6 s
 * after his press and every card below moved up 38 px per line). The line would be drawn in the commit
 * the card leaves, so none there and none at rest is the whole check. Never production.
 */
import fs from 'node:fs'
import { expect, test, type Locator, type Page, type Route } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { removeTask, send } from './thread-reply-card-helpers'
import { PROD, cardSel, openCard, resting } from './thread-leave-stay-helpers'
import { loadHome } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { pinPageFlags } from './page-flags'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { holdApprovalsLock } from './approvals-lock'
import { CLEAR_ALL_WORD } from '../../../web/src/components/org/stay-words'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
// The rail's floor and the key its width is kept under, read from the app's own layout (OrgNodeDetail.tsx
// RAIL_MIN_PX, railWidthKey of a lead that is not main): the component itself is not loaded here.
const NODE_DETAIL = fs.readFileSync('web/src/components/org/OrgNodeDetail.tsx', 'utf8')
const RAIL_MIN_PX = Number(/export const RAIL_MIN_PX = (\d+);/.exec(NODE_DETAIL)![1])
const RAIL_KEY = `${/railWidthKey = [^\n]*`(open-walnut-org-rail-w-)\$\{/.exec(NODE_DETAIL)![1]}vp`
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const SHOTS = process.env.ACKCLEAR_FIT_SHOTS ?? 'test-results/ackclear-fit'
/** The rail at its narrowest beside the chat (a 1280 px window, its stored width under the floor), and above the chat on a 1000 px window. */
const WIDTHS = [{ name: 'rail', window: 1280 }, { name: 'pane', window: 1000 }] as const
type Kind = 'card' | 'box' | 'choice' | 'node-closed' | 'approval'
const KINDS: readonly Kind[] = ['card', 'box', 'choice', 'node-closed', 'approval']
/**
 * Where Clear all is not drawn, as tests/web/ack-clear-guard.test.ts EXEMPT lists them. `card` is pressed
 * on its only box's Acknowledge, so its label stands in that box's foot (ack-stay.ts cardLabelBox), the
 * place a box's label goes without Clear all; that card draws its Clear all in its own tools row, the
 * row of Snooze (stay-label.tsx CardStayTools), measured there.
 */
const NO_CLEAR: ReadonlySet<Kind> = new Set<Kind>(['box', 'node-closed'])
const leads = new Map<string, { project: string; lead: string; below: string; sid: string; ids: Record<Kind, string> }>()
/** The lead whose greyed choice Clear all lets go: the card he presses, the cards beside it, and a card in each folded group it may go to. */
const CLEAR = { name: 'clear', window: 1280 } as const
const cleared = { project: '', lead: '', sid: '', pressed: '', beside: [] as string[] }
const made: string[] = []
let walnutHome = ''
let restore: RestoreServerFlags | null = null

test.describe.configure({ mode: 'default' })
test.setTimeout(300_000)
// The approval is served in the page: the corner is each test's alone meanwhile.
holdApprovalsLock('test')

test.beforeAll(async ({ request }) => {
  test.setTimeout(400_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  const fixture = await discoverBrowserFixture(TEST_PORT)
  walnutHome = fixture.walnutHome
  // The server records each press for its Undo only while greyed cards stay; the node's close needs its switch.
  restore = await holdServerFlags(request, walnutHome, { threads_ack_stays: true, threads_node_closes_finished: true })
  const now = Date.now()
  const at = (minAgo: number) => new Date(now - minAgo * 60_000).toISOString()
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  for (const [i, w] of WIDTHS.entries()) {
    const project = `Allotment fit ${w.name} ${STAMP}`
    const below = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Shed work ${i} ${STAMP}`, project, source: 'local' })).task.id
    made.push(below)
    const lead = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: project })).task.id
    made.push(lead)
    const id = (k: number) => `th-${`0c${i}a${k}`.padStart(12, '0')}`
    const tm = (k: number) => `tm-${`0c${i}b${k}`.padStart(12, '0')}`
    const answered = (k: number, topic: string, extra: Record<string, unknown> = {}) => ({
      id: id(k), title: `The ${topic} ${STAMP}`, titled: true, state: 'answered', createdAt: at(60 + k), updatedAt: at(2 + k), ...extra,
      messages: [{ id: tm(k), at: at(30 + k), text: `How is the ${topic} doing?`, via: 'chat', readsNothing: true,
        answer: { text: `The ${topic} is checked: all fine, nothing else is needed this week.`, at: at(2 + k) } }],
    })
    const threads = [
      answered(0, 'compost heap'),
      // Two unread answers, a box each with its own Acknowledge.
      { id: id(1), title: `The rain barrel ${STAMP}`, titled: true, state: 'answered', createdAt: at(70), updatedAt: at(1),
        messages: [
          { id: tm(1), at: at(40), text: 'How full is the rain barrel?', via: 'chat', readsNothing: true, answer: { text: 'About half full after the night\'s rain.', at: at(38) } },
          { id: `${tm(1)}b`, at: at(39), text: 'And is its lid tight?', via: 'chat', readsNothing: true, answer: { text: 'Tight; the hinge was oiled.', at: at(1) } },
        ] },
      { id: id(2), title: `The seed order ${STAMP}`, titled: true, state: 'needs', createdAt: at(80), updatedAt: at(10), needsAt: at(10),
        reply: 'Order the seeds this week or next?', ask: 'Order the seeds this week or next?',
        options: [{ id: 'o-now', label: 'This week', recommended: true }, { id: 'o-later', label: 'Next week' }],
        messages: [{ id: tm(2), at: at(60), text: 'When should the seeds be ordered?', via: 'chat' }] },
      answered(3, 'garden gate'),
      answered(4, 'shed roof', { tasks: [below] }),
    ]
    fs.writeFileSync(`${walnutHome}/org/threads/${lead}.json`, JSON.stringify({ version: 1, taskId: lead, threads }))
    // The lead's session: his choice goes to it, and the node's close comes from it.
    await send(request, 'post', '/api/sessions/quick-start', { cwd: `${fixture.fixtureRoot}/projects/walnut`, message: 'snapshot-clean-turn:Started.', taskId: lead })
    leads.set(w.name, { project, lead, below, sid: '', ids: { card: id(0), box: id(1), choice: id(2), 'node-closed': id(3), approval: id(4) } })
  }
  {
    const project = `Allotment clear ${STAMP}`
    cleared.project = project
    // A project with work in it gets a lead.
    made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Bed work ${STAMP}`, project, source: 'local' })).task.id)
    cleared.lead = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: project })).task.id
    made.push(cleared.lead)
    const id = (k: number) => `th-${`0c9a${k}`.padStart(12, '0')}`
    const ask = (k: number, topic: string) => ({
      id: id(k), title: `The ${topic} ${STAMP}`, titled: true, state: 'needs', createdAt: at(80 - k), updatedAt: at(10 - k), needsAt: at(10 - k),
      reply: `Plant the ${topic} this week or next?`, ask: `Plant the ${topic} this week or next?`,
      options: [{ id: 'o-now', label: 'This week', recommended: true }, { id: 'o-later', label: 'Next week' }],
      messages: [{ id: `tm-${`0c9b${k}`.padStart(12, '0')}`, at: at(60 - k), text: `When should the ${topic} go in?`, via: 'chat' }],
    })
    const plain = (k: number, topic: string, state: string) => ({ id: id(k), title: `The ${topic} ${STAMP}`, titled: true, state, createdAt: at(90 - k), updatedAt: at(20 - k),
      messages: [{ id: `tm-${`0c9b${k}`.padStart(12, '0')}`, at: at(50 - k), text: `Please see to the ${topic}.`, via: 'chat' }] })
    const threads = [ask(0, 'bean rows'), ask(1, 'pea sticks'), ask(2, 'leek bed'), ask(3, 'onion sets'), plain(4, 'mulch run', 'working'), plain(5, 'hose reel', 'pending')]
    fs.writeFileSync(`${walnutHome}/org/threads/${cleared.lead}.json`, JSON.stringify({ version: 1, taskId: cleared.lead, threads }))
    await send(request, 'post', '/api/sessions/quick-start', { cwd: `${fixture.fixtureRoot}/projects/walnut`, message: 'snapshot-clean-turn:Started.', taskId: cleared.lead })
    cleared.pressed = id(0)
    cleared.beside = [id(1), id(2), id(3)]
    await expect.poll(async () => (cleared.sid = (await (await request.get(`/api/tasks/${cleared.lead}`)).json()).task?.session_id ?? ''), { timeout: 90_000 }).not.toBe('')
  }
  for (const l of leads.values()) {
    await expect.poll(async () => (l.sid = (await (await request.get(`/api/tasks/${l.lead}`)).json()).task?.session_id ?? ''), { timeout: 90_000 }).not.toBe('')
  }
  fs.mkdirSync(SHOTS, { recursive: true })
})

test.afterAll(async ({ request }) => {
  await restore?.(request)
  for (const id of made) await removeTask(request, id)
})

/** One greyed label as drawn: its box and its card's, whether it and its keys stay inside the card, what visible thing it overlaps, what on the card is pushed past its edge. */
async function fit(slot: Locator): Promise<{ label: number; card: number; inside: boolean; overlaps: string[]; pushed: string[]; keys: string[] }> {
  return slot.evaluate((el) => {
    const card = el.closest<HTMLElement>('[data-testid="org-thread"]')!
    const r = el.getBoundingClientRect()
    const c = card.getBoundingClientRect()
    const within = (b: DOMRect) => b.left >= c.left - 0.5 && b.right <= c.right + 0.5
    const name = (e: Element) => `${e.tagName.toLowerCase()}${e.getAttribute('data-testid') ? `[${e.getAttribute('data-testid')}]` : ''} "${(e.textContent ?? '').trim().slice(0, 24)}"`
    const shown = (e: Element) => { const s = getComputedStyle(e); return s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) > 0 }
    // The things a person sees on the card: an element with words of its own, a key, a field, an icon.
    const things = Array.from(card.querySelectorAll('*')).filter((e) => !el.contains(e) && !e.contains(el) && shown(e)
      && (e.matches('button, input, textarea, svg, img') || Array.from(e.childNodes).some((n) => n.nodeType === 3 && (n.textContent ?? '').trim())))
      .filter((e) => !e.closest('svg') || e.tagName.toLowerCase() === 'svg')
    const overlaps = things.filter((e) => {
      const b = e.getBoundingClientRect()
      return b.width > 0 && b.height > 0 && Math.min(r.right, b.right) - Math.max(r.left, b.left) > 1 && Math.min(r.bottom, b.bottom) - Math.max(r.top, b.top) > 1
    }).map(name)
    const pushed = things.filter((e) => { const b = e.getBoundingClientRect(); return b.width > 0 && !within(b) }).map(name)
    const keys = Array.from(el.querySelectorAll('button'))
    return { label: r.width, card: c.width, inside: within(r) && keys.every((k) => within(k.getBoundingClientRect())), overlaps, pushed, keys: keys.map((k) => (k.textContent ?? '').trim()) }
  })
}

async function open(page: Page, w: { name: string; window: number }, l: { project: string; ids: { card: string } } = leads.get(w.name)!): Promise<{ rail: Locator }> {
  await page.setViewportSize({ width: w.window, height: 900 })
  await isolateUiPrefs(page)
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'no-preference' })
  // The side rail's stored width under its floor: it is drawn at RAIL_MIN_PX.
  await page.addInitScript(([key]) => { try { localStorage.setItem('walnut.motion', 'full'); localStorage.setItem('open-walnut-theme', 'light'); localStorage.setItem(key!, '10') } catch { /* storage blocked */ } }, [RAIL_KEY])
  await pinPageFlags(page, [...PROD, 'threads_ack_clear'], ['threads_request_view'])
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
  await expect(page.locator(cardSel(l.ids.card))).toBeVisible({ timeout: 30_000 })
  await resting(page, rail)
  return { rail }
}

for (const w of WIDTHS) {
  test(`${w.name}: Clear all fits every greyed label it is drawn on, and is left off where it would not`, async ({ page, request }) => {
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    const l = leads.get(w.name)!
    const APPROVAL = `ap-0c${w.window}0000001`.slice(0, 15)
    const approval = () => ({
      id: APPROVAL, what: `Order the roofing felt ${STAMP}`, digest: 'dg-0c00000001', mode: 'tap', status: 'pending',
      requester: { host: '__local__', taskId: l.below, taskTitle: `Shed work ${STAMP}` }, context: { why: 'The shed roof leaks at one corner.' },
      createdAt: new Date(Date.now() - 60_000).toISOString(), expiresAt: new Date(Date.now() + 3600_000).toISOString(),
    })
    let answered: string | null = null
    await page.route('**/api/v1/approvals**', async (route: Route) => {
      const req = route.request()
      if (req.method() === 'GET') return route.fulfill({ json: { approvals: answered ? [] : [approval()], askMe: true } })
      if (req.method() === 'POST' && req.url().includes(`/${APPROVAL}/`)) {
        const decision = (req.postDataJSON() as { decision: 'approve' | 'deny' }).decision
        answered = decision
        return route.fulfill({ json: { approval: { ...approval(), status: decision === 'approve' ? 'approved' : 'denied', answer: { decision, at: new Date().toISOString(), mode: 'tap', device: { name: 'Chromium', kind: 'web' } } } } })
      }
      return route.continue()
    })
    const { rail } = await open(page, w)
    const railWidth = await rail.evaluate((el) => el.getBoundingClientRect().width)
    console.log('ackclear fit', w.name, 'rail width', railWidth)
    if (w.name === 'rail') expect(railWidth, 'the side rail at its narrowest').toBeCloseTo(RAIL_MIN_PX, 0)
    else {
      await expect(rail, 'above the chat').toHaveClass(/\bis-top\b/)
      expect(Math.abs(railWidth - 600), 'the node\'s whole width, about 600 px').toBeLessThan(60)
    }

    const patched = (id: string) => page.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().includes(id), { timeout: 30_000 })
    // A card he acknowledged: its one box's Acknowledge, the card's last, greys it whole once the server read it.
    let card = await openCard(page, l.ids.card)
    let wrote = patched(l.ids.card)
    await card.getByTestId('org-thread-entry-ack').click()
    await wrote
    await expect(page.locator(`${cardSel(l.ids.card)}[data-ack-stay]`)).toHaveCount(1, { timeout: 15_000 })
    // One box of a card with two.
    card = await openCard(page, l.ids.box)
    wrote = patched(l.ids.box)
    await card.locator('[data-testid="org-thread-entry"]').first().getByTestId('org-thread-entry-ack').click()
    await wrote
    await expect(card.locator('[data-ack-stay-box]')).toHaveCount(1, { timeout: 15_000 })
    // An approval he answered on a card still his.
    card = await openCard(page, l.ids.approval)
    await expect(card.getByTestId('thread-approval').getByTestId('approval-what')).toContainText('Order the roofing felt', { timeout: 15_000 })
    await card.getByTestId('thread-approval').getByTestId('approval-approve').click()
    await expect(card.locator('[data-approval-held][data-ack-stay-box]')).toBeVisible({ timeout: 5_000 })
    // A decision he chose on.
    card = await openCard(page, l.ids.choice)
    await card.getByTestId('org-answer-option').filter({ hasText: 'This week' }).click()
    await expect(page.locator(`${cardSel(l.ids.choice)}[data-ack-stay]`)).toHaveCount(1, { timeout: 15_000 })
    // A card its node closed as finished, through the node's own session.
    await openCard(page, l.ids['node-closed'])
    const closed = await request.patch(`/api/v1/tasks/${l.lead}/threads/${l.ids['node-closed']}`, { data: { close: 'acked', close_why: 'The gate latch is fixed and the hinge oiled.' }, headers: { 'x-walnut-caller-sid': l.sid } })
    expect(closed.status(), await closed.text()).toBe(200)
    await expect(page.locator(`${cardSel(l.ids['node-closed'])}[data-ack-stay]`)).toHaveCount(1, { timeout: 30_000 })

    // Each greyed label with its keys (the slot), as drawn.
    const SLOT = '[data-testid="thread-ack-stay-slot"]'
    const slotOf: Record<Kind, Locator> = {
      card: page.locator(`${cardSel(l.ids.card)} [data-testid="thread-stay-tools"]`),
      box: page.locator(`${cardSel(l.ids.box)} [data-ack-stay-box] ${SLOT}`),
      choice: page.locator(`${cardSel(l.ids.choice)} ${SLOT}`),
      'node-closed': page.locator(`${cardSel(l.ids['node-closed'])} ${SLOT}`),
      approval: page.locator(`${cardSel(l.ids.approval)} [data-approval-held] ${SLOT}`),
    }
    const measured: Record<string, unknown> = {}
    for (const kind of KINDS) {
      const box = slotOf[kind].first()
      await expect(box, `${kind}: its label is drawn with its keys`).toBeVisible({ timeout: 15_000 })
      await box.evaluate((el) => el.scrollIntoView({ block: 'center' }))
      await page.mouse.move(0, 0)
      const f = await fit(box)
      measured[kind] = f
      expect(f.keys.includes(CLEAR_ALL_WORD), `${kind}: Clear all ${NO_CLEAR.has(kind) ? 'left off' : 'drawn'}`).toBe(!NO_CLEAR.has(kind))
      expect(f.inside, `${kind}: the label and its keys inside the card`).toBe(true)
      expect(f.overlaps, `${kind}: the label overlaps nothing on the card`).toEqual([])
      expect(f.pushed, `${kind}: nothing on the card pushed past its edge`).toEqual([])
      const cardEl = page.locator(cardSel(l.ids[kind]))
      await cardEl.screenshot({ path: `${SHOTS}/fit-${w.name}-${kind}.png` })
    }
    // The card greyed by its only box's Acknowledge: its label with Undo in that box's foot fits too, with no
    // Clear all there, and in its tools row Clear all, Snooze and the menu stand side by side, none over another.
    const foot = page.locator(`${cardSel(l.ids.card)} [data-ack-id] ${SLOT}`).first()
    const f = await fit(foot)
    measured.cardFoot = f
    expect(f.keys.includes(CLEAR_ALL_WORD), 'card: no Clear all in the box foot').toBe(false)
    expect(f.inside && f.overlaps.length === 0 && f.pushed.length === 0, `card: the box foot's label fits (${JSON.stringify(f)})`).toBe(true)
    const tools = await page.locator(cardSel(l.ids.card)).evaluate((card) => {
      const keys = Array.from(card.querySelectorAll<HTMLElement>('.ask-card-tools button')).filter((b) => getComputedStyle(b).visibility === 'visible' && b.getBoundingClientRect().width > 0)
      const rects = keys.map((b) => ({ name: b.dataset.testid ?? (b.textContent ?? '').trim(), r: b.getBoundingClientRect() }))
      const over: string[] = []
      for (const [i, a] of rects.entries()) for (const b of rects.slice(i + 1)) {
        if (Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left) > 0.5 && Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top) > 0.5) over.push(`${a.name} over ${b.name}`)
      }
      return { names: rects.map((x) => x.name), over }
    })
    measured.cardTools = tools
    expect(tools.names, 'card: Clear all and Snooze in its tools row').toEqual(expect.arrayContaining(['thread-ack-stay-clear', 'org-thread-snooze']))
    expect(tools.names.length, 'card: the menu there too').toBeGreaterThanOrEqual(3)
    expect(tools.over, 'card: Clear all, Snooze and the menu do not overlap').toEqual([])
    console.log('ackclear fit', w.name, JSON.stringify(measured))
    expect(errors).toEqual([])
  })
}

test('Clear all on his greyed choice: the card goes to its group and leaves no line where it stood', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  const { rail } = await open(page, CLEAR, { project: cleared.project, ids: { card: cleared.pressed } })
  const group = (g: string) => rail.locator(`section[data-testid="org-thread-group"][data-group="${g}"]`)
  // The folded groups his choice may send the card to, opened where the list draws them: where it goes is on screen.
  const opened: string[] = []
  for (const g of ['working', 'waiting']) {
    if (!(await group(g).count())) continue
    if ((await group(g).getAttribute('data-open')) !== 'true') await group(g).getByTestId('org-thread-group-head').click()
    await expect(group(g)).toHaveAttribute('data-open', 'true')
    opened.push(g)
  }
  console.log('ackclear clear opened', JSON.stringify(opened))
  expect(opened.length, 'a folded group the card may go to stands in the list').toBeGreaterThan(0)
  const inNeeds = group('needs').locator(`[data-testid="org-thread"][data-thread-id="${cleared.pressed}"]:not([data-copy])`)
  const card = await openCard(page, cleared.pressed)
  await card.getByTestId('org-answer-option').filter({ hasText: 'This week' }).click()
  await expect(page.locator(`${cardSel(cleared.pressed)}[data-ack-stay]`)).toHaveCount(1, { timeout: 15_000 })
  // Greyed in Needs you, where he pressed; the server has filed his choice, so its own group is another.
  await expect(inNeeds).toHaveCount(1)
  await expect.poll(async () => ((await (await page.request.get(`/api/v1/tasks/${cleared.lead}/threads`)).json()) as { threads: Array<{ id: string; state: string }> }).threads.find((t) => t.id === cleared.pressed)?.state, { timeout: 30_000 }).not.toBe('needs')
  await page.mouse.move(0, 0)
  const topOf = (id: string) => rail.evaluate((el, x) => Math.round(el.querySelector(`[data-testid="org-thread"][data-thread-id="${x}"]:not([data-copy])`)!.getBoundingClientRect().top), id)
  const at = await topOf(cleared.pressed)
  const below: string[] = []
  for (const id of cleared.beside) if ((await topOf(id)) > at) below.push(id)
  expect(below.length, 'cards stand below the one he pressed').toBeGreaterThan(0)
  const notes = rail.getByTestId('org-thread-move-note')
  await expect(notes).toHaveCount(0)

  await card.getByTestId('thread-ack-stay-clear').click()
  await expect(inNeeds).toHaveCount(0, { timeout: 15_000 })
  // The line would be drawn in the commit the card leaves: none.
  expect(await notes.count(), 'no "Moved to" line where the greyed card stood').toBe(0)
  // It landed in the group the server put it in, when that group is opened.
  const state = ((await (await page.request.get(`/api/v1/tasks/${cleared.lead}/threads`)).json()) as { threads: Array<{ id: string; state: string }> }).threads.find((t) => t.id === cleared.pressed)?.state
  const landed = opened.map((g) => `section[data-group="${g}"] [data-testid="org-thread"][data-thread-id="${cleared.pressed}"]:not([data-copy])`).join(', ')
  console.log('ackclear clear landed', state, landed ? await rail.locator(landed).count() : 'no fold opened')
  if (opened.length === 2) await expect(rail.locator(landed)).toHaveCount(1, { timeout: 15_000 })
  await expect(page.locator(`[data-testid="thread-leaving"][data-leaving-id="${cleared.pressed}"]`)).toHaveCount(0, { timeout: 15_000 })
  await resting(page, rail)
  // At rest still none: with no line to take away later, nothing moves the cards below a second time.
  await expect(notes).toHaveCount(0)
  expect(errors).toEqual([])
})
