/** The sweep of a test run's tasks and their pods: a task never goes before its pod, which nothing would delete after it. */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { TEST_RUN_OWNER } from '../../src/core/test-run.js'

const w = vi.hoisted(() => ({ tasks: [] as Array<Record<string, unknown>>, stuck: '', closed: [] as string[], deleted: [] as string[] }))
vi.mock('../../src/core/task-manager.js', () => ({
  listTasks: async () => w.tasks,
  deleteTasksByIds: async (ids: string[]) => { w.deleted.push(...ids); const deleted = w.tasks.filter((t) => ids.includes(t.id as string)); w.tasks = w.tasks.filter((t) => !ids.includes(t.id as string)); return { deleted, failed: [] } },
  getStoreProjects: async () => ({}), removeTestRunProject: async () => false,
}))
vi.mock('../../src/core/pods/closing.js', () => ({
  closeTestRunPod: async (id: string) => { if (id === w.stuck) return false; if (id === 'throws') throw new Error('the store is busy'); w.closed.push(id); return true },
}))
const { sweepTestRunsOnce } = await import('../../src/core/test-run-sweep.js')
const old = '2030-05-01T00:00:00Z', NOW = Date.parse('2030-05-02T00:00:00Z')
const task = (id: string, pod?: string) => ({ id, title: id, phase: 'NEED_ACTION', plugin_only: TEST_RUN_OWNER, created_at: old, updated_at: old, ...(pod ? { pod: { backend: 'k', name: `pod-${id}`, state: pod, at: old } } : {}) })
beforeEach(() => { Object.assign(w, { stuck: '', closed: [], deleted: [] }) })

describe('an old test task', () => {
  it('with a pod goes after its pod did; one whose pod does not go stays for the next pass', async () => {
    w.tasks = [task('plain'), task('gone', 'closed'), task('sleeps', 'asleep'), task('busy', 'awake'), task('throws', 'asleep')]
    w.stuck = 'busy'
    await sweepTestRunsOnce(NOW, 3_600_000)
    expect(w.closed).toEqual(['sleeps'])
    expect(w.deleted).toEqual(['plain', 'gone', 'sleeps'])
    w.stuck = ''
    await sweepTestRunsOnce(NOW, 3_600_000)
    expect(w.deleted).toEqual(['plain', 'gone', 'sleeps', 'busy'])
  })
})
