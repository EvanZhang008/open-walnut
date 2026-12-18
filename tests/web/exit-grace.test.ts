/**
 * The task panel's exit grace (web/src/components/tasks/exit-grace.ts): only a task the page drew
 * in the state it leaves is held where it was drawn.
 *
 * 2026-12-18: two tasks parked through the API a second before the page opened were held as
 * Working in their tier for the rest of their 3.15 s window, so the first All view counted Waiting
 * two short and the same view a moment later counted them (task-status-and-wait.spec.ts, red on
 * main). The rule: the first render of a view and the same view once every window has closed (or
 * after its tab is picked again) count the same, unless the page saw the task leave.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import type { Task } from '../../src/core/types'
import { buildStatusSections } from '../../web/src/components/tasks/status-sections'
import { EXIT_GRACE_MS, inCompletionGrace, inParkingGrace, newDrawnStates, noteDrawnStates } from '../../web/src/components/tasks/exit-grace'

const NOW = Date.parse('2026-12-18T15:00:00.000Z')
const ago = (ms: number) => new Date(NOW - ms).toISOString()
let n = 0
const task = (patch: Partial<Task> = {}): Task => ({
  id: `t${++n}`, title: `Task ${n}`, status: 'todo', phase: 'TODO', priority: 'none', project: 'Garden',
  created_at: '2026-10-01T00:00:00.000Z', updated_at: '2026-10-01T00:00:00.000Z', ...patch,
} as Task)
const parked = (msAgo: number) => task({ phase: 'WAITING', phase_changed_at: ago(msAgo), user_status: { state: 'waiting', kind: 'time' } as Task['user_status'] })
const done = (msAgo: number) => task({ phase: 'COMPLETE', status: 'done', completed_at: ago(msAgo) })

/** The panel's sections as TodoPanel builds them: a row in its exit grace stays where it was drawn (Working on a first draw). */
function sectionsAt(tasks: Task[], drawn: ReturnType<typeof newDrawnStates>, now: number) {
  const held = (t: Task) => inCompletionGrace(t, drawn, now) || inParkingGrace(t, drawn, now)
  return buildStatusSections({ scope: tasks, passes: () => true, placeOf: (t) => (held(t) ? 'working' : undefined), splitNotStarted: true })
}

describe('the exit grace holds only a task the page drew before it left', () => {
  it('a task parked or completed before the page ever drew it has no grace', () => {
    const drawn = newDrawnStates()
    expect(inParkingGrace(parked(500), drawn, NOW)).toBe(false)
    expect(inCompletionGrace(done(500), drawn, NOW)).toBe(false)
  })

  it('the first render of a view counts as the same view once every window closed', () => {
    const tasks = [parked(500), parked(900), done(300), task()]
    const first = sectionsAt(tasks, newDrawnStates(), NOW)
    const later = sectionsAt(tasks, newDrawnStates(), NOW + EXIT_GRACE_MS)
    expect(first.waiting.length).toBe(2)
    expect(first.waiting.length).toBe(later.waiting.length)
    expect(first.done.length).toBe(later.done.length)
    expect(first.workingCount).toBe(later.workingCount)
  })

  it('a task the page drew open and saw parked or completed keeps its grace, then leaves', () => {
    const a = task(); const b = task()
    const drawn = newDrawnStates()
    noteDrawnStates(drawn, [a, b])
    const aParked = { ...a, phase: 'WAITING', phase_changed_at: ago(200) } as Task
    const bDone = { ...b, phase: 'COMPLETE', status: 'done', completed_at: ago(200) } as Task
    expect(inParkingGrace(aParked, drawn, NOW)).toBe(true)
    expect(inCompletionGrace(bDone, drawn, NOW)).toBe(true)
    // Noting the new states keeps what the page drew before: the grace lasts its window.
    noteDrawnStates(drawn, [aParked, bDone])
    expect(inParkingGrace(aParked, drawn, NOW + 1_000)).toBe(true)
    expect(sectionsAt([aParked, bDone], drawn, NOW).workingCount).toBe(2)
    expect(sectionsAt([aParked, bDone], drawn, NOW + EXIT_GRACE_MS).waiting.length).toBe(1)
    expect(inParkingGrace(aParked, drawn, NOW + EXIT_GRACE_MS)).toBe(false)
  })

  it('the panel decides its grace only through this module', () => {
    const panel = fs.readFileSync(path.resolve(import.meta.dirname, '../../web/src/components/tasks/TodoPanel.tsx'), 'utf8')
    // No window computed from a stamp alone: such a check holds a task the page never drew.
    expect(panel).not.toMatch(/Date\.now\(\)\s*-\s*new Date\(t\.(completed_at|phase_changed_at)\)/)
    expect(panel).not.toMatch(/const GRACE_MS = \d/)
    expect(panel).toMatch(/inParkingGrace\(t, drawnRef\.current, Date\.now\(\)\)/)
    expect(panel).toMatch(/inCompletionGrace\(t, drawnRef\.current, Date\.now\(\)\)/)
  })
})
