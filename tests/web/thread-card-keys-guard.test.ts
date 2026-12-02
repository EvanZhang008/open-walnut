/**
 * Which keys a Threads card shows, by where it stands (web/src/components/org/thread-card-actions.ts).
 * 2026-12-01, the user, on a Working card that had Acknowledge: "if it is imporgress why it has ack?
 * it shoudl only has follow up right, why ack, it is already wip". Acknowledge is only on a card whose
 * result is in; every other open card has Follow up alone. The source half fails when a new
 * Acknowledge button appears anywhere in the web without going through the one rule.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { showsAcknowledge } from '../../web/src/components/org/thread-card-actions.js'

const STATES = ['new', 'working', 'pending', 'needs', 'answered'] as const

describe('Acknowledge is only on a card whose result is in', () => {
  it.each(STATES)('an open card in state %s', (state) => {
    // needs: only where its ask row is off (threads_one_card off); the card draws no key row otherwise.
    expect(showsAcknowledge({ state })).toBe(state === 'answered' || state === 'needs')
  })
  it('a closed card never has it (it has Reopen)', () => {
    for (const state of STATES) expect(showsAcknowledge({ state, closed: { how: 'acked' } })).toBe(false)
  })
  it('a state Walnut adds later is not acknowledgeable until it says so here', () => {
    expect(showsAcknowledge({ state: 'some-new-state' })).toBe(false)
  })
})

function walk(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name)
    return e.isDirectory() ? walk(p) : /\.tsx$/.test(e.name) ? [p] : []
  })
}

describe('every Acknowledge button in the web goes through the rule', () => {
  it('each element that reads Acknowledge is gated by showsAcknowledge or an answered-only group', () => {
    const loose: string[] = []
    for (const file of walk(path.join(process.cwd(), 'web/src'))) {
      const lines = fs.readFileSync(file, 'utf8').split('\n')
      lines.forEach((line, i) => {
        if (!/>Acknowledge<\/button>/.test(line)) return
        // The gate is on the same line (the JSX condition in front of the button).
        if (/showsAcknowledge\(t\)/.test(line) || /group === 'read'/.test(line)) return
        loose.push(`${path.relative(process.cwd(), file)}:${i + 1}`)
      })
    }
    expect(loose, 'gate the button with showsAcknowledge (thread-card-actions.ts)').toEqual([])
  })
})
