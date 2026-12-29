/**
 * A session's "needs you" says when it was last checked, and stops reading as fact once that is
 * too long ago (the matter may have been settled since, so an old ask needs a fresh check
 * before it is shown as current): the status stamps it (user-status.ts), every surface prints the same words
 * (checkedLine), Main's and a lead's Brief prompt lists the asks with their time (briefSectionLines),
 * and the re-check clock asks the owning session again (sessions/needs-recheck.ts recheckDue).
 */
import { describe, it, expect } from 'vitest'
import {
  NEEDS_RECHECK_MS, UNVERIFIED_AFTER_MS, checkedLine, deriveUserStatus, type StatusReport,
} from '../../src/core/user-status.js'
import { MAX_RECHECKS, recheckBody, recheckDue } from '../../src/core/sessions/needs-recheck.js'
import { briefRules, briefSectionLines } from '../../src/core/sessions/brief.js'
import type { Task } from '../../src/core/types.js'

const NOW = Date.parse('2026-10-28T18:00:00Z')
const ago = (ms: number) => new Date(NOW - ms).toISOString()
const H = 3_600_000
const asks = (at: string): StatusReport => ({ at, state: 'needs', ask: 'Sign in on the Mac' })

describe('the stamp', () => {
  it('a session ask carries when its report said it, and is fact until UNVERIFIED_AFTER_MS', () => {
    const s = deriveUserStatus({ phase: 'NEED_ACTION', hasSession: true, processStatus: 'idle', report: asks(ago(2 * H)), phaseChangedAt: ago(2 * H) }, NOW)
    expect(s).toMatchObject({ state: 'needs', source: 'session', checkedAt: ago(2 * H), checkedBy: 'session' })
    expect(s.unverified).toBeUndefined()
    const old = deriveUserStatus({ phase: 'NEED_ACTION', hasSession: true, processStatus: 'idle', report: asks(ago(UNVERIFIED_AFTER_MS + 60_000)), phaseChangedAt: ago(UNVERIFIED_AFTER_MS + 60_000) }, NOW)
    expect(old.unverified).toBe(true)
  })

  it('the newest of the report and the phase move is the last word; a report older than the move is stamped when it was said', () => {
    const s = deriveUserStatus({ phase: 'NEED_ACTION', hasSession: true, processStatus: 'idle', report: asks(ago(1 * H)), phaseChangedAt: ago(1 * H + 3_000) }, NOW)
    expect(s.checkedAt).toBe(ago(1 * H))
    // Written before the latest move: its ask still stands (2026-11-19, user-status.ts openAskOf
    // askStands: a wake that ran no turn took a task off NEED_ACTION and the ask read as a watch),
    // so it says when it was last said, never the move, which would read as a fresh check.
    const old = deriveUserStatus({ phase: 'NEED_ACTION', hasSession: true, processStatus: 'idle', report: asks(ago(9 * H)), phaseChangedAt: ago(1 * H) }, NOW)
    expect(old).toMatchObject({ state: 'needs', ask: 'Sign in on the Mac', checkedAt: ago(9 * H) })
  })

  it('the move a report itself caused is no check: applied at a restart hours later, the ask is as old as its report', () => {
    const [said, moved, now] = ['2026-10-28T08:00:00.000Z', '2026-10-28T16:00:00.000Z', Date.parse('2026-10-28T16:01:00Z')]
    const input = { phase: 'NEED_ACTION' as const, hasSession: true, processStatus: 'idle' as const, phaseChangedAt: moved }
    const own = deriveUserStatus({ ...input, report: { ...asks(said), own_move: { moved, report: said } } }, now)
    expect(own).toMatchObject({ state: 'needs', checkedAt: said, checkedBy: 'session', unverified: true })
    // As it reads without the mark.
    const { checkedAt, checkedBy, unverified } = deriveUserStatus({ ...input, report: asks(said) }, now)
    expect({ checkedAt, checkedBy, unverified }).toEqual({ checkedAt: own.checkedAt, checkedBy: own.checkedBy, unverified: own.unverified })
  })

  it("a trigger's run is shown beside the ask, never counted as its check (it watches the task, maybe not this ask)", () => {
    const s = deriveUserStatus({ phase: 'NEED_ACTION', hasSession: true, processStatus: 'idle', report: asks(ago(20 * H)), phaseChangedAt: ago(20 * H), checkRanAt: ago(10 * 60_000) }, NOW)
    expect(s).toMatchObject({ checkedAt: ago(20 * H), checkedBy: 'session', watchedAt: ago(10 * 60_000), unverified: true })
    expect(checkedLine(s, NOW)!.text).toBe('Not verified: last checked 20 hours ago, may be done already; its trigger ran 10 minutes ago')
  })

  it("Walnut's own hand-back words and the moment before a report carry no stamp", () => {
    const back = deriveUserStatus({ phase: 'NEED_ACTION', hasSession: true, processStatus: 'idle', phaseChangedAt: ago(30 * H) }, NOW)
    expect(back).toMatchObject({ state: 'read', toRead: 'turn' })
    expect(back.checkedAt).toBeUndefined()
    expect(back.unverified).toBeUndefined()
    const pending = deriveUserStatus({ phase: 'NEED_ACTION', hasSession: true, processStatus: 'idle', reportPending: true, phaseChangedAt: ago(60_000) }, NOW)
    expect(pending).toMatchObject({ state: 'waiting', transient: true })
  })

  it("Walnut's own records (a letter, a prompt) carry no stamp: they are live", () => {
    const s = deriveUserStatus({ phase: 'NEED_ACTION', hasSession: true, processStatus: 'idle', openLetter: 'Approve the send', phaseChangedAt: ago(30 * H) }, NOW)
    expect(s.state).toBe('needs')
    expect(s.source).toBe('letter')
    expect(s.checkedAt).toBeUndefined()
    expect(checkedLine(s, NOW)).toBeNull()
  })
})

