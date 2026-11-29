/**
 * E2E: the home board's entry points into the Filter bar (spec 5.10 to 5.12,
 * 6.8; checklist C51, C59, C62, C65, C67, C69, C70). Split from
 * filter-bar-board.spec.ts so each file stays under 500 lines.
 */
import { test, expect } from '@playwright/test'
import { openListProject } from './todo-panel-helpers'
import { draftComposer, openDraft } from './draft-helpers'
import { openHome } from './home-navigation-helpers'
import {
  chooseDisplayOption, closeFilterMenu, filterChip, filterMenu, filterRow, openFilterMenu, openFilterPage, openViewsPage, viewRow,
} from './filter-bar-helpers'
import { panelClip, SHOTS, QUICK_VIEWS_KEY, runStamp, boot, seed, cleanup, row, card, anyRow, tab, selectTab, filterProjects, type Seed } from './filter-bar-board-helpers'

test.setTimeout(150_000)


test.describe('board entry points', () => {
  test('a new user\'s board names every tier that holds pins, from the first pin on (C51)', async ({ page, baseURL }) => {
    // 2026-11-12, the user after a demo: "All it si in Pinned, there is no focus satellight".
    // Tier headings no longer wait for the user to pick a tier.
    const stamp = runStamp()
    const home = `Home ${stamp}`
    const garden = `Garden ${stamp}`
    const homeIds = await seed(page, home, [{ title: `home a ${stamp}`, pin: 'satellite' }, { title: `home b ${stamp}` }, { title: `home c ${stamp}` }])
    const gardenIds = await seed(page, garden, [{ title: `garden a ${stamp}`, pin: 'satellite' }, { title: `garden b ${stamp}` }])
    await boot(page, baseURL!)
    try {
      // The shared fixture board has pins of its own: narrow to this run's board.
      await filterProjects(page, [home, garden])
      await expect(card(page, homeIds[0])).toBeVisible()
      await expect(card(page, gardenIds[0])).toBeVisible()
      // One tier with pins: its heading shows on a board where no tier was ever picked.
      await expect(page.locator('.todo-pinned-sublabel', { hasText: 'Satellite' })).toBeVisible({ timeout: 15_000 })
      await page.screenshot({ path: `${SHOTS}/mia-pinned-tier-headings.png`, clip: await panelClip(page) })
      // A second tier with pins (a draft lands in Focus) names itself too.
      expect((await page.request.put(`/api/focus/tasks/${gardenIds[0]}/tier`, { data: { tier: 'focus' } })).ok()).toBe(true)
      await expect(page.locator(`.todo-focus-card[data-task-id="${gardenIds[0]}"]`)).toBeVisible({ timeout: 15_000 })
      await expect(page.locator('.todo-pinned-sublabel', { hasText: 'Focus' })).toBeVisible({ timeout: 15_000 })
      await expect(page.locator('.todo-pinned-sublabel', { hasText: 'Satellite' })).toBeVisible()
      // An empty built-in tier draws no heading of its own.
      expect((await page.request.put(`/api/focus/tasks/${homeIds[0]}/tier`, { data: { tier: 'focus' } })).ok()).toBe(true)
      await expect(page.locator('.todo-pinned-sublabel', { hasText: 'Satellite' })).toHaveCount(0, { timeout: 15_000 })
      await expect(page.locator('.todo-pinned-sublabel', { hasText: 'Focus' })).toBeVisible()
      // A custom tier with a pin names itself beside the built-in ones; emptied, its heading goes.
      // (The custom tier is made here and removed right after: an empty one still draws.)
      const shelfLabel = `Shelf ${stamp}`
      const shelf = await page.request.post('/api/focus/tiers', { data: { label: shelfLabel } })
      expect(shelf.ok()).toBe(true)
      const shelfId = ((await shelf.json()) as { tier: { id: string } }).tier.id
      try {
        expect((await page.request.post(`/api/focus/tasks/${homeIds[1]}`)).ok()).toBe(true)
        expect((await page.request.put(`/api/focus/tasks/${homeIds[1]}/tier`, { data: { tier: shelfId } })).ok()).toBe(true)
        await expect(page.locator('.todo-pinned-sublabel', { hasText: shelfLabel })).toBeVisible({ timeout: 15_000 })
        await expect(page.locator('.todo-pinned-sublabel', { hasText: 'Focus' })).toBeVisible()
        expect((await page.request.delete(`/api/focus/tasks/${homeIds[1]}`)).ok()).toBe(true)
      } finally {
        await page.request.delete(`/api/focus/tiers/${shelfId}`).catch(() => undefined)
      }
      await expect(page.locator('.todo-pinned-sublabel', { hasText: shelfLabel })).toHaveCount(0, { timeout: 15_000 })
      // A task stored under the retired `wait` tier (an older client) reads as Satellite: the
      // Satellite heading comes back and no Parked heading draws.
      expect((await page.request.post(`/api/focus/tasks/${homeIds[1]}`)).ok()).toBe(true)
      expect((await page.request.put(`/api/focus/tasks/${homeIds[1]}/tier`, { data: { tier: 'wait' } })).ok()).toBe(true)
      await expect(card(page, homeIds[1])).toBeVisible({ timeout: 15_000 })
      await expect(page.locator('.todo-pinned-sublabel', { hasText: 'Satellite' })).toBeVisible({ timeout: 15_000 })
      await expect(page.locator('.todo-pinned-sublabel', { hasText: 'Parked' })).toHaveCount(0)
      expect((await page.request.delete(`/api/focus/tasks/${homeIds[1]}`)).ok()).toBe(true)
      await expect(page.locator('.todo-pinned-sublabel', { hasText: 'Satellite' })).toHaveCount(0, { timeout: 15_000 })
      await selectTab(page, 'Pinned')
      await expect(page.locator('.todo-pinned-sublabel', { hasText: 'Focus' })).toBeVisible({ timeout: 15_000 })
    } finally {
      await cleanup(page, [...homeIds, ...gardenIds])
    }
  })

  test('focus-override reasons use the chip words and each Show widens one chip (C62)', async ({ page, baseURL }) => {
    const stamp = runStamp()
    const home = `Home ${stamp}`
    const garden = `Garden ${stamp}`
    // Seed first: a task completed under 3s ago still shows in its completion grace.
    const [done] = await seed(page, garden, [{ title: `g done ${stamp}`, phase: 'COMPLETE' }])
    const doneAt = Date.now()
    const [homeTask] = await seed(page, home, [{ title: `h open ${stamp}` }])
    // Wait the grace out (TodoPanel GRACE_MS is 3150ms from completed_at): a fast boot
    // (the built SPA) otherwise opens the list while the done row is still in grace.
    await page.waitForTimeout(Math.max(0, 3_600 - (Date.now() - doneAt)))
    // Status narrower than Open: no status sections, so Status is what hides a completed task (under
    // Open the Completed section draws it, and no line may say Status hides it: 2026-11-25).
    await boot(page, baseURL!, { 'walnut-todo-filters': filtersRecord({ projects: [garden], status: ['TODO', 'IN_PROGRESS'] }) })
    try {
      await expect(filterChip(page, 'project')).toContainText(garden)
      await expect(page.getByTitle('No task has this value now')).toHaveCount(0, { timeout: 20_000 })
      // Open a task the chips hide by its link (the search applies a Status the user picked, so it
      // cannot find it).
      await openHome(page, `${baseURL}/?task=${done}`, 90_000)
      const reasons = row(page, done).getByTestId('filter-override-reasons')
      await expect(reasons).toContainText('Hidden by Status: Not started, Working', { timeout: 20_000 })
      expect((await reasons.textContent()) ?? '').not.toMatch(/\u2260|phase| \u00B7 /)
      await reasons.getByRole('button', { name: 'Show tasks hidden by Status: Not started, Working' }).click()
      await expect(filterChip(page, 'status')).toContainText('Not started, Working, Completed')
      await expect(row(page, done).getByTestId('filter-override-reasons')).toHaveCount(0)

      // Search honors the Project chip the user added (5.7), so the Home task opens by its link.
      await openHome(page, `${baseURL}/?task=${homeTask}`, 90_000)
      const projectReason = row(page, homeTask).getByTestId('filter-override-reasons')
      await expect(projectReason).toContainText(`Hidden by Project: ${garden}`, { timeout: 20_000 })
      await projectReason.getByRole('button', { name: `Show tasks hidden by Project: ${garden}` }).click()
      await expect(filterChip(page, 'project')).toContainText(`${garden}, ${home}`)
    } finally {
      await cleanup(page, [done, homeTask])
    }
  })
})

