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
import { EXIT_GRACE_MS, graceClosedSince, inCompletionGrace, inParkingGrace, newDrawnStates, noteDrawnStates } from '../../web/src/components/tasks/exit-grace'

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

  it('a task no longer in the list is forgotten, in the same pass that notes the others', () => {
    const a = task(); const b = task()
    const drawn = newDrawnStates()
    noteDrawnStates(drawn, [a, b])
    noteDrawnStates(drawn, [b])
    expect([...drawn.open]).toEqual([b.id])
    expect([...drawn.unparked]).toEqual([b.id])
    // Back in the list already parked: drawn for the first time, so no grace.
    expect(inParkingGrace({ ...a, phase: 'WAITING', phase_changed_at: ago(100) } as Task, drawn, NOW)).toBe(false)
  })

  it('a window that closed between the render and its effect is told once', () => {
    expect(graceClosedSince(NOW - EXIT_GRACE_MS - 10, NOW - 100, NOW)).toBe(true)
    expect(graceClosedSince(NOW - 500, NOW - 100, NOW)).toBe(false)
    expect(graceClosedSince(NOW - 2 * EXIT_GRACE_MS, NOW - 10, NOW)).toBe(false)
  })
})

/** The panel's source, read the way its guards read it. */
const PANEL = fs.readFileSync(path.resolve(import.meta.dirname, '../../web/src/components/tasks/TodoPanel.tsx'), 'utf8')

/** A grace window the panel computes from a stamp itself: through `t.` or `task.`, a stamp held in
 *  a name (completedAt, parkedAt), or an `elapsed` taken from the clock. Such a check holds a task
 *  the page never drew. */
function stampWindows(src: string): string[] {
  const stamp = String.raw`(new Date\(\s*\w+\.(completed_at|phase_changed_at)\s*\)(\.getTime\(\))?|completedAt|parkedAt)`
  return [
    ...src.matchAll(new RegExp(String.raw`(Date\.now\(\)|\bnow)\s*-\s*${stamp}`, 'g')),
    ...src.matchAll(/\b(const|let)\s+elapsed\s*=\s*(Date\.now\(\)|now)\s*-/g),
  ].map((m) => m[0])
}

/** The batch effect's body: from its closed-window flag to its deps. */
function batchEffect(src: string): string {
  const start = src.indexOf('let closedSinceRender = false')
  const end = src.indexOf('}, [tasks, armGraceTimers]);', start)
  return start >= 0 && end > start ? src.slice(start, end) : ''
}

/** What is wrong with the panel's wiring of the grace, or nothing. */
function wiringFaults(src: string): string[] {
  const faults: string[] = []
  const effect = batchEffect(src)
  if (!effect) return ['the batch effect is not found (let closedSinceRender … }, [tasks, armGraceTimers])']
  const loop = effect.indexOf('for (const task of tasks) {')
  const note = effect.indexOf('noteDrawnStates(drawnRef.current, tasks)')
  // Noted before the loop, the loop reads this commit's states as drawn before: every park and
  // completion it sees first in this commit would join the batch as if the page had drawn it.
  if (loop < 0 || note < 0 || note < loop) faults.push('noteDrawnStates(drawnRef.current, tasks) comes after the batch loop')
  if ((src.match(/noteDrawnStates\(/g) ?? []).length !== 1) faults.push('the drawn states are noted in one place, the batch effect')
  if (!effect.includes('inCompletionGrace(task, drawnRef.current, now)')) faults.push('the completion join reads drawnRef.current')
  if (!effect.includes('inParkingGrace(task, drawnRef.current, now)')) faults.push('the parking join reads drawnRef.current')
  if (!src.includes('inParkingGrace(t, drawnRef.current, Date.now())')) faults.push('the render-time parking check reads drawnRef.current')
  if (!src.includes('inCompletionGrace(t, drawnRef.current, Date.now())')) faults.push('the render-time completion check reads drawnRef.current')
  if (/const GRACE_MS = \d/.test(src)) faults.push('the window length is EXIT_GRACE_MS')
  return faults
}

describe('the task panel decides its exit grace only through exit-grace.ts', () => {
  it('computes no window from a stamp alone', () => {
    expect(stampWindows(PANEL)).toEqual([])
  })

  it('notes what it drew after the batch effect read it, and every grace check reads it', () => {
    expect(wiringFaults(PANEL)).toEqual([])
  })

  it('the checks catch the shapes that held a task the page never drew', () => {
    expect(stampWindows('const elapsed = Date.now() - new Date(t.completed_at).getTime();')).toHaveLength(2)
    expect(stampWindows('const e = Date.now() - new Date(task.phase_changed_at).getTime()')).toHaveLength(1)
    expect(stampWindows('const elapsed = Date.now() - parkedAt;')).toHaveLength(2)
    expect(stampWindows('if (now - completedAt < GRACE_MS)')).toHaveLength(1)
    expect(stampWindows('if (until - now < GRACE_MS * 2)')).toEqual([])
    // The call moved above the loop: red, though every model test stays green.
    const moved = PANEL.replace('    noteDrawnStates(drawnRef.current, tasks);\n', '')
      .replace('    for (const task of tasks) {\n      // A row already held', '    noteDrawnStates(drawnRef.current, tasks);\n    for (const task of tasks) {\n      // A row already held')
    expect(moved).not.toBe(PANEL)
    expect(wiringFaults(moved)).toContain('noteDrawnStates(drawnRef.current, tasks) comes after the batch loop')
    expect(wiringFaults(PANEL.replace('inParkingGrace(task, drawnRef.current, now)', 'inParkingGrace(task, newDrawnStates(), now)'))).toContain('the parking join reads drawnRef.current')
  })
})
