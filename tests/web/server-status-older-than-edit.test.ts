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
import { noteLocalEdits, statusOlderThanEdit, STATUS_EDIT_WINDOW_MS, type LocalEdit } from '../../web/src/hooks/task-list-merge'
import type { Task } from '@open-walnut/core'

const row = (over: Partial<Task>): Task => ({ id: 't1', title: 'T', phase: 'NEED_ACTION', status: 'todo', ...over } as Task)
const edit = (fields: Partial<Task>, before: Partial<Task>, pending = 1, settledAt?: number): LocalEdit =>
  ({ at: 0, fields, before, pending, ...(settledAt !== undefined ? { settledAt } : {}) })
const snoozed = '2026-12-14T05:00:00.000Z'
// The Undo of a snooze: the row held the snoozed date, the page wrote none.
const undo = () => edit({ start_date: '' }, { start_date: snoozed })

describe('a server status older than the page\'s own write', () => {
  it('the status derived for the row as it was before the write is older', () => {
    // The pass of the snooze, after the Undo cleared the start date.
    expect(statusOlderThanEdit(row({ start_date: snoozed }), undo(), undefined, 0)).toBe(true)
  })
  it('the echo of the page\'s own field write carries the status from before it', () => {
    expect(statusOlderThanEdit(row({ start_date: undefined }), undo(), ['start_date'], 0)).toBe(true)
    expect(statusOlderThanEdit(row({ phase: 'IN_PROGRESS' }), edit({ phase: 'IN_PROGRESS' }, { phase: 'NEED_ACTION' }), ['phase'], 0)).toBe(true)
  })
  it('a status derived after the write, from the row as the page wrote it, is the answer', () => {
    expect(statusOlderThanEdit(row({ start_date: undefined }), undo(), undefined, 0)).toBe(false)
  })
  it('a row newer than the write in another way is the answer: the server\'s own Waiting clock', () => {
    // Set to Waiting by hand: the page wrote a clock from the browser's time, the server its own.
    const waiting = edit({ phase: 'WAITING', wait_until: '2026-12-15T09:00:00.000Z' }, { phase: 'IN_PROGRESS', wait_until: undefined })
    expect(statusOlderThanEdit(row({ phase: 'WAITING', wait_until: '2026-12-15T09:00:03.120Z' }), waiting, undefined, 0)).toBe(false)
    // Still the row from before the write: older.
    expect(statusOlderThanEdit(row({ phase: 'IN_PROGRESS' }), waiting, undefined, 0)).toBe(true)
  })
  it('a row newer than the write in another way is the answer: another device wrote the field', () => {
    const snooze = edit({ start_date: snoozed }, { start_date: undefined })
    expect(statusOlderThanEdit(row({ start_date: '2026-12-20T08:00:00.000Z' }), snooze, undefined, 0)).toBe(false)
  })
  it('with no value from before the write, only its echo is judged', () => {
    expect(statusOlderThanEdit(row({ start_date: snoozed }), { at: 0, fields: { start_date: '' }, pending: 1 }, undefined, 0)).toBe(false)
    expect(statusOlderThanEdit(row({ start_date: snoozed }), { at: 0, fields: { start_date: '' }, pending: 1 }, ['start_date'], 0)).toBe(true)
  })
  it('an edit of fields no status reads judges nothing', () => {
    expect(statusOlderThanEdit(row({ title: 'Old' }), edit({ title: 'New' }, { title: 'Old' }), ['title'], 0)).toBe(false)
  })
  it('an edit answered longer ago than the window judges nothing', () => {
    const settled = edit({ start_date: '' }, { start_date: snoozed }, 0, 100)
    expect(statusOlderThanEdit(row({ start_date: snoozed }), settled, undefined, 100 + STATUS_EDIT_WINDOW_MS - 1)).toBe(true)
    expect(statusOlderThanEdit(row({ start_date: snoozed }), settled, undefined, 100 + STATUS_EDIT_WINDOW_MS)).toBe(false)
    expect(statusOlderThanEdit(row({ start_date: snoozed }), undefined, undefined, 0)).toBe(false)
  })
})

describe('a held edit that is over starts afresh', () => {
  it('a phase written long ago is not kept under a later, unrelated write', () => {
    const edits = new Map<string, LocalEdit>()
    noteLocalEdits(edits, { t1: { phase: 'WAITING' } }, true, 0, { t1: { phase: 'IN_PROGRESS' } })
    edits.get('t1')!.pending = 0
    edits.get('t1')!.settledAt = 10
    noteLocalEdits(edits, { t1: { title: 'Renamed' } }, true, 10 + STATUS_EDIT_WINDOW_MS, { t1: { title: 'T' } })
    expect(edits.get('t1')!.fields).toEqual({ title: 'Renamed' })
    expect(edits.get('t1')!.before).toEqual({ title: 'T' })
    // The phase no longer judges anything: a row back In progress (another device) is taken.
    expect(statusOlderThanEdit(row({ phase: 'IN_PROGRESS' }), edits.get('t1'), undefined, 10 + STATUS_EDIT_WINDOW_MS)).toBe(false)
  })
  it('inside the window, a second write builds on the first, its own before over the first\'s', () => {
    const edits = new Map<string, LocalEdit>()
    noteLocalEdits(edits, { t1: { start_date: snoozed } }, true, 0, { t1: { start_date: undefined } })
    noteLocalEdits(edits, { t1: { start_date: '' } }, true, 50, { t1: { start_date: snoozed } })
    expect(edits.get('t1')).toMatchObject({ fields: { start_date: '' }, before: { start_date: snoozed }, pending: 2 })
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
    expect(updaterOf(body, /setServerList\(/)).toContain('statusOlderThanEdit(')
    expect(updaterOf(body, /setServerList\(/)).toMatch(/if \(statusOlder\) recheckWhenEditEnds\(task\.id\)/)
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
    it(`${name}: a status it holds out is read again when the edit is over`, () => {
      const updater = updaterOf(bodyOf(i), /setTasksFromServer\(/)
      if (!updater.includes('statusOlderThanEdit(')) return
      expect(updater).toMatch(/if \(statusOlder\) recheckWhenEditEnds\(task\.id\)/)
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
