/**
 * The "Worker" pill (web/src/components/tasks/SubtaskPill.tsx): a task with a
 * parent_task_id carries it on its pinned card and on its list row, a top-level
 * task never does, and clicking it leads to the parent. Its twin, the
 * "Leader · N" pill (LeaderPill.tsx), sits on the parent and lists every OPEN
 * subtask, the ones in other projects included; a row leads to that subtask.
 * A finished subtask is not counted or listed, and a parent whose subtasks are
 * all finished has no pill.
 *
 * Why it matters: whatever a session files is that session's SUBTASK
 * (caller-placement.ts), wherever it lands: new tasks land pinned in Satellite,
 * where every task is a flat card, and a task filed into ANOTHER project is a
 * top-level row there. Without the pill a delegated piece of work looked like
 * an unrelated top-level task. The server half (who becomes a subtask) is
 * pinned by tests/web/routes/api-v1-task-create-placement.test.ts; this spec
 * owns what a human SEES and can click.
 */
import { expect, test, type Locator } from '@playwright/test'
import fs from 'node:fs/promises'
import { isolateUiPrefs, presetPanelView } from './todo-panel-helpers'
import { REAL_PANEL } from './draft-helpers'
import { expectHeaderLabel, openHeaderLabels } from './session-header-labels-helpers'
import { seedShortcutBars } from './shortcut-test-fixture'

const API = `http://localhost:${process.env.PW_TEST_PORT ?? 3457}`
const SHOT_DIR = '/tmp/subtask-pill'
const litter: string[] = []

async function createTask(title: string, opts: Record<string, unknown>): Promise<string> {
  const res = await fetch(`${API}/api/tasks`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title, source: 'local', ...opts }),
  })
  if (!res.ok) throw new Error(`create ${title} failed: ${res.status} ${await res.text()}`)
  const { task } = await res.json() as { task: { id: string } }
  litter.push(task.id)
  return task.id
}

/**
 * Worker and Leader are buttons, so they must look like every other clickable pill
 * in a title row: the TRIGGER pill's box and type (user report 2026-09-25,
 * Leader drawn a size larger than TRIGGER beside it). Measured against a real
 * `.task-trigger-pill` placed next to the pill in the same row, so the check
 * follows the TRIGGER style instead of copying its numbers.
 */
async function expectTriggerShape(pill: Locator): Promise<void> {
  const [mine, trigger] = await pill.evaluate((el) => {
    const probe = document.createElement('button')
    probe.className = 'badge task-trigger-pill'
    probe.textContent = 'Probe'
    el.parentElement!.insertBefore(probe, el.nextSibling)
    const pick = (n: Element) => {
      const s = getComputedStyle(n)
      return {
        height: Math.round(n.getBoundingClientRect().height * 10) / 10,
        radius: s.borderTopLeftRadius, borderWidth: s.borderTopWidth, borderStyle: s.borderTopStyle,
        fontFamily: s.fontFamily, fontSize: s.fontSize, fontWeight: s.fontWeight,
        letterSpacing: s.letterSpacing, lineHeight: s.lineHeight,
        paddingLeft: s.paddingLeft, paddingRight: s.paddingRight,
      }
    }
    const out = [pick(el), pick(probe)]
    probe.remove()
    return out
  })
  expect(mine).toEqual(trigger)
  // Normal case, like the session status badge (2026-10-23).
  expect(await pill.evaluate((el) => getComputedStyle(el).textTransform)).toBe('none')
}

test.beforeEach(async ({ page }) => {
  litter.length = 0
  await isolateUiPrefs(page)
})

test.afterEach(async () => {
  // Children first, so no delete trips over a parent that still has children.
  for (const id of [...litter].reverse()) await fetch(`${API}/api/tasks/${id}`, { method: 'DELETE' }).catch(() => undefined)
})

