/**
 * The one user-facing status (src/core/user-status.ts): the state is the task's own phase, and
 * the facts and the session's report only give the words. A surface that counts letters, Board
 * choices and reports on its own can disagree with the tasks' phases. The task system already
 * holds a status, so every surface reads that one.
 */
import { describe, it, expect, vi } from 'vitest'
// The words a Mac server writes ("this Mac"), on any machine the test runs on (src/core/own-machine.ts).
vi.hoisted(() => { process.env.WALNUT_LEADER_PLATFORM = 'darwin' })
import { deriveUserStatus, countUserStates, userStatusLine, STALE_REPORT_MS, RESULT_TO_READ, TURN_TO_READ, type StatusReport, type UserStatusInput } from '../../src/core/user-status.js'
import { phaseForReport, reportMayMovePhase } from '../../src/core/sessions/report-phase.js'
import { PHASE_ORDER, TERMINAL_PHASES } from '../../src/core/phase.js'

const NOW = Date.parse('2026-10-26T05:35:00Z')
const ago = (ms: number) => new Date(NOW - ms).toISOString()
const report = (r: Partial<StatusReport>): StatusReport => ({ at: ago(60_000), ...r })
const PHASES = ['TODO', 'IN_PROGRESS', 'WAITING', 'NEED_ACTION', 'COMPLETE'] as const

describe('the state is the phase', () => {
  // A done report does not move a worker to WAITING (report-phase.ts), and one left IN_PROGRESS
  // must not read "It stopped, and nothing will wake it". A done report reads the same in every
  // open phase, the phases enumerated from the source so a new one is covered too.
  it('a done report reads finished in every open phase: its lead checks it, else the user reads it', () => {
    const open = PHASE_ORDER.filter((p) => !TERMINAL_PHASES.has(p))
    expect(open.length).toBeGreaterThan(2)
    for (const phase of open) {
      const base = { phase, hasSession: true, processStatus: 'stopped', phaseChangedAt: ago(5 * 60_000), report: report({ state: 'done' }) } as const
      expect(deriveUserStatus({ ...base, hasLeader: true }, NOW), phase).toMatchObject({ state: 'waiting', kind: 'lead' })
      expect(deriveUserStatus(base, NOW), phase).toMatchObject({ state: 'read', toRead: 'result', waitingOn: RESULT_TO_READ })
      for (const who of [{ isMain: true }, { isLead: true }]) {
        expect(deriveUserStatus({ ...base, ...who }, NOW), phase).toMatchObject({ state: 'waiting', kind: 'you' })
      }
    }
  })
  // A task that needs a person's answer must not read Waiting: an open ask of the user is
  // Needs you in every phase, whatever watches or workers it holds (user-status-ask-first.test.ts).
  it('needs you in every open phase while it asks the user, whatever watches, letters or workers it holds', () => {
    const noisy: Partial<UserStatusInput> = {
      hasSession: true, processStatus: 'idle', openLetter: 'Pick a design', openChoice: 'Which host?',
      report: report({ state: 'needs', ask: 'Approve?' }), triggers: ['CI watch'], openWorkers: 2,
    }
    // A TODO with a session was started (startedPhaseOf): it reads as a turn that ended.
    const want = { TODO: 'needs', IN_PROGRESS: 'needs', WAITING: 'needs', NEED_ACTION: 'needs', COMPLETE: 'done' }
    for (const phase of PHASES) expect(deriveUserStatus({ phase, ...noisy }, NOW).state, phase).toBe(want[phase])
  })

  it('a live prompt needs the user (the session machine moves the phase with it)', () => {
    expect(deriveUserStatus({ phase: 'IN_PROGRESS', processStatus: 'running', pendingPermissionTool: 'AskUserQuestion' }, NOW))
      .toMatchObject({ state: 'needs', source: 'prompt', ask: expect.stringContaining('AskUserQuestion') })
  })

  it('a complete task is done whatever else it carries', () => {
    expect(deriveUserStatus({ phase: 'COMPLETE', pendingPermissionTool: 'Bash', report: report({ state: 'needs', ask: 'x' }) }, NOW)).toEqual({ state: 'done' })
    expect(deriveUserStatus({ phase: 'IN_PROGRESS', status: 'done' }, NOW).state).toBe('done')
  })

  // Working means the task is being worked on right now, on every surface. Since 2026-11-02 its own
  // work going on without a turn (a background job, its build) is Working too (working-means-own-work.test.ts).
  it('in progress is working while a turn runs or its own work goes on, else says on whom it waits', () => {
    expect(deriveUserStatus({ phase: 'IN_PROGRESS', hasSession: true, processStatus: 'running' }, NOW).state).toBe('working')
    expect(deriveUserStatus({ phase: 'IN_PROGRESS', hasSession: false }, NOW)).toMatchObject({ state: 'waiting', kind: 'not-started' })
    expect(deriveUserStatus({ phase: 'IN_PROGRESS', hasSession: true, processStatus: 'idle', outliving: ['background'], report: report({ state: 'working' }) }, NOW))
      .toMatchObject({ state: 'working', carriesOn: 'process' })
    // An idle CLI with nothing armed waits on nobody: its claim of work is a stop (sessions/nothing-wakes.ts).
    expect(deriveUserStatus({ phase: 'IN_PROGRESS', hasSession: true, processStatus: 'idle', report: report({ state: 'working' }) }, NOW).state)
      .not.toBe('working')
    expect(deriveUserStatus({ phase: 'IN_PROGRESS', hasSession: true, processStatus: 'idle', isMain: true }, NOW))
      .toMatchObject({ state: 'waiting', kind: 'you', waitingOn: 'Your next message, or news from its teams' })
    expect(deriveUserStatus({ phase: 'IN_PROGRESS', hasSession: true, processStatus: 'idle', openWorkers: 3 }, NOW))
      .toMatchObject({ state: 'waiting', kind: 'task', waitingOn: 'Its workers (3 open)' })
    expect(deriveUserStatus({ phase: 'IN_PROGRESS', hasSession: true, processStatus: 'stopped' }, NOW)).toMatchObject({ state: 'waiting', kind: 'stuck' })
  })

  it('a running turn is Working whatever the phase says; a live prompt is the user\'s', () => {
    expect(deriveUserStatus({ phase: 'NEED_ACTION', processStatus: 'running', hasSession: true }, NOW).state).toBe('working')
    expect(deriveUserStatus({ phase: 'WAITING', processStatus: 'running', hasSession: true }, NOW).state).toBe('working')
    expect(deriveUserStatus({ phase: 'TODO', processStatus: 'running', hasSession: true }, NOW).state).toBe('working')
    expect(deriveUserStatus({ phase: 'IN_PROGRESS', processStatus: 'running', hasSession: true, pendingPermissionTool: 'Bash' }, NOW)).toMatchObject({ state: 'needs', source: 'prompt' })
  })
})

