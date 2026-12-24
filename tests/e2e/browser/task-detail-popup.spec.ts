import fs from 'node:fs/promises'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { startTimeFixture, type TimeFixture } from './time-app-fixture'

/**
 * The task details popup (TaskDetailPane in TaskDetailModal), redesigned 2026-10-06:
 * a header (project, title, status, priority, tags), then the main column (Sessions,
 * Parent, Subtasks, Description, Note) beside one rail of facts (Start, Due, plugin
 * facts, Source, Created, Updated, ID). A narrow popup stacks the rail above the main
 * column.
 *
 * The fixture (time-app-server.ts with PW_TIME_APP_SLOTS=1 and PW_TIME_APP_DETAIL=1)
 * gives one task four sessions (a CJK title, a title long enough to truncate, an
 * untitled one), a parent, three subtasks (one done), tags, both dates and
 * a Markdown description and note, plus a task with none of it.
 *
 * What it pins: every part is plain rows under a small label, never a box per part;
 * a session is its title and never its id; rows lead where they say (a subtask, the
 * parent, a session: each a task reference, so Home with the popup gone, useOpenTask);
 * the rail's dates are editable in place and reach the
 * server; the empty task says so in one line; both layouts hold in both engines.
 */

const SHOTS = '/tmp/task-detail-redesign'
const TASK = 't-time-slots'

let fixture: TimeFixture | null = null
let stopFixture: (() => Promise<void>) | null = null

test.setTimeout(240_000)
test.describe.configure({ mode: 'serial' })
test.use({ viewport: { width: 1280, height: 860 } })

const base = () => `http://127.0.0.1:${fixture!.port}`

test.beforeAll(async () => {
  test.setTimeout(240_000)
  await fs.mkdir(SHOTS, { recursive: true })
  ;({ fixture, stop: stopFixture } = await startTimeFixture({ PW_TIME_APP_SLOTS: '1', PW_TIME_APP_DETAIL: '1' }))
})

test.afterAll(async () => { await stopFixture?.() })

function watchErrors(page: Page): string[] {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  return errors
}

async function loadHome(page: Page): Promise<void> {
  await page.addInitScript(() => {
    try {
      localStorage.setItem('open-walnut-home-chat-visible', '0')
      sessionStorage.removeItem('open-walnut-home-session-columns')
      localStorage.removeItem('open-walnut-layout:home-columns')
    } catch { /* storage off */ }
  })
  await page.goto(`${base()}/`)
  await expect(page.locator('.todo-panel')).toBeVisible({ timeout: 60_000 })
}

async function openDetails(page: Page, taskId: string, search: string): Promise<Locator> {
  // Typed again until the row shows: a list that hydrates late can reset the box.
  const row = page.locator(`.todo-panel-item[data-task-id="${taskId}"]:visible`).first()
  await expect(async () => {
    await page.locator('.todo-search-input').fill(search)
    await expect(row).toBeVisible({ timeout: 5_000 })
  }).toPass({ timeout: 40_000 })
  const modal = page.locator('.task-detail-modal')
  await expect(async () => {
    if (await modal.isVisible()) return
    await row.getByRole('button', { name: 'More actions' }).click()
    const menu = page.locator('.task-kebab-menu:visible')
    await expect(menu).toBeVisible()
    await menu.getByText('Task details', { exact: true }).click()
    await expect(modal).toBeVisible({ timeout: 3_000 })
  }).toPass({ timeout: 20_000 })
  return modal
}

const factLabels = (modal: Locator) => modal.locator('.tdp-rail .tdp-fact:visible .tdp-fact-k').allTextContents()
const exactly = (label: string) => new RegExp(`^${label}\\s*\\d*$`)
const fact = (modal: Locator, label: string) => modal.locator('.tdp-rail .tdp-fact').filter({ has: modal.page().locator('.tdp-fact-k', { hasText: exactly(label) }) })
const section = (modal: Locator, label: string) => modal.locator('.tdp-section').filter({ has: modal.page().locator('.tdp-label', { hasText: exactly(label) }) })