test('a subtask shows Worker on its pinned card and its list row; a top-level task does not', async ({ page, browserName }) => {
  // A cold home load under machine load takes well past the default 30s.
  test.setTimeout(120_000)
  const stamp = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
  const project = `Sub pill ${stamp}`
  const parent = await createTask(`Bakery website ${stamp}`, { project, pinned: true })
  const pinnedChild = await createTask(`Build the menu page ${stamp}`, { project, pinned: true, parent_task_id: parent })
  const listChild = await createTask(`Build the contact page ${stamp}`, { project, pinned: false, parent_task_id: parent })
  const loose = await createTask(`Order flour ${stamp}`, { project, pinned: true })

  await presetPanelView(page, { section: 'all', project: '' })
  await page.emulateMedia({ colorScheme: 'light' })
  await page.goto('/')

  // Pinned tier: every task is a flat card, so the pill is the only sign.
  const card = (id: string) => page.locator(`.todo-pinned-card[data-task-id="${id}"], .todo-focus-card[data-task-id="${id}"]`).first()
  await expect(card(pinnedChild)).toBeVisible({ timeout: 90_000 })
  const pill = card(pinnedChild).locator('[data-testid="subtask-pill"]')
  await expect(pill).toBeVisible()
  await expect(pill).toContainText('Worker')
  await expect(pill).toHaveAttribute('data-parent-task-id', parent)
  await expect(card(parent).locator('[data-testid="subtask-pill"]')).toHaveCount(0)
  await expect(card(loose).locator('[data-testid="subtask-pill"]')).toHaveCount(0)
  // The parent's card carries the Leader pill with the count; the others do not.
  await expect(card(parent).locator('[data-testid="leader-pill"]')).toHaveText('Leader · 2')
  await expect(card(pinnedChild).locator('[data-testid="leader-pill"]')).toHaveCount(0)
  await expect(card(loose).locator('[data-testid="leader-pill"]')).toHaveCount(0)

  // The one neutral label (styles/badge.css, standard.md "Status labels"): no violet of its own
  // (2026-11-21: task rows read as "a list of tags"). The page runs in the light scheme.
  const [paint, neutral] = await pill.evaluate((el) => {
    const probe = document.createElement('span')
    probe.className = 'badge'
    probe.textContent = 'Probe'
    el.parentElement!.insertBefore(probe, el.nextSibling)
    const pick = (n: Element) => { const s = getComputedStyle(n); return { color: s.color, background: s.backgroundColor } }
    const out = [pick(el), pick(probe)]
    probe.remove()
    return out
  })
  expect(paint).toEqual(neutral)
  // Both team pills take the TRIGGER pill's shape.
  await expectTriggerShape(pill)
  await expectTriggerShape(card(parent).locator('[data-testid="leader-pill"]'))

  // The pill never pushes the card past its width: the title ellipsizes first.
  const cardBox = await card(pinnedChild).boundingBox()
  const pillBox = await pill.boundingBox()
  expect(cardBox && pillBox).toBeTruthy()
  expect(pillBox!.x + pillBox!.width).toBeLessThanOrEqual(cardBox!.x + cardBox!.width + 0.5)

  await fs.mkdir(SHOT_DIR, { recursive: true })
  await card(pinnedChild).screenshot({ path: `${SHOT_DIR}/${browserName}-pinned-card.png` })

  // Main list: the unpinned child renders under its parent (auto-expanded on
  // load) and carries the same pill.
  const row = page.locator(`.todo-panel-item[data-task-id="${listChild}"]`)
  await expect(row).toBeVisible({ timeout: 15_000 })
  await expect(row.locator('[data-testid="subtask-pill"]')).toContainText('Worker')
  await row.screenshot({ path: `${SHOT_DIR}/${browserName}-list-row.png` })
})


