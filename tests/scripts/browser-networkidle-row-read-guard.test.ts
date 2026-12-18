/**
 * A browser spec reads what the task list decides once the board list is in, never on network
 * idle: the task panel's rows, and the numbers the list gives (a status section's count, a tab's
 * count, the cards of a tier counted or read in their order).
 *
 * The console draws in slices after its load (web/src/main.tsx), and the network goes quiet
 * between them. Network idle came 0.9 s before the next slice asked for anything and 3.7 s before
 * the task list was even requested, so model-picker-1m.spec.ts, which gave the row 5 s after idle,
 * failed 30 of 42 runs on a loaded dev host (2026-12-09), and it and model-switch.spec.ts (the same
 * helper) sat in tests/setup/known-failures-browser.json since 2026-10-31. waitForBoardList
 * (home-navigation-helpers.ts) waits for the list itself: the panel, then its spinner gone, in the
 * commit that brings the rows.
 *
 * A number is the worse read of the two. A row read waits for its row; a number is read once, as
 * the page stands, and kept. The first guard here saw rows only, so a section count read right
 * after idle stayed (task-status-and-wait.spec.ts, red on 2026-12-18).
 *
 * That red had a second cause, which no wait for the list cures: a task parked or completed a
 * moment ago is held out of its section for its exit grace (TodoPanel.tsx GRACE_MS, about 3 s; a
 * page that never drew it holds it under Working). The spec parked two tasks through the API,
 * loaded the page and kept Waiting's count as the base of its last check; on a page that loaded
 * inside the grace the base was two short. So a section count kept for a later check is read only
 * after the spec saw a task of its own drawn in a section (showSectionCard, or a wait on
 * statusSectionCard): by then the list is in and what it just moved has arrived.
 *
 * No spec reads rows or such a number right after network idle. The one exception reads rows it
 * already waited for before idle (named below with why); a file's count above its exception fails
 * here.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const DIR = path.resolve(__dirname, '..', 'e2e', 'browser')
const IDLE = /waitForLoadState\(\s*['"]networkidle['"]/
const ROW = /todo-panel-item/
const LIST_WAIT = /waitForBoardList/
/** The helper that reads a status section's count once (status-section-helpers.ts). */
const COUNT_HELPER = /statusSectionCountOf\(/
/** A read made once, as the page stands: nothing retries it. */
const ONE_READ = /\.(?:count|textContent|innerText|allTextContents|allInnerTexts|evaluateAll)\(/
/** What the task list decides the number or the order of: a status section, a tab of the panel, the cards of a tier or of the panel. */
const LIST_THING = /status-?[sS]ection|todo-section-tab|todo-(?:panel|pinned|focus|tier)|tier-project-label-count|data-task-id|tp-row/
const NAMED = /\bconst (\w+) = /

/**
 * Lines of `src` where network idle is followed within 7 lines, with no list wait between, by a
 * read of what the list decides: a task row, a status section's count, or a one-time read
 * (`.count()`, `.textContent()`, `.evaluateAll(...)`) of something the list draws, named on the
 * line or by a locator the lines since idle made.
 */
export function listReadsAfterIdle(src: string): number[] {
  const lines = src.split('\n')
  return lines.flatMap((l, i) => {
    if (!IDLE.test(l)) return []
    const named: string[] = []
    for (const next of lines.slice(i + 1, i + 8)) {
      if (LIST_WAIT.test(next)) return []
      if (ROW.test(next) || COUNT_HELPER.test(next)) return [i + 1]
      if (ONE_READ.test(next) && (LIST_THING.test(next) || named.some((name) => new RegExp(`\\b${name}\\b[^=]*${ONE_READ.source}`).test(next)))) return [i + 1]
      const name = NAMED.exec(next)?.[1]
      if (name && LIST_THING.test(next)) named.push(name)
    }
    return []
  })
}

const TEST_START = /^\s*test(?:\.\w+)?\(/
const KEPT_COUNT = /\bconst \w+ = await statusSectionCountOf\(/
const OWN_CARD = /showSectionCard\(|statusSectionCard\(/

/** Lines of `src` where a status section's count is kept in a name before the same test waited for a card in a section. */
export function keptCountsBeforeOwnCard(src: string): number[] {
  const lines = src.split('\n')
  return lines.flatMap((l, i) => {
    if (!KEPT_COUNT.test(l)) return []
    for (let j = i - 1; j >= 0 && !TEST_START.test(lines[j]!); j--) {
      if (OWN_CARD.test(lines[j]!)) return []
    }
    return [i + 1]
  })
}

/** Files whose idle-then-read lines are not the race, each with why. Expect none new. */
const NOT_THE_RACE: Record<string, { count: number; why: string }> = {
  'home-navigation-density.spec.ts': {
    count: 2,
    why: 'each idle follows a wait for the 61 project headers or a drawn row, so the list is in already; idle only lets the round settle before the next reload or the row-height read',
  },
}

describe('what the task list decides is read once the board list is in', () => {
  const idle = "  await page.waitForLoadState('networkidle')"
  const listWait = '  await waitForBoardList(page)'

  it('finds a row read right after network idle, and passes one after the list wait', () => {
    const row = "  await expect(page.locator('.todo-panel-item', { hasText: 'A task' })).toBeVisible({ timeout: 5000 })"
    expect(listReadsAfterIdle([idle, '', row].join('\n'))).toEqual([1])
    expect(listReadsAfterIdle([idle, listWait, row].join('\n'))).toEqual([])
    expect(listReadsAfterIdle([listWait, row].join('\n'))).toEqual([])
  })

  it('finds a number the list decides read right after network idle: a section count, a tab count, cards counted or read in order', () => {
    const reads = [
      // As task-status-and-wait.spec.ts read its base on 2026-12-18.
      "  const allWaiting = await statusSectionCountOf(page, 'waiting')",
      "  expect(Number((await statusSectionCount(page, 'waiting').textContent())?.trim())).toBeGreaterThanOrEqual(1)",
      "  const shown = await page.locator('.todo-section-tab-count').first().innerText()",
      "  const before = await zone.locator('[data-task-id]').evaluateAll((els) => els.map((el) => el.getAttribute('data-task-id')))",
      "  expect(await page.locator('.todo-pinned-card').count()).toBe(2)",
    ]
    for (const read of reads) {
      expect(listReadsAfterIdle([idle, '', read].join('\n')), read).toEqual([1])
      expect(listReadsAfterIdle([idle, listWait, read].join('\n')), read).toEqual([])
    }
    // The locator made on one line since idle and read on a later one.
    const made = "  const cards = page.locator('.tp-row[data-task-id]')"
    expect(listReadsAfterIdle([idle, made, '  const n = await cards.count()'].join('\n'))).toEqual([1])
    expect(listReadsAfterIdle([idle, made, listWait, '  const n = await cards.count()'].join('\n'))).toEqual([])
    // Not the list's: a part of the page the task list decides nothing of, and a read that waits.
    for (const other of [
      "  if ((await page.locator('.sidebar.collapsed').count()) > 0) await page.locator('.sidebar-collapse-btn').click()",
      "  const text = await page.locator('.session-status').first().textContent()",
      "  await expect(page.locator('[data-task-id=\"a\"]').first()).toBeVisible()",
      "  await expect(statusSectionCount(page, 'waiting')).toHaveText('1')",
    ]) expect(listReadsAfterIdle([idle, other].join('\n')), other).toEqual([])
  })

  it('no browser spec reads task rows, or a number the list decides, right after network idle', () => {
    const files = fs.readdirSync(DIR).filter((f) => f.endsWith('.ts'))
    expect(files.length).toBeGreaterThan(100)
    const over = files.flatMap((f) => {
      const n = listReadsAfterIdle(fs.readFileSync(path.join(DIR, f), 'utf8')).length
      const allowed = NOT_THE_RACE[f]?.count ?? 0
      return n > allowed ? [`${f}: ${n} (allowed ${allowed})`] : []
    })
    expect(over, 'wait for the list with waitForBoardList(page) (home-navigation-helpers.ts) before reading rows or a number the list decides').toEqual([])
  })

  it('each exception still has exactly the lines it names, and says why', () => {
    const stale = Object.entries(NOT_THE_RACE).flatMap(([f, { count: allowed, why }]) => {
      if (why.length < 40) return [`${f}: say why it is not the race`]
      const file = path.join(DIR, f)
      const n = fs.existsSync(file) ? listReadsAfterIdle(fs.readFileSync(file, 'utf8')).length : 0
      return n < allowed ? [`${f}: ${n} (allowed ${allowed}): lower it or drop it`] : []
    })
    expect(stale).toEqual([])
  })

  it('finds a section count kept before the test saw a card of its own in a section, and passes one kept after', () => {
    const start = "test('counts the view', async ({ page }) => {"
    const kept = "  const allWaiting = await statusSectionCountOf(page, 'waiting')"
    const card = "  await showSectionCard(page, 'waiting', parked.id)"
    // As task-status-and-wait.spec.ts kept its base on 2026-12-18: after the list was in, before the grace was over.
    expect(keptCountsBeforeOwnCard([start, listWait, kept].join('\n'))).toEqual([3])
    expect(keptCountsBeforeOwnCard([start, listWait, card, kept].join('\n'))).toEqual([])
    expect(keptCountsBeforeOwnCard([start, "  await expect(statusSectionCard(page, 'working', open)).toBeVisible()", kept].join('\n'))).toEqual([])
    // A card waited for in the test before does not count for this one.
    expect(keptCountsBeforeOwnCard([start, card, '})', start, kept].join('\n'))).toEqual([5])
    // A count read and checked on the spot is not kept.
    expect(keptCountsBeforeOwnCard([start, "  expect(await statusSectionCountOf(page, 'waiting')).toBeGreaterThanOrEqual(1)"].join('\n'))).toEqual([])
  })

  it('no browser spec keeps a status section count before it saw a card of its own in a section', () => {
    const early = fs.readdirSync(DIR).filter((f) => f.endsWith('.ts')).flatMap((f) =>
      keptCountsBeforeOwnCard(fs.readFileSync(path.join(DIR, f), 'utf8')).map((line) => `${f}:${line}`))
    expect(early, 'a task parked or completed a moment ago is held out of its section for about 3 s: show the task the count must hold first (showSectionCard), then keep the count').toEqual([])
  })
})
