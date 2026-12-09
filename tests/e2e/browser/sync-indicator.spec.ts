/**
 * Playwright browser tests for sync indicator badges.
 *
 * Verifies that:
 * - Synced plugin-a tasks show badge with the synced (blue) style
 * - Unsynced plugin-a tasks show badge with the warning (orange) style
 * - MS To-Do tasks without ms_todo_id show the unsynced style
 *
 * Relies on seeded tasks in test-server.ts:
 * - pw-task-plugina-synced: source=plugin-a, ext set
 * - pw-task-plugina-unsynced: source=plugin-a, no ext
 * - pw-task-ms-unsynced: source=ms-todo, no ms_todo_id (project Errands, which To Do owns)
 */
import { test, expect } from '@playwright/test'
import { showEverything } from './todo-panel-helpers'
import { openTaskSourceRow, taskSyncWarning } from './kebab-group-helpers'
import { waitForBoardList } from './home-navigation-helpers'

// ── TaskCard sync indicators (dashboard / task list views) ──

test.describe('TaskCard SyncIndicator', () => {
  async function showAllStatuses(page: import('@playwright/test').Page, title: string) {
    await page.goto('/tasks')
    await page.waitForLoadState('networkidle')
    // The table windows its rows (tasks-table-helpers.ts): narrow it to the task read.
    await page.locator('.tp-search').fill(title)
    // The /tasks table shows open tasks only by default, so turn the Complete chip on too.
    const doneChip = page.locator('.tp-chip', { hasText: 'Complete' })
    if (!/\bon\b/.test((await doneChip.getAttribute('class')) ?? '')) await doneChip.click()
  }

  test('synced plugin-a task shows badge with sync-synced class', async ({ page }) => {
    await showAllStatuses(page, 'PluginA synced task')

    const taskCard = page.locator('.tp-row', { hasText: 'PluginA synced task' })
    await expect(taskCard).toBeVisible({ timeout: 5000 })

    const indicator = taskCard.locator('.sync-indicator')
    await expect(indicator).toBeVisible()
    await expect(indicator).toHaveClass(/sync-synced/)
    await expect(indicator).not.toHaveClass(/sync-unsynced/)
  })

  test('unsynced plugin-a task shows badge with sync-unsynced class', async ({ page }) => {
    await showAllStatuses(page, 'PluginA unsynced task')

    const taskCard = page.locator('.tp-row', { hasText: 'PluginA unsynced task' })
    await expect(taskCard).toBeVisible({ timeout: 5000 })

    const indicator = taskCard.locator('.sync-indicator')
    await expect(indicator).toBeVisible()
    await expect(indicator).toHaveClass(/sync-unsynced/)
    await expect(indicator).not.toHaveClass(/sync-synced/)
  })

  test('unsynced MS To-Do task shows unsynced indicator', async ({ page }) => {
    await showAllStatuses(page, 'MS To-Do unsynced task')

    const taskCard = page.locator('.tp-row', { hasText: 'MS To-Do unsynced task' })
    await expect(taskCard).toBeVisible({ timeout: 5000 })

    const indicator = taskCard.locator('.sync-indicator')
    await expect(indicator).toBeVisible()
    await expect(indicator).toHaveClass(/sync-unsynced/)
  })
})

// ── TodoPanel source status (main-page kebab menu) ──
// The TodoPanel's SECTION tab defaults to Focus, where the main task list isn't
// mounted. Show everything first to reveal the rows.

test.describe('TodoPanel source badge', () => {
  async function showAllTasks(page: import('@playwright/test').Page) {
    await page.goto('/')
    await waitForBoardList(page)
    // Both axes: the SECTION tab defaults to Focus (where `.todo-panel-item` rows
    // aren't mounted at all) and the PROJECT chip scopes by project.
    await showEverything(page)
  }

  async function openMenu(
    page: import('@playwright/test').Page,
    taskTitle: string,
  ) {
    const todoItem = page.locator('.todo-panel-item', { hasText: taskTitle })
    await expect(todoItem).toBeVisible({ timeout: 5000 })
    await todoItem.getByRole('button', { name: 'More actions' }).click()
    const menu = page.locator('.task-kebab-menu:visible')
    await expect(menu).toBeVisible()
    return menu
  }

  /** The source row, inside Move & transfer (TaskMenuRows.tsx). */
  async function openSourceRow(page: import('@playwright/test').Page, taskTitle: string) {
    return openTaskSourceRow(await openMenu(page, taskTitle))
  }

  /** A pending or broken sync's own first-level row: "<service> (unsynced)". */
  async function openSyncWarning(page: import('@playwright/test').Page, taskTitle: string) {
    const row = taskSyncWarning(await openMenu(page, taskTitle))
    await expect(row).toBeVisible()
    return row
  }

  test('synced plugin-a task shows normal badge', async ({ page }) => {
    await showAllTasks(page)

    const sourceRow = await openSourceRow(page, 'PluginA synced task')
    const badge = sourceRow.locator('.task-source-icon')
    await expect(badge).toBeVisible()
    await expect(sourceRow).not.toContainText('(unsynced)')
    await expect(taskSyncWarning(page.locator('.task-kebab-menu:visible'))).toHaveCount(0)
  })

  test('unsynced plugin-a task shows unsynced status', async ({ page }) => {
    await showAllTasks(page)

    const sourceRow = await openSyncWarning(page, 'PluginA unsynced task')
    const badge = sourceRow.locator('.task-source-icon')
    await expect(badge).toBeVisible()
    await expect(sourceRow).toContainText('(unsynced)')
  })

  test('unsynced plugin-a task menu identifies its integration', async ({ page }) => {
    await showAllTasks(page)

    const sourceRow = await openSyncWarning(page, 'PluginA unsynced task')
    await expect(sourceRow).toContainText(/plugin-a/i)
    await expect(sourceRow).toContainText('(unsynced)')
  })

  test('synced plugin-a task menu identifies its integration', async ({ page }) => {
    await showAllTasks(page)

    const sourceRow = await openSourceRow(page, 'PluginA synced task')
    await expect(sourceRow).toContainText(/plugin-a/i)
    await expect(sourceRow).not.toContainText('(unsynced)')
    await expect(taskSyncWarning(page.locator('.task-kebab-menu:visible'))).toHaveCount(0)
  })
})