test('a subtask in another project is a top-level row there, and its Worker pill leads to the parent', async ({ page, browserName }) => {
  test.setTimeout(120_000)
  const stamp = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
  const projectA = `Sub pill A ${stamp}`, projectB = `Sub pill B ${stamp}`
  const parent = await createTask(`GitLab token expiry ${stamp}`, { project: projectA, pinned: false })
  const near = await createTask(`Check the sync job ${stamp}`, { project: projectA, pinned: false, parent_task_id: parent })
  const far = await createTask(`Rotate the token ${stamp}`, { project: projectB, pinned: false, parent_task_id: parent })

  await presetPanelView(page, { section: 'all', project: '' })
  await page.emulateMedia({ colorScheme: 'light' })
  await page.goto('/')

  const row = (id: string) => page.locator(`.todo-panel-item[data-task-id="${id}"]`)
  await expect(row(far)).toBeVisible({ timeout: 90_000 })
  await expect(row(near)).toBeVisible({ timeout: 15_000 })

  // Same project: indented under the parent. Another project: its own top-level
  // row, flush with the parent (an indent would have moved it under the parent's
  // project header). Measured against the parent, because a top-level row has a
  // base margin of its own.
  const indent = (id: string) => row(id).evaluate((el) => parseFloat(getComputedStyle(el).marginLeft) || 0)
  const top = await indent(parent)
  expect(await indent(near)).toBeGreaterThan(top)
  expect(await indent(far)).toBe(top)

  // Both carry the pill, and the pill names the parent.
  const farPill = row(far).locator('[data-testid="subtask-pill"]')
  await expect(farPill).toContainText('Worker')
  await expect(farPill).toHaveAttribute('data-parent-task-id', parent)
  await expect(farPill).toHaveAttribute('title', new RegExp(`^Worker of "GitLab token expiry ${stamp}"`))
  await expect(row(near).locator('[data-testid="subtask-pill"]')).toContainText('Worker')
  // The parent leads both, across projects.
  const leaderPill = row(parent).locator('[data-testid="leader-pill"]')
  await expect(leaderPill).toHaveText('Leader · 2')
  await expectTriggerShape(leaderPill)
  await expectTriggerShape(farPill)
  await expect(row(near).locator('[data-testid="leader-pill"]')).toHaveCount(0)

  // Clicking the pill opens its team (2026-11-03, the user: "worker when click should not
  // directly jump"): the leader first, then both workers; the leader's row locates the
  // PARENT (selects it), not the row the pill sits in.
  // Searched to this run's rows first, so the pill holds still under the click (below the
  // fold, the stacked Home scrolls smoothly and a click lands on whatever slid under it).
  await page.locator('.todo-search-input').fill(stamp)
  await expect(row(far)).toBeInViewport()
  await farPill.click()
  const team = page.locator('[data-testid="worker-team-flyout"]')
  await expect(team.locator('[data-testid="worker-team-leader"]')).toHaveAttribute('data-task-id', parent)
  await expect(team.locator('[data-testid="worker-team-row"]')).toHaveCount(2)
  await expect(team.locator(`[data-testid="worker-team-row"][data-task-id="${far}"]`)).toHaveAttribute('aria-current', 'true')
  await team.locator('[data-testid="worker-team-leader"]').click()
  await expect(team).toHaveCount(0)
  await expect(row(parent)).toHaveClass(/task-focused/, { timeout: 10_000 })
  await expect(row(far)).not.toHaveClass(/task-focused/)
  // The locate cleared the search, and the results left with it in the same frame. Results that
  // stayed after the field emptied were still clickable, and the Leader flyout opened from one of
  // them closed itself when they went (2026-12-08, web/src/hooks/useDeferredQuery.ts).
  await expect(page.locator('.todo-search-input')).toHaveValue('')
  expect(await page.locator('.todo-search-results').count()).toBe(0)

  // The Leader pill opens the list of subtasks: both of them, the one in the
  // other project labelled with that project; a row leads to that subtask.
  await leaderPill.click()
  const flyout = page.locator('[data-testid="leader-subtasks-flyout"]')
  await expect(flyout).toBeVisible()
  await expect(flyout.locator('[data-testid="leader-sub-row"]')).toHaveCount(2)
  const farRow = flyout.locator(`[data-testid="leader-sub-row"][data-task-id="${far}"]`)
  await expect(farRow.locator('.leader-sub-place')).toHaveText(projectB)
  await expect(flyout.locator(`[data-testid="leader-sub-row"][data-task-id="${near}"] .leader-sub-place`)).toHaveCount(0)
  // The flyout never leaves the viewport.
  const box = await flyout.boundingBox()
  const vp = page.viewportSize()!
  expect(box!.x).toBeGreaterThanOrEqual(0)
  expect(box!.y).toBeGreaterThanOrEqual(0)
  expect(box!.x + box!.width).toBeLessThanOrEqual(vp.width + 0.5)
  expect(box!.y + box!.height).toBeLessThanOrEqual(vp.height + 0.5)
  // The leader's row and its open flyout together, for the human review of the run.
  const rowBox = (await row(parent).boundingBox())!
  const x = Math.max(0, Math.min(rowBox.x, box!.x) - 8), y = Math.max(0, Math.min(rowBox.y, box!.y) - 8)
  await fs.mkdir(SHOT_DIR, { recursive: true })
  await page.screenshot({
    path: `${SHOT_DIR}/${browserName}-leader-flyout.png`,
    clip: { x, y, width: Math.min(vp.width - x, Math.max(rowBox.x + rowBox.width, box!.x + box!.width) - x + 8), height: Math.min(vp.height - y, Math.max(rowBox.y + rowBox.height, box!.y + box!.height) - y + 8) },
  })
  await farRow.click()
  await expect(flyout).toHaveCount(0)
  await expect(row(far)).toHaveClass(/task-focused/, { timeout: 10_000 })
  await expect(row(parent)).not.toHaveClass(/task-focused/)
  // Escape closes a reopened flyout without leaving the page.
  await leaderPill.click()
  await expect(flyout).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(flyout).toHaveCount(0)

  // The three rows across two projects, for the human review of the run.
  await fs.mkdir(SHOT_DIR, { recursive: true })
  await page.locator('.todo-panel-list').first().screenshot({ path: `${SHOT_DIR}/${browserName}-cross-project.png` })
})


