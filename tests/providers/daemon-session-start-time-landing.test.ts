/**
 * A new session's start time lands from an async read (daemon-session-start.ts landStartTime).
 * The record that takes it must still be this one, running, on this pid: a CLI that failed fast
 * (record dead) or a record replaced meanwhile must not re-commit an owner for a process that is gone.
 */
import { describe, expect, it, vi } from 'vitest'
import { landStartTime } from '../../src/providers/daemon-session-start.js'

const START = 'Mon Dec  1 01:04:04 2026'
type S = Parameters<typeof landStartTime>[2]
const record = (over: Record<string, unknown> = {}): S =>
  ({ pid: 4242, state: 'running', startTime: null, startTimeRead: Promise.resolve(null), ...over }) as unknown as S

describe('landStartTime', () => {
  it('fills the identity of a running record and commits it to the owner record', () => {
    const s = record(); const sessions = new Map([['sid', s]]); const commit = vi.fn()
    expect(landStartTime(sessions, 'sid', s, 4242, START, commit)).toBe(true)
    expect(s.startTime).toBe(START)
    expect(s.startTimeRead).toBeNull()
    expect(commit).toHaveBeenCalledWith(4242, START)
  })

  it('a record that died while the read was pending is not committed again', () => {
    const s = record({ state: 'dead' }); const sessions = new Map([['sid', s]]); const commit = vi.fn()
    expect(landStartTime(sessions, 'sid', s, 4242, START, commit)).toBe(false)
    expect(s.startTime).toBeNull()
    expect(commit).not.toHaveBeenCalled()
  })

  it.each([
    ['a replaced record', () => new Map([['sid', record()]]), record(), 4242, START],
    ['a record removed meanwhile', () => new Map<string, S>(), record(), 4242, START],
    ['another pid', () => null, record({ pid: 7 }), 4242, START],
    ['a read that found nothing', () => null, record(), 4242, null],
    ['an identity that was filled already', () => null, record({ startTime: 'Mon Dec  1 00:00:00 2026' }), 4242, START],
  ])('%s keeps what it has', (_name, mapOf, s, pid, startTime) => {
    const sessions = mapOf() ?? new Map([['sid', s]]); const commit = vi.fn()
    expect(landStartTime(sessions as never, 'sid', s, pid, startTime, commit)).toBe(false)
    expect(commit).not.toHaveBeenCalled()
  })
})

// The cron bookkeeping keys on the process identity, start time included (cronProcess). Taken while
// the start time is still being read, it never matched the live process and every job the CLI armed
// read as another process's (2026-12-02, session-cron-metadata-wire and session-cron-supervision).
// So every identity-keyed cron call in cmdStart lives in armCronMetadata, which runs again once the
// start time lands.
describe('cmdStart takes the cron identity again once the start time lands', () => {
  it('every cronProcess(sessionData) call is inside armCronMetadata, re-run after landStartTime', async () => {
    const { readFileSync } = await import('node:fs')
    const src = readFileSync(new URL('../../src/providers/daemon-session-start.ts', import.meta.url), 'utf8')
    const arm = src.match(/const armCronMetadata = \(\) => \{\n([\s\S]*?)\n    \}\n/)
    expect(arm, 'armCronMetadata is defined in cmdStart').toBeTruthy()
    const inside = (arm![1].match(/cronProcess\(sessionData\)/g) ?? []).length
    const all = (src.match(/cronProcess\(sessionData\)/g) ?? []).length
    expect(inside).toBeGreaterThan(0)
    expect(all, 'a cronProcess(sessionData) call outside armCronMetadata keys on a start time that may not have landed').toBe(inside)
    expect(src).toMatch(/if \(landStartTime\([^\n]*\)\) armCronMetadata\(\)/)
  })
})
