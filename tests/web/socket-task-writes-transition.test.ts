/**
 * Task writes that arrive over the socket (another client's, an agent's) are drawn as a React
 * transition, never as one synchronous render (web/src/hooks/useTasks.ts setTasksFromServer).
 *
 * 2026-12-08: one unrelated task write on /org was a single 306 to 343 ms render (Chromium, 4x CPU
 * throttle, 1,169 tasks), and the Mac app logged 768 main-thread blocks of 250 to 500 ms in two
 * days, the key presses and sends behind them over their budgets. A transition renders in slices a
 * key press or a paint can get between.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const src = fs.readFileSync(path.join(__dirname, '../../web/src/hooks/useTasks.ts'), 'utf8')

/** The body of one `useEvent('<name>', ...)` handler: up to the next handler or the end. */
function handler(name: string): string {
  const at = src.indexOf(`useEvent('${name}'`)
  expect(at, `useTasks.ts handles ${name}`).toBeGreaterThan(-1)
  const next = src.indexOf('useEvent(', at + 10)
  return src.slice(at, next < 0 ? undefined : next)
}

describe('socket task writes render as a transition', () => {
  // setServerList: the list's setter for what the server sent (setTasks counts a write as the page's own).
  it('setTasksFromServer writes the list inside startTransition', () => {
    expect(src).toMatch(/const setTasksFromServer = [\s\S]{0,300}?startTransition\(\(\) => \{\s*setServerList\(/)
  })

  // Every socket event of the task list that writes rows (a new one joins this list).
  for (const name of ['task:created', 'task:updated', 'task:completed', 'task:deleted']) {
    it(`${name} writes the list through setTasksFromServer only`, () => {
      const body = handler(name)
      expect(body).toContain('setTasksFromServer(')
      expect(body, `${name} writes the list directly: a synchronous render of the whole page`).not.toMatch(/(^|[^\w])(setTasks|setServerList)\(/)
    })
  }
})
