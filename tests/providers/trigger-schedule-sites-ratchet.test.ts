/**
 * Ratchet: every place the host's Walnut server sets when a trigger runs next is listed here with
 * why it may, so a new one is a decision, not an accident.
 *
 * 2026-12-11: the boot armed every check 15 s out, whatever its slot, and a 2 h check on the Mac ran
 * after each of six deploys (trigger-restart-keeps-slot.test.ts). A trigger armed again over the
 * memory it kept goes through newArmedTrigger and says `keepSlot` (the same trigger coming back keeps
 * its slot; a new, resumed or handed-back one runs soon). Anything else that moves `nextRunAtMs`
 * earlier must say why a restart is not what moves it.
 *
 * A new site: decide whether a restart can reach it; if so, the slot the last run set must hold
 * (firstCheckAtMs). Then add it below with that reason.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const DIR = path.resolve(__dirname, '../../src/providers')

/** `file: the line, trimmed` -> why it may set the next run. */
const KNOWN: Record<string, string> = {
  'daemon-trigger-runs.ts: entry.nextRunAtMs = firstCheckAtMs(keptSlotMs(state, cadence), cadence, now, delayMs)':
    'the same check coming back keeps the slot its last run set',
  'daemon-trigger-runs.ts: entry.nextRunAtMs = clockDueMs(clock, now, Math.max(0, delayMs))':
    'a clock keeps its own slot (clockDueMs never moves it earlier)',
  'daemon-trigger-runs.ts: entry.nextRunAtMs = next ?? Number.POSITIVE_INFINITY':
    'a clock slot ran: the next slot of its schedule',
  'daemon-trigger-runs.ts: entry.nextRunAtMs = now + triggerCadenceMs(entry)':
    'a check ran and answered: one cadence on',
  'daemon-trigger-runs.ts: entry.nextRunAtMs = nextRunAfterError(endedAt, hostSlow ? Math.max(triggerCadenceMs(entry), CHECK_ERROR_BACKOFF_MS) : triggerCadenceMs(entry), excused ? strain : null, shellBroken !== null)':
    'a check failed: one cadence on, or a few minutes when the machine slept through it or can run no command (a run, never a restart)',
  'daemon-trigger-set.ts: entry.nextRunAtMs = Number.POSITIVE_INFINITY':
    'a released clock only replays its fires: it never runs',
  'daemon-trigger-set.ts: entry.nextRunAtMs = Math.min(entry.nextRunAtMs, now + Math.min(TRIGGER_FIRST_RUN_DELAY_MS, entry.def.everyMs - TRIGGER_TICK_MS))':
    'a check that failed while no server took its report retries on return (failedAway), never one a server read',
  "daemon-trigger-set.ts: armedTriggers.set(triggerKey(home, def.id), newArmedTrigger(home, def, readTriggerState(home, def.id, now), now, delay, { keepSlot: true }))":
    'boot: the set on disk is the same triggers coming back',
  'daemon-trigger-set.ts: armedTriggers.set(key, newArmedTrigger(home, def, state, now, TRIGGER_FIRST_RUN_DELAY_MS, { keepSlot, keepFires: !!draining }))':
    'a push: keepSlot unless this server disarmed it, booted without it in its set, or takes it back draining',
}

/** What sets the next run: an assignment to nextRunAtMs, or arming a trigger. */
const SITE = /\.nextRunAtMs\s*=(?!=)|armedTriggers\.set\(|newArmedTrigger\(/

function sites(): string[] {
  const out = new Set<string>()
  for (const name of fs.readdirSync(DIR).filter((f) => f.endsWith('.ts')).sort()) {
    for (const raw of fs.readFileSync(path.join(DIR, name), 'utf8').split('\n')) {
      const line = raw.trim()
      if (line.startsWith('//') || line.startsWith('*') || line.startsWith('/*')) continue
      // The definition itself is no site (its body's assignment is).
      if (line.startsWith('function newArmedTrigger(')) continue
      if (SITE.test(line)) out.add(`${name}: ${line}`)
    }
  }
  return [...out].sort()
}

describe('ratchet: who sets when a host trigger runs next', () => {
  it('every site is a known one, with its reason', () => {
    const found = sites()
    const unknown = found.filter((s) => !(s in KNOWN))
    expect(unknown, 'a new place sets a trigger\'s next run: decide if a restart reaches it, keep the slot if so (see the header), then list it').toEqual([])
    const gone = Object.keys(KNOWN).filter((k) => !found.includes(k))
    expect(gone, 'a listed site is gone or changed: update the list').toEqual([])
  })

  it('every arm says whether it keeps the slot', () => {
    for (const s of sites().filter((x) => x.includes('newArmedTrigger('))) expect(s).toMatch(/keepSlot/)
  })

  // 2026-12-23: a failed run was reported at its end and recorded a few ms later, so keptSlotMs did not know its
  // check as the last run and a restart lost the next run it had set.
  it('a run is recorded at the time its check is reported at', () => {
    const text = fs.readFileSync(path.join(DIR, 'daemon-trigger-runs.ts'), 'utf8')
    const marks = [...text.matchAll(/apply(?:MachineFault|CheckError)\(entry\.state, (\w+)\)|applyCheckOutcome\(entry\.state, output, decision, (\w+),|type: 'trigger\.checked', id: entry\.def\.id, atMs: (\w+)/g)]
    let recorded: string | undefined
    const pairs: Array<[string | undefined, string]> = []
    for (const m of marks) {
      if (m[3] === undefined) recorded = m[1] ?? m[2]
      else pairs.push([recorded, m[3]])
    }
    expect(pairs.length, 'the scan finds the runs').toBeGreaterThanOrEqual(4)
    expect(pairs.filter(([kept, told]) => kept !== told), 'record the run and report its check with one time').toEqual([])
  })
})
