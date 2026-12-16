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

const JOB = /\.\.\.\((\w+)\.callerJob \? \{ callerJob: \1\.callerJob \} : \{\}\)/g
const PROGRAM = /\.\.\.\((\w+)\.callerProgram \? \{ callerProgram: \1\.callerProgram \} : \{\}\)/g

describe('the program owner rides every hand-off of the vouched job', () => {
  const rows = files(SRC).map((f) => {
    const text = fs.readFileSync(f, 'utf8')
    const count = (re: RegExp, owner: string) => [...text.matchAll(re)].filter((m) => m[1] === owner).length
    const owners = new Set([...text.matchAll(JOB)].map((m) => m[1]!))
    return { file: path.relative(SRC, f), owners: [...owners].map((o) => ({ owner: o, job: count(JOB, o), program: count(PROGRAM, o) })) }
  }).filter((r) => r.owners.length && r.file !== READER)

  it('finds the hand-offs it guards (the scan is live)', () => {
    expect(rows.map((r) => r.file).sort()).toEqual(expect.arrayContaining([
      'core/sessions/task-session-claim.ts', 'core/sessions/task-start.ts', 'web/routes/messages-v1.ts', 'web/routes/task-v1.ts',
    ]))
  })

  it.each(files(SRC).map((f) => path.relative(SRC, f)).filter((f) => rows.some((r) => r.file === f)))('%s hands the program on as often as the job', (file) => {
    const row = rows.find((r) => r.file === file)!
    for (const o of row.owners) expect(o.program, `${file}: ${o.owner}.callerJob handed on ${o.job}x, ${o.owner}.callerProgram ${o.program}x`).toBe(o.job)
  })
})
