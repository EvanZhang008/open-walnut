/**
 * A server status older than the page's own write of its row never replaces what the page draws
 * (web/src/hooks/task-list-merge.ts statusOlderThanEdit). 2026-12-13: a snooze undone at once lost
 * its task from Needs you for 0.6 s on every run of keyboard-triage.spec.ts on a loaded host: the
 * status the server derived for the snooze came after the Undo was written and was taken as the
 * Undo's echo, then the Undo's own echo carried the status stored before it.
 *
 * The scan: every place useTasks.ts takes a status from a server task event (takeServerOwned, the
 * event's merge) is judged by statusOlderThanEdit; one that is not fails here unless it is listed
 * below with why the page holds no edit of the row there.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { statusOlderThanEdit, STATUS_EDIT_WINDOW_MS, type LocalEdit } from '../../web/src/hooks/task-list-merge'
import type { Task } from '@open-walnut/core'

const row = (over: Partial<Task>): Task => ({ id: 't1', title: 'T', phase: 'NEED_ACTION', status: 'todo', ...over } as Task)
const edit = (fields: Partial<Task>, pending = 1, settledAt?: number): LocalEdit => ({ at: 0, fields, pending, ...(settledAt !== undefined ? { settledAt } : {}) })
const snoozed = '2026-12-14T05:00:00.000Z'

describe('a server status older than the page\'s own write', () => {
  it('the status derived for a row the page has written since is older', () => {
    // The pass of the snooze, after the Undo cleared the start date.
    expect(statusOlderThanEdit(row({ start_date: snoozed }), edit({ start_date: '' }), undefined, 0)).toBe(true)
  })
  it('the echo of the page\'s own field write carries the status from before it', () => {
    expect(statusOlderThanEdit(row({ start_date: undefined }), edit({ start_date: '' }), ['start_date'], 0)).toBe(true)
    expect(statusOlderThanEdit(row({ phase: 'IN_PROGRESS' }), edit({ phase: 'IN_PROGRESS' }), ['phase'], 0)).toBe(true)
  })
  it('a status derived after the write, from the row as the page wrote it, is the answer', () => {
    expect(statusOlderThanEdit(row({ start_date: undefined }), edit({ start_date: '' }), undefined, 0)).toBe(false)
  })
  it('an edit of fields no status reads judges nothing', () => {
    expect(statusOlderThanEdit(row({ title: 'Old' }), edit({ title: 'New' }), ['title'], 0)).toBe(false)
  })
  it('an edit answered longer ago than the window judges nothing', () => {
    expect(statusOlderThanEdit(row({ start_date: snoozed }), edit({ start_date: '' }, 0, 100), undefined, 100 + STATUS_EDIT_WINDOW_MS - 1)).toBe(true)
    expect(statusOlderThanEdit(row({ start_date: snoozed }), edit({ start_date: '' }, 0, 100), undefined, 100 + STATUS_EDIT_WINDOW_MS)).toBe(false)
    expect(statusOlderThanEdit(row({ start_date: snoozed }), undefined, undefined, 0)).toBe(false)
  })
})

/** Event handlers that take a server status with no judgement, and why the page holds no edit there. */
const UNJUDGED: Record<string, string> = {
  'task:created': 'a row the page just made: no edit of it was written before the server had it',
  'task:completed': 'a completed task draws Done, never its derived status',
}

describe('every server status useTasks takes from a task event is judged', () => {
  const src = fs.readFileSync(path.join(__dirname, '../../web/src/hooks/useTasks.ts'), 'utf8')
  const handlers = [...src.matchAll(/useEvent\('(task:[a-z-]+)'/g)].map((m) => ({ name: m[1], at: m.index! }))
  const bodyOf = (i: number) => src.slice(handlers[i].at, i + 1 < handlers.length ? handlers[i + 1].at : src.length)
  it('finds the handlers', () => {
    expect(handlers.map((h) => h.name)).toContain('task:updated')
  })
  for (let i = 0; i < handlers.length; i++) {
    const { name } = handlers[i]
    it(`${name}: each takeServerOwned passes the judgement, or the handler is listed`, () => {
      const body = bodyOf(i)
      const calls = [...body.matchAll(/takeServerOwned\(([^)]*)\)/g)].map((m) => m[1])
      if (calls.length === 0) return
      if (UNJUDGED[name]) return
      expect(body).toContain('statusOlderThanEdit(')
      for (const args of calls) expect(args, `${name}: takeServerOwned(${args})`).toMatch(/,\s*statusOlder\b/)
    })
  }
  it('the list holds only handlers that still take a status unjudged', () => {
    for (const name of Object.keys(UNJUDGED)) {
      const i = handlers.findIndex((h) => h.name === name)
      expect(i, `${name} is gone: drop it from the list`).toBeGreaterThanOrEqual(0)
      expect(bodyOf(i)).toMatch(/takeServerOwned\(task\)/)
    }
  })
})
