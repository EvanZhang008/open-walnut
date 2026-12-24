/**
 * The workers line under a lead's chat, open: one worker a row (2026-12-22, the user, on eleven
 * workers drawn as wrapping chips: "this should list in a vertical clean way, not like this, so
 * messy"). Every row starts at one left edge, shows its whole title, and ends in its open mark and its
 * unlink key at one right edge, inside the column, by itself after the lead's turn and inside the live
 * turn's "<engine> is working…" row (SessionWorkingIndicator.tsx). 2026-11-25: at 820px (a 508px
 * column) the lead's own turn widened the line past the column: the nested row is a flex item, and a
 * flex item's min-width is its content's unless it says otherwise.
 *
 * On a phone (390px) a row is 44px tall and no finger target covers another: the first worker's
 * target once covered the toggle, so a tap meant to fold the list opened that worker (2026-11-25).
 */
import fs from 'node:fs/promises'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { REAL_PANEL, patchClientConfig } from './draft-helpers'
import { isolateUiPrefs, presetPanelView } from './todo-panel-helpers'
import { call, kanbanApi, pollUntil, startSession, type KanbanApi } from './board-kanban-fixture'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const PROJECT = 'Workers Narrow'
const litter: string[] = []
let api: KanbanApi
let lead = ''
let leadSid = ''
let fewLead = ''
let fewLeadSid = ''
/** The lead's workers: id to title, id to its session. */
const workerTitles: Record<string, string> = {}
const workerSids: Record<string, string> = {}
const PLAN = 'Planned the work in eleven parts. Each part has its own worker and its own tests, '
  + 'and each reports back here when it is done. The service parts go first, then the hosts, then the phone app and the docs. '
  + 'Nothing ships until its part passes its own checks on the cloud box, and the phone part waits for the hosts.'
const LEAD_TITLE = `Narrow column lead ${Date.now().toString(36)}`
const FEW_TITLE = `Two workers lead ${Date.now().toString(36)}`

// Made up, in the shapes of real ones: short and long, English and Chinese in one title.
const TITLES = [
  'Part 1: one process manager runs every service on each machine, and the desktop app only asks it to start or stop them',
  'Part 2: health checks per host',
  // "Report page: beta and gamma, its own test package"
  '\u62a5\u8868\u9875\uff1abeta \u548c gamma\uff0c\u5355\u72ec\u7684\u6d4b\u8bd5\u5305',
  // "Import rows align with v1: the design gaps that are left, and the old export page moved over in one step"
  '\u5bfc\u5165\u8868\u5bf9\u9f50 v1\uff1a\u8865\u9f50\u5269\u4e0b\u7684\u8bbe\u8ba1\u5dee\u522b\uff0c\u518d\u628a\u65e7\u7684 export page \u4e00\u6b21\u642c\u8fc7\u6765 \u00b7 Import Guard',
  'Docs',
  // "One fixed list of error codes for the whole app"
  '\u9519\u8bef\u7801\u7edf\u4e00\uff1a\u5168\u5e94\u7528\u4e00\u4efd\u56fa\u5b9a\u7684\u5b9a\u4e49',
  'Part 7: the settings page keeps a draft until it is saved',
  'Part 8: https://example.com/a/very/long/link/with/no/space/in/it/that/has/to/break/inside/the/word/somewhere',
  // "Retire the old sync package: move what is left, then clear its references"
  '\u9000\u5f79\u65e7\u5305 AcmeSyncPlugins\uff1a\u642c\u8d70\u5269\u4e0b\u7684\uff0c\u518d\u6e05\u5f15\u7528',
  'Part 10: high-level component tests first, pending until each milestone \u00b7 End-to-End',
  'Part 11: phone app',
]
const LINE_WORDS = `${TITLES.length} subtasks are working\u2026`

test.use({ viewport: { width: 820, height: 800 }, deviceScaleFactor: 1 })
test.describe.configure({ mode: 'serial' })

const task = (body: Record<string, unknown>) => call<{ task: { id: string } }>(api, 'POST', '/api/tasks', { project: PROJECT, source: 'local', ...body })