describe('the words say why', () => {
  it('a handed-back task names what the user must do: the letter, the choice, the failure, its ask, else its turn', () => {
    const base = { phase: 'NEED_ACTION', hasSession: true, processStatus: 'idle' }
    expect(deriveUserStatus({ ...base, openLetter: 'Approve the seed list' }, NOW)).toMatchObject({ source: 'letter', ask: 'Approve the seed list' })
    expect(deriveUserStatus({ ...base, openChoice: 'Raise the quota?' }, NOW)).toMatchObject({ source: 'choice', ask: 'Raise the quota?' })
    expect(deriveUserStatus({ ...base, processStatus: 'error', errorMessage: 'auth expired' }, NOW)).toMatchObject({ source: 'error', ask: expect.stringContaining('auth expired') })
    expect(deriveUserStatus({ ...base, report: report({ state: 'needs', ask: 'Approve a real iPhone test?', now: 'Fix is live.' }) }, NOW))
      .toMatchObject({ source: 'session', ask: 'Approve a real iPhone test?', now: 'Fix is live.' })
    expect(deriveUserStatus({ ...base, report: report({ state: 'waiting', waiting_kind: 'you', waiting_on: 'A real-device test when you have time' }) }, NOW))
      .toMatchObject({ source: 'session', ask: 'A real-device test when you have time' })
    // Its turn only ended: nothing is asked, only its turn to read (only a real ask reaches Needs you).
    expect(deriveUserStatus(base, NOW)).toMatchObject({ state: 'read', toRead: 'turn', waitingOn: TURN_TO_READ })
  })

  // A turn that only confirms an answer asks nothing, so no surface may read Needs you for it,
  // neither while its report is still to come nor once the report says done.
  it('a turn that only ended is not Needs you: its report still to come; a finished task is the user\'s to close', () => {
    const base = { phase: 'NEED_ACTION', hasSession: true, processStatus: 'idle', phaseChangedAt: ago(5 * 60_000) }
    // Done with no lead to check it: its result is there to read, never a Needs you and never a wait
    // on the user (tests/core/only-real-asks-need-you.test.ts).
    expect(deriveUserStatus({ ...base, report: report({ state: 'done', now: 'Plan: ship in 2.4.' }) }, NOW))
      .toMatchObject({ state: 'read', toRead: 'result', waitingOn: RESULT_TO_READ, now: 'Plan: ship in 2.4.' })
    expect(deriveUserStatus({ ...base, hasLeader: true, report: report({ state: 'done' }) }, NOW)).toMatchObject({ state: 'waiting', kind: 'lead' })
    // Main and a lead are never closed: they wait on the user's next message.
    for (const who of [{ isMain: true }, { isLead: true }]) {
      expect(deriveUserStatus({ ...base, ...who, report: report({ state: 'done' }) }, NOW)).toMatchObject({ state: 'waiting', kind: 'you', waitingOn: expect.stringContaining('next message') })
    }
    expect(deriveUserStatus({ ...base, reportPending: true }, NOW)).toMatchObject({ state: 'waiting', kind: 'other', waitingOn: expect.stringContaining('report') })
    // A done report from before the latest hand-back is an older turn's: with none coming, the turn is there to read.
    expect(deriveUserStatus({ ...base, phaseChangedAt: ago(10_000), report: report({ state: 'done', at: ago(20 * 60_000) }) }, NOW))
      .toMatchObject({ state: 'read', toRead: 'turn' })
    // What does need the user still does, report pending or not.
    expect(deriveUserStatus({ ...base, reportPending: true, openLetter: 'Approve the seed list' }, NOW)).toMatchObject({ state: 'needs', source: 'letter' })
    expect(deriveUserStatus({ ...base, reportPending: true, openChoice: 'Raise the quota?' }, NOW)).toMatchObject({ state: 'needs', source: 'choice' })
    expect(deriveUserStatus({ ...base, reportPending: true, pendingPermissionTool: 'AskUserQuestion' }, NOW)).toMatchObject({ state: 'needs', source: 'prompt' })
    expect(deriveUserStatus({ ...base, reportPending: true, processStatus: 'error', errorMessage: 'auth expired' }, NOW)).toMatchObject({ state: 'needs', source: 'error' })
    expect(deriveUserStatus({ ...base, report: report({ state: 'needs', ask: 'Pick A or B?' }), reportPending: true }, NOW)).toMatchObject({ state: 'needs', ask: 'Pick A or B?' })
  })

  // 2026-10-27: a worker whose session Walnut reaped while its tests ran read Needs you everywhere.
  it('a worker whose session stopped waits on its lead, unless its own report asks the user', () => {
    const base = { phase: 'NEED_ACTION', hasSession: true, processStatus: 'stopped', hasLeader: true, phaseChangedAt: ago(60_000) }
    expect(deriveUserStatus(base, NOW)).toMatchObject({ state: 'waiting', kind: 'lead', waitingOn: expect.stringContaining('session stopped') })
    expect(deriveUserStatus({ ...base, reportPending: true }, NOW)).toMatchObject({ state: 'waiting', kind: 'lead' })
    // An older turn's ask still stands after the stop (2026-11-19): a stop answers nothing. The
    // person's own message since does: their answer is what its next turn speaks to.
    expect(deriveUserStatus({ ...base, report: report({ state: 'needs', ask: 'Pick A or B?', at: ago(30 * 60_000) }) }, NOW)).toMatchObject({ state: 'needs', ask: 'Pick A or B?' })
    expect(deriveUserStatus({ ...base, personSpokeAt: ago(10 * 60_000), report: report({ state: 'needs', ask: 'Pick A or B?', at: ago(30 * 60_000) }) }, NOW)).toMatchObject({ kind: 'lead' })
    // Its own current report, a letter, a failed session: still the user's.
    expect(deriveUserStatus({ ...base, report: report({ state: 'needs', ask: 'Pick A or B?' }) }, NOW)).toMatchObject({ state: 'needs', ask: 'Pick A or B?' })
    expect(deriveUserStatus({ ...base, openLetter: 'Approve the seed list' }, NOW)).toMatchObject({ state: 'needs', source: 'letter' })
    // A failed session is its lead's to retry, unless only the user can fix the error.
    expect(deriveUserStatus({ ...base, processStatus: 'error' }, NOW)).toMatchObject({ state: 'waiting', kind: 'lead', waitingOn: expect.stringContaining('Its lead, to retry it') })
    expect(deriveUserStatus({ ...base, processStatus: 'error', errorMessage: 'API Error: 401 invalid api key' }, NOW)).toMatchObject({ state: 'needs', source: 'error' })
    // A credential fetch the network broke (a DNS failure) is its lead's too, never the user's.
    expect(deriveUserStatus({ ...base, processStatus: 'error', errorMessage: 'API Error: 502 could not fetch AWS credentials for example-profile: CredentialRetrievalError: dns error: failed to lookup address information: nodename nor servname provided, or not known' }, NOW))
      .toMatchObject({ state: 'waiting', kind: 'lead', waitingOn: expect.stringContaining('Its lead, to retry it') })
    // No lead: its turn is there for the user to read, with nothing asked.
    expect(deriveUserStatus({ ...base, hasLeader: false }, NOW)).toMatchObject({ state: 'read', toRead: 'turn' })
    // A lead (or Main) with no ask of its own is never a bare Needs you: the status must say what is
    // actually waited for, so it waits on the user's next message.
    expect(deriveUserStatus({ ...base, isLead: true }, NOW)).toMatchObject({ state: 'waiting', kind: 'you' })
    expect(deriveUserStatus({ ...base, hasLeader: false, isMain: true, processStatus: 'idle' }, NOW)).toMatchObject({ state: 'waiting', kind: 'you' })
    // A turn that only ended (its process alive between turns), with no ask: its lead's, too.
    expect(deriveUserStatus({ ...base, processStatus: 'idle' }, NOW)).toMatchObject({ state: 'waiting', kind: 'lead', waitingOn: expect.stringContaining('without asking you') })
    // A lead with an ask of its own is never Needs you, a state only an individual task can have:
    // its question stays in its chat, on the user there.
    expect(deriveUserStatus({ ...base, isLead: true, report: report({ state: 'needs', ask: 'Pick A or B?' }) }, NOW))
      .toMatchObject({ state: 'waiting', kind: 'you', waitingOn: expect.stringContaining('"Pick A or B?"') })
  })

  it('a report from before the latest phase move keeps its ask until the person wrote since, then lends only its words', () => {
    const before = report({ state: 'needs', ask: 'Pick A or B?', now: 'Designs sent.', at: ago(30 * 60_000) })
    const base = { phase: 'NEED_ACTION', hasSession: true, processStatus: 'idle', phaseChangedAt: ago(60_000), report: before } as const
    expect(deriveUserStatus(base, NOW)).toMatchObject({ state: 'needs', ask: 'Pick A or B?' })
    const s = deriveUserStatus({ ...base, personSpokeAt: ago(5 * 60_000) }, NOW)
    expect(s.ask).not.toBe('Pick A or B?')
    expect(s.now).toBe('Designs sent.')
  })

  // Two processes stamp a report and its phase move, so a report up to 5 s before the move is the turn's own; an answer of his in between ends that.
  it('an ask he answered within seconds is his no more once the turn his answer started moved the phase', () => {
    const at = ago(60_000), after = (ms: number) => ago(60_000 - ms), asks = report({ state: 'needs', ask: 'Pick A or B?', at })
    const base = { phase: 'NEED_ACTION', hasSession: true, processStatus: 'idle', phaseChangedAt: after(3_000), report: asks } as const
    const named = (ms: number) => ({ personSpokeAt: after(ms), personNamedAskAt: after(ms) })
    const asked = (over: Partial<UserStatusInput>) => deriveUserStatus({ ...base, ...over }, NOW).ask === 'Pick A or B?'
    expect(asked({}), 'nobody wrote: the two clocks of one turn').toBe(true)
    expect(asked({ personSpokeAt: ago(90_000) }), 'he wrote before it asked').toBe(true)
    expect(asked({ personSpokeAt: after(1_000) }), 'a line that names no question').toBe(true)
    expect(asked(named(1_000)), 'he answered, and his turn came and went').toBe(false)
    expect(asked(named(4_000)), 'he answered, and his turn has not started').toBe(true)
    expect(asked({ ...named(1_000), report: { ...asks, own_move: { moved: after(3_000), report: at } } }), 'the move is the report\'s own, landed late').toBe(true)
  })

  it('a wait names what it waits on: another task, its words, a watch, a schedule, a clock, a lost host', () => {
    const base = { phase: 'WAITING', hasSession: true, processStatus: 'idle' }
    expect(deriveUserStatus({ ...base, waitingOnTasks: ['Bun migration lead'] }, NOW).waitingOn).toContain('Bun migration lead')
    expect(deriveUserStatus({ ...base, report: report({ state: 'waiting', waiting_kind: 'task', waiting_on: 'The Bun lead\'s commit' }) }, NOW))
      .toMatchObject({ kind: 'task', waitingOn: 'The Bun lead\'s commit' })
    expect(deriveUserStatus({ ...base, triggers: ['Pipeline watch'] }, NOW)).toMatchObject({ kind: 'other', waitingOn: 'A watch: Pipeline watch' })
    const next = new Date(NOW + 3600_000).toISOString()
    expect(deriveUserStatus({ ...base, schedules: [{ name: 'Daily digest', nextAt: next }] }, NOW)).toMatchObject({ kind: 'time', until: next })
    expect(deriveUserStatus({ ...base, waitUntil: next }, NOW)).toMatchObject({ kind: 'time', until: next })
    expect(deriveUserStatus({ ...base, processStatus: 'error', errorReason: 'remote_unreachable' }, NOW)).toMatchObject({ kind: 'machine' })
    expect(deriveUserStatus({ ...base, hasLeader: true, report: report({ state: 'done' }) }, NOW)).toMatchObject({ kind: 'lead' })
    expect(deriveUserStatus(base, NOW)).toMatchObject({ kind: 'other', waitingOn: expect.stringContaining('parked') })
    expect(deriveUserStatus({ phase: 'TODO', hasSession: false }, NOW)).toMatchObject({ state: 'waiting', kind: 'not-started' })
  })

  it('flags words a day old on a task that is not running, never on a running one', () => {
    const old = report({ state: 'waiting', waiting_kind: 'task', waiting_on: 'x', at: ago(STALE_REPORT_MS + 1) })
    expect(deriveUserStatus({ phase: 'WAITING', hasSession: true, processStatus: 'idle', report: old }, NOW).stale).toBe(true)
    expect(deriveUserStatus({ phase: 'IN_PROGRESS', hasSession: true, processStatus: 'running', report: old }, NOW).stale).toBeUndefined()
  })
})

