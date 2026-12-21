/**
 * QA round 3 of 2026-12-21 on the boxed thread card (his rules: one place to reply on a card, always at
 * hand; an action greys the card in place and he sees what it did), through the built page on a node's
 * Threads-only view, on invented garden cards, the page's switches pinned as production has them:
 *
 *  Q1. A card three windows tall, at 1256x775, 390x844 and 2504x1363: scrolled to its middle, its one
 *      reply field is in the list's view and takes the focus (sticky at the view's bottom inside its card,
 *      nothing over it); scrolled to its end, the last line of its last box is not under the field
 *      (elementFromPoint).
 * Condition waits only; never production.
 */
import fs from 'node:fs'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { pinPageFlags } from './page-flags'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask, send } from './thread-reply-card-helpers'
import { PROD } from './thread-leave-stay-helpers'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Garden round three ${STAMP}`
const STILLS = process.env.QA3_STILLS ?? 'test-results/qa3-stills'
const ON = [...PROD, 'threads_conversation_status', 'threads_holding_ack', 'threads_leave_at_once']
const SERVER_ON = { threads_reply_is_card: true, threads_reply_tag: true, threads_one_matter: true, threads_box_input: true }
/** Q1's tall card per window. */
const T = { t1256: 'th-00000000c301', t390: 'th-00000000c302', t2504: 'th-00000000c303' }
const made: string[] = []
const lead = { task: '', sid: '' }
let releaseServer: RestoreServerFlags | undefined
const START = 'snapshot-clean-turn:Started.'
/** A very long answer: three of them make a card three windows tall even in a wide window. */
const LONG = Array.from({ length: 60 }, (_, i) => `Step ${i + 1}: lay the mulch a hand deep around the roses, keep it clear of the stems, and water it in well.`).join('\n\n')

test.setTimeout(240_000)
test.use({ viewport: { width: 1256, height: 775 } })

test.beforeAll(async ({ request }) => {
  test.setTimeout(240_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Rose bed ${STAMP}`, project: PROJECT, source: 'local' })).task.id)
  lead.task = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(lead.task)
  const { walnutHome, fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  releaseServer = await holdServerFlags(request, walnutHome, SERVER_ON)
  const now = Date.now()
  const at = (minAgo: number) => new Date(now - minAgo * 60_000).toISOString()
  const m = (id: string, minAgo: number, text: string, answer: string) => ({ id, at: at(minAgo), text, via: 'chat', readsNothing: true, answer: { text: answer, at: at(minAgo - 3), part: true } })
  const base = (id: string, title: string, minAgo: number) => ({ id, title: `${title} ${STAMP}`, titled: true, state: 'answered', createdAt: at(minAgo + 60), updatedAt: at(minAgo) })
  const tall = (id: string, title: string, minAgo: number, k: string) => ({ ...base(id, title, minAgo), messages: [m(`tm-00000000c3${k}1`, 40, 'How deep?', LONG), m(`tm-00000000c3${k}2`, 30, 'And the hedge?', LONG), m(`tm-00000000c3${k}3`, 20, 'And the beds?', LONG)] })
  const threads = [
    tall(T.t1256, 'Mulch the roses', 1, 'a'), tall(T.t390, 'Mulch the hedge', 2, 'b'), tall(T.t2504, 'Mulch the beds', 3, 'c'),
  ]
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  fs.writeFileSync(`${walnutHome}/org/threads/${lead.task}.json`, JSON.stringify({ version: 1, taskId: lead.task, threads }))
  await send(request, 'post', '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: START, taskId: lead.task })
  await expect.poll(async () => (lead.sid = (await (await request.get(`/api/tasks/${lead.task}`)).json()).task?.session_id ?? ''), { timeout: 90_000 }).not.toBe('')
})

test.afterAll(async ({ request }) => {
  await releaseServer?.(request)
  for (const id of made) await removeTask(request, id)
})

const panelOf = (page: Page) => page.locator(`.main-page-session-column .session-panel[data-session-id="${lead.sid}"]`)
const cardIn = (root: Locator, id: string) => root.locator(`[data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`)
const boxesOf = (card: Locator) => card.locator('[data-testid="org-thread-boxes"] > ol:not(.is-earlier) > [data-testid="org-thread-entry"]')
const fieldBoxOf = (card: Locator) => card.locator('.org-thread-follow.is-card-field')
const fieldOf = (card: Locator) => fieldBoxOf(card).getByTestId('org-thread-follow-input')

/** The card of `id` drawn open: its group opened if folded, its row opened if folded to its line. */
async function reach(view: Locator, id: string): Promise<Locator> {
  const card = cardIn(view, id)
  for (let i = 0; i < 6 && !(await card.count()); i++) {
    const shut = view.locator('[data-testid="org-thread-group-head"][aria-expanded="false"]')
    if (!(await shut.count())) break
    await shut.first().click()
  }
  await expect(card).toHaveCount(1, { timeout: 15_000 })
  const show = card.getByTestId('org-thread-show')
  if (await show.count()) await show.first().click()
  await card.scrollIntoViewIfNeeded()
  return card
}

