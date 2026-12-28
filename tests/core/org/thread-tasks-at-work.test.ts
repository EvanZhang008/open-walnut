/** Which tasks work now, by their records (src/core/org/thread-tasks-at-work.ts). Invented data. */
import { describe, expect, it } from 'vitest'
import { taskLines } from '../../../src/core/task-lines.js'
import type { UserStatus, UserStatusInput } from '../../../src/core/user-status.js'
import { atWorkOrAbove } from '../../../src/core/org/thread-tasks-at-work.js'

const T0 = Date.parse('2026-12-10T08:00:00Z')

describe('who is at work', () => {
  const task = (id: string, status: Record<string, unknown>, parent?: string) => ({ id, phase: 'NEED_ACTION', user_status: status, ...(parent ? { parent_task_id: parent } : {}) }) as never
  const NONE = new Set<string>()

  it('a task at work, and every task above it', () => {
    expect([...atWorkOrAbove([task('a', { state: 'waiting' }), task('b', { state: 'waiting' }, 'a'), task('c', { state: 'working' }, 'b'), task('d', { state: 'needs' })], NONE)].sort()).toEqual(['a', 'b', 'c'])
  })

  /** The lines the status itself derives for a task that asks him, with this going on beside it. */
  const asks = (input: Partial<UserStatusInput>) => {
    const status = { state: 'needs', ask: 'Which colour?' } as UserStatus
    return { ...status, lines: taskLines({ phase: 'NEED_ACTION', processStatus: 'idle', ...input } as UserStatusInput, status, T0) }
  }
  it.each<[string, Partial<UserStatusInput>, boolean, boolean]>([
    ['a background command or a subagent of its session runs', { outliving: ['background'] }, false, true],
    ['its agent team works', { outliving: ['team'] }, false, true],
    ['a build it watches runs', { ownWorkTriggers: ['CI run'] }, true, true],
    ['a trigger watches something outside', { triggers: ['a reply'] }, true, true],
    ['nothing of it runs, no trigger will wake it', {}, false, false],
  ])('it asks him and %s: it and the task above it', (_what, input, woken, works) => {
    const tasks = [task('lead', asks({})), task('worker', asks(input), 'lead')]
    expect([...atWorkOrAbove(tasks, new Set(woken ? ['worker'] : []))].sort()).toEqual(works ? ['lead', 'worker'] : [])
  })

  it('a finished task is not at work, whatever trigger it left', () => {
    expect(atWorkOrAbove([{ id: 'a', phase: 'COMPLETE', user_status: { state: 'done' } } as never], new Set(['a'])).size).toBe(0)
  })
})
