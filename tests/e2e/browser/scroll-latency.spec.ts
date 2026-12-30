/**
 * A scroll by the reader's wheel is recorded in the running page and reaches the server log
 * (web/src/utils/scroll-latency.ts):
 *  1. the main thread held for 120 ms in the middle of a scroll is in its longest frame;
 *  2. each main page's own scrolling box is recorded under its name: Home's task list, a node's
 *     Threads on Org, a note, a page of no name (Settings).
 *
 * How long the other frames take is the machine's business, so nothing here holds a scroll to a
 * time from above: a busy test host draws long frames with no fault in the page.
 */
import fs from 'node:fs'
import path from 'node:path'
import { test, expect, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { isolateUiPrefs } from './todo-panel-helpers'
import { loadHome, REAL_PANEL, seedColumns } from './draft-helpers'
import { budgetLines, tabOf } from './client-budget-lines'
import { openLead, preparePage } from './thread-leave-stay-helpers'
import { asked, cardBase, threadsOf } from './thread-sweep-helpers'
import { removeTask, send } from './thread-reply-card-helpers'

const PORT = Number(process.env.PW_TEST_PORT ?? 3457)
/** A long chat: 30 questions with long answers (threads-fixture.ts). */
const CHAT = 'pw-threads-dense-session'
const HOLD_MS = 120

interface Boxes { n: number; over: number; max: number; longFrames: number; frames: number; ms: number }

async function isolatedHome(): Promise<string> {
  const { walnutHome } = await discoverBrowserFixture(PORT)
  if (!/^walnut-pw-\d+$/.test(path.basename(walnutHome))) throw new Error(`not an isolated fixture: ${walnutHome}`)
  return walnutHome
}

/** Turns the wheel over `box` until it moved, then lets the scroll end in drawn frames. */
async function wheel(page: Page, box: Locator, deltaY: number): Promise<void> {
  await expect.poll(() => box.evaluate((b) => b.scrollHeight - b.clientHeight), { message: 'it has somewhere to scroll', timeout: 30_000 }).toBeGreaterThan(20)
  await box.hover()
  const from = await box.evaluate((b) => b.scrollTop)
  for (let i = 0; i < 20; i++) await page.mouse.wheel(0, deltaY)
  await expect.poll(() => box.evaluate((b) => b.scrollTop)).not.toBe(from)
  await page.evaluate(() => new Promise<void>((done) => {
    const start = performance.now()
    let frames = 0
    const look = () => { if (++frames > 20 && performance.now() - start > 600) done(); else requestAnimationFrame(look) }
    requestAnimationFrame(look)
  }))
}

/** What the log says of this tab's scrolls once the page is left: its lines (the minute's report may have split them), by box. */
async function recorded(page: Page, home: string, boxes: readonly string[]): Promise<Record<string, Boxes[]>> {
  const tab = await tabOf(page)
  await page.goto('about:blank')
  const read = () => {
    const out: Record<string, Boxes[]> = {}
    for (const line of budgetLines(home, tab)) for (const [box, s] of Object.entries((line.scrollBoxes ?? {}) as Record<string, Boxes>)) (out[box] ??= []).push(s)
    return out
  }
  await expect.poll(() => Object.keys(read()).sort(), { timeout: 20_000, message: `the boxes scrolled in tab ${tab}` }).toEqual([...boxes].sort())
  for (const line of budgetLines(home, tab)) if (line.scroll) console.log('SCROLL LINE ' + JSON.stringify(line))
  return read()
}

test('the main thread held in the middle of a scroll is in its longest frame', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const home = await isolatedHome()
  await isolateUiPrefs(page)
  await seedColumns(page, [CHAT])
  await loadHome(page)
  const history = page.locator(`${REAL_PANEL} .session-history`).first()
  await expect(history.locator('.markdown-body').first()).toBeVisible({ timeout: 30_000 })
  await history.evaluate((h, ms) => {
    let events = 0
    h.addEventListener('scroll', () => {
      if (++events !== 3) return
      setTimeout(() => { const until = performance.now() + ms; while (performance.now() < until) { /* the main thread held */ } }, 0)
    }, { passive: true })
  }, HOLD_MS)
  await wheel(page, history, -60)
  const { chat } = await recorded(page, home, ['chat'])
  expect(Math.max(...chat!.map((s) => s.max))).toBeGreaterThanOrEqual(HOLD_MS)
  expect(chat!.reduce((n, s) => n + s.longFrames, 0)).toBeGreaterThanOrEqual(1)
})

