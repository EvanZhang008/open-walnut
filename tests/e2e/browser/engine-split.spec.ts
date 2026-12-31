/**
 * The engine split, as a person uses it:
 *   - Settings → Sessions, "Share new tasks": the switch is the master of its entries (off, they are
 *     disabled); switched on, checking two engines shares new tasks and writes `defaults.engine_split`
 *     with the other `defaults` keys kept; unchecking one leaves it "Not yet", and the switch turns it
 *     off and on again with the entries kept.
 *   - Settings → Usage & Costs, "Engines compared": engines are columns, metrics are rows, the
 *     best value of a ranked row is marked, a column with few finished tasks says so, the
 *     project filter asks the server again, and the tasks behind the numbers open their task.
 * The comparison reads a routed fixture at real density (three engines, 60 tasks), like
 * usage-costs.spec.ts; the settings half writes the fixture server's real config.
 * WebKit: `PW_WEBKIT=1 ... --project webkit`.
 */
import { devices, test, expect, type APIRequestContext, type Page } from '@playwright/test'
import path from 'node:path'
import { openSessionsSection } from './engine-settings-helpers'
import { routeCosts } from './usage-costs-fixture'
import { isolateUiPrefs } from './todo-panel-helpers'

if (process.env.PW_WEBKIT) test.use({ browserName: 'webkit', userAgent: devices['Desktop Safari'].userAgent })
test.describe.configure({ mode: 'serial' })
test.setTimeout(120_000)

const SHOTS = path.join(process.env.WALNUT_TASK_DIR || '/tmp', 'shots')

async function serverDefaults(request: APIRequestContext): Promise<Record<string, unknown>> {
  const body = await (await request.get('/api/config')).json() as { config?: { defaults?: Record<string, unknown> } }
  return body.config?.defaults ?? {}
}

function row(key: string, label: string, done: number, extra: Record<string, unknown> = {}) {
  return { key, engine: key.split('|')[0], family: key.split('|')[1], label, done, open: 2, split: 0, medianHours: 3.2, costUsd: done * 40,
    medianCostUsd: 38, tokens: done * 9e7, medianTokens: 8.5e7, reviewsPerTask: 2.4, reviewCostPerTask: 9, crossReviewedShare: 0.5, reviewScore: { function: 8, ux: 7.5, ui: 9 }, scoredDone: done, followUpsPerTask: 1.1, reopens: 2, errored: 1,
    reopenedShare: 0.06, erroredShare: 0.03, partialCost: 0, ...extra }
}

function engines(project: string | null) {
  const rows: Record<string, unknown>[] = [
    row('claude|Claude', 'Claude Code · Claude', project ? 20 : 34, { split: 5 }),
    row('codex|GPT', 'Codex · GPT', 6, { partialCost: 0,  medianHours: 1.9, medianCostUsd: 12.5, medianTokens: 3.1e7, reviewsPerTask: 3.1, reviewCostPerTask: 6.5, followUpsPerTask: 0.6, split: 6, switched: 2, errored: 3, erroredShare: 0.38, noUsageDone: 2, reviewScore: { function: 9, ux: 9, ui: 9.5 } }),
    row('claude|GPT', 'Claude Code · GPT', 3, { medianHours: 5.5, medianCostUsd: 21, reviewsPerTask: 0, followUpsPerTask: 2, reviewScore: null, scoredDone: 0 }),
    // A fourth engine whose model has no price: its cost is a floor and never "cheapest".
    row('opencode|Other', 'OpenCode · Other', 7, { medianCostUsd: null, medianTokens: null, partialCost: 7, noUsage: 7, medianHours: 2.5, reviewsPerTask: 2.9, erroredShare: 0.1 }),
  ]
  const tasks = Array.from({ length: 60 }, (_, i) => ({
    taskId: `t-${i}`, title: i === 0 ? 'Settings: share new tasks between engines and compare them on Usage & Costs' : i === 1 ? `A very long task title ${'that keeps going '.repeat(12)}` : `Task number ${i}`,
    project: i % 3 ? 'Walnut' : 'Walnut Garden', key: rows[i % 3].key, done: i % 7 !== 0, hours: i % 7 ? 1 + i / 4 : null,
    costUsd: 5 + i, tokens: 1e6 * i, reviews: i % 4, reviewCostUsd: (i % 4) * 2, followUps: i % 3, reopens: i % 9 === 0 ? 1 : 0, errored: i % 11 === 0, split: i % 2 === 0, ...(i === 0 ? { score: { function: 9, ux: 8, ui: 9.5 }, scoredBy: 2, scoredFamilies: ['Claude', 'GPT'] } : {}), ...(i === 59 ? { done: false, hours: null, notStarted: true, errored: true } : {}),
  }))
  return { range: { start: null, end: null }, rows, tasks, taskCount: 75, projects: [{ project: 'Walnut', tasks: 40 }, { project: 'Walnut Garden', tasks: 20 }],
    split: { on: true, entries: [{ key: 'claude', label: 'Claude Code · Claude', weight: 1 }, { key: 'codex', label: 'Codex · GPT', weight: 1 }] } }
}