test.beforeAll(async () => {
  test.setTimeout(300_000)
  const { fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  api = kanbanApi(TEST_PORT, fixtureRoot)
  lead = (await task({ title: LEAD_TITLE })).task.id
  litter.push(lead)
  // A reply a few lines long: the chat fits a phone's screen until the open workers line grows it past.
  leadSid = await startSession(api, lead, `snapshot-clean-turn:${PLAN}`)
  for (const title of TITLES) {
    const id = (await task({ title, parent_task_id: lead })).task.id
    litter.push(id)
    workerTitles[id] = title
    workerSids[id] = await startSession(api, id, 'slow:900000 snapshot-clean-turn:Worker finished.')
  }
  // A lead with two workers: a short list folds too (2026-11-25, the user: "defualt collapes bro.").
  fewLead = (await task({ title: FEW_TITLE })).task.id
  litter.push(fewLead)
  fewLeadSid = await startSession(api, fewLead, 'snapshot-clean-turn:Two parts, one worker each.')
  for (const title of ['Part A: the settings page', 'Part B: the docs']) {
    const id = (await task({ title, parent_task_id: fewLead })).task.id
    litter.push(id)
    await startSession(api, id, 'slow:900000 snapshot-clean-turn:Worker finished.')
  }
  await pollUntil('every worker at work', async () => (await call<{ tasks: Array<{ parent_task_id?: string; user_status?: { state?: string } }> }>(api, 'GET', '/api/tasks')).tasks
    .filter((t) => t.parent_task_id === lead && t.user_status?.state === 'working').length, (n) => n === TITLES.length, 120_000)
})

test.afterAll(async () => {
  for (const id of [...litter].reverse()) await fetch(`${api.base}/api/tasks/${id}?force=true`, { method: 'DELETE' }).catch(() => undefined)
})

async function openLead(page: Page, phone = false, title = LEAD_TITLE, sid = leadSid): Promise<Locator> {
  await isolateUiPrefs(page)
  await presetPanelView(page, { section: 'all', project: PROJECT })
  await page.setContent(`<a href="${api.base}/">Open Walnut</a>`)
  await page.getByRole('link', { name: 'Open Walnut', exact: true }).click()
  await page.waitForLoadState('load') // the dev server holds load until the console's modules are in
  // Found by search, as the user finds one task among many in a narrow window; a phone lists this
  // project's tasks on its first screen (its search opens a page of its own).
  if (!phone) {
    await page.locator('.todo-search-input').click()
    await page.keyboard.type(title)
  }
  // A phone draws the list's rows in its own shape: the row is the one carrying the task's id.
  const id = title === LEAD_TITLE ? lead : fewLead
  const row = page.locator(phone ? `.todo-panel [data-task-id="${id}"]` : `.todo-panel-item[data-task-id="${id}"]`).first()
  await expect(row).toBeVisible({ timeout: 90_000 })
  await (phone ? row.getByText(title, { exact: true }) : row.locator('.todo-item-title')).click()
  const panel = page.locator(`${REAL_PANEL}[data-session-id="${sid}"]`)
  await expect(panel).toBeVisible({ timeout: 30_000 })
  return panel
}

/** One worker a row: one left edge, one right edge, inside the column, every title whole. */
async function expectList(panel: Locator, shape: string): Promise<void> {
  const line = panel.getByTestId('session-workers-working')
  await expect(line).toHaveAttribute('data-open', 'true')
  await expect(line.getByTestId('session-worker-open')).toHaveCount(TITLES.length)
  expect((await line.getByTestId('session-worker-open').allTextContents()).sort(), `${shape}: every title in full`).toEqual([...TITLES].sort())
  const m = await line.evaluate((el) => {
    const column = el.closest('.main-page-session-column')!.getBoundingClientRect()
    const toggle = el.querySelector('[data-testid="session-workers-toggle"]')!.getBoundingClientRect()
    return {
      columnRight: column.right, line: el.getBoundingClientRect().right, toggleBottom: toggle.bottom,
      rows: [...el.querySelectorAll<HTMLElement>('[data-testid="session-worker-item"]')].map((item) => {
        const row = item.getBoundingClientRect()
        const title = item.querySelector<HTMLElement>('.leader-sub-title')!
        const mark = item.querySelector('.wn-dir-mark')!.getBoundingClientRect()
        const key = item.querySelector('[data-testid="session-worker-unlink"]')!.getBoundingClientRect()
        const t = title.getBoundingClientRect()
        return { top: row.top, bottom: row.bottom, titleLeft: t.left, titleRight: t.right, markLeft: mark.left, markRight: mark.right,
          keyLeft: key.left, keyRight: key.right, cut: title.scrollWidth > title.clientWidth + 1 || title.scrollHeight > title.clientHeight + 1 }
      }),
    }
  })
  expect(m.rows, shape).toHaveLength(TITLES.length)
  expect(m.line, `${shape}: the line ends inside the column`).toBeLessThanOrEqual(m.columnRight + 0.5)
  for (const [i, r] of m.rows.entries()) {
    const what = `${shape}: row ${i + 1}`
    expect(r.top, `${what} is under the one before`).toBeGreaterThanOrEqual((i ? m.rows[i - 1]!.bottom : m.toggleBottom) - 0.5)
    expect(Math.abs(r.titleLeft - m.rows[0]!.titleLeft), `${what}: its title's left edge`).toBeLessThanOrEqual(0.5)
    expect(Math.abs(r.markRight - m.rows[0]!.markRight), `${what}: its open mark's edge`).toBeLessThanOrEqual(0.5)
    expect(Math.abs(r.keyRight - m.rows[0]!.keyRight), `${what}: its unlink key's edge`).toBeLessThanOrEqual(0.5)
    expect(r.titleRight, `${what}: the title ends before its mark`).toBeLessThanOrEqual(r.markLeft + 0.5)
    expect(r.markRight, `${what}: the mark ends before the key`).toBeLessThanOrEqual(r.keyLeft + 0.5)
    expect(r.keyRight, `${what}: the key ends inside the column`).toBeLessThanOrEqual(m.columnRight + 0.5)
    expect(r.cut, `${what}: its title is whole`).toBe(false)
  }
}

// 2026-11-25, the user: "defualt collapes bro." One to three workers were drawn with no toggle.
test.describe('his window', () => {
test.use({ viewport: { width: 1280, height: 800 } })
test('a short list starts folded too: one line, its toggle opens it and the choice is kept across a reload', async ({ page }) => {
  test.setTimeout(180_000)
  await pollUntil('2 workers at work', async () => (await call<{ tasks: Array<{ parent_task_id?: string; user_status?: { state?: string } }> }>(api, 'GET', '/api/tasks')).tasks
    .filter((t) => t.parent_task_id === fewLead && t.user_status?.state === 'working').length, (n) => n === 2, 120_000)
  const panel = await openLead(page, false, FEW_TITLE, fewLeadSid)
  const line = panel.getByTestId('session-workers-working')
  const toggle = panel.getByTestId('session-workers-toggle')
  await expect(toggle).toHaveText('2 subtasks are working…', { timeout: 60_000 })
  await expect(line).toHaveAttribute('data-open', 'false')
  await expect(line.getByTestId('session-worker-open')).toHaveCount(0)
  await toggle.click()
  await expect(line).toHaveAttribute('data-open', 'true')
  await expect(line.getByTestId('session-worker-open')).toHaveCount(2)
  await page.reload()
  await expect(line).toHaveAttribute('data-open', 'true', { timeout: 60_000 })
  await toggle.click()
  await expect(line).toHaveAttribute('data-open', 'false')
  await expect(line.getByTestId('session-worker-open')).toHaveCount(0)
})
})

// 2026-12-22, the user's own flow at his size: open, read down, open a worker, come back, release one, fold.
test.describe('eleven workers in his window', () => {
test.use({ viewport: { width: 1440, height: 900 } })
test('the open list reads one worker a row; a row opens its worker, its key releases it, and the toggle folds it', async ({ page }) => {
  test.setTimeout(240_000)
  const pause = () => page.waitForTimeout(process.env.PW_VIDEO ? 1_500 : 0)
  const shots = process.env.PW_WORKERS_SHOTS ?? 'test-results/workers-list'
  await fs.mkdir(shots, { recursive: true })
  const panel = await openLead(page)
  const line = panel.getByTestId('session-workers-working')
  const toggle = panel.getByTestId('session-workers-toggle')
  await expect(toggle).toHaveText(LINE_WORDS, { timeout: 60_000 })
  await pause()
  if ((await line.getAttribute('data-open')) !== 'true') await toggle.click()
  await expect(line.getByTestId('session-worker-item')).toHaveCount(TITLES.length)
  const history = (await panel.locator('.session-history').boundingBox())!
  await page.mouse.move(history.x + history.width / 2, history.y + history.height / 2)
  await page.mouse.wheel(0, 3_000)
  await pause()
  await page.screenshot({ path: `${shots}/open.png`, animations: 'disabled' })
  await expectList(panel, 'his window')
  await page.mouse.wheel(0, -200)
  await pause()
  await page.mouse.wheel(0, 3_000)

  // A row opens its worker beside the lead, whose column is half as wide now: the list stays open and whole.
  const second = line.getByTestId('session-worker-item').nth(1)
  const id = (await second.getAttribute('data-task-id'))!
  await second.getByTestId('session-worker-open').click()
  await expect(page.locator(`${REAL_PANEL}[data-session-id="${workerSids[id]}"]`)).toBeVisible({ timeout: 30_000 })
  await pause()
  await expect(panel).toBeVisible()
  await expect(line).toHaveAttribute('data-open', 'true')
  await expectList(panel, 'beside the worker')

  const target = (await line.getByTestId('session-worker-item').nth(4).getAttribute('data-task-id'))!
  await line.locator(`[data-testid="session-worker-unlink"][data-task-id="${target}"]`).click()
  try {
    await expect(line.getByTestId('session-worker-item')).toHaveCount(TITLES.length - 1)
    await expect(toggle).toHaveText(`${TITLES.length - 1} subtasks are working…`)
    await expect.poll(async () => (await call<{ task: { parent_task_id?: string } }>(api, 'GET', `/api/tasks/${target}`)).task.parent_task_id ?? '', { timeout: 15_000 }).toBe('')
    await pause()
    await toggle.click()
    await expect(line).toHaveAttribute('data-open', 'false')
    await expect(line.getByTestId('session-worker-item')).toHaveCount(0)
    await pause()
  } finally {
    // Back in the team for the cases after this one.
    await call(api, 'PATCH', `/api/tasks/${target}`, { parent_task_id: lead })
  }
})
})

test('open, the line keeps inside a narrow column by itself and inside the lead\'s live turn', async ({ page }) => {
  test.setTimeout(180_000)
  const panel = await openLead(page)
  const line = panel.getByTestId('session-workers-working')
  await expect(line).toBeVisible({ timeout: 60_000 })
  await panel.getByTestId('session-workers-toggle').click()
  await expectList(panel, 'by itself')

  // The lead's own turn runs: its working line stands above, in the same row.
  await panel.locator('.chat-input-textarea').click()
  await page.keyboard.type('compaction-test:10:2000')
  await page.keyboard.press('Enter')
  await expect(panel.getByTestId('session-line-room').locator('.session-working-indicator')).toBeVisible({ timeout: 30_000 })
  await expect(panel.locator('.session-working-row .session-working-row[data-testid="session-workers-working"]')).toBeVisible()
  await expectList(panel, 'inside the live turn')
  await expect(panel.locator('.chat-input-textarea')).toBeInViewport()
})

/** Every row takes a tap at its centre and at its top and bottom edge, and the toggle takes one at its own centre. */
async function expectTapsLand(panel: Locator, shape: string): Promise<void> {
  const misses = await panel.getByTestId('session-workers-working').evaluate((el) => {
    const out: string[] = []
    const at = (x: number, y: number) => document.elementFromPoint(x, y)
    const toggle = el.querySelector<HTMLElement>('[data-testid="session-workers-toggle"]')!
    toggle.scrollIntoView({ block: 'center' })
    const t = toggle.getBoundingClientRect()
    if (t.height < 43.5) out.push(`toggle is ${t.height}px tall`)
    for (const y of [t.top + 1, t.bottom - 1]) if (!toggle.contains(at(t.left + t.width / 2, y))) out.push(`toggle edge at ${y - t.top}`)
    if (!toggle.contains(at(t.left + t.width / 2, t.top + t.height / 2))) out.push(`toggle centre is ${at(t.left + t.width / 2, t.top + t.height / 2)?.className}`)
    for (const [i, c] of [...el.querySelectorAll<HTMLElement>('[data-testid="session-worker-open"]')].entries()) {
      c.scrollIntoView({ block: 'center' }) // a point off screen hits nothing
      const r = c.getBoundingClientRect()
      for (const [where, y] of [['centre', r.top + r.height / 2], ['top', r.top + 1], ['bottom', r.bottom - 1]] as const) {
        if (!c.contains(at(r.left + r.width / 2, y))) out.push(`row ${i + 1} ${where}`)
      }
      if (r.height < 43.5) out.push(`row ${i + 1} is ${r.height}px tall`)
    }
    return out
  })
  expect(misses, shape).toEqual([])
}

test('on a phone the open list folds with a tap on its line, by itself and inside the lead\'s live turn', async ({ page }) => {
  test.setTimeout(180_000)
  await page.setViewportSize({ width: 390, height: 844 })
  const panel = await openLead(page, true)
  const line = panel.getByTestId('session-workers-working')
  await expect(line).toBeVisible({ timeout: 60_000 })
  const toggle = panel.getByTestId('session-workers-toggle')
  // Folded, the line says what they are: subtasks, his word for them (2026-11-25).
  await expect(toggle).toHaveText(LINE_WORDS)
  if ((await line.getAttribute('data-open')) !== 'true') await toggle.click()
  await expect(line).toHaveAttribute('data-open', 'true')
  await expectTapsLand(panel, 'by itself')
  await toggle.click()
  await expect(line).toHaveAttribute('data-open', 'false')

  await toggle.click()
  await panel.locator('.chat-input-textarea').click()
  await page.keyboard.type('compaction-test:10:2000')
  await page.keyboard.press('Enter')
  await expect(panel.getByTestId('session-line-room').locator('.session-working-indicator')).toBeVisible({ timeout: 30_000 })
  await expect(panel.locator('.session-working-row .session-working-row[data-testid="session-workers-working"]')).toBeVisible()
  await expect(line).toHaveAttribute('data-open', 'true')
  await expectTapsLand(panel, 'inside the live turn')
  await toggle.click()
  await expect(line).toHaveAttribute('data-open', 'false')
})

/** Where the chat stands and whether the last worker's row shows above the composer, untouched. */
async function lastRowShows(panel: Locator) {
  return panel.evaluate((p) => {
    const box = p.querySelector<HTMLElement>('.session-history')!
    const rows = [...p.querySelectorAll<HTMLElement>('[data-testid="session-worker-open"]')]
    const last = rows[rows.length - 1]
    const r = last.getBoundingClientRect()
    const hit = document.elementFromPoint(r.left + 8, r.top + r.height / 2)
    return {
      scrollTop: Math.round(box.scrollTop), max: Math.round(box.scrollHeight - box.clientHeight),
      lastTop: Math.round(r.top), lastBottom: Math.round(r.bottom), boxBottom: Math.round(box.getBoundingClientRect().bottom),
      hitsLast: last.contains(hit), hit: hit ? `${hit.tagName}.${String(hit.className).slice(0, 40)}` : null,
    }
  })
}

// 2026-11-25: a reader at the end, list open, reloaded and came back with the chat's first message at
// the top and the last worker under the composer: the phone's reload restore had anchored that
// message over the reading place, which keeps "at the end" (usePhoneRestore.ts).
test('on a phone a reload with the list open lands at the chat\'s end, the last worker above the composer', async ({ page }) => {
  test.setTimeout(180_000)
  await page.setViewportSize({ width: 390, height: 844 })
  const panel = await openLead(page, true)
  const line = panel.getByTestId('session-workers-working')
  await expect(line).toBeVisible({ timeout: 60_000 })
  if ((await line.getAttribute('data-open')) !== 'true') await panel.getByTestId('session-workers-toggle').click()
  await expect(line).toHaveAttribute('data-open', 'true')
  // He reads up a little and back down to the end by hand, the last worker in sight.
  const box = await panel.locator('.session-history').boundingBox()
  await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2)
  await page.mouse.wheel(0, -240)
  await page.waitForTimeout(500)
  await page.mouse.wheel(0, 6000)
  await page.waitForTimeout(2500)
  // A board as big as his loads its task list a moment after the chat: the workers line comes
  // last, inside the phone's open-time landing window (phone-turn-start.ts), and makes the one
  // turn taller than the screen.
  const late = async (r: import('@playwright/test').Route) => { await new Promise((ok) => setTimeout(ok, Number(process.env.PW_TASKS_DELAY ?? 1000))); await r.continue() }
  const landing: string[] = []
  page.on('console', (m) => { if (/phone turn start|phone-restore/.test(m.text())) landing.push(m.text().slice(0, 200)) })
  await page.route('**/api/tasks?**', late)
  await page.route('**/api/tasks', late)
  await page.reload()
  await expect(line).toHaveAttribute('data-open', 'true', { timeout: 60_000 })
  // Untouched as the auditor left it: every late layout (the workers line arrives with the task list) has landed.
  await page.waitForTimeout(9_000)
  const m = await lastRowShows(panel)
  expect(m.scrollTop, `back at the end: ${JSON.stringify(m)} ${landing.join(' | ')}`).toBeGreaterThanOrEqual(m.max - 2)
  expect(m.hitsLast, JSON.stringify(m)).toBe(true)
})

