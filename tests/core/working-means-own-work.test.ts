/**
 * Waiting is only a real wait; a task's own build is Working; a finished result is To read
 * (2026-11-02, the user, on a task parked on its own build: "look htis one is runing why it is in
 * wait? wait is not waintg wait is just acutally waitng, if it is runnig it shoud be i progress
 * right?", then "it is not finish it is working right, the implementaiton is working"; on the
 * Waiting section: "this is not waiting looks kike they are waiting for my input").
 *
 * Guards for the class:
 *  - every report that says the task's own work goes on (FOR_USER_STATE working, or a wait of kind
 *    `own`), in every phase and with every way it comes back (a live process, an armed watch, its
 *    wait clock), reads Working, never Waiting; with nothing to bring it back it is no Working;
 *  - every status with something to read and nothing asked (`toRead`) reads To read, in every phase
 *    and lead combination, and never Waiting or Needs you; snoozed, it reads Waiting with its mark;
 *  - a real wait (a person's review, another task, its lead, a set time) stays Waiting;
 *  - the self-report prompt names own work as working and lists `own` as a kind;
 *  - an older stored status (Waiting with toRead) reads To read, and an older client's state
 *    (legacyUserState) never meets the new value.
 */
import { describe, it, expect } from 'vitest'
import {
  deriveUserStatus, legacyUserState, storedUserState, countUserStates, userStatusLine,
  USER_STATES, USER_STATE_LABELS, BRIEF_SECTIONS, STATUS_RULE_VERSION,
  needsCategoryOf, needsLineOf, needsLineText, shownState, NEEDS_CATEGORY_LABELS,
  type StatusReport, type UserStatusInput,
} from '../../src/core/user-status.js'
import { readStatusReport, FOR_USER_PROMPT } from '../../src/core/session-hooks/builtins.js'
import { phaseForReport } from '../../src/core/sessions/report-phase.js'
import { reportUnderOldWaitRule, statusMissed } from '../../src/core/sessions/status-reconcile.js'
import { routineRunToClose } from '../../src/core/routines/run-close.js'

const NOW = Date.parse('2026-11-02T23:50:00Z')
const AT = '2026-11-02T23:40:00Z'
const MOVED = '2026-11-02T23:39:00Z'
const LATER = '2026-11-03T02:13:00Z'

const own = (r: Partial<StatusReport>): StatusReport => ({ at: AT, ...r })

const OWN_REPORTS: Record<string, StatusReport> = {
  working: own({ state: 'working', now: 'The build of my change is running' }),
  'waiting own': own({ state: 'waiting', waiting_kind: 'own', waiting_on: 'the build of my change' }),
}
const PHASES = ['WAITING', 'IN_PROGRESS', 'NEED_ACTION'] as const
const BACK = {
  // Its live CLI carries it only through work that outlives the turn (an idle CLI alone waits on nobody).
  process: { processStatus: 'idle', outliving: ['background'] },
  watch: { processStatus: 'stopped', triggers: ['build 8102649705'] },
  clock: { processStatus: 'stopped', waitUntil: LATER },
} as const