test('a busy task reads as one header, a main column of rows and a rail of facts', async ({ page, browserName }) => {
  const errors = watchErrors(page)
  await loadHome(page)
  const modal = await openDetails(page, TASK, 'Time slots fixture')

  // Header: where it lives, what it is, its state.
  await expect(modal.locator('.todo-detail-project')).toHaveText('Console')
  await expect(modal.locator('.todo-detail-title')).toHaveText('Time slots fixture task')
  const badges = modal.locator('.todo-detail-badges')
  // Its user status: IN_PROGRESS with no turn running reads Waiting (taskStatusLabel).
  await expect(badges).toContainText('Waiting')
  await expect(badges.locator('[data-testid="tag-editor"]')).toContainText('review')

  // Session: the task's one session, its three earlier ones folded under it (one session per
  // task, d9942deb9); opened, four rows, each its title, never its id.
  const sessions = section(modal, 'Session')
  const earlier = sessions.getByRole('button', { name: 'Earlier sessions (3)' })
  await expect(earlier).toHaveAttribute('aria-expanded', 'false')
  await expect(sessions.locator('.todo-detail-session-item')).toHaveCount(1)
  await earlier.click()
  const rows = sessions.locator('.todo-detail-session-item')
  await expect(rows).toHaveCount(4, { timeout: 20_000 })
  await expect(rows.filter({ hasText: 'Rename the time grid \u91cd\u547d\u540d' })).toHaveCount(1)
  await expect(rows.filter({ hasText: 'Untitled session' })).toHaveCount(1)
  expect(await modal.innerText()).not.toContain('sess-time-slots')
  // A long title wraps in the relationship rail; the hover text still has all of it.
  const long = rows.filter({ hasText: 'Review the day-by-day list' })
  expect((await long.locator('.tdp-row-title').boundingBox())!.width).toBeLessThanOrEqual((await modal.locator('.tdp-rail').boundingBox())!.width)
  await expect(long).toHaveAttribute('title', /a title long enough to truncate/)

  // Parent and subtasks: rows, the done one struck through.
  await expect(section(modal, 'Parent')).toContainText('Time tracking epic')
  const subtasks = section(modal, 'Subtasks')
  await expect(subtasks.locator('.tdp-label-count')).toHaveText('3')
  await expect(subtasks.locator('.tdp-task-row')).toHaveCount(3)
  await expect(subtasks.locator('.tdp-task-row.is-done')).toHaveText(/Collect the agent clock/)

  // Description and Note: the shared rich editor (TaskFieldEditor), its Markdown drawn as text,
  // not a card per part.
  const description = section(modal, 'Description')
  const note = section(modal, 'Note')
  await expect(description.locator('.ProseMirror h2')).toHaveText('What this is')
  await expect(note.locator('.ProseMirror h3')).toHaveText('Next')
  const doc = await note.locator('.ProseMirror').evaluate((el) => {
    const cs = getComputedStyle(el)
    return { border: cs.borderTopWidth, background: cs.backgroundColor, width: el.getBoundingClientRect().width }
  })
  expect(doc.border).toBe('0px')
  expect(doc.background).toBe('rgba(0, 0, 0, 0)')
  // It stays inside the main column (a fixed pixel cap broke when the editor took the field).
  expect(doc.width).toBeLessThanOrEqual((await modal.locator('.tdp-main').boundingBox())!.width + 0.5)

  // The chosen popup: documents on the left, relationships and facts on the right.
  const descriptionBox = await section(modal, 'Description').boundingBox()
  const noteBox = await section(modal, 'Note').boundingBox()
  expect(noteBox!.y).toBeGreaterThan(descriptionBox!.y)
  for (const label of ['Session', 'Parent', 'Subtasks']) {
    expect((await section(modal, label).boundingBox())!.x).toBeGreaterThan(descriptionBox!.x + descriptionBox!.width)
  }
  await expect(modal.getByTestId('task-detail-complete')).toBeVisible()
  await expect(modal.getByTestId('task-detail-delete')).toBeVisible()
  await expect(modal.getByRole('button', { name: 'Open session', exact: false })).toBeVisible()
  await modal.getByTestId('task-status-badge').click()
  await expect(page.locator('.task-status-menu-quiet .task-status-pill-icon')).toHaveCount(0)
  await expect(page.locator('.task-status-menu-quiet [aria-checked="true"]')).toHaveCount(1)
  await page.keyboard.press('Escape')
  await expect(modal).toBeVisible()

  // The rail: one fact per row, to the right of the main column.
  await expect(fact(modal, 'Time')).toBeVisible({ timeout: 60_000 })
  expect(await factLabels(modal)).toEqual(['Start', 'Due', 'Time', 'Source', 'Created', 'Updated', 'ID'])
  await expect(fact(modal, 'Source')).toContainText('Local')
  await expect(fact(modal, 'ID')).toContainText(TASK)
  const [main, rail] = await Promise.all([modal.locator('.tdp-main').boundingBox(), modal.locator('.tdp-rail').boundingBox()])
  expect(rail!.x).toBeGreaterThanOrEqual(main!.x + main!.width)
  expect(Math.abs(rail!.y - main!.y)).toBeLessThan(4)
  await page.waitForTimeout(300)
  await modal.screenshot({ path: `${SHOTS}/after-${browserName}-wide.png`, animations: 'disabled' })
  expect(errors).toEqual([])
})