test("each page's own scrolling box is recorded under its name", async ({ page, request }) => {
  test.setTimeout(240_000)
  const home = await isolatedHome()
  const stamp = `${Date.now().toString(36)}${process.pid.toString(36)}`
  const project = `Garden scroll ${stamp}`
  const note = `Scroll ${stamp}/Long note.md`
  const made: string[] = []
  const cards = [1, 2, 3, 4, 5, 6].map((n) => `th-00000000e5a${n}`)
  let lead = ''
  try {
    for (let i = 0; i < 12; i++) made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Garden bed ${i + 1} ${stamp}`, project, source: 'local' })).task.id)
    lead = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: project })).task.id
    made.push(lead)
    fs.mkdirSync(`${home}/org/threads`, { recursive: true })
    fs.writeFileSync(`${home}/org/threads/${lead}.json`, JSON.stringify({ version: 1, taskId: lead, threads: cards.map((id, i) => ({
      ...cardBase(stamp, id, `Seed tray ${i + 1}`, 'answered', 10 + i),
      messages: [asked(`tm-${id.slice(3)}`, 13 + i, 'Is the tray sown?', { text: Array.from({ length: 12 }, (_, l) => `Row ${l + 1} of tray ${i + 1} is sown.\n`).join('\n'), minAgo: 10 + i })],
    })) }))
    await expect.poll(async () => (await threadsOf(request, lead)).some((t) => t.id === cards[0]), { timeout: 30_000 }).toBe(true)
    const put = await request.put(`/api/notes-v2/content/${note}`, { data: { content: `# Long note\n\n${Array.from({ length: 120 }, (_, i) => `Row ${i} of the bed.`).join('\n\n')}\n` } })
    expect(put.ok()).toBe(true)

    // A low window, so each page has more than it shows.
    await preparePage(page, { width: 1440, height: 560, theme: 'light' })
    const rail = await openLead(page, project, cards[0]!)
    await wheel(page, rail.locator('.org-rail-body'), 60)

    await page.locator('.sidebar-nav a[href^="/notes"]').first().click()
    const file = page.locator('.notes-tree-file', { hasText: 'Long note' }).first()
    const folder = page.locator('.notes-tree-folder', { hasText: `Scroll ${stamp}` })
    await expect(folder).toBeVisible({ timeout: 30_000 })
    if (!(await file.isVisible())) await folder.click()
    await file.click()
    await wheel(page, page.locator('.notes-editor-pane .notes-editor-content').first(), 60)

    await page.locator('.sidebar-nav a[href^="/settings"]').first().click()
    await page.getByTestId('settings-nav-experimental').click()
    await wheel(page, page.locator('.settings-content').first(), 60)

    await page.locator('.sidebar-nav a[href="/"]').first().click()
    await expect(page.locator('.todo-panel')).toBeVisible()
    await wheel(page, page.locator('.home-navigation-scroll').first(), 60)

    await recorded(page, home, ['tasks', 'threads', 'notes', 'other'])
  } finally {
    if (lead) fs.rmSync(`${home}/org/threads/${lead}.json`, { force: true })
    fs.rmSync(`${home}/notes/Scroll ${stamp}`, { recursive: true, force: true })
    for (const id of made) await removeTask(request, id)
  }
})
