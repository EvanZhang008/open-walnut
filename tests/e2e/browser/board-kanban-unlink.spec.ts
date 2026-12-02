/**
 * A board card's details (a narrow board, a card with no session): its open subtasks each end in
 * the team's unlink key (TeamUnlinkButton.tsx), drawn at rest; a press releases that subtask from
 * the card and it keeps running on its own (2026-12-02: every place that draws a task's team has
 * the way out of it). The team is board-kanban-fixture.ts's; real clicks.
 */
import fs from 'node:fs/promises'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { REAL_PANEL, leaveFullscreen } from './draft-helpers'
import { isolateUiPrefs, presetPanelView } from './todo-panel-helpers'
import { call, getTask, kanbanApi, seedKanbanTeam, type KanbanApi, type KanbanTeam, pickCardsView } from './board-kanban-fixture'
import { keepCornerToBoard } from './board-kanban-corner'
import { openSessionBoard } from './board-view-helpers'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const API = `http://localhost:${TEST_PORT}`
const UNLINK_SHOTS = process.env.PW_UNLINK_SHOTS ?? 'test-results/team-unlink'
const litter: string[] = []
let api: KanbanApi
let team: KanbanTeam

test.use({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 })

test.beforeAll(async ({}, info) => {
  test.setTimeout(600_000)
  await fs.mkdir(UNLINK_SHOTS, { recursive: true })
  const { fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  api = kanbanApi(TEST_PORT, fixtureRoot)
  team = await seedKanbanTeam(api, { engine: info.project.name, litter })
})

// The Board opens on Status; this spec reads Cards, the view a lead picked (board-kanban-fixture.ts).
test.beforeEach(async ({ context }) => { await pickCardsView(context, team.leader); await keepCornerToBoard(context) })

test.afterAll(async () => {
  for (const id of [...litter].reverse()) {
    await fetch(`${API}/api/v1/tasks/${id}/board`, { method: 'DELETE' }).catch(() => undefined)
    await fetch(`${API}/api/tasks/${id}?force=true`, { method: 'DELETE' }).catch(() => undefined)
  }
})

/** Real navigation by link click (never page.goto), the leader's row, then its Board on Cards. */
async function openBoard(page: Page): Promise<Locator> {
  await isolateUiPrefs(page)
  await presetPanelView(page, { section: 'all', project: team.project })
  // A panel left in full screen with its Board open comes back so after a load: leave it first.
  await leaveFullscreen(page)
  await page.setContent(`<a href="${API}/">Open Walnut</a>`)
  await page.getByRole('link', { name: 'Open Walnut', exact: true }).click()
  const row = page.locator(`.todo-panel-item[data-task-id="${team.leader}"]`)
  await expect(row).toBeVisible({ timeout: 90_000 })
  await row.locator('.todo-item-title').click()
  const panel = page.locator(`${REAL_PANEL}[data-session-id="${team.leaderSid}"]`)
  await expect(panel).toBeVisible({ timeout: 30_000 })
  const pane = await openSessionBoard(page, panel)
  await pane.getByTestId('board-view-cards').click()
  await expect(pane.getByTestId('board-kanban')).toBeVisible({ timeout: 30_000 })
  await expect(pane.locator('[data-testid="kanban-card-summary"]').first()).toBeVisible({ timeout: 30_000 })
  return pane
}

const card = (pane: Locator, id: string) => pane.locator(`[data-testid="kanban-card"][data-task-id="${id}"]`)

async function letGo(page: Page): Promise<void> {
  await page.mouse.move(2, 2)
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
}

test('520px: an opened card\'s open subtasks each end in an unlink key drawn at rest, a long title wraps beside its key, and a key releases that subtask', async ({ page }) => {
  test.setTimeout(240_000)
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  const stamp = Date.now().toString(36)
  const make = async (title: string, parent: string) => {
    const { task } = await call<{ task: { id: string } }>(api, 'POST', '/api/tasks', { title, source: 'local', pinned: false, project: team.project, parent_task_id: parent })
    litter.push(task.id)
    return task.id
  }
  // A card with no session (so its details show the task itself) and three open subtasks, one long.
  const cardTitle = `Unlink card ${stamp}`
  const cardId = await make(cardTitle, team.leader)
  const subTitles = [
    `Unlink subtask one ${stamp}`,
    `Unlink subtask with a title long enough to run past the narrow card details, so it takes a second line beside its key ${stamp}`,
    `Unlink subtask three ${stamp}`,
  ]
  const subIds: string[] = []
  for (const t of subTitles) subIds.push(await make(t, cardId))
  const parentOf = async (id: string) => (await getTask(api, id))?.parent_task_id ?? ''

  await page.setViewportSize({ width: 520, height: 800 })
  const pane = await openBoard(page)
  await expect(pane.getByTestId('board-kanban')).toHaveAttribute('data-mode', 'narrow')
  const opened = card(pane, cardId)
  await expect(opened).toHaveCount(1, { timeout: 30_000 })
  await opened.scrollIntoViewIfNeeded()
  await opened.getByTestId('kanban-card-title').click()
  const detail = pane.getByTestId('kanban-card-detail')
  const body = detail.getByTestId('kanban-detail-task')
  await expect(body).toBeVisible()
  await expect(body).not.toHaveAttribute('aria-busy', 'true', { timeout: 10_000 })
  const heading = body.locator('.kanban-detail-heading').filter({ hasText: /^Open subtasks/ })
  await expect(heading).toHaveText('Open subtasks (3)')
  const rows = body.getByTestId('kanban-detail-subtask')
  await expect(rows).toHaveCount(3)
  await letGo(page)

  const m = await body.getByTestId('kanban-detail-subtasks').evaluate((list) => {
    const box = list.closest('[data-testid="kanban-card-detail"]')!
    return [...list.querySelectorAll<HTMLLIElement>(':scope > li')].map((li) => {
      const row = li.querySelector<HTMLElement>('[data-testid="kanban-detail-subtask"]')
      const title = row?.querySelector<HTMLElement>('.kanban-detail-subtask-title')
      const key = row?.querySelector<HTMLElement>('[data-testid="kanban-detail-subtask-unlink"]')
      key?.scrollIntoView({ block: 'nearest' })
      const d = box.getBoundingClientRect()
      const k = key?.getBoundingClientRect()
      const r = row?.getBoundingClientRect()
      const cs = key ? getComputedStyle(key) : null
      return {
        text: title?.textContent ?? '', keyId: key?.dataset.taskId ?? '', keyTitle: key?.title ?? '',
        last: !!key && row?.lastElementChild === key,
        display: getComputedStyle(li).display, marker: getComputedStyle(li).listStyleType,
        opacity: cs?.opacity ?? '', visibility: cs?.visibility ?? '', width: k?.width ?? 0, height: k?.height ?? 0,
        inside: !!k && k.left >= d.left - 0.5 && k.right <= d.right + 0.5 && k.top >= d.top - 0.5 && k.bottom <= d.bottom + 0.5,
        keyRight: k?.right ?? 0, detailRight: d.right, rowRight: r?.right ?? 0,
        cut: title ? title.scrollWidth > title.clientWidth : false, titleHeight: title?.getBoundingClientRect().height ?? 0,
        // The key on its row, and on the row's first line: level with the top of the title's first line.
        oneLine: !!k && !!r && k.top >= r.top - 0.5 && k.bottom <= r.bottom + 0.5,
        firstLine: k && title ? Math.abs((k.top + k.height / 2) - (title.getBoundingClientRect().top + parseFloat(getComputedStyle(title).paddingTop) + parseFloat(getComputedStyle(title).lineHeight) / 2)) : 99,
      }
    })
  })
  expect(m.map((r) => r.keyId).sort()).toEqual([...subIds].sort())
  for (const r of m) {
    const what = `subtask "${r.text.slice(0, 40)}"`
    expect(r.last, `${what}: the key ends the row`).toBe(true)
    expect(r.keyTitle).toBe(`Release "${r.text}" from this team. It keeps running on its own.`)
    expect({ display: r.display, marker: r.marker === 'none' ? 'none' : 'some' }, `${what}: keeps its bullet (${r.marker})`).toEqual({ display: 'list-item', marker: 'some' })
    expect({ opacity: r.opacity, visibility: r.visibility }, `${what}: drawn at rest`).toEqual({ opacity: '1', visibility: 'visible' })
    // 520 px is the Board's phone layout, where every control outside a card is a finger wide and
    // tall for real (phone-fixes-r2.css, C19): the key is 44 px there, 24 px in a wider window.
    expect(Math.abs(r.width - 44), `${what}: a finger wide, measured ${r.width}`).toBeLessThanOrEqual(0.5)
    expect(Math.abs(r.height - 44), `${what}: a finger tall, measured ${r.height}`).toBeLessThanOrEqual(0.5)
    expect(r.inside, `${what}: inside the details, key right ${r.keyRight}, details right ${r.detailRight}`).toBe(true)
    expect(r.oneLine, `${what}: the key sits on its row`).toBe(true)
    expect(r.firstLine, `${what}: the key is level with the title's first line`).toBeLessThanOrEqual(1.5)
    // A task title is never cut (it wraps in full); the key keeps its place beside it.
    expect(r.cut, `${what}: the title is not cut`).toBe(false)
  }
  const long = m.find((r) => r.keyId === subIds[1])!
  const short = m.find((r) => r.keyId === subIds[0])!
  expect(long.titleHeight, 'the long title takes more lines than a short one').toBeGreaterThan(short.titleHeight + 10)
  expect(long.keyRight, 'the long title\'s key ends inside the details').toBeLessThanOrEqual(long.detailRight + 0.5)
  await body.getByTestId('kanban-detail-subtasks').locator('xpath=..').screenshot({ path: `${UNLINK_SHOTS}/kanban-detail.png`, animations: 'disabled' })

  // Each press releases that subtask alone; the heading counts down and the section leaves after the last.
  const keyOf = (id: string) => body.locator(`[data-testid="kanban-detail-subtask-unlink"][data-task-id="${id}"]`)
  await keyOf(subIds[0]!).click()
  await expect.poll(() => parentOf(subIds[0]!), { timeout: 15_000 }).toBe('')
  await expect(rows).toHaveCount(2)
  await expect(heading).toHaveText('Open subtasks (2)')
  for (const id of subIds.slice(1)) expect(await parentOf(id), `subtask ${id} keeps its card`).toBe(cardId)
  await expect(detail).toBeVisible()
  await expect(detail.locator('.kanban-detail-title')).toContainText(cardTitle)
  await keyOf(subIds[1]!).click()
  await expect(rows).toHaveCount(1)
  await expect(heading).toHaveText('Open subtasks (1)')
  await keyOf(subIds[2]!).click()
  for (const id of subIds) await expect.poll(() => parentOf(id), { timeout: 15_000 }).toBe('')
  await expect(body.getByTestId('kanban-detail-subtasks')).toHaveCount(0)
  await expect(heading).toHaveCount(0)
  await expect(detail.locator('.kanban-detail-title')).toContainText(cardTitle)
  expect(errors).toEqual([])
})