/** The Threads-only page, the flags pinned; `route`: set on the page before its first load. */
async function openThreadsOnly(page: Page, request: Parameters<typeof send>[0], route?: () => Promise<void>): Promise<Locator> {
  await send(request, 'patch', `/api/tasks/${lead.task}`, { threads_only: true })
  await isolateUiPrefs(page)
  await pinPageFlags(page, ON)
  await seedColumns(page, [lead.sid])
  await route?.()
  await loadHome(page)
  const view = panelOf(page).getByTestId('threads-only-view')
  await expect(view).toBeVisible({ timeout: 30_000 })
  await expect(view.locator('[data-testid="org-thread"]').first()).toBeVisible({ timeout: 30_000 })
  return view
}

async function still(page: Page, target: Locator, name: string): Promise<void> {
  fs.mkdirSync(STILLS, { recursive: true })
  const b = await target.boundingBox()
  if (!b) return
  const vp = page.viewportSize()!
  const y = Math.max(0, b.y)
  await page.screenshot({ path: `${STILLS}/${name}.png`, clip: { x: Math.max(0, b.x), y, width: Math.min(1280, b.width), height: Math.max(1, Math.min(b.y + b.height, vp.height) - y) }, animations: 'disabled' })
}

/** The list that scrolls `el`, its rect on screen, and a scroll of it by `dy`. */
async function listOf(el: Locator) {
  return el.evaluate((node) => {
    let s: HTMLElement | null = node.parentElement
    while (s && !(/(auto|scroll)/.test(getComputedStyle(s).overflowY) && s.scrollHeight > s.clientHeight)) s = s.parentElement
    const r = (s ?? document.documentElement).getBoundingClientRect()
    return { top: Math.max(0, r.top), bottom: Math.min(window.innerHeight, r.bottom) }
  })
}
const scrollBy = (el: Locator, dy: number) => el.evaluate((node, dy) => {
  let s: HTMLElement | null = node.parentElement
  while (s && !(/(auto|scroll)/.test(getComputedStyle(s).overflowY) && s.scrollHeight > s.clientHeight)) s = s.parentElement
  s!.scrollTop += dy
}, dy)
const frames = (page: Page) => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 200)))))

const WINDOWS = [{ width: 1256, height: 775, id: T.t1256 }, { width: 390, height: 844, id: T.t390 }, { width: 2504, height: 1363, id: T.t2504 }] as const

for (const w of WINDOWS) {
  test(`Q1. at ${w.width}x${w.height}, a card three windows tall: its field is in view and takes the focus at its middle; at its end the last line is clear of it`, async ({ page, request }) => {
    await page.setViewportSize({ width: w.width, height: w.height })
    const view = await openThreadsOnly(page, request)
    const card = await reach(view, w.id)
    await expect(boxesOf(card)).toHaveCount(3)
    const list = await listOf(card)
    const cardBox = (await card.boundingBox())!
    expect(cardBox.height, 'the seeded card is three windows tall').toBeGreaterThan(3 * (list.bottom - list.top))
    // Its middle at the list's middle.
    await scrollBy(card, cardBox.y + cardBox.height / 2 - (list.top + list.bottom) / 2)
    await frames(page)
    const field = fieldOf(card)
    const f = (await field.boundingBox())!
    await still(page, view, `q1-${w.width}-middle`)
    expect(f.y, 'the field below the list\'s top').toBeGreaterThanOrEqual(list.top - 0.5)
    expect(f.y + f.height, 'the field above the list\'s bottom').toBeLessThanOrEqual(list.bottom + 0.5)
    // Nothing over it: the point at its middle is the field.
    const hit = await field.evaluate((el) => { const r = el.getBoundingClientRect(); const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return !!at && (el === at || el.contains(at)) })
    expect(hit, 'the field is what is at its own middle').toBe(true)
    await field.click()
    await expect(field).toBeFocused()
    await page.keyboard.press('Escape')
    // Its end: the last line of its last box clear of the field.
    const last = boxesOf(card).nth(2).getByTestId('org-thread-reply')
    const end = await last.evaluate((words) => {
      let s: HTMLElement | null = words.parentElement
      while (s && !(/(auto|scroll)/.test(getComputedStyle(s).overflowY) && s.scrollHeight > s.clientHeight)) s = s.parentElement
      const card = words.closest('[data-testid="org-thread"]')!
      s!.scrollTop += card.getBoundingClientRect().bottom - (Math.min(window.innerHeight, s!.getBoundingClientRect().bottom) - 4)
      const walker = document.createTreeWalker(words, NodeFilter.SHOW_TEXT)
      let node: Node | null = null
      for (let n = walker.nextNode(); n; n = walker.nextNode()) if ((n.textContent ?? '').trim()) node = n
      const range = document.createRange()
      range.selectNodeContents(node!)
      const rs = Array.from(range.getClientRects())
      const r = rs[rs.length - 1]!
      const at = document.elementFromPoint(r.left + Math.min(20, r.width / 2), r.top + r.height / 2)
      return { words: !!at && words.contains(at), at: at ? `${at.tagName.toLowerCase()}.${(at as HTMLElement).className}` : 'nothing' }
    })
    await frames(page)
    await still(page, view, `q1-${w.width}-end`)
    expect(end.words, `the last line at the card's end is under ${end.at}`).toBe(true)
  })
}
