/**
 * A list made per node on every new task list is sealed, not frozen: in the server's engine a freeze
 * of a long array holds the loop (src/lib/frozen-list.ts). Tests still get a really frozen one.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Task } from '../../src/core/types.js'
import { isFrozenList, sealedList } from '../../src/lib/frozen-list.js'
import { treeAround, treeAroundTasks } from '../../src/core/task-tree-index.js'

const board = (): readonly Task[] => Object.freeze(['a', 'b', 'c'].map((id, i) => Object.freeze({
  id, title: id, project: 'p', category: 'p', created_at: `2026-01-0${i + 1}`, ...(i ? { parent_task_id: 'a' } : {}),
} as unknown as Task)))

afterEach(() => vi.unstubAllEnvs())

describe('sealedList', () => {
  it('is really frozen under tests, so a reader that edits it throws', () => {
    const list = sealedList([1, 2])
    expect(Object.isFrozen(list)).toBe(true)
    expect(() => (list as number[]).push(3)).toThrow(TypeError)
  })

  it('pays no freeze on a server and still answers as a list nobody edits', () => {
    vi.stubEnv('VITEST', '')
    const list = sealedList([1, 2])
    expect(Object.isFrozen(list)).toBe(false)
    expect(isFrozenList(list)).toBe(true)
    expect(isFrozenList([1, 2])).toBe(false)
  })

  it('the rows around a task are sealed on a server, one list per task list, and treeAround hands out its own copy', () => {
    vi.stubEnv('VITEST', '')
    const all = board()
    const around = treeAroundTasks('a', all, { allOpen: true })
    expect(around.map((t) => t.id)).toEqual(['b', 'c'])
    expect(Object.isFrozen(around)).toBe(false)
    expect(isFrozenList(around)).toBe(true)
    expect(treeAroundTasks('a', all, { allOpen: true })).toBe(around)
    treeAround('a', all, { allOpen: true }).length = 0
    expect(treeAround('a', all, { allOpen: true }).map((r) => r.task.id)).toEqual(['b', 'c'])
  })
})