// Opening Settings opens the sidebar, a synced layout pref: keep it to this spec (browser-spec-ratchets).
test.beforeEach(async ({ page }) => { await isolateUiPrefs(page) })

async function openUsage(page: Page) {
  await page.goto('/')
  await expect(page.locator('.app-shell')).toBeVisible({ timeout: 30_000 })
  await page.getByRole('link', { name: 'Settings', exact: true }).click()
  const nav = page.getByTestId('settings-nav-usage')
  await nav.scrollIntoViewIfNeeded()
  await nav.click()
}

test('Share new tasks: the switch governs its entries, two engines share, one leaves it waiting', async ({ page, request }) => {
  const before = await serverDefaults(request)
  const section = await openSessionsSection(page)
  const state = section.getByTestId('engine-split-state')
  await expect(state).toHaveText('Off')
  const boxes = section.locator('input[type="checkbox"][data-testid^="engine-split-"]')
  expect(await boxes.count()).toBeGreaterThanOrEqual(2)
  // Off, the entries are the master's dependents: disabled, with the reason under the switch.
  await expect(boxes.nth(0)).toBeDisabled()
  await expect(section.locator('#engine-split-entries .wn-group-reason')).toHaveText('Switch Share new tasks on to pick the entries it shares between.')
  // Said once: the row's own help names only what happens now.
  await expect(section.getByTestId('engine-split-row')).not.toContainText(/switch on/i)
  // Switched on with no entries, nothing is written: the switch only opens its rows.
  await section.getByTestId('engine-split-switch').click()
  await expect(state).toHaveText('Not yet')
  await expect(boxes.nth(0)).toBeEnabled()
  expect((await serverDefaults(request)).engine_split_off ?? false).toBe(false)
  await boxes.nth(0).check()
  await expect(state).toHaveText('Not yet')
  await boxes.nth(1).check()
  await expect(state).toHaveText('On')
  await expect.poll(async () => ((await serverDefaults(request)).engine_split as unknown[] | undefined)?.length).toBe(2)
  const after = await serverDefaults(request)
  for (const k of ['priority', 'platform', 'project', 'engine']) expect(after[k]).toEqual(before[k])
  await section.getByTestId('engine-split-row').scrollIntoViewIfNeeded()
  await page.screenshot({ path: path.join(SHOTS, `split-settings-${test.info().project.name}.png`), clip: await section.boundingBox().then((b) => b ? { x: b.x, y: b.y, width: Math.min(b.width, 1280), height: Math.min(b.height, 700) } : undefined) })
  await boxes.nth(1).uncheck()
  await expect(state).toHaveText('Not yet')
  await expect.poll(async () => ((await serverDefaults(request)).engine_split as unknown[] | undefined)?.length).toBe(1)
  // An engine on a named model is added in place, checked, and is an entry of its own.
  await section.getByTestId('engine-split-add-model').fill('sonnet')
  await section.getByTestId('engine-split-add-button').click()
  await expect(state).toHaveText('On')
  await expect.poll(async () => (await serverDefaults(request)).engine_split).toEqual(expect.arrayContaining([expect.objectContaining({ model: 'sonnet' })]))
  const added = section.locator('input[type="checkbox"][data-testid$=":sonnet"]')
  await expect(added).toBeChecked()
  await expect(section.getByTestId('engine-split-add-button')).toBeDisabled()
  // Named as its column on Usage & Costs is.
  await expect(section.getByText('Claude Code · Sonnet', { exact: true })).toBeVisible()
  // The switch turns the split off in one step and keeps every entry; switched on, it is back as it was.
  const flag = async () => (await serverDefaults(request)).engine_split_off ?? false
  await section.getByTestId('engine-split-switch').click()
  await expect(state).toHaveText('Off')
  await expect.poll(flag).toBe(true)
  expect(((await serverDefaults(request)).engine_split as unknown[]).length).toBe(2)
  await expect(added).toBeChecked()
  await expect(section.getByTestId('engine-split-row')).toContainText('The entries below are kept')
  await section.getByTestId('engine-split-switch').click()
  await expect(state).toHaveText('On')
  await expect.poll(flag).toBe(false)
  // Clean up: no entries left for the next test.
  await added.uncheck()
  // Unchecked here, it stays listed (unchecked) so it can be checked again.
  await expect(added).not.toBeChecked()
  await boxes.nth(0).uncheck()
  await expect.poll(async () => ((await serverDefaults(request)).engine_split as unknown[] | undefined)?.length).toBe(0)
  // No entries left: still on until switched off here, which writes nothing and disables the rows again.
  await expect(state).toHaveText('Not yet')
  await section.getByTestId('engine-split-switch').click()
  await expect(state).toHaveText('Off')
  await expect(boxes.nth(0)).toBeDisabled()
  expect((await serverDefaults(request)).engine_split_off ?? false).toBe(false)
})

