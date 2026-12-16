/**
 * Every way an outside caller's words reach a session that carries who it is carries its program too
 * (src/core/program-owner.ts). The vouched plugin job (plugin-jobs/job-caller.ts) and the program owner
 * are the two named outside senders, read by the one reader (sessions/request-caller.ts) and handed on
 * the same paths: a route's send or start, a start that continues a conversation, a continue into a
 * moved task. 2026-12-16: a runner's task_send reached its session anonymous; a new path that hands the
 * job on and drops the program would bring that back for it. Static scan: each hand-off of
 * `X.callerJob` has a hand-off of `X.callerProgram` beside it, in the same file, as many times.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, it, expect } from 'vitest'

const SRC = path.resolve(import.meta.dirname, '../../src')
/** The reader that makes both (it names them, it hands nothing on). */
const READER = 'core/sessions/request-caller.ts'

function files(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name)
    return e.isDirectory() ? files(p) : e.name.endsWith('.ts') ? [p] : []
  })
}

/** Each spelling a hand-off of the job takes, and the program's beside it: an object spread, a stored
 *  deferred start's field (workspaces/launch.ts), and its replay (workspaces/manager.ts). */
const PAIRS: Array<[RegExp, RegExp]> = [
  [/\.\.\.\((\w+)\.callerJob \? \{ callerJob: \1\.callerJob \} : \{\}\)/g, /\.\.\.\((\w+)\.callerProgram \? \{ callerProgram: \1\.callerProgram \} : \{\}\)/g],
  [/\.\.\.\((\w+)\.callerSid && \1\.callerJob \? \{ caller_job:/g, /\.\.\.\((\w+)\.callerProgram \? \{ caller_program:/g],
  [/\.\.\.callerJobOf\((\w+)\)/g, /\.\.\.callerProgramOf\((\w+)\)/g],
  // A stored start replayed from its row (sessions/start-queue.ts): its program goes with it.
  [/startSessionForTask\(\{ \.\.\.(\w+)\.params,/g, /\.\.\.callerProgramOf\((\w+)\)/g],
]

describe('the program owner rides every hand-off of the vouched job', () => {
  const rows = files(SRC).map((f) => {
    const text = fs.readFileSync(f, 'utf8')
    const owners = PAIRS.flatMap(([job, program], kind) => {
      const ids = new Set([...text.matchAll(job)].map((m) => m[1]!))
      return [...ids].map((o) => ({
        owner: `${o} (spelling ${kind})`,
        job: [...text.matchAll(job)].filter((m) => m[1] === o).length,
        program: [...text.matchAll(program)].filter((m) => m[1] === o).length,
      }))
    })
    return { file: path.relative(SRC, f), owners }
  }).filter((r) => r.owners.length && r.file !== READER)

  it('finds the hand-offs it guards (the scan is live)', () => {
    expect(rows.map((r) => r.file).sort()).toEqual(expect.arrayContaining([
      'core/sessions/task-session-claim.ts', 'core/sessions/task-start.ts', 'web/routes/messages-v1.ts', 'web/routes/task-v1.ts',
      'core/workspaces/launch.ts', 'core/workspaces/manager.ts', 'core/sessions/start-queue.ts',
    ]))
  })

  it.each(rows.map((r) => r.file))('%s hands the program on as often as the job', (file) => {
    const row = rows.find((r) => r.file === file)!
    for (const o of row.owners) expect(o.program, `${file}: ${o.owner}: the job handed on ${o.job}x, the program ${o.program}x`).toBe(o.job)
  })
})