test('rows lead where they say, and the rail\'s dates change in place', async ({ page }) => {
  const errors = watchErrors(page)
  await loadHome(page)
  const modal = await openDetails(page, TASK, 'Time slots fixture')

  // A subtask row opens that task on Home (a task reference, useOpenTask, 2026-11-13): the popup
  // goes and Home's list has the task selected, never a second popup. The Parent row the same.
  const located = (title: string) => page.locator('#home-task-navigation').locator('.task-focused, .todo-pinned-card-active').filter({ hasText: title })
  await section(modal, 'Subtasks').locator('.tdp-task-row').filter({ hasText: 'Draw the day by day page' }).click()
  await expect(modal).toHaveCount(0)
  await expect(located('Draw the day by day page')).toHaveCount(1, { timeout: 20_000 })
  await openDetails(page, TASK, 'Time slots fixture')
  await section(modal, 'Parent').locator('.tdp-task-row').click()
  await expect(modal).toHaveCount(0)
  await expect(located('Time tracking epic')).toHaveCount(1, { timeout: 20_000 })
  await openDetails(page, TASK, 'Time slots fixture')

  // Due: the picker on the rail. Escape closes the picker alone, not the popup under it.
  const due = fact(modal, 'Due')
  await due.locator('.dp-trigger').click()
  await expect(page.locator('.dp-content')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.locator('.dp-content')).toHaveCount(0)
  await expect(modal).toBeVisible()
  // A day pill, and the server has it; the picker closes on the pick.
  await due.locator('.dp-trigger').click()
  const pill = page.locator('.dp-content .dp-pills').nth(1).locator('.dp-pill').first()
  const day = (await pill.getAttribute('data-date'))!
  await pill.click()
  await expect.poll(async () => {
    const res = await page.request.get(`${base()}/api/tasks/${TASK}`)
    const body = await res.json() as { task?: { due_date?: string }; due_date?: string }
    return (body.task ?? body).due_date ?? ''
  }, { timeout: 15_000 }).toContain(day)
  await expect(page.locator('.dp-content')).toHaveCount(0)
  await expect(modal).toBeVisible()
  await expect(due.locator('.dp-trigger')).not.toHaveText('Set date')

  // A session row opens that session's column, and the popup goes.
  const sid = fixture!.slots.sessionIds[0]!
  await modal.locator(`.todo-detail-session-item[data-session-id="${sid}"]`).click()
  await expect(page.locator(`.main-page-session-column[data-column-id="${sid}"]`)).toBeVisible({ timeout: 30_000 })
  await expect(modal).toHaveCount(0)
  expect(errors).toEqual([])
})

