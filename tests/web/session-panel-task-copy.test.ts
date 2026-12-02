/**
 * panelTaskCopy: the task a session panel shows (its title, Locate, the phase
 * controls, the read mark a click sends). The shared task store wins; the
 * panel's REST copy stands in only for the task the session still names. Until
 * 2026-10-11 it stood for any task: after a delete, every click in the panel
 * marked the deleted task read (PATCH, 500, an error card). The browser half:
 * test 11 of tests/e2e/browser/session-header-chips-hold-place.spec.ts (it also
 * pins that the panel passes the resolved record's task, which this cannot see).
 */
import { describe, expect, it } from 'vitest'
import type { Task } from '@open-walnut/core'
import { copyAfterTaskEvent, noteShownTask, panelTaskCopy, shownTaskOf } from '../../web/src/components/sessions/panel-task-copy'

const task = (id: string, extra: Partial<Task> = {}) => ({ id, title: `Task ${id}`, ...extra }) as Task

describe('panelTaskCopy', () => {
  it('the store copy wins, and it is the same object (a store change shows in the same frame)', () => {
    const stored = task('t1', { title: 'Renamed on the board', ext: { k: 1 } as Task['ext'] })
    expect(panelTaskCopy(stored, task('t1', { title: 'Old REST title' }), 't1')).toBe(stored)
    expect(panelTaskCopy(stored, null, 't1')).toBe(stored)
  })

  it('a task the store does not carry: the REST copy, while the session names that task', () => {
    const fetched = task('t1')
    expect(panelTaskCopy(null, fetched, 't1')).toBe(fetched)
  })

  it('the task deleted: the session names none, and the REST copy of the deleted task is dropped', () => {
    expect(panelTaskCopy(null, task('t-deleted'), undefined)).toBeNull()
    expect(panelTaskCopy(null, null, undefined)).toBeNull()
  })

  it('the session re-pointed by a merge: the victim copy stands for nothing, not even its ext', () => {
    expect(panelTaskCopy(null, task('t-victim', { ext: { k: 1 } as Task['ext'] }), 't-survivor')).toBeNull()
    const survivor = task('t-survivor')
    const shown = panelTaskCopy(survivor, task('t-victim', { ext: { k: 1 } as Task['ext'] }), 't-survivor')
    expect(shown).toBe(survivor)
    expect(shown?.ext).toBeUndefined()
  })

  it('the REST copy of the same task gives the store copy the ext the list payload drops', () => {
    const stored = task('t1', { title: 'Store title' })
    const ext = { k: 1 } as Task['ext']
    expect(panelTaskCopy(stored, task('t1', { title: 'REST title', ext }), 't1')).toEqual({ ...stored, ext })
  })
})

describe('noteShownTask / shownTaskOf: the column copy the keys read before the first list', () => {
  it('holds the latest copy a panel shows, and its cleanup forgets only that copy', () => {
    const first = task('t1', { title: 'First' })
    const forgetFirst = noteShownTask('s1', first)
    expect(shownTaskOf('s1')).toBe(first)
    const second = task('t1', { title: 'Renamed' })
    const forgetSecond = noteShownTask('s1', second)
    // The effect of the earlier render cleans up after the later one noted its copy: it stays.
    forgetFirst()
    expect(shownTaskOf('s1')).toBe(second)
    forgetSecond()
    expect(shownTaskOf('s1')).toBeUndefined()
  })

  it('a panel with no task notes nothing', () => {
    noteShownTask('s2', null)()
    expect(shownTaskOf('s2')).toBeUndefined()
  })
})

describe('copyAfterTaskEvent', () => {
  it('with the row in the store, an event that leaves ext as it was keeps the copy (no second draw of the panel)', () => {
    const copy = task('t1', { ext: { k: 1 } as Task['ext'] })
    const event = task('t1', { title: 'Renamed', ext: { k: 1 } as Task['ext'] })
    expect(copyAfterTaskEvent(copy, event, true)).toBe(copy)
    expect(copyAfterTaskEvent(task('t1'), task('t1', { title: 'Renamed' }), true)).not.toBe(event)
  })

  it('with the row in the store, an event that moves ext replaces the copy (the donor stays current)', () => {
    const event = task('t1', { ext: { k: 2 } as Task['ext'] })
    expect(copyAfterTaskEvent(task('t1', { ext: { k: 1 } as Task['ext'] }), event, true)).toBe(event)
    expect(copyAfterTaskEvent(task('t1'), event, true)).toBe(event)
  })

  it('a task the store does not hold is shown from the copy, so every event replaces it', () => {
    const copy = task('t1', { ext: { k: 1 } as Task['ext'] })
    const event = task('t1', { title: 'Renamed', ext: { k: 1 } as Task['ext'] })
    expect(copyAfterTaskEvent(copy, event, false)).toBe(event)
    expect(copyAfterTaskEvent(null, event, true)).toBe(event)
  })

  it('an event of another task than the copy replaces it', () => {
    const event = task('t2')
    expect(copyAfterTaskEvent(task('t1'), event, true)).toBe(event)
  })
})