test.describe('the "Hidden by" line says only what is true, quietly (2026-11-25)', () => {
  // The user underlined a search hit that read "Hidden by Status: Open  Show" in orange, ahead of
  // its own second line: a Waiting task the search found, clicked, while the search showed it.
  // Both panel designs: By project draws the line on a list row, By status (Flat) on a section card.
  for (const design of ['project', 'status'] as const) {
    test(`${design}: a search hit and a row its section holds carry no line; a row past a chip carries it at its title's edge`, async ({ page, baseURL }) => {
      const stamp = runStamp()
      const home = `Home ${stamp}`
      const garden = `Garden ${stamp}`
      const [waiting, asking] = await seed(page, garden, [
        { title: `w parked ${stamp}`, phase: 'WAITING' }, { title: `n asking ${stamp}`, phase: 'NEED_ACTION' },
      ])
      const [homeTask] = await seed(page, home, [{ title: `h open ${stamp}` }])
      await boot(page, baseURL!, { 'walnut-todo-panel-design': design })
      try {
        // 1. The search shows the Waiting task (it skips the Status default), so its clicked hit says nothing.
        await page.locator('.todo-search-input').fill(`w parked ${stamp}`)
        const hit = page.locator(`.todo-search-results .todo-panel-item[data-task-id="${waiting}"]`)
        await expect(hit).toBeVisible({ timeout: 15_000 })
        await hit.locator('.todo-item-title').first().click()
        await expect(hit).toHaveClass(/task-focused/, { timeout: 10_000 })
        await page.waitForTimeout(500)
        await expect(page.getByTestId('filter-override-reasons')).toHaveCount(0)
        // 2. Without the search the board holds it (its Waiting fold or section): no line either.
        await page.locator('.todo-search-clear').click()
        await expect(page.locator('.todo-search-results')).toHaveCount(0)
        await page.waitForTimeout(500)
        await expect(page.getByTestId('filter-override-reasons')).toHaveCount(0)
        // 3. A Project chip hides a task: opened by its link, its own row says why, in grey words
        //    with a link key, nowhere else.
        await filterProjects(page, [home])
        await openHome(page, `${baseURL}/?task=${asking}`, 90_000)
        const reasons = anyRow(page, asking).getByTestId('filter-override-reasons')
        await expect(reasons).toContainText(`Hidden by Project: ${home}`, { timeout: 20_000 })
        await expect(page.getByTestId('filter-override-reasons')).toHaveCount(1)
        await expect(reasons.locator('.badge')).toHaveCount(0)
        const show = reasons.getByRole('button', { name: `Show tasks hidden by Project: ${home}` })
        await expect(show).toHaveClass(/btn-link/)
        const edges = await anyRow(page, asking).first().evaluate((rowEl) => {
          const textLeft = (el: Element | null) => {
            if (!el) return NaN
            const r = document.createRange(); r.selectNodeContents(el)
            const rect = [...r.getClientRects()].find((q) => q.width > 0)
            return rect ? rect.left : NaN
          }
          return {
            title: textLeft(rowEl.querySelector('.todo-item-title, .status-card-title, .todo-pinned-title, .wn-title')),
            line: textLeft(rowEl.querySelector('[data-testid="filter-override-reasons"]')),
          }
        })
        expect(Math.abs(edges.line - edges.title), JSON.stringify(edges)).toBeLessThanOrEqual(1)
        await page.screenshot({ path: `${SHOTS}/hidden-by-line-${design}.png`, clip: await panelClip(page) })
        await show.click()
        await expect(filterChip(page, 'project')).toContainText(`${home}, ${garden}`)
        await expect(page.getByTestId('filter-override-reasons')).toHaveCount(0)
      } finally {
        await cleanup(page, [waiting, asking, homeTask])
      }
    })
  }

  // 2026-11-25 acceptance on the user's data: a Waiting task past a Project chip read "Hidden by
  // Status: Open, Hidden by Project" though the status sections draw Waiting tasks, and its first
  // Show left the row gone; a task of no tier, opened on the Focus tab, was drawn there with a
  // reason, and Show then dropped it.
  for (const design of ['project', 'status'] as const) {
    test(`${design}: a Waiting task past a chip names only that chip, and Show keeps it in view; a task of another tab gets no line`, async ({ page, baseURL }) => {
      const stamp = runStamp()
      const home = `Home ${stamp}`
      const garden = `Garden ${stamp}`
      const [parked, loose] = await seed(page, garden, [
        { title: `w parked ${stamp}`, phase: 'WAITING' }, { title: `g done ${stamp}`, phase: 'COMPLETE' },
      ])
      const [homeFocus] = await seed(page, home, [{ title: `h focus ${stamp}`, pin: 'focus' }])
      await boot(page, baseURL!, { 'walnut-todo-panel-design': design })
      try {
        // 1. The Pinned tab, no chip: a completed task of no tier, clicked in a search, is not this
        //    tab's: no "Hidden by" line (the search clears back to the Pinned tab).
        await selectTab(page, 'Pinned')
        await page.locator('.todo-search-input').fill(`g done ${stamp}`)
        const hit = page.locator(`.todo-search-results .todo-panel-item[data-task-id="${loose}"]`)
        await expect(hit).toBeVisible({ timeout: 15_000 })
        await hit.locator('.todo-item-title').first().click()
        await page.locator('.todo-search-clear').click()
        await expect(page.locator('.todo-search-results')).toHaveCount(0)
        await expect(tab(page, 'Pinned')).toHaveAttribute('aria-selected', 'true')
        await page.waitForTimeout(800)
        await expect(page.getByTestId('filter-override-reasons')).toHaveCount(0)
        // 2. All, Project chip: the Waiting task opened by its link says only the chip that hides it.
        await selectTab(page, 'All')
        await filterProjects(page, [home])
        await openHome(page, `${baseURL}/?task=${parked}`, 90_000)
        // A link opens no fold (a page-load restore keeps the person's folds): open Waiting by hand.
        if (design === 'status') {
          const waitingHead = page.getByTestId('status-section-waiting').locator('button[aria-expanded]').first()
          await expect(waitingHead).toBeVisible({ timeout: 20_000 })
          if ((await waitingHead.getAttribute('aria-expanded')) === 'false') await waitingHead.click()
        }
        const reasons = anyRow(page, parked).getByTestId('filter-override-reasons')
        await expect(reasons).toHaveText(`Hidden by Project: ${home}Show`, { timeout: 20_000 })
        // 3. Show lets it in, and the row stays drawn and on screen where the wider list puts it.
        await reasons.getByRole('button', { name: `Show tasks hidden by Project: ${home}` }).click()
        await expect(filterChip(page, 'project')).toContainText(`${home}, ${garden}`)
        await expect(anyRow(page, parked).first()).toBeInViewport({ timeout: 15_000 })
        // Its fold holds a match now: no "No tasks match these filters" over it.
        await expect(page.getByTestId('todo-filter-empty')).toHaveCount(0)
        await expect(page.getByTestId('filter-override-reasons')).toHaveCount(0)
      } finally {
        await cleanup(page, [parked, loose, homeFocus])
      }
    })
  }

  // 2026-11-29, the user on the Focus tab with a Project chip: "No tasks match these filters" stood
  // over a "Needs you (1)" row of the task he had open: "why does it say no tasks, and there is one
  // below?". Beside a row past the chips the state is one line that says why the row is there.
  for (const design of ['project', 'status'] as const) {
    test(`${design}: beside a row past the chips, the empty state is one line saying why the row is there`, async ({ page, baseURL }) => {
      const stamp = runStamp()
      const home = `Home ${stamp}`
      const garden = `Garden ${stamp}`
      const [asks] = await seed(page, garden, [{ title: `g asks ${stamp}`, phase: 'NEED_ACTION', pin: 'focus' }])
      const [plain] = await seed(page, home, [{ title: `h plain ${stamp}` }])
      await boot(page, baseURL!, { 'walnut-todo-panel-design': design })
      try {
        await selectTab(page, 'Pinned')
        await filterProjects(page, [home])
        // Nothing pinned in Home: the whole empty state, with its way out.
        const empty = page.getByTestId('todo-filter-empty')
        await expect(empty).toHaveAttribute('data-size', 'section', { timeout: 20_000 })
        await expect(empty).toContainText('No tasks match these filters')
        // The pinned Garden task, opened by its link, is drawn past the chip with its reason.
        await openHome(page, `${baseURL}/?task=${asks}`, 90_000)
        await expect(tab(page, 'Pinned')).toHaveAttribute('aria-selected', 'true')
        await expect(anyRow(page, asks).getByTestId('filter-override-reasons').first())
          .toHaveText(`Hidden by Project: ${home}Show`, { timeout: 20_000 })
        await expect(empty).toHaveAttribute('data-size', 'row')
        await expect(empty).toHaveAttribute('data-beside', 'opened')
        await expect(empty).toHaveText(/No tasks match these filters\s*The task you opened stays in view\.\s*Clear filters/)
        // No centred "nothing here" anywhere in the panel while the row is drawn.
        await expect(page.locator('.todo-panel .empty-state:not([data-size="row"])')).toHaveCount(0)
        await page.screenshot({ path: `${SHOTS}/empty-beside-row-${design}.png`, clip: await panelClip(page) })
        // Its way out still clears the chips.
        await empty.getByRole('button', { name: 'Clear filters' }).click()
        await expect(filterRow(page)).toHaveCount(0)
        await expect(page.getByTestId('todo-filter-empty')).toHaveCount(0)
      } finally {
        await cleanup(page, [asks, plain])
      }
    })
  }
})

