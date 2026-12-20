/**
 * The Org node's one header and the side bar beside its chat (2026-11-02, the user picked design 1 of
 * the side-bar round: "1, also good choice on the changed files, terminal and board to be on top
 * right, but I think they are not actually relevant, hide all of them in the drop down button").
 * web/src/components/org/OrgNodeDetail.tsx, OrgTaskRail.tsx, SessionPanel's headerSlot.
 *
 * Scenario matrix:
 *  1. one header: the node's name once (the chat draws no header of its own), no Chat / Team / Board
 *     tabs; on its right the chat's labels, its kebab and the side bar's switch, nothing else: Watch,
 *     Locate, Minimize and the Tags list are the kebab's first rows (2026-11-23, the user's pick of the
 *     header round, "just move all these to the drop done"), each doing what its key did;
 *  2. the kebab holds Changed, Files, Terminal and Board: Files opens beside the chat (the chat
 *     stays), Board opens the side bar's Tasks on the lead's Board;
 *  3. the side bar's tabs: Tasks with its count, Brief, Threads; Tasks as All tasks or Board (two
 *     ways only), kept per node across a reload, an older build's Status or Team opening All tasks;
 *     All tasks is one list of sections, Watching / Needs you / Working open and the rest folded by
 *     default, each fold kept per node; a node with no Board offers no Board, in the side bar or the kebab;
 *  4. widen: the side bar takes most of the node, the chat keeps its room beside it, no drag handle;
 *     back to its own width; kept per node across a reload;
 *  5. close and back from the header's switch, which is dotted while closed with news;
 *  6. a narrow window stacks the side bar above the chat, with no widen;
 *  7. an old link naming a tab (?tab=team) opens the side bar on All tasks, then lets go of it;
 *  8. Quote on an ask in the side bar puts it into the chat beside it, focused;
 *  9. Minimize in the header's kebab puts the node's chat on the app's taskbar; its chip selects the node again;
 * 10. a narrow node (640 px or less) keeps only the kebab and the side bar's switch at its right: the
 *     chat's state pills (Leader here) are the kebab's first row, each still opening what it opens
 *     (2026-11-23, the user's pick of ten header layouts, design 2); wide, they are back on the line.
 * The fixture is shared, so this file makes its own projects and removes what it made.
 */
import fs from 'node:fs'
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { openKebabGroup } from './kebab-group-helpers'
import { closeSessionKebab, kebabRow, openSessionKebab } from './session-kebab-helpers'
import { openAllSections, openSection, taskSection, type OrgSectionTab } from './org-view-helpers'
import { pinPageFlags } from './page-flags'
import { expectTitleOnKeysLine } from './header-line'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const LED = `Side bar led ${STAMP}`
const PLAIN = `Side bar plain ${STAMP}`
const BOARD_TEXT = `Side board ${STAMP}`
const made: string[] = []
const ids = { lead: '', leadSid: '', plain: '', plainSid: '' }
const SHOTS = `${process.env.WALNUT_TASK_DIR ?? 'test-results'}/shots`

test.describe.configure({ mode: 'serial' })
test.setTimeout(180_000)

const rowKey = (project: string) => `project:${project.trim().toLowerCase()}`

async function post<T>(request: APIRequestContext, url: string, data: unknown): Promise<T> {
  const res = await request.post(url, { data })
  expect(res.ok(), `${url}: ${await res.text()}`).toBe(true)
  return (await res.json()) as T
}

async function createTask(request: APIRequestContext, title: string, project: string): Promise<string> {
  const { task } = await post<{ task: { id: string } }>(request, '/api/tasks', { title, project, source: 'local' })
  made.push(task.id)
  return task.id
}

async function removeTask(request: APIRequestContext, id: string): Promise<void> {
  const task = (await (await request.get(`/api/tasks/${id}`)).json()).task as { session_id?: string } | undefined
  if (task?.session_id) await request.post(`/api/v1/sessions/${task.session_id}/terminate`, { data: { force: true } })
  for (let i = 0; i < 10; i++) {
    const res = await request.delete(`/api/tasks/${id}?force=true`)
    if (res.ok() || res.status() === 404) return
    await new Promise((r) => setTimeout(r, 500))
  }
}

/**
 * Where the parts of a node's header stand: the box of the avatar, the name, each count and each
 * key or pill at its right (2026-11-23, the user, of a header whose name, counts and tools stood at
 * three heights: "why this 3 part not aligned").
 */
async function headParts(detail: Locator): Promise<{ avatar: Box; name: Box; counts: Box[]; tools: Box[] }> {
  return detail.locator('.org-detail-head').evaluate((head) => {
    const box = (el: Element) => { const r = el.getBoundingClientRect(); return { x: r.left, top: r.top, bottom: r.bottom, cy: r.top + r.height / 2 } }
    const shown = (el: Element) => (el as HTMLElement).getClientRects().length > 0
    const all = (sel: string) => Array.from(head.querySelectorAll(sel)).filter(shown).map(box)
    return {
      avatar: box(head.querySelector('[data-testid="org-avatar-picture"]')!),
      name: box(head.querySelector('[data-testid="org-detail-title"]')!),
      counts: all('[data-testid="org-detail-counts"] > button'),
      tools: all('[data-testid="org-detail-tools"] button, [data-testid="org-detail-tools"] [data-header-pill]'),
    }
  })
}
interface Box { x: number; top: number; bottom: number; cy: number }

async function lead(request: APIRequestContext, project: string, cwd: string): Promise<{ id: string; sid: string }> {
  const id = (await post<{ task: { id: string } }>(request, '/api/v1/org/contact', { to: project })).task.id
  made.push(id)
  await post(request, '/api/sessions/quick-start', { cwd, message: 'snapshot-clean-turn:Started.', taskId: id })
  await expect.poll(async () => (await (await request.get(`/api/tasks/${id}`)).json()).task?.session_id ?? '', { timeout: 90_000 }).not.toBe('')
  return { id, sid: (await (await request.get(`/api/tasks/${id}`)).json()).task.session_id }
}