// 2026-12-02: each worker of the open line ends in the team's unlink key (TeamUnlinkButton.tsx); a
// press releases that worker from the lead, it keeps running, and its item leaves the line.
const UNLINK_SHOTS = process.env.PW_UNLINK_SHOTS ?? 'test-results/team-unlink'
const parentOf = async (id: string) => (await call<{ task: { parent_task_id?: string } }>(api, 'GET', `/api/tasks/${id}`)).task.parent_task_id ?? ''
const releaseWords = (title: string) => `Release "${title}" from this team. It keeps running on its own.`

async function openLine(panel: Locator): Promise<Locator> {
  const line = panel.getByTestId('session-workers-working')
  await expect(line).toBeVisible({ timeout: 60_000 })
  if ((await line.getAttribute('data-open')) !== 'true') await panel.getByTestId('session-workers-toggle').click()
  await expect(line).toHaveAttribute('data-open', 'true')
  await expect(line.getByTestId('session-worker-item')).toHaveCount(TITLES.length, { timeout: 30_000 })
  return line
}

test('open, every worker ends in an unlink key drawn at rest; a press releases that worker alone and opens nothing', async ({ page }) => {
  test.setTimeout(240_000)
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await fs.mkdir(UNLINK_SHOTS, { recursive: true })
  const panel = await openLead(page)
  const line = await openLine(panel)
  await page.mouse.move(1, 1)
  const keys = await line.evaluate((el) => {
    const column = el.closest('.main-page-session-column')!.getBoundingClientRect()
    return [...el.querySelectorAll<HTMLElement>('[data-testid="session-worker-item"]')].map((item) => {
      const key = item.querySelector<HTMLElement>('[data-testid="session-worker-unlink"]')
      const r = key?.getBoundingClientRect()
      const cs = key ? getComputedStyle(key) : null
      return {
        id: item.dataset.taskId ?? '', keyId: key?.dataset.taskId ?? null, title: key?.title ?? '',
        opacity: cs?.opacity ?? '', visibility: cs?.visibility ?? '', width: r?.width ?? 0, height: r?.height ?? 0,
        right: r?.right ?? 0, columnRight: column.right, last: !!key && item.lastElementChild === key,
      }
    })
  })
  expect(keys).toHaveLength(TITLES.length)
  for (const k of keys) {
    const what = `worker ${k.id}`
    expect(k.keyId, `${what}: its key`).toBe(k.id)
    expect(k.last, `${what}: the key ends the item`).toBe(true)
    expect(k.title, what).toBe(releaseWords(workerTitles[k.id]!))
    expect({ opacity: k.opacity, visibility: k.visibility }, `${what}: drawn at rest`).toEqual({ opacity: '1', visibility: 'visible' })
    expect(Math.abs(k.width - 24), `${what}: width ${k.width}`).toBeLessThanOrEqual(0.5)
    expect(Math.abs(k.height - 24), `${what}: height ${k.height}`).toBeLessThanOrEqual(0.5)
    expect(k.right, `${what}: the key ends inside the column`).toBeLessThanOrEqual(k.columnRight + 0.5)
  }
  await expectList(panel, 'with its unlink keys')
  await line.screenshot({ path: `${UNLINK_SHOTS}/workers-line-desktop.png`, animations: 'disabled' })

  // One press: that worker alone leaves the lead, keeps running, and nothing opens.
  const target = keys[1]!.id
  const others = keys.map((k) => k.id).filter((id) => id !== target)
  await line.locator(`[data-testid="session-worker-unlink"][data-task-id="${target}"]`).click()
  try {
    await expect.poll(() => parentOf(target), { timeout: 15_000 }).toBe('')
    await expect(line.locator(`[data-testid="session-worker-item"][data-task-id="${target}"]`)).toHaveCount(0)
    await expect(line.getByTestId('session-worker-item')).toHaveCount(TITLES.length - 1)
    await expect(panel.getByTestId('session-workers-toggle')).toHaveText(`${TITLES.length - 1} subtasks are working…`)
    for (const id of others) expect(await parentOf(id), `worker ${id} keeps its lead`).toBe(lead)
    const released = (await call<{ tasks: Array<{ id: string; user_status?: { state?: string } }> }>(api, 'GET', '/api/tasks')).tasks.find((t) => t.id === target)
    expect(released?.user_status?.state, 'the released worker keeps running').toBe('working')
    await page.waitForTimeout(1_000)
    await expect(page.locator(`${REAL_PANEL}[data-session-id="${leadSid}"]`)).toBeVisible()
    await expect(page.locator(`${REAL_PANEL}[data-session-id="${workerSids[target]}"]`)).toHaveCount(0)
    expect(errors).toEqual([])
  } finally {
    // Back in the team for the cases after this one.
    await call(api, 'PATCH', `/api/tasks/${target}`, { parent_task_id: lead })
    await pollUntil('the worker back with its lead', () => parentOf(target), (p) => p === lead, 30_000)
  }
})