/** A stored v1 filter record (4.8) with these overrides. */
function filtersRecord(over: Record<string, unknown>): string {
  return JSON.stringify({
    v: 1, status: ['TODO', 'IN_PROGRESS', 'NEED_ACTION'], projects: [], date: 'now', sources: [], priorities: [],
    tagsAny: [], sprints: [], time: { basis: 'updated', preset: null, customValue: 24, customUnit: 'hours' }, ...over,
  })
}

test.describe('shortcuts, menus and overlays', () => {
  test('the project heading filters to itself; F opens the Display menu in Search filters (C65)', async ({ page, baseURL }) => {
    const stamp = runStamp()
    const garden = `Garden ${stamp}`
    const ids = await seed(page, garden, [{ title: `g one ${stamp}` }])
    await boot(page, baseURL!)
    try {
      await selectTab(page, 'All')
      const header = page.locator('.todo-group-project-header').filter({ has: page.locator('.todo-group-project-name', { hasText: garden }) }).first()
      await expect(header).toBeVisible({ timeout: 20_000 })
      await header.click({ button: 'right' })
      await page.getByRole('menuitem', { name: 'Filter to this project' }).click()
      await expect(filterRow(page).locator('[data-chip-dim]')).toHaveCount(1)
      await expect(filterChip(page, 'project')).toContainText(garden)
      await expect(page.getByTestId('filter-badge')).toHaveText('1')

      // F with focus on the list (not in a text field) opens the Display menu in its search box.
      await page.locator('.todo-section-tabs').click({ position: { x: 2, y: 2 } })
      await page.keyboard.press('f')
      await expect(filterMenu(page)).toBeVisible()
      expect(await page.evaluate(() => document.activeElement?.getAttribute('aria-label'))).toBe('Search filters')
      await page.keyboard.type('f')
      await expect(page.getByRole('textbox', { name: 'Search filters' })).toHaveValue('f')
      await closeFilterMenu(page)
      // In the task search box F is just a letter.
      await page.locator('.todo-search-input').click()
      await page.keyboard.press('f')
      await expect(filterMenu(page)).toHaveCount(0)
      await expect(page.locator('.todo-search-input')).toHaveValue('f')
    } finally {
      await cleanup(page, ids)
    }
  })

  test('Escape and the closing click stop at the Display menu, on page one and on a page two (C69)', async ({ page, baseURL }) => {
    const stamp = runStamp()
    const garden = `Garden ${stamp}`
    const ids = await seed(page, garden, [{ title: `g one ${stamp}` }, { title: `g two ${stamp}` }])
    // A wide panel, so a row's title sits left of the right-aligned popovers.
    await boot(page, baseURL!, { 'open-walnut-todo-width': '55' })
    try {
      await filterProjects(page, [garden])
      await openListProject(page, garden)
      await row(page, ids[0]).locator('.task-kebab-btn').click()
      await page.locator('.task-kebab-menu').getByText('Select…').click()
      await expect(page.locator('.task-selection-bar')).toBeVisible()
      // One menu, three places to be in it: page one, a property's page, the View page.
      const opens = [() => openFilterMenu(page), () => openFilterPage(page, 'status'), () => openViewsPage(page)]
      for (const open of opens) {
        await open()
        await page.keyboard.press('Escape')
        await expect(filterMenu(page)).toHaveCount(0)
        await expect(page.locator('.task-selection-bar')).toBeVisible()
      }
      await page.locator('.task-selection-clear-btn').click({ timeout: 10_000 })
      await expect(page.locator('.task-selection-bar')).toHaveCount(0)

      // The press that closes a popover does not also open the task under it.
      // The Project chip's bookmark lands in the URL asynchronously: let it settle first.
      await expect(page).toHaveURL(/[?&]proj=/)
      const urlBefore = page.url()
      for (const open of opens) {
        await open()
        await row(page, ids[1]).locator('.todo-item-title').first().click({ position: { x: 4, y: 6 }, timeout: 10_000 })
        await expect(filterMenu(page)).toHaveCount(0)
        expect(page.url()).toBe(urlBefore)
        await expect(row(page, ids[1])).not.toHaveClass(/task-focused/)
      }
    } finally {
      await cleanup(page, ids)
    }
  })

  test('the panel root keeps container-type normal; the toolbar scope is inline-size (C67)', async ({ page, baseURL }) => {
    await boot(page, baseURL!)
    const types = await page.evaluate(() => ({
      panel: getComputedStyle(document.querySelector('.todo-panel')!).containerType,
      scope: getComputedStyle(document.querySelector('.fb-toolbar-scope')!).containerType,
    }))
    expect(types).toEqual({ panel: 'normal', scope: 'inline-size' })
    // Toolbar order: Search, New, Display, Hide panel (C2); Display is the one menu button,
    // with no Filter button beside it and no View options (C1).
    const order = await page.locator('.todo-panel-toolbar').evaluate((bar) =>
      [...bar.querySelectorAll('input.todo-search-input, button')].map((el) => el.getAttribute('aria-label') || el.className))
    const at = (label: string) => order.indexOf(label)
    expect(at('Filter')).toBe(-1)
    expect(order.filter((label) => label === 'Display')).toHaveLength(1)
    expect(at('Display')).toBeLessThan(at('Hide task panel'))
    await expect(page.locator('.todo-panel button[aria-label="View options"], .vd-panel, .vd-rail, [data-rail-section]')).toHaveCount(0)
  })

  test('with the tab bar off, a non-All view shows as View: <name> in the filter row (C70 wiring)', async ({ page, baseURL }) => {
    await boot(page, baseURL!, { [QUICK_VIEWS_KEY]: 'false' })
    await expect(filterRow(page)).toHaveCount(0)
    // A view pick on the View page closes the menu by itself.
    await chooseDisplayOption(page, 'pinned')
    await expect(filterMenu(page)).toHaveCount(0)
    const item = filterRow(page).locator('.fb-view-item')
    await expect(item).toContainText('Pinned')
    await expect(page.getByTestId('filter-badge')).toHaveCount(0)
    // The item opens the same menu, whose View row names the view.
    await item.click()
    await expect(filterMenu(page)).toBeVisible()
    await expect(viewRow(page).locator('.fb-prop-summary')).toHaveText('Pinned')
    await chooseDisplayOption(page, 'all')
    await expect(filterMenu(page)).toHaveCount(0)
    await expect(filterRow(page)).toHaveCount(0)
  })
})