describe('a turn\'s report moves its phase (sessions/report-phase.ts)', () => {
  const worker = { parent_task_id: 'lead-1' }
  const solo = {}
  it('maps the task\'s own words to the phase every surface counts', () => {
    expect(phaseForReport({ state: 'needs' }, worker, true)).toBe('NEED_ACTION')
    expect(phaseForReport({ state: 'waiting', waiting_kind: 'you' }, worker, true)).toBe('NEED_ACTION')
    expect(phaseForReport({ state: 'waiting', waiting_kind: 'task' }, worker, true)).toBe('WAITING')
    expect(phaseForReport({ state: 'working' }, worker, true)).toBe('IN_PROGRESS')
    expect(phaseForReport({ state: 'working' }, worker, false)).toBeNull()
    // Done stays handed back; its status reads that its lead checks it (never a park for the lead).
    expect(phaseForReport({ state: 'done' }, worker, true)).toBeNull()
    expect(phaseForReport({ state: 'done' }, solo, true)).toBeNull()
  })
  it('a wait it names no outside thing for is the user\'s unless the task has one armed', () => {
    for (const kind of ['other', 'time', undefined] as const) {
      expect(phaseForReport({ state: 'waiting', waiting_kind: kind }, worker, true, false), String(kind)).toBe('NEED_ACTION')
      expect(phaseForReport({ state: 'waiting', waiting_kind: kind }, worker, true, true), String(kind)).toBe('WAITING')
    }
    expect(phaseForReport({ state: 'waiting', waiting_kind: 'outside', waiting_on: 'the CI run' }, solo, true, false)).toBe('WAITING')
    // "lead" on a task with no lead above it waits on another task, not on the user. Only an ask that named no
    // kind of the user's own stays theirs there: no lead can answer it.
    expect(phaseForReport({ state: 'waiting', waiting_kind: 'lead' }, solo, true, false)).toBe('WAITING')
    expect(phaseForReport({ state: 'waiting', waiting_kind: 'lead', kindless_ask: true }, solo, true, false)).toBe('NEED_ACTION')
    // The kind says whose it is, never the words.
    expect(phaseForReport({ state: 'waiting', waiting_kind: 'you', waiting_on: 'a review' }, worker, true, true)).toBe('NEED_ACTION')
    expect(phaseForReport({ state: 'waiting', waiting_kind: 'task', waiting_on: 'user: a review' }, worker, true, true)).toBe('WAITING')
  })
  it('Main and a lead never move to Needs you on their own report', () => {
    const main = { org_role: 'main' as const }
    expect(phaseForReport({ state: 'needs' }, main, true)).toBeNull()
    expect(phaseForReport({ state: 'needs' }, { org_role: 'lead' as const }, true)).toBeNull()
    expect(phaseForReport({ state: 'waiting', waiting_kind: 'you' }, { org_role: 'lead' as const }, true)).toBeNull()
    // Its turns end on the user's next message: that is no stop on them.
    expect(phaseForReport({ state: 'waiting', waiting_kind: 'you' }, main, true)).toBeNull()
    expect(phaseForReport({ state: 'waiting', waiting_kind: 'task' }, main, true)).toBeNull()
    expect(phaseForReport({ state: 'done' }, main, true)).toBeNull()
  })
  it('never over a move made after the turn ended, nor on a parked or finished task', () => {
    const end = NOW - 60_000
    expect(reportMayMovePhase({ phase: 'NEED_ACTION', phase_changed_at: new Date(end - 1000).toISOString() }, end)).toBe(true)
    expect(reportMayMovePhase({ phase: 'NEED_ACTION', phase_changed_at: new Date(end + 30_000).toISOString() }, end)).toBe(false)
    expect(reportMayMovePhase({ phase: 'WAITING', phase_changed_at: new Date(end - 1000).toISOString() }, end)).toBe(false)
    expect(reportMayMovePhase({ phase: 'COMPLETE' }, end, 'NEED_ACTION')).toBe(false)
  })
  it('a parked task moves only to Needs you (a routine\'s fire turn that found something for the user)', () => {
    const end = NOW - 60_000
    const parked = { phase: 'WAITING' as const, phase_changed_at: new Date(end).toISOString() }
    const asks = { state: 'needs' as const, ask: 'Approve the prod deploy?' }
    expect(reportMayMovePhase(parked, end, 'NEED_ACTION', asks)).toBe(true)
    // "When you have time" leaves a routine on its next run.
    expect(reportMayMovePhase(parked, end, 'NEED_ACTION', { state: 'waiting' })).toBe(false)
    expect(reportMayMovePhase(parked, end, 'IN_PROGRESS', { state: 'working' })).toBe(false)
    // A turn that only answered the user (needs-you with no ask) leaves its own park alone.
    expect(reportMayMovePhase(parked, end, 'NEED_ACTION', { state: 'needs' })).toBe(false)
    expect(reportMayMovePhase(parked, end, 'NEED_ACTION', { state: 'needs', ask: 'none' })).toBe(false)
    expect(reportMayMovePhase({ ...parked, phase_changed_at: new Date(end + 30_000).toISOString() }, end, 'NEED_ACTION', asks)).toBe(false)
  })
})