test('the Leader pill counts and lists only open subtasks, and leaves when the last one finishes', async ({ page, browserName }) => {
  // User report 2026-10-01: a leader read `Leader · 8` and listed all eight
  // subtasks while most were done. Finished work is history, not a team.
  test.setTimeout(120_000)
  const stamp = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
  const project = `Leader open ${stamp}`
  const parent = await createTask(`Bakery relaunch ${stamp}`, { project, pinned: false })
  const openA = await createTask(`Bake the tasting box ${stamp}`, { project, pinned: false, parent_task_id: parent })
  const openB = await createTask(`Print the flyers ${stamp}`, { project: `Leader open far ${stamp}`, pinned: false, parent_task_id: parent })
  const finished = await createTask(`Order the oven part ${stamp}`, { project, pinned: false, parent_task_id: parent })
  const complete = async (id: string) => {
    const res = await fetch(`${API}/api/tasks/${id}/complete`, { method: 'POST' })
    expect(res.ok).toBe(true)
  }
  await complete(finished)

  await presetPanelView(page, { section: 'all', project: '' })
  await page.emulateMedia({ colorScheme: 'light' })
  await page.goto('/')
  const row = (id: string) => page.locator(`.todo-panel-item[data-task-id="${id}"]`)
  await expect(row(parent)).toBeVisible({ timeout: 90_000 })
  const leaderPill = row(parent).locator('[data-testid="leader-pill"]')
  await expect(leaderPill).toHaveText('Leader · 2')
  await expect(leaderPill).toHaveAttribute('title', 'Leads 2 open subtasks (1 done). Click to list them.')

  // Searched to this run's rows, so the row is at the top: below the fold, the stacked Home
  // scrolls smoothly and a click while it still glides lands on whatever slid under it.
  await page.locator('.todo-search-input').fill(stamp)
  await expect(row(parent)).toBeInViewport()
  await leaderPill.click()
  const flyout = page.locator('[data-testid="leader-subtasks-flyout"]')
  await expect(flyout).toBeVisible()
  await expect(flyout.locator('.leader-subtasks-title')).toHaveText(`2 open subtasks of “Bakery relaunch ${stamp}”`)
  const rows = flyout.locator('[data-testid="leader-sub-row"]')
  await expect(rows).toHaveCount(2)
  await expect(flyout.locator(`[data-testid="leader-sub-row"][data-task-id="${finished}"]`)).toHaveCount(0)
  await expect(flyout.locator(`[data-testid="leader-sub-row"][data-task-id="${openA}"]`)).toBeVisible()
  await expect(flyout.locator(`[data-testid="leader-sub-row"][data-task-id="${openB}"]`)).toBeVisible()
  const box = (await flyout.boundingBox())!
  const rowBox = (await row(parent).boundingBox())!
  const vp = page.viewportSize()!
  const x = Math.max(0, Math.min(rowBox.x, box.x) - 8), y = Math.max(0, Math.min(rowBox.y, box.y) - 8)
  await fs.mkdir(SHOT_DIR, { recursive: true })
  await page.screenshot({
    path: `${SHOT_DIR}/${browserName}-leader-open-only.png`,
    clip: { x, y, width: Math.min(vp.width - x, Math.max(rowBox.x + rowBox.width, box.x + box.width) - x + 8), height: Math.min(vp.height - y, Math.max(rowBox.y + rowBox.height, box.y + box.height) - y + 8) },
  })

  // One more finishes while the flyout is open: the count and the list follow live.
  await complete(openA)
  await expect(leaderPill).toHaveText('Leader · 1')
  await expect(rows).toHaveCount(1)
  await expect(flyout.locator('.leader-subtasks-title')).toHaveText(`Open subtask of “Bakery relaunch ${stamp}”`)

  // The last one finishes: no open subtask, no pill, and the flyout goes with it.
  await complete(openB)
  await expect(leaderPill).toHaveCount(0)
  await expect(flyout).toHaveCount(0)
  await expect(row(parent)).toBeVisible()
  await row(parent).screenshot({ path: `${SHOT_DIR}/${browserName}-leader-all-done.png` })
})