async function openNode(page: Page, project: string): Promise<void> {
  await page.getByTestId('sidebar-org').click()
  await expect(page.getByTestId('org-page')).toBeVisible()
  await page.locator(`[data-testid="org-channel"][data-key="${rowKey(project)}"]`).click()
  await expect(page.getByTestId('org-detail')).toHaveAttribute('data-key', rowKey(project))
}

async function shot(page: Page, name: string): Promise<void> {
  fs.mkdirSync(SHOTS, { recursive: true })
  await page.getByTestId('org-detail').screenshot({ path: `${SHOTS}/org-side-bar-${name}-${test.info().project.name}.png` })
}

/** The chat's kebab, now in the node's header. */
async function openKebab(page: Page) {
  const tools = page.getByTestId('org-detail-chat-tools')
  await tools.locator('.task-kebab-btn').click()
  const menu = page.locator('.task-kebab-menu:visible')
  await expect(menu).toBeVisible()
  return menu
}

test.beforeAll(async ({ request }) => {
  test.setTimeout(240_000)
  const { fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  const cwd = `${fixtureRoot}/projects/walnut`
  await createTask(request, `Side work ${STAMP}`, LED)
  await createTask(request, `Side review ${STAMP}`, LED)
  const plainWork = await createTask(request, `Plain work ${STAMP}`, PLAIN)
  const a = await lead(request, LED, cwd)
  ids.lead = a.id; ids.leadSid = a.sid
  const b = await lead(request, PLAIN, cwd)
  ids.plain = b.id; ids.plainSid = b.sid
  // A project of one task gets its own lead on first contact, never that task as its VP (3812f5cff8).
  expect(ids.plain, 'the plain project\'s contact is a lead made for it, not its one task').not.toBe(plainWork)
  expect((await (await request.get(`/api/tasks/${ids.plain}`)).json()).task?.org_role).toBe('lead')
  const board = await request.put(`/api/v1/tasks/${ids.lead}/board`, { data: { html: `<h1>Side</h1><p>${BOARD_TEXT}</p>` } })
  expect(board.ok(), await board.text()).toBe(true)
})

test.afterAll(async ({ request }) => {
  for (const id of made) await removeTask(request, id)
})

test('one header: the name once, the chat\'s labels and kebab on its right, its window keys in the kebab, no Chat / Team / Board tabs', async ({ page }) => {
  await isolateUiPrefs(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await loadHome(page)
  await openNode(page, LED)
  const detail = page.getByTestId('org-detail')
  const chat = detail.locator(`[data-testid="org-chat"] .session-panel[data-session-id="${ids.leadSid}"]`)
  await expect(chat).toBeVisible({ timeout: 30_000 })
  await expect(chat).toHaveClass(/has-host-header/)
  // The chat's own header takes no room: the node's name shows once.
  expect((await chat.locator('> .session-panel-header').boundingBox())?.height ?? 0).toBeLessThanOrEqual(1)
  await expect(detail.getByText(`${LED} VP`, { exact: true }).filter({ visible: true })).toHaveCount(1)
  await expect(detail.locator('[data-testid^="org-tab-"]')).toHaveCount(0)
  // Its counts are round keys in the user's words ("5 threads", "51 tasks working", "22 tasks waiting"), its
  // threads first, no "for you", the unit on a task count, and no dot on a task count.
  const counts = detail.getByTestId('org-detail-counts').locator('> button')
  await expect(counts.first()).toHaveAttribute('data-testid', 'org-pill-threads')
  await expect(counts.first()).toHaveText(/^\d+ threads?$/)
  for (const text of await counts.allInnerTexts()) expect(text.trim()).toMatch(/^\d+ (threads?|tasks? working|tasks? waiting|not started|needs? you)$/)
  await expect(counts.first()).toHaveClass(/\bbtn-round\b/)
  await expect(detail.locator('[data-testid="org-detail-counts"] button:not([data-testid="org-pill-threads"]):not([data-testid="org-pill-needs"]) i')).toHaveCount(0)
  // The chat's state pills (the wait, Cron, Trigger, Worker, Leader), its folded link tags and its
  // kebab are in the node's header, as on a session's title row; Changed, Files and Terminal are
  // not on it, and neither is a run status (Running, Idle): SessionPanel headerPills.
  const tools = detail.getByTestId('org-detail-chat-tools')
  await expect(tools.locator('.task-kebab-btn')).toBeVisible({ timeout: 30_000 })
  await expect(tools.locator('.session-panel-badge:not([data-header-pill]), .task-tag-pills')).toHaveCount(0)
  expect(await tools.innerText()).not.toMatch(/\b(Running|Idle|Stopped)\b/)
  const kinds = await tools.evaluate((el) => Array.from(el.children).map((c) =>
    c.matches('[data-testid="session-header-labels"]') ? 'labels'
      : c.querySelector('.task-kebab-btn') ? 'kebab'
      : c.matches('.thread-mode-pill') ? 'thread-mode'
      : c.matches('.session-panel-minimize') ? 'minimize'
      : c.matches('.session-panel-watch') ? 'watch'
      : c.matches('.session-panel-locate') ? 'locate'
      : c.matches('.task-row-pill, .task-waiting-chip, [data-header-pill]') ? 'pill'
      : `UNKNOWN:${c.className}`))
  expect(kinds.filter((k) => k.startsWith('UNKNOWN')), `header tools: ${kinds}`).toEqual([])
  // Only the labels and the kebab are on the row (2026-11-23, the user: "just move all these to the
  // drop done"): no eye, crosshair, minus or tag count there, and the kebab is last.
  expect(kinds.filter((k) => ['watch', 'locate', 'minimize', 'labels'].includes(k)), `header tools: ${kinds}`).toEqual([])
  await expect(detail.locator('.org-detail-head [data-testid="session-watch-btn"], .org-detail-head [data-testid="session-locate-btn"], .org-detail-head .session-panel-minimize')).toHaveCount(0)
  const order = kinds.filter((k) => k !== 'thread-mode')
  expect(order[order.length - 1], `header tools: ${kinds}`).toBe('kebab')
  // They lead the kebab instead, in the order the row had them: Watch, Locate, Minimize.
  const menu = await openSessionKebab(tools)
  await expect(menu.getByTestId('task-kebab-watch')).toBeVisible({ timeout: 30_000 })
  const rows = await menu.locator('.task-kebab-item').evaluateAll((els) => els.map((el) => el.getAttribute('data-testid') ?? ''))
  const at = (id: string) => rows.indexOf(id)
  expect(at('task-kebab-watch'), `menu rows: ${rows}`).toBe(0)
  expect(at('session-menu-locate'), `menu rows: ${rows}`).toBe(1)
  expect(at('session-menu-minimize'), `menu rows: ${rows}`).toBe(2)
  // Named as its key was: the Org page hands it no locator of its own, so it finds the task on Home.
  await expect(menu.getByTestId('session-menu-locate')).toHaveText('Find on Home')
  await closeSessionKebab(tools)
  await expect(detail.locator('.org-detail-head').getByText('Changed', { exact: true })).toHaveCount(0)
  await expect(detail.locator('.org-detail-head').getByText('Files', { exact: true })).toHaveCount(0)
  await expect(detail.getByTestId('org-rail-toggle')).toHaveAttribute('aria-pressed', 'true')
  await expect(chat.getByText('I processed your message: snapshot-clean-turn:Started.').or(chat.getByText('Started.')).first()).toBeVisible({ timeout: 60_000 })
  // One row on the avatar's centre line (the user's pick of 2026-11-23, design 4): the name, every
  // count and every key at the right share the avatar's centre, at each width that keeps one row.
  for (const width of [1440, 1280, 1100]) {
    await page.setViewportSize({ width, height: 900 })
    await expect.poll(async () => (await headParts(detail)).tools.length, { message: `${width}px: the keys at the right are drawn` }).toBeGreaterThanOrEqual(2)
    const parts = await headParts(detail)
    expect(parts.counts.length, `${width}px: the counts are drawn`).toBeGreaterThanOrEqual(1)
    for (const [what, list] of [['the name', [parts.name]], ['a count', parts.counts], ['a key at the right', parts.tools]] as const) {
      for (const b of list) expect(Math.abs(b.cy - parts.avatar.cy), `${width}px: ${what} stands on the avatar's centre line (${b.cy} against ${parts.avatar.cy})`).toBeLessThanOrEqual(1)
    }
  }
  await page.setViewportSize({ width: 1440, height: 900 })
  await shot(page, 'header')
})

test('a narrow node keeps only the kebab and the side bar\'s switch at its right: the chat\'s pills lead the kebab and still open', async ({ page, request }) => {
  // A subtask makes the lead a leader, so its chat has a state pill (Leader) to place.
  const { task: kid } = await post<{ task: { id: string } }>(request, '/api/tasks', { title: `Side kid ${STAMP}`, project: LED, source: 'local', parent_task_id: ids.lead })
  try {
    await isolateUiPrefs(page)
    await page.setViewportSize({ width: 1440, height: 900 })
    await loadHome(page)
    await openNode(page, LED)
    const detail = page.getByTestId('org-detail')
    const tools = detail.getByTestId('org-detail-chat-tools')
    // Wide: the pill is on the header's line, before the kebab.
    await expect(tools.getByTestId('leader-pill')).toBeVisible({ timeout: 30_000 })
    // Narrow: the header's right holds the kebab alone (and the side bar's switch beside it).
    await page.setViewportSize({ width: 960, height: 900 })
    await expect.poll(() => detail.evaluate((el) => el.clientWidth)).toBeLessThanOrEqual(640)
    await expect(tools.getByTestId('leader-pill')).toHaveCount(0)
    const shown = await tools.evaluate((el) => Array.from(el.children)
      .filter((c) => (c as HTMLElement).getClientRects().length > 0 && getComputedStyle(c).display !== 'none')
      .map((c) => (c.querySelector('.task-kebab-btn') ? 'kebab' : c.className)))
    expect(shown, `header tools: ${shown}`).toEqual(['kebab'])
    await expect(detail.getByTestId('org-rail-toggle')).toBeVisible()
    // The name keeps its room: it is not cut.
    const title = detail.getByTestId('org-detail-title')
    expect(await title.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
    // Two lines (the user's pick, design 2): the name's line holds the keys at the right on one centre;
    // the counts stand under the name, starting where it starts; the avatar is centred on both lines.
    const parts = await headParts(detail)
    expect(parts.tools.length, 'the kebab and the side bar\'s switch').toBe(2)
    for (const b of parts.tools) expect(Math.abs(b.cy - parts.name.cy), `a key at the right shares the name's centre line (${b.cy} against ${parts.name.cy})`).toBeLessThanOrEqual(1)
    expect(parts.counts.length, 'the counts are drawn').toBeGreaterThanOrEqual(1)
    for (const b of parts.counts) {
      expect(b.top, 'a count stands under the name').toBeGreaterThanOrEqual(parts.name.bottom - 1)
      expect(Math.abs(b.cy - parts.counts[0]!.cy), 'the counts share one line').toBeLessThanOrEqual(1)
    }
    expect(Math.abs(parts.counts[0]!.x - parts.name.x), 'the counts start where the name starts').toBeLessThanOrEqual(1)
    const middle = (parts.name.top + Math.max(...parts.counts.map((b) => b.bottom))) / 2
    expect(Math.abs(parts.avatar.cy - middle), `the avatar is centred on the two lines (${parts.avatar.cy} against ${middle})`).toBeLessThanOrEqual(1.5)
    // The kebab's first row is the pills, above Watch; the pill opens its list over the menu, which stays.
    const menu = await openSessionKebab(tools)
    const pills = menu.getByTestId('session-menu-pills')
    await expect(pills.getByTestId('leader-pill')).toBeVisible({ timeout: 30_000 })
    const pillsBox = await pills.boundingBox()
    const watchBox = await menu.getByTestId('task-kebab-watch').boundingBox()
    expect((pillsBox?.y ?? 0) < (watchBox?.y ?? 0)).toBe(true)
    await pills.getByTestId('leader-pill').click()
    const flyout = page.getByTestId('leader-subtasks-flyout')
    await expect(flyout).toBeVisible()
    await expect(flyout.getByTestId('leader-sub-row')).toContainText(`Side kid ${STAMP}`)
    await expect(menu).toBeVisible()
    // Beside the menu, never over its rows, and inside the window.
    await expect.poll(async () => {
      const f = (await flyout.boundingBox())!, m = (await menu.boundingBox())!
      return (f.x + f.width <= m.x + 1 || f.x >= m.x + m.width - 1) && f.x >= 0 && f.x + f.width <= 960
    }).toBe(true)
    await shot(page, 'narrow-pills-in-kebab')
    // Escape closes the pill's list first, then the menu.
    await page.keyboard.press('Escape')
    await expect(flyout).toHaveCount(0)
    await expect(menu).toBeVisible()
    await closeSessionKebab(tools)
    // Wide again: the pill is back on the line.
    await page.setViewportSize({ width: 1440, height: 900 })
    await expect(tools.getByTestId('leader-pill')).toBeVisible()
  } finally {
    await removeTask(request, kid.id)
  }
})

/** A beat a person can follow, only while recording (PW_VIDEO, walnut-dev webkit --video). */
const beat = (page: Page) => (process.env.PW_VIDEO ? page.waitForTimeout(1200) : Promise.resolve())

test('Minimize in the node\'s kebab puts its chat on the taskbar; the chip brings the node back from another one', async ({ page }) => {
  await isolateUiPrefs(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await loadHome(page)
  await openNode(page, LED)
  const detail = page.getByTestId('org-detail')
  const chat = detail.locator(`[data-testid="org-chat"] .session-panel[data-session-id="${ids.leadSid}"]`)
  await expect(chat).toBeVisible({ timeout: 30_000 })
  const chip = page.locator(`.session-taskbar-chip[data-session-id="${ids.leadSid}"]`)
  await expect(chip).toHaveCount(0)
  await beat(page)
  await (await kebabRow(detail.getByTestId('org-detail-chat-tools'), 'session-menu-minimize')).click()
  await expect(chip).toBeVisible()
  await beat(page)
  // Off to another node: the chip stays on the bar.
  await page.locator(`[data-testid="org-channel"][data-key="${rowKey(PLAIN)}"]`).click()
  await expect(detail).toHaveAttribute('data-key', rowKey(PLAIN))
  await expect(chip).toBeVisible()
  await beat(page)
  // The chip selects its node (never a second copy of its chat beside the page) and leaves the bar.
  await chip.locator('.session-taskbar-open').click()
  await expect(detail).toHaveAttribute('data-key', rowKey(LED))
  await expect(chat).toBeVisible({ timeout: 30_000 })
  await expect(page.locator(`[data-testid="org-side"][data-session-id="${ids.leadSid}"]`)).toHaveCount(0)
  await expect(chip).toHaveCount(0)
  await beat(page)
})

test('Watch, Locate and Tags in the node\'s kebab do what their keys did: Watch toggles the task, Tags opens its list under the kebab', async ({ page, request }) => {
  await isolateUiPrefs(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  // Two plain tags of this test's own on the lead, so the menu's Tags row has a list to open.
  const tags = [`side-a-${STAMP}`, `side-b-${STAMP}`]
  const tagged = await request.patch(`/api/tasks/${ids.lead}`, { data: { add_tags: tags } })
  expect(tagged.ok(), await tagged.text()).toBe(true)
  try {
    await loadHome(page)
    await openNode(page, LED)
    const tools = page.getByTestId('org-detail-chat-tools')
    const menu = page.locator('.task-kebab-menu')
    const watched = async () => !!((await (await request.get(`/api/tasks/${ids.lead}`)).json()).task?.watched_at)
    // Watch: named for what a click does, and the task is watched, as the eye did.
    let row = await kebabRow(tools, 'task-kebab-watch')
    await expect(row).toHaveText('Watch')
    await beat(page)
    await row.click()
    await expect(menu).toHaveCount(0)
    await expect.poll(watched, { timeout: 20_000 }).toBe(true)
    row = await kebabRow(tools, 'task-kebab-watch')
    await expect(row).toHaveText('Stop watching')
    // The task's own rows do not repeat it.
    await expect(menu.getByTestId('task-kebab-watch')).toHaveCount(1)
    await row.click()
    await expect.poll(watched, { timeout: 20_000 }).toBe(false)
    // Tags: its count in the row; a click opens the tag list under the kebab, a press outside closes it.
    row = await kebabRow(tools, 'session-menu-tags')
    await expect(row.getByTestId('session-menu-tags-count')).toHaveText(/^[2-9]\d*$/)
    await row.click()
    await expect(menu).toHaveCount(0)
    const flyout = page.locator('[data-testid="session-header-labels-flyout"]:visible')
    await expect(flyout).toBeVisible()
    for (const t of tags) await expect(flyout).toContainText(t)
    const kebab = await tools.locator('.task-kebab-btn').boundingBox()
    const list = await flyout.boundingBox()
    expect(list && kebab && list.y >= kebab.y + kebab.height - 1, 'the list opens under the kebab').toBe(true)
    await page.getByTestId('org-detail-title').click()
    await expect(flyout).toHaveCount(0)
    // Locate: as its crosshair did, it finds the node's task on Home (main:locate-task, then Home).
    await page.evaluate(() => {
      const w = window as unknown as { __located?: string }
      window.addEventListener('main:locate-task', (e) => { w.__located = (e as CustomEvent<{ taskId: string }>).detail.taskId }, { once: true })
    })
    await (await kebabRow(tools, 'session-menu-locate')).click()
    await expect.poll(() => page.evaluate(() => (window as unknown as { __located?: string }).__located ?? '')).toBe(ids.lead)
    await expect(page.getByTestId('org-page')).toHaveCount(0)
  } finally {
    await request.patch(`/api/tasks/${ids.lead}`, { data: { remove_tags: tags } })
  }
})

test('the kebab\'s Open group holds Changed, Files, Terminal and Board: Files opens beside the chat, Board opens the side bar on it', async ({ page }) => {
  await isolateUiPrefs(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await loadHome(page)
  await openNode(page, LED)
  const detail = page.getByTestId('org-detail')
  const chat = detail.locator(`[data-testid="org-chat"] .session-panel[data-session-id="${ids.leadSid}"]`)
  await expect(chat).toBeVisible({ timeout: 30_000 })
  let menu = await openKebab(page)
  await openKebabGroup(menu, 'session-kebab-open')
  await expect(menu.getByTestId('session-menu-changed')).toBeVisible()
  await expect(menu.getByTestId('session-menu-files')).toBeVisible()
  await expect(menu.getByTestId('session-menu-terminal')).toBeVisible()
  await expect(menu.getByTestId('session-menu-board')).toBeVisible()
  await page.screenshot({ path: `${SHOTS}/org-side-bar-kebab-${test.info().project.name}.png`, clip: { x: 700, y: 0, width: 740, height: 520 } })
  // Files opens full-screen with the chat beside it, as a session column's Files does; the panel's
  // own header is back there, so its Files chip (or Escape) closes it again.
  await menu.getByTestId('session-menu-files').click()
  await expect(chat).toHaveClass(/is-changed-open/)
  await expect(chat.locator('.chat-input-textarea')).toBeVisible()
  await expect(chat).not.toHaveClass(/has-host-header/)
  await shot(page, 'files')
  await chat.locator('.session-header-tool[data-header-id="files"]').click()
  await expect(chat).not.toHaveClass(/is-changed-open/)
  // Its view closed, it stays full screen on the chat (the user's 2026-10-27 rule); Esc leaves it,
  // and the node's header holds the chat's controls again.
  await page.keyboard.press('Escape')
  await expect(chat).toHaveClass(/has-host-header/)
  await expect(page.getByTestId('org-detail-chat-tools').locator('.task-kebab-btn')).toBeVisible()

  // Board: the side bar's Tasks on the lead's Board, the chat still beside it.
  await detail.getByTestId('org-top-threads').click()
  menu = await openKebab(page)
  await openKebabGroup(menu, 'session-kebab-open')
  await menu.getByTestId('session-menu-board').click()
  await expect(detail.getByTestId('org-top')).toHaveAttribute('data-view', 'task')
  await expect(detail.getByTestId('org-task-mode-board')).toHaveAttribute('aria-checked', 'true')
  await expect(detail.getByTestId('org-rail-board')).toBeVisible()
  await expect(chat).toBeVisible()
  await detail.getByTestId('org-rail-board').getByTestId('board-view-custom').click()
  await expect(detail.getByTestId('org-rail-board').frameLocator('iframe').first().getByText(BOARD_TEXT)).toBeVisible({ timeout: 30_000 })
  await shot(page, 'board')
})

test('Tasks as All tasks or Board, kept per node; sections fold by default; an old Status or Team opens All tasks; a node with no Board offers none', async ({ page }) => {
  await isolateUiPrefs(page)
  // What an older build kept: the lead left on Team, the plain project's VP on Status (once per tab, so the
  // picks this spec makes survive its reload).
  await page.addInitScript(([key, value]) => {
    if (sessionStorage.getItem('pw-old-task-mode')) return
    sessionStorage.setItem('pw-old-task-mode', '1')
    try { localStorage.setItem(key, value) } catch { /* storage off */ }
  }, ['open-walnut-view:org.node.taskMode', JSON.stringify([[rowKey(LED), 'team'], [rowKey(PLAIN), 'status']])] as const)
  await page.setViewportSize({ width: 1440, height: 900 })
  await loadHome(page)
  await openNode(page, LED)
  const detail = page.getByTestId('org-detail')
  await detail.getByTestId('org-top-task').click()
  await expect(detail.getByTestId('org-top-task')).toHaveText('Tasks 2')
  // Two ways only (2026-11-12, the user: "under tasks, just show all taks, and then board").
  await expect.poll(() => detail.getByTestId('org-task-modes').getByRole('radio').evaluateAll((els) => els.map((e) => e.getAttribute('data-testid'))), { timeout: 30_000 })
    .toEqual(['org-task-mode-all', 'org-task-mode-board'])
  await expect(detail.getByTestId('org-task-modes').getByRole('radio')).toHaveText(['All tasks', 'Board'])
  await expect(detail.getByTestId('org-task-view')).toHaveAttribute('data-mode', 'all')
  await expect(detail.getByTestId('org-task-mode-all')).toHaveAttribute('aria-checked', 'true')
  await expect(detail.getByTestId('org-task-tabs')).toHaveCount(0)
  await expect(detail.getByTestId('org-rail').getByTestId('org-team')).toHaveCount(0)
  // One list: each section open or folded by its default (only what needs the user and what he
  // watches open; Working folds like what waits and what is done, 2026-11-23). The team's work
  // nobody started is under Not started, folded.
  const OPEN_BY_DEFAULT = ['watching', 'needs']
  const sections = detail.getByTestId('org-task-section')
  await expect(taskSection(detail, 'notstarted')).toBeVisible({ timeout: 30_000 })
  for (const tab of await sections.evaluateAll((els) => els.map((e) => e.getAttribute('data-tab') ?? ''))) {
    const open = OPEN_BY_DEFAULT.includes(tab)
    await expect(taskSection(detail, tab as OrgSectionTab), tab).toHaveAttribute('data-open', open ? '1' : '0')
    await expect(taskSection(detail, tab as OrgSectionTab).getByTestId('org-task-section-head'), tab).toHaveAttribute('aria-expanded', String(open))
  }
  const sideWork = detail.getByTestId('org-rail').locator('[data-testid="org-task-row"]', { hasText: `Side work ${STAMP}` })
  await expect(sideWork).toHaveCount(0)
  await openSection(detail, 'notstarted')
  await expect(sideWork).toBeVisible()
  // A row is its state's circle and its name: no line under it, no time, no avatar (2026-11-23).
  await expect(sideWork.locator('.org-task-circle')).toHaveAttribute('data-row-mark', 'not-started')
  await expect(sideWork.locator('.org-task-title')).toHaveText(`Side work ${STAMP}`)
  await expect(sideWork).toHaveText(`Side work ${STAMP}`)
  await expect(sideWork.locator('[data-testid="org-task-note"], .org-task-avatar')).toHaveCount(0)
  await expect(sideWork).not.toHaveAttribute('title', /.*/)
  // Its circle wears Home's muted tone for work nobody started, never a session's blue.
  expect(await sideWork.locator('.org-task-circle').evaluate((el) => {
    const muted = document.createElement('span')
    muted.style.color = 'var(--fg-muted)'
    document.body.appendChild(muted)
    const want = getComputedStyle(muted).color
    muted.remove()
    return getComputedStyle(el).color === want
  }), 'the Not started circle is muted').toBe(true)
  await shot(page, 'all-tasks')
  // Board, kept across a reload; back on All tasks the opened section is still open.
  await detail.getByTestId('org-task-mode-board').click()
  await expect(detail.getByTestId('org-task-view')).toHaveAttribute('data-mode', 'board')
  await page.reload()
  await expect(detail).toHaveAttribute('data-key', rowKey(LED))
  await expect(detail.getByTestId('org-task-view')).toHaveAttribute('data-mode', 'board')
  await detail.getByTestId('org-task-mode-all').click()
  await expect(detail.getByTestId('org-task-view')).toHaveAttribute('data-mode', 'all')
  await expect(taskSection(detail, 'notstarted')).toHaveAttribute('data-open', '1')
  await expect(sideWork).toBeVisible()

  // The plain project's VP keeps no Board: All tasks only, with no switch (its old Status read as All tasks), and no
  // Board row in its kebab. It is a real VP since 3812f5cff8 (its one task no longer stands in), so it keeps Threads
  // and opens on them, as every VP does; Tasks is one click away.
  await page.locator(`[data-testid="org-channel"][data-key="${rowKey(PLAIN)}"]`).click()
  await expect(detail).toHaveAttribute('data-key', rowKey(PLAIN))
  await expect(detail.getByTestId('org-top')).toHaveAttribute('data-view', 'threads')
  await detail.getByTestId('org-top-task').click()
  await expect(detail.getByTestId('org-top-task')).toHaveText('Tasks 1')
  await expect(detail.getByTestId('org-task-view')).toHaveAttribute('data-mode', 'all')
  // One way to draw its work, so no switch at all.
  await expect(detail.getByTestId('org-task-modes')).toHaveCount(0)
  // Folds are per node: the led node's opened Not started leaves the plain VP's sections at their
  // defaults (its one task may have started by now, so read whichever sections it shows).
  const plainSections = detail.getByTestId('org-task-section')
  await expect(plainSections.first()).toBeVisible()
  for (const sec of await plainSections.all()) {
    const tab = await sec.getAttribute('data-tab')
    await expect(sec).toHaveAttribute('data-open', ['watching', 'needs'].includes(tab ?? '') ? '1' : '0')
  }
  const chat = detail.locator(`[data-testid="org-chat"] .session-panel[data-session-id="${ids.plainSid}"]`)
  await expect(chat).toBeVisible({ timeout: 30_000 })
  const menu = await openKebab(page)
  await openKebabGroup(menu, 'session-kebab-open')
  await expect(menu.getByTestId('session-menu-files')).toBeVisible()
  await expect(menu.getByTestId('session-menu-board')).toHaveCount(0)
  await page.keyboard.press('Escape')
})

test('full screen is the pop-up sheet with margins, kept across a reload; close and back from the header', async ({ page }) => {
  await isolateUiPrefs(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await loadHome(page)
  await openNode(page, LED)
  const detail = page.getByTestId('org-detail')
  const rail = detail.getByTestId('org-rail')
  const box = async () => (await rail.boundingBox())!
  await expect(rail).toBeVisible()
  const railBefore = await box()
  await expect(detail.getByTestId('org-rail-handle')).toHaveCount(1)
  await detail.getByTestId('org-rail-fullscreen').click()
  await expect(rail).toHaveAttribute('data-fullscreen', '1')
  await expect(rail).toHaveClass(/open-walnut-fullscreen/)
  // The session panel's sheet: over the page area beside the sidebar, a margin on every side
  // (about a tenth of the area left and right), the backdrop around it. Never the whole window.
  const area = await page.evaluate(() => {
    // Written on the sheet itself (fullscreen-area.ts), not inherited.
    const left = parseFloat(getComputedStyle(document.querySelector('[data-testid="org-rail"]')!).getPropertyValue('--fullscreen-left')) || 0
    return { left, width: window.innerWidth - left, height: window.innerHeight }
  })
  await expect.poll(async () => (await box()).width).toBeGreaterThan(railBefore.width + 300)
  const sheet = await box()
  const leftGap = sheet.x - area.left
  const rightGap = area.left + area.width - (sheet.x + sheet.width)
  expect(leftGap).toBeGreaterThan(area.width * 0.05)
  expect(Math.abs(leftGap - rightGap)).toBeLessThan(4)
  expect(sheet.y).toBeGreaterThanOrEqual(8)
  expect(area.height - (sheet.y + sheet.height)).toBeGreaterThanOrEqual(8)
  expect(sheet.height).toBeGreaterThan(area.height * 0.9)
  await expect(page.locator('.open-walnut-fullscreen-backdrop')).toBeVisible()
  // Every view of the side bar works in the sheet, Threads included.
  await detail.getByTestId('org-top-threads').click()
  await expect(detail.getByTestId('org-top')).toHaveAttribute('data-view', 'threads')
  await expect(rail).toHaveAttribute('data-fullscreen', '1')
  await shot(page, 'fullscreen')
  // Back to Tasks, so the Threads dot below is not read away by a Threads view on show.
  await detail.getByTestId('org-top-task').click()
  // One state of the tab: a reload keeps it.
  await page.reload()
  await expect(rail).toHaveAttribute('data-fullscreen', '1')
  await expect(page.locator('.open-walnut-fullscreen-backdrop')).toBeVisible()
  // Esc leaves it, and the rail is back beside the chat at its own width.
  await page.keyboard.press('Escape')
  await expect(rail).not.toHaveAttribute('data-fullscreen', '1')
  await expect(page.locator('.open-walnut-fullscreen-backdrop')).toHaveCount(0)
  await expect.poll(async () => Math.abs((await box()).width - railBefore.width)).toBeLessThan(20)
  await expect(detail.getByTestId('org-rail-handle')).toHaveCount(1)
  // A click on the backdrop leaves it too, and a reload then stays out of it.
  await detail.getByTestId('org-rail-fullscreen').click()
  await expect(rail).toHaveAttribute('data-fullscreen', '1')
  const s2 = await box()
  await page.mouse.click(area.left + (s2.x - area.left) / 2, area.height / 2)
  await expect(rail).not.toHaveAttribute('data-fullscreen', '1')
  await page.reload()
  await expect(rail).toBeVisible()
  await expect(rail).not.toHaveAttribute('data-fullscreen', '1')
  // The × of a full-screen side bar closes it and its sheet: back from the header, it is beside the chat.
  await detail.getByTestId('org-rail-fullscreen').click()
  await detail.getByTestId('org-rail-close').click()
  await expect(rail).toHaveCount(0)
  await expect(page.locator('.open-walnut-fullscreen-backdrop')).toHaveCount(0)
  await detail.getByTestId('org-rail-toggle').click()
  await expect(rail).toBeVisible()
  await expect(rail).not.toHaveAttribute('data-fullscreen', '1')

  // Close: the chat takes the node; the header's switch brings it back.
  await detail.getByTestId('org-rail-close').click()
  await expect(detail.getByTestId('org-rail')).toHaveCount(0)
  await expect(detail.getByTestId('org-rail-toggle')).toHaveAttribute('aria-pressed', 'false')
  // News while closed: the switch is dotted.
  const { walnutHome } = await discoverBrowserFixture(TEST_PORT)
  const at = new Date().toISOString()
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  fs.writeFileSync(`${walnutHome}/org/threads/${ids.lead}.json`, JSON.stringify({ version: 1, taskId: ids.lead, threads: [
    { id: 'th-00000000c001', title: 'Side bar news', titled: true, state: 'answered', reply: 'Done and live', createdAt: at, updatedAt: at,
      messages: [{ id: 'tm-00000000c001', at, text: 'is it live?', via: 'chat', answer: { at, text: 'Yes.' } }] },
  ] }))
  await page.reload()
  await expect(detail.getByTestId('org-rail-toggle-new')).toBeVisible({ timeout: 30_000 })
  await shot(page, 'closed')
  await detail.getByTestId('org-rail-toggle').click()
  await expect(detail.getByTestId('org-rail')).toBeVisible()
  await expect(detail.getByTestId('org-top-threads')).toContainText('1')
  await expect(detail.getByTestId('org-top-threads-new')).toBeVisible()
  await detail.getByTestId('org-top-threads').click()
  await expect(detail.getByTestId('org-top-threads-new')).toHaveCount(0)
  // The toggle closes it too.
  await detail.getByTestId('org-rail-toggle').click()
  await expect(detail.getByTestId('org-rail')).toHaveCount(0)
  await expect(detail.getByTestId('org-rail-toggle-new')).toHaveCount(0)
  await detail.getByTestId('org-rail-toggle').click()
  await expect(detail.getByTestId('org-top')).toHaveAttribute('data-view', 'threads')

  // In the sheet, a thread's Follow up box is on its card with no click; Esc there closes the sheet
  // (the box is no layer of its own) and keeps what was typed.
  await detail.getByTestId('org-rail-fullscreen').click()
  await expect(rail).toHaveAttribute('data-fullscreen', '1')
  await expect(detail.getByTestId('org-thread-follow-input').first()).toBeVisible()
  await detail.getByTestId('org-thread-follow-input').first().fill('kept words')
  await detail.getByTestId('org-thread-follow-input').first().press('Escape')
  await expect(rail).not.toHaveAttribute('data-fullscreen', '1')
  await expect(detail.getByTestId('org-thread-follow-input').first()).toHaveValue('kept words')
  await detail.getByTestId('org-thread-follow-input').first().fill('')

  // A task opened from the sheet opens beside the page with the sheet gone, never under it.
  await detail.getByTestId('org-top-task').click()
  await detail.getByTestId('org-task-mode-all').click()
  await detail.getByTestId('org-rail-fullscreen').click()
  await expect(rail).toHaveAttribute('data-fullscreen', '1')
  await openAllSections(detail)
  await detail.getByTestId('org-task-row').first().click()
  await expect(rail).not.toHaveAttribute('data-fullscreen', '1')
  await expect(page.locator('.open-walnut-fullscreen-backdrop')).toHaveCount(0)
  await expect(page.getByTestId('org-side')).toBeVisible()
  // The opened task's card: Lock and Close stay at the top of a title that wraps, on its first line.
  await expect(page.getByTestId('org-side-title')).not.toHaveText('Loading…')
  await expectTitleOnKeysLine(page.getByTestId('org-side').locator('.org-side-card-head'), "the opened task's card head")
})

test('a narrow window stacks the side bar above the chat, with no widen; a link naming Team opens All tasks once', async ({ page }) => {
  await isolateUiPrefs(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await loadHome(page)
  await openNode(page, PLAIN)
  const detail = page.getByTestId('org-detail')
  // An old link to the team (a row's "Open tasks" still says team): the side bar opens on All tasks,
  // and the URL lets go of the tab.
  await page.evaluate((key) => {
    const url = new URL(window.location.href)
    url.searchParams.set('node', key)
    url.searchParams.set('tab', 'team')
    window.history.replaceState(window.history.state, '', url.toString())
  }, rowKey(LED))
  await page.reload()
  await expect(detail).toHaveAttribute('data-key', rowKey(LED))
  await expect(detail.getByTestId('org-top')).toHaveAttribute('data-view', 'task')
  await expect(detail.getByTestId('org-task-view')).toHaveAttribute('data-mode', 'all')
  await expect(page).not.toHaveURL(/tab=/)

  await page.setViewportSize({ width: 900, height: 900 })
  await expect(detail.getByTestId('org-rail')).toHaveAttribute('data-placement', 'top')
  // Above the chat the side bar opens into the same sheet.
  await detail.getByTestId('org-rail-fullscreen').click()
  await expect(detail.getByTestId('org-rail')).toHaveAttribute('data-fullscreen', '1')
  await page.keyboard.press('Escape')
  await expect(detail.getByTestId('org-rail')).not.toHaveAttribute('data-fullscreen', '1')
  await expect(detail.locator('[data-testid="org-chat"] .session-panel')).toBeVisible()
  await shot(page, 'narrow')
})

test('Quote on an ask in the side bar puts it into the chat beside it', async ({ page, request }) => {
  const { fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  const id = await createTask(request, `Side lease ${STAMP}`, LED)
  const { sessionId } = await post<{ sessionId: string }>(request, '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: 'snapshot-clean-turn:Ready.', taskId: id })
  const sent = await request.post('/api/v1/human-inbox', {
    headers: { 'x-walnut-caller-sid': sessionId },
    data: { subject: `Sign the side lease ${STAMP}`, type: 'action_required', user_kind: 'user_own', user_kind_why: 'The spec plays a decision only the user makes', markdown: 'Pick one. Both choices were tested and cost the same; the work waits on this pick.', actions: [{ id: 'yes', label: 'Yes', description: 'Sign the lease as drafted' }] },
  })
  expect(sent.status(), await sent.text()).toBe(201)
  await expect.poll(async () => ((await (await request.get(`/api/tasks/${id}`)).json()).task?.user_status?.source ?? ''), { timeout: 60_000 }).toBe('letter')

  await isolateUiPrefs(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await loadHome(page)
  await openNode(page, LED)
  const detail = page.getByTestId('org-detail')
  await detail.getByTestId('org-top-task').click()
  await detail.getByTestId('org-task-mode-all').click()
  await openSection(detail, 'needs')
  const row = detail.locator(`[data-testid="org-alert"][data-task-id="${id}"]`)
  await expect(row).toBeVisible({ timeout: 60_000 })
  const composer = detail.locator(`[data-testid="org-chat"] .session-panel[data-session-id="${ids.leadSid}"] .chat-input-textarea`)
  await expect(composer).toBeVisible({ timeout: 30_000 })
  await row.getByTestId('org-alert-quote').click()
  await expect(composer).toHaveValue(new RegExp(`^> Side lease ${STAMP}: `), { timeout: 30_000 })
  await expect(composer).toBeFocused()
  await expect(detail.getByTestId('org-rail')).toBeVisible()
})

test('What it reads from the node\'s kebab: Escape gives the focus back to that kebab, in the node\'s header', async ({ page }) => {
  // The Org page draws the chat's kebab in its own header, outside the session panel: the dialog took the
  // focus back to nowhere (2026-12-17, a walk on the user's data). It goes back to the menu that opened it.
  await isolateUiPrefs(page)
  await pinPageFlags(page, { session_context_layers: true })
  await page.setViewportSize({ width: 1440, height: 900 })
  await loadHome(page)
  await openNode(page, LED)
  await expect(page.getByTestId('org-detail').locator(`[data-testid="org-chat"] .session-panel[data-session-id="${ids.leadSid}"]`)).toBeVisible({ timeout: 30_000 })
  const menu = await openKebab(page)
  await openKebabGroup(menu, 'session-kebab-session')
  await menu.getByTestId('session-kebab-context-layers').click()
  const dialog = page.getByTestId('session-context-layers')
  await expect(dialog.getByTestId('scl-start')).toBeVisible({ timeout: 30_000 })
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect.poll(() => page.evaluate(() => !!document.activeElement?.closest('[data-testid="org-detail-chat-tools"] .task-kebab-btn'))).toBe(true)
})