describe('the task\'s own work is Working, whatever its phase', () => {
  for (const [name, report] of Object.entries(OWN_REPORTS)) {
    for (const phase of PHASES) {
      for (const [how, facts] of Object.entries(BACK)) {
        // A clock only ever wakes a parked task.
        if (how === 'clock' && phase !== 'WAITING') continue
        for (const hasLeader of [false, true]) {
          it(`${name}, ${phase}, back by ${how}, leader ${hasLeader}`, () => {
            const s = deriveUserStatus({ phase, hasSession: true, hasLeader, phaseChangedAt: MOVED, report, ...facts }, NOW)
            expect(s.state).toBe('working')
            expect(s.carriesOn).toBe(how)
          })
        }
      }
    }
  }

  it('the Sandbox case: parked on its build with a 10-minute trigger and a clock, session idle', () => {
    const s = deriveUserStatus({
      phase: 'WAITING', hasSession: true, processStatus: 'idle', triggers: ['mvzvk04j-ea85'], waitUntil: LATER,
      phaseChangedAt: MOVED, report: OWN_REPORTS.working,
    }, NOW)
    expect(s).toMatchObject({ state: 'working', carriesOn: 'watch', until: LATER })
    expect(s.line?.text).toBe('The build of my change is running')
  })

  // 2026-12-05: a session ended its turn saying its simulator test was queued, with no Monitor,
  // trigger or background command, and read Working until the idle reap ended it.
  it('an idle CLI with nothing outliving its turn, no watch and no clock is no Working', () => {
    for (const phase of PHASES) {
      for (const report of Object.values(OWN_REPORTS)) {
        const s = deriveUserStatus({ phase, hasSession: true, processStatus: 'idle', outliving: [], phaseChangedAt: MOVED, report }, NOW)
        expect(s.state, phase).not.toBe('working')
      }
    }
  })

  // Its outliving work unknown here (an ACP session before its first use, an attach the daemon has
  // not answered, an older daemon): its live CLI carries the claim as before, except when its
  // subtasks are at work (2026-11-23: never Working on a process that does nothing).
  it('unknown outliving work: an idle CLI carries the claim, never while its subtasks are at work', () => {
    for (const phase of PHASES) {
      for (const report of Object.values(OWN_REPORTS)) {
        const base: UserStatusInput = { phase, hasSession: true, processStatus: 'idle', outliving: [], outlivingUnknown: true, phaseChangedAt: MOVED, report }
        expect(deriveUserStatus(base, NOW), phase).toMatchObject({ state: 'working', carriesOn: 'process' })
        const team = deriveUserStatus({ ...base, workersAtWork: ['Review: the diff'] }, NOW)
        expect(team.state, phase).not.toBe('working')
      }
    }
  })

  it('a claim of work with nothing to bring it back is no Working', () => {
    const s = deriveUserStatus({ phase: 'IN_PROGRESS', hasSession: true, processStatus: 'stopped', phaseChangedAt: MOVED, report: OWN_REPORTS.working }, NOW)
    expect(s.state).toBe('waiting')
    expect(s.kind).toBe('stuck')
  })

  it('a failed session is never Working on its claim', () => {
    const s = deriveUserStatus({ phase: 'IN_PROGRESS', hasSession: true, processStatus: 'error', triggers: ['x'], phaseChangedAt: MOVED, report: OWN_REPORTS.working }, NOW)
    expect(s.state).not.toBe('working')
  })

  it('a report older than the latest phase move lends no Working', () => {
    const s = deriveUserStatus({ phase: 'WAITING', hasSession: true, processStatus: 'idle', phaseChangedAt: '2026-11-02T23:45:00Z', waitUntil: LATER, report: OWN_REPORTS.working }, NOW)
    expect(s.state).toBe('waiting')
  })

  it('an ask of the user still wins over its own work', () => {
    const s = deriveUserStatus({ phase: 'NEED_ACTION', hasSession: true, processStatus: 'idle', openLetter: 'Approve the spend?', phaseChangedAt: MOVED, report: OWN_REPORTS.working }, NOW)
    expect(s.state).toBe('needs')
  })

  it('a task the user snoozed sleeps under Waiting with its mark, its own work or not', () => {
    for (const report of Object.values(OWN_REPORTS)) {
      const s = deriveUserStatus({ phase: 'WAITING', hasSession: true, processStatus: 'idle', triggers: ['t'], waitUntil: LATER, snoozedUntil: '2026-11-06', phaseChangedAt: MOVED, report }, NOW)
      expect(s.state).toBe('waiting')
      expect(s.snoozed?.until).toBe('2026-11-06')
    }
  })

  it('a lead never reads Working on an idle claim: it waits on its teams', () => {
    const s = deriveUserStatus({ phase: 'IN_PROGRESS', isLead: true, openWorkers: 2, hasSession: true, processStatus: 'idle', triggers: ['t'], phaseChangedAt: MOVED, report: OWN_REPORTS.working }, NOW)
    expect(s.state).toBe('waiting')
  })

  it('Main never reads Working on an idle claim', () => {
    const s = deriveUserStatus({ phase: 'IN_PROGRESS', isMain: true, hasSession: true, processStatus: 'idle', phaseChangedAt: MOVED, report: OWN_REPORTS.working }, NOW)
    expect(s.state).toBe('waiting')
  })
})

