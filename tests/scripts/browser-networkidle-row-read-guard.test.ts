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
 * The specs that still read rows right after network idle are counted per file, and the count only
 * goes down: a new one, or one more in a file, fails here. Move a spec to waitForBoardList and lower
 * its number (drop the file at zero).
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

/** What is left of the class on 2026-12-09; it only goes down. */
const ALLOWED: Record<string, number> = {
  'app.spec.ts': 5,
  'code-block-paths.spec.ts': 1,
  'codex-order-parity.spec.ts': 1,
  'completed-archive-lazy-load.spec.ts': 1,
  'diff-compare.spec.ts': 1,
  'failed-mutation-row-resync.spec.ts': 1,
  'folder-collapse-menu.spec.ts': 3,
  'home-column-floors.spec.ts': 1,
  'home-navigation-density.spec.ts': 2,
  'host-network-service-preview.spec.ts': 1,
  'kebab-menu-viewport-fit.spec.ts': 3,
  'overlay-family.spec.ts': 1,
  'pending-move-settings.spec.ts': 2,
  'session-history-archive.spec.ts': 1,
  'session-history-remote.spec.ts': 1,
  'session-live-pills.spec.ts': 1,
  'session-reading-place.spec.ts': 1,
  'session-taskbar.spec.ts': 1,
  'session-transport.spec.ts': 1,
  'sync-indicator.spec.ts': 1,
  'task-parent-ref.spec.ts': 1,
  'task-status-and-wait.spec.ts': 2,
  'task-store-detail-popup-instant.spec.ts': 1,
  'toast-rule.spec.ts': 1,
  'todo-batch-vanish.spec.ts': 2,
  'todo-panel-drag-release.spec.ts': 1,
  'write-op-id.spec.ts': 1,
}

describe('task rows are read once the board list is in', () => {
  it('finds a row read right after network idle, and passes one after the list wait', () => {
    const idle = "  await page.waitForLoadState('networkidle')"
    const row = "  await expect(page.locator('.todo-panel-item', { hasText: 'A task' })).toBeVisible({ timeout: 5000 })"
    expect(rowReadsAfterIdle([idle, '', row].join('\n'))).toEqual([1])
    expect(rowReadsAfterIdle([idle, '  await waitForBoardList(page)', row].join('\n'))).toEqual([])
    expect(rowReadsAfterIdle(['  await waitForBoardList(page)', row].join('\n'))).toEqual([])
  })

  it('no browser spec adds a row read after network idle, and none has more than before', () => {
    const files = fs.readdirSync(DIR).filter((f) => f.endsWith('.ts'))
    expect(files.length).toBeGreaterThan(100)
    const over = files.flatMap((f) => {
      const n = rowReadsAfterIdle(fs.readFileSync(path.join(DIR, f), 'utf8')).length
      return n > (ALLOWED[f] ?? 0) ? [`${f}: ${n} (allowed ${ALLOWED[f] ?? 0})`] : []
    })
    expect(over, 'wait for the list with waitForBoardList(page) (home-navigation-helpers.ts) before reading rows').toEqual([])
  })

  it('the allowance names only files that still need it, at their real count', () => {
    const stale = Object.entries(ALLOWED).flatMap(([f, allowed]) => {
      const file = path.join(DIR, f)
      const n = fs.existsSync(file) ? rowReadsAfterIdle(fs.readFileSync(file, 'utf8')).length : 0
      return n < allowed ? [`${f}: ${n} (allowed ${allowed}): lower it`] : []
    })
    expect(stale).toEqual([])
  })
})