test('a parent\'s session header carries the Leader pill in its labels, and its list leads to each subtask', async ({ page, browserName }) => {
  // A Personal AI ask is never a board row: the session header is where a parent
  // that lives in the chat slot shows its team. The seeded "Model switch test
  // task" has a live session record, so a row click opens its column.
  test.setTimeout(120_000)
  const stamp = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
  const parent = 'pw-task-model-switch'
  const near = await createTask(`Write the release note ${stamp}`, { project: 'Walnut', pinned: false, parent_task_id: parent })
  const far = await createTask(`Tell the ops channel ${stamp}`, { project: `Sub pill C ${stamp}`, pinned: false, parent_task_id: parent })

  await presetPanelView(page, { section: 'all', project: '' })
  await page.emulateMedia({ colorScheme: 'light' })
  await page.goto('/')
  const parentRow = page.locator(`.todo-panel-item[data-task-id="${parent}"]`)
  await expect(parentRow).toBeVisible({ timeout: 90_000 })
  await parentRow.locator('.todo-item-title').click()

  const panel = page.locator(`${REAL_PANEL}[data-session-id="pw-model-switch-session"]`)
  await expect(panel).toBeVisible({ timeout: 15_000 })
  const header = panel.locator('.session-panel-title-meta')
  // Every label sits in the header's one labels control (SessionHeaderLabels.tsx): open it.
  await expectHeaderLabel(panel, /Leader · \d+/, 30_000)
  const labels = await openHeaderLabels(panel)
  const leader = labels.locator('[data-testid="leader-pill"]')
  // The chromium and webkit projects share one fixture board, and the Focus test
  // below files its own subtask under this same fixture parent, so the count is
  // at least this test's two; the flyout below names both of them.
  await expect(leader).toHaveText(/^Leader · \d+$/)
  expect(Number(await leader.getAttribute('data-subtask-count'))).toBeGreaterThanOrEqual(2)
  await expectTriggerShape(leader)
  // It has no parent of its own, so no Worker pill in its header's labels.
  await expect(labels.locator('[data-testid="subtask-pill"]')).toHaveCount(0)

  await leader.click()
  const flyout = page.locator('[data-testid="leader-subtasks-flyout"]')
  await expect(flyout).toBeVisible()
  await expect(flyout.locator(`[data-testid="leader-sub-row"][data-task-id="${near}"]`)).toBeVisible()
  await expect(flyout.locator(`[data-testid="leader-sub-row"][data-task-id="${far}"] .leader-sub-place`)).toHaveText(`Sub pill C ${stamp}`)
  const box = (await flyout.boundingBox())!
  const vp = page.viewportSize()!
  expect(box.x).toBeGreaterThanOrEqual(0)
  expect(box.x + box.width).toBeLessThanOrEqual(vp.width + 0.5)
  expect(box.y + box.height).toBeLessThanOrEqual(vp.height + 0.5)
  const hb = (await header.boundingBox())!
  const x = Math.max(0, Math.min(hb.x, box.x) - 8), y = Math.max(0, hb.y - 8)
  await fs.mkdir(SHOT_DIR, { recursive: true })
  await page.screenshot({
    path: `${SHOT_DIR}/${browserName}-session-header-leader.png`,
    clip: { x, y, width: Math.min(vp.width - x, Math.max(hb.x + hb.width, box.x + box.width) - x + 8), height: Math.min(vp.height - y, box.y + box.height - y + 8) },
  })

  await flyout.locator(`[data-testid="leader-sub-row"][data-task-id="${near}"]`).click()
  await expect(flyout).toHaveCount(0)
  await expect(page.locator(`.todo-panel-item[data-task-id="${near}"]`)).toHaveClass(/task-focused/, { timeout: 10_000 })
})