describe('a real wait stays Waiting', () => {
  const REAL: Array<[string, StatusReport]> = [
    ['a reviewer', own({ state: 'waiting', waiting_kind: 'outside', waiting_on: 'the code review approval' })],
    ['another task', own({ state: 'waiting', waiting_kind: 'task', waiting_on: 'the migration lead\'s commit' })],
    ['a scheduled time', own({ state: 'waiting', waiting_kind: 'outside', waiting_on: 'the scheduled posting time' })],
  ]
  for (const [name, report] of REAL) {
    it(name, () => {
      const s = deriveUserStatus({ phase: 'WAITING', hasSession: true, processStatus: 'idle', triggers: ['t'], waitUntil: LATER, phaseChangedAt: MOVED, report }, NOW)
      expect(s.state).toBe('waiting')
    })
  }
})

describe('something to read with nothing asked is To read', () => {
  const READS: Array<[string, Partial<UserStatusInput>]> = [
    ['a finished result, no lead', { phase: 'NEED_ACTION', report: own({ state: 'done' }) }],
    ['a finished result parked', { phase: 'WAITING', report: own({ state: 'done' }) }],
    ['an answer to the user', { phase: 'NEED_ACTION', report: own({ state: 'waiting', waiting_kind: 'outside', waiting_on: 'CI', answered_person: true }) }],
    ['a kindless ask, no lead', { phase: 'NEED_ACTION', report: own({ state: 'waiting', waiting_kind: 'lead', waiting_on: 'check it', kindless_ask: true }) }],
    ['a turn that asked nothing', { phase: 'NEED_ACTION', processStatus: 'idle' }],
  ]
  for (const [name, facts] of READS) {
    it(name, () => {
      const s = deriveUserStatus({ hasSession: true, phaseChangedAt: MOVED, ...facts }, NOW)
      expect(s.state).toBe('read')
      expect(s.toRead).toBeTruthy()
      expect(s.waitingOn).toBeTruthy()
      expect(s.waitingOn).not.toMatch(/^Nothing/)
    })
    it(`${name}, snoozed: Waiting with its snooze mark`, () => {
      const s = deriveUserStatus({ hasSession: true, phaseChangedAt: MOVED, snoozedUntil: '2026-11-04', ...facts }, NOW)
      expect(s.state).toBe('waiting')
      expect(s.snoozed?.until).toBe('2026-11-04')
    })
  }

  it('a routine run reading To read closes itself', () => {
    const task = { routine_start: { state: 'started' }, phase: 'NEED_ACTION' } as Parameters<typeof routineRunToClose>[0]
    expect(routineRunToClose(task, { state: 'read', toRead: 'result' })).toBe(true)
    // Stored by an older server.
    expect(routineRunToClose(task, { state: 'waiting', toRead: 'result' })).toBe(true)
  })
})

