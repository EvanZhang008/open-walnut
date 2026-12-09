/**
 * A browser spec that reads a session pill in a /tasks table row turns the Session column on.
 * The column left the default layout (tasks-table-columns.ts TP_DEFAULT_COLUMNS: Priority and
 * Updated), so a row draws no `.task-session-pill` unless the person picked the column; a spec
 * that expects one without picking it waits for a pill that is never drawn
 * (codex-status-parity.spec.ts sat in the known failures that way).
 *
 * The guard also fails if the default ever takes the Session column back, so this rule and its
 * reason are looked at again then.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { LS_TASKS_PAGE_COLUMNS, TP_DEFAULT_COLUMNS } from '../../web/src/components/tasks/tasks-table-columns'

const DIR = path.resolve(__dirname, '../../tests/e2e/browser')

/** A spec that looks for a session pill inside a /tasks table row. */
export function readsTableSessionPill(text: string): boolean {
  return /\.tp-row\b/.test(text) && /\.task-session-pill\b/.test(text)
}

/** It turns the column on: its stored choice before the page loads, or the column chooser's Session box. */
export function turnsSessionColumnOn(text: string): boolean {
  return text.includes(LS_TASKS_PAGE_COLUMNS) || /data-column="session"/.test(text)
}

describe('the /tasks Session column in browser specs', () => {
  it('is off by default', () => {
    expect(TP_DEFAULT_COLUMNS).not.toContain('session')
  })

  it('every spec that reads a table row session pill turns the column on', () => {
    const files = (fs.readdirSync(DIR, { recursive: true }) as string[]).filter((f) => f.endsWith('.ts'))
    const readers = files.filter((f) => readsTableSessionPill(fs.readFileSync(path.join(DIR, f), 'utf8')))
    expect(readers).toEqual(expect.arrayContaining(['codex-status-parity.spec.ts']))
    const missing = readers.filter((f) => !turnsSessionColumnOn(fs.readFileSync(path.join(DIR, f), 'utf8')))
    expect(missing, `pick the Session column (tasks-columns-menu) or set localStorage '${LS_TASKS_PAGE_COLUMNS}' before the page loads`).toEqual([])
  })
})
