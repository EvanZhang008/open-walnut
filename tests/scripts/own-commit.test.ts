/**
 * The mac-shaped rehearsal's checks against B's commit (scripts/leader-switch/own-commit.ts): B's commit is its own
 * may-act line of a record above the handover, never the target job's step times, which come later.
 *
 * 2026-11-30, at load 40: the check failed by 15 ms (minted 03:50:57.202, the target job's start-target 03:50:57.217)
 * with the commit already standing: the job sees the commit at its next look at the witnesses and writes start-target
 * after the service role. The seeded run below has that skew.
 */
import { describe, expect, it } from 'vitest'
import { commitAfterServerGone, mintAfterOwnCommit } from '../../scripts/leader-switch/own-commit.js'
import type { MayActLine } from '../../src/core/leader/switch/records.js'
import type { LogLine } from '../../scripts/leader-switch/rehearsal.js'

const iso = (ms: number) => new Date(Date.parse('2026-11-30T03:50:57.000Z') + ms).toISOString()
const may = (ms: number, record: number, machine = 'machine-b', event: MayActLine['event'] = 'lease'): MayActLine =>
  ({ at: iso(ms), t: Date.parse(iso(ms)), machine, event, mayAct: true, record })
const line = (ms: number, message: string): LogLine => ({ time: iso(ms), subsystem: 'session', message, hostAlias: 'machine-h' })
const HELD = "bridge: no machine token minted until the leader switch's commit is confirmed (a mint may revoke the host's credential)"
const CONFIRM = "bridge: the leader switch's commit is confirmed; minting the machine tokens it held back"
const MINT = 'bridge: machine token minted'

describe('B minted H\'s token only after its own commit stood', () => {
  it('a mint right after the commit passes, though the target job wrote its start-target later (the 2026-11-30 skew)', () => {
    const startTarget = Date.parse(iso(217))
    const mayAct = [may(-9000, 8, 'machine-a'), may(100, 9)]
    const log = [line(-2100, HELD), line(190, CONFIRM), line(202, MINT)]
    // The old reference: the mint 15 ms before the job's start-target read as a mint before the commit.
    expect(Date.parse(iso(202)) >= startTarget).toBe(false)
    const r = mintAfterOwnCommit({ machine: 'machine-b', handover: 8, mayAct, log })
    expect(r).toMatchObject({ ok: true, commitAt: Date.parse(iso(100)), mintAt: Date.parse(iso(202)) })
    expect(r.why).toMatch(/102 ms after, released by the commit gate/)
  })

  it('a mint before B noted its record above the handover fails', () => {
    const r = mintAfterOwnCommit({ machine: 'machine-b', handover: 8, mayAct: [may(300, 9)], log: [line(190, CONFIRM), line(202, MINT)] })
    expect(r.ok).toBe(false)
    expect(r.why).toMatch(/the mint came before the commit/)
  })

  it('a mint the gate did not release fails, whatever the times', () => {
    expect(mintAfterOwnCommit({ machine: 'machine-b', handover: 8, mayAct: [may(100, 9)], log: [line(202, MINT)] }).why).toMatch(/not released by the commit gate/)
    expect(mintAfterOwnCommit({ machine: 'machine-b', handover: 8, mayAct: [may(100, 9)], log: [line(202, MINT), line(250, CONFIRM)] }).ok).toBe(false)
  })

  it('only B\'s own record above the handover counts as its commit', () => {
    // The handover itself, and another machine's lines, are no commit of B's.
    const r = mintAfterOwnCommit({ machine: 'machine-b', handover: 8, mayAct: [may(50, 8), may(60, 12, 'machine-a')], log: [line(190, CONFIRM), line(202, MINT)] })
    expect(r.ok).toBe(false)
    expect(r.why).toMatch(/noted no record above handover 8/)
    expect(mintAfterOwnCommit({ machine: 'machine-b', handover: 8, mayAct: [may(100, 9)], log: [] })).toMatchObject({ ok: false, why: 'no mint' })
  })
})

describe('B\'s commit stood only after A\'s server process had ended', () => {
  it('a commit before A\'s server was gone fails, though the target job wrote its start-target after (the old check passed it)', () => {
    const goneSeenAt = Date.parse(iso(0))
    const startTarget = Date.parse(iso(600))
    // The old check: the job's start-target at or after A's stop.
    expect(startTarget >= goneSeenAt).toBe(true)
    const r = commitAfterServerGone({ machine: 'machine-b', handover: 8, mayAct: [may(-50, 9)], goneSeenAt, oneClock: true })
    expect(r.ok).toBe(false)
    expect(r.why).toMatch(/the commit stood 50 ms before the old server was seen gone/)
  })

  it('a commit after A\'s server was gone passes', () => {
    expect(commitAfterServerGone({ machine: 'machine-b', handover: 8, mayAct: [may(-9000, 8), may(1200, 9)], goneSeenAt: Date.parse(iso(0)), oneClock: true }))
      .toMatchObject({ ok: true, commitAt: Date.parse(iso(1200)) })
  })

  it('proves nothing without one clock, a seen end, or a commit of B\'s', () => {
    const base = { machine: 'machine-b', handover: 8, mayAct: [may(1200, 9)], goneSeenAt: Date.parse(iso(0)), oneClock: true }
    expect(commitAfterServerGone({ ...base, oneClock: false }).why).toMatch(/two machines/)
    expect(commitAfterServerGone({ ...base, goneSeenAt: null }).why).toMatch(/never seen gone/)
    expect(commitAfterServerGone({ ...base, mayAct: [may(1200, 8), may(1300, 9, 'machine-a')] }).why).toMatch(/noted no record above handover 8/)
  })
})
