/**
 * Every word of an open thread card is shown and can be reached (2026-12-04, the user, of a long
 * card: its answer behind "Show all (36 more lines)", opened it scrolled inside a box that kept the
 * wheel, and its third message at the list's edge out of reach: "it should simply not need
 * scrolling inside, everything should be shown", then: no fold, the card shows everything by
 * itself). A lead whose Threads are taller than the room above its box: several open cards, the
 * last one with three exchanges, a long answer and a long message of his, a note in the box. In
 * Threads only and in the node's Threads beside its chat, at 1440x900 and 800 wide:
 *
 *  1. The card shows every word whole: no Show all, no Show more, nothing inside it that cuts or
 *     scrolls its words.
 *  2. The wheel with the pointer on the long answer scrolls the list (before: the opened answer box
 *     kept the wheel, overscroll-behavior: contain), to its end; End from the keys too; the last
 *     card ends above the box, and the box and its note keep their place and size.
 *  3. The card above the chat keeps its compact fold: one card by design.
 * Stills under scratch/cardfold/stills/scroll/. Invented garden data.
 */
import fs from 'node:fs'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { expectCardLines } from './card-lines'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { pinPageFlags } from './page-flags'
import { removeTask, send, shotTo } from './thread-reply-card-helpers'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Meadow ${STAMP}`
const SHOTS = `${process.env.WALNUT_TASK_DIR ?? 'test-results'}/scratch/cardfold/stills/scroll`
const shot = shotTo(SHOTS)
const ON = ['threads_reply_is_card', 'threads_reply_tag', 'threads_one_matter', 'threads_modes', 'brief_off']
const made: string[] = []
const lead = { task: '', sid: '' }
const LONG = 'th-00000000e001'
const LAST_WORDS = 'Where does the water for the north trough come from in a dry summer'
const PARA = 'The north field drains toward the pond, so the trough there fills from the spring in wet weeks and from the well pump in dry ones. '
const LONG_ANSWER = [
  '**Water for the troughs: the steps are clear, nothing done yet.**',
  '',
  ...Array.from({ length: 14 }, (_, i) => `${i + 1}. ${PARA}Step ${i + 1} of the plan keeps the sheep in water through August.`),
  '',
  `The last line of the long answer. ${PARA}`,
].join('\n')
const LONG_HIS = Array.from({ length: 8 }, () => 'I think the pump can wait, but I am not sure the spring holds up when the weather turns dry for a month, ').join('') + 'so tell me what you would do.'

test.describe.configure({ mode: 'serial' })
test.setTimeout(300_000)
test.use({ viewport: { width: 1440, height: 900 } })

test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  for (const title of [`Troughs ${STAMP}`, `Pump ${STAMP}`]) made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title, project: PROJECT, source: 'local' })).task.id)
  lead.task = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(lead.task)
  const { walnutHome, fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  const now = Date.now()
  const at = (minAgo: number) => new Date(now - minAgo * 60_000).toISOString()
  const answered = (n: number) => ({
    // Newer than the long card, so the long card is the list's last (as in his report).
    id: `th-00000000e0${10 + n}`, title: `Fence post ${n} ${STAMP}`, titled: true, state: 'answered', createdAt: at(2), updatedAt: at(1),
    messages: [{ id: `tm-00000000e0${10 + n}1`, at: at(2), text: `Is fence post ${n} straight again?`, via: 'chat', answer: { at: at(1), text: `${PARA.repeat(3)}Post ${n} is straight.`, part: true } }],
  })
  const threads = [
    {
      id: LONG, title: `Water for the troughs ${STAMP}`, titled: true, state: 'working', createdAt: at(120), updatedAt: at(5),
      latest: 'Asked where the trough water comes from', latest_at: at(5),
      messages: [
        { id: 'tm-00000000e0011', at: at(120), text: 'How do the troughs get water this summer?', via: 'chat', readAt: at(100), answer: { at: at(110), text: `${PARA.repeat(2)}The spring is enough for now.`, part: true } },
        { id: 'tm-00000000e0012', at: at(60), text: LONG_HIS, via: 'follow-up', answer: { at: at(50), text: LONG_ANSWER, part: true } },
        // His last question, not answered yet, filed late (not sent live from the card), so it reads nothing
        // before it: the long answer above stays unread and the card is drawn for him with both entries, at work.
        { id: 'tm-00000000e0013', at: at(5), text: `${LAST_WORDS}? Tell me in detail.`, via: 'follow-up', readsNothing: true, notLive: true },
      ],
    },
    answered(1), answered(2), answered(3),
  ]
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  fs.writeFileSync(`${walnutHome}/org/threads/${lead.task}.json`, JSON.stringify({ version: 1, taskId: lead.task, threads }))
  await send(request, 'post', '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: 'snapshot-clean-turn:Started.', taskId: lead.task })
  await expect.poll(async () => (lead.sid = (await (await request.get(`/api/tasks/${lead.task}`)).json()).task?.session_id ?? ''), { timeout: 90_000 }).not.toBe('')
  // A note in the box, as his.
  await send(request, 'patch', `/api/sessions/${lead.sid}`, { human_note: 'Ask about the well pump.\nThe spring may run dry in August.\nCheck the trough float valves.' })
})

test.afterAll(async ({ request }) => {
  for (const id of made) await removeTask(request, id)
})

const panelOf = (page: Page) => page.locator(`.main-page-session-column .session-panel[data-session-id="${lead.sid}"]`)
const cardIn = (root: Locator, id: string) => root.locator(`[data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`)
const rowKey = (project: string) => `project:${project.trim().toLowerCase()}`

/** What on the card hides words below its end (a cut or a scroll of its own): none may. */
async function cutsIn(card: Locator): Promise<string[]> {
  return card.evaluate((el) => [el, ...el.querySelectorAll<HTMLElement>('*')].filter((n) => {
    const s = getComputedStyle(n)
    if (s.display === 'none' || s.display === 'contents') return false
    // A one-line cut with an ellipsis (a time, a name) is metadata, never the card's words.
    if (s.textOverflow === 'ellipsis' || s.whiteSpace === 'nowrap' || s.whiteSpace === 'pre') return false
    return n.scrollHeight > n.clientHeight + 2 && s.overflowY !== 'visible'
  }).map((n) => `${n.tagName.toLowerCase()}.${String(n.className).split(' ').filter(Boolean).join('.')}`))
}

/** The list the card scrolls in: its nearest ancestor that scrolls, marked for a locator. */
async function scrollerOf(page: Page, card: Locator): Promise<Locator> {
  await card.evaluate((el) => {
    for (const n of document.querySelectorAll('[data-pw-scroller]')) n.removeAttribute('data-pw-scroller')
    for (let n = el.parentElement; n; n = n.parentElement) {
      if (/(auto|scroll)/.test(getComputedStyle(n).overflowY) && n.scrollHeight > n.clientHeight) { n.setAttribute('data-pw-scroller', ''); return }
    }
  })
  return page.locator('[data-pw-scroller]')
}

const atEnd = (list: Locator) => list.evaluate((n) => n.scrollTop + n.clientHeight >= n.scrollHeight - 2)

/** The wheel over `at` until the list stops; how far the list moved. */
async function wheelOver(page: Page, at: Locator, list: Locator): Promise<number> {
  const start = await list.evaluate((n) => n.scrollTop)
  for (let i = 0; i < 40; i++) {
    const b = (await at.boundingBox())!
    const lb = (await list.boundingBox())!
    // The pointer on the target where it is in sight, else on the list.
    const y = Math.min(Math.max(b.y + 20, lb.y + 20), lb.y + lb.height - 20)
    await page.mouse.move(b.x + Math.min(b.width / 2, 200), y)
    const before = await list.evaluate((n) => n.scrollTop)
    await page.mouse.wheel(0, 500)
    await expect.poll(() => list.evaluate((n) => n.scrollTop), { timeout: 2_000 }).not.toBe(before).catch(() => {})
    if ((await list.evaluate((n) => n.scrollTop)) === before) break
  }
  return (await list.evaluate((n) => n.scrollTop)) - start
}

/** The long card whole, and every word of it brought into view by the wheel over its answer and by End. */
async function checkReach(page: Page, card: Locator, name: string, bottomOf: () => Promise<number>): Promise<void> {
  await expect(card).toBeVisible({ timeout: 30_000 })
  // 1. Whole: no fold, nothing cut or scrolling inside it, the long answer and his long message to their last words.
  expect(await cutsIn(card), 'nothing on the card cuts its words').toEqual([])
  await expect(card.locator('[data-testid$="-more"]')).toHaveCount(0)
  await expect(card.getByText('Show all', { exact: false })).toHaveCount(0)
  await expect(card.getByText('The last line of the long answer.', { exact: false })).toBeVisible()
  await expect(card.getByText('so tell me what you would do.', { exact: false })).toBeVisible()
  const list = await scrollerOf(page, card)
  await list.evaluate((n) => { n.scrollTop = 0 })
  await shot(list, `${name}-top`)
  // 2. The wheel with the pointer on the long answer moves the list (no box inside the card keeps it), to its end.
  const answer = card.getByText('The last line of the long answer.', { exact: false })
  expect(await wheelOver(page, answer, list), 'the wheel over the answer scrolls the list').toBeGreaterThan(0)
  expect(await atEnd(list)).toBe(true)
  const last = list.locator('[data-testid="org-thread"]').last()
  const lb = (await last.boundingBox())!
  expect(Math.round(lb.y + lb.height), 'the last card ends above what lies under the list').toBeLessThanOrEqual(await bottomOf())
  await shot(list, `${name}-end`)
  // The keys: back to the top, then End on the list.
  await list.evaluate((n) => { n.scrollTop = 0 })
  await list.focus()
  await page.keyboard.press('End')
  await expect.poll(() => atEnd(list)).toBe(true)
  const kb = (await last.boundingBox())!
  expect(Math.round(kb.y + kb.height)).toBeLessThanOrEqual(await bottomOf())
}

for (const width of [1440, 800]) {
  test(`Threads only at ${width}: the long card is whole, its last words reached by the wheel and the keys, the box in its place`, async ({ page, request }) => {
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    await send(request, 'patch', `/api/tasks/${lead.task}`, { threads_only: true })
    try {
      await page.setViewportSize({ width, height: 900 })
      await isolateUiPrefs(page)
      await pinPageFlags(page, ON)
      await seedColumns(page, [lead.sid])
      await loadHome(page)
      const view = panelOf(page).getByTestId('threads-only-view')
      await expect(view).toBeVisible({ timeout: 30_000 })
      const input = panelOf(page).locator('.session-panel-input').first()
      await expect(input.getByText('Ask about the well pump.')).toBeVisible()
      const inputBox = (await input.boundingBox())!
      // The list has the whole page here: a card still fills it, no blank at its sides.
      await expectCardLines(cardIn(view, LONG), view.locator('.org-threads').first(), { least: 1 })
      await checkReach(page, cardIn(view, LONG), `threads-only-${width}`, async () => Math.round((await input.boundingBox())!.y))
      // The box and its note kept their place and size.
      expect(await input.boundingBox()).toEqual(inputBox)
      expect(errors).toEqual([])
    } finally {
      await send(request, 'patch', `/api/tasks/${lead.task}`, { threads_only: false })
    }
  })

  test(`the node's Threads beside its chat at ${width}: the same card whole, its last words reached`, async ({ page }) => {
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    await page.setViewportSize({ width, height: 900 })
    await isolateUiPrefs(page)
    await pinPageFlags(page, ON)
    await loadHome(page)
    await page.getByTestId('sidebar-org').click()
    await page.locator(`[data-testid="org-channel"][data-key="${rowKey(PROJECT)}"]`).click()
    const detail = page.getByTestId('org-detail')
    await expect(detail).toHaveAttribute('data-key', rowKey(PROJECT))
    if ((await detail.getByTestId('org-top').getAttribute('data-view')) !== 'threads') await detail.getByTestId('org-top-threads').click()
    const rail = page.getByTestId('org-rail')
    await checkReach(page, cardIn(rail, LONG), `rail-${width}`, async () => {
      const list = await scrollerOf(page, cardIn(rail, LONG))
      const b = (await list.boundingBox())!
      return Math.round(b.y + b.height)
    })
    expect(errors).toEqual([])
  })
}

test('the card above the chat keeps its compact fold (its one card by design)', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await isolateUiPrefs(page)
  await pinPageFlags(page, [...ON, 'top_thread'])
  await seedColumns(page, [lead.sid])
  await loadHome(page)
  const panel = panelOf(page)
  await expect(panel).toBeVisible({ timeout: 30_000 })
  const chip = panel.getByTestId('session-threads-chip')
  if (await chip.isVisible().catch(() => false) && (await chip.getAttribute('aria-pressed')) === 'true') await chip.click()
  const top = panel.getByTestId('top-thread')
  await expect(top).toHaveAttribute('data-thread-id', /th-/, { timeout: 30_000 })
  for (let i = 0; i < 6 && (await top.getAttribute('data-thread-id')) !== LONG; i++) await top.getByTestId('top-thread-next').click()
  await expect(top).toHaveAttribute('data-thread-id', LONG)
  // Its newest answer in the folding box (shown or given way to the room's level): the compact card as it was.
  await expect(top.locator('[data-testid="org-thread-desc"]').first()).toBeAttached()
  await expect(top.locator('[data-testid="org-thread-desc"]:not([data-text-fold])')).toHaveCount(0)
  await shot(top, 'top-compact')
  expect(errors).toEqual([])
})
