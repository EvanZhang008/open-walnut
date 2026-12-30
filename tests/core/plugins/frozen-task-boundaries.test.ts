/**
 * The task store's cached rows are frozen (src/core/task-cache-rows.ts); code we never run (a
 * user's own plugins) still gets tasks it may change in place. Each door a task leaves through to a
 * plugin hands out the plugin's own copy, nested values included:
 *  - every task-carrying sync method, behind the guard every registered plugin gets (sync-guard.ts),
 *    and what the plugin wrote on its copy (its remote ids in ext, changed in place) reaches the
 *    task its caller holds;
 *  - a plugin's task-event handler (server-api.ts events.on);
 *  - a migration over the whole store (bulkMigrateTasks).
 * The pull context's task list (server.ts, getTasks) gives each listed task nested values of its own
 * the same way (ownNestedCopies). A new task-carrying sync method fails here until it goes through
 * the guard's copy. All values are invented.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-test-frozen-task-boundaries'))

import { guardSync, setSyncGuardHooksForTest, TASK_ARG_METHODS } from '../../../src/core/private-tasks/sync-guard.js'
import { cloneOf, freezeCachedTask, ownNestedCopies } from '../../../src/core/task-cache-rows.js'
import { addTask, bulkMigrateTasks, getTask, _resetForTesting, _storeStatsForTesting } from '../../../src/core/task-manager.js'
import type { IntegrationSync } from '../../../src/core/integration-types.js'
import { log } from '../../../src/logging/index.js'
import type { Task } from '../../../src/core/types.js'

const SVC = 'team-tracker'

/** A writer's copy of a cached task: its nested values are the frozen cached ones. */
function heldTask(): Task {
  const cached = freezeCachedTask({
    id: 't-boundary', source: SVC, title: 'Book the room', tags: ['label:one'],
    ext: { [SVC]: { id: 'remote-1', list: 'a' } }, session_ids: [], note: '', summary: '', description: '',
  } as unknown as Task, undefined)
  return cloneOf(cached)
}

/** Every object reachable from `v` is unfrozen: the receiver may change it in place. */
function allUnfrozen(v: unknown): boolean {
  if (v === null || typeof v !== 'object') return true
  if (Object.isFrozen(v)) return false
  return Object.values(v).every(allUnfrozen)
}

beforeEach(() => { setSyncGuardHooksForTest({ readWords: async () => [], onStop: () => {}, modelCheck: false }) })
afterEach(() => { setSyncGuardHooksForTest(null) })

describe('a plugin gets tasks it may change in place', () => {
  it('every task-carrying sync method: no frozen value, and the plugin\'s in-place writes reach the caller\'s task', async () => {
    for (const method of TASK_ARG_METHODS) {
      const seen: unknown[][] = []
      const raw = new Proxy({}, {
        get: (_t, prop) => (prop !== method ? undefined : async (...args: unknown[]) => {
          seen.push(args)
          const t = args[0] as Task & { ext: Record<string, Record<string, unknown>> }
          t.ext[SVC].id = `remote-${method}`
          ;(t.tags as string[]).push('label:pushed')
          return null
        }),
      }) as IntegrationSync
      const held = heldTask()
      await (guardSync(SVC, raw) as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>)[method](held, method === 'updateNote' ? '' : held)
      expect(seen, method).toHaveLength(1)
      for (const arg of seen[0]) if (arg && typeof arg === 'object') expect(allUnfrozen(arg), method).toBe(true)
      expect((held.ext as Record<string, { id: string }>)[SVC].id, method).toBe(`remote-${method}`)
      expect(held.tags, method).toEqual(['label:one', 'label:pushed'])
    }
  })

  it('a field the caller changes while the plugin works is not put back by the plugin\'s copy', async () => {
    let release!: () => void
    const raw = {
      async pushTask(t: Task & { ext: Record<string, Record<string, unknown>> }) {
        await new Promise<void>((resolve) => { release = resolve })
        t.ext[SVC].id = 'remote-late'
      },
    } as unknown as IntegrationSync
    const held = heldTask() as Task & Record<string, unknown>
    const call = (guardSync(SVC, raw) as unknown as { pushTask(t: Task): Promise<void> }).pushTask(held)
    while (!release) await new Promise((resolve) => setImmediate(resolve))
    held.title = 'renamed meanwhile'
    held.sync_error = 'set meanwhile'
    release()
    await call
    expect(held.title).toBe('renamed meanwhile')
    expect(held.sync_error).toBe('set meanwhile')
    expect((held.ext as Record<string, { id: string }>)[SVC].id).toBe('remote-late')
  })

  it('a carry-back that cannot land never replaces the plugin\'s result or its error', async () => {
    const spy = vi.spyOn(log.task, 'error').mockImplementation(() => {})
    // The caller handed in a cached object itself (frozen), not its own copy: the carry-back throws.
    const frozen = freezeCachedTask({ ...heldTask(), ext: { [SVC]: { id: 'remote-1' } } } as unknown as Task, undefined)
    const ok = {
      async pushTask(t: Task & { ext: Record<string, Record<string, unknown>> }) { t.ext[SVC].id = 'remote-new'; return { pushed: 'remote-new' } },
    } as unknown as IntegrationSync
    // The push succeeded: it reads as succeeded (a retry would create a second remote item).
    await expect((guardSync(SVC, ok) as unknown as { pushTask(t: Task): Promise<unknown> }).pushTask(frozen)).resolves.toEqual({ pushed: 'remote-new' })
    expect(spy).toHaveBeenCalledTimes(1)
    expect(String(spy.mock.calls[0]![0])).toMatch(/^frozen task store:/)
    expect((spy.mock.calls[0]![1] as { where: string }).where).toBe(`plugin ${SVC} pushTask: carrying its writes back`)
    const failing = {
      async pushTask(t: Task & { ext: Record<string, Record<string, unknown>> }) { t.ext[SVC].id = 'remote-new'; throw new Error('service down') },
    } as unknown as IntegrationSync
    // The plugin's own error is the one the caller sees.
    await expect((guardSync(SVC, failing) as unknown as { pushTask(t: Task): Promise<unknown> }).pushTask(frozen)).rejects.toThrow('service down')
    spy.mockRestore()
  })

  it('a pull context\'s listed task has nested values of its own', () => {
    const listed = { ...heldTask() }
    ownNestedCopies(listed)
    expect(allUnfrozen(listed)).toBe(true)
  })
})

