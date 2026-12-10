/**
 * The Threads list (threads_request_view off, the screen in use today) with production's flags: his
 * Follow up and his Snooze grey the card in place for the whole stay, its height and the card below it
 * unmoved every frame for 4 s, while the server files the press (the node's turn; put aside till later);
 * only the stay's end lets the card go, as his Acknowledge does (the user, 2026-12-10: every card he
 * acted on stays where it is, greyed, the list not jumping; web/src/components/org/OrgThreads.tsx passes
 * useAckStay `every`). Snooze's Undo brings the card back live in its place. Walked with real clicks at
 * 800 and 390 px on invented garden threads of a lead, every write to the real test server. The guard
 * over the option is tests/web/thread-list-stay-every-guard.test.ts. Never production.
 */
import { expect, test, type Locator, type Page } from '@playwright/test'
import fs from 'node:fs'
import { discoverBrowserFixture } from './codex-test-audit'
import { removeTask, send } from './thread-reply-card-helpers'
import { PROD, cardSel, endTimer, openCard, preparePage, resting } from './thread-leave-stay-helpers'
import { loadHome } from './draft-helpers'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const STILLS = process.env.OLDLIST_STILLS ?? 'test-results/thread-list-every-press'
const made: string[] = []
type How = 'follow-up' | 'snooze' | 'snooze-undo'
const WIDTHS = [800, 390] as const
const HOWS: readonly How[] = ['follow-up', 'snooze', 'snooze-undo']
const leads = new Map<string, { project: string; lead: string; ids: [string, string, string] }>()
const keyOf = (width: number, how: How) => `${width}-${how}`

test.describe.configure({ mode: 'default' })
test.setTimeout(300_000)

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
      made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Orchard work ${i} ${STAMP}`, project, source: 'local' })).task.id)
      const lead = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: project })).task.id
      made.push(lead)
      const id = (n: number) => `th-${`0f${i}a${n}`.padStart(12, '0')}`
      const tm = (n: number) => `tm-${`0f${i}b${n}`.padStart(8, '0')}`
      const trees = ['apple tree', 'pear tree', 'plum tree']
      // Follow up: three threads he acknowledged, their answers read (the card's own Follow up field, no box of its own);
      // Snooze: three threads waiting on his choice.
      const threads = trees.map((tree, n) => how === 'follow-up'
        ? { id: id(n), title: `The ${tree} ${STAMP}`, titled: true, state: 'answered', createdAt: at(90 - n), updatedAt: at(30 + n), ackedAt: at(20),
            messages: [{ id: tm(n), at: at(60), text: `Is the ${tree} pruned?`, via: 'chat', readAt: at(20), answer: { text: `The ${tree} is pruned; the cuts are sealed.`, at: at(30 + n), readAt: at(20) } }] }
        : { id: id(n), title: `The ${tree} ${STAMP}`, titled: true, state: 'needs', createdAt: at(90 - n), updatedAt: at(10 + n), needsAt: at(10 + n),
            reply: `Prune the ${tree} this week or after the frost?`, ask: `Prune the ${tree} this week or after the frost?`,
            options: [{ id: 'o-now', label: 'This week', recommended: true }, { id: 'o-later', label: 'After the frost' }],
            messages: [{ id: tm(n), at: at(60), text: `When should the ${tree} be pruned?`, via: 'chat' }] })
      fs.writeFileSync(`${walnutHome}/org/threads/${lead}.json`, JSON.stringify({ version: 1, taskId: lead, threads }))
      // The lead's session, which his Follow up is sent to.
      if (how === 'follow-up') await send(request, 'post', '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: 'snapshot-clean-turn:Started.', taskId: lead })
      leads.set(keyOf(width, how), { project, lead, ids: [id(0), id(1), id(2)] })
    }
  }
  for (const [k, l] of leads) {
    if (!k.endsWith('follow-up')) continue
    await expect.poll(async () => (await (await request.get(`/api/tasks/${l.lead}`)).json()).task?.session_id ?? '', { timeout: 90_000 }).not.toBe('')
  }
  fs.mkdirSync(STILLS, { recursive: true })
})

test.afterAll(async ({ request }) => {
  for (const id of made) await removeTask(request, id)
})

async function open(page: Page, width: number, how: How): Promise<{ rail: Locator; ids: [string, string, string]; lead: string }> {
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
  if (!(await page.locator(cardSel(l.ids[1])).count())) await rail.locator('[data-testid="org-thread-group"][data-open="false"]').first().getByRole('button').first().click()
  await expect(page.locator(cardSel(l.ids[1]))).toBeVisible({ timeout: 30_000 })
  await resting(page, rail)
  if (width < 800) await page.setViewportSize({ width, height: 844 })
  return { rail, ids: l.ids, lead: l.lead }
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
    // Usable: its choices take a click again.
    await expect(card.getByTestId('org-answer-option').filter({ hasText: 'This week' })).toBeEnabled()
    await still(page, `${width}-snooze-undo-2-back`)
  })
}