describe('the states every surface reads', () => {
  it('To read is a state of its own, drawn and counted under Needs you (2026-11-03)', () => {
    expect(USER_STATES).toEqual(['needs', 'read', 'working', 'waiting', 'done'])
    expect(USER_STATE_LABELS.read).toBe('To read')
    expect(BRIEF_SECTIONS.map((s) => s.state)).toEqual(['needs', 'working', 'waiting'])
    for (const s of USER_STATES) expect(shownState(s)).toBe(s === 'read' ? 'needs' : s)
  })

  it('an older stored status reads To read; an older client\'s state never meets read', () => {
    expect(storedUserState({ state: 'waiting', toRead: 'result' })).toBe('read')
    expect(storedUserState({ state: 'waiting', toRead: 'result', snoozed: { until: '2026-11-04' } })).toBe('waiting')
    expect(storedUserState({ state: 'waiting' })).toBe('waiting')
    for (const s of USER_STATES) expect(['needs', 'working', 'waiting', 'done']).toContain(legacyUserState(s))
  })

  it('counts carry To read apart, and the line counts it under Needs you', () => {
    const c = countUserStates([{ state: 'needs' }, { state: 'read' }, { state: 'working' }])
    expect(c).toEqual({ needs: 1, read: 1, working: 1, waiting: 0, done: 0 })
    expect(userStatusLine(c)).toBe('2 Needs you · 1 Working · 0 Waiting · 0 Completed')
    expect(userStatusLine({ needs: 0, working: 1, waiting: 2, done: 0 })).not.toContain('To read')
  })
})

describe('every row under Needs you says what to do with it (2026-11-03)', () => {
  // The user: "I love ur idea of give more category, I guess, read, makde decison, review, see if can closed".
  it('each status under Needs you has a category, from facts only', () => {
    const cases: Array<[Parameters<typeof needsCategoryOf>[0], boolean, string]> = [
      [{ state: 'read', toRead: 'result' }, false, 'close'],
      [{ state: 'read', toRead: 'answer' }, false, 'look'],
      [{ state: 'read', toRead: 'turn' }, false, 'look'],
      [{ state: 'waiting', toRead: 'result' }, false, 'close'],
      [{ state: 'needs', source: 'session' }, false, 'decide'],
      [{ state: 'needs', source: 'choice' }, false, 'decide'],
      [{ state: 'needs', source: 'letter' }, false, 'decide'],
      [{ state: 'needs', source: 'prompt' }, false, 'decide'],
      [{ state: 'needs', source: 'error' }, false, 'look'],
      [{ state: 'read', toRead: 'result' }, true, 'review'],
      [{ state: 'needs', source: 'session' }, true, 'review'],
    ]
    for (const [s, review, want] of cases) expect(needsCategoryOf(s, review), JSON.stringify(s)).toBe(want)
    for (const s of ['working', 'waiting', 'done'] as const) expect(needsCategoryOf({ state: s })).toBeUndefined()
    expect(needsCategoryOf({ state: 'waiting', toRead: 'result', snoozed: { until: '2099-01-01' } })).toBeUndefined()
    expect(Object.keys(NEEDS_CATEGORY_LABELS).sort()).toEqual(['close', 'decide', 'look', 'review'])
  })

  it('the server stores the category, a review letter making it Review', () => {
    const base = { hasSession: true, phaseChangedAt: MOVED } as const
    expect(deriveUserStatus({ ...base, phase: 'NEED_ACTION', report: own({ state: 'done' }) }, NOW).category).toBe('close')
    expect(deriveUserStatus({ ...base, phase: 'NEED_ACTION', report: own({ state: 'done' }), openReview: 'Review the draft' }, NOW).category).toBe('review')
    expect(deriveUserStatus({ ...base, phase: 'NEED_ACTION', openLetter: 'Approve the spend?' }, NOW).category).toBe('decide')
    expect(deriveUserStatus({ ...base, phase: 'IN_PROGRESS', processStatus: 'running' }, NOW).category).toBeUndefined()
  })

  it('an ask with no kind of the user\'s own is never Can close; a decision stays Decide beside a review letter', () => {
    const base = { hasSession: true, phaseChangedAt: MOVED } as const
    const kindless = deriveUserStatus({ ...base, phase: 'NEED_ACTION', report: own({ state: 'waiting', waiting_kind: 'lead', waiting_on: 'Should I ship it?', kindless_ask: true }) }, NOW)
    expect(kindless.state).toBe('read')
    expect(kindless.category).toBe('look')
    expect(deriveUserStatus({ ...base, phase: 'NEED_ACTION', openLetter: 'Approve the spend?', openReview: 'Review the draft' }, NOW).category).toBe('decide')
    expect(deriveUserStatus({ ...base, phase: 'NEED_ACTION', pendingPermissionTool: 'Bash', openReview: 'Review the draft' }, NOW).category).toBe('decide')
  })

  it('the line is the category and the ask or what there is to read', () => {
    expect(needsLineOf({ state: 'needs', source: 'session', ask: '  Pick   a plan ' })).toEqual({ category: 'decide', text: 'Pick a plan' })
    expect(needsLineOf({ state: 'read', toRead: 'answer', waitingOn: 'It answered your question' })).toEqual({ category: 'look', text: 'It answered your question' })
    expect(needsLineOf({ state: 'working' })).toBeNull()
    expect(needsLineText({ state: 'read', toRead: 'result', waitingOn: 'The result is ready' })).toBe('Can close: The result is ready')
    expect(needsLineText({ state: 'needs', source: 'session' })).toBe('Decide')
  })
})

