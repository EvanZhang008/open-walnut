/**
 * Each machine of a rehearsal world keeps its own places (scripts/leader-switch/world.ts ownMachinePlaces).
 *
 * A test run's harness moves some places a machine keeps under its HOME to one place for its whole worker
 * (tests/setup/runtime-dir-isolation.ts, global-setup.ts), and every machine of a world inherits that. Two
 * real machines never share them. The borrow-browser e2e (2026-11-30): A started its Main right before the
 * switch, so the one spawn journal named A's home for that session; B resumed it after the switch and its
 * daemon refused B's switch stop of it as "started by another Walnut", so the switch back waited out the
 * commit window and rolled back, in about half the runs.
 *
 * The class: every variable the harness points at a place (an absolute path) is either given per machine by
 * the world, or named here with why each process names it itself. A new one the harness moves fails here
 * until the world gives each machine its own.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { describeMachine, ownMachinePlaces, REPO } from '../../scripts/leader-switch/world.js'
import { spawnJournalPath } from '../../src/providers/external-session-scan-core.js'

const HARNESS = ['tests/setup/runtime-dir-isolation.ts', 'tests/setup/global-setup.ts']

/** Places every process of a world is given by its caller anyway, so the worker's value never reaches one. */
const PER_PROCESS: Record<string, string> = {
  OPEN_WALNUT_HOME: 'every server, job and CLI of a world is started with OPEN_WALNUT_HOME naming its own home',
}

/** `process.env.NAME = <value>` in the harness files, with the assigned text. */
function harnessAssignments(): Array<{ name: string; value: string; file: string }> {
  const out: Array<{ name: string; value: string; file: string }> = []
  for (const file of HARNESS) {
    const text = fs.readFileSync(path.join(REPO, file), 'utf8')
    for (const m of text.matchAll(/process\.env\.([A-Z][A-Z0-9_]*)\s*=(?!=)\s*([^\n;]+)/g)) out.push({ name: m[1]!, value: m[2]!.trim(), file })
  }
  return out
}

/** A place: an absolute path in this worker (the same harness ran here), or a value built as one. */
function isPlace(name: string, value: string): boolean {
  const now = process.env[name]
  if (now && path.isAbsolute(now)) return true
  return /path\.join|tmpdir\(|testRuntime|testHome/.test(value)
}

describe('every machine of a rehearsal world keeps its own places', () => {
  it('the harness files still move places (the parse finds them)', () => {
    const names = new Set(harnessAssignments().map((a) => a.name))
    for (const n of ['WALNUT_DAEMON_DIR', 'WALNUT_SPAWN_JOURNAL', 'WALNUT_TASK_DIR_ROOT', 'WALNUT_DAEMON_PREVIOUS_ROOT']) expect(names.has(n), n).toBe(true)
  })

  it('every place the harness moves for its worker is given per machine, under the machine\'s own folder', () => {
    const a = describeMachine('/tmp/rehearsal-x/a', 'a', 4741)
    const b = describeMachine('/tmp/rehearsal-x/b', 'b', 4742)
    const places = [...new Set(harnessAssignments().filter((x) => isPlace(x.name, x.value)).map((x) => x.name))]
    const shared = places.filter((n) => !PER_PROCESS[n]).flatMap((n) => {
      const va = a.env[n]
      const vb = b.env[n]
      const own = (v: string | undefined, dir: string) => !!v && path.isAbsolute(v) && path.resolve(v).startsWith(dir + path.sep)
      return own(va, a.dir) && own(vb, b.dir) && va !== vb ? [] : [`${n}: machine A ${va ?? '(inherits the worker\'s)'}, machine B ${vb ?? '(inherits the worker\'s)'}`]
    })
    expect(shared, 'give it per machine in ownMachinePlaces (scripts/leader-switch/world.ts), where that machine\'s own HOME puts it').toEqual([])
  })

  it('the spawn journal goes back where the daemon puts it with no override (its HOME), not a new place', () => {
    const dir = '/tmp/rehearsal-x/a'
    expect(ownMachinePlaces(dir).WALNUT_SPAWN_JOURNAL).toBe(spawnJournalPath(dir, {}))
    expect(spawnJournalPath(dir, {})).toBe(path.join(dir, '.open-walnut', 'local', 'spawn-journal.jsonl'))
  })
})