test('a narrow popup stacks the document before relationships and facts', async ({ page, browserName }) => {
  const errors = watchErrors(page)
  // A desktop window just wide enough not to be the phone app (768 px and below, 7e7f280b6,
  // where the popup is a full-screen page): the popup is then under its 720 px container width.
  await page.setViewportSize({ width: 790, height: 900 })
  await loadHome(page)
  const modal = await openDetails(page, TASK, 'Time slots fixture')
  expect((await modal.locator('.tdp').boundingBox())!.width).toBeLessThanOrEqual(760)
  // The earlier sessions, folded under the task's one session, hold the long title.
  await modal.getByRole('button', { name: 'Earlier sessions (3)' }).click()
  await expect(modal.locator('.todo-detail-session-item')).toHaveCount(4, { timeout: 20_000 })
  // The long session title wraps whole, never cut (2026-11-22, standard.md "Text that does not
  // fit": it was cut with an ellipsis; a title now wraps onto as many lines as it needs).
  const cut = await modal.locator('.todo-detail-session-item').filter({ hasText: 'Review the day-by-day list' })
    .locator('.tdp-row-title').evaluate((el) => {
      const cs = getComputedStyle(el)
      return { overflow: cs.textOverflow, wrap: cs.whiteSpace, hidden: cs.overflow, whole: el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1 }
    })
  expect(cut).toMatchObject({ overflow: 'clip', wrap: 'normal', hidden: 'visible', whole: true })
  const [main, rail] = await Promise.all([modal.locator('.tdp-main').boundingBox(), modal.locator('.tdp-rail').boundingBox()])
  expect(main!.y + main!.height).toBeLessThanOrEqual(rail!.y)
  expect(Math.abs(rail!.width - main!.width)).toBeLessThan(2)
  // Nothing spills sideways.
  const overflow = await modal.locator('.todo-detail-pane').evaluate((el) => el.scrollWidth - el.clientWidth)
  expect(overflow).toBeLessThanOrEqual(0)
  await page.waitForTimeout(300)
  await modal.screenshot({ path: `${SHOTS}/after-${browserName}-narrow.png`, animations: 'disabled' })
  expect(errors).toEqual([])
})

test('a task with nothing yet shows only its empty description and note, with its facts beside it', async ({ page, browserName }) => {
  const errors = watchErrors(page)
  await loadHome(page)
  const modal = await openDetails(page, fixture!.slots.emptyTaskId, 'Time empty fixture')
  // Nothing to list: no Session, Parent or Subtasks part; Description and Note are the empty
  // editors to write in (the one-line empty state went with 6b0d0b5cb).
  for (const label of ['Session', 'Parent', 'Subtasks']) await expect(section(modal, label)).toHaveCount(0)
  for (const label of ['Description', 'Note']) await expect(section(modal, label).locator('.ProseMirror')).toHaveText('')
  await expect(fact(modal, 'Start').locator('.dp-trigger')).toHaveText('Set date')
  await expect(fact(modal, 'Due').locator('.dp-trigger')).toHaveText('Set date')
  await page.waitForTimeout(500)
  const labels = await factLabels(modal)
  expect(labels.slice(0, 3)).toEqual(['Start', 'Due', 'Source'])
  expect(labels.at(-1)).toBe('ID')
  expect(labels).not.toContain('Time')
  await modal.screenshot({ path: `${SHOTS}/after-${browserName}-empty.png`, animations: 'disabled' })
  expect(errors).toEqual([])
})