describe('counts', () => {
  it('one line, the same everywhere', () => {
    const c = countUserStates([{ state: 'needs' }, { state: 'needs' }, { state: 'working' }, { state: 'waiting' }, { state: 'done' }])
    expect(c).toEqual({ needs: 2, read: 0, working: 1, waiting: 1, done: 1 })
    expect(userStatusLine(c)).toBe('2 Needs you · 1 Working · 1 Waiting · 1 Completed')
    expect(userStatusLine({ needs: 1, working: 0, waiting: 0, done: 0 }, { withDone: false })).toBe('1 Needs you · 0 Working · 0 Waiting')
  })
})

// 2026-10-28: the Mac disk filled, a host dropped, and the org update listed the tasks it stopped
// under "Needs the user now". The machine's failures are Walnut's and the lead's to bring back.
describe('stopped by the machine, not the work', () => {
  const lost = { hasSession: true, processStatus: 'error', errorReason: 'remote_unreachable' }

  it('reads Waiting on the machine in every open phase, never Needs you', () => {
    for (const phase of ['NEED_ACTION', 'IN_PROGRESS', 'WAITING'] as const) {
      expect(deriveUserStatus({ phase, ...lost }, NOW), phase).toMatchObject({ state: 'waiting', kind: 'machine', stoppedBy: 'machine' })
    }
    expect(deriveUserStatus({ phase: 'COMPLETE', ...lost }, NOW).state).toBe('done')
  })

  it('reads the cause from the structured facts only, never the message text', () => {
    const at = (f: Partial<UserStatusInput>) => deriveUserStatus({ phase: 'NEED_ACTION', hasSession: true, processStatus: 'error', ...f }, NOW)
    expect(at({ errorReason: 'remote_unreachable' }).waitingOn).toMatch(/^Its host to come back/)
    expect(at({ errorReason: 'server_restart' }).waitingOn).toBe('Walnut, resuming it after Walnut restarted')
    expect(at({ errorReason: 'daemon_reported_exit' }).waitingOn).toBe('A message, which carries it on: its turn was cut off by the machine, not by its work')
    expect(at({ errorKind: 'infra', errorReason: 'snapshot_projection' })).toMatchObject({ kind: 'machine' })
    // A real failure still needs the user, and prose that sounds like a lost host proves nothing.
    expect(at({ errorReason: 'api_error' })).toMatchObject({ state: 'needs', source: 'error' })
    expect(at({ errorMessage: 'Connection lost — unable to reach remote host' })).toMatchObject({ state: 'needs', source: 'error' })
    expect(at({ errorKind: 'terminal', errorReason: 'remote_unreachable' })).toMatchObject({ state: 'needs' })
  })

  it('names the lead as the one who restarts it, when there is one', () => {
    expect(deriveUserStatus({ phase: 'IN_PROGRESS', ...lost, hasLeader: true }, NOW).waitingOn).toContain('its lead restarts it if that fails')
    expect(deriveUserStatus({ phase: 'IN_PROGRESS', ...lost, projectLead: true }, NOW).waitingOn).toContain('its VP restarts it if that fails')
    expect(deriveUserStatus({ phase: 'IN_PROGRESS', ...lost }, NOW).waitingOn).not.toContain('lead')
  })

  it('keeps the ask of its own latest turn: a decision the user owes stays theirs', () => {
    const asked = report({ state: 'needs', ask: 'CRD or CFN?', at: ago(30_000) })
    const s = deriveUserStatus({ phase: 'NEED_ACTION', ...lost, report: asked, phaseChangedAt: ago(60_000) }, NOW)
    expect(s).toMatchObject({ state: 'needs', source: 'session', ask: 'CRD or CFN?' })
  })

  it('a restart loss reads Walnut resuming it, and the lead when Walnut gave up', () => {
    const dead = { phase: 'IN_PROGRESS', hasSession: true, processStatus: 'stopped' }
    for (const state of ['queued', 'sent']) {
      expect(deriveUserStatus({ ...dead, restartLoss: { state, cause: 'machine_reboot' } }, NOW))
        .toMatchObject({ state: 'waiting', kind: 'machine', waitingOn: 'Walnut, resuming it after this computer restarted' })
    }
    const gaveUp = { ...dead, phase: 'NEED_ACTION', restartLoss: { state: 'gave_up', cause: 'server_restart' } }
    expect(deriveUserStatus({ ...gaveUp, projectLead: true }, NOW)).toMatchObject({ state: 'waiting', kind: 'lead', stoppedBy: 'machine' })
    expect(deriveUserStatus({ ...gaveUp, hasLeader: true }, NOW)).toMatchObject({ state: 'waiting', kind: 'lead' })
    // No lead to restart it: the user is the one.
    expect(deriveUserStatus(gaveUp, NOW)).toMatchObject({ state: 'needs', source: 'error', ask: expect.stringContaining('Walnut could not resume it') })
    // Undecided yet (most are decided settled a moment later): not told as a stop.
    expect(deriveUserStatus({ ...dead, restartLoss: { state: 'pending' } }, NOW).kind).toBe('stuck')
    // Back and alive, or decided as settled: the loss says nothing more.
    expect(deriveUserStatus({ ...dead, processStatus: 'idle', restartLoss: { state: 'queued' } }, NOW).kind).not.toBe('machine')
    expect(deriveUserStatus({ ...dead, phase: 'NEED_ACTION', restartLoss: { state: 'skipped' } }, NOW)).toMatchObject({ state: 'read', toRead: 'turn' })
  })

  it('a turn that reported waiting on the machine (a full disk) reads so', () => {
    const disk = report({ state: 'waiting', waiting_kind: 'machine', waiting_on: 'Free disk on the Walnut server' })
    expect(deriveUserStatus({ phase: 'WAITING', hasSession: true, processStatus: 'idle', report: disk }, NOW))
      .toMatchObject({ state: 'waiting', kind: 'machine', waitingOn: 'Free disk on the Walnut server' })
    expect(phaseForReport(disk, {}, true)).toBe('WAITING')
  })

  it('a parked task needs no process: only a lost host stops its wait', () => {
    const parked = { phase: 'WAITING', hasSession: true, triggers: ['CI watch'] }
    expect(deriveUserStatus({ ...parked, processStatus: 'error', errorReason: 'daemon_reported_exit' }, NOW))
      .toMatchObject({ kind: 'other', waitingOn: 'A watch: CI watch' })
    expect(deriveUserStatus({ ...parked, processStatus: 'error', errorReason: 'server_restart' }, NOW).kind).toBe('other')
    expect(deriveUserStatus({ ...parked, processStatus: 'error', errorReason: 'remote_unreachable' }, NOW).kind).toBe('machine')
  })

  it('a stop that stands a day goes to its lead, or to the user when it has none', () => {
    const old = { phase: 'IN_PROGRESS', ...lost, statusSince: ago(25 * 3600_000) }
    expect(deriveUserStatus({ ...old, projectLead: true }, NOW)).toMatchObject({ state: 'waiting', kind: 'lead', stoppedBy: 'machine' })
    expect(deriveUserStatus(old, NOW)).toMatchObject({ state: 'needs', source: 'error', ask: expect.stringContaining('unreachable for a day') })
    expect(deriveUserStatus({ ...old, statusSince: ago(3600_000) }, NOW).kind).toBe('machine')
  })
})