test('a subtask a Focus task\'s session files is born in Focus, not Satellite', async ({ page, browserName }) => {
  // User report 2026-09-25: the caller sat in Focus and its new subtask landed in
  // Satellite. The create goes through the same door a session's task_create
  // uses (POST /api/v1/tasks with the caller's session id), then the board is
  // read the way the user reads it: the Focus tab, and the Satellite tab by click.
  test.setTimeout(120_000)
  const parent = 'pw-task-model-switch'
  const before = await (await fetch(`${API}/api/tasks/${parent}`)).json() as { task?: { focus_tier?: string; pinned?: boolean } }
  expect(before.task).toBeTruthy()
  const wasPinned = Boolean(before.task?.pinned)
  const restoreTier = before.task?.focus_tier || 'satellite'
  const put = (tier: string) => fetch(`${API}/api/focus/tasks/${parent}/tier`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tier }),
  })
  // A tier only exists on the pinned board, so pin the fixture task first.
  if (!wasPinned) expect((await fetch(`${API}/api/focus/tasks/${parent}`, { method: 'POST' })).ok).toBe(true)
  try {
    expect((await put('focus')).ok).toBe(true)
    const stamp = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
    const res = await fetch(`${API}/api/v1/tasks`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-walnut-caller-sid': 'pw-model-switch-session' },
      // group_id "": no folder. A worker's create otherwise puts the shared
      // fixture parent into a new folder that outlives this test, and the other
      // engine's run then finds the parent's row folded inside it.
      body: JSON.stringify({ title: `Split off from Focus ${stamp}`, group_id: '' }),
    })
    expect(res.status).toBe(201)
    const created = await res.json() as { task: { id: string }; placement: { tier?: string; parent_task_id?: string } }
    litter.push(created.task.id)
    expect(created.placement.tier).toBe('focus')
    expect(created.placement.parent_task_id).toBe(parent)
    const split = await (await fetch(`${API}/api/focus/tasks`)).json() as { focus_tasks: string[]; satellite_tasks: string[] }
    expect(split.focus_tasks).toContain(created.task.id)
    expect(split.satellite_tasks).not.toContain(created.task.id)

    // The tier tabs are an optional bar; turn it on for this page.
    await seedShortcutBars(page)
    await presetPanelView(page, { section: 'focus', project: '' })
    await page.emulateMedia({ colorScheme: 'light' })
    await page.goto('/')
    const focusTab = page.locator('.todo-section-tabs [role="tab"]', { hasText: 'Focus' }).first()
    await expect(focusTab).toHaveAttribute('aria-selected', 'true', { timeout: 90_000 })
    // A tier tab draws flat cards; the All view draws list rows.
    const inList = (id: string) => page.locator(`.todo-focus-card[data-task-id="${id}"], .todo-pinned-card[data-task-id="${id}"], .todo-panel-item[data-task-id="${id}"]`).first()
    await expect(inList(created.task.id)).toBeVisible({ timeout: 30_000 })
    await expect(inList(created.task.id).locator('[data-testid="subtask-pill"]')).toContainText('Worker')
    await expect(inList(parent)).toBeVisible()
    await expect(inList(parent).locator('[data-testid="leader-pill"]')).toBeVisible()
    await fs.mkdir(SHOT_DIR, { recursive: true })
    const panel = (await page.locator('.todo-panel').first().boundingBox())!
    const row = (await inList(parent).boundingBox())!
    await page.screenshot({
      path: `${SHOT_DIR}/${browserName}-focus-tier-subtask.png`,
      clip: { x: panel.x, y: panel.y, width: panel.width, height: Math.min(panel.height, row.y + row.height - panel.y + 40) },
    })

    // Not in Satellite: the tier the create used to fall into.
    const satTab = page.locator('.todo-section-tabs [role="tab"]', { hasText: 'Satellite' }).first()
    await satTab.click()
    await expect(satTab).toHaveAttribute('aria-selected', 'true')
    await expect(page.locator(`.todo-panel [data-task-id="${created.task.id}"]`)).toHaveCount(0)
  } finally {
    if (wasPinned) await put(restoreTier)
    else await fetch(`${API}/api/focus/tasks/${parent}`, { method: 'DELETE' })
  }
})

/**
 * A worker's Team list had no way out of the team (2026-12-01, the user, on a list of 37 workers:
 * "it shodl show clealrly unlink icon in current task also in leader of the workder so that I can
 * unlink"). The leader's row and the task's own row end in the unlink icon, drawn at rest; either
 * releases this task and nothing else. Every other worker's row ends in it too and releases that
 * worker (2026-12-02: every row of a team can leave it).
 */
