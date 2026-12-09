/**
 * A browser spec reads the task panel's rows once the board list is in, never on network idle.
 *
 * The console draws in slices after its load (web/src/main.tsx), and the network goes quiet
 * between them. Network idle came 0.9 s before the next slice asked for anything and 3.7 s before
 * the task list was even requested, so model-picker-1m.spec.ts, which gave the row 5 s after idle,
 * failed 30 of 42 runs on a loaded dev host (2026-12-09), and it and model-switch.spec.ts (the same
 * helper) sat in tests/setup/known-failures-browser.json since 2026-10-31. waitForBoardList
 * (home-navigation-helpers.ts) waits for the list itself: the panel, then its spinner gone, in the
 * commit that brings the rows.
 *
 * No spec reads rows right after network idle. The one exception reads rows it already waited
 * for before idle (named below with why); a file's count above its exception fails here.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const DIR = path.resolve(__dirname, '..', 'e2e', 'browser')
const IDLE = /waitForLoadState\(\s*['"]networkidle['"]/
const ROW = /todo-panel-item/
const LIST_WAIT = /waitForBoardList/

/** Lines of `src` where network idle is followed within 7 lines by a task row read, with no list wait between. */
export function rowReadsAfterIdle(src: string): number[] {
  const lines = src.split('\n')
  return lines.flatMap((l, i) => {
    if (!IDLE.test(l)) return []
    for (const next of lines.slice(i + 1, i + 8)) {
      if (LIST_WAIT.test(next)) return []
      if (ROW.test(next)) return [i + 1]
    }
    return []
  })
}

/** Files whose idle-then-row lines are not the race, each with why. Expect none new. */
const NOT_THE_RACE: Record<string, { count: number; why: string }> = {
  'home-navigation-density.spec.ts': {
    count: 2,
    why: 'each idle follows a wait for the 61 project headers or a drawn row, so the list is in already; idle only lets the round settle before the next reload or the row-height read',
  },
}

describe('task rows are read once the board list is in', () => {
  it('finds a row read right after network idle, and passes one after the list wait', () => {
    const idle = "  await page.waitForLoadState('networkidle')"
    const row = "  await expect(page.locator('.todo-panel-item', { hasText: 'A task' })).toBeVisible({ timeout: 5000 })"
    expect(rowReadsAfterIdle([idle, '', row].join('\n'))).toEqual([1])
    expect(rowReadsAfterIdle([idle, '  await waitForBoardList(page)', row].join('\n'))).toEqual([])
    expect(rowReadsAfterIdle(['  await waitForBoardList(page)', row].join('\n'))).toEqual([])
  })

  it('no browser spec reads task rows right after network idle', () => {
    const files = fs.readdirSync(DIR).filter((f) => f.endsWith('.ts'))
    expect(files.length).toBeGreaterThan(100)
    const over = files.flatMap((f) => {
      const n = rowReadsAfterIdle(fs.readFileSync(path.join(DIR, f), 'utf8')).length
      const allowed = NOT_THE_RACE[f]?.count ?? 0
      return n > allowed ? [`${f}: ${n} (allowed ${allowed})`] : []
    })
    expect(over, 'wait for the list with waitForBoardList(page) (home-navigation-helpers.ts) before reading rows').toEqual([])
  })

  it('each exception still has exactly the lines it names, and says why', () => {
    const stale = Object.entries(NOT_THE_RACE).flatMap(([f, { count: allowed, why }]) => {
      if (why.length < 40) return [`${f}: say why it is not the race`]
      const file = path.join(DIR, f)
      const n = fs.existsSync(file) ? rowReadsAfterIdle(fs.readFileSync(file, 'utf8')).length : 0
      return n < allowed ? [`${f}: ${n} (allowed ${allowed}): lower it or drop it`] : []
    })
    expect(stale).toEqual([])
  })
})
