/**
 * Every server clock has a wake class (clock-wake-table.ts): after a wake, a timer that does real work takes its
 * turn (src/core/background-turns.ts) instead of starting with every other due timer. A clock added without a
 * class fails here; one classified `turn` that does not ask fails; the timers not yet read may only get fewer.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { asksAt, clocksIn, codeOf, rearmingIn } from './clock-scan.js'
import { CLOCKS, REARMING, type Clock } from './clock-table.js'
import { WAKE_ASKERS, WAKE_CLOCKS, WAKE_LATER, WAKE_REARMING, type Wake } from './clock-wake-table.js'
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
        if (classes === 'later') continue
        const code = codeOf(read(file))
        const found = t.at(code)
        expect(classes.length, `${file}: one wake class a timer`).toBe(t.clocks[file]!.length)
        classes.forEach((c: Wake, i) => {
          const timer = found[i]!
          // A runPeriodic tick asks by construction (periodic-task.ts); it can only be a turn.
          if (timer.periodic) expect(c, `${file} timer ${i + 1} is a runPeriodic tick`).not.toBe('later')
          if (timer.periodic && c !== 'later') expect(c[0], `${file} timer ${i + 1} is a runPeriodic tick`).toBe('turn')
          if (c !== 'later' && c[0] === 'turn' && !timer.periodic) expect(asksAt(code, timer.at, ASK), `${file} timer ${i + 1} (${c[1]}) asks for its turn`).toBe(true)
        })
      }
    })
  }

  it('the timers not yet read for the wake rule only get fewer', () => {
    let later = 0
    for (const t of tables) {
      for (const [file, classes] of Object.entries(t.wake)) {
        later += classes === 'later' ? t.clocks[file]!.length : classes.filter((c) => c === 'later').length
      }
    }
    // A new timer in a `later` file raises the count: classify it (turn or light) instead.
    expect(later, 'a new timer is classified turn or light, not later').toBeLessThanOrEqual(WAKE_LATER)
    expect(later, `fewer timers are later now: lower WAKE_LATER to ${later}`).toBe(WAKE_LATER)
  })

  it('each job that asks where no timer scan sees it asks with its name, and every name has its place in the order', () => {
    const ordered = [...TURN_ORDER, ...TURN_LAST] as string[]
    for (const [file, [name, why]] of Object.entries(WAKE_ASKERS)) {
      const code = codeOf(read(file))
      expect(read(file), `${file}: ${why}`).toMatch(new RegExp(`ackgroundTurn\\('${name.replace('.', '\\.')}'`))
      expect(code).toContain(ASK)
      expect(ordered, `${name}: give it a place in TURN_ORDER (background-turns.ts)`).toContain(name)
    }
    // runPeriodic's names: each periodic clock's name has its place too.
    for (const file of Object.keys(CLOCKS)) {
      const src = read(file)
      for (const m of src.matchAll(/runPeriodic\(\s*(?:reaps\s*\?\s*)?'([\w.-]+)'(?:\s*:\s*'([\w.-]+)')?/g)) {
        for (const name of [m[1], m[2]].filter(Boolean) as string[]) expect(ordered, `${file}: runPeriodic('${name}') has no place in TURN_ORDER`).toContain(name)
      }
    }
  })
})
