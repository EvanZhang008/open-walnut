/**
 * Every phase write made for a task's report says which report it is for (`byReport`), so the task
 * writer marks the move on that report in the same write (src/core/user-status.ts reportWithOwnMove).
 *
 * Without the mark, a move that lands more than the clock slack after the report was stamped makes the
 * report read as older than its own move, and every reader drops it (2026-12-26: a task that had left its
 * decision to an open letter asked the user the same decision again; tests/e2e/report-late-phase-move.test.ts).
 *
 * A file moves a phase for a report when it works the phase out of one (phaseForReport), or writes one
 * under a report's own source. Such a file must be listed here, with how many moves it makes.
 */
import path from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import { callsNamed } from '../helpers/source-calls.js'
import { loadSources, type SourceSet } from '../helpers/source-files.js'

const ROOT = path.resolve(__dirname, '../..')
/** The task writers, by their own name: called on the module, or on an inline import of it, they count too. */
const WRITERS = ['updateTask', 'updateTaskRaw', 'updateTasksRaw']
const REPORT_SOURCE = /["'](?:status-report|report-set)["']/
const FROM_REPORT = /\bphaseForReport\(/

/** `moves`: the phase writes made for a report, each with byReport. `why`: what the file does with the report's phase. */
const SITES: Record<string, { moves: number; why: string }> = {
  'src/core/sessions/report-phase.ts': { moves: 1, why: 'a turn end\'s own report moves its task (applyReportPhase), at once or at start' },
  'src/core/sessions/report-set.ts': { moves: 1, why: 'a report set by a call (task_report_set, task_update, a person) moves its task' },
  'src/core/phase.ts': { moves: 0, why: 'standingRoutineWaits only asks what the last report would park; the park is Walnut\'s, at the reap of an idle session, long after that turn' },
  'src/core/user-status-sync.ts': { moves: 0, why: 'workBesideAsk only asks where the report alone would put a task with a question open, to read its work there; it writes no phase' },
}

/** The calls in `text` that write a phase, printed without comments. */
function phaseWrites(text: string, file: string): string[] {
  return callsNamed(text, WRITERS, file).filter((call) => /\bphase\s*[:,}]/.test(call))
}

describe('a phase write made for a report', () => {
  let src: SourceSet
  beforeAll(async () => { src = await loadSources(ROOT, ['src']) }, 60_000)

  it.each([
    ['by its own name', "await updateTaskRaw(id, { phase }, { source: 'status-report' })"],
    ['on the module', "await tm.updateTask(id, { phase: next }, { source: 'report-set' })"],
    ['on the module, imported inline', "await (await import('./task-manager.js')).updateTaskRaw(id, { phase }, { source: 'status-report' })"],
    ['in a then of the import', "void import('./task-manager.js').then((m) => m.updateTasksRaw([{ id, patch: { phase } }], { source: 'status-report' }))"],
  ])('is found however the writer is called: %s', (_how, code) => {
    const found = phaseWrites(code, 'made-up.ts')
    expect(found).toHaveLength(1)
    expect(found[0]).toMatch(REPORT_SOURCE)
  })

  it('is no other call, and no write without a phase', () => {
    expect(phaseWrites("await tm.readTask(id, { phase }); await updateTaskRaw(id, { title }); updateTaskRawLater(id, { phase })", 'made-up.ts')).toEqual([])
  })

  it('is made only in the files listed here', () => {
    const found = src.files.filter((f) => {
      const code = src.code(f)
      return FROM_REPORT.test(code) || (REPORT_SOURCE.test(code) && phaseWrites(src.text(f), f).some((c) => REPORT_SOURCE.test(c)))
    })
    expect(found.sort(), 'a new file moves a phase for a report: pass byReport to the write and list the file').toEqual(Object.keys(SITES).sort())
  })

  it.each(Object.entries(SITES))('%s marks each move it makes for a report', (file, { moves, why }) => {
    const writes = phaseWrites(src.text(file), file)
    const marked = writes.filter((c) => /\bbyReport\s*[:,}]/.test(c))
    expect(marked.length, `${file} (${why}): moves with byReport`).toBe(moves)
    // Of the files that make one, every phase write is a report's own.
    if (moves) expect(writes.filter((c) => !marked.includes(c)), `${file}: a phase write without byReport`).toEqual([])
    expect(writes.filter((c) => REPORT_SOURCE.test(c) && !marked.includes(c))).toEqual([])
  })
})