test('the document survives resizing and a refused save, then opens its session with the popup gone', async ({ page, request }) => {
  const errors = watchErrors(page)
  await loadHome(page)
  const modal = await openDetails(page, TASK, 'Time slots fixture')
  const field = modal.getByTestId('task-detail-description')
  const editor = field.locator('.ProseMirror')
  const original = (await (await request.get(`${base()}/api/tasks/${TASK}`)).json()).task.description
  try {
    await editor.click()
    await page.keyboard.press('ControlOrMeta+End')
    await page.keyboard.type(' Popup layout edit')
    await expect.poll(async () => (await (await request.get(`${base()}/api/tasks/${TASK}`)).json()).task.description).toContain('Popup layout edit')
    await editor.evaluate((el) => el.setAttribute('data-layout-identity', 'kept'))
    await page.setViewportSize({ width: 790, height: 900 })
    await expect(editor).toHaveAttribute('data-layout-identity', 'kept')
    await page.setViewportSize({ width: 1280, height: 860 })
    await expect(editor).toHaveAttribute('data-layout-identity', 'kept')
    // Refused by the server (a 4xx): a 5xx is a server on its way back, and its save is sent again (keep-saving.ts).
    await page.route(`**/api/tasks/${TASK}/description`, (route) => route.request().method() === 'PUT'
      ? route.fulfill({ status: 422, json: { error: 'Save refusal fixture' } })
      : route.continue())
    await editor.click()
    await page.keyboard.press('ControlOrMeta+End')
    await page.keyboard.type(' Retained')
    await expect(field.locator('.notes-save-status')).toHaveText('Save failed')
    await expect(editor).toContainText('Retained')
    await page.unroute(`**/api/tasks/${TASK}/description`)
    await page.keyboard.type(' recovered')
    await expect.poll(async () => (await (await request.get(`${base()}/api/tasks/${TASK}`)).json()).task.description).toContain('Retained recovered')
    await modal.getByRole('button', { name: 'Open session', exact: false }).click()
    await expect(modal).toHaveCount(0)
    await expect(page.locator(`.main-page-session-column[data-column-id="${fixture!.slots.sessionIds[0]}"]`)).toBeVisible()
    expect(errors).toEqual([])
  } finally {
    await page.unroute(`**/api/tasks/${TASK}/description`).catch(() => {})
    await request.put(`${base()}/api/tasks/${TASK}/description`, { data: { content: original } })
  }
})

// 2026-12-02: the Parent row and each open Subtasks row end in the team's unlink key
// (TeamUnlinkButton.tsx); a finished subtask's row has none (history, not the team).
const UNLINK_SHOTS = process.env.PW_UNLINK_SHOTS ?? 'test-results/team-unlink'

