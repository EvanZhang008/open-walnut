/**
 * A browser spec reaches a task's row from Home's task search through
 * tests/e2e/browser/home-search-open.ts (`taskRowFromSearch`, `openSessionFromTaskSearch`), which
 * types the query again until the page drew the row and waits as long as a loaded machine needs.
 *
 * 2026-12-16: ask-about-this-focus.spec.ts failed all four tests on its first step. The server
 * answered the task list in 22 ms and the search in 70 ms, the page (load 138) still read
 * "Loading tasks..." 15 s later, and the spec typed once and waited once. Over a hundred specs
 * opened a session the same way, each with its own wait; they use the shared open now.
 *
 * Read from the source: a click on a row's title (`.todo-item-title`) within a few lines of the
 * spec's own typing into the task search is an open of its own. The ones that exist today (a
 * scoped row, a `.last()`, a spec about the search itself) are counted here and may only fall:
 * move a spec to home-search-open.ts, then lower its count. A new file is not on the list.
 *
 * The row the shared open returns is a search hit, and Home after it is not the Home a spec may
 * remember (2026-12-17, session-cron-supervision.spec.ts, two tests red on every run):
 *  - a hit with its project line lays its parts out in its content box and its title row is
 *    display: contents (web/src/styles/row-pills.css): the title row has no box, so its
 *    boundingBox() is null and a scrollWidth check on it reads 0 <= 1 whatever the row does;
 *  - the task panel draws no Tasks or Projects tab: Projects is picked from Display and the tab
 *    bar is off by default (web/src/components/tasks/tab-bar-model.ts), so a click on a page-wide
 *    `getByRole('tab', { name: /^Tasks/ })` waits out the test.
 * Neither may come back: a spec measures a hit by `.todo-item-content` (or reaches a list row
 * without the search) and picks a view with presetPanelView or selectSection
 * (tests/e2e/browser/todo-panel-helpers.ts). The same title-row reads in a spec that types into
 * the search itself count too; the one left is pinned in TITLE_ROW_PINNED and may only fall.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const DIR = path.resolve(__dirname, '../e2e/browser')
const HELPER = 'home-search-open.ts'

/** Opens of a spec's own per file, as of 2026-12-17. Counts only fall. */
const PINNED: Record<string, number> = {
  'codex-status-parity.spec.ts': 1,
  'filter-bar-board-entry.spec.ts': 2,
  'held-notes-visible.spec.ts': 1,
  'pr-status-pill.spec.ts': 1,
  'session-reader-line-anchor.spec.ts': 1,
  'session-reader-split.spec.ts': 1,
  'session-save-for-later.spec.ts': 1,
  'task-tags-key-value.spec.ts': 1,
  'thread-id-links.spec.ts': 1,
  'voice-selection-helpers.ts': 1,
}

