import { test, expect, type Locator, type Page } from '@playwright/test';
import { isolateUiPrefs, openListProject, seedRecentOpened } from './todo-panel-helpers';
import { presetPanelDesign } from './status-section-helpers';
import { HOME_FOLDER, openChatOnLoad } from './draft-helpers';
import { activeView, chooseViewOption, closeViewMenu, homeToolbar, openHome, openViewMenu } from './home-navigation-helpers';
import { addFilter, chooseDisplayOption, closeFilterMenu, displayButton, filterChip, openViewsPage, removeFilterChip } from './filter-bar-helpers';
import { openKebabGroup } from './kebab-group-helpers';
import { locateFromHeader } from './session-kebab-helpers';
import { answerTaskList } from './task-list-stub';

const SHOTS = '/tmp/walnut-home-navigation';
test.use({ viewport: { width: 1280, height: 840 }, deviceScaleFactor: 1 });
test.describe.configure({ mode: 'default' });
test.setTimeout(120_000);

async function boot(page: Page, baseURL: string) {
  await isolateUiPrefs(page);
  // The grid checks place a task that needs you in its tier and project; By project
  // keeps it there (Flat, the default, draws it in the Needs you section).
  await presetPanelDesign(page, 'project');
  await openHome(page, baseURL);
}
/** Locate from the panel's header crosshair (a ⋮ menu row from 2026-11-09 to 2026-11-19). */
async function locateInPanel(_page: Page, panel: Locator) {
  await locateFromHeader(panel);
}

const navigation = (page: Page) => page.locator('#home-task-navigation');
/** A navigation region's heading; the status sections' headings share the class but not the role. */
const NAV_HEADING = '.navigation-heading:not(.status-section-heading)';
const heading = (page: Page, id: string) => navigation(page).locator(`[data-navigation-id="${id}"]`);
const railApp = (page: Page, id: string) => page.getByTestId(`sidebar-core-app-${id}`);

/** The air above a heading: its top to the bottom of the nearest row drawn above it, in px. */
const gapAboveIn = (page: Page, selector: string) => navigation(page).evaluate((nav, selector) => {
  const target = nav.querySelector(selector)!;
  const top = target.getBoundingClientRect().top;
  // A project's fold row (its waiting and completed rows, By project) is a row too.
  const above = [...nav.querySelectorAll('[data-task-id], .navigation-heading, .tier-project-label, .task-group-chip, .todo-show-more, .project-status-fold-row')]
    .filter(el => !target.contains(el) && el.getBoundingClientRect().height > 0 && el.getBoundingClientRect().bottom <= top + 0.5)
    .map(el => el.getBoundingClientRect().bottom);
  return Math.round(top - Math.max(...above));
}, selector);
/** Every tier list whose box reaches past its last row: air the grid does not own (a floor height
 *  taller than the rows drew 1px under a one-row tier, 2026-12-20). Empty when every list ends on
 *  its last row. */
const tierBoxesPastTheirRows = (page: Page) => navigation(page).evaluate(nav => [...nav.querySelectorAll('.todo-pinned-list')]
  .map(list => {
    const rows = [...list.children].filter(row => row.getBoundingClientRect().height > 0);
    if (!rows.length) return null;
    const past = list.getBoundingClientRect().bottom - Math.max(...rows.map(row => row.getBoundingClientRect().bottom));
    return past > 0.01 ? `${list.closest('[data-navigation-id], .todo-pinned-subgroup')?.querySelector('[data-navigation-id]')?.getAttribute('data-navigation-id') ?? '?'}: ${past}px` : null;
  })
  .filter((entry): entry is string => entry !== null));
/** The home session columns' sessions, left to right. */
// On screen, left to right: a column keeps its place in the document when it changes sides (sessionColumns.ts columnDomOrder).
const sessionColumnOrder = (page: Page) => page.locator('.main-page-session-column').evaluateAll(cols =>
  cols.sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left).map(col => col.querySelector('[data-session-id]')?.getAttribute('data-session-id') ?? null));
const overflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth > innerWidth);
const right = async (page: Page, selector: string) => page.locator(selector).first().evaluate(el => el.getBoundingClientRect().left);
// Pinned cards these tests make leave the shared Focus tier when the test ends: left there, they push
// later specs' drag targets below the window (project-collapse-menu's drags failed that way).
const unpinAfter: string[] = [];
test.afterEach(async ({ request }) => {
  for (const id of unpinAfter.splice(0)) {
    await request.delete(`/api/focus/tasks/${id}`).catch(() => {});
    await request.delete(`/api/tasks/${id}?force=true`).catch(() => {});
  }
});