test('the Parent and open Subtasks rows end in an unlink key drawn at rest, a finished one has none; a key releases, the row still opens', async ({ page, request }) => {
  const errors = watchErrors(page)
  await fs.mkdir(UNLINK_SHOTS, { recursive: true })
  const stamp = Date.now().toString(36)
  const make = async (title: string, parent?: string) => {
    const res = await request.post(`${base()}/api/tasks`, { data: { title, project: 'Console', source: 'local', pinned: false, ...(parent ? { parent_task_id: parent } : {}) } })
    expect(res.ok(), `create ${title}: ${res.status()}`).toBe(true)
    return ((await res.json()) as { task: { id: string } }).task.id
  }
  const parentOf = async (id: string) => {
    const body = await (await request.get(`${base()}/api/tasks/${id}`)).json() as { task?: { parent_task_id?: string } }
    return body.task?.parent_task_id ?? ''
  }
  const leadTitle = `Unlink lead ${stamp}`
  const midTitle = `Unlink team task ${stamp}`
  const childTitles = [`Unlink child one ${stamp}`, `Unlink child two ${stamp}`, `Unlink child three ${stamp}`]
  const leadId = await make(leadTitle)
  const midId = await make(midTitle, leadId)
  const childIds: string[] = []
  for (const t of childTitles) childIds.push(await make(t, midId))
  // A finished subtask: still listed, no key.
  const doneTitle = `Unlink child finished ${stamp}`
  const doneId = await make(doneTitle, midId)
  const done = await request.post(`${base()}/api/tasks/${doneId}/complete`)
  expect(done.ok(), `complete ${doneId}: ${done.status()}`).toBe(true)
  const ids = [leadId, midId, ...childIds, doneId]
  try {
    await loadHome(page)
    const modal = await openDetails(page, midId, midTitle)
    await expect(modal.locator('.todo-detail-title')).toHaveText(midTitle)
    const subtasks = section(modal, 'Subtasks')
    await expect(subtasks.locator('.tdp-label-count')).toHaveText('4')
    await expect(modal.getByTestId('tdp-parent-item')).toHaveCount(1)
    await expect(subtasks.getByTestId('tdp-subtask-item')).toHaveCount(4)
    await expect(subtasks.getByTestId('tdp-subtask-unlink')).toHaveCount(3)
    const doneItem = subtasks.getByTestId('tdp-subtask-item').filter({ hasText: doneTitle })
    await expect(doneItem.locator('.tdp-task-row.is-done')).toHaveCount(1)
    await expect(doneItem.locator('[data-testid="tdp-subtask-unlink"]')).toHaveCount(0)
    await page.mouse.move(1, 1)
    await page.waitForTimeout(300)

    // Each item: its row, then the key, drawn at rest on the row's first line, inside the popup;
    // in the rail the item carries the bottom line, under the key too.
    const items = await modal.evaluate((el) => {
      const tdp = el.querySelector('.tdp')!.getBoundingClientRect()
      return [...el.querySelectorAll<HTMLElement>('[data-testid="tdp-parent-item"], [data-testid="tdp-subtask-item"]')].map((item) => {
        const row = item.querySelector<HTMLElement>('.tdp-task-row')
        const key = item.querySelector<HTMLElement>('.team-unlink')
        const end = row?.querySelector<HTMLElement>('.tdp-row-end')
        const k = key?.getBoundingClientRect()
        const e = end?.getBoundingClientRect()
        const i = item.getBoundingClientRect()
        const cs = key ? getComputedStyle(key) : null
        return {
          kind: item.dataset.testid ?? '', done: !!row?.classList.contains('is-done'), title: row?.getAttribute('title') ?? '', keyTestId: key?.dataset.testid ?? '',
          keyTaskId: key?.dataset.taskId ?? '', keyTitle: key?.title ?? '', last: !!key && item.lastElementChild === key,
          opacity: cs?.opacity ?? '', visibility: cs?.visibility ?? '', width: k?.width ?? 0, height: k?.height ?? 0,
          inside: !!k && k.left >= tdp.left - 0.5 && k.right <= tdp.right + 0.5 && k.top >= tdp.top - 0.5 && k.bottom <= tdp.bottom + 0.5,
          keyMid: k ? k.top + k.height / 2 : 0, endMid: e ? e.top + e.height / 2 : -100,
          inRail: !!item.closest('.tdp-rail'),
          itemBorder: `${getComputedStyle(item).borderBottomWidth} ${getComputedStyle(item).borderBottomStyle}`,
          rowBorder: row ? getComputedStyle(row).borderBottomWidth : '',
          keyUnderLine: !!k && k.left >= i.left - 0.5 && k.right <= i.right + 0.5 && k.bottom <= i.bottom + 0.5,
        }
      })
    })
    expect(items.map((i) => i.kind)).toEqual(['tdp-parent-item', 'tdp-subtask-item', 'tdp-subtask-item', 'tdp-subtask-item', 'tdp-subtask-item'])
    expect(items.filter((i) => i.done).map((i) => i.title)).toEqual([doneTitle])
    for (const it of items) {
      const what = `${it.kind} "${it.title}"`
      // Every item carries the rail's bottom line, its row none.
      expect(it.inRail, `${what}: in the rail`).toBe(true)
      expect(it.itemBorder, `${what}: the item carries the bottom line`).toBe('1px solid')
      expect(it.rowBorder, `${what}: the row carries none`).toBe('0px')
      if (it.done) {
        expect(it.keyTestId, `${what}: a finished subtask has no key`).toBe('')
        continue
      }
      expect(it.last, `${what}: the key ends the item`).toBe(true)
      if (it.kind === 'tdp-parent-item') {
        expect(it.keyTestId).toBe('tdp-parent-unlink')
        expect(it.keyTaskId).toBe(leadId)
        expect(it.keyTitle).toBe(`Leave "${leadTitle}". This task keeps running on its own.`)
      } else {
        expect(it.keyTestId).toBe('tdp-subtask-unlink')
        expect(childIds).toContain(it.keyTaskId)
        expect(it.keyTitle).toBe(`Release "${it.title}" from this team. It keeps running on its own.`)
      }
      expect({ opacity: it.opacity, visibility: it.visibility }, `${what}: drawn at rest`).toEqual({ opacity: '1', visibility: 'visible' })
      expect(Math.abs(it.width - 24), `${what}: width ${it.width}`).toBeLessThanOrEqual(0.5)
      expect(Math.abs(it.height - 24), `${what}: height ${it.height}`).toBeLessThanOrEqual(0.5)
      expect(it.inside, `${what}: inside the popup`).toBe(true)
      expect(Math.abs(it.keyMid - it.endMid), `${what}: key centre ${it.keyMid.toFixed(1)}, row end centre ${it.endMid.toFixed(1)}`).toBeLessThanOrEqual(1.5)
      expect(it.keyUnderLine, `${what}: the line runs under the key`).toBe(true)
    }
    const shot = await Promise.all([section(modal, 'Parent').boundingBox(), subtasks.boundingBox()])
    const top = Math.min(shot[0]!.y, shot[1]!.y) - 8
    const left = Math.min(shot[0]!.x, shot[1]!.x) - 8
    const right = Math.max(shot[0]!.x + shot[0]!.width, shot[1]!.x + shot[1]!.width) + 8
    const bottom = Math.max(shot[0]!.y + shot[0]!.height, shot[1]!.y + shot[1]!.height) + 8
    await page.screenshot({ path: `${UNLINK_SHOTS}/task-details.png`, clip: { x: left, y: top, width: Math.min(1280, right - left), height: bottom - top }, animations: 'disabled' })

    // A Subtasks key releases that child; the popup stays on this task.
    const released = childIds[1]!
    await subtasks.locator(`[data-testid="tdp-subtask-unlink"][data-task-id="${released}"]`).click()
    await expect.poll(() => parentOf(released), { timeout: 15_000 }).toBe('')
    await expect(subtasks.getByTestId('tdp-subtask-item')).toHaveCount(3)
    await expect(subtasks.locator('.tdp-label-count')).toHaveText('3')
    await expect(subtasks.getByTestId('tdp-subtask-unlink')).toHaveCount(2)
    await expect(subtasks.locator('.tdp-task-row').filter({ hasText: childTitles[1]! })).toHaveCount(0)
    await page.waitForTimeout(500)
    await expect(modal).toBeVisible()
    await expect(modal.locator('.todo-detail-title')).toHaveText(midTitle)
    for (const id of [childIds[0]!, childIds[2]!]) expect(await parentOf(id), `child ${id} keeps its parent`).toBe(midId)

    // The row itself, not its key, still opens that task: the popup goes, Home has it selected.
    await subtasks.locator('.tdp-task-row').filter({ hasText: childTitles[0]! }).click()
    await expect(modal).toHaveCount(0)
    await expect(page.locator('#home-task-navigation').locator('.task-focused, .todo-pinned-card-active').filter({ hasText: childTitles[0]! })).toHaveCount(1, { timeout: 20_000 })
    expect(await parentOf(childIds[0]!), 'opening a child leaves it in the team').toBe(midId)


    // On a child's details, the Parent key takes that child out of the team.
    const child = await openDetails(page, childIds[2]!, childTitles[2]!)
    await expect(child.locator('.todo-detail-title')).toHaveText(childTitles[2]!)
    await expect(section(child, 'Parent')).toContainText(midTitle)
    await child.getByTestId('tdp-parent-unlink').click()
    await expect.poll(() => parentOf(childIds[2]!), { timeout: 15_000 }).toBe('')
    await expect(section(child, 'Parent')).toHaveCount(0)
    await expect(child.getByTestId('tdp-parent-item')).toHaveCount(0)
    await expect(child.locator('.todo-detail-title')).toHaveText(childTitles[2]!)
    await page.keyboard.press('Escape')
    await expect(modal).toHaveCount(0)

    // A finished subtask's row, with no key, still opens that task: Home locates it, or (a list
    // that hides finished tasks) its own details show; never this task's popup any more.
    await openDetails(page, midId, midTitle)
    await section(modal, 'Subtasks').locator('.tdp-task-row').filter({ hasText: doneTitle }).click()
    await expect.poll(async () => {
      if (new URL(page.url()).searchParams.get('task') === doneId) return 'located'
      const shown = await modal.locator('.todo-detail-title').textContent({ timeout: 500 }).catch(() => null)
      return shown === doneTitle ? 'its details' : `neither: address ${page.url()}, popup ${shown}`
    }, { timeout: 20_000 }).toMatch(/^(located|its details)$/)
    expect(await parentOf(doneId), 'opening a finished child leaves it in the team').toBe(midId)
    expect(errors).toEqual([])
  } finally {
    for (const id of [...ids].reverse()) await request.delete(`${base()}/api/tasks/${id}?force=true`).catch(() => undefined)
  }
})