// 2026-10-28: a refused send read as "Its turn ended and handed the task back to you".
describe('a message that never reached the session', () => {
  it('names the cause, ahead of the session error it also caused', () => {
    const base = { phase: 'NEED_ACTION', hasSession: true, processStatus: 'error', errorMessage: 'Session process exited with code 1' }
    const why = 'Not delivered: another Claude Code process (pid 4087) already has this session open on host "box", and Walnut runs one process per session.'
    expect(deriveUserStatus({ ...base, undeliveredMessage: why }, NOW)).toMatchObject({
      state: 'needs', source: 'error',
      ask: 'A message to it was not delivered: another Claude Code process (pid 4087) already has this session open on host "box", and Walnut runs one process per session.',
    })
    expect(deriveUserStatus({ ...base, undeliveredMessage: null }, NOW).ask).toContain('Its session failed')
    // Only a handed-back task: the same park on a running task is not what it waits on.
    expect(deriveUserStatus({ phase: 'IN_PROGRESS', hasSession: true, processStatus: 'running', undeliveredMessage: why }, NOW).state).toBe('working')
  })

  it('counts a park from the latest hand-back only, not one from before the phase last moved', async () => {
    const { statusInputOf } = await import('../../src/core/user-status-sync.js')
    const facts = {
      sessions: new Map([['sid-a', { processStatus: 'stopped', taskId: 't1' }]]), letters: new Map(), choices: new Map(),
      requestsFrom: new Map(), triggers: new Map(), schedules: new Map(), titles: new Map(), sessionsOf: new Map([['t1', ['sid-a']]]),
      undelivered: new Map([['sid-a', { reason: 'Not delivered: x', at: '2026-10-28T06:05:03.000Z' }]]),
    } as unknown as import('../../src/core/user-status-sync.js').StatusFacts
    const task = (moved: string) => ({ id: 't1', title: 'x', phase: 'NEED_ACTION', session_id: 'sid-a', phase_changed_at: moved }) as unknown as import('../../src/core/types.js').Task
    expect(statusInputOf(task('2026-10-28T06:05:04.000Z'), facts).undeliveredMessage).toBe('Not delivered: x')
    expect(statusInputOf(task('2026-10-28T07:00:00.000Z'), facts).undeliveredMessage).toBeNull()
  })
})