test('Share new tasks, In projects: typed projects are kept beside the other defaults, unchecking the last shares every project', async ({ page, request }) => {
  const before = await serverDefaults(request)
  const section = await openSessionsSection(page)
  const row = section.getByTestId('engine-split-projects')
  await row.scrollIntoViewIfNeeded()
  // Its rows are the switch's: switched on first.
  await section.getByTestId('engine-split-switch').click()
  await expect(row).toContainText('every project')
  const input = section.getByTestId('engine-split-project-input')
  await input.click()
  await page.keyboard.type('Walnut')
  await page.keyboard.press('Enter')
  await expect.poll(async () => (await serverDefaults(request)).engine_split_projects).toEqual(['Walnut'])
  await input.fill('Walnut-Shed')
  await section.getByTestId('engine-split-project-add').click()
  await expect.poll(async () => (await serverDefaults(request)).engine_split_projects).toEqual(['Walnut', 'Walnut-Shed'])
  // A project already listed, in another case, is not added twice.
  await input.fill('walnut')
  await expect(section.getByTestId('engine-split-project-add')).toBeDisabled()
  await input.fill('')
  await expect(row).toContainText('Only tasks in Walnut, Walnut-Shed take turns')
  const after = await serverDefaults(request)
  for (const k of ['priority', 'platform', 'project', 'engine', 'engine_split']) expect(after[k]).toEqual(before[k])
  await page.screenshot({ path: path.join(SHOTS, `split-projects-${test.info().project.name}.png`), clip: await row.boundingBox().then((b) => b ? { x: b.x, y: b.y, width: Math.min(b.width, 1280), height: Math.min(b.height + 90, 400) } : undefined) })
  const walnut = section.getByTestId('split-project-Walnut')
  await walnut.uncheck()
  await expect.poll(async () => (await serverDefaults(request)).engine_split_projects).toEqual(['Walnut-Shed'])
  // Unchecked, it stays listed so a slip is undone with another click.
  await expect(walnut).not.toBeChecked()
  await walnut.check()
  await expect.poll(async () => (await serverDefaults(request)).engine_split_projects).toEqual(['Walnut-Shed', 'Walnut'])
  await walnut.uncheck()
  await section.getByTestId('split-project-Walnut-Shed').uncheck()
  await expect.poll(async () => 'engine_split_projects' in (await serverDefaults(request))).toBe(false)
  await expect(row).toContainText('tasks in every project take turns')
})

