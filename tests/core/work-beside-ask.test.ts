/**
 * Where the work stands beside a question kept open (src/core/user-status-sync.ts workBesideAsk) is what the same task with no
 * question would read: each case is derived twice, once with the question kept past the report and once as its twin that
 * never asked, both through the phase rules of a real turn's end (session:result, then the report's own move).
 * 2026-12-26 review: a worker that said done while its background work ran, or whose host dropped, called its lead for nothing.
 */
import { describe, expect, it } from 'vitest'
import { statusOf, type StatusFacts } from '../../src/core/user-status-sync.js'
import { sessionResultPhase } from '../../src/core/phase.js'
import { phaseForReport } from '../../src/core/sessions/report-phase.js'
import { withOpenQuestion } from '../../src/core/open-ask-kept.js'
import { workStatusOf, type StatusReport } from '../../src/core/user-status.js'
import type { Task, TaskPhase } from '../../src/core/types.js'

const NOW = Date.parse('2026-12-26T16:00:00Z'), ago = (min: number) => new Date(NOW - min * 60_000).toISOString()
const asked: StatusReport = { state: 'needs', ask: 'Peat or bark for the beds?', ask_id: 'ask-garden01', at: ago(30), session_id: 's-1' }
type Session = NonNullable<ReturnType<StatusFacts['sessions']['get']>>

const facts = (session: Session, armed: boolean): StatusFacts => ({
  sessions: new Map([['s-1', { taskId: 't-1', startedAt: ago(60), ...session }]]), letters: new Map(), choices: new Map(), requestsFrom: new Map(),
  triggers: new Map(armed ? [['t-1', [{ id: 'tr-1', name: 'The delivery watch' }]]] : []), schedules: new Map(), titles: new Map(), sessionsOf: new Map([['t-1', ['s-1']]]),
})
/** The task after a turn that ended with `said`, the question open beside it or not. */
function read(said: StatusReport, session: Session, armed: boolean, withQuestion: boolean) {
  const report = withQuestion ? withOpenQuestion(said, asked, {}, 'task:t-1', said.at).report : said
  // The turn's end hands it back, unless work of its own runs on (web/server.ts session:result); then its report moves it.
  const ended: TaskPhase = session.outliving?.length ? 'IN_PROGRESS' : sessionResultPhase('IN_PROGRESS')!
  const phase = phaseForReport(report, { parent_task_id: 'lead-1' }, session.processStatus === 'idle', armed) ?? ended
  const task = { id: 't-1', title: 'Dig the beds', parent_task_id: 'lead-1', session_id: 's-1', phase, phase_changed_at: ago(6), status: 'in_progress', status_report: report } as unknown as Task
  return statusOf(task, facts(session, armed), new Map(), NOW).status
}

describe('the work of a task with a question open reads as its twin\'s with none', () => {
  const SAID: Record<string, Partial<StatusReport>> = {
    done: { state: 'done' }, working: { state: 'working' }, 'its own build': { state: 'waiting', waiting_kind: 'own', waiting_on: 'the build' },
    'its lead': { state: 'waiting', waiting_kind: 'lead', waiting_on: 'the lead, to merge it' }, 'a delivery': { state: 'waiting', waiting_kind: 'outside', waiting_on: 'the delivery' },
    'another task': { state: 'waiting', waiting_kind: 'task', waiting_on: 'the fence task' }, 'the machine': { state: 'waiting', waiting_kind: 'machine', waiting_on: 'the host' },
  }
  const SESSIONS: Record<string, Session> = {
    stopped: { processStatus: 'stopped' }, idle: { processStatus: 'idle' }, 'with background work': { processStatus: 'idle', outliving: ['background'] },
    'idle, its host gone': { processStatus: 'idle', hostDown: 'dev-host' }, 'stopped, its host gone': { processStatus: 'stopped', hostDown: 'dev-host' },
    'with background work, its host gone': { processStatus: 'idle', outliving: ['background'], hostDown: 'dev-host' }, running: { processStatus: 'running' },
  }
  const cases = Object.keys(SAID).flatMap((what) => Object.keys(SESSIONS).flatMap((how) => [false, true].map((armed) => [what, how, armed] as const)))
  it.each(cases)('it said %s; its session is %s; a trigger armed: %s', (what, how, armed) => {
    const said = { now: 'The beds are dug.', at: ago(5), session_id: 's-1', ...SAID[what] } as StatusReport, session = SESSIONS[how]!
    const twin = read(said, session, armed, false), kept = read(said, session, armed, true)
    const pick = (s: ReturnType<typeof workStatusOf>) => s && { state: s.state, kind: s.kind, waitingOn: s.waitingOn, stoppedBy: s.stoppedBy }
    expect(twin.state, 'the twin asks him nothing').not.toBe('needs')
    expect(pick(workStatusOf({ user_status: kept }))).toEqual(pick(twin))
    // His Needs you keeps the question; a turn that runs, and a host that is gone, read as ever.
    if (how !== 'running' && !session.hostDown) expect(kept).toMatchObject({ state: 'needs', ask: asked.ask })
  })

  it('no false call to the lead: done with background work still running is at work, and a host that is gone is the machine\'s', () => {
    const done = { state: 'done', now: 'The beds are dug.', at: ago(5), session_id: 's-1' } as StatusReport
    expect(read(done, SESSIONS['with background work']!, false, true).work).toMatchObject({ state: 'working' })
    expect(read({ ...done, state: 'working' }, SESSIONS['idle, its host gone']!, false, true).work ?? {}).toMatchObject({ state: 'waiting', kind: 'machine' })
    expect(read(done, SESSIONS.stopped!, false, true).work).toMatchObject({ state: 'waiting', kind: 'lead' })
  })
})
