/**
 * A message written while the session compacts says so at once (experiment compaction_hold_note).
 * 2026-12-11: four of his lines waited 67 to 165 s behind a 161 s auto-compaction with nothing
 * under them; after a minute the generic note offered Send now, which cannot help then.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { COMPACTING_MESSAGE, COMPACTION_WAIT_NOTE, compactionInProgress } from '../../src/core/stream/compaction-notice.js'

const ROOT = resolve(import.meta.dirname, '..', '..')

describe('compactionInProgress', () => {
  it('is the open progress row of a compaction, and nothing else', () => {
    expect(compactionInProgress([{ type: 'system', variant: 'compact', progress: true }])).toBe(true)
    expect(compactionInProgress([{ type: 'text' }, { type: 'system', variant: 'compact', progress: false }])).toBe(false)
    expect(compactionInProgress([{ type: 'system', variant: 'error', progress: true }])).toBe(false)
    expect(compactionInProgress([])).toBe(false)
  })

  it('the note says why and how long, in words of its own', () => {
    expect(COMPACTION_WAIT_NOTE).toMatch(/compacting its context/)
    expect(COMPACTION_WAIT_NOTE).toMatch(/1 to 3 minutes/)
    expect(COMPACTION_WAIT_NOTE).not.toMatch(/as soon as/)
    expect(COMPACTION_WAIT_NOTE).not.toBe(COMPACTING_MESSAGE)
  })
})

describe('the chat reads a running compaction by one rule (ratchet)', () => {
  const web = readFileSync(join(ROOT, 'web/src/components/sessions/SessionChatHistory.tsx'), 'utf8')

  it('the working line and the note both read one compactionInProgress of the stream; no copy of the rule by hand', () => {
    expect(web.match(/compactionInProgress\(/g)).toHaveLength(1)
    expect(web).not.toMatch(/variant === 'compact' && b\.progress === true/)
    expect(web.match(/streamCompacting/g)!.length).toBeGreaterThanOrEqual(3)
  })

  it('the note and the Send now note are never on one bubble, and a failing queue read keeps its error', () => {
    expect(web).toMatch(/\{compactionWait && \(/)
    expect(web).toMatch(/\{!compactionWait && !heldIds\.has\(m\.queueId\)/)
    expect(web).toMatch(/const compactionWait = compactingNow && !queueSync\?\.error/)
  })
})