test('on a phone an unlink key never takes a tap meant for a row: a tap at a row\'s end is that worker\'s open, and it stays in the team', async ({ page }) => {
  test.setTimeout(240_000)
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await fs.mkdir(UNLINK_SHOTS, { recursive: true })
  await page.setViewportSize({ width: 390, height: 844 })
  const panel = await openLead(page, true)
  const line = await openLine(panel)
  await expect(line.getByTestId('session-worker-unlink')).toHaveCount(TITLES.length)
  // 3 px inside each end of a row is that row; the centre of each key is that key.
  const misses = await line.evaluate((el) => {
    const out: string[] = []
    const name = (n: Element | null) => n ? `${n.tagName.toLowerCase()}.${String(n.getAttribute('class') ?? '')}[${n.getAttribute('data-testid') ?? ''}]` : 'nothing'
    const span = (a: number, b: number) => `${a.toFixed(1)}..${b.toFixed(1)}`
    for (const item of el.querySelectorAll<HTMLElement>('[data-testid="session-worker-item"]')) {
      const row = item.querySelector<HTMLElement>('[data-testid="session-worker-open"]')!
      const key = item.querySelector<HTMLElement>('[data-testid="session-worker-unlink"]')!
      row.scrollIntoView({ block: 'center' }) // a point off screen hits nothing
      const c = row.getBoundingClientRect()
      const k = key.getBoundingClientRect()
      const y = c.top + c.height / 2
      for (const [where, x] of [['right end', c.right - 3], ['left end', c.left + 3]] as const) {
        const hit = document.elementFromPoint(x, y)
        if (!hit || !row.contains(hit) || hit.closest('.team-unlink')) {
          out.push(`row ${item.dataset.taskId} ${where} at (${x.toFixed(1)}, ${y.toFixed(1)}), row x ${span(c.left, c.right)}, its key x ${span(k.left, k.right)}: hits ${name(hit)}`)
        }
      }
      // Its whole 44 px target is its own: the row beside it and the keys above and below keep clear.
      for (const [dx, dy] of [[-21, 0], [21, 0], [0, -21], [0, 21]] as const) {
        const e = document.elementFromPoint(k.left + k.width / 2 + dx, k.top + k.height / 2 + dy)
        if (!e || !key.contains(e)) out.push(`key ${item.dataset.taskId} at ${dx},${dy}: hits ${name(e)}`)
      }
      const kh = document.elementFromPoint(k.left + k.width / 2, k.top + k.height / 2)
      if (!kh || !key.contains(kh)) out.push(`key ${item.dataset.taskId} centre: hits ${name(kh)}`)
    }
    return out
  })
  expect(misses).toEqual([])
  await line.screenshot({ path: `${UNLINK_SHOTS}/workers-line-phone.png`, animations: 'disabled' })

  // A tap near a row's right end opens that worker; it stays in the team.
  const first = line.getByTestId('session-worker-item').first()
  const id = (await first.getAttribute('data-task-id'))!
  const row = first.getByTestId('session-worker-open')
  await row.scrollIntoViewIfNeeded()
  const box = (await row.boundingBox())!
  const at = { x: box.x + box.width - 3, y: box.y + box.height / 2 }
  const hit = await page.evaluate(({ x, y }) => {
    const n = document.elementFromPoint(x, y)
    return n ? `${n.tagName.toLowerCase()}.${n.getAttribute('class')}${n.closest('.team-unlink') ? ' (inside an unlink key)' : ''}` : 'nothing'
  }, at)
  expect(hit, 'the tap point is the row').toMatch(/^(button\.leader-sub-row|span\.)/)
  await page.mouse.click(at.x, at.y)
  // The row took the tap: the address names that worker and its session, and nothing was released.
  await expect(page).toHaveURL(new RegExp(`[?&]task=${id}(&|$)`), { timeout: 15_000 })
  expect(page.url()).toContain(workerSids[id]!)
  expect(await parentOf(id), 'the tapped worker keeps its lead').toBe(lead)
  // The phone is on that worker's chat now (the case below); back on the lead, every worker has its key still.
  await expect(page.locator(`${REAL_PANEL}[data-session-id="${workerSids[id]}"]`)).toBeVisible({ timeout: 15_000 })
  await page.goBack()
  await expect(panel).toBeVisible({ timeout: 15_000 })
  await expect((await openLine(panel)).getByTestId('session-worker-unlink')).toHaveCount(TITLES.length)
  expect(errors).toEqual([])
})