/** The spec's own typing into Home's task search: on the field's locator, or on a variable named for it. */
const TYPES_IN_SEARCH = /\.todo-search-input['"`]\)\s*\.(?:fill|type|pressSequentially)\(|\bsearch\w*\.(?:fill|type|pressSequentially)\(/
/** How many lines above a title click the typing counts as the same open. */
const WINDOW = 12

/** The clicks on a row's title that follow the file's own typing into the task search. */
export function ownOpens(text: string): number {
  const lines = text.split('\n')
  let n = 0
  lines.forEach((line, i) => {
    if (!line.includes('todo-item-title') || !line.includes('.click(')) return
    if (TYPES_IN_SEARCH.test(lines.slice(Math.max(0, i - WINDOW), i + 1).join('\n'))) n++
  })
  return n
}

/** The file reaches rows through the task search (the shared open or its own typing), so the rows it measures are search hits. */
const USES_SHARED_OPEN = /\b(?:taskRowFromSearch|openSessionFromTaskSearch)\(/
const REACHES_ROWS_BY_SEARCH = (text: string): boolean => USES_SHARED_OPEN.test(text) || TYPES_IN_SEARCH.test(text)
const TITLE_ROW = String.raw`\.locator\(\s*['"\`]\.todo-item-title-row['"\`]\s*\)`
/** A box read straight off a title row's locator. */
const MEASURES_TITLE_ROW = new RegExp(`${TITLE_ROW}(?:\\s*\\.(?:first|last|nth)\\([^)]*\\))*\\s*\\.(?:boundingBox|evaluate|evaluateAll)\\(`, 'g')
/** A variable that holds a title row's locator. */
const NAMES_TITLE_ROW = new RegExp(`\\b(?:const|let)\\s+(\\w+)\\s*=\\s*[^\\n;]*${TITLE_ROW}(?:\\s*\\.(?:first|last|nth)\\([^)]*\\))*\\s*(?:[;\\n])`, 'g')

/** Boxes a file reads off `.todo-item-title-row` while its rows come from the task search (search hits). */
export function titleRowMeasures(text: string): number {
  if (!REACHES_ROWS_BY_SEARCH(text)) return 0
  let n = (text.match(MEASURES_TITLE_ROW) ?? []).length
  for (const [, name] of text.matchAll(NAMES_TITLE_ROW)) {
    n += (text.match(new RegExp(`\\b${name}\\s*\\.(?:boundingBox|evaluate|evaluateAll)\\(`, 'g')) ?? []).length
  }
  return n
}

/**
 * Title-row boxes read in a file that types into the search itself, as of 2026-12-17. Counts only fall.
 * task-row-wrap.spec.ts checks the LIST row's wrapping (pills beside a title that fits, under one
 * that does not) on rows it narrows down with the search, so it reads hits, whose title takes a
 * whole line and whose title row has no box: it is red for this reason (known-failures-browser.json,
 * "no clipped or overflowing metadata at 306px") until it reaches its rows as list rows.
 */
const TITLE_ROW_PINNED: Record<string, number> = {
  'task-row-wrap.spec.ts': 1,
}

/** A page-wide tab looked up by a name Home's task panel never draws on its bar. */
const TAB_THE_BAR_NEVER_DRAWS = /\bpage\.getByRole\(\s*['"`]tab['"`]\s*,\s*\{[^}]*\bname:\s*(?:new RegExp\(\s*['"`]\^?|\/\^?|['"`])(?:tasks|projects)\b/gi

/** Page-wide lookups of a Tasks or Projects tab. */
export function missingTabs(text: string): number {
  return (text.match(TAB_THE_BAR_NEVER_DRAWS) ?? []).length
}

function sources(dir: string, prefix = ''): { rel: string; text: string }[] {
  const out: { rel: string; text: string }[] = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name
    if (entry.isDirectory()) out.push(...sources(path.join(dir, entry.name), rel))
    else if (entry.name.endsWith('.ts') && rel !== HELPER) out.push({ rel, text: fs.readFileSync(path.join(dir, entry.name), 'utf8') })
  }
  return out
}

describe('a browser spec reaches a task row from the Home search through home-search-open.ts', () => {
  const counts: Record<string, number> = {}
  for (const f of sources(DIR)) {
    const n = ownOpens(f.text)
    if (n) counts[f.rel] = n
  }

  it('no file opens a row on its own typing beyond the pinned ones', () => {
    const over = Object.entries(counts).filter(([rel, n]) => n > (PINNED[rel] ?? 0)).map(([rel, n]) => `${rel}: ${n} (pinned ${PINNED[rel] ?? 0})`)
    expect(over, 'type the query and get the row with taskRowFromSearch(page, query, taskId), or open the panel with openSessionFromTaskSearch (tests/e2e/browser/home-search-open.ts): a single fill and a single wait fails on a loaded machine').toEqual([])
  })

  it('a pinned count is lowered once its spec moved', () => {
    const stale = Object.entries(PINNED).filter(([rel, n]) => (counts[rel] ?? 0) < n).map(([rel, n]) => `${rel}: ${counts[rel] ?? 0} (pinned ${n})`)
    expect(stale, 'lower these counts in PINNED (remove a file at 0)').toEqual([])
  })

  it('the helper types the query again and waits within a bound', () => {
    const helper = fs.readFileSync(path.join(DIR, HELPER), 'utf8')
    expect(helper).toContain('export async function taskRowFromSearch(')
    expect(helper).toContain('export async function openSessionFromTaskSearch(')
    expect(helper).toContain('.toPass({ timeout: opts.readyMs ?? 30_000 })')
  })

  it('the scanner sees an open of a spec\'s own and leaves the shared one alone', () => {
    const own = [
      "await page.locator('.todo-search-input').fill(SESSION_ID)",
      'const task = page.locator(`.todo-panel-item[data-task-id="${TASK_ID}"]`)',
      'await expect(task).toBeVisible()',
      "await task.locator('.todo-item-title').click()",
    ].join('\n')
    expect(ownOpens(own)).toBe(1)
    const byVariable = [
      "const search = page.locator('.todo-search-input')",
      'await search.fill(SESSION_ID)',
      "await page.locator('.todo-panel-item[data-task-id=\"t-1\"] .todo-item-title').click()",
    ].join('\n')
    expect(ownOpens(byVariable)).toBe(1)
    const shared = [
      "await expect(page.locator('.todo-search-input')).toBeVisible({ timeout: 60_000 })",
      'const task = await taskRowFromSearch(page, SESSION_ID, TASK_ID)',
      "await task.locator('.todo-item-title').click()",
    ].join('\n')
    expect(ownOpens(shared)).toBe(0)
    // A title click far from any typing (a row already on the page) is not an open by search.
    expect(ownOpens(["await search.fill('x')", ...Array.from({ length: WINDOW + 1 }, () => 'await step()'), "await row.locator('.todo-item-title').click()"].join('\n'))).toBe(0)
  })
})

describe('a step after a task search meets the Home the search leaves', () => {
  const files = sources(DIR)

  it('no spec measures the title row of a row it reached through the task search', () => {
    const bad = files.filter((f) => titleRowMeasures(f.text) > (TITLE_ROW_PINNED[f.rel] ?? 0)).map((f) => `${f.rel}: ${titleRowMeasures(f.text)} (pinned ${TITLE_ROW_PINNED[f.rel] ?? 0})`)
    expect(bad, "a search hit's title row is display: contents (row-pills.css), with no box: measure the row by its `.todo-item-content`, or reach a list row without the search").toEqual([])
  })

  it('a pinned title-row count is lowered once its spec moved', () => {
    const byRel = new Map(files.map((f) => [f.rel, f.text]))
    const stale = Object.entries(TITLE_ROW_PINNED).filter(([rel, n]) => titleRowMeasures(byRel.get(rel) ?? '') < n).map(([rel, n]) => `${rel}: ${titleRowMeasures(byRel.get(rel) ?? '')} (pinned ${n})`)
    expect(stale, 'lower these counts in TITLE_ROW_PINNED (remove a file at 0)').toEqual([])
  })

  it('no spec clicks a Tasks or Projects tab on Home', () => {
    const bad = files.filter((f) => missingTabs(f.text) > 0).map((f) => `${f.rel}: ${missingTabs(f.text)}`)
    expect(bad, 'Home draws no Tasks or Projects tab (tab-bar-model.ts): pick the view with presetPanelView or selectSection (todo-panel-helpers.ts), or scope a tab of another surface to its tablist').toEqual([])
  })

  it('the reasons still hold in the product', () => {
    const pills = fs.readFileSync(path.resolve(__dirname, '../../web/src/styles/row-pills.css'), 'utf8')
    expect(pills).toMatch(/\.todo-search-results \.todo-item-content\[data-search-meta\] > \.todo-item-title-row \{\s*display: contents;/)
    const model = fs.readFileSync(path.resolve(__dirname, '../../web/src/components/tasks/tab-bar-model.ts'), 'utf8')
    const start = model.indexOf('const BUILT_IN')
    expect(start, 'tab-bar-model.ts lists the bar\'s tabs in BUILT_IN').toBeGreaterThanOrEqual(0)
    const labels = [...model.slice(start, model.indexOf('];', start)).matchAll(/label: '([^']+)'/g)].map((m) => m[1])
    expect(labels.length).toBeGreaterThan(0)
    expect(labels.filter((label) => /^(?:tasks|projects)$/i.test(label)), 'a Tasks or Projects tab is back on the bar: this guard\'s second rule is out of date').toEqual([])
  })

  it('the scanners see both steps and leave the right ones alone', () => {
    const open = 'const row = await taskRowFromSearch(page, SID, TASK)\n'
    expect(titleRowMeasures(`${open}const titleRow = row.locator('.todo-item-title-row')\nconst box = await titleRow.boundingBox()\nawait titleRow.evaluate((n) => n.scrollWidth)`)).toBe(2)
    expect(titleRowMeasures(`${open}await row.locator('.todo-item-title-row').evaluate((n) => n.clientWidth)`)).toBe(1)
    expect(titleRowMeasures(`${open}const box = await row.locator('.todo-item-content').boundingBox()`)).toBe(0)
    expect(titleRowMeasures(`${open}const line = row.locator('.todo-item-title-row').first()\nawait line.boundingBox()`)).toBe(1)
    // A spec's own typing into the search gives search hits too.
    expect(titleRowMeasures("await search.fill(stamp)\nawait row.locator('.todo-item-title-row').evaluate((n) => n.clientWidth)")).toBe(1)
    // A row the spec found in its own list, with no search, is a list row, whose title row has a box.
    expect(titleRowMeasures("await row.locator('.todo-item-title-row').evaluate((n) => n.clientWidth)")).toBe(0)
    expect(missingTabs("await page.getByRole('tab', { name: /^Tasks(?: \\d+)?$/ }).click()")).toBe(1)
    expect(missingTabs("await page.getByRole('tab', { name: 'Projects' }).click()")).toBe(1)
    expect(missingTabs("await page.getByRole('tab', { exact: true, name: /tasks/i }).click()")).toBe(1)
    expect(missingTabs("await side.getByRole('tab', { name: /^Tasks/ }).click()")).toBe(0)
    expect(missingTabs("await page.getByRole('tab', { name: 'All' }).click()")).toBe(0)
  })
})