test('rail, toolbar, menu-only filters, trailing chevrons and responsive layouts', async ({ page, baseURL }) => {
  const errors: string[] = [];
  // WebKit reports fetches cancelled by a reload as page errors; those are the browser's, not the app's.
  page.on('pageerror', error => { if (!/due to access control checks|Load failed/.test(error.message)) errors.push(error.message); });
  const tag = `${test.info().project.name}-${test.info().repeatEachIndex}-${Date.now()}`;
  const created = await page.request.post('/api/tasks', { data: { title: `Navigation needs action ${tag}`, project: `Navigation layout ${tag}`, source: 'local' } });
  expect(created.ok()).toBe(true);
  const taskId = (await created.json()).task.id;
  expect((await page.request.patch(`/api/tasks/${taskId}`, { data: { phase: 'NEED_ACTION' } })).ok()).toBe(true);
  // New tasks are pinned by default; this one belongs to the Projects list.
  expect((await page.request.delete(`/api/focus/tasks/${taskId}`)).ok()).toBe(true);
  // A folder in the same project, for the folder row's place on the grid (a folder needs two tasks).
  const memberIds: string[] = [];
  for (const n of [1, 2]) {
    const member = await page.request.post('/api/tasks', { data: { title: `Navigation folder member ${n} ${tag}`, project: `Navigation layout ${tag}`, source: 'local' } });
    const memberId = (await member.json()).task.id;
    expect((await page.request.delete(`/api/focus/tasks/${memberId}`)).ok()).toBe(true);
    memberIds.push(memberId);
  }
  expect((await page.request.post('/api/tasks/groups', { data: { task_ids: memberIds, label: `Navigation folder ${tag}` } })).ok()).toBe(true);
  // An empty tier is hidden, so give Focus a card of its own for the Pinned checks below.
  const pinned = await page.request.post('/api/tasks', { data: { title: `Navigation focus pin ${tag}`, project: `Navigation layout ${tag}`, source: 'local' } });
  const pinnedId = (await pinned.json()).task.id;
  unpinAfter.push(pinnedId);
  expect((await page.request.post(`/api/focus/tasks/${pinnedId}`)).ok()).toBe(true);
  expect((await page.request.put(`/api/focus/tasks/${pinnedId}/tier`, { data: { tier: 'focus' } })).ok()).toBe(true);
  await boot(page, baseURL!);

  // The rail is always there, with no top bar above the page.
  await expect(page.locator('#primary-sidebar')).toBeVisible();
  await expect(page.locator('.app-topbar')).toHaveCount(0);
  await expect(page.locator('.todo-section-tabs, .task-view-row')).toHaveCount(0);
  await expect(page.getByTestId('tier-view-bar')).toHaveCount(0);
  // What the toolbar shows: its More (the header rule's ⋮, components/common/HeaderFit.tsx) is in the
  // row but shown only once a button no longer fits, which it does at this width.
  expect(await homeToolbar(page).evaluate(bar => [...bar.children].filter(child => child.getClientRects().length > 0).map(child => child.className.split(' ')[0])))
    .toEqual(['todo-search-bar', 'new-launcher-btn', 'dm-display-btn', 'todo-panel-board', 'todo-panel-hide']);
  await expect(homeToolbar(page).locator(':scope > [data-fit-more]')).toBeHidden();
  // One menu button shown, Display, named by its aria-label (it holds the filters too); the
  // hidden More above is a menu button as well, so only the rendered ones count.
  expect(await homeToolbar(page).locator(':scope > [aria-haspopup]').evaluateAll(els => els.filter(el => el.getClientRects().length > 0).map(el => el.getAttribute('aria-label')))).toEqual(['Display']);
  await expect(homeToolbar(page).locator('.todo-search-input')).toBeVisible();
  // One base colour: the task column is the page background, not the grey secondary band.
  expect(await page.locator('.main-page-todo').evaluate(el => getComputedStyle(el).backgroundColor)).toBe('rgb(255, 255, 255)');
  // The rail header and the task toolbar share one top line; the create button keeps its
  // name, and the search its readable width (its label folds first: toolbar-fit.spec.ts).
  const bottomOf = (selector: string) => page.locator(selector).first().evaluate(el => Math.round(el.getBoundingClientRect().bottom));
  expect(await bottomOf('.sidebar-header')).toBe(await bottomOf('#home-task-navigation .todo-panel-toolbar'));
  await expect(homeToolbar(page).locator('.new-launcher-btn')).toHaveAttribute('aria-label', 'New task');
  // The field's input holds only its words now (its mic and clear sit after it, SearchField); an
  // input of 112 px used to hold 84 px of words and 28 px of room for the mic over it.
  expect((await homeToolbar(page).locator('.todo-search-input').boundingBox())!.width).toBeGreaterThanOrEqual(112 - 28);
  // One quiet toolbar, no accent colour: New task is a bare word like Display, no frame
  // (2026-10-03: "keep the button, drop the box around it"), and the Display icon is the
  // same grey glyph as the hide button.
  const look = (selector: string) => homeToolbar(page).locator(selector).first().evaluate(el => {
    const s = getComputedStyle(el);
    return { background: s.backgroundColor, border: s.borderTopColor, color: s.color };
  });
  const [createLook, displayLook, hideLook] = await Promise.all(
    ['.new-launcher-btn', '.dm-display-btn', '.todo-panel-hide'].map(look));
  expect(createLook.background).toBe('rgba(0, 0, 0, 0)');
  expect(createLook.border).toBe('rgba(0, 0, 0, 0)');
  expect(createLook.color).toBe(displayLook.color);
  // Display and the hide button are the family's quiet keys: one background, the secondary
  // grey, and never the accent at rest.
  expect(displayLook.background).toBe(hideLook.background);
  expect(displayLook.color).not.toBe('rgb(0, 122, 255)');

  // Default list is everything; the tiers are headings of one page (the empty ones are
  // covered by their own test below).
  expect(await activeView(page)).toBe('all');
  await expect(heading(page, 'focus')).toBeAttached();

  // No Panels section: the list opens on Pinned, and Notes / Calendar are reached from the rail.
  for (const id of ['panels', 'notes', 'calendar']) await expect(heading(page, id)).toHaveCount(0);
  // The status sections' headings (Watching, Waiting, Completed) share the
  // heading style but are not navigation regions; NAV_HEADING leaves them out.
  expect(await navigation(page).locator(NAV_HEADING).first().getAttribute('data-navigation-id')).toBe('pinned');

  // Chevrons trail the name, on section headings and on project headers.
  expect(await right(page, '#home-task-navigation [data-navigation-id="pinned"] .navigation-chevron'))
    .toBeGreaterThan(await right(page, '#home-task-navigation [data-navigation-id="pinned"] .navigation-label'));
  const project = navigation(page).locator('.todo-group-project-header').filter({ hasText: `Navigation layout ${tag}` });
  await project.scrollIntoViewIfNeeded();
  const nameX = await project.locator('.todo-group-name-btn').evaluate(el => el.getBoundingClientRect().left);
  expect(await project.locator('.collapse-chevron').evaluate(el => el.getBoundingClientRect().left)).toBeGreaterThan(nameX);
  const row = navigation(page).locator(`[data-task-id="${taskId}"]`).first();
  if (!(await row.isVisible())) await project.locator('.todo-group-name-btn').click();
  await expect(row).toBeVisible();
  expect(await row.locator('.todo-row-pill').evaluate(el => getComputedStyle(el).backgroundColor)).toBe('rgba(0, 0, 0, 0)');
  // One grid: heading text, group icons and the status dots share the column 12px in
  // from the panel edge (where the search field starts), circles sit at 22px with or
  // without a dot, titles at 46px.
  const leftOf = (locator: ReturnType<Page['locator']>) => locator.evaluate(el => el.getBoundingClientRect().left);
  const circleX = await leftOf(row.locator('.task-phase-icon-btn'));
  const panelX = await leftOf(navigation(page));
  const textColumn = await heading(page, 'pinned').locator('.navigation-label').evaluate(el => {
    const range = document.createRange();
    range.selectNodeContents(el);
    return range.getClientRects()[0].left;
  });
  expect(Math.round(textColumn - panelX)).toBe(12);
  expect(Math.round(await leftOf(project.locator('.todo-group-name-btn')) - panelX)).toBe(12);
  expect(Math.round(await leftOf(homeToolbar(page).locator('.todo-search-bar')) - panelX)).toBe(12);
  expect(Math.round(circleX - panelX)).toBe(22);
  // A tier heading is the status sections' divider row (2026-10-31): its name on that
  // column, no icon, then its count and a rule. A project is its name alone (no folder icon),
  // with air above it. A folder sits one step in, its icon on the circle column. Section
  // headings (Pinned, Projects) stay plain text.
  const textStart = (locator: ReturnType<Page['locator']>) => locator.evaluate(el => {
    const range = document.createRange();
    range.selectNodeContents(el);
    return range.getClientRects()[0].left;
  });
  await expect(heading(page, 'pinned').locator('.navigation-icon')).toHaveCount(0);
  const focusHeading = heading(page, 'focus');
  await expect(focusHeading.locator('.navigation-icon')).toHaveCount(0);
  await expect(focusHeading).toHaveClass(/navigation-heading-divider/);
  expect(Math.round(await textStart(focusHeading.locator('.navigation-label')) - panelX)).toBe(12);
  await expect(project.locator('.todo-group-project-icon')).toBeHidden();
  expect(Math.round(await textStart(project.locator('.todo-group-project-name')) - panelX)).toBe(12);
  expect(await project.evaluate(el => getComputedStyle(el).marginTop)).toBe('12px');
  const folder = navigation(page).locator('.todo-group-project .task-group-chip').filter({ hasText: `Navigation folder ${tag}` });
  await expect(folder).toBeVisible();
  expect(Math.round(await leftOf(folder.locator('.task-group-chip-icon')) - panelX)).toBe(22);
  expect(Math.round(await textStart(folder.locator('.task-group-chip-label')) - panelX)).toBe(42);
  const textLeft = await row.locator('.todo-item-title').evaluate(el => {
    const range = document.createRange();
    range.selectNodeContents(el);
    return range.getClientRects()[0].left;
  });
  expect(Math.round(textLeft - panelX)).toBe(46);
  // Status dots sit on that text column, left of the circle: filled while the output is
  // unread, hollow once it is read but the task still needs you. The circle keeps its
  // session colour either way, and the dot never moves it.
  const dotBox = (dot: ReturnType<Page['locator']>) => dot.evaluate(el => {
    const box = el.getBoundingClientRect();
    const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
    return { left: box.left, right: box.right, painted: hit === el };
  });
  const unreadDot = row.locator('.task-unread-dot:not(.task-attention-dot)');
  if (await unreadDot.count()) {
    const dot = await dotBox(unreadDot);
    expect(Math.round(dot.left - textColumn)).toBe(0);
    expect(dot.right).toBeLessThanOrEqual(circleX - 3);
    expect((await page.request.patch(`/api/tasks/${taskId}`, { data: { unread: false } })).ok()).toBe(true);
  }
  await expect(row.locator('.task-attention-dot')).toBeVisible();
  await expect(unreadDot).toHaveCount(0);
  const ring = await dotBox(row.locator('.task-attention-dot'));
  expect(Math.round(ring.left - textColumn)).toBe(0);
  expect(ring.right).toBeLessThanOrEqual(circleX - 3);
  expect(ring.painted).toBe(true);
  expect(Math.round(await leftOf(row.locator('.task-phase-icon-btn')) - panelX)).toBe(22);
  await expect(row.locator('.task-phase-icon-btn')).toHaveClass(/task-circle-todo/);
  expect(await row.locator('.task-phase-icon-btn').evaluate(el => getComputedStyle(el).color)).not.toBe('rgb(255, 59, 48)');
  await project.locator('.collapse-chevron').click();
  await expect(row).toBeHidden();
  await project.locator('.todo-group-name-btn').click();
  await expect(row).toBeVisible();

  // Display holds the filters, the views and the layout in one menu. It opens under its
  // button, right edges aligned (useMenuPlacement), unless its left edge would leave the
  // task panel (F11: it then starts at the panel's left edge, never over the rail). It is
  // capped at 520px (or the room below), and here its body fits without scrolling.
  await openViewMenu(page);
  const menuBox = (await page.locator('.fb-menu').boundingBox())!;
  const displayBox = (await displayButton(page).boundingBox())!;
  const panelLeftX = Math.max(8, await leftOf(page.locator('.todo-panel').first()));
  const alignedRight = Math.max(displayBox.x + displayBox.width, panelLeftX + menuBox.width);
  expect(Math.abs(menuBox.x + menuBox.width - alignedRight)).toBeLessThanOrEqual(1);
  expect(menuBox.x).toBeGreaterThanOrEqual(panelLeftX - 1);
  expect(menuBox.y).toBeGreaterThan(displayBox.y);
  expect(menuBox.height).toBeLessThanOrEqual(520.5);
  expect(await page.locator('.fb-menu .fb-menu-body').evaluate(el => el.scrollHeight <= el.clientHeight + 1)).toBe(true);
  await closeViewMenu(page);
  // A date condition is a chip in the filter row with a count badge on Display, which
  // carries no dot.
  await addFilter(page, 'date', 'Any date');
  await expect(filterChip(page, 'date')).toBeVisible();
  await expect(page.getByTestId('filter-badge')).toHaveText('1');
  await expect(displayButton(page)).toHaveClass(/is-active/);
  await expect(displayButton(page).locator('.vd-dot')).toHaveCount(0);
  await closeFilterMenu(page);
  await removeFilterChip(page, 'date');
  await expect(filterChip(page, 'date')).toHaveCount(0);
  await chooseViewOption(page, 'satellite');
  await expect(page.getByTestId('tier-view-bar')).toContainText('Satellite');
  await expect(heading(page, 'focus')).toHaveCount(0);
  await chooseDisplayOption(page, 'group', 'none');
  await closeViewMenu(page);
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('walnut-todo-tier-view-modes') ?? '{}').satellite)).toBe('custom');
  await chooseViewOption(page, 'quick-views');
  await expect(page.locator('.todo-section-tabs')).toBeVisible();
  await chooseViewOption(page, 'quick-views');
  await expect(page.locator('.todo-section-tabs')).toHaveCount(0);
  await page.reload();
  await expect(page.getByTestId('tier-view-bar')).toContainText('Satellite', { timeout: 30_000 });
  await chooseViewOption(page, 'all');
  await expect(heading(page, 'focus')).toBeAttached();

  // The task-panel toggle sits under Home in the rail, stays put, and brings you home.
  const toggle = page.locator('.sidebar-home-group .app-task-panel-toggle');
  // A hide is honoured while something else is on Home (Home never draws nothing,
  // home-panel-flags.ts), so the scratchpad keeps it company until the round trip ends.
  const scratchpad = page.getByTestId('sidebar-toggle-scratchpad');
  await scratchpad.click();
  await expect(page.getByTestId('home-companion-scratchpad')).toBeVisible();
  const before = await toggle.boundingBox();
  await toggle.click();
  await expect(navigation(page)).toHaveAttribute('inert', '');
  expect(await toggle.boundingBox()).toEqual(before);
  await toggle.click();
  await expect(navigation(page)).not.toHaveAttribute('inert', '');
  const group = page.locator('.sidebar-home-group');
  // The page you are on (Home, aria-current) and a pane open beside it (the task panel,
  // aria-pressed) are the Nav item's two states and never look the same (pick-and-nav.css);
  // a toggle whose pane is shut is a plain grey icon. The pointer leaves the rail first, since
  // hover tints every link, and the poll waits out the colour transition.
  const railLook = (locator: ReturnType<Page['locator']>) => locator.evaluate(el => {
    const style = getComputedStyle(el);
    return `${style.color} / ${style.backgroundColor}`;
  });
  const agenda = page.getByTestId('sidebar-toggle-calendar');
  await page.mouse.move(900, 500);
  const home = group.locator('> .sidebar-link');
  await expect(home).toHaveAttribute('aria-current', 'page');
  const pageLook = await railLook(home);
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(() => railLook(toggle)).not.toBe(pageLook);
  await expect(agenda).toHaveAttribute('aria-pressed', 'false');
  expect(await railLook(agenda)).not.toBe(pageLook);
  expect(await railLook(agenda)).not.toBe(await railLook(toggle));
  await toggle.click();
  await page.mouse.move(900, 500);
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await expect.poll(async () => await railLook(toggle) === await railLook(agenda)).toBe(true);
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  expect(await group.evaluate(el => getComputedStyle(el).borderTopWidth)).toBe('1px');
  // Collapsed, the side bars are boxed on their own too, apart from Home's box.
  expect(await page.locator('.sidebar-side-bar-group').evaluate(el => getComputedStyle(el).borderTopWidth)).toBe('1px');
  await expect(group.getByTestId('sidebar-toggle-calendar')).toHaveCount(0);
  await page.locator('.sidebar-collapse-btn').click();
  await expect(page.locator('.sidebar.collapsed')).toHaveCount(0);
  expect(await page.locator('.sidebar-home-panels').evaluate(el => getComputedStyle(el).borderLeftWidth)).toBe('1px');
  await expect(page.locator('.sidebar-home-panels .sidebar-link').first()).toContainText('Task panel');
  await page.screenshot({ path: `${SHOTS}/${test.info().project.name}-rail-expanded.png`, clip: { x: 0, y: 0, width: 520, height: 480 } });
  await page.locator('.sidebar-collapse-btn').click();
  await toggle.click();
  await expect(navigation(page)).toHaveAttribute('inert', '');
  await railApp(page, 'settings').click();
  await expect(page).toHaveURL(/\/settings/);
  await toggle.click();
  await expect(page).toHaveURL(/\/$/);
  await expect(navigation(page)).not.toHaveAttribute('inert', '');
  await scratchpad.click();
  await expect(page.getByTestId('home-companion-scratchpad')).toBeHidden();

  // The day agenda opens from the rail's Home group and fits every width.
  for (const width of [1280, 820]) {
    await page.setViewportSize({ width, height: 840 });
    expect(await overflow(page)).toBe(false);
    await page.getByTestId('sidebar-toggle-calendar').click();
    await expect(page.locator('[data-testid="cal-side-panel"]')).toBeVisible();
    const box = await page.locator('.home-companion').boundingBox();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(width + 1);
    // It opens right of the task panel, as the first of the columns beside it; a
    // wide window moves the rest over, a narrow one overlays it from the same edge.
    // One read of both boxes, polled: the task panel animates its width after the rail toggle above.
    await expect.poll(() => page.evaluate(() => {
      const todo = document.querySelector('.main-page-todo')!.getBoundingClientRect();
      return Math.round(document.querySelector('.home-companion')!.getBoundingClientRect().x - todo.right);
    }), `the agenda starts at the task panel's right edge at ${width}px`).toBe(0);
    if (width >= 1280) {
      const right = await page.locator('.main-page-right').boundingBox();
      expect(right!.x, 'the conversation and sessions sit right of the agenda').toBeGreaterThanOrEqual(box!.x + box!.width - 1);
    }
    await page.screenshot({ path: `${SHOTS}/${test.info().project.name}-agenda-right-of-tasks-${width}.png`, clip: { x: 0, y: 0, width: Math.min(width, 1280), height: 840 } });
    await page.locator('.home-companion').locator('[title="Close calendar panel"]').click();
    await expect(page.locator('[data-testid="cal-side-panel"]')).toBeHidden();
  }
  // With the task panel hidden, the agenda takes its place beside the rail.
  for (const width of [1280, 820]) {
    await page.setViewportSize({ width, height: 840 });
    // Hidden while nothing else is on Home, it stays until the agenda opens beside it.
    await toggle.click();
    await page.getByTestId('sidebar-toggle-calendar').click();
    await expect(page.locator('[data-testid="cal-side-panel"]')).toBeVisible();
    await expect(navigation(page)).toHaveAttribute('inert', '');
    const mainX = (await page.locator('.main-page').boundingBox())!.x;
    await expect.poll(async () => Math.round((await page.locator('.home-companion').boundingBox())!.x - mainX), `no task panel at ${width}px`).toBe(0);
    // Closing the last panel beside it draws the task panel again, and the flag stays hidden
    // (home-panel-flags.ts TASK_PANEL_ASKS): only the person turns it back on.
    await page.locator('.home-companion').locator('[title="Close calendar panel"]').click();
    await expect(navigation(page)).not.toHaveAttribute('inert', '');
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  }
  await page.setViewportSize({ width: 390, height: 840 });
  expect(await overflow(page)).toBe(false);
  await page.setViewportSize({ width: 1280, height: 840 });
  await page.keyboard.press('ControlOrMeta+k');
  await expect(navigation(page).locator('.todo-search-input')).toBeFocused();
  await navigation(page).locator('.todo-search-input').fill('no-match-navigation-4821');
  await expect(navigation(page)).toContainText(/No tasks match|No open tasks match/, { timeout: 20_000 });
  await page.keyboard.press('Escape');
  await expect(navigation(page).locator('.todo-search-input')).toHaveValue('');
  await expect(navigation(page).locator('.todo-search-input')).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/${test.info().project.name}-navigation.png` });
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.screenshot({ path: `${SHOTS}/${test.info().project.name}-navigation-dark.png` });
  expect(errors).toEqual([]);
});

test('empty tiers stay hidden, heading menus organize and fold, and the panel hides from its own toolbar', async ({ page, baseURL }) => {
  const errors: string[] = [];
  page.on('pageerror', error => { if (!/due to access control checks|Load failed/.test(error.message)) errors.push(error.message); });
  await isolateUiPrefs(page);
  // A known, tiny board: only Focus holds pins, so the other three tiers are empty. The
  // session-open card reuses the fixture's task/session pair.
  await page.addInitScript(() => sessionStorage.setItem('open-walnut-home-session-columns', JSON.stringify([{ id: 'pw-store-sync-session', locked: false }])));
  // Fold records from earlier builds: one marked every project opened. Both are retired,
  // so the list still starts folded.
  await page.addInitScript(() => {
    localStorage.setItem('walnut-todo-list-open-projs', JSON.stringify(['Orchard', 'Meadowlark']));
    localStorage.setItem('walnut-todo-list-collapsed-projs', '[]');
  });
  const ago = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
  const task = (id: string, title: string, project: string, extra: Record<string, unknown> = {}) => ({
    id, title, project, status: 'todo', phase: 'TODO', priority: 'none', source: 'local',
    created_at: ago(5), updated_at: ago(5), description: '', summary: '', note: '', subtasks: [], ...extra,
  });
  let pinning = true;
  const board = () => [
    task('pw-task-store-sync', 'Card with an open session', 'Orchard', { unread: true, session_ids: ['pw-store-sync-session'], ...(pinning ? { pinned: true, focus_tier: 'focus' } : {}) }),
    task('nav-empty-pin', 'Pinned focus card', 'Orchard', pinning ? { pinned: true, focus_tier: 'focus' } : {}),
    // A second project in Focus, so the tier draws its project labels.
    task('nav-pin-other', 'Pinned card elsewhere', 'Meadowlark', pinning ? { pinned: true, focus_tier: 'focus' } : {}),
    task('nav-list-alpha', 'List alpha', 'Orchard', { created_at: ago(3), updated_at: ago(1) }),
    task('nav-list-bravo', 'List bravo', 'Meadowlark', { priority: 'immediate', created_at: ago(2), updated_at: ago(3) }),
    task('nav-list-charlie', 'List charlie', 'Meadowlark', { created_at: ago(1), updated_at: ago(2) }),
  ];
  await answerTaskList(page, () => board());
  await page.route('**/api/focus/tasks', async route => {
    if (route.request().method() !== 'GET') return route.continue();
    const pins = pinning ? ['pw-task-store-sync', 'nav-empty-pin', 'nav-pin-other'] : [];
    await route.fulfill({ json: { pinned_tasks: pins, focus_tasks: pins, satellite_tasks: [], wait_tasks: [], custom_tier_tasks: {} } });
  });
  // One custom tier while pinning, none after: other specs leave custom tiers on the shared fixture.
  await page.route('**/api/focus/tiers', async route => {
    if (route.request().method() !== 'GET') return route.continue();
    await route.fulfill({ json: { tiers: pinning ? [{ id: 'nav-custom-someday', label: 'Someday' }] : [] } });
  });
  await openHome(page, baseURL!);
  await expect(navigation(page).locator('[data-task-id="nav-empty-pin"]')).toBeVisible({ timeout: 30_000 });

  // Only the built-in tier holding cards is drawn. A custom tier draws even when empty:
  // the user made it on purpose and needs its add row for the first card.
  await expect(heading(page, 'focus')).toBeVisible();
  for (const tier of ['satellite', 'wait']) await expect(heading(page, tier)).toHaveCount(0);
  await expect(heading(page, 'nav-custom-someday')).toBeVisible();

  // The unread dot sits on the heading text column, left of the circle, so it never meets
  // the chevron an open session draws on the card's right edge, and it stays put on hover.
  const sessionCard = navigation(page).locator('.todo-pinned-card-session-open[data-task-id="pw-task-store-sync"]');
  await expect(sessionCard).toBeVisible({ timeout: 20_000 });
  const panelLeft = await navigation(page).evaluate(el => el.getBoundingClientRect().left);
  const gutterDot = () => sessionCard.evaluate(card => {
    const dot = card.querySelector(':scope > .task-unread-dot')!;
    const box = dot.getBoundingClientRect();
    const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
    return { left: box.left, right: box.right, circle: card.querySelector('.task-phase-icon-btn')!.getBoundingClientRect().left, painted: hit === dot, opacity: getComputedStyle(dot).opacity };
  });
  await page.mouse.move(0, 0);
  const atRest = await gutterDot();
  const textColumn = await heading(page, 'pinned').locator('.navigation-label').evaluate(el => {
    const range = document.createRange();
    range.selectNodeContents(el);
    return range.getClientRects()[0].left;
  });
  expect(Math.round(atRest.left - textColumn)).toBe(0);
  expect(Math.round(atRest.circle - panelLeft)).toBe(22);
  expect(atRest.right).toBeLessThanOrEqual(atRest.circle - 3);
  expect(atRest.painted).toBe(true);
  await sessionCard.hover();
  await expect.poll(async () => (await gutterDot()).opacity).toBe('1');

  // One look per level, wherever it appears: sections (Pinned, Projects) lead, a project
  // label under a tier matches one under Projects, and each project shows its task count.
  const font = (locator: ReturnType<Page['locator']>) => locator.first().evaluate(el => {
    const style = getComputedStyle(el);
    return `${style.fontSize}/${style.fontWeight}/${style.color}`;
  });
  expect(await font(heading(page, 'pinned').locator('.navigation-heading-open'))).toBe('13px/600/rgb(29, 29, 31)');
  expect(await font(heading(page, 'tasks').locator('.navigation-heading-open'))).toBe('13px/600/rgb(29, 29, 31)');
  expect(await heading(page, 'tasks').evaluate(el => getComputedStyle(el).borderBottomWidth)).toBe('0px');
  const tierProject = navigation(page).locator('.tier-project-label').filter({ hasText: 'Orchard' });
  const listProject = navigation(page).locator('.todo-group-project-header').filter({ hasText: 'Meadowlark' });
  expect(await font(tierProject)).toBe(await font(listProject.locator('.todo-group-name-btn')));
  await expect(tierProject.locator('.tier-project-label-count')).toHaveText('2');
  await expect(listProject.locator('.todo-group-count')).toHaveText('2');
  // The count sits between the name and the chevron.
  for (const [label, count] of [[tierProject, '.tier-project-label-count'], [listProject, '.todo-group-count']] as const) {
    const countX = await label.locator(count).evaluate(el => el.getBoundingClientRect().left);
    expect(countX).toBeGreaterThan(await label.locator('.tier-project-label-name, .todo-group-name-btn').first().evaluate(el => el.getBoundingClientRect().left));
    expect(countX).toBeLessThan(await label.locator('.collapse-chevron').first().evaluate(el => el.getBoundingClientRect().left));
  }

  // Pinned's menu folds every tier at once, and unfolds them again.
  const menuItem = (name: string) => page.locator('.wn-context-menu').getByRole('menuitem', { name, exact: true });
  await heading(page, 'pinned').hover();
  await heading(page, 'pinned').getByRole('button', { name: 'Pinned menu' }).click();
  await menuItem('Collapse all tiers').click();
  await expect(heading(page, 'focus').locator('.navigation-heading-open')).toHaveAttribute('aria-expanded', 'false');
  await expect(navigation(page).locator('[data-task-id="nav-empty-pin"]')).toBeHidden();
  await heading(page, 'pinned').hover();
  await heading(page, 'pinned').getByRole('button', { name: 'Pinned menu' }).click();
  await menuItem('Expand all tiers').click();
  await expect(navigation(page).locator('[data-task-id="nav-empty-pin"]')).toBeVisible();

  // Projects start folded, and the Projects menu opens or folds them all.
  const projects = heading(page, 'tasks');
  const listRow = (id: string) => navigation(page).locator(`.todo-panel-list [data-task-id="${id}"]`);
  await expect(navigation(page).locator('.todo-group-project-header')).toHaveCount(2);
  await expect(listRow('nav-list-alpha')).toBeHidden();
  expect(await page.evaluate(() => [localStorage.getItem('walnut-todo-list-open-projs'), localStorage.getItem('walnut-todo-list-collapsed-projs')])).toEqual([null, null]);
  const openProjectsMenu = async () => {
    await projects.hover();
    await projects.getByRole('button', { name: 'Projects menu' }).click();
    await expect(page.locator('.wn-context-menu')).toBeVisible();
  };
  await openProjectsMenu();
  await menuItem('Expand all projects').click();
  for (const id of ['nav-list-alpha', 'nav-list-bravo', 'nav-list-charlie']) await expect(listRow(id)).toBeVisible();
  await openProjectsMenu();
  await menuItem('Collapse all projects').click();
  await expect(listRow('nav-list-alpha')).toBeHidden();

  // Organize and Sort by are pick-one groups, like Claude's sidebar menu.
  const radio = (name: string) => page.locator('.wn-context-menu').getByRole('menuitemradio', { name, exact: true });
  await openProjectsMenu();
  await expect(radio('By project')).toHaveAttribute('aria-checked', 'true');
  await expect(radio('In one list')).toHaveAttribute('aria-checked', 'false');
  expect(await page.locator('.wn-context-menu [role="menuitemradio"][aria-checked="true"]').count()).toBe(2);
  await radio('In one list').click();
  await expect(navigation(page).locator('.todo-group-project-header')).toHaveCount(0);
  const listOrder = () => navigation(page).locator('.todo-panel-list [data-task-id^="nav-list-"]')
    .evaluateAll(rows => rows.map(row => row.getAttribute('data-task-id')));
  await expect.poll(listOrder).toHaveLength(3);
  await openProjectsMenu();
  await expect(menuItem('Collapse all projects')).toHaveCount(0);
  await radio('Priority').click();
  await expect.poll(async () => (await listOrder())[0]).toBe('nav-list-bravo');
  await openProjectsMenu();
  await radio('Created').click();
  await expect.poll(listOrder).toEqual(['nav-list-charlie', 'nav-list-bravo', 'nav-list-alpha']);
  await openProjectsMenu();
  await radio('Last updated').click();
  await expect.poll(listOrder).toEqual(['nav-list-alpha', 'nav-list-charlie', 'nav-list-bravo']);
  await openProjectsMenu();
  await expect(radio('Last updated')).toHaveAttribute('aria-checked', 'true');
  await expect(radio('Created')).toHaveAttribute('aria-checked', 'false');
  await radio('By project').click();
  await expect(navigation(page).locator('.todo-group-project-header')).toHaveCount(2);

  // The toolbar's own button hides the panel and hands focus to the rail toggle, which brings it back.
  const hide = homeToolbar(page).getByRole('button', { name: 'Hide task panel' });
  await hide.click();
  await expect(navigation(page)).toHaveAttribute('inert', '');
  await expect(page.locator('.app-task-panel-toggle')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(navigation(page)).not.toHaveAttribute('inert', '');
  await expect(hide).toBeVisible();

  // With nothing pinned, the Pinned heading stays (a first visit learns the section exists)
  // over one line saying so, with no tier headings under it, and Projects follows.
  pinning = false;
  await page.reload();
  await expect(projects).toBeVisible({ timeout: 30_000 });
  await expect(navigation(page).locator('.todo-group-project-header')).toHaveCount(2, { timeout: 30_000 });
  await expect(heading(page, 'pinned')).toBeVisible();
  await expect(navigation(page).getByTestId('todo-pinned-empty')).toHaveText(/Nothing pinned yet/);
  await expect(navigation(page).locator('.todo-pinned-subgroup-heading')).toHaveCount(0);
  expect(await navigation(page).locator(NAV_HEADING).evaluateAll(els => els.map(el => el.getAttribute('data-navigation-id'))))
    .toEqual(['pinned', 'tasks']);
  await page.screenshot({ path: `${SHOTS}/${test.info().project.name}-empty-tiers.png`, clip: { x: 0, y: 0, width: 640, height: 480 } });
  expect(errors).toEqual([]);
});

test('quick view tabs stay in sync across windows', async ({ page, context, baseURL }) => {
  await boot(page, baseURL!);
  const other = await context.newPage();
  await boot(other, baseURL!);
  await chooseViewOption(page, 'quick-views');
  await expect(other.locator('.todo-section-tabs')).toBeVisible();
  await chooseViewOption(other, 'quick-views');
  await expect(page.locator('.todo-section-tabs')).toHaveCount(0);
  await other.close();
});

test('a single tier, Recent and the Projects list draw on the same grid as All', async ({ page, baseURL }) => {
  const tag = `${test.info().project.name}-${test.info().repeatEachIndex}-${Date.now()}`;
  // Two projects pinned in Focus, so the tier draws project labels, and one task that needs you.
  const ids: string[] = [];
  for (const n of [1, 2]) {
    const created = await page.request.post('/api/tasks', { data: { title: `Grid card ${n} ${tag}`, project: `Grid ${n} ${tag}`, source: 'local' } });
    const id = (await created.json()).task.id;
    unpinAfter.push(id);
    expect((await page.request.post(`/api/focus/tasks/${id}`)).ok()).toBe(true);
    expect((await page.request.put(`/api/focus/tasks/${id}/tier`, { data: { tier: 'focus' } })).ok()).toBe(true);
    ids.push(id);
  }
  expect((await page.request.patch(`/api/tasks/${ids[0]}`, { data: { phase: 'NEED_ACTION' } })).ok()).toBe(true);
  // A folder in Focus whose first member needs you: its dot steps in with it.
  const members: string[] = [];
  for (const n of [1, 2]) {
    const created = await page.request.post('/api/tasks', { data: { title: `Grid member ${n} ${tag}`, project: `Grid 1 ${tag}`, source: 'local' } });
    const id = (await created.json()).task.id;
    unpinAfter.push(id);
    expect((await page.request.post(`/api/focus/tasks/${id}`)).ok()).toBe(true);
    expect((await page.request.put(`/api/focus/tasks/${id}/tier`, { data: { tier: 'focus' } })).ok()).toBe(true);
    members.push(id);
  }
  expect((await page.request.post('/api/tasks/groups', { data: { task_ids: members, label: `Grid folder ${tag}` } })).ok()).toBe(true);
  expect((await page.request.patch(`/api/tasks/${members[0]}`, { data: { phase: 'NEED_ACTION' } })).ok()).toBe(true);
  await boot(page, baseURL!);
  const grid = (selectors: Record<string, [string, 'box' | 'text']>) => navigation(page).evaluate((nav, selectors) => {
    const x0 = nav.getBoundingClientRect().left;
    const out: Record<string, number | null> = {};
    for (const [key, [selector, kind]] of Object.entries(selectors)) {
      const el = [...nav.querySelectorAll(selector)].find(e => e.getBoundingClientRect().width > 0);
      if (!el) { out[key] = null; continue; }
      if (kind === 'box') { out[key] = Math.round(el.getBoundingClientRect().left - x0); continue; }
      const range = document.createRange();
      range.selectNodeContents(el);
      out[key] = Math.round(range.getClientRects()[0].left - x0);
    }
    return out;
  }, selectors);
  const card = `[data-task-id="${ids[0]}"]`;
  const row = { circle: [`${card} .task-phase-icon-btn`, 'box'], dot: [`${card} .task-unread-dot`, 'box'] } as const;
  const member = `[data-task-id="${members[0]}"]`;
  // A folder member's dot is 10px left of its own circle, like every other row's (it used to
  // stay on the 12px column while the member stepped in to 38).
  const memberRow = { memberCircle: [`${member} .task-phase-icon-btn`, 'box'], memberDot: [`${member} .task-unread-dot`, 'box'] } as const;

  // In All, the second section stands clearly apart: 36px above Projects, 24px between tiers.
  const gapAbove = (selector: string) => gapAboveIn(page, selector);
  await expect(heading(page, 'tasks')).toBeVisible();
  await expect(navigation(page).locator(member)).toBeVisible();
  expect(await gapAbove('[data-navigation-id="tasks"]')).toBe(36);
  if (await heading(page, 'satellite').count()) expect(await gapAbove('[data-navigation-id="satellite"]')).toBe(24);
  expect(await tierBoxesPastTheirRows(page)).toEqual([]);

  await chooseViewOption(page, 'focus');
  await expect(page.getByTestId('tier-view-bar')).toContainText('Focus');
  await expect(navigation(page).locator(card)).toBeVisible();
  expect(await grid({
    icon: ['.tier-solo-heading .navigation-icon', 'box'], heading: ['.tier-solo-heading-label', 'text'],
    project: ['.tier-project-label-name', 'text'], ...row, ...memberRow,
  })).toEqual({ icon: 12, heading: 32, project: 12, circle: 22, dot: 12, memberCircle: 38, memberDot: 28 });
  // The selected task (what Locate lands on) is the one filled row, in the rail's active blue.
  const fill = (selector: string) => navigation(page).locator(selector).first().evaluate(el => getComputedStyle(el).backgroundColor);
  await navigation(page).locator(`${member} .todo-pinned-title`).click();
  await expect(navigation(page).locator(member)).toHaveClass(/todo-pinned-card-active/);
  await page.mouse.move(900, 500);
  expect(await fill(member)).toBe('rgba(0, 122, 255, 0.08)');
  expect(await fill(`[data-task-id="${members[1]}"]`)).not.toBe('rgba(0, 122, 255, 0.08)');
  // Escape with a task selected closes an open menu, and only the menu: the selection stays.
  await navigation(page).locator('.tier-project-label', { hasText: `Grid 1 ${tag}` }).locator('.tier-project-label-name').click({ button: 'right' });
  const cardMenu = page.locator('.wn-context-menu');
  await expect(cardMenu).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(cardMenu).toHaveCount(0);
  await expect(navigation(page).locator(member)).toHaveClass(/todo-pinned-card-active/);

  // Recent lists what was opened: the card's task among them (seeded, so the selection stays).
  await seedRecentOpened(page, [ids[0], members[0]]);
  await chooseViewOption(page, 'recent');
  await expect(navigation(page).locator(card)).toBeVisible();
  expect(await grid(row)).toEqual({ circle: 22, dot: 12 });

  await chooseViewOption(page, 'tasks');
  await openListProject(page, `Grid 1 ${tag}`);
  await expect(navigation(page).locator(card)).toBeVisible();
  expect(await grid({ project: ['.todo-group-project-header .todo-group-project-name', 'text'], ...row, ...memberRow }))
    .toEqual({ project: 12, circle: 22, dot: 12, memberCircle: 38, memberDot: 28 });
  // In the list the selected row fills the same blue.
  await page.mouse.move(900, 500);
  // (Closing the Display menu with Escape on the way here must not have dropped the selection.)
  await expect(navigation(page).locator(`.todo-panel-item${member}`)).toHaveClass(/task-focused/);
  expect(await navigation(page).locator(`.todo-panel-item${member} .todo-row-pill`).evaluate(el => getComputedStyle(el).backgroundColor)).toBe('rgba(0, 122, 255, 0.08)');
  await chooseViewOption(page, 'all');
});

test("a tier's box is as tall as its rows: one card alone keeps the grid's 24 and 36", async ({ page, baseURL }) => {
  const tag = `${test.info().project.name}-${test.info().repeatEachIndex}-${Date.now()}`;
  // One card in Focus and one in Satellite, each tier one project: no project labels, so each
  // tier's list holds a single row (27px), shorter than the drop zone's floor elsewhere (28px).
  const ids: string[] = [];
  for (const tier of ['focus', 'satellite']) {
    const created = await page.request.post('/api/tasks', { data: { title: `Lone ${tier} ${tag}`, project: `Lone ${tier} ${tag}`, source: 'local' } });
    const id = (await created.json()).task.id;
    unpinAfter.push(id);
    expect((await page.request.post(`/api/focus/tasks/${id}`)).ok()).toBe(true);
    expect((await page.request.put(`/api/focus/tasks/${id}/tier`, { data: { tier } })).ok()).toBe(true);
    ids.push(id);
  }
  await boot(page, baseURL!);
  await expect(heading(page, 'tasks')).toBeVisible();
  for (const id of ids) await expect(navigation(page).locator(`[data-task-id="${id}"]`)).toBeVisible();
  expect(await tierBoxesPastTheirRows(page)).toEqual([]);
  expect(await gapAboveIn(page, '[data-navigation-id="satellite"]')).toBe(24);
  expect(await gapAboveIn(page, '[data-navigation-id="tasks"]')).toBe(36);
});

test('each project sorts its own tasks from its right-click menu, newest update first by default', async ({ page, baseURL }) => {
  const tag = `${test.info().project.name}-${test.info().repeatEachIndex}-${Date.now()}`;
  const make = async (title: string, project: string) => {
    const created = await page.request.post('/api/tasks', { data: { title: `${title} ${tag}`, project, source: 'local' } });
    const id = (await created.json()).task.id as string;
    expect((await page.request.delete(`/api/focus/tasks/${id}`)).ok()).toBe(true);
    return id;
  };
  const projectA = `Sort A ${tag}`, projectB = `Sort B ${tag}`;
  const [a1, a2, a3] = [await make('a1', projectA), await make('a2', projectA), await make('a3', projectA)];
  const [b1, b2] = [await make('b1', projectB), await make('b2', projectB)];
  // Last touched: a3, then a1. By priority: a1 (immediate), a3 (important), a2. By creation: a3, a2, a1.
  expect((await page.request.patch(`/api/tasks/${a1}`, { data: { priority: 'immediate' } })).ok()).toBe(true);
  expect((await page.request.patch(`/api/tasks/${a3}`, { data: { priority: 'important' } })).ok()).toBe(true);
  await boot(page, baseURL!);
  const bucket = (project: string) => navigation(page).locator('.todo-group-project').filter({ has: page.locator('.todo-group-project-name', { hasText: project }) });
  const order = (project: string, ids: string[]) => () => bucket(project).locator('.todo-panel-item[data-task-id]')
    .evaluateAll((rows, ids) => rows.map(row => row.getAttribute('data-task-id')).filter(id => ids.includes(id!)), ids);
  const orderA = order(projectA, [a1, a2, a3]), orderB = order(projectB, [b1, b2]);
  const projectMenu = async (project: string) => {
    await bucket(project).locator('.todo-group-project-header').click({ button: 'right' });
    return page.getByTestId('project-ctx-menu');
  };
  await openListProject(page, projectA);
  await openListProject(page, projectB);

  // No choice made yet: every project reads newest update first.
  await expect.poll(orderA).toEqual([a3, a1, a2]);
  await expect.poll(orderB).toEqual([b2, b1]);
  // Sort is ONE setting row that reads the current order; its four options open in a flyout.
  const sortRow = (menu: Locator) => menu.getByRole('menuitem', { name: /^Sort/ });
  const expectSort = async (project: string, label: string) => {
    const menu = await projectMenu(project);
    await expect(sortRow(menu)).toContainText(label);
    await page.keyboard.press('Escape');
  };
  const menu = await projectMenu(projectA);
  await expect(menu.getByText('Sort tasks by', { exact: true })).toHaveCount(0);
  // The Pinned pills are radios too; no ROW of the menu is one any more.
  await expect(menu.locator('.wn-context-menu-item[role="menuitemradio"]')).toHaveCount(0);
  await expect(sortRow(menu)).toContainText('Last updated');
  await sortRow(menu).click();
  await expect(menu).toHaveCount(0);
  const flyout = page.getByRole('listbox', { name: `Sort tasks of ${projectA}` });
  await expect(flyout.getByRole('option', { name: 'Last updated' })).toHaveAttribute('aria-selected', 'true');
  await flyout.getByRole('option', { name: 'Priority' }).click();
  await expect(flyout).toHaveCount(0);
  await expect.poll(orderA).toEqual([a1, a3, a2]);
  await expect.poll(orderB).toEqual([b2, b1]);

  // The choice is the project's own and survives a reload.
  await page.reload();
  await expect.poll(orderA, { timeout: 30_000 }).toEqual([a1, a3, a2]);
  await expect.poll(orderB).toEqual([b2, b1]);

  // The Projects heading sets every project at once.
  await heading(page, 'tasks').click({ button: 'right' });
  await expect(page.getByText('Sort every project by', { exact: true })).toBeVisible();
  await page.getByRole('menuitemradio', { name: 'Created', exact: true }).click();
  await expect.poll(orderA).toEqual([a3, a2, a1]);
  await expect.poll(orderB).toEqual([b2, b1]);
  await expectSort(projectA, 'Created');

  // Moving a task by hand switches only its own project to Manual order.
  const rowB1 = bucket(projectB).locator(`.todo-panel-item[data-task-id="${b1}"]`);
  await rowB1.hover();
  await rowB1.getByRole('button', { name: 'More actions', exact: true }).click();
  await openKebabGroup(page.locator('.task-kebab-menu:visible'), 'kebab-group-move');
  await page.locator('.task-kebab-item').filter({ hasText: 'Move up' }).click();
  await expect.poll(orderB).toEqual([b1, b2]);
  await expectSort(projectB, 'Manual order');
  await expectSort(projectA, 'Created');
  await expect.poll(orderA).toEqual([a3, a2, a1]);
});

test('the Sort setting row opens by keyboard on the current option; Escape, a press outside and a re-pick change nothing', async ({ page, baseURL }) => {
  const tag = `${test.info().project.name}-${test.info().repeatEachIndex}-${Date.now()}`;
  const project = `Sort Key ${tag}`;
  const ids: string[] = [];
  for (const title of ['k1', 'k2']) {
    const created = await page.request.post('/api/tasks', { data: { title: `${title} ${tag}`, project, source: 'local' } });
    const id = (await created.json()).task.id as string;
    expect((await page.request.delete(`/api/focus/tasks/${id}`)).ok()).toBe(true);
    ids.push(id);
  }
  await boot(page, baseURL!);
  await openListProject(page, project);
  // The per-project order is one localStorage record; it must not move unless an option is CHOSEN.
  const stored = () => page.evaluate(() => localStorage.getItem('walnut-todo-project-sort'));
  const before = await stored();
  const header = navigation(page).locator('.todo-group-project')
    .filter({ has: page.locator('.todo-group-project-name', { hasText: project }) })
    .locator('.todo-group-project-header');
  const menu = page.getByTestId('project-ctx-menu');
  const row = menu.getByRole('menuitem', { name: /^Sort/ });
  const flyout = page.getByRole('listbox', { name: `Sort tasks of ${project}` });
  const open = async () => {
    await header.click({ button: 'right' });
    await expect(row).toBeVisible();
  };

  // The chip is inside the menu box and reads the order.
  await open();
  const geometry = await menu.evaluate((box) => {
    const chip = box.querySelector('.wn-context-menu-item.setting .wn-context-menu-value')!.getBoundingClientRect();
    const frame = box.getBoundingClientRect();
    return { chipInside: chip.left >= frame.left && chip.right <= frame.right, width: frame.width };
  });
  expect(geometry.chipInside).toBe(true);
  // The project menu holds the Pinned pills, which lift its ceiling from 340px to 560px.
  expect(geometry.width).toBeLessThanOrEqual(560);
  await page.screenshot({ path: '/tmp/menu-setting-rows/project-menu.png', clip: (await menu.boundingBox())! });

  // ArrowDown walks the highlight to the Sort row; Enter opens the picker with the current option focused.
  for (let i = 0; i < 12 && !(await row.evaluate((el) => el.classList.contains('focused'))); i += 1) {
    await page.keyboard.press('ArrowDown');
  }
  await expect(row).toHaveClass(/focused/);
  await page.keyboard.press('Enter');
  await expect(menu).toHaveCount(0);
  await expect(flyout).toBeVisible();
  const current = flyout.getByRole('option', { name: 'Last updated' });
  await expect(current).toHaveAttribute('aria-selected', 'true');
  await expect(current).toBeFocused();
  await page.screenshot({ path: '/tmp/menu-setting-rows/sort-flyout.png' });

  // The arrows walk the options; the viewport bound holds.
  await page.keyboard.press('ArrowDown');
  await expect(flyout.getByRole('option', { name: 'Priority' })).toBeFocused();
  const fit = await flyout.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return r.top >= 0 && r.left >= 0 && r.bottom <= innerHeight && r.right <= innerWidth;
  });
  expect(fit).toBe(true);

  // Escape, then a press outside: both dismiss, neither writes.
  await page.keyboard.press('Escape');
  await expect(flyout).toHaveCount(0);
  await open();
  await row.click();
  await expect(flyout).toBeVisible();
  await page.mouse.click(5, 5);
  await expect(flyout).toHaveCount(0);

  // Re-picking the current order is a dismiss, not a write.
  await open();
  await row.click();
  await flyout.getByRole('option', { name: 'Last updated' }).click();
  await expect(flyout).toHaveCount(0);
  expect(await stored()).toBe(before);
  await open();
  await expect(row).toContainText('Last updated');

  // Control: choosing a DIFFERENT option does write, so the check above can fail.
  await row.click();
  await flyout.getByRole('option', { name: 'Priority' }).click();
  await expect.poll(stored).not.toBe(before);
  await open();
  await expect(row).toContainText('Priority');
  await page.keyboard.press('Escape');
});

test('the tab bar is one switch, in the Display menu and in every heading menu', async ({ page, baseURL }) => {
  const tag = `${test.info().project.name}-${test.info().repeatEachIndex}-${Date.now()}`;
  // An empty tier is hidden, so give Focus a card for its heading to show.
  const pinned = await page.request.post('/api/tasks', { data: { title: `Tab bar pin ${tag}`, project: `Tab bar ${tag}`, source: 'local' } });
  const pinnedId = (await pinned.json()).task.id;
  unpinAfter.push(pinnedId);
  expect((await page.request.post(`/api/focus/tasks/${pinnedId}`)).ok()).toBe(true);
  expect((await page.request.put(`/api/focus/tasks/${pinnedId}/tier`, { data: { tier: 'focus' } })).ok()).toBe(true);
  await boot(page, baseURL!);
  const tabs = page.locator('.todo-section-tabs');
  await expect(tabs).toHaveCount(0);

  // The Display menu: one switch row right under the View row, never a chip.
  await openViewMenu(page);
  const panelSwitch = page.locator('.fb-menu').getByRole('switch', { name: 'Show tab bar' });
  await expect(panelSwitch).not.toBeChecked();
  await expect(page.locator('.fb-menu [data-view-option="quick-views"] [role="switch"]')).toHaveCount(1);
  await expect(page.locator('.fb-menu [data-view-option="view"] + [data-view-option="quick-views"]')).toHaveCount(1);
  await panelSwitch.click();
  await expect(panelSwitch).toBeChecked();
  await expect(tabs).toBeVisible();
  await closeViewMenu(page);

  // Right-clicking any heading offers the same switch, showing the same state.
  const menuSwitch = page.getByRole('menuitemcheckbox', { name: 'Show tab bar' });
  for (const [id, on] of [['pinned', true], ['focus', false], ['tasks', true]] as const) {
    await heading(page, id).click({ button: 'right' });
    await expect(menuSwitch).toHaveAttribute('aria-checked', String(on));
    await menuSwitch.click();
    await expect(menuSwitch).toHaveCount(0);
    await expect(tabs).toHaveCount(on ? 0 : 1);
  }
  await openViewMenu(page);
  await expect(panelSwitch).not.toBeChecked();
  await page.screenshot({ path: `${SHOTS}/${test.info().project.name}-tab-bar-switch.png`, clip: { x: 0, y: 0, width: 900, height: 620 } });
  await closeViewMenu(page);
});

test('plain task creation needs no folder and retains the explicit AI launch path', async ({ page, baseURL }) => {
  await boot(page, baseURL!);
  await navigation(page).getByRole('button', { name: 'New task', exact: true }).click();
  const draft = page.locator('.main-page-session-column .draft-session-panel').first();
  // A New task with no pick starts in the home folder (draft-home-default.ts); no project.
  await expect(draft.locator('.draft-composer-bar')).toContainText(HOME_FOLDER);
  const title = `Navigation task ${test.info().project.name} ${Date.now()}`;
  await draft.locator('.chat-input-textarea').fill(`${title}\n\nKeep the description.`);
  await expect(draft.locator('.draft-later-btn')).toBeEnabled();
  const response = page.waitForResponse(res => new URL(res.url()).pathname === '/api/tasks' && res.request().method() === 'POST');
  await draft.locator('.draft-later-btn').click();
  const res = await response;
  expect(res.ok()).toBe(true);
  const task = (await res.json()).task;
  expect(task.title).toBe(title);
  const detail = (await (await page.request.get(`/api/tasks/${task.id}`)).json()).task;
  expect(detail.description).toContain('Keep the description.');
  // Every task has a project: one made with none is in the Inbox.
  expect(detail.project).toBe('Inbox');
  expect(detail.session_id).toBeFalsy();
  await navigation(page).getByRole('button', { name: 'New task', exact: true }).click();
  await expect(page.locator('.main-page-session-column .draft-session-panel').first().locator('.draft-composer-bar')).toContainText(HOME_FOLDER);
});

test('a Notes tree failure offers Retry and recovers', async ({ page, baseURL }) => {
  await boot(page, baseURL!);
  await page.route('**/api/notes-v2', route => route.fulfill({ status: 503, json: { error: 'Temporary notes tree failure' } }));
  await railApp(page, 'notes').click();
  const retry = page.getByRole('button', { name: 'Retry', exact: true });
  await expect(retry).toBeVisible({ timeout: 20_000 });
  await page.unroute('**/api/notes-v2');
  await retry.click();
  await expect(page.locator('.notes-tree-pane')).toBeVisible();
});

test('the calendar panel keeps an active draft and the homepage URL', async ({ page, baseURL }) => {
  await boot(page, baseURL!);
  await navigation(page).getByRole('button', { name: 'New task', exact: true }).click();
  const draft = page.locator('.main-page-session-column .draft-session-panel').first();
  await expect(draft).toBeVisible();
  await draft.locator('.chat-input-textarea').fill('Keep this unsent conversation draft');
  const url = page.url();
  await page.getByTestId('sidebar-toggle-calendar').click();
  const calendar = page.locator('[data-testid="cal-side-panel"]');
  await expect(calendar).toBeVisible();
  await expect(draft.locator('.chat-input-textarea')).toHaveValue('Keep this unsent conversation draft');
  expect(page.url()).toBe(url);
  await calendar.locator('[title="Close calendar panel"]').click();
  await expect(calendar).toBeHidden();
  // Closing hands focus back to the rail toggle that opened it.
  await expect(page.getByTestId('sidebar-toggle-calendar')).toBeFocused();
  await page.getByTestId('sidebar-toggle-calendar').click();
  await expect(calendar).toBeVisible();
  await expect(draft.locator('.chat-input-textarea')).toHaveValue('Keep this unsent conversation draft');
  await page.screenshot({ path: `${SHOTS}/${test.info().project.name}-calendar-beside-draft.png` });
});

test('the tab bar keeps the tabs the user picks, hides empty ones, and turns itself off', async ({ page, baseURL }) => {
  // One Focus card, no custom tier: Satellite is empty. Routed, because the shared fixture
  // holds whatever pins and tiers earlier specs left behind.
  const now = new Date().toISOString();
  const task = (id: string, extra: Record<string, unknown> = {}) => ({
    id, title: `Tab pick ${id}`, project: 'Orchard', status: 'todo', phase: 'TODO', priority: 'none', source: 'local',
    created_at: now, updated_at: now, description: '', summary: '', note: '', subtasks: [], ...extra,
  });
  await answerTaskList(page, () => [task('tabs-focus', { pinned: true, focus_tier: 'focus' }), task('tabs-list')]);
  await page.route('**/api/focus/tasks', async route => {
    if (route.request().method() !== 'GET') return route.continue();
    await route.fulfill({ json: { pinned_tasks: ['tabs-focus'], focus_tasks: ['tabs-focus'], satellite_tasks: [], wait_tasks: [], custom_tier_tasks: {} } });
  });
  await page.route('**/api/focus/tiers', async route => {
    if (route.request().method() !== 'GET') return route.continue();
    await route.fulfill({ json: { tiers: [] } });
  });
  await boot(page, baseURL!);
  await expect(navigation(page).locator('[data-task-id="tabs-focus"]')).toBeVisible({ timeout: 30_000 });
  await openViewMenu(page);
  await page.locator('.fb-menu').getByRole('switch', { name: 'Show tab bar' }).click();
  await closeViewMenu(page);
  const bar = page.locator('.todo-section-tabs');
  const tabs = bar.locator('[role="tab"]');
  const tab = (name: string) => tabs.filter({ has: page.locator('.todo-section-tab-label', { hasText: new RegExp(`^${name}$`) }) });
  const names = () => tabs.evaluateAll(els => els.map(el => el.querySelector('.todo-section-tab-label')?.textContent ?? ''));

  // Out of the box: All and Pinned, both spelled out (a short bar names every tab); All is the
  // word alone; the tiers wait in the bar's menu, and Projects and Notes are gone for good.
  await expect(tab('All')).toHaveCount(1);
  await expect(tab('All').locator('.todo-section-tab-icon')).toHaveCount(0);
  await expect.poll(names).toEqual(['All', 'Pinned']);
  await expect(bar).toHaveClass(/is-roomy/);
  await expect(tab('Pinned').locator('.todo-section-tab-label')).toBeVisible();
  for (const gone of ['Focus', 'Satellite', 'Backlog', 'Parked', 'Recent', 'Tasks', 'Notes', 'Projects', 'Scratchpad']) expect(await names()).not.toContain(gone);

  // The bar's own menu: a switch per tab, "Hide empty tabs", and the bar itself.
  await bar.getByRole('button', { name: 'Tab bar options' }).click();
  const menu = page.getByRole('menu', { name: 'Tab bar options' });
  const row = (name: string) => menu.getByRole('menuitemcheckbox', { name, exact: true });
  for (const name of ['All', 'Pinned']) await expect(row(name)).toHaveAttribute('aria-checked', 'true');
  for (const name of ['Focus', 'Satellite', 'Recent']) await expect(row(name)).toHaveAttribute('aria-checked', 'false');
  // The retired Backlog and Parked tiers have no switch: their tasks read as Satellite now.
  await expect(row('Backlog')).toHaveCount(0);
  await expect(row('Parked')).toHaveCount(0);
  await expect(row('Hide empty tabs')).toHaveAttribute('aria-checked', 'true');
  await expect(row('Show tab bar')).toHaveAttribute('aria-checked', 'true');
  // The switches leave the menu open, so several can be flipped in a row. The tiers put back
  // show once they hold a task (Recent always does); past three tabs only the active one keeps
  // its name.
  for (const name of ['Focus', 'Satellite', 'Recent']) await row(name).click();
  await expect.poll(names).toEqual(['All', 'Pinned', 'Focus', 'Recent']);
  await expect(bar).not.toHaveClass(/is-roomy/);
  await expect(tab('Pinned').locator('.todo-section-tab-label')).not.toBeVisible();
  await row('Hide empty tabs').click();
  await expect(row('Hide empty tabs')).toHaveAttribute('aria-checked', 'false');
  await expect.poll(names).toEqual(expect.arrayContaining(['Satellite']));
  await row('Satellite').click();
  await expect(row('Satellite')).toHaveAttribute('aria-checked', 'false');
  await expect.poll(names).not.toContain('Satellite');
  await page.screenshot({ path: `${SHOTS}/${test.info().project.name}-tab-bar-menu.png`, clip: { x: 0, y: 0, width: 760, height: 520 } });
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);

  // The tab the panel is on stays while it is on it; right-clicking the bar opens the same menu.
  await tab('Focus').click();
  await tab('All').click({ button: 'right' });
  await row('Focus').click();
  await page.keyboard.press('Escape');
  await expect(tab('Focus')).toHaveAttribute('aria-selected', 'true');
  await tab('All').click();
  await expect.poll(names).not.toContain('Focus');

  // The choices survive a reload.
  const kept = await names();
  await page.reload();
  await expect(displayButton(page)).toBeVisible({ timeout: 30_000 });
  await expect.poll(names).toEqual(kept);

  // "Show tab bar" in the bar's menu turns it off; focus lands on Display, where it comes back,
  // and a toast says so.
  await bar.getByRole('button', { name: 'Tab bar options' }).click();
  await row('Show tab bar').click();
  await expect(bar).toHaveCount(0);
  await expect(displayButton(page)).toBeFocused();
  await expect(page.getByText('Tab bar hidden. Turn it back on in Display', { exact: true }).first()).toBeVisible();
  await openViewMenu(page);
  const panelSwitch = page.locator('.fb-menu').getByRole('switch', { name: 'Show tab bar' });
  await expect(panelSwitch).not.toBeChecked();
  await panelSwitch.click();
  await closeViewMenu(page);
  await expect.poll(names).toEqual(kept);
});

test('Locate from a session panel never changes the tab: a tab without the task says where it is, and its button opens the tier tab or All', async ({ page, baseURL }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  // The fixture session belongs to pw-task-store-sync; where that task sits is routed, so each case
  // moves it (a tier, a custom tier, no tier) without touching the shared fixture's pins. Its panel
  // is the right one of two LOCKED columns, the layout where Locate used to swap them.
  const seededColumns = ['pw-exec-bug-session', 'pw-store-sync-session'];
  await page.addInitScript((ids) => sessionStorage.setItem('open-walnut-home-session-columns', JSON.stringify(ids.map((id) => ({ id, locked: true })))), seededColumns);
  let where = 'wait';
  const now = new Date().toISOString();
  const task = (id: string, extra: Record<string, unknown> = {}) => ({
    id, title: `Locate ${id}`, project: 'Orchard', status: 'todo', phase: 'TODO', priority: 'none', source: 'local',
    created_at: now, updated_at: now, description: '', summary: '', note: '', subtasks: [], ...extra,
  });
  const located = 'pw-task-store-sync';
  await answerTaskList(page, () => [
    task(located, { session_ids: ['pw-store-sync-session'], ...(where ? { pinned: true, focus_tier: where } : {}) }),
    task('locate-focus', { pinned: true, focus_tier: 'focus' }),
    task('locate-list'),
  ]);
  await page.route('**/api/focus/tasks', async route => {
    if (route.request().method() !== 'GET') return route.continue();
    await route.fulfill({ json: {
      pinned_tasks: where ? ['locate-focus', located] : ['locate-focus'], focus_tasks: ['locate-focus'], satellite_tasks: [],
      wait_tasks: where === 'wait' ? [located] : [], custom_tier_tasks: { ct_locate_later: where === 'ct_locate_later' ? [located] : [] },
    } });
  });
  await page.route('**/api/focus/tiers', async route => {
    if (route.request().method() !== 'GET') return route.continue();
    await route.fulfill({ json: { tiers: [{ id: 'ct_locate_later', label: 'Later' }] } });
  });
  // Every tab on the bar: this test is about where Locate lands, not the bar's default.
  await page.addInitScript(() => localStorage.setItem('walnut-todo-tab-bar-hidden-tabs', '[]'));
  await boot(page, baseURL!);
  await expect(navigation(page).locator('[data-task-id="locate-focus"]')).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => sessionColumnOrder(page)).toEqual(seededColumns);
  const showTabBar = async () => {
    await openViewMenu(page);
    await page.locator('.fb-menu').getByRole('switch', { name: 'Show tab bar' }).click();
    await closeViewMenu(page);
  };
  await showTabBar();
  const bar = page.locator('.todo-section-tabs');
  const tab = (name: string) => bar.locator('[role="tab"]').filter({ has: page.locator('.todo-section-tab-label', { hasText: new RegExp(`^${name}$`) }) });
  const locatePanel = page.locator(`.main-page-session-column [data-session-id="pw-store-sync-session"]`);
  // Locate finds the task and nothing else: the panel it was pressed in stays where it is.
  const locate = { click: async () => {
    await locateFromHeader(locatePanel);
    expect(await sessionColumnOrder(page)).toEqual(seededColumns);
  } };
  const card = navigation(page).locator(`.todo-pinned-section [data-task-id="${located}"]`);
  const landedOn = async (name: string) => {
    await expect(tab(name)).toHaveAttribute('aria-selected', 'true');
    await expect(card).toBeVisible();
    await expect(card).toHaveClass(/todo-pinned-card-active/);
  };
  const reload = async () => {
    await page.reload();
    await expect(navigation(page).locator('[data-task-id="locate-focus"]')).toBeVisible({ timeout: 30_000 });
  };
  // The panel never changes the tab by itself (2026-11-04, the user: "we don't auto go to all"):
  // a tab that does not draw the task stays, and a note says where it is; its button goes there.
  const note = navigation(page).getByTestId('todo-offview-note');
  const askedThenShown = async (here: string, there: string) => {
    await expect(note).toBeVisible();
    await expect(note).toContainText(`is not in ${here}.`);
    await expect(tab(here)).toHaveAttribute('aria-selected', 'true');
    await note.getByTestId('todo-offview-show').click();
    await expect(note).toHaveCount(0);
  };

  // With the bar showing the task's tier, the note's button opens that tab; All shows it already.
  await tab('Focus').click();
  await locate.click();
  await page.screenshot({ path: `${SHOTS}/${test.info().project.name}-locate-off-view-note.png`, clip: { x: 0, y: 0, width: 1280, height: 520 } });
  // The task is stored under the retired `wait` tier, which reads as Satellite.
  await expect(note.getByTestId('todo-offview-show')).toHaveText('Show in Satellite');
  await askedThenShown('Focus', 'Satellite');
  await landedOn('Satellite');
  await tab('All').click();
  await locate.click();
  await landedOn('All');
  await expect(note).toHaveCount(0);
  await page.screenshot({ path: `${SHOTS}/${test.info().project.name}-locate-tier-tab.png`, clip: { x: 0, y: 0, width: 1280, height: 520 } });

  // A tier the user took off the bar has no tab to open, so the note offers All.
  await tab('Focus').click();
  await bar.getByRole('button', { name: 'Tab bar options' }).click();
  await page.getByRole('menu', { name: 'Tab bar options' }).getByRole('menuitemcheckbox', { name: 'Satellite', exact: true }).click();
  await page.keyboard.press('Escape');
  await locate.click();
  await expect(note.getByTestId('todo-offview-show')).toHaveText('Show in All');
  await askedThenShown('Focus', 'All');
  await landedOn('All');

  // Dismissed, the note goes and the tab stays.
  await tab('Focus').click();
  await locate.click();
  await expect(note).toBeVisible();
  await note.getByRole('button', { name: 'Dismiss' }).click();
  await expect(note).toHaveCount(0);
  await expect(tab('Focus')).toHaveAttribute('aria-selected', 'true');

  // The Pinned view shows every tier, so a locate from there stays on it.
  await tab('Pinned').click();
  await locate.click();
  await landedOn('Pinned');

  // Without the bar, All, even from a single tier picked in the Display menu.
  await bar.getByRole('button', { name: 'Tab bar options' }).click();
  await page.getByRole('menu', { name: 'Tab bar options' }).getByRole('menuitemcheckbox', { name: 'Show tab bar', exact: true }).click();
  await expect(bar).toHaveCount(0);
  await chooseViewOption(page, 'focus');
  await expect(card).toHaveCount(0);
  await locate.click();
  await expect(note).toBeVisible();
  expect(await activeView(page)).toBe('focus');
  await note.getByTestId('todo-offview-show').click();
  await expect(card).toBeVisible();
  await expect(card).toHaveClass(/todo-pinned-card-active/);
  expect(await activeView(page)).toBe('all');

  // A hidden task panel opens: a locate must never select a row nobody can see.
  const taskPanelToggle = page.locator('.sidebar-home-panels .sidebar-link', { hasText: 'Task panel' });
  await taskPanelToggle.click();
  await expect(navigation(page)).toHaveClass(/\bcollapsed\b/);
  await locate.click();
  await expect(navigation(page)).not.toHaveClass(/\bcollapsed\b/);
  await expect(card).toBeVisible();

  // A task in no tier is in the list: from a tier tab, the note's button opens All, where it is selected.
  where = '';
  await reload();
  await showTabBar();
  await tab('Focus').click();
  await locate.click();
  await askedThenShown('Focus', 'All');
  await expect(tab('All')).toHaveAttribute('aria-selected', 'true');
  const row = navigation(page).locator(`.todo-panel-list [data-task-id="${located}"]`);
  await expect(row).toBeVisible();
  await expect(row).toHaveClass(/task-focused/);

  // A custom tier's task: the note offers that tier's tab.
  where = 'ct_locate_later';
  await reload();
  await tab('Focus').click();
  await locate.click();
  await askedThenShown('Focus', 'Later');
  await landedOn('Later');

  // A click inside the panel is not a locate: the view the user is reading stays.
  await tab('All').click();
  await navigation(page).locator('.todo-pinned-section [data-task-id="locate-focus"] .todo-pinned-title').click();
  await expect(tab('All')).toHaveAttribute('aria-selected', 'true');
  expect(errors).toEqual([]);
});

test('Locate never moves or opens a session column, in an unlocked column or the Ask Walnut slot', async ({ page, baseURL }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  // Unlocked this time: opening an already open session moves it to the left edge, which is what
  // Locate used to do to its own panel. The same task is also the ask the chat slot shows.
  const seededColumns = ['pw-exec-bug-session', 'pw-store-sync-session'];
  await page.addInitScript((ids) => {
    sessionStorage.setItem('open-walnut-home-session-columns', JSON.stringify(ids.map((id) => ({ id, locked: false }))));
    sessionStorage.setItem('walnut:ask-slot:selected', 'pw-task-store-sync');
  }, seededColumns);
  const now = new Date().toISOString();
  const task = (id: string, extra: Record<string, unknown> = {}) => ({
    id, title: `Locate ${id}`, project: 'Orchard', status: 'todo', phase: 'TODO', priority: 'none', source: 'local',
    created_at: now, updated_at: now, description: '', summary: '', note: '', subtasks: [], ...extra,
  });
  await answerTaskList(page, () => [
    task('pw-task-store-sync', { session_ids: ['pw-store-sync-session'], walnut_agent: true, pinned: true, focus_tier: 'focus' }),
    task('locate-list'),
  ]);
  await page.route('**/api/focus/tasks', async route => {
    if (route.request().method() !== 'GET') return route.continue();
    await route.fulfill({ json: { pinned_tasks: ['pw-task-store-sync'], focus_tasks: ['pw-task-store-sync'], satellite_tasks: [], wait_tasks: [], custom_tier_tasks: {} } });
  });
  // The Ask Walnut slot is one of the two surfaces under test, and the shared fixture boots with the chat closed.
  await openChatOnLoad(page);
  await boot(page, baseURL!);
  const card = navigation(page).locator('.todo-pinned-section [data-task-id="pw-task-store-sync"]');
  await expect(card).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => sessionColumnOrder(page)).toEqual(seededColumns);

  // The right-hand column's Locate selects the task and leaves both columns where they were.
  await locateInPanel(page, page.locator('.main-page-session-column [data-session-id="pw-store-sync-session"]'));
  await expect(card).toHaveClass(/todo-pinned-card-active/);
  expect(await sessionColumnOrder(page)).toEqual(seededColumns);

  // The chat slot's Locate: its session is on screen in the slot, so no column may open for it.
  await page.locator('.main-page-session-column [data-session-id="pw-store-sync-session"]').getByRole('button', { name: 'Close session panel', exact: true }).click();
  await expect.poll(() => sessionColumnOrder(page)).toEqual(['pw-exec-bug-session']);
  // Escape clears the selection, so the slot's Locate has something to find again.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press('Escape');
  await expect(card).not.toHaveClass(/todo-pinned-card-active/);
  await locateInPanel(page, page.locator('.ask-walnut-session[data-session-id="pw-store-sync-session"]'));
  await expect(card).toHaveClass(/todo-pinned-card-active/);
  expect(await sessionColumnOrder(page)).toEqual(['pw-exec-bug-session']);
  expect(errors).toEqual([]);
});

test('the Scratchpad is a side bar in its own rail group, right of the agenda on Home', async ({ page, baseURL }) => {
  const original = (await (await page.request.get('/api/notes/global')).json()).content as string;
  const line = `Scratchpad line ${test.info().project.name} ${Date.now()}`;
  try {
    await boot(page, baseURL!);
    // No longer a view of the task panel: on neither page of the Display menu.
    await openViewMenu(page);
    await expect(page.locator('.fb-menu [data-view-option="notes"]')).toHaveCount(0);
    const views = await openViewsPage(page);
    await expect(views.locator('.dm-view[data-view-option="all"]')).toHaveCount(1);
    await expect(views.locator('[data-view-option="notes"]')).toHaveCount(0);
    await closeViewMenu(page);

    const toggle = page.getByTestId('sidebar-toggle-scratchpad');
    // Home's panels hold only what opens on Home. The Ask Walnut toggle is always there now
    // (home-panel-flags.ts). Org is a page with its own entry, the rail's first row. The side
    // bars open beside any page, so they are a group of their own right after Home's group,
    // and the only place either toggle appears in the rail.
    await expect(page.locator('.sidebar-home-panels .sidebar-link .sidebar-label'))
      .toHaveText(['Task panel', 'Quick question']);
    const sideBars = page.getByRole('group', { name: 'Side panels' });
    await expect(sideBars.locator('.sidebar-link .sidebar-label')).toHaveText(['Agenda', 'Scratchpad']);
    await expect(sideBars.locator('.sidebar-link').last()).toHaveAttribute('data-testid', 'sidebar-toggle-scratchpad');
    await expect(page.locator('.sidebar-nav > .sidebar-home-group + .sidebar-side-bar-group')).toHaveCount(1);
    for (const name of ['Agenda', 'Scratchpad']) {
      await expect(page.locator('.sidebar-nav .sidebar-link .sidebar-label', { hasText: name })).toHaveCount(1);
    }
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await toggle.click();
    const pane = page.getByTestId('home-companion-scratchpad');
    await expect(pane).toBeVisible();
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    await expect(pane.locator('.global-notes-label')).toHaveText('Scratchpad');
    const editor = pane.locator('.notes-editor .tiptap');
    // Opening it is a request to write: the caret is already in the editor.
    await expect(editor).toBeFocused();
    const saved = page.waitForResponse(res => new URL(res.url()).pathname === '/api/notes/global' && res.request().method() === 'PUT');
    await page.keyboard.type(line);
    expect((await saved).ok()).toBe(true);
    await expect.poll(async () => (await (await page.request.get('/api/notes/global')).json()).content).toContain(line);
    // Escape belongs to the editor; it does not close the pane.
    await page.keyboard.press('Escape');
    await expect(pane).toBeVisible();

    // With the agenda on too, the two are side by side, the scratchpad its own side bar on the right.
    await page.getByTestId('sidebar-toggle-calendar').click();
    const calendar = page.getByTestId('cal-side-panel');
    await expect(calendar).toBeVisible();
    const [cal, pad, column] = await Promise.all([calendar, pane, page.locator('.home-companion')].map(l => l.boundingBox()));
    expect(pad!.x).toBeGreaterThanOrEqual(cal!.x + cal!.width - 2);
    expect(Math.abs(pad!.y - cal!.y)).toBeLessThanOrEqual(1);
    // The row starts at the task panel's right edge.
    const todoBox = (await page.locator('.main-page-todo').boundingBox())!;
    expect(Math.abs(column!.x - (todoBox.x + todoBox.width))).toBeLessThanOrEqual(1);
    expect(cal!.height).toBeGreaterThan(column!.height * 0.9);
    expect(pad!.height).toBeGreaterThan(column!.height * 0.9);
    expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
    await page.mouse.move(900, 500);
    await page.screenshot({ path: `${SHOTS}/${test.info().project.name}-scratchpad-with-agenda.png`, clip: { x: 0, y: 0, width: 1280, height: 840 } });

    // A reload keeps both open with the text, and does not pull focus into the editor.
    await page.reload();
    await expect(displayButton(page)).toBeVisible({ timeout: 30_000 });
    await expect(editor).toContainText(line);
    await expect(calendar).toBeVisible();
    expect(await editor.evaluate(el => el.contains(document.activeElement))).toBe(false);

    // The × closes the pane and hands focus back to the rail; the agenda stays.
    await pane.getByRole('button', { name: 'Close Scratchpad' }).click();
    await expect(pane).toBeHidden();
    await expect(toggle).toBeFocused();
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await expect(calendar).toBeVisible();
    await toggle.click();
    await expect(editor).toContainText(line);
    await toggle.click();
    await expect(pane).toBeHidden();
  } finally {
    await page.request.put('/api/notes/global', { data: { content: original } });
  }
});

test('a fold keeps the clicked row where it was, and a tier folds only its own project run', async ({ page, baseURL }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  // The panel's layout switch (panel-design.ts) takes a row above the list, so the
  // labels under test need a taller window to start in view with 40px to spare.
  await page.setViewportSize({ width: 1280, height: 900 });
  // First boot only: an older build's fold record (one set shared by every tier) with
  // Meadowlark folded, and every tier open so the panel has room to scroll. A reload
  // keeps whatever the test saved.
  await page.addInitScript(() => {
    if (sessionStorage.getItem('fold-anchor-seeded')) return;
    sessionStorage.setItem('fold-anchor-seeded', '1');
    localStorage.setItem('walnut-todo-collapsed-projs', JSON.stringify(['Meadowlark']));
    localStorage.setItem('walnut-todo-collapsed-sections', '[]');
  });
  const now = new Date().toISOString();
  const task = (id: string, project: string, extra: Record<string, unknown> = {}) => ({
    id, title: `Fold ${id}`, project, status: 'todo', phase: 'TODO', priority: 'none', source: 'local',
    created_at: now, updated_at: now, description: '', summary: '', note: '', subtasks: [], ...extra,
  });
  const range = (prefix: string, n: number) => Array.from({ length: n }, (_, i) => `${prefix}${i + 1}`);
  // The same two projects in Focus, Satellite and a custom tier (Later), a folder in Satellite, a folder with
  // one member pinned in Focus and two in the list, and the list below.
  const tiers: Record<string, Array<[string, string]>> = {
    focus: [...range('fo', 8).map((id): [string, string] => [id, 'Orchard']), ['fs1', 'Orchard'], ...range('fm', 3).map((id): [string, string] => [id, 'Meadowlark'])],
    satellite: [...range('so', 2).map((id): [string, string] => [id, 'Orchard']), ...range('sg', 3).map((id): [string, string] => [id, 'Orchard']), ...range('sm', 3).map((id): [string, string] => [id, 'Meadowlark'])],
    ct_fold_later: [...range('wo', 6).map((id): [string, string] => [id, 'Orchard']), ...range('wm', 2).map((id): [string, string] => [id, 'Meadowlark'])],
  };
  const folderMembers = range('sg', 3);
  const spanMembers = ['fs1', 'lO1', 'lO2'];
  const groupOf = (id: string) => folderMembers.includes(id) ? 'fold-folder' : spanMembers.includes(id) ? 'fold-span' : undefined;
  await answerTaskList(page, () => {
    const pinned = Object.entries(tiers).flatMap(([tier, rows]) => rows.map(([id, project]) =>
      task(id, project, { pinned: true, focus_tier: tier, ...(groupOf(id) ? { group_id: groupOf(id) } : {}) })));
    const list = ['Orchard', 'Meadowlark', 'Juniper'].flatMap(project => range(`l${project[0]}`, project === 'Juniper' ? 12 : 8)
      .map(id => task(id, project, groupOf(id) ? { group_id: groupOf(id) } : {})));
    return [...pinned, ...list];
  });
  await page.route('**/api/tasks/groups', async route => {
    if (route.request().method() !== 'GET') return route.continue();
    await route.fulfill({ json: { groups: [
      { group_id: 'fold-folder', label: 'Fold folder', member_ids: folderMembers, project: 'Orchard' },
      { group_id: 'fold-span', label: 'Span folder', member_ids: spanMembers, project: 'Orchard' },
    ] } });
  });
  await page.route('**/api/focus/tasks', async route => {
    if (route.request().method() !== 'GET') return route.continue();
    const ids = (tier: string) => tiers[tier].map(([id]) => id);
    await route.fulfill({ json: {
      pinned_tasks: [...ids('focus'), ...ids('satellite'), ...ids('ct_fold_later')], focus_tasks: ids('focus'),
      satellite_tasks: ids('satellite'), wait_tasks: [], custom_tier_tasks: { ct_fold_later: ids('ct_fold_later') },
    } });
  });
  await page.route('**/api/focus/tiers', async route => {
    if (route.request().method() !== 'GET') return route.continue();
    await route.fulfill({ json: { tiers: [{ id: 'ct_fold_later', label: 'Later' }] } });
  });
  await boot(page, baseURL!);
  await expect(navigation(page).locator('[data-task-id="fo1"]')).toBeVisible({ timeout: 30_000 });

  const tier = (id: string) => navigation(page).locator('.todo-pinned-subgroup').filter({ has: page.locator(`[data-navigation-id="${id}"]`) });
  const label = (tierId: string, project: string) => tier(tierId).locator(`.tier-project-label[data-project="${project}"]`).first();
  const card = (id: string) => navigation(page).locator(`.todo-pinned-section [data-task-id="${id}"]`);
  const scroller = navigation(page).locator('.home-navigation-scroll');
  const topOf = (row: ReturnType<typeof label>) => row.evaluate(el => el.getBoundingClientRect().top);
  const frames = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  /** Clicks `target`, waits for `folded` to settle, and returns how far `row` moved on screen. */
  const drift = async (row: ReturnType<typeof label>, click: () => Promise<void>, settled: () => Promise<void>) => {
    // Measured in view, so the click's own scroll-into-view never counts as drift.
    const view = await scroller.evaluate(el => { const r = el.getBoundingClientRect(); return { top: r.top, bottom: r.bottom }; });
    const before = await topOf(row);
    expect(before).toBeGreaterThan(view.top);
    expect(before).toBeLessThan(view.bottom - 40);
    await click();
    await settled();
    await frames();
    const soon = await topOf(row) - before;
    // Nothing may drift once the hold has ended either.
    await page.waitForTimeout(500);
    return { soon, later: await topOf(row) - before };
  };
  const still = { soon: 0, later: 0 };
  const near = (moved: { soon: number; later: number }) => ({ soon: Math.round(moved.soon), later: Math.round(moved.later) });

  // The shared record converted: Meadowlark is still folded in every tier.
  await expect(card('fm1')).toBeHidden();
  await expect(card('sm1')).toBeHidden();
  await expect(card('wm1')).toBeHidden();
  await openListProject(page, 'Juniper');
  await openListProject(page, 'Orchard');
  expect(await scroller.evaluate(el => el.scrollHeight - el.clientHeight)).toBeGreaterThan(300);

  // 1. The report: at the top of the panel, fold Orchard in Satellite by its name. Orchard in
  //    Focus, above it, stays open, so the label does not jump up.
  await scroller.evaluate(el => { el.scrollTop = 0; });
  await frames();
  const satOrchard = label('satellite', 'Orchard');
  expect(near(await drift(satOrchard, () => satOrchard.locator('.tier-project-label-name').click(), () => expect(card('so1')).toBeHidden()))).toEqual(still);
  await expect(card('fo1')).toBeVisible();
  await expect(card('wo1')).toBeVisible();
  expect(near(await drift(satOrchard, () => satOrchard.click(), () => expect(card('so1')).toBeVisible()))).toEqual(still);

  // 2. Opening a run the old shared record folded opens it in that tier only.
  const satMeadowlark = label('satellite', 'Meadowlark');
  expect(near(await drift(satMeadowlark, () => satMeadowlark.click(), () => expect(card('sm1')).toBeVisible()))).toEqual(still);
  await expect(card('fm1')).toBeHidden();
  await expect(card('wm1')).toBeHidden();
  // A scroll the page makes right after a fold is never pulled back.
  expect(await satOrchard.evaluate(async el => {
    const scroller = el.closest('.home-navigation-scroll')!;
    (el as HTMLElement).click();
    scroller.scrollTop = 40;
    for (let i = 0; i < 5; i++) await new Promise(resolve => requestAnimationFrame(resolve));
    return scroller.scrollTop;
  })).toBe(40);
  await expect(card('so1')).toBeHidden();
  await satOrchard.click();
  await expect(card('so1')).toBeVisible();

  // 3. Scrolled into the middle, every kind of fold row keeps its place: a tier heading, a
  //    fold picked from its menu, a folder, and a project label's right-click menu.
  const scrollTo = async (row: ReturnType<typeof label>, y: number) => {
    await scroller.evaluate((el, dy) => { el.scrollTop += dy; }, await topOf(row) - y);
    await frames();
  };
  const satHeading = heading(page, 'satellite');
  const satOpen = satHeading.locator('.navigation-heading-open');
  await scrollTo(satHeading, 300);
  expect(await scroller.evaluate(el => el.scrollTop)).toBeGreaterThan(100);
  expect(near(await drift(satHeading, () => satOpen.click(), () => expect(card('so1')).toHaveCount(0)))).toEqual(still);
  expect(near(await drift(satHeading, () => satOpen.click(), () => expect(card('so1')).toBeVisible()))).toEqual(still);
  expect(near(await drift(satHeading, async () => {
    await satHeading.getByRole('button', { name: 'Satellite menu' }).click();
    await page.locator('.wn-context-menu').getByRole('menuitem', { name: 'Collapse Satellite' }).click();
  }, () => expect(card('so1')).toHaveCount(0)))).toEqual(still);
  expect(near(await drift(satHeading, () => satOpen.click(), () => expect(card('so1')).toBeVisible()))).toEqual(still);

  const folder = tier('satellite').locator('.task-group-chip[data-group-id="fold-folder"]');
  await scrollTo(folder, 360);
  expect(near(await drift(folder, () => folder.locator('.task-group-chip-label').click(), () => expect(card('sg1')).toBeHidden()))).toEqual(still);
  expect(near(await drift(folder, () => folder.getByRole('button', { name: 'Expand folder' }).click(), () => expect(card('sg1')).toBeVisible()))).toEqual(still);

  await scrollTo(satOrchard, 320);
  expect(near(await drift(satOrchard, async () => {
    await satOrchard.click({ button: 'right' });
    await page.locator('.wn-context-menu').getByRole('menuitem', { name: 'Collapse project' }).click();
  }, () => expect(card('so1')).toBeHidden()))).toEqual(still);
  await expect(card('fo1')).toBeAttached();
  expect(await card('fo1').evaluate(el => getComputedStyle(el).display)).not.toBe('none');
  await expect(card('wo1')).toBeVisible();

  // A folder shown in two places folds only where it was clicked: its Focus copy, above
  // the list, stays open. (It sits at the end of the list, so this is also a fold that
  // shortens the content under the scroll position; see 4.)
  const listRow = (id: string) => navigation(page).locator(`.todo-panel-list [data-task-id="${id}"]`);
  const listFolder = navigation(page).locator('.todo-panel-list .task-group-chip[data-group-id="fold-span"]');
  await scrollTo(listFolder, 360);
  await expect(listRow('lO2')).toBeVisible();
  expect(near(await drift(listFolder, () => listFolder.locator('.task-group-chip-label').click(), () => expect(listRow('lO2')).toBeHidden()))).toEqual(still);
  await expect(card('fs1')).toBeVisible();

  // 4. At the very end of the list, folding a project shortens the content below the
  //    scroll position; the row still stays, and the room that takes drains away as
  //    the user scrolls back up.
  const juniper = navigation(page).locator('.todo-group-project-header').filter({ has: page.locator('.todo-group-project-name', { hasText: /^Juniper$/ }) });
  await scroller.evaluate(el => { el.scrollTop = el.scrollHeight; });
  await frames();
  await expect(listRow('lJ12')).toBeVisible();
  expect(near(await drift(juniper, () => juniper.locator('.todo-group-name-btn').click(), () => expect(listRow('lJ1')).toHaveCount(0)))).toEqual(still);
  const atEnd = await topOf(juniper);
  const box = await scroller.boundingBox();
  await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
  // A wheel's scroll lands over several frames (WebKit applies one in steps), so the room
  // can be gone while the wheel is still moving the list: each read waits for the wheel's
  // whole scroll to land and the scroller to rest.
  const scrollTop = () => scroller.evaluate(el => el.scrollTop);
  const resting = async () => { const was = await scrollTop(); await frames(); return (await scrollTop()) - was; };
  const atEndScroll = await scrollTop();
  await page.mouse.wheel(0, -150);
  await expect.poll(() => topOf(juniper)).toBeGreaterThan(atEnd + 100);
  await expect.poll(async () => atEndScroll - await scrollTop()).toBeGreaterThanOrEqual(149.5);
  await expect.poll(resting).toBe(0);
  const beforeWheel = { top: await topOf(juniper), scroll: await scrollTop() };
  expect(beforeWheel.scroll).toBeGreaterThan(400);
  await page.mouse.wheel(0, -400);
  await expect.poll(() => scroller.evaluate(el => el.style.paddingBottom)).toBe('');
  await expect.poll(async () => beforeWheel.scroll - await scrollTop()).toBeGreaterThanOrEqual(399.5);
  await expect.poll(resting).toBe(0);
  // The rows ride the wheel, nothing else: the scroller moved by the wheel alone (a clamp
  // when the room went would add to it), the row moved with it, and nothing moves after.
  const settled = await topOf(juniper);
  expect(Math.round(beforeWheel.scroll - await scrollTop())).toBe(400);
  expect(Math.round(settled - beforeWheel.top)).toBe(400);
  await frames();
  expect(Math.abs(await topOf(juniper) - settled)).toBeLessThan(1);

  // 5. The folds are saved per place, and the old shared record is left for older builds.
  await page.reload();
  await expect(navigation(page).locator('[data-task-id="fo1"]')).toBeVisible({ timeout: 30_000 });
  await expect(card('sm1')).toBeVisible();
  await expect(card('fm1')).toBeHidden();
  await expect(card('so1')).toBeHidden();
  await expect(card('fo1')).toBeVisible();
  await expect(card('fs1')).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('walnut-todo-collapsed-projs'))).toBe(JSON.stringify(['Meadowlark']));
  await page.screenshot({ path: `${SHOTS}/v2/fold/${test.info().project.name}-after-reload.png`, clip: { x: 0, y: 0, width: 700, height: 840 } });
  expect(errors).toEqual([]);
});

test('headings stay stacked at the top while the list scrolls, and hand over to the next one', async ({ page, baseURL }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  // One column holds the fixture session whose task (pw-task-store-sync) the routes place: deep
  // in a custom tier (Later) first, then in the Projects list. Every section starts open.
  const located = 'pw-task-store-sync';
  await page.addInitScript(() => {
    sessionStorage.setItem('open-walnut-home-session-columns', JSON.stringify([{ id: 'pw-store-sync-session', locked: true }]));
    if (sessionStorage.getItem('sticky-seeded')) return;
    sessionStorage.setItem('sticky-seeded', '1');
    localStorage.setItem('walnut-todo-collapsed-sections', '[]');
  });
  let where = 'ct_sticky_later';
  const now = new Date().toISOString();
  const task = (id: string, project: string, extra: Record<string, unknown> = {}) => ({
    id, title: `Sticky ${id}`, project, status: 'todo', phase: 'TODO', priority: 'none', source: 'local',
    created_at: now, updated_at: now, description: '', summary: '', note: '', subtasks: [], ...extra,
  });
  const range = (prefix: string, n: number) => Array.from({ length: n }, (_, i) => `${prefix}${i + 1}`);
  const run = (ids: string[], project: string) => ids.map((id): [string, string] => [id, project]);
  const tiers = (): Record<string, Array<[string, string]>> => ({
    focus: [...run(range('fo', 6), 'Orchard'), ...run(range('fm', 4), 'Meadowlark')],
    satellite: [...run(range('so', 8), 'Orchard'), ...run(range('sm', 30), 'Meadowlark')],
    ct_sticky_later: [...run(range('wo', 6), 'Orchard'), ...(where === 'ct_sticky_later' ? run([located], 'Orchard') : []), ...run(range('wm', 4), 'Meadowlark')],
  });
  await answerTaskList(page, () => {
    const pinned = Object.entries(tiers()).flatMap(([tier, rows]) => rows.map(([id, project]) =>
      task(id, project, { pinned: true, focus_tier: tier, ...(id === located ? { session_ids: ['pw-store-sync-session'] } : {}) })));
    const list = [
      ...range('lO', 8).map(id => task(id, 'Orchard')),
      ...range('lJ', 12).map(id => task(id, 'Juniper')),
      ...range('lW', 28).map(id => task(id, 'Willow')),
      ...range('lY', 20).map(id => task(id, 'Yarrow')),
      // Updated longest ago, so it is Juniper's last row.
      ...(where === '' ? [task(located, 'Juniper', { session_ids: ['pw-store-sync-session'], updated_at: '2026-01-01T00:00:00.000Z' })] : []),
    ];
    return [...pinned, ...list];
  });
  await page.route('**/api/focus/tasks', async route => {
    if (route.request().method() !== 'GET') return route.continue();
    const ids = (tier: string) => tiers()[tier].map(([id]) => id);
    await route.fulfill({ json: {
      pinned_tasks: [...ids('focus'), ...ids('satellite'), ...ids('ct_sticky_later')], focus_tasks: ids('focus'),
      satellite_tasks: ids('satellite'), wait_tasks: [], custom_tier_tasks: { ct_sticky_later: ids('ct_sticky_later') },
    } });
  });
  await page.route('**/api/focus/tiers', async route => {
    if (route.request().method() !== 'GET') return route.continue();
    await route.fulfill({ json: { tiers: [{ id: 'ct_sticky_later', label: 'Later' }] } });
  });
  await boot(page, baseURL!);
  await expect(navigation(page).locator('[data-task-id="fo1"]')).toBeVisible({ timeout: 30_000 });
  for (const project of ['Juniper', 'Orchard', 'Willow', 'Yarrow']) await openListProject(page, project);

  const scroller = navigation(page).locator('.home-navigation-scroll');
  const tier = (id: string) => navigation(page).locator('.todo-pinned-subgroup').filter({ has: page.locator(`[data-navigation-id="${id}"]`) });
  const label = (tierId: string, project: string) => tier(tierId).locator(`.tier-project-label[data-project="${project}"]`).first();
  const card = (id: string) => navigation(page).locator(`[data-task-id="${id}"]`).first();
  const header = (project: string) => navigation(page).locator('.todo-group-project-header').filter({ has: page.locator('.todo-group-project-name', { hasText: new RegExp(`^${project}$`) }) });
  const frames = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  /** Where an element shows, in px below the top of the scrolling list. */
  const offset = (el: ReturnType<typeof card>) => el.evaluate(node => {
    const list = node.closest('.home-navigation-scroll')!;
    return Math.round(node.getBoundingClientRect().top - list.getBoundingClientRect().top);
  });
  /** Scrolls until `el` (never a stuck heading) sits `y` px below the top. */
  const scrollTo = async (el: ReturnType<typeof card>, y: number) => {
    await scroller.evaluate((list, dy) => { list.scrollTop += dy; }, await offset(el) - y);
    await frames();
  };
  /** What the user sees in the three heading slots at the top: section, tier, project. */
  const stack = () => scroller.evaluate(list => {
    const box = list.getBoundingClientRect();
    return [13, 39, 65].map(dy => {
      const hit = document.elementFromPoint(box.left + 60, box.top + dy);
      const nav = hit?.closest('[data-navigation-id]');
      if (nav) return nav.getAttribute('data-navigation-id');
      const tierLabel = hit?.closest('.tier-project-label');
      if (tierLabel) return `label:${tierLabel.getAttribute('data-project')}`;
      const listHeader = hit?.closest('.todo-group-project-header');
      if (listHeader) return `header:${listHeader.querySelector('.todo-group-project-name')?.textContent}`;
      const row = hit?.closest('[data-task-id]');
      return row ? `row:${row.getAttribute('data-task-id')}` : 'none';
    });
  });
  const settle = async () => { await frames(); await page.waitForTimeout(400); };
  const shot = async (name: string) => {
    const box = await navigation(page).boundingBox();
    await page.screenshot({ path: `${SHOTS}/v2/sticky/${test.info().project.name}-${name}.png`, clip: { x: box!.x, y: box!.y, width: box!.width, height: 360 } });
  };

  // 1. More air as the level goes up: 12px above a project, 24px above a tier, 36px above the
  //    second section. Measured as drawn, from the last row above to the heading (a project
  //    label also keeps the 2px its tier's rows are spaced by).
  await scroller.evaluate(list => { list.scrollTop = 0; });
  await frames();
  const gaps = await navigation(page).evaluate(nav => {
    const box = (el: Element | null) => el!.getBoundingClientRect();
    const groups = [...nav.querySelectorAll('.todo-pinned-subgroup')];
    const lastRow = (group: Element) => [...group.querySelectorAll('[data-task-id]')].at(-1)!;
    const meadowlark = groups[0].querySelector('.tier-project-label[data-project="Meadowlark"]')!;
    return {
      project: Math.round(box(meadowlark).top - box(meadowlark.previousElementSibling).bottom),
      tier: Math.round(box(groups[1]).top - box(lastRow(groups[0])).bottom),
      section: Math.round(box(nav.querySelector('.todo-tasks-header')).top - box(lastRow(groups.at(-1)!)).bottom),
    };
  });
  expect(gaps).toEqual({ project: 14, tier: 24, section: 36 });

  // 2. Deep in a tier's project run: Pinned, the tier and the project stay stacked on top,
  //    each 26px under the last, and the rows pass under them.
  await scrollTo(card('so7'), 200);
  expect(await stack()).toEqual(['pinned', 'satellite', 'label:Orchard']);
  expect([await offset(heading(page, 'pinned')), await offset(heading(page, 'satellite')), await offset(label('satellite', 'Orchard'))]).toEqual([0, 26, 52]);
  await shot('tier-run');
  // The next project in the tier takes over the project slot.
  await scrollTo(card('sm7'), 200);
  expect(await stack()).toEqual(['pinned', 'satellite', 'label:Meadowlark']);
  // At the tier's end its heading is pushed up by its own box, never over the next tier.
  await scrollTo(tier('ct_sticky_later'), 60);
  const push = await tier('satellite').evaluate(group => ({
    heading: Math.round(group.querySelector('.todo-pinned-subgroup-heading')!.getBoundingClientRect().bottom),
    group: Math.round(group.getBoundingClientRect().bottom),
  }));
  expect(push.heading).toBe(push.group);
  expect(await offset(heading(page, 'ct_sticky_later'))).toBe(60);
  await scrollTo(card('wo6'), 150);
  expect(await stack()).toEqual(['pinned', 'ct_sticky_later', 'label:Orchard']);

  // 3. In the Projects list: Projects, then the project.
  await scrollTo(card('lJ9'), 200);
  expect((await stack()).slice(0, 2)).toEqual(['tasks', 'header:Juniper']);
  expect([await offset(heading(page, 'tasks')), await offset(header('Juniper'))]).toEqual([0, 26]);
  await shot('list-run');
  // List rows reach into the left gutter; beside a stuck heading the gutter is the heading's,
  // so a click there never lands on a row hidden under it.
  expect(await scroller.evaluate(list => {
    const box = list.getBoundingClientRect();
    return [13, 39].map(dy => {
      const hit = document.elementFromPoint(box.left + 3, box.top + dy);
      return hit?.closest('[data-navigation-id]')?.getAttribute('data-navigation-id')
        ?? (hit?.closest('.todo-group-project-header') ? 'header' : hit?.closest('[data-task-id]') ? 'row' : 'none');
    });
  })).toEqual(['tasks', 'header']);

  // 4. Folding a stuck heading brings its own place to where it showed, so what follows it
  //    is right under it instead of sliding up beneath it. Unfolding shows its rows there.
  await scrollTo(card('so7'), 200);
  await label('satellite', 'Orchard').locator('.tier-project-label-name').click();
  await expect(card('so1')).toBeHidden();
  await settle();
  expect(await offset(label('satellite', 'Orchard'))).toBe(52);
  // A tier's rows and labels sit 2px apart, plus a label's own 12px.
  expect(await offset(label('satellite', 'Meadowlark'))).toBe(52 + 26 + 2 + 12);
  await label('satellite', 'Orchard').locator('.tier-project-label-name').click();
  await expect(card('so1')).toBeVisible();
  await settle();
  expect([await offset(label('satellite', 'Orchard')), await offset(card('so1'))]).toEqual([52, 52 + 26 + 2]);

  await scrollTo(card('sm7'), 200);
  const satOpen = heading(page, 'satellite').locator('.navigation-heading-open');
  await satOpen.click();
  await expect(card('so1')).toHaveCount(0);
  await settle();
  expect([await offset(heading(page, 'satellite')), await offset(heading(page, 'ct_sticky_later'))]).toEqual([26, 26 + 26 + 24]);
  await satOpen.click();
  await expect(card('so1')).toBeVisible();
  await settle();
  expect(await offset(heading(page, 'satellite'))).toBe(26);

  // Opening a stuck heading's menu folds nothing, so nothing moves.
  await scrollTo(card('sm7'), 200);
  const before = await scroller.evaluate(list => list.scrollTop);
  await heading(page, 'satellite').getByRole('button', { name: 'Satellite menu' }).click();
  await expect(page.locator('.wn-context-menu')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('.wn-context-menu')).toHaveCount(0);
  await settle();
  expect(await scroller.evaluate(list => list.scrollTop)).toBe(before);

  await scrollTo(card('lJ9'), 200);
  await header('Juniper').locator('.todo-group-name-btn').click();
  await expect(card('lJ1')).toHaveCount(0);
  await settle();
  expect(await offset(header('Juniper'))).toBe(26);
  await header('Juniper').locator('.todo-group-name-btn').click();
  await expect(card('lJ1')).toBeVisible();
  await settle();
  expect(await offset(header('Juniper'))).toBe(26);

  // A drag's start redraws the pinned area (every tier becomes a drop target). With the Later tier's
  // heading stuck, the rows under the pointer stay put.
  const press = async (el: ReturnType<typeof card>) => {
    const box = (await el.boundingBox())!;
    await page.mouse.move(box.x + box.width * 0.4, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.4 + 12, box.y + box.height / 2, { steps: 4 });
    return box;
  };
  const cancelDrag = async () => { await page.keyboard.press('Escape'); await page.mouse.up(); await settle(); };
  await scrollTo(card('wm3'), 300);
  expect((await stack())[1]).toBe('ct_sticky_later');
  const laterBefore = await offset(tier('ct_sticky_later'));
  await press(card('wm3'));
  await expect(page.locator('.todo-pinned-wrapper-dragging')).toHaveCount(1);
  await frames();
  expect(await offset(tier('ct_sticky_later'))).toBe(laterBefore);
  await cancelDrag();
  await expect(page.locator('.todo-pinned-wrapper-dragging')).toHaveCount(0);

  // In a list drag, a stuck project header takes a drop only where it is now: dnd-kit moves the
  // boxes it measured at the start along with the scroll, which would slide the stuck header's
  // box down over the rows it covers.
  // Willow's place in the list 200px above the top, and a row of it in the middle to grab.
  const willowAt = () => header('Willow').evaluate(node => {
    const el = node as HTMLElement;
    const list = el.closest('.home-navigation-scroll')!;
    el.style.position = 'static';
    const top = el.getBoundingClientRect().top - list.getBoundingClientRect().top;
    el.style.position = '';
    return Math.round(top);
  });
  await scroller.evaluate((list, dy) => { list.scrollTop += dy; }, await willowAt() + 200);
  await frames();
  expect((await stack())[1]).toBe('header:Willow');
  const middle = await scroller.evaluate(list => {
    const box = list.getBoundingClientRect();
    return document.elementFromPoint(box.left + 120, box.top + 450)?.closest('[data-task-id]')?.getAttribute('data-task-id');
  });
  expect(middle).toMatch(/^lW/);
  const grabbed = await press(card(middle!));
  await expect(page.locator('.drag-overlay-item')).toBeVisible();
  await scroller.evaluate(list => { list.scrollTop -= 140; });
  await frames();
  const listY = (await scroller.boundingBox())!.y;
  await page.mouse.move(grabbed.x + grabbed.width * 0.4, listY + 26 + 140 + 13, { steps: 8 });
  await frames();
  expect(await offset(header('Willow'))).toBe(26);
  await expect(header('Willow')).not.toHaveClass(/header-drop-active/);
  await cancelDrag();

  // 5. A single tier and the Projects view have no section or tier heading above their rows,
  //    so a project heading sticks at the very top of the list that scrolls there.
  const within = (el: ReturnType<typeof card>, list: string) => el.evaluate((node, list) =>
    Math.round(node.getBoundingClientRect().top - node.closest(list)!.getBoundingClientRect().top), list);
  const scrollWithin = async (el: ReturnType<typeof card>, list: string, y: number) => {
    const dy = await within(el, list) - y;
    await navigation(page).locator(list).first().evaluate((node, dy) => { node.scrollTop += dy; }, dy);
    await frames();
  };
  const topOfList = (list: string) => navigation(page).locator(list).first().evaluate(node => {
    const box = node.getBoundingClientRect();
    const hit = document.elementFromPoint(box.left + 60, box.top + 13);
    const project = hit?.closest('.tier-project-label, .todo-group-project-header');
    return project?.getAttribute('data-project') ?? project?.querySelector('.todo-group-project-name')?.textContent ?? 'none';
  });
  await chooseViewOption(page, 'satellite');
  // The view switch is a transition: wait for the single tier to own the panel before
  // scrolling, or the scroll lands on the stacked view's first tier list.
  await expect(navigation(page).locator('.todo-pinned-wrapper-solo')).toBeVisible();
  // With the status sections on (the fixture has waiting and completed tasks), a single
  // tier keeps its natural height and the panel scrolls it with the sections, as All does
  // (status-sections.css): the panel's scroller is the list that scrolls there.
  const soloList = await navigation(page).locator('.todo-pinned-wrapper-sectioned').count()
    ? '.home-navigation-scroll' : '.todo-pinned-list-scroll';
  await scrollWithin(card('sm10'), soloList, 250);
  expect(await within(navigation(page).locator('.tier-project-label[data-project="Meadowlark"]'), soloList)).toBe(0);
  expect(await topOfList(soloList)).toBe('Meadowlark');
  await chooseViewOption(page, 'tasks');
  await scrollWithin(card('lJ9'), '.todo-panel-list', 200);
  expect(await within(header('Juniper'), '.todo-panel-list')).toBe(0);
  expect(await topOfList('.todo-panel-list')).toBe('Juniper');
  await chooseViewOption(page, 'all');
  await expect(heading(page, 'pinned')).toBeVisible();

  // 6. Locate lands a row below the stuck headings, never under them: a tier card, then a
  //    list row. Both start hidden under the stack.
  const locatePanel = page.locator('.main-page-session-column [data-session-id="pw-store-sync-session"]');
  const locate = { click: () => locateFromHeader(locatePanel) };
  const shown = (el: ReturnType<typeof card>) => el.evaluate(node => {
    const list = node.closest('.home-navigation-scroll')!.getBoundingClientRect();
    const r = node.getBoundingClientRect();
    return r.top - list.top >= 78 - 0.5 && r.bottom <= list.bottom + 0.5;
  });
  const tierCard = navigation(page).locator(`.todo-pinned-section [data-task-id="${located}"]`);
  await scrollTo(tierCard, 54);
  expect((await stack())[2]).toBe('label:Orchard');
  await locate.click();
  await expect(tierCard).toHaveClass(/todo-pinned-card-active/);
  await expect.poll(() => shown(tierCard)).toBe(true);

  where = '';
  await page.reload();
  await expect(navigation(page).locator('[data-task-id="fo1"]')).toBeVisible({ timeout: 30_000 });
  const row = navigation(page).locator(`.todo-panel-list [data-task-id="${located}"]`);
  await expect(row).toBeVisible();
  await scrollTo(row, 30);
  expect((await stack())[1]).toBe('header:Juniper');
  await locate.click();
  await expect(row).toHaveClass(/task-focused/);
  await expect.poll(() => shown(row)).toBe(true);
  expect(errors).toEqual([]);
});
