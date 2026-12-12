/**
 * Every server clock has a wake class (clock-wake-table.ts): after a wake, a timer that does real work takes its
 * turn (src/core/background-turns.ts) instead of starting with every other due timer.
 *
 * What fails here: a file or a timer the scan finds (setInterval, runPeriodic, a setTimeout naming its own function)
 * with no class; a timer classed turn whose tick does not ask; a runPeriodic tick not classed turn; a later entry with
 * no reason; a change in the count of later entries; a file under src/ that asks for a turn itself (every
 * `backgroundTurn(` and `withBackgroundTurn(` call, clock-scan.ts turnAskers) and is not in WAKE_ASKERS, or asks with
 * another name, has no place in the turn order, or does not ask homeWritesStopped() once its turn is granted (after
 * `await turn`, or inside the job withBackgroundTurn runs). What it cannot see: the light class is the author's word
 * (no scan checks it), and a job re-armed from another function that does not ask is not found at all
 * (clock-wake-table.ts says why).
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { asksAt, clocksIn, codeOf, rearmingIn, turnAskers } from './clock-scan.js'
import { CLOCKS, REARMING, type Clock } from './clock-table.js'
import { UNREAD, WAKE_ASKERS, WAKE_CLOCKS, WAKE_LATER, WAKE_REARMING, type Wake } from './clock-wake-table.js'
import { TURN_LAST, TURN_ORDER } from '../../../../src/core/background-turns.js'

const ROOT = path.resolve(__dirname, '../../../..')
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
/** The call a turn is asked with: backgroundTurn( or withBackgroundTurn(. */
const ASK = 'ackgroundTurn('

const resolved = (list: Clock[]): Array<Exclude<Clock, 'same'>> => {
  const out: Array<Exclude<Clock, 'same'>> = []
  for (const c of list) out.push(c === 'same' ? out.at(-1)! : c)
  return out
}
/** The files whose timers a server runs (a file of `not-server` timers only is not one). */
const serverFiles = (table: Record<string, Clock[]>) =>
  Object.entries(table).filter(([, list]) => resolved(list).some(([kind]) => kind !== 'not-server')).map(([f]) => f).sort()

const tables = [
  { label: 'WAKE_CLOCKS', clocks: CLOCKS, wake: WAKE_CLOCKS, at: (code: string) => clocksIn(code).map((c) => ({ at: c.at, periodic: c.kind === 'periodic' })) },
  { label: 'WAKE_REARMING', clocks: REARMING, wake: WAKE_REARMING, at: (code: string) => rearmingIn(code).map((at) => ({ at, periodic: false })) },
]

describe('every clock has a wake class', () => {
  for (const t of tables) {
    it(`${t.label}: one class a server timer, a timer classified turn asks for its turn`, () => {
      expect(Object.keys(t.wake).sort(), `classify each new file's timers in clock-wake-table.ts ${t.label} (turn or light)`).toEqual(serverFiles(t.clocks))
      for (const [file, classes] of Object.entries(t.wake)) {
        const code = codeOf(read(file))
        const found = t.at(code)
        expect(classes.length, `${file}: one wake class a timer`).toBe(t.clocks[file]!.length)
        classes.forEach(([kind, why]: Wake, i) => {
          const timer = found[i]!
          expect(why.trim().length, `${file} timer ${i + 1}: a reason`).toBeGreaterThan(10)
          // A runPeriodic tick asks by construction (periodic-task.ts); it can only be a turn.
          if (timer.periodic) expect(kind, `${file} timer ${i + 1} is a runPeriodic tick`).toBe('turn')
          if (kind === 'turn' && !timer.periodic) expect(asksAt(code, timer.at, ASK), `${file} timer ${i + 1} (${why}) asks for its turn`).toBe(true)
        })
      }
    })
  }

  it('the later entries only get fewer, and each has a reason', () => {
    let later = 0
    for (const t of tables) for (const classes of Object.values(t.wake)) later += classes.filter(([kind]) => kind === 'later').length
    expect(UNREAD[1].length).toBeGreaterThan(10)
    expect(later, `the count of later entries changed: set WAKE_LATER to ${later} (lower is the only way it should move)`).toBe(WAKE_LATER)
  })

  it('every job that asks for a turn itself is listed with its name, has its place in the order, and asks the switch gate after its wait', () => {
    const ordered = [...TURN_ORDER, ...TURN_LAST] as string[]
    // Every direct ask under src/ (clock-scan.ts turnAskers), so a new asker cannot stay out of the list.
    const askers = turnAskers(ROOT)
    expect(Object.keys(askers).sort(), 'list a new asker in clock-wake-table.ts WAKE_ASKERS').toEqual(Object.keys(WAKE_ASKERS).sort())
    for (const [file, [name, why]] of Object.entries(WAKE_ASKERS)) {
      expect(askers[file]!.map((a) => a.name), `${file}: ${why} asks with its name`).toEqual(askers[file]!.map(() => name))
      expect(ordered, `${name}: give it a place in TURN_ORDER (background-turns.ts)`).toContain(name)
      // A leader switch's stop may begin while it waits: the gate is asked again once the turn is granted.
      for (const ask of askers[file]!) expect(ask.gatedAfterGrant('homeWritesStopped()'), `${file}: homeWritesStopped() after the wait for its turn`).toBe(true)
    }
    // runPeriodic's names: each periodic clock's name has its place too.
    for (const file of Object.keys(CLOCKS)) {
      const src = read(file)
      for (const m of src.matchAll(/runPeriodic\(\s*(?:reaps\s*\?\s*)?'([\w.-]+)'(?:\s*:\s*'([\w.-]+)')?/g)) {
        for (const n of [m[1], m[2]].filter(Boolean) as string[]) expect(ordered, `${file}: runPeriodic('${n}') has no place in TURN_ORDER`).toContain(n)
      }
    }
  })
})