// 2026-12-02: with a panel count of 2 the tap changed the address to the worker while the phone
// stayed on the lead's chat. An open puts its column at the strip's left and the phone showed the
// last column; it shows the one opened last (web/src/pages/phone-shown-column.ts).
test('on a phone a tap on a worker shows that worker\'s chat: Back returns to the lead, and a reload keeps the worker', async ({ page }) => {
  test.setTimeout(300_000)
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.setViewportSize({ width: 390, height: 844 })
  await patchClientConfig(page, { sessionPanels: '2' })
  const leadPanel = await openLead(page, true)
  const tapWorker = async (): Promise<{ id: string; panel: Locator }> => {
    const line = await openLine(leadPanel)
    const first = line.getByTestId('session-worker-item').first()
    const id = (await first.getAttribute('data-task-id'))!
    const row = first.getByTestId('session-worker-open')
    await row.scrollIntoViewIfNeeded()
    await row.click()
    return { id, panel: page.locator(`${REAL_PANEL}[data-session-id="${workerSids[id]}"]`) }
  }
  /** What the phone has on screen: the one column drawn, and the columns parked behind it. */
  const screen = () => page.evaluate(() => ({
    shown: [...document.querySelectorAll<HTMLElement>('.main-page-session-column.is-mobile-active')].map((c) => c.dataset.columnId),
    parked: [...document.querySelectorAll<HTMLElement>('.main-page-session-column[data-phone-parked="true"]')].map((c) => c.dataset.columnId),
    panels: [...document.querySelectorAll<HTMLElement>('.main-page-session-column .session-panel[data-session-id]')].filter((p) => p.getClientRects().length > 0).map((p) => p.dataset.sessionId),
  }))

  const { id, panel: workerPanel } = await tapWorker()
  const sid = workerSids[id]!
  await expect(workerPanel).toBeVisible({ timeout: 15_000 })
  await expect(page).toHaveURL(new RegExp(`[?&]task=${id}(&|$)`), { timeout: 15_000 })
  expect(page.url()).toContain(sid)
  // The address and the screen name one session: the worker's is drawn, the lead's is parked behind it.
  expect(await screen()).toEqual({ shown: [sid], parked: [leadSid], panels: [sid] })

  // Back closes the worker's chat and lands on the lead's, where the tap was made.
  await page.goBack()
  await expect(leadPanel).toBeVisible({ timeout: 15_000 })
  await expect(workerPanel).toHaveCount(0)
  expect(await screen()).toEqual({ shown: [leadSid], parked: [], panels: [leadSid] })
  expect(page.url()).not.toContain(sid)

  // Again, then a reload: the phone comes back on the worker, the session it had on screen.
  await tapWorker()
  await expect(workerPanel).toBeVisible({ timeout: 15_000 })
  await page.reload()
  await expect(workerPanel).toBeVisible({ timeout: 60_000 })
  await expect.poll(screen, { timeout: 15_000 }).toEqual({ shown: [sid], parked: [leadSid], panels: [sid] })
  expect(page.url()).toContain(sid)
  expect(errors).toEqual([])
})
