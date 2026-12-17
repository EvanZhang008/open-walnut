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