test("a worker's Team list ends every row in an unlink icon, shown at rest: its leader's and its own release it, another worker's releases that one; the leader's list keeps its own", async ({ page }) => {
  test.setTimeout(120_000)
  const stamp = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
  const project = `Team unlink ${stamp}`
  const parent = await createTask(`Ship the importer ${stamp}`, { project, pinned: false })
  // A title long enough to take several lines in the list.
  const first = await createTask(`Write the parser for every export format the importer has to read, the old ones too ${stamp}`, { project, pinned: false, parent_task_id: parent })
  const second = await createTask(`Map the fields ${stamp}`, { project, pinned: false, parent_task_id: parent })
  const third = await createTask(`Check the totals ${stamp}`, { project, pinned: false, parent_task_id: parent })
  const fourth = await createTask(`Draft the release note ${stamp}`, { project, pinned: false, parent_task_id: parent })
  const parentOf = async (id: string) => {
    const res = await fetch(`${API}/api/tasks/${id}`)
    return ((await res.json()) as { task: { parent_task_id?: string } }).task.parent_task_id || ''
  }
  const pageErrors: string[] = []
  page.on('pageerror', (e) => pageErrors.push(e.message))

  await presetPanelView(page, { section: 'all', project: '' })
  await page.emulateMedia({ colorScheme: 'light' })
  await page.goto('/')
  const row = (id: string) => page.locator(`.todo-panel-item[data-task-id="${id}"]`)
  await expect(row(first)).toBeVisible({ timeout: 90_000 })
  // Searched to this run's rows, so the pill holds still under the click.
  await page.locator('.todo-search-input').fill(stamp)
  await expect(row(first)).toBeInViewport()

  await row(first).locator('[data-testid="subtask-pill"]').click()
  const team = page.locator('[data-testid="worker-team-flyout"]')
  await expect(team).toBeVisible()
  const keys = team.locator('[data-testid="worker-team-unlink"]')
  await expect(keys).toHaveCount(2)
  const onLeader = team.locator(`[data-testid="worker-team-unlink"][data-task-id="${parent}"]`)
  const onSelf = team.locator(`[data-testid="worker-team-unlink"][data-task-id="${first}"]`)
  // One sentence on both: the two icons do the same thing.
  for (const key of [onLeader, onSelf]) await expect(key).toHaveAttribute('title', `Leave "Ship the importer ${stamp}". This task keeps running on its own.`)
  await expect(onLeader).toHaveAttribute('aria-label', `Leave Ship the importer ${stamp}`)
  await expect(onSelf).toHaveAttribute('aria-label', `Leave Ship the importer ${stamp} (this task)`)
  // Every other worker's row ends in the key that releases that worker, in the leader's list's words.
  const onOther = (id: string) => team.locator(`[data-testid="worker-team-release"][data-task-id="${id}"]`)
  await expect(team.locator('[data-testid="worker-team-release"]')).toHaveCount(3)
  await expect(onOther(fourth)).toHaveAttribute('title', `Release "Draft the release note ${stamp}" from this team. It keeps running on its own.`)
  await expect(onOther(fourth)).toHaveAttribute('aria-label', `Release Draft the release note ${stamp} from Ship the importer ${stamp}`)
  // One key per row, the leader's row included.
  await expect(team.locator('.leader-sub-item')).toHaveCount(5)
  await expect(team.locator('.leader-sub-item .team-unlink')).toHaveCount(5)

  // Shown at rest: the pointer is nowhere near the list.
  await page.mouse.move(2, 2)
  for (const key of [onLeader, onSelf, onOther(fourth)]) {
    const drawn = await key.evaluate((el) => {
      // The family's small icon key at rest, placed beside it: the colour it must share.
      const probe = Object.assign(document.createElement('button'), { className: 'btn btn-icon btn-sm' })
      el.parentElement!.appendChild(probe)
      const s = getComputedStyle(el), r = el.getBoundingClientRect()
      const out = { opacity: s.opacity, visibility: s.visibility, w: Math.round(r.width), h: Math.round(r.height), stroke: getComputedStyle(el.querySelector('svg')!).color, family: getComputedStyle(probe).color }
      probe.remove()
      return out
    })
    expect(drawn.opacity).toBe('1')
    expect(drawn.visibility).toBe('visible')
    expect([drawn.w, drawn.h]).toEqual([24, 24])
    expect(drawn.stroke, "the quiet tool's grey").toBe(drawn.family)
  }
  // On a title of several lines the icon stays on the first line, level with the row's state.
  const level = await team.locator(`.leader-sub-item:has([data-testid="worker-team-row"][data-task-id="${first}"])`).evaluate((li) => {
    const mid = (el: Element) => { const r = el.getBoundingClientRect(); return r.top + r.height / 2 }
    const top = li.getBoundingClientRect().top
    const box = (el: Element) => { const r = el.getBoundingClientRect(); return `${Math.round((r.top - top) * 10) / 10}+${Math.round(r.height * 10) / 10}` }
    return {
      lines: Math.round(li.querySelector('.leader-sub-title')!.getBoundingClientRect().height / 18), key: mid(li.querySelector('.team-unlink')!), state: mid(li.querySelector('.leader-sub-phase-label')!),
      boxes: `key ${box(li.querySelector('.team-unlink')!)}, state ${box(li.querySelector('.leader-sub-phase-label')!)}, circle ${box(li.querySelector('.leader-sub-phase')!)}, title ${box(li.querySelector('.leader-sub-title')!)}`,
    }
  })
  expect(level.lines).toBeGreaterThan(1)
  expect(Math.abs(level.key - level.state), `top+height from the row's top: ${level.boxes}`).toBeLessThanOrEqual(1.5)
  // Every row's state ends on one line.
  const ends = await team.locator('.leader-sub-phase-label').evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().right)))
  expect(ends).toHaveLength(5)
  expect(new Set(ends).size, `the rows' states end at ${ends.join(', ')}`).toBe(1)
  await fs.mkdir(SHOT_DIR, { recursive: true })
  await team.screenshot({ path: `${SHOT_DIR}/worker-team-unlink.png` })

  // Another worker's icon releases that worker and nothing else: the list stays open on the rest,
  // this task keeps its leader.
  await onOther(fourth).click()
  await expect.poll(() => parentOf(fourth)).toBe('')
  await expect(team).toBeVisible()
  await expect(team.locator(`[data-testid="worker-team-row"][data-task-id="${fourth}"]`)).toHaveCount(0)
  await expect(team.locator('.leader-sub-item')).toHaveCount(4)
  expect(await parentOf(first)).toBe(parent)
  await expect(row(fourth).locator('[data-testid="subtask-pill"]')).toHaveCount(0)
  await expect(row(parent).locator('[data-testid="leader-pill"]')).toHaveText('Leader · 3')

  // The icon on its own row, by the keyboard: Enter stays in the list (the row under the pill
  // opens its task on Enter), this task leaves, the list closes, its pill goes; the others stay.
  await onSelf.focus()
  await page.keyboard.press('Enter')
  await expect.poll(() => parentOf(first)).toBe('')
  await expect(team).toHaveCount(0)
  await expect(row(first).locator('[data-testid="subtask-pill"]')).toHaveCount(0)
  expect(await parentOf(second)).toBe(parent)
  await expect(row(parent).locator('[data-testid="leader-pill"]')).toHaveText('Leader · 2')
  await expect(row(first)).not.toHaveClass(/task-focused/)

  // The icon on the leader's row does the same for the other worker.
  await row(second).locator('[data-testid="subtask-pill"]').click()
  await expect(team).toBeVisible()
  await team.locator(`[data-testid="worker-team-unlink"][data-task-id="${parent}"]`).click()
  await expect.poll(() => parentOf(second)).toBe('')
  await expect(team).toHaveCount(0)
  await expect(row(second).locator('[data-testid="subtask-pill"]')).toHaveCount(0)

  // The leader's own list: each worker's row ends in the same key, drawn at rest; it releases
  // that worker, and the last one leaving takes the pill with it.
  const leaderPill = row(parent).locator('[data-testid="leader-pill"]')
  await expect(leaderPill).toHaveText('Leader · 1')
  await leaderPill.click()
  const workers = page.locator('[data-testid="leader-subtasks-flyout"]')
  await expect(workers).toBeVisible()
  const release = workers.locator(`[data-testid="leader-sub-unlink"][data-task-id="${third}"]`)
  await expect(workers.locator('[data-testid="leader-sub-unlink"]')).toHaveCount(1)
  await page.mouse.move(2, 2)
  expect(await release.evaluate((el) => { const s = getComputedStyle(el), r = el.getBoundingClientRect(); return [s.opacity, Math.round(r.width), Math.round(r.height)] })).toEqual(['1', 24, 24])
  await workers.screenshot({ path: `${SHOT_DIR}/leader-list-unlink.png` })
  await release.click()
  await expect.poll(() => parentOf(third)).toBe('')
  await expect(workers).toHaveCount(0)
  await expect(leaderPill).toHaveCount(0)
  expect(pageErrors).toEqual([])
})
