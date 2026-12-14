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

describe('every server status useTasks takes from a task event is judged as it is applied', () => {
  const src = fs.readFileSync(path.join(__dirname, '../../web/src/hooks/useTasks.ts'), 'utf8')
  // The judgement is read inside the state updater, never before it: an update from the server
  // waits its turn (setTasksFromServer is a transition), and the page's own write made meanwhile
  // (the Undo) must count. 2026-12-13: judged as the event came, the snooze's status was laid
  // over the undone row 0.45 s later.
  const updaterOf = (body: string, opener: RegExp): string => {
    const m = opener.exec(body)
    if (!m) return ''
    let depth = 0
    for (let i = m.index + m[0].length - 1; i < body.length; i++) {
      if (body[i] === '(') depth++
      else if (body[i] === ')') { depth--; if (depth === 0) return body.slice(m.index, i) }
    }
    return ''
  }
  it('takeServerOwned judges inside its updater', () => {
    const at = src.indexOf('const takeServerOwned')
    const body = src.slice(at, src.indexOf('}, []);', at))
    expect(updaterOf(body, /setTasks\(/)).toContain('statusOlderThanEdit(')
  })
  const handlers = [...src.matchAll(/useEvent\('(task:[a-z-]+)'/g)].map((m) => ({ name: m[1], at: m.index! }))
  const bodyOf = (i: number) => src.slice(handlers[i].at, i + 1 < handlers.length ? handlers[i + 1].at : src.length)
  /** Handlers whose own merge takes a server status unjudged, and why the page holds no edit there. */
  const UNJUDGED: Record<string, string> = {
    'task:completed': 'a completed task draws Done, never its derived status',
  }
  it('finds the handlers', () => {
    expect(handlers.map((h) => h.name)).toContain('task:updated')
  })
  for (let i = 0; i < handlers.length; i++) {
    const { name } = handlers[i]
    it(`${name}: its merge of a server row judges inside the updater, or the handler is listed`, () => {
      const updater = updaterOf(bodyOf(i), /setTasksFromServer\(/)
      if (!updater.includes('mergeTask(') || UNJUDGED[name]) return
      expect(updater).toContain('statusOlderThanEdit(')
    })
    it(`${name}: its swallowed echo hands the event's fields to takeServerOwned`, () => {
      const event = /const \{[^}]*\bfields\b[^}]*\} = data/.test(bodyOf(i))
      for (const m of bodyOf(i).matchAll(/takeServerOwned\(([^)]*)\)/g)) {
        if (event) expect(m[1]).toBe('task, fields')
        else expect(m[1]).toMatch(/^task(, fields)?$/)
      }
    })
  }
  it('the list holds only handlers whose merge still takes a status unjudged', () => {
    for (const name of Object.keys(UNJUDGED)) {
      const i = handlers.findIndex((h) => h.name === name)
      expect(i, `${name} is gone: drop it from the list`).toBeGreaterThanOrEqual(0)
      const updater = updaterOf(bodyOf(i), /setTasksFromServer\(/)
      expect(updater).toContain('mergeTask(')
      expect(updater).not.toContain('statusOlderThanEdit(')
    }
  })
})