describe('a migration over the whole store', () => {
  it('changes nested values in place, and its change is written', async () => {
    _resetForTesting()
    const { task } = await addTask({ title: 'migrate me', project: 'Mig', source: 'local', tags: ['label:old'] })
    const changed = await bulkMigrateTasks((tasks) => {
      const t = tasks.find((x) => x.id === task.id)!
      expect(allUnfrozen(t)).toBe(true)
      ;(t.tags as string[]).push('label:new')
      return tasks
    })
    expect(changed).toBe(true)
    expect((await getTask(task.id)).tags).toEqual(['label:old', 'label:new'])
  })

  it('one that changes nothing writes nothing, and neither the copies nor the comparison are made in one step', async () => {
    _resetForTesting()
    for (let i = 0; i < 4; i++) await addTask({ title: `leave me ${i}`, project: 'Mig', source: 'local', tags: ['label:old'] })
    // Every task costs more than one slice (a clock that jumps), so each must be followed by a turn of the loop.
    let clock = 0
    const now = vi.spyOn(performance, 'now').mockImplementation(() => (clock += 20))
    const text = vi.spyOn(JSON, 'stringify')
    const writes = _storeStatsForTesting().wholeStoreWrites
    let turns = 0, going = true, seen = 0, atMutate = 0, changed: boolean | undefined
    let wholeLists: unknown[] = []
    const count = () => { turns++; if (going) setImmediate(count) }
    setImmediate(count)
    try {
      changed = await bulkMigrateTasks((tasks) => {
        seen = tasks.length; atMutate = turns
        ;(tasks[0] as unknown as Record<string, unknown>).left_out = undefined // not stored: no change
        return tasks
      })
      wholeLists = text.mock.calls.filter(([v]) => Array.isArray(v) && v.length >= seen && (v[0] as { id?: string })?.id)
    } finally {
      going = false
      text.mockRestore(); now.mockRestore()
    }
    expect(changed).toBe(false)
    expect(_storeStatsForTesting().wholeStoreWrites).toBe(writes)
    expect(seen).toBeGreaterThanOrEqual(4)
    expect(atMutate).toBeGreaterThanOrEqual(seen - 1)
    expect(turns - atMutate).toBeGreaterThanOrEqual(seen - 1)
    expect(wholeLists).toEqual([])
  })

  it('a task taken out, or two tasks changing places, is a change', async () => {
    _resetForTesting()
    const { task: a } = await addTask({ title: 'goes', project: 'Mig', source: 'local' })
    await addTask({ title: 'stays', project: 'Mig', source: 'local' })
    expect(await bulkMigrateTasks((tasks) => [...tasks].reverse())).toBe(true)
    expect(await bulkMigrateTasks((tasks) => tasks.filter((t) => t.id !== a.id))).toBe(true)
    await expect(getTask(a.id)).rejects.toThrow()
  })
})
