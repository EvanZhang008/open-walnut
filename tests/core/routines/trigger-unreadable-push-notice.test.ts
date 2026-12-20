/**
 * The two server ends of an unreadable check (trigger-unreadable-core.ts): the wire def says the
 * server reads the report only while the trigger_unreadable_reports experiment is on (an older
 * daemon drops the field; a daemon given no field keeps the quiet run it always had), and the
 * notice its task reads says the watch is blind, why, and what to do.
 */
import { describe, it, expect, afterEach } from 'vitest'
import { checkDefOf, unreadableReports, type CheckJob } from '../../../src/core/routines/trigger-push.js'
import { buildUnreadableNotice } from '../../../src/core/routines/trigger-health.js'
import { validateTriggerDef, triggersSetHash } from '../../../src/providers/trigger-check-core.js'

const job = {
  id: 'r-1', name: 'Review watch', enabled: true, schedule: { kind: 'every', everyMs: 600_000 },
  executor: { type: 'session', config: { target: 't-1', prompt: 'p' } },
  check: { run: 'bash check.sh', host: 'devhost' }, state: {},
} as unknown as CheckJob

afterEach(() => unreadableReports.forget())

describe('the wire def', () => {
  it('carries takesUnreadable only while the experiment is on, and the daemon keeps it', () => {
    unreadableReports.set(false)
    const off = checkDefOf(job)
    expect(off.takesUnreadable).toBeUndefined()
    unreadableReports.set(true)
    const on = checkDefOf(job)
    expect(on.takesUnreadable).toBe(true)
    const v = validateTriggerDef(JSON.parse(JSON.stringify(on)))
    expect(v.ok && v.def.takesUnreadable).toBe(true)
    // A flip moves the set's hash, so the host writes the set it now holds.
    expect(triggersSetHash([on])).not.toBe(triggersSetHash([off]))
    // A def without the field hashes as it always did.
    expect(validateTriggerDef({ ...off, takesUnreadable: 'yes' }).ok && (validateTriggerDef({ ...off, takesUnreadable: 'yes' }) as any).def.takesUnreadable).toBeUndefined()
  })
})

describe('the notice', () => {
  it('says the watch is blind since when, why, and that silence is not no change', () => {
    const since = Date.UTC(2026, 11, 20, 4, 0)
    const atMs = since + 35 * 60_000
    const text = buildUnreadableNotice(
      { type: 'trigger.checked', id: 'r-1', atMs, outcome: 'error', error: 'could not read: HTTP 401 Unauthenticated', durationMs: 1, nextRunAtMs: atMs, consecutiveErrors: 0, unreadable: true },
      { found: true, disabled: false, jobName: 'Review watch', host: 'devhost', checkRun: 'bash check.sh', tellUnreadable: { sinceMs: since }, error: 'could not read: HTTP 401 Unauthenticated' },
    )
    expect(text).toContain('Trigger cannot read')
    expect(text).toContain('for 35 minutes, since 2026-12-20T04:00:00.000Z')
    expect(text).toContain('could not read: HTTP 401 Unauthenticated')
    expect(text).toContain('does not mean nothing changed')
    expect(text).toContain('trigger_test')
  })
})