describe('a stopped team', () => {
  it('a member reads as waiting for the resume, not as a session that stopped for no reason', () => {
    const base = { phase: 'NEED_ACTION', hasSession: true, processStatus: 'stopped', hasLeader: true, teamStoppedAt: ago(2 * 60_000), phaseChangedAt: ago(60_000) } as const
    const s = deriveUserStatus({ ...base, report: { at: ago(H), state: 'working' } }, NOW)
    expect(s).toMatchObject({ state: 'waiting', kind: 'lead' })
    expect(s.waitingOn).toContain('Its team was stopped')
    // Its own ask still needs the user.
    expect(deriveUserStatus({ ...base, report: asks(ago(30_000)) }, NOW).state).toBe('needs')
    // A turn it ran after the stop speaks for itself.
    const ran = deriveUserStatus({ ...base, report: { at: ago(30_000), state: 'waiting', waiting_kind: 'task', waiting_on: 'The review' } }, NOW)
    expect(ran.waitingOn ?? '').not.toContain('Its team was stopped')
    // A failure still speaks before the stop, and is its lead's to retry (2026-11-09), unless it is the user's kind.
    expect(deriveUserStatus({ ...base, processStatus: 'error', errorMessage: 'boom' }, NOW).waitingOn).toContain('Its lead, to retry it')
    expect(deriveUserStatus({ ...base, processStatus: 'error', errorMessage: 'API Error: 401 unauthorized' }, NOW).source).toBe('error')
  })
})

describe('the words every surface prints', () => {
  it('checked a while ago, by its check, or not verified', () => {
    expect(checkedLine({ state: 'needs', source: 'session', checkedAt: ago(2 * H), checkedBy: 'session' }, NOW)).toEqual({ text: 'Checked 2 hours ago', unverified: false })
    expect(checkedLine({ state: 'needs', source: 'session', checkedAt: ago(H), watchedAt: ago(5 * 60_000) }, NOW)).toEqual({ text: 'Checked 1 hour ago; its trigger ran 5 minutes ago', unverified: false })
    expect(checkedLine({ state: 'needs', source: 'session', checkedAt: ago(9 * H), unverified: true }, NOW))
      .toEqual({ text: 'Not verified: last checked 9 hours ago, may be done already', unverified: true })
    expect(checkedLine({ state: 'working' }, NOW)).toBeNull()
  })
})

