/**
 * Background: the home task list's group for long-running work, such as a CR review or a cron job
 * the user puts there; a task in it stays there whatever its status becomes. Real clicks in both
 * panel layouts: the row menu's "Move to Background" takes a task that needs the user out of Needs
 * you into Background (its heading carries the dot), in every tier tab; a reload keeps it; "Take
 * out of Background" puts it back where its status says.
 */
import type { Page } from '@playwright/test'
import { test, expect } from './shortcut-test-fixture'
import { isolateUiPrefs, selectSection } from './todo-panel-helpers'
import { openKebabGroup } from './kebab-group-helpers'
import { presetPanelDesign, setStatusSectionOpen, statusSection, statusSectionCard, type PanelDesign } from './status-section-helpers'

const made: string[] = []
test.afterEach(async ({ request }) => {
  for (const id of made.splice(0)) await request.delete(`/api/tasks/${id}?force=true`)
})

/** The page's own PATCH of the task's Background mark, once the server took it: the menu moves the
 *  row at once (an optimistic update) and writes after, so a read of the server waits for this. */
function backgroundSaved(page: Page, id: string) {
  return page.waitForResponse((r) => r.request().method() === 'PATCH' && new URL(r.url()).pathname === `/api/tasks/${id}` && r.ok())
}

async function menuRow(page: Page, card: ReturnType<typeof statusSectionCard>, testId: string) {
  await card.hover()
  await card.locator('.task-kebab-btn').first().click()
  // Move to Background sits in the Move & transfer group (standard.md, Big menus: rare rows sink).
  if (testId === 'task-kebab-background') await openKebabGroup(page.locator('.task-kebab-menu:visible'), 'kebab-group-move')
  const row = page.getByTestId(testId).first()
  await expect(row).toBeVisible()
  return row
}

for (const design of ['status', 'project'] as PanelDesign[]) {
  test(`${design}: Move to Background holds a task that needs the user, in every tier, and takes it back out`, async ({ page }) => {
    test.setTimeout(120_000)
    await isolateUiPrefs(page)
    await presetPanelDesign(page, design)
    await page.setViewportSize({ width: 1280, height: 800 })
    const res = await page.request.post('/api/tasks', { data: { title: `CR review ${design} ${Date.now()}`, source: 'local' } })
    expect(res.ok()).toBe(true)
    const id = (await res.json()).task.id as string
    made.push(id)
    expect((await page.request.post(`/api/focus/tasks/${id}`)).ok()).toBe(true)
    expect((await page.request.put(`/api/focus/tasks/${id}/tier`, { data: { tier: 'focus' } })).ok()).toBe(true)
    expect((await page.request.patch(`/api/tasks/${id}`, { data: { phase: 'NEED_ACTION' } })).ok()).toBe(true)

    await page.goto('/')
    await selectSection(page, 'Focus')
    // Flat draws Needs you as a section; By project keeps those rows in its list.
    const before = design === 'status' ? statusSectionCard(page, 'needs', id) : page.locator(`.todo-panel [data-task-id="${id}"]`).first()
    await expect(before).toBeVisible({ timeout: 30_000 })
    const move = await menuRow(page, before, 'task-kebab-background')
    await expect(move).toHaveText('Move to Background')
    const moved = backgroundSaved(page, id)
    await move.click()

    await expect(statusSection(page, 'background')).toBeVisible()
    await expect(page.getByTestId('status-section-background-asks')).toBeVisible()
    await expect(page.locator(`.todo-panel [data-task-id="${id}"]`)).toHaveCount(0)
    await setStatusSectionOpen(page, 'background', true)
    const card = statusSectionCard(page, 'background', id)
    await expect(card).toBeVisible()
    await moved
    expect((await (await page.request.get(`/api/tasks/${id}`)).json()).task.background_at).toBeTruthy()

    await selectSection(page, 'All')
    await setStatusSectionOpen(page, 'background', true)
    await expect(statusSectionCard(page, 'background', id)).toBeVisible()
    if (design === 'status') await expect(statusSectionCard(page, 'needs', id)).toHaveCount(0)

    await page.reload()
    await selectSection(page, 'Focus')
    await setStatusSectionOpen(page, 'background', true)
    const after = statusSectionCard(page, 'background', id)
    await expect(after).toBeVisible({ timeout: 30_000 })
    const out = await menuRow(page, after, 'task-kebab-background')
    await expect(out).toHaveText('Take out of Background')
    const takenOut = backgroundSaved(page, id)
    await out.click()
    await expect(page.locator(`[data-testid="status-section-background-rows"] [data-task-id="${id}"]`)).toHaveCount(0)
    await expect(page.locator(`.todo-panel [data-task-id="${id}"]`).first()).toBeVisible()
    await takenOut
    expect((await (await page.request.get(`/api/tasks/${id}`)).json()).task.background_at).toBeFalsy()
  })
}