// A failed start is an error. Its reason is on the row, so its lead and the user see it, until a
// session runs.
describe('a start that did not start', () => {
  it('says why on the row while no session runs; a session, or a person\'s mark, takes over', () => {
    const startFailed = 'Did not start: clouddev has no room (all 24 slots taken).'
    expect(deriveUserStatus({ phase: 'TODO', hasSession: false, startFailed }, NOW)).toMatchObject({ state: 'waiting', kind: 'not-started', waitingOn: startFailed })
    expect(deriveUserStatus({ phase: 'TODO', hasSession: false, startFailed: 'spawn refused' }, NOW).waitingOn).toBe('Did not start: spawn refused')
    expect(deriveUserStatus({ phase: 'TODO', hasSession: true, processStatus: 'running', startFailed }, NOW).waitingOn).not.toBe(startFailed)
    expect(deriveUserStatus({ phase: 'COMPLETE', hasSession: false, startFailed }, NOW).state).toBe('done')
  })
})

// A start queued for a free slot on a host (sessions/start-queue.ts) names the host and the reason
// for the wait on every surface that reads the status.
describe('a start queued for a free host slot', () => {
  it('says where it will run and why it waits, while no session runs it', () => {
    const startQueue = { host: 'clouddev', reason: 'all 24 slots taken' }
    for (const phase of ['TODO', 'IN_PROGRESS'] as const) {
      expect(deriveUserStatus({ phase, hasSession: false, startQueue }, NOW)).toMatchObject({
        state: 'waiting', kind: 'machine',
        waitingOn: 'Waiting for a free slot on clouddev (all 24 slots taken): Walnut starts it automatically when there is room',
      })
    }
    expect(deriveUserStatus({ phase: 'TODO', hasSession: false, startQueue: { host: '__local__' } }, NOW).waitingOn)
      .toBe('Waiting for a free slot on this Mac: Walnut starts it automatically when there is room')
    // An entry from before the host and reason were kept.
    expect(deriveUserStatus({ phase: 'TODO', hasSession: false, startQueue: {} }, NOW).waitingOn).toBe('Waiting for a free slot on a host: Walnut starts it automatically when there is room')
    // Started (a session runs it) or completed: the queue says nothing any more.
    expect(deriveUserStatus({ phase: 'TODO', hasSession: true, processStatus: 'running', startQueue }, NOW).kind).not.toBe('machine')
    expect(deriveUserStatus({ phase: 'COMPLETE', hasSession: false, startQueue }, NOW).state).toBe('done')
    // A retry after a failed start, and a parked task started again: the queue speaks.
    expect(deriveUserStatus({ phase: 'NEED_ACTION', hasSession: true, processStatus: 'error', errorMessage: 'spawn failed', startQueue }, NOW))
      .toMatchObject({ state: 'waiting', kind: 'machine' })
    expect(deriveUserStatus({ phase: 'WAITING', hasSession: false, startQueue }, NOW)).toMatchObject({ state: 'waiting', kind: 'machine' })
    // A person's own Needs you mark still says so.
    expect(deriveUserStatus({ phase: 'NEED_ACTION', hasSession: false, markedByPerson: true, startQueue }, NOW).state).toBe('needs')
  })
})
