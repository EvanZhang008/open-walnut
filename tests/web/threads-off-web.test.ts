/**
 * Threads off as a whole (the experiment `threads`), in the page's own rules: no session menu offers
 * Threads, a task he had them on for keeps one row that says they are off, and no Org row counts,
 * badges or reddens for a thread; what its tasks ask him still does. On, each reads as before.
 */
import { describe, it, expect, vi } from 'vitest'
// The real module with its one write stubbed (see threads-chat-cards-mode.test.ts).
vi.mock('@/api/client', async (importOriginal) => ({ ...(await importOriginal<typeof import('@/api/client')>()), apiPatch: vi.fn() }))
import type { Task } from '../../src/core/types.js'
import { buildOrgTree } from '../../src/core/org/org-tree.js'
import { buildChannels, type AlertProbe } from '../../web/src/components/org/org-channels-model.js'
import { rowDot } from '../../web/src/components/org/OrgListRow'
import { THREADS_SWITCH_PATH, threadsOffered, threadsRowLabel } from '../../web/src/components/sessions/session-threads-model'

const at = (h: number) => new Date(Date.UTC(2026, 11, 16, 12, 0) - h * 3_600_000).toISOString()
const t = (id: string, project: string, phase: Task['phase'], extra: Partial<Task> = {}): Task => ({
  id, title: `${id} title`, project, phase, status: 'todo', priority: 'none', created_at: at(48), updated_at: at(1), ...extra,
}) as Task
const noAlerts: AlertProbe = () => null
const threads = { shown: 2, needs: 1, title: 'Which bed first?', id: 'th-aaaaaaaaaaaa' }

const tasks: Task[] = [
  t('main', 'Ask Walnut', 'IN_PROGRESS', { org_role: 'main', walnut_agent: true, user_status: { state: 'needs', threads } } as Partial<Task>),
  t('gl', 'Garden', 'IN_PROGRESS', { org_role: 'lead', title: 'Garden lead', user_status: { state: 'needs', threads } } as Partial<Task>),
  t('dig', 'Garden', 'NEED_ACTION', { user_status: { state: 'needs', source: 'session', ask: 'Pick a spade' } }),
  t('sow', 'Garden', 'IN_PROGRESS', { user_status: { state: 'working', now: 'Sowing' } }),
]

describe('a session menu while Threads are off', () => {
  it('offers Threads to no task: not a leader, not one he turned them on for, not under task_threads', () => {
    expect(threadsOffered({}, true, false, false)).toBe(false)
    expect(threadsOffered({ threads_on: true }, false, false, false)).toBe(false)
    expect(threadsOffered({}, false, true, false)).toBe(false)
    // On, as before.
    expect(threadsOffered({}, true, false, true)).toBe(true)
    expect(threadsOffered({ threads_on: true }, false, false, true)).toBe(true)
    expect(threadsOffered({ org_role: 'lead' }, true, true, true)).toBe(false)
  })

  it('the row of a task he had them on for says they are off and where the switch is', () => {
    expect(threadsRowLabel({ on: false, off: true })).toBe('Threads are off: open Settings')
    expect(threadsRowLabel({ on: true })).toBe('Threads')
    expect(threadsRowLabel({ on: false })).toBe('Turn on Threads')
    expect(THREADS_SWITCH_PATH).toBe('/settings#experimental-threads')
  })
})

describe('the Org rows while Threads are off', () => {
  const tree = buildOrgTree(tasks)

  it('on: the CEO and a VP count and badge their threads', () => {
    const { main, rows } = buildChannels(tree, tasks, noAlerts, {}, true)
    const garden = rows.find((r) => r.project === 'Garden')!
    expect(main.threadsBadge).toBe(2)
    expect(main.latest).toContain('Which bed first?')
    expect(garden.threadsBadge).toBe(2)
    expect(garden.threads).toEqual(threads)
  })

  it('off: no row counts, badges or names a thread', () => {
    const { main, rows } = buildChannels(tree, tasks, noAlerts, {}, false)
    const garden = rows.find((r) => r.project === 'Garden')!
    for (const row of [main, garden]) {
      expect(row.threadsBadge, row.key).toBeUndefined()
      expect(row.threads, row.key).toBeUndefined()
      expect(row.latest, row.key).not.toMatch(/thread|Which bed first/i)
      expect(row.latestWatched, row.key).toBeUndefined()
    }
  })

  it('off: what its tasks ask him still marks the row, as before Threads', () => {
    const off = buildChannels(tree, tasks, noAlerts, {}, false)
    const garden = off.rows.find((r) => r.project === 'Garden')!
    // The Garden task that asks him (its status needs) is the row's alert.
    expect(garden.alerts.map((a) => a.taskId)).toContain('dig')
    expect(garden.needs).toBeGreaterThan(0)
    expect(garden.state).toBe('alert')
    expect(off.main.needs).toBeGreaterThanOrEqual(garden.needs)
    expect(off.main.state).toBe('alert')
    // The row's dot comes from that ask, not from a thread count.
    expect(rowDot(garden)).not.toBeNull()
    expect(rowDot(garden)).not.toMatch(/thread/i)
    // With nothing asked anywhere, no row is red, whatever threads its status still counts.
    const calm = tasks.filter((x) => x.id !== 'dig').map((x) => (x.org_role ? { ...x, user_status: { state: 'working', threads } } as Task : x))
    const quiet = buildChannels(buildOrgTree(calm), calm, noAlerts, {}, false)
    expect(quiet.main.state).not.toBe('alert')
    expect(quiet.rows.find((r) => r.project === 'Garden')!.state).not.toBe('alert')
    expect(buildChannels(buildOrgTree(calm), calm, noAlerts, {}, true).main.state).toBe('alert')
  })
})
