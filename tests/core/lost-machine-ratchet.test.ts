/**
 * A machine is lost while its task works: until the session is back or given up, its task is not handed to its owner.
 * One gate holds it, on every path that hands a task back for its session's end: applySessionPhase (phase.ts) reads
 * who carries the session on from its record (`restartLoss`). 2026-12-31: three fixes of single paths later, two more
 * were seen on real machines. What breaks the gate is one of two things, so each is counted here:
 *  - a write of NEED_ACTION beside the gate. Each is listed with why no session's end leads to it;
 *  - a write of a pod's sessions as ended that does not say who carries them on.
 * What runs every path against every such state is tests/e2e/lost-machine-every-path.test.ts.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '../..')
function files(dir: string): string[] {
  return fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name)
    return e.isDirectory() ? files(p) : /\.ts$/.test(e.name) && !/\.d\.ts$/.test(e.name) ? [p] : []
  })
}
const code = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf8').split('\n').filter((l) => !/^\s*(\*|\/\/|\/\*)/.test(l))

/** Writers of the phase beside applySessionPhase: how many, and why a lost machine never leads there. */
const BESIDE_THE_GATE: Record<string, { count: number; why: string }> = {
  'src/core/status-consistency.ts': { count: 1, why: 'only a WAITING task that asks the user' },
  'src/core/task-wait-until.ts': { count: 2, why: 'only a WAITING task: its clock ran out, or its trigger was switched off' },
  'src/core/task-manager.ts': { count: 1, why: 'a park the session itself asked for, which asks the user' },
  'src/core/task-db.ts': { count: 1, why: 'a migration of an old phase name' },
  'src/core/user-status.ts': { count: 1, why: 'an input of the derived status, stored nowhere' },
  'src/core/routines/run-start-deps.ts': { count: 1, why: 'a routine that could not start: no turn ran' },
  'src/core/sessions/owed-to-user.ts': { count: 1, why: 'the session\'s own call, so it runs' },
  'src/core/sessions/item-taken-back.ts': { count: 1, why: 'only a COMPLETE task the user took an item back of' },
  'src/core/sessions/hold-box.ts': { count: 1, why: 'only a COMPLETE task that still owes the user' },
  'src/web/routes/tasks.ts': { count: 1, why: 'the user\'s undo' },
  'src/web/routes/test-task-fixture.ts': { count: 1, why: 'a test-only route' },
}

describe('a machine lost while its task works', () => {
  it('no write of NEED_ACTION beside the gate, but the listed ones', () => {
    const found: Record<string, number> = {}
    for (const f of files('src')) {
      const n = code(f).filter((l) => /\bphase\s*[:=]\s*'NEED_ACTION'/.test(l)).length
      if (n) found[f] = n
    }
    expect(found, 'hand the task back through applySessionPhase, or list the writer with why no session\'s end leads to it')
      .toEqual(Object.fromEntries(Object.entries(BESIDE_THE_GATE).map(([f, v]) => [f, v.count])))
  })

  it('a pod\'s session is written as ended together with who carries it on', () => {
    const bare = files('src/core/pods').flatMap((f) => code(f)
      .filter((l) => /process_status:\s*'(stopped|error)'/.test(l) && !/restartLoss/.test(l)).map((l) => `${f}: ${l.trim().slice(0, 120)}`))
    expect(bare).toEqual([])
  })
})
