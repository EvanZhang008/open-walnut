/**
 * /tasks: the Add task form.
 *
 * 2026-12-25, the UI audit. The form was the last dialog on an older shell: Escape did not close
 * it, it had no close key, and opened from a project it called a new task "Edit task". And the
 * words it asked for under the title (its "Note") were never saved: the page created the task
 * from the title, the project and the due date and dropped the rest. They are the task's
 * description now, sent in the create itself: one write, so they are saved or the form stays
 * open with them.
 *
 * What a person does here, each on the real page:
 *  - opens it, types, and leaves by Escape, by the close key or by a press beside it: what was
 *    typed is still there the next time; Cancel drops it;
 *  - adds a task with a description: the task has it, and the form comes back empty;
 *  - opens it from a project of the rail: it is still "Add task", with its Description;
 *  - a create the server refuses: the form stays with what was typed and says why, inside the
 *    dialog (the notice corner is dimmed under a dialog's scrim);
 *  - presses Add task again while the create is on its way: one task is added.
 *
 * Reached by real sidebar clicks (never page.goto). Every task this spec adds is in a project of
 * its own and deleted after.
 */
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { isolateUiPrefs } from './todo-panel-helpers'
import { openHome } from './home-navigation-helpers'

test.use({ viewport: { width: 1280, height: 840 }, deviceScaleFactor: 1 })
test.setTimeout(150_000)

const PROJECT = 'Add Task Form Spec'
const form = (page: Page) => page.locator('form.task-form-modal')
const title = (page: Page) => page.locator('#task-title')
const description = (page: Page) => page.locator('#task-description')

interface Row { id: string; title: string; project?: string; description?: string }
const tasksTitled = async (request: APIRequestContext, name: string): Promise<Row[]> =>
  ((await (await request.get('/api/tasks')).json()).tasks as Row[]).filter((t) => t.title === name)

async function openForm(page: Page): Promise<void> {
  await page.locator('.tp-newtask-btn').first().click()
  await expect(form(page)).toBeVisible()
}

test.beforeEach(async ({ page, baseURL }) => {
  await isolateUiPrefs(page)
  await openHome(page, baseURL!)
  await page.getByTestId('sidebar-core-app-tasks').click()
  await expect(page).toHaveURL(/\/tasks$/)
  await expect(page.locator('[data-testid="tasks-table"]')).toBeVisible({ timeout: 30_000 })
})

test.afterAll(async ({ request }) => {
  const rows = ((await (await request.get('/api/tasks')).json()).tasks as Row[]).filter((t) => t.project === PROJECT)
  for (const t of rows) await request.delete(`/api/tasks/${t.id}?force=true`)
})

