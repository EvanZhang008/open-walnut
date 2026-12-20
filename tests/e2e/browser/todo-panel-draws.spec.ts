/**
 * What the task panel (TodoPanel) and the rows of its list draw for the clicks, keys and server
 * frames of a page as heavy as the user's (2026-12-20).
 *
 * Read at the source in a CPU profile of one Org node's open on this page: the task panel drew
 * there with nothing of its own to show. The click writes "recently opened" (OrgPage's select,
 * utils/recent-opened.ts recordTaskOpened), the panel read that list whether or not its Recent tab
 * was on screen, and each of its draws handed the list's drag container (dnd-kit's DndContext, a
 * memo) new children, so every project row drew with it: 469 draws for one click, none of them for
 * anything the panel showed.
 *
 * Read after that, by what started each draw (React's own record of who asked for it, and the
 * props, state and contexts that changed): the panel's useNavigate() read the router location, so
 * the URL's move ran its body once more (drawing nothing); the projects' handlers changed identity
 * with their deps (the Home filters on a task write, the folds on a task link), handing all 72 new
 * props; and each header's right-click menu read the whole task store, so a task write drew every
 * header.
 *
 * Counted (web/src/utils/render-count.ts): each run of TodoPanel's body (one that then draws
 * nothing counts too), and the list's rows: each project's group (SortableGroupItem) and header
 * (ProjectHeaderRow), and each task row (TaskRowBody). Each step's draws are read from before it
 * until the page is at rest again (click-draws-page.ts drawsDuring) and printed
 * (TODO-DRAWS <engine> <step> {json}).
 *
 * Judged:
 *  - an Org node opened again (its task already in Recent, the tab not on screen) draws neither
 *    the panel nor a row of it;
 *  - with every project folded, a frame from the server about one task (renamed on another
 *    device) draws the panel, which holds the task, and no project row: no project's own count or
 *    fold changed.
 * The other steps (keys in a chat, a task link in a chat, another node) are printed for their
 * numbers.
 */
import { test, expect } from '@playwright/test'
import { REAL_PANEL } from './draft-helpers'
import { serveProductionBundle } from './production-bundle'
import { drawsDuring, frameRead, idle, linkTaskRow, openHeavyHome, rest, type Counts } from './click-draws-page'

test.use({ viewport: { width: 1312, height: 790 } })
test.setTimeout(600_000)

const CLICK_MS = 20_000
const COUNTED = ['TodoPanel', 'SortableGroupItem', 'ProjectHeaderRow', 'TaskRowBody'] as const
const ofList = (d: Counts) => Object.fromEntries(COUNTED.map((k) => [k, d[k] ?? 0])) as Record<(typeof COUNTED)[number], number>
const ROWS = ['SortableGroupItem', 'ProjectHeaderRow', 'TaskRowBody'] as const
const rowDraws = (d: Counts) => ROWS.reduce((n, k) => n + (d[k] ?? 0), 0)

test('the task panel and its rows draw only for what changes them, at the user\'s page weight', async ({ page, browserName }) => {
  await serveProductionBundle(page)
  await openHeavyHome(page)

  const home = page.locator('.sidebar-home-group a[href="/"]')
  const org = page.locator('[data-testid="sidebar-org"]').first()
  const ceo = page.getByRole('option', { name: 'CEO' })
  // A VP's channel is listed under its project's name.
  const vp = page.getByRole('option', { name: 'Project 1', exact: true })
  const orgShown = page.locator('[data-testid="org-page"]')
  const homeShown = page.locator('.main-page-wrapper:not(.main-page-wrapper-hidden) .main-page-session-column .session-panel').first()
  const projects = page.locator('.todo-panel .todo-group-project-header')
  await expect(projects.first(), 'the task panel lists its projects').toBeVisible({ timeout: 30_000 })

  const steps: Record<string, Record<string, number>> = {}
  const read = async (k: string, act: () => Promise<void>) => {
    const draws = await drawsDuring(page, act)
    steps[k] = ofList(draws)
    console.log(`TODO-DRAWS ${browserName} ${k} ${JSON.stringify(steps[k])}`)
    return draws
  }

  // Each node opened once first: its task is in Recent, its code and data warm.
  await org.click({ timeout: CLICK_MS })
  await expect(orgShown).toBeVisible({ timeout: 30_000 })
  for (const node of [ceo, vp, ceo, vp]) { await node.click({ timeout: CLICK_MS }); await idle(page) }
  await rest(page)

  const opened = await read('org-node:vp>main', () => ceo.click({ timeout: CLICK_MS }))
  expect.soft(opened.TodoPanel ?? 0, `an Org node opened again: draws of the task panel (${JSON.stringify(opened)})`).toBe(0)
  expect.soft(rowDraws(opened), `an Org node opened again: draws of the task panel's rows (${JSON.stringify(opened)})`).toBe(0)
  await read('org-node:main>vp', () => vp.click({ timeout: CLICK_MS }))

  await home.click({ timeout: CLICK_MS })
  await expect(homeShown).toBeVisible({ timeout: 30_000 })
  await rest(page)

  // Keys in a chat on Home, as he types.
  const box = page.locator(REAL_PANEL).first().locator('.chat-input-textarea').first()
  await box.click({ timeout: CLICK_MS })
  await read('typing:20-keys', () => page.keyboard.type('weed the bean rows a', { delay: 60 }))
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.press('Delete')

  // A task of a folded project renamed on another device: the server's frame, as it comes.
  const project = String(linkTaskRow().project)
  // Every project folded (the zero below sums the draws of all of them): an unfolded one's rows
  // come anew with each draw of the panel, as they should.
  await expect(projects.filter({ has: page.getByText(project, { exact: true }) }), `${project}, the renamed task's project, has its header on the panel`).toHaveCount(1)
  const folded = await projects.evaluateAll((els) => els.length > 0 && els.every((el) => /expand/.test(el.getAttribute('title') ?? '')))
  const frame = await frameRead(page, 'task:updated', { task: linkTaskRow({ title: 'Water the bean bed twice', updated_at: new Date().toISOString() }) })
  steps['push:task-renamed'] = ofList(frame.draws)
  console.log(`TODO-DRAWS ${browserName} push:task-renamed ${JSON.stringify({ ...steps['push:task-renamed'], allProjectsFolded: folded })}`)
  expect.soft(frame.draws.TodoPanel ?? 0, `a task renamed on another device: the task panel drew for it (${JSON.stringify(frame.draws)})`).toBeGreaterThan(0)
  expect(folded, `every project of the panel, ${project} (the renamed task's) among them, is folded (what the next check reads)`).toBe(true)
  expect.soft((frame.draws.SortableGroupItem ?? 0) + (frame.draws.ProjectHeaderRow ?? 0), `a task of the folded ${project} renamed: draws of the project rows, none of which changed (${JSON.stringify(frame.draws)})`).toBe(0)


  // A task named in a chat, opened from it: the panel shows that task.
  const link = page.locator('.main-page-session-column a.task-link').last()
  await expect(link, 'a chat on Home holds a task link (click-draws-page.ts gives the first heavy chat one)').toHaveCount(1, { timeout: 10_000 })
  await link.scrollIntoViewIfNeeded()
  await read('task-link', () => link.click({ timeout: CLICK_MS }))
  await page.keyboard.press('Escape')
  await rest(page)

  console.log(`TODO-DRAWS-ALL ${browserName} ${JSON.stringify(steps)}`)
})
