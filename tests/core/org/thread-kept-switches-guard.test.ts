/**
 * Every switch handed in to a file the kept readings can reach (a `let x: () => ...` reader that the
 * server and the web each set, as thread-answer-facts.ts setHoldingAckRead) is part of their key
 * (thread-kept.ts keptReadsSwitch), or is listed here with why no kept reading reads it.
 *
 * thread-view.ts exchangesOf and thread-answer-replaced.ts answerReplacedInRequests keep their answer
 * per read-only thread across reads, keyed on the switch epoch and these readers' answers
 * (2026-12-14). A reader added later and left out of the key would leave every kept reading stale
 * when it changes, and nothing else would notice: the freezer catches a change of what is kept, not
 * a stale key.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ORG = path.resolve(__dirname, '../../../src/core/org')

/** Readers no kept reading reaches, with why. */
const NOT_READ: Record<string, string> = {
  'reads-nothing.ts choiceInForce': 'threads_choice_reads_box: read by choiceLeftUnread, never by exchangesOf or a correction verdict',
  'handed-work-read.ts readHandedWork': 'the handed work clock: read by the overdue rules, never by exchangesOf or a correction verdict',
}

/** The files of src/core/org that `entry` imports, transitively, itself included. */
function reached(entries: readonly string[]): string[] {
  const seen = new Set<string>()
  const todo = [...entries]
  while (todo.length) {
    const f = todo.pop()!
    if (seen.has(f) || !fs.existsSync(path.join(ORG, f))) continue
    seen.add(f)
    for (const m of fs.readFileSync(path.join(ORG, f), 'utf8').matchAll(/from '\.\/([\w.-]+)\.js'/g)) todo.push(`${m[1]}.ts`)
  }
  return [...seen].sort()
}

describe('the switches a kept reading is keyed on', () => {
  it('every handed-in switch the kept readings can reach is in their key, or listed with why not', () => {
    const missing: string[] = []
    const found: string[] = []
    for (const f of reached(['thread-view.ts', 'thread-answer-replaced.ts'])) {
      const src = fs.readFileSync(path.join(ORG, f), 'utf8')
      for (const m of src.matchAll(/^let (\w+): \(\) =>/gm)) {
        const name = `${f} ${m[1]}`
        found.push(name)
        const keyed = src.includes(`keptReadsSwitch(() => ${m[1]}())`)
        if (!keyed && !NOT_READ[name]) missing.push(name)
      }
    }
    expect(missing, 'handed-in switches neither in the kept key nor listed').toEqual([])
    // The scan reads what it should: the readers known today are found.
    expect(found).toEqual(expect.arrayContaining(['thread-answer-facts.ts holdingAckIn', 'reads-nothing.ts inForce', 'thread-answer-replaced.ts inForce']))
    for (const name of Object.keys(NOT_READ)) expect(found, `listed ${name} still exists`).toContain(name)
  })
})