test('One engine installed: Default engine is a plain value, Share new tasks keeps its one box disabled until switched on', async ({ page, request }) => {
  // The machine has Claude Code only: every other engine of the catalog reads as not installed.
  await page.route((url) => url.pathname === '/api/engines', async (route) => {
    const res = await route.fetch()
    const body = await res.json() as { engines: Array<{ id: string; availability: Record<string, unknown> }> }
    const engines = body.engines.map((e) => (e.id === 'claude' ? e : { ...e, availability: { ...e.availability, installed: false } }))
    await route.fulfill({ response: res, json: { ...body, engines } })
  })
  const before = await serverDefaults(request)
  const section = await openSessionsSection(page)
  const engine = section.getByTestId('default-engine-row')
  await expect(engine.getByTestId('default-engine-only')).toHaveText('The only engine installed here. A choice shows once another engine is installed.')
  await expect(engine.getByTestId('default-engine-select')).toHaveText('Claude Code')
  await expect(engine.locator('[role="radio"], select')).toHaveCount(0)
  const state = section.getByTestId('engine-split-state')
  const box = section.getByTestId('engine-split-claude')
  await expect(state).toHaveText('Off')
  await expect(box).toBeDisabled()
  await expect(section.getByTestId('engine-split-switch')).toHaveAttribute('aria-controls', 'engine-split-entries')
  await expect(section.locator('#engine-split-entries .wn-group-reason')).toBeVisible()
  await section.getByTestId('engine-split-row').scrollIntoViewIfNeeded()
  await page.screenshot({ path: path.join(SHOTS, `split-one-engine-${test.info().project.name}.png`), clip: await section.boundingBox().then((b) => b ? { x: b.x, y: b.y, width: Math.min(b.width, 1280), height: Math.min(b.height, 700) } : undefined) })
  await section.getByTestId('engine-split-switch').click()
  await expect(state).toHaveText('Not yet')
  await expect(box).toBeEnabled()
  await expect(section.getByTestId('engine-split-row')).toContainText('Check two or more entries below')
  await section.getByTestId('engine-split-switch').click()
  await expect(box).toBeDisabled()
  // Looking and switching with no entries wrote nothing.
  expect(await serverDefaults(request)).toEqual(before)
})