test('a task created outside the chips stays with an Outside filters pill and a Show toast (C59)', async ({ page, baseURL }) => {
  const stamp = runStamp()
  const garden = `Garden ${stamp}`
  const ids = await seed(page, garden, [{ title: `g one ${stamp}` }])
  await boot(page, baseURL!)
  try {
    await filterProjects(page, [garden])
    const panel = await openDraft(page)
    await draftComposer(page).fill(`new outside ${stamp}`)
    // Save as task (no session); pinned or not, the board must keep it on screen.
    const created = page.waitForResponse((res) => res.request().method() === 'POST' && new URL(res.url()).pathname === '/api/tasks')
    await panel.locator('.draft-later-btn').click()
    const id = ((await (await created).json()) as { task: { id: string } }).task.id
    ids.push(id)
    const toast = page.locator('.notification-toast').filter({ hasText: `Saved to Inbox. Hidden by Project: ${garden}` })
    await expect(toast).toBeVisible({ timeout: 15_000 })
    const newRow = anyRow(page, id).first()
    await expect(newRow).toBeVisible()
    await expect(newRow.getByTestId('filter-outside-pill')).toHaveText('Outside filters')
    // F33: one message per create (this toast replaced "Task created"), and it lasts
    // long enough to reach Show (F07: it used to leave after about 3s).
    await expect(page.locator('.notification-toast').filter({ hasText: 'Task created' })).toHaveCount(0)
    await page.waitForTimeout(4500)
    await expect(toast).toBeVisible()
    await toast.getByRole('button', { name: 'Show' }).click()
    await expect(filterChip(page, 'project')).toContainText(`${garden}, Inbox`)
    await expect(newRow.getByTestId('filter-outside-pill')).toHaveCount(0)
  } finally {
    await cleanup(page, ids)
  }
})

test('in the Pinned view a task created outside the chips keeps its card and pill (F07)', async ({ page, baseURL }) => {
  const stamp = runStamp()
  const garden = `Garden ${stamp}`
  const ids = await seed(page, garden, [{ title: `g pin ${stamp}`, pin: 'satellite' }])
  await boot(page, baseURL!)
  try {
    await filterProjects(page, [garden])
    await selectTab(page, 'Pinned')
    const panel = await openDraft(page)
    await draftComposer(page).fill(`pinned outside ${stamp}`)
    const created = page.waitForResponse((res) => res.request().method() === 'POST' && new URL(res.url()).pathname === '/api/tasks')
    await panel.locator('.draft-later-btn').click()
    const id = ((await (await created).json()) as { task: { id: string } }).task.id
    ids.push(id)
    // A draft lands pinned: the Pinned view draws it with its pill, not only a toast.
    const newCard = card(page, id).first()
    await expect(newCard).toBeVisible({ timeout: 15_000 })
    await expect(newCard.getByTestId('filter-outside-pill')).toHaveText('Outside filters')
    // Not a hit: the count and the badge leave it out (4.6).
    await expect(page.getByTestId('filter-count')).toHaveText('1 task')
  } finally {
    await cleanup(page, ids)
  }
})
