/**
 * The trial's offline check compares a new home's databases with the copy they were made from,
 * table by table. The task rows' change log (task-db.ts taskChangeLogStatements) gets an entry for
 * each row a write changes, the promotion's own rewrite of the task places among them, so its count
 * is no data of the copy: the check leaves it out and still compares the tasks.
 * 2026-12-16: a switch to another HOME prefix rolled back on "task_row_changes 5 (the copy 4)".
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createMockConstants } from '../../../helpers/mock-constants.js'

vi.mock('../../../../src/constants.js', () => createMockConstants('walnut-self-check-change-log'))

import Database from '../../../../src/lib/sqlite.js'
import { taskChangeLogSql, TASK_CHANGE_LOG_TABLE } from '../../../../src/core/task-db.js'
import { offlineCheck, readCopyFacts } from '../../../../src/core/leader/switch/self-check.js'
import { moveRoots } from '../../../../src/core/leader/switch/promote.js'
import { homePathRules } from '../../../../src/core/leader/switch/home-path-rules.js'
import type { BatchFile } from '../../../../src/core/standby/types.js'

let root = ''
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'leader-self-check-log-')) })
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }) })

const TASKS = 'tasks/tasks.sqlite'

function run(home: string, sql: string, ...args: string[]): void {
  const db = new Database(path.join(home, TASKS))
  try { db.prepare(sql).run(...args) } finally { db.close() }
}

describe('the trial\'s offline check of a task store with its change log', () => {
  it('a rewrite of the tasks\' places in the new home (a log entry each) passes; a task lost, or one more, still fails', async () => {
    const home = path.join(root, 'home')
    fs.mkdirSync(path.join(home, 'tasks'), { recursive: true })
    const db = new Database(path.join(home, TASKS))
    db.exec('CREATE TABLE tasks (id TEXT PRIMARY KEY, payload TEXT)')
    db.exec(taskChangeLogSql())
    for (const id of ['a', 'b', 'c']) db.prepare('INSERT INTO tasks VALUES (?, ?)').run(id, JSON.stringify({ cwd: '/old/home/work' }))
    db.close()
    const files = [{ p: TASKS, size: fs.statSync(path.join(home, TASKS)).size, h: 'x', db: 1 }] as unknown as BatchFile[]
    const facts = await readCopyFacts(home, files)
    expect(facts.tableRows?.[TASKS]).toMatchObject({ tasks: 3, [TASK_CHANGE_LOG_TABLE]: 3 })
    const o = { facts, home, files, roots: moveRoots({ previousHome: '/old/home', home }), rules: homePathRules() }

    // The promotion's rewrite of every task's place: UPDATEs in place, which the log's trigger records.
    run(home, 'UPDATE tasks SET payload = ?', JSON.stringify({ cwd: path.join(home, 'work') }))
    const rewritten = await offlineCheck(o)
    expect(rewritten.problems).toEqual([])
    expect(rewritten.ok).toBe(true)

    // The tasks are still compared: one lost fails it, its delete's log entry named nowhere.
    run(home, "DELETE FROM tasks WHERE id = 'b'")
    expect((await offlineCheck(o)).problems.join('; ')).toBe(`${TASKS}: rows in the new home differ from the copy it was made from: tasks 2 (the copy 3)`)
    // And one more task than the copy held.
    run(home, 'INSERT INTO tasks VALUES (?, ?)', 'b', '{}')
    run(home, 'INSERT INTO tasks VALUES (?, ?)', 'd', '{}')
    expect((await offlineCheck(o)).problems.join('; ')).toBe(`${TASKS}: rows in the new home differ from the copy it was made from: tasks 4 (the copy 3)`)
  })

  it('a table of that name in another database is compared as any other', async () => {
    const home = path.join(root, 'home')
    fs.mkdirSync(home, { recursive: true })
    const file = path.join(home, 'other.sqlite')
    const db = new Database(file)
    db.exec(`CREATE TABLE ${TASK_CHANGE_LOG_TABLE} (seq INTEGER PRIMARY KEY, id TEXT)`)
    db.prepare(`INSERT INTO ${TASK_CHANGE_LOG_TABLE} (id) VALUES ('a')`).run()
    db.close()
    const files = [{ p: 'other.sqlite', size: fs.statSync(file).size, h: 'x', db: 1 }] as unknown as BatchFile[]
    const facts = await readCopyFacts(home, files)
    const db2 = new Database(file)
    db2.prepare(`INSERT INTO ${TASK_CHANGE_LOG_TABLE} (id) VALUES ('b')`).run()
    db2.close()
    const check = await offlineCheck({ facts, home, files, roots: moveRoots({ previousHome: '/old/home', home }), rules: homePathRules() })
    expect(check.problems.join('; ')).toMatch(new RegExp(`other\\.sqlite: rows in the new home differ from the copy it was made from: ${TASK_CHANGE_LOG_TABLE} 2 \\(the copy 1\\)`))
  })
})
