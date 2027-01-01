/**
 * Every reader of "which sessions are there" on the companion takes companionSessionRows or
 * companionTaskSessionRows (src/core/companion-sessions.ts), which join the sessions the companion
 * started on its own machine to its copy of the primary's. A reader of the copy alone says "Not started"
 * of a task that runs there.
 */
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const SRC = path.resolve(__dirname, '../../../src')
/** The files that may read the copy alone, each with why. */
const COPY_ALONE: Readonly<Record<string, string>> = {
  'core/replication/kinds/sessions.ts': 'the copy itself',
  'core/companion-sessions.ts': 'the one place that joins the two',
  'core/leader/own-started.ts': 'whether the copy names a session started here already',
  'core/leader/start-doors.ts': 'what a press started already, after taskStarted said nothing was started here',
  'core/leader/start-here.ts': 'the task\'s sessions of the primary, beside own-started\'s own answer',
}

describe('the readers of the companion\'s sessions', () => {
  it('only the listed files read the copy of the primary\'s sessions alone', () => {
    const readers = (readdirSync(SRC, { recursive: true }) as string[])
      .filter((f) => f.endsWith('.ts') && /\breadCompanion(?:Task)?Sessions\b/.test(readFileSync(path.join(SRC, f), 'utf8')))
      .sort()
    expect(readers).toEqual(Object.keys(COPY_ALONE).sort())
  })
})
