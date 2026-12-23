/**
 * What a change of one task writes to tasks.sqlite, in pages (tests/helpers/wal-cost.ts).
 *
 * 2026-12-22 on the maintainer's Mac: tasks.sqlite took 166 MB of disk writes an hour, most of them a
 * status or a time of a task whose row holds a long note. Every such write named the fields it was
 * given and changed the row's size, so SQLite wrote the whole row again on new pages; a write through
 * the whole-store path named every column, so every index too, and deleted and inserted the projects,
 * folders and tiers with it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('task-row-write-cost'))

import { WALNUT_HOME } from '../../src/constants.js'
import { closeDb, getDb } from '../../src/core/task-db.js'
import Database from '../../src/lib/sqlite.js'
import { ROW_PAD } from '../../src/lib/sqlite-row-pad.js'
import { _resetForTesting, addTask, getTask, updateTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { walCost, walReset } from '../helpers/wal-cost.js'

const NOTE = 'a line of a long note, as a working task has. '.repeat(1_800)
let id: string

beforeEach(async () => {
  closeDb()
  _resetForTesting()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  for (let i = 0; i < 30; i++) await addTask({ title: `Bed ${i}`, project: `Plot ${i % 9}` })
  id = (await addTask({ title: 'The long one', project: 'Plot 1' })).task.id
  await updateTaskRaw(id, { note: NOTE, summary: 'Digging.' })
  await updateTaskRaw(id, { user_status: { state: 'working', text: 'first' } } as never)
})
afterEach(async () => {
  closeDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
})

const row = () => getDb()!.prepare('SELECT * FROM tasks WHERE id = ?').get(id) as Record<string, unknown>
const pagesOf = async (n: number, write: (i: number) => Promise<unknown>): Promise<number> => {
  walReset(getDb()!)
  for (let i = 0; i < n; i++) await write(i)
  return walCost(getDb()!).frames / n
}

describe('a small change of a task with a long note', () => {
  it('a status writes the end of the row, not the row', async () => {
    const pages = await pagesOf(20, (i) => updateTaskRaw(id, { user_status: { state: i % 2 ? 'working' : 'waiting', text: 'a word '.repeat(i % 9) } } as never))
    // The row's leaf, its last page or two and the change log. Before: 24.
    expect(pages).toBeLessThanOrEqual(5)
    const task = await getTask(id)
    expect(task.note).toBe(NOTE)
    expect(task).not.toHaveProperty(ROW_PAD)
    expect((task as { user_status?: { text?: string } }).user_status?.text).toBe('a word '.repeat(19 % 9))
  })

  it('a whole-store write writes the task it changed: no other table, no index of a column that stayed', async () => {
    const db = getDb()!
    const rowids = () => JSON.stringify(['task_projects', 'task_groups', 'custom_tiers'].map((t) => db.prepare(`SELECT rowid AS r, * FROM ${t} ORDER BY rowid`).all()))
    const registry = rowids()
    await updateTask(id, { due_date: '2026-12-24' })
    const changes = () => (db.prepare('SELECT total_changes() AS n').get() as { n: number }).n
    const before = changes()
    const pages = await pagesOf(10, (i) => updateTask(id, { due_date: `2026-12-${10 + i}` }))
    // The row and its line in the change log each time (and the log's own trim), nothing deleted and put back.
    expect((changes() - before) / 10).toBeLessThanOrEqual(3)
    // The row's first page and its last, the change log and the three indexes on the time. Before: 30 and more.
    expect(pages).toBeLessThanOrEqual(10)
    expect(rowids()).toBe(registry)
    expect((await getTask(id)).due_date).toBe('2026-12-19')
  })

  it('a changed registry is written, in its order', async () => {
    await addTask({ title: 'New plot', project: 'Plot 77' })
    const names = (getDb()!.prepare('SELECT name FROM task_projects ORDER BY rowid').all() as { name: string }[]).map((r) => r.name)
    expect(names).toContain('Plot 77')
    expect(new Set(names).size).toBe(names.length)
  })

  it('an older build\'s row and its writes are read and written as before', async () => {
    // As the last release writes, from its own process: its own columns, whatever stands in the pad.
    const older = new Database(getDb()!.name)
    older.prepare('UPDATE tasks SET note = ?, payload = ? WHERE id = ?').run('short', '{"unread":true}', id)
    older.close()
    expect(await getTask(id)).toMatchObject({ note: 'short', unread: true })
    await updateTaskRaw(id, { note: NOTE })
    expect(row()).toMatchObject({ note: NOTE })
    expect(await getTask(id)).toMatchObject({ note: NOTE, unread: true })
  })
})

describe('the writers of a task row', () => {
  it('each UPDATE built from a task names the columns that changed (rowChanges), so the row keeps its size', () => {
    const src = fs.readFileSync(path.resolve(__dirname, '../../src/core/task-manager.ts'), 'utf8')
    const built = [...src.matchAll(/`UPDATE tasks SET \$\{([^}]*)/g)].map((m) => m[1])
    expect(built.length).toBeGreaterThanOrEqual(5)
    expect(built.filter((clause) => !clause!.startsWith('setClauseOf(changes)'))).toEqual([])
  })
})