describe('the self-report says own work is working', () => {
  it('the prompt names the task\'s own build, test run and deploy as working, and lists own', () => {
    expect(FOR_USER_PROMPT).toMatch(/working while the task's own work goes on[^.]*build, test run, CI run, deploy or land/)
    expect(FOR_USER_PROMPT).toMatch(/<outside \| task \| lead \| machine \| own>/)
    // A build is no longer listed as a reason to wait.
    const waitingLine = FOR_USER_PROMPT.split('\n').find((l) => l.startsWith('FOR_USER_STATE'))!
    expect(waitingLine.slice(waitingLine.indexOf('waiting ONLY'))).not.toMatch(/a build|CI run/)
  })

  it('reads an own: wait', () => {
    const r = readStatusReport('FOR_USER_STATE: waiting\nFOR_USER_WAITING_ON: own: the build of my change\nFOR_USER_NOW: building')
    expect(r).toMatchObject({ state: 'waiting', waiting_kind: 'own', waiting_on: 'the build of my change' })
  })

  it('an own: wait is its work going on: In Progress, never a park (2026-11-18)', () => {
    expect(phaseForReport(own({ state: 'waiting', waiting_kind: 'own', waiting_on: 'my build' }), {}, true)).toBe('IN_PROGRESS')
    expect(phaseForReport(own({ state: 'waiting', waiting_kind: 'own', waiting_on: 'my build' }), {}, true, true)).toBe('IN_PROGRESS')
    expect(phaseForReport(own({ state: 'waiting', waiting_kind: 'own', waiting_on: 'my build' }), {}, false, true)).toBeNull()
  })
})

describe('a wait reported under the old rule is asked once again', () => {
  const session = { process_status: 'idle', last_status_change: '2026-11-02T23:30:00Z' } as Parameters<typeof statusMissed>[1]
  const task = (r: StatusReport) => ({ phase: 'WAITING', status_report: r }) as Parameters<typeof statusMissed>[0]

  it('an outside wait with no rule stamp is asked again; one under the current rule is not', () => {
    const old = own({ state: 'waiting', waiting_kind: 'outside', waiting_on: 'the build', turn_ended_at: '2026-11-02T23:30:00Z' })
    expect(reportUnderOldWaitRule(old)).toBe(true)
    expect(statusMissed(task(old), session, NOW)).not.toBeNull()
    const fresh = { ...old, rule: STATUS_RULE_VERSION }
    expect(reportUnderOldWaitRule(fresh)).toBe(false)
    expect(statusMissed(task(fresh), session, NOW)).toBeNull()
  })

  it('a wait set by a lead or on the user, or any other state, is not asked again', () => {
    expect(reportUnderOldWaitRule(own({ state: 'waiting', waiting_kind: 'outside', waiting_on: 'x', by: 'human' }))).toBe(false)
    expect(reportUnderOldWaitRule(own({ state: 'waiting', waiting_kind: 'task', waiting_on: 'x' }))).toBe(false)
    expect(reportUnderOldWaitRule(own({ state: 'done' }))).toBe(false)
  })
})