test('the form is a dialog: leaving it keeps what was typed, Cancel drops it', async ({ page }) => {
  await openForm(page)
  await expect(form(page)).toHaveAttribute('role', 'dialog')
  await expect(form(page).locator('.app-modal-title')).toHaveText('Add task')
  await expect(title(page)).toBeFocused()
  await title(page).fill('kept while away')

  await page.keyboard.press('Escape')
  await expect(form(page)).toHaveCount(0)
  await openForm(page)
  await expect(title(page), 'Escape keeps the draft').toHaveValue('kept while away')

  await form(page).locator('.wn-dialog-close').click()
  await expect(form(page)).toHaveCount(0)
  await openForm(page)
  await expect(title(page), 'the close key keeps the draft').toHaveValue('kept while away')

  await page.mouse.click(30, 420)
  await expect(form(page)).toHaveCount(0)
  await openForm(page)
  await expect(title(page), 'a press beside it keeps the draft').toHaveValue('kept while away')

  // A press that starts in a field and ends beside the dialog is a selection, not a close.
  const box = (await title(page).boundingBox())!
  await page.mouse.move(box.x + 60, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(40, 420, { steps: 6 })
  await page.mouse.up()
  await expect(form(page)).toBeVisible()

  await form(page).getByRole('button', { name: 'Cancel' }).click()
  await expect(form(page)).toHaveCount(0)
  await openForm(page)
  await expect(title(page), 'Cancel drops the draft').toHaveValue('')
  await page.keyboard.press('Escape')
})

test('a new task takes its description, and the form opened from a project is still Add task', async ({ page, request }) => {
  const name = `Water the fern ${Date.now()}`
  await openForm(page)
  await title(page).fill(name)
  await page.locator('#task-project').fill(PROJECT)
  await description(page).fill('Half a cup, not on the leaves')
  await form(page).getByRole('button', { name: 'Add task' }).click()
  await expect(form(page)).toHaveCount(0)

  await expect.poll(async () => (await tasksTitled(request, name)).length, { timeout: 20_000 }).toBe(1)
  const id = (await tasksTitled(request, name))[0]!.id
  await expect.poll(async () => ((await (await request.get(`/api/tasks/${id}`)).json()).task as Row).description ?? '', { timeout: 20_000 })
    .toBe('Half a cup, not on the leaves')

  // Added: the next form starts empty.
  await openForm(page)
  await expect(title(page)).toHaveValue('')
  await expect(description(page)).toHaveValue('')
  await page.keyboard.press('Escape')
  await expect(form(page)).toHaveCount(0)

  // From the project: a new task there, not an edit, and it takes a description too.
  await page.locator('.tp-rail-item', { hasText: PROJECT }).first().click()
  await openForm(page)
  await expect(form(page).locator('.app-modal-title')).toHaveText('Add task')
  await expect(form(page).locator('button[type=submit]')).toHaveText('Add task')
  await expect(page.locator('#task-project')).toHaveValue(PROJECT)
  await expect(description(page)).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(form(page)).toHaveCount(0)
})

test('a create the server refuses is said inside the form, which keeps what was typed', async ({ page, request }) => {
  const name = `Refused create ${Date.now()}`
  await page.route('**/api/tasks', (route) => (route.request().method() === 'POST'
    ? route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'the disk is full' }) })
    : route.continue()))
  await openForm(page)
  await title(page).fill(name)
  await page.locator('#task-project').fill(PROJECT)
  await description(page).fill('Kept through the refusal')
  await title(page).press('Enter')
  await expect(form(page).locator('.wn-form-error')).toContainText('the disk is full')
  await expect(form(page), 'the form stays').toBeVisible()
  await expect(title(page), 'with its title').toHaveValue(name)
  await expect(description(page), 'and its description').toHaveValue('Kept through the refusal')
  expect(await tasksTitled(request, name), 'nothing was added').toHaveLength(0)
  await page.unroute('**/api/tasks')
  await form(page).getByRole('button', { name: 'Cancel' }).click()
  await expect(form(page)).toHaveCount(0)
})

test('a second press while the create is on its way adds one task', async ({ page, request }) => {
  const name = `Pressed twice ${Date.now()}`
  let posts = 0
  let release!: () => void
  const held = new Promise<void>((resolve) => { release = resolve })
  await page.route('**/api/tasks', async (route) => {
    if (route.request().method() !== 'POST') { await route.continue(); return }
    posts += 1
    await held
    await route.continue()
  })
  try {
    await openForm(page)
    await title(page).fill(name)
    await page.locator('#task-project').fill(PROJECT)
    await title(page).press('Enter')
    await expect.poll(() => posts, { message: 'the create is on its way' }).toBe(1)
    await title(page).press('Enter')
    await form(page).getByRole('button', { name: 'Add task' }).click()
  } finally {
    release()
  }
  await expect(form(page)).toHaveCount(0)
  expect(posts, 'one create went out').toBe(1)
  await expect.poll(async () => (await tasksTitled(request, name)).length, { timeout: 20_000 }).toBe(1)
  await page.unroute('**/api/tasks')
})