test('Engines compared: engines side by side, the best marked, a project filter, the tasks behind it', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await routeCosts(page)
  const asked: (string | null)[] = []
  let onlyOne = false
  const splitAsked: (string | null)[] = []
  await page.route('**/api/usage/engines**', (route) => {
    const url = new URL(route.request().url())
    const project = url.searchParams.get('project')
    asked.push(project)
    const mode = url.searchParams.get('split')
    splitAsked.push(mode)
    // The server's 'auto': the split is on and assigned 11 tasks here, so it counts only those.
    const json = { ...engines(project), splitOnly: mode === '1' || mode === 'auto', splitTasks: 11, auto: true }
    return route.fulfill({ json: onlyOne ? { ...json, projects: [{ project: 'Walnut', tasks: 40 }] } : json })
  })
  // Update now asks the server to collect; here it answers at once, as a finished collection.
  await page.route('**/api/usage/collect', (route) => route.fulfill({ status: 202, json: { running: false } }))
  await openUsage(page)
  const card = page.getByTestId('usage-engines')
  await card.scrollIntoViewIfNeeded()
  await expect(card.getByTestId('usage-engines-split')).toContainText('New tasks take turns between Claude Code · Claude and Codex · GPT.')
  // The split assigned 11 tasks here (two columns' worth): the card counts only those, a fair test.
  await expect.poll(() => splitAsked.at(-1)).toBe('auto')
  await expect(card.getByTestId('usage-engines-split-only')).toHaveAttribute('aria-checked', 'true')
  await expect(card.getByTestId('usage-engines-bias')).toHaveCount(0)
  await card.getByTestId('usage-engines-all').click()
  await expect.poll(() => splitAsked.at(-1)).toBe(null)
  await expect(card.getByTestId('usage-engines-bias')).toBeVisible()
  const table = card.getByTestId('usage-engines-table')
  await expect(table.locator('thead th')).toHaveText(['', 'Claude Code · Claude', 'Codex · GPT', 'Claude Code · GPTfew', 'OpenCode · Other'])
  const cell = (metric: string, col: number) => table.locator(`tr[data-metric="${metric}"] td`).nth(col)
  await expect(cell('done', 1)).toHaveText('34')
  await expect(cell('time', 2)).toHaveText('1.9 h')
  await expect(cell('time', 2)).toHaveAttribute('data-best', 'true')
  await expect(cell('cost', 2)).toHaveText('$12.50')
  // Its median rests on 4 known costs of 6 finished (2 have no usage): too few to call it cheapest.
  await expect(cell('cost', 2)).not.toHaveAttribute('data-best', 'true')
  await expect(cell('cost', 2)).toHaveAttribute('title', '2 finished tasks with no usage recorded are left out of this median')
  await expect(cell('cost', 4)).toHaveText('-')
  await expect(cell('cost', 4)).toHaveAttribute('data-partial', 'true')
  // No usage recorded for it: its tokens are unknown too, never the "best" zero.
  await expect(cell('tokens', 4)).toHaveText('-')
  await expect(cell('tokens', 4)).toHaveAttribute('title', '7 finished tasks had requests with no token counts recorded: the median leaves those out')
  await expect(cell('tokens', 4)).not.toHaveAttribute('data-best', 'true')
  await expect(cell('switched', 2)).toHaveText('2')
  // "Claude Code · GPT" has 3 finished (few): it is never ranked on any row.
  await expect(table.locator('tr td:nth-child(4)[data-best]')).toHaveCount(0)
  await expect(cell('followups', 2)).toHaveAttribute('data-best', 'true')
  await expect(cell('errored', 2)).toHaveText('38%')
  await expect(cell('errored', 1)).toHaveAttribute('data-best', 'true')
  // Unranked rows (counts) mark nothing.
  await expect(table.locator('tr[data-metric="done"] td[data-best]')).toHaveCount(0)
  // Checked by another company: a share, shown, never a contest.
  await expect(cell('crossreview', 1)).toHaveText('50%')
  // With no reviews there is nothing to show.
  const gptCol = (await table.locator('thead th').allTextContents()).findIndex((h) => h.startsWith('Claude Code · GPT'))
  await expect(cell('crossreview', gptCol)).toHaveText('-')
  await expect(table.locator('tr[data-metric="crossreview"] td[data-best]')).toHaveCount(0)
  // Reviewer score: function · UX · UI medians, higher is better, ranked by the lowest of the three.
  await expect(cell('score', 1).locator('.usage-ec-val')).toHaveText('8 · 7.5 · 9')
  await expect(cell('score', 2).locator('.usage-ec-val')).toHaveText('9 · 9 · 9.5')
  // What the median rests on, under it.
  await expect(cell('score', 2).locator('.usage-ec-cellsub')).toHaveText(/^\d+ of \d+ scored$/)
  await expect(cell('score', 2)).toHaveAttribute('data-best', 'true')
  await expect(cell('score', gptCol)).toHaveText('-')
  // One line on who is ahead where, from the same marks.
  const verdict = card.getByTestId('usage-engines-verdict')
  await expect(verdict).toContainText('Fastest: Codex · GPT')
  // How many reviews and what they cost are counts, never a win: fewer reviews is not better work.
  await expect(verdict).not.toContainText('review rounds')
  await expect(verdict).not.toContainText('Cheapest reviews')
  await expect(table.locator('tr[data-metric="reviews"] td[data-best], tr[data-metric="reviewcost"] td[data-best]')).toHaveCount(0)
  await expect(verdict).toContainText('Fewest errors: Claude Code · Claude')
  await expect(verdict).toContainText('Best reviewed: Codex · GPT')
  await expect(verdict).not.toContainText('too few scored')
  await card.screenshot({ path: path.join(SHOTS, `engines-card-${test.info().project.name}.png`) })

  await card.getByTestId('usage-engines-project').selectOption('Walnut')
  await expect(cell('done', 1)).toHaveText('20')
  expect(asked.at(-1)).toBe('Walnut')
  // A chosen project keeps its filter even when the period holds no other: there is a way back to all.
  onlyOne = true
  await page.getByTestId('usage-period-7d').click()
  await expect(card.getByTestId('usage-engines-project')).toBeVisible()
  await card.getByTestId('usage-engines-project').selectOption('*')
  await expect(cell('done', 1)).toHaveText('34')
  onlyOne = false

  const tasks = card.getByTestId('usage-engines-tasks')
  await expect(tasks.locator('summary')).toHaveText('The latest 60 of the 75 tasks behind these numbers')
  await tasks.locator('summary').click()
  await expect(tasks.locator('tr')).toHaveCount(60)
  await expect(tasks.locator('tr').first()).toContainText('Settings: share new tasks')
  // A long title is cut inside the card: the cost column stays within it.
  const cardBox = (await card.boundingBox())!
  const costBox = (await tasks.locator('tr').nth(1).locator('td.num').boundingBox())!
  expect(costBox.x + costBox.width).toBeLessThanOrEqual(cardBox.x + cardBox.width + 1)
  await expect(tasks.locator('tr').first()).toContainText('Claude Code · Claude')
  // Each task shows its reviewers' latest verdict.
  await expect(tasks.locator('tr').first()).toContainText('scored function 9 · UX 8 · UI 9.5 by Claude + GPT')
  // A task closed after a start that never ran says so, not "open".
  await expect(tasks.locator('tr').nth(59)).toContainText('never started')
  // A task row opens its task from the keyboard too.
  await tasks.locator('tr').first().getByRole('button').focus()
  await expect(tasks.locator('tr').first().getByRole('button')).toBeFocused()
  // Update now reads the comparison again, not only the cost report.
  const before = asked.length
  await page.locator('.usage-refresh-btn').click()
  await expect.poll(() => asked.length).toBeGreaterThan(before)
  // Back to what 'auto' gives (the split's own tasks here): the card follows 'auto' again, not a fixed choice.
  await card.getByTestId('usage-engines-split-only').click()
  await expect.poll(() => splitAsked.at(-1)).toBe('auto')
  await card.getByTestId('usage-engines-defs').locator('summary').click()
  await expect(card.getByTestId('usage-engines-defs')).toContainText('From its first session starting to its first completion.')
  expect(errors).toEqual([])
})