describe('the re-check clock', () => {
  const needsTask = (checkedAt: string, extra: Partial<Task> = {}) => ({
    phase: 'NEED_ACTION', status: 'in_progress',
    user_status: { state: 'needs' as const, source: 'session' as const, ask: 'Sign in on the Mac', checkedAt },
    ...extra,
  }) as Task

  it('is due once the ask went NEEDS_RECHECK_MS unchecked, not before', () => {
    expect(recheckDue(needsTask(ago(NEEDS_RECHECK_MS - 60_000)), { nowMs: NOW })).toBe(false)
    expect(recheckDue(needsTask(ago(NEEDS_RECHECK_MS + 60_000)), { nowMs: NOW })).toBe(true)
  })

  it('asks MAX_RECHECKS times in a row, one per period, then never, however the session rewords its ask', () => {
    const t = needsTask(ago(30 * H), { needs_recheck: { at: ago(NEEDS_RECHECK_MS + 60_000), count: 2, ask: 'Sign in on the Mac' } })
    expect(recheckDue(t, { nowMs: NOW })).toBe(true)
    expect(recheckDue({ ...t, needs_recheck: { at: ago(H), count: 2, ask: 'Sign in on the Mac' } }, { nowMs: NOW })).toBe(false)
    // Past the cap it stops (2026-12-23).
    expect(recheckDue({ ...t, needs_recheck: { at: ago(NEEDS_RECHECK_MS + 60_000), count: MAX_RECHECKS, ask: 'Sign in on the Mac' } }, { nowMs: NOW })).toBe(false)
    expect(recheckDue({ ...t, needs_recheck: { at: ago(25 * H), count: MAX_RECHECKS, ask: 'Sign in on the Mac, then tell me' } }, { nowMs: NOW })).toBe(false)
  })

  it('an ephemeral server never asks about a status it copied (checked before it started)', () => {
    expect(recheckDue(needsTask(ago(10 * H)), { nowMs: NOW, notBefore: NOW - H })).toBe(false)
  })

  it('a done task and a prompt are never re-checked; a letter is, by its task\'s last report, unless the task is parked', () => {
    expect(recheckDue({ ...needsTask(ago(10 * H)), phase: 'COMPLETE' } as Task, { nowMs: NOW })).toBe(false)
    const over = (extra: Partial<Task>) => ({ ...needsTask(ago(10 * H)), ...extra }) as Task
    const letter = { state: 'needs', source: 'letter', ask: 'x', at: ago(10 * H) } as Task['user_status']
    expect(recheckDue(over({ user_status: { ...letter!, source: 'prompt' } }), { nowMs: NOW })).toBe(false)
    expect(recheckDue(over({ user_status: letter }), { nowMs: NOW })).toBe(true)
    expect(recheckDue(over({ user_status: { ...letter!, at: ago(H) } }), { nowMs: NOW })).toBe(false)
    expect(recheckDue(over({ user_status: letter, phase: 'WAITING' }), { nowMs: NOW })).toBe(false)
  })

  it('the note names the ask, how long ago, and asks for a check script', () => {
    const body = recheckBody('Sign in on the Mac', ago(5 * H), NOW)
    expect(body).toContain('"Sign in on the Mac", last checked 5 hours ago')
    expect(body).toContain('trigger_create, wait:false')
  })
})

describe("the Brief's live list of what needs the user", () => {
  const t = (id: string, extra: Partial<Task>): Task => ({ id, title: `T ${id}`, phase: 'NEED_ACTION', status: 'in_progress', project: 'Acme', ...extra }) as Task
  const lead = t('lead', { org_role: 'lead', phase: 'IN_PROGRESS' })
  const tasks = [
    lead,
    t('a', { parent_task_id: 'lead', user_status: { state: 'needs', source: 'session', ask: 'Sign in on the Mac', checkedAt: ago(9 * H), unverified: true } }),
    t('b', { parent_task_id: 'lead', user_status: { state: 'needs', source: 'session', ask: 'Pick a <name>', checkedAt: ago(2 * H), checkedBy: 'session' } }),
    t('c', { parent_task_id: 'lead', user_status: { state: 'needs', source: 'letter', ask: 'Approve the send' } }),
    t('d', { parent_task_id: 'lead', phase: 'COMPLETE', status: 'done', user_status: { state: 'needs', source: 'session', ask: 'old', checkedAt: ago(H) } }),
    t('e', { parent_task_id: 'lead', phase: 'IN_PROGRESS', user_status: { state: 'working' } }),
  ]

  it('lists each open ask with when it was checked, marks the old ones NOT VERIFIED, and escapes words', () => {
    const lines = briefSectionLines(lead, tasks, NOW).needs
    expect(lines).toHaveLength(3)
    expect(lines.find((l) => l.includes('T a'))).toContain('"Sign in on the Mac" (NOT VERIFIED: last checked 9 hours ago, the user may have done it already)')
    expect(lines.find((l) => l.includes('T b'))).toContain('"Pick a &lt;name&gt;" (checked 2 hours ago by its session)')
    expect(lines.find((l) => l.includes('T c'))).toContain("(Walnut's live record)")
    const prompt = briefRules({ hadBrief: true, sections: { needs: lines, working: [], waiting: [] } })
    expect(prompt).toContain('never as a step the user still owes')
    expect(prompt).toContain(lines[0])
  })
})