test('Engines compared with the split turned off: its tasks can still be counted alone, and the choice shows', async ({ page }) => {
  await routeCosts(page)
  const modes: (string | null)[] = []
  await page.route('**/api/usage/engines**', (route) => {
    const mode = new URL(route.request().url()).searchParams.get('split')
    modes.push(mode)
    // Off now, so the server's 'auto' counts every task; 11 tasks it assigned while it was on remain.
    return route.fulfill({ json: { ...engines(null), split: { on: false, entries: [] }, splitOnly: mode === '1', splitTasks: 11, auto: false } })
  })
  await openUsage(page)
  const card = page.getByTestId('usage-engines')
  await card.scrollIntoViewIfNeeded()
  await expect(card.getByTestId('usage-engines-split')).toContainText('New tasks all run on the default engine')
  // 'auto' (or the "All tasks" the test before left in view memory): every task, and the choice shows.
  await expect.poll(() => modes.at(-1)).not.toBe('1')
  await expect(card.getByTestId('usage-engines-all')).toHaveAttribute('aria-checked', 'true')
  await card.getByTestId('usage-engines-split-only').click()
  await expect.poll(() => modes.at(-1)).toBe('1')
  await expect(card.getByTestId('usage-engines-split-only')).toHaveAttribute('aria-checked', 'true')
  // Kept across a visit elsewhere: back on the page it still counts the split's tasks, and says so.
  await page.getByRole('link', { name: 'Home', exact: true }).first().click()
  await page.getByRole('link', { name: 'Settings', exact: true }).click()
  await page.getByTestId('settings-nav-usage').click()
  await card.scrollIntoViewIfNeeded()
  await expect(card.getByTestId('usage-engines-split-only')).toHaveAttribute('aria-checked', 'true')
  expect(modes.at(-1)).toBe('1')
  await card.screenshot({ path: path.join(SHOTS, `engines-split-off-${test.info().project.name}.png`) })
})
