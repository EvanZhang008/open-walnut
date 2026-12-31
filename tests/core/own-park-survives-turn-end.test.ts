/**
 * A task that parks itself in its turn stays parked when that turn ends, unless its report asks
 * the user something concrete: a task that already has a trigger and is only waiting on it must
 * read as waiting. A task can answer a letter reply, arm a trigger and set itself WAITING in one
 * turn. The status report that follows (needs-you because the turn answered the user, no ask) must
 * not move it back to NEED_ACTION, or the card reads Needs you with a letter question that is
 * already answered in its thread.
 *
 * Two rules, both guarded here for their whole class:
 *   - every write that may take a task out of WAITING (`leaveHeld: true`) is listed with why; the
 *     turn-end one (report-phase.ts) leaves a park only for a report that asks the user;
 *   - every check of "a decision letter still waits on the user" is the one rule in
 *     src/core/human-inbox/open-decision.ts, which counts words written back as an answer.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import fss from 'node:fs'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-own-park'))

import { WALNUT_HOME } from '../../src/constants.js'
import { applyStoredReports } from '../../src/core/sessions/report-phase.js'
import { deriveUserStatus, type StatusReport } from '../../src/core/user-status.js'
import { applyStatusAnswer } from '../../src/core/sessions/status-question.js'
import { addTask, getTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { awaitsUserDecision, decisionAnswered, showsDecisionButtons } from '../../src/core/human-inbox/open-decision.js'
import { noteRestoredPark } from '../../src/core/task-wait-resume.js'
import { statusInputOf, type StatusFacts } from '../../src/core/user-status-sync.js'
import type { Task } from '../../src/core/types.js'

const ROOT = path.resolve(__dirname, '../..')
const iso = (ms: number) => new Date(ms).toISOString()

describe('a park of its own survives the turn end', () => {
  const SID = '1c2d3e4f-5061-4728-99aa-bbccddeeff00'
  let id = ''
  beforeAll(async () => {
    await fs.rm(WALNUT_HOME, { recursive: true, force: true })
    await fs.mkdir(WALNUT_HOME, { recursive: true })
    id = (await addTask({ title: 'Watch the garden lights install', project: 'Garden' })).task.id
    await createSessionRecord(SID, id, 'Garden', WALNUT_HOME)
  })
  afterAll(async () => { await fs.rm(WALNUT_HOME, { recursive: true, force: true }) })

  /** The user writes, the turn answers him and parks the task itself 10 s before it ends. No question of a case before is open: one he has not answered stands (open-ask-kept.ts). */
  const answerThenPark = async (turnEnd: number) => {
    await updateSessionRecord(SID, { humanInputAt: iso(turnEnd - 100_000), process_status: 'running' })
    await updateTaskRaw(id, { phase: 'IN_PROGRESS', status_report: undefined }, { source: 'test' })
    await updateTaskRaw(id, { phase: 'WAITING', phase_changed_at: iso(turnEnd - 10_000) }, { source: 'test' })
    await updateSessionRecord(SID, { process_status: 'idle' })
  }

  it('answering the user, then parking: needs-you with no ask leaves it WAITING', async () => {
    const end = Date.now() - 60_000
    await answerThenPark(end)
    expect(await applyStatusAnswer(id, SID, { state: 'needs', now: 'The garden lights are being installed', at: iso(end + 5_000) }, end)).toBe(true)
    const t = await getTask(id)
    expect(t.status_report?.answered_person).toBe(true)
    expect(t.phase).toBe('WAITING')
  })

  it('answering the user, then parking: a waiting report leaves it WAITING', async () => {
    const end = Date.now() - 40_000
    await answerThenPark(end)
    const report = { state: 'waiting' as const, waiting_kind: 'outside' as const, waiting_on: 'the supplier\'s delivery', at: iso(end + 5_000) }
    expect(await applyStatusAnswer(id, SID, report, end)).toBe(true)
    expect((await getTask(id)).phase).toBe('WAITING')
  })

  it('a concrete ask still brings it back: something new for the user', async () => {
    const end = Date.now() - 20_000
    await answerThenPark(end)
    expect(await applyStatusAnswer(id, SID, { state: 'needs', ask: 'Order two more lamps for the north path?', at: iso(end + 5_000) }, end)).toBe(true)
    expect((await getTask(id)).phase).toBe('NEED_ACTION')
  })

  it('a park it set itself stays when its report says it works on; one Walnut restored leaves for it', async () => {
    const end = Date.now() - 15_000
    // No question of it is open: one that is reads Needs you, never parked (user-ask-park.ts), and a report that asks nothing leaves it (open-ask-kept.ts).
    await updateTaskRaw(id, { status_report: { state: 'working', at: iso(end - 200_000) } }, { source: 'test' })
    await answerThenPark(end)
    const working = { state: 'working' as const, now: 'Fixing the two failing checks', at: iso(end + 5_000) }
    expect(await applyStatusAnswer(id, SID, working, end)).toBe(true)
    expect((await getTask(id)).phase).toBe('WAITING')
    // Walnut brought the park back at the turn end (a fire into it, a message that interrupted it):
    // the turn's own word that its own work is what runs wins; a bare "working" keeps the park (its
    // outside trigger still holds it).
    for (const [report, want] of [[working, 'WAITING'], [{ state: 'waiting' as const, waiting_kind: 'own' as const, waiting_on: 'my test run' }, 'IN_PROGRESS']] as const) {
      const e = Date.now()
      await updateTaskRaw(id, { phase: 'WAITING', phase_changed_at: iso(e) }, { source: 'test' })
      noteRestoredPark(id, (await getTask(id)).phase_changed_at)
      expect(await applyStatusAnswer(id, SID, { ...report, at: iso(e + 5_000) }, e)).toBe(true)
      expect((await getTask(id)).phase, JSON.stringify(report)).toBe(want)
    }
  })

  it('a stored report with no ask moves no park at start either', async () => {
    const end = Date.now() - 10_000
    await updateTaskRaw(id, { phase: 'WAITING', phase_changed_at: iso(end - 10_000), status_report: { state: 'needs', at: iso(end + 5_000), turn_ended_at: iso(end), answered_person: true } }, { source: 'test' })
    await applyStoredReports()
    expect((await getTask(id)).phase).toBe('WAITING')
  })

  it('reads as waiting on its trigger, not Needs you', () => {
    const report: StatusReport = { state: 'needs', at: iso(Date.now()), answered_person: true }
    const s = deriveUserStatus({ phase: 'WAITING', hasSession: true, processStatus: 'idle', report, triggers: ['Hourly delivery check'], phaseChangedAt: iso(Date.now() - 5_000) }, Date.now() + 1_000)
    expect(s.state).toBe('waiting')
  })
})

// A task that watches the results of its own test run must not read "Waiting on: A watch: ...",
// because nobody else holds it up. A watch of its own work is that work going on: Working, in every
// phase, unless its report asks the user or waits on someone else.
describe('a watch of its own work reads Working, never "A watch" to wait on', () => {
  const T = Date.now()
  const stale: StatusReport = { state: 'working', at: iso(T - 3_600_000), now: 'Waiting for the main test rerun' }
  const base = { hasSession: true, processStatus: 'stopped' as const, report: stale, phaseChangedAt: iso(T - 60_000), ownWorkTriggers: ['Results of my test run'] }
  it('in progress, parked or handed back, with a report older than its phase', () => {
    for (const phase of ['IN_PROGRESS', 'WAITING', 'NEED_ACTION'] as const) {
      const s = deriveUserStatus({ ...base, phase }, T)
      expect(s.state, phase).toBe('working')
      expect(s.waitingOn ?? '', phase).not.toMatch(/A watch/)
    }
  })
  it('an outside watch beside it is still a wait; a report that asks the user still asks', () => {
    expect(deriveUserStatus({ ...base, ownWorkTriggers: [], triggers: ['The oven\'s timer'], phase: 'IN_PROGRESS' }, T))
      .toMatchObject({ state: 'waiting', waitingOn: 'A watch: The oven\'s timer' })
    const asks: StatusReport = { state: 'needs', ask: 'Approve the release?', at: iso(T + 1_000) }
    expect(deriveUserStatus({ ...base, report: asks, phase: 'NEED_ACTION', phaseChangedAt: iso(T) }, T + 2_000).state).toBe('needs')
  })
  it('the status facts keep an own-work trigger out of the watches a task waits on', () => {
    const src = fss.readFileSync(path.join(ROOT, 'src/core/user-status-sync.ts'), 'utf8')
    // The watches it waits on are the standing ones outside its own work (outsideTriggers, shared with org/thread-recheck.ts).
    expect(src).toMatch(/triggers: outsideTriggers\(liveTriggers\)/)
    expect(src).toMatch(/function outsideTriggers\([^)]*\)[^{]*\{\s*return live\.filter\(\(t\) => !triggerWatchesOwnWork\(t\)\)/)
    expect(src).toMatch(/ownWorkTriggers: liveTriggers\.filter\(\(t\) => ownWorkInFlight\(t, /)
  })
})

// The status must tell a task that is working from one that has stopped. On 2026-11-23 a task read
// Working with its session idle and nothing of its own in flight: the Mac queue arms a "Mac queue
// results of <task>" watch (watches:"own") for every task that ever used the queue, and it stays
// armed until the task completes. A watch of its own work is that work going on only while the work
// is in flight: its check says when nothing is (`"idle": true`, trigger-check-core.ts checkIdleOf).
describe('an own-work watch reads Working only while the work is in flight', () => {
  const T = Date.now()
  const SID = 'own-idle-session'
  const stale: StatusReport = { state: 'working', at: iso(T - 3_600_000), now: 'Waiting for the main test rerun' }
  const task = { id: 'own-idle', title: 'Fix the flaky spec', phase: 'IN_PROGRESS', phase_changed_at: iso(T - 60_000), status_report: stale, session_id: SID } as unknown as Task
  // Its last turn ended ten minutes ago (sessionWorkEndedAtMs); `session` overrides what the record says.
  const ENDED = T - 600_000
  const facts = (trigger: Record<string, unknown>, session: Record<string, unknown> = { workEndedAt: ENDED }) => ({
    sessions: new Map([[SID, { processStatus: 'idle', startedAt: iso(T - 7_200_000), ...session }]]),
    letters: new Map(), choices: new Map(), requestsFrom: new Map(), schedules: new Map(), titles: new Map(),
    sessionsOf: new Map([[task.id, [SID]]]),
    triggers: new Map([[task.id, [{ id: 'job-1', name: 'Mac queue results of Fix the flaky spec', fires: 3, ownWork: true, ...trigger }]]]),
  }) as unknown as StatusFacts

  it('a watch whose latest check said idle is no work of its own and no wait outside', () => {
    const input = statusInputOf(task, facts({ lastCheck: { idle: true, atMs: T - 60_000 } }), T)
    expect(input.ownWorkTriggers).toEqual([])
    expect(input.triggers).toEqual([])
    const s = deriveUserStatus(input, T)
    expect(s.state).not.toBe('working')
    expect(s.carriesOn).toBeUndefined()
  })

  it('a watch whose check did not say idle still reads Working, an older daemon\'s included', () => {
    for (const trigger of [{}, { lastCheck: {} }]) {
      const input = statusInputOf(task, facts(trigger), T)
      expect(input.ownWorkTriggers, JSON.stringify(trigger)).toEqual(['Mac queue results of Fix the flaky spec'])
      expect(input.triggers).toEqual([])
      expect(deriveUserStatus(input, T)).toMatchObject({ state: 'working', carriesOn: 'watch' })
    }
  })

  // Review 2026-11-23: a session queues a Mac request and ends its turn while the watch's last check
  // (from before the request) still says idle. Until the next check sees the request, the task
  // would read "It stopped, and nothing will wake it" and its lead would be nudged.
  it('an idle mark from a check before its last turn ended, or with that time unknown, still reads Working', () => {
    const before = { lastCheck: { idle: true, atMs: ENDED - 30_000 } }
    for (const [why, f] of [
      ['check before the turn end', facts(before)],
      ['turn end unknown', facts({ lastCheck: { idle: true, atMs: T - 60_000 } }, {})],
      ['a turn running now', facts({ lastCheck: { idle: true, atMs: T - 60_000 } }, { workEndedAt: Number.POSITIVE_INFINITY })],
    ] as const) {
      const input = statusInputOf(task, f, T)
      expect(input.ownWorkTriggers, why).toEqual(['Mac queue results of Fix the flaky spec'])
      expect(deriveUserStatus(input, T).state, why).toBe('working')
    }
  })

  it('an outside watch never takes the idle mark: it is a wait whatever its check said', () => {
    const input = statusInputOf(task, facts({ ownWork: undefined, name: 'The oven\'s timer', lastCheck: { idle: true, atMs: T - 60_000 } }), T)
    expect(input.triggers).toEqual(['The oven\'s timer'])
    expect(input.ownWorkTriggers).toEqual([])
  })
})

describe('a letter the user wrote back in is answered', () => {
  const letter = (over: Record<string, unknown> = {}) => ({
    type: 'action_required', archived: false, sender: { taskId: 't1' },
    thread: [{ from: 'agent' }, { from: 'human' }, { from: 'agent' }], ...over,
  })
  it('words written back answer it, whatever the agent wrote after', () => {
    expect(decisionAnswered(letter())).toBe(true)
    expect(awaitsUserDecision(letter())).toBe(false)
    expect(awaitsUserDecision(letter({ thread: [{ from: 'agent' }] }))).toBe(true)
    expect(awaitsUserDecision(letter({ thread: undefined }))).toBe(true)
  })
  it('a letter only a pick settles stays open on a written reply', () => {
    expect(awaitsUserDecision(letter({ sender: { taskId: 't1', pluginId: 'p' } }))).toBe(true)
    expect(awaitsUserDecision(letter({ credentialAsk: { host: 'h' } }))).toBe(true)
    expect(awaitsUserDecision(letter({ items: [{}] }))).toBe(true)
  })
  it('its buttons: gone with his words back while threads_answer_before_ask is on, unless only a pick settles it', () => {
    expect(showsDecisionButtons(letter())).toBe(true)
    expect(showsDecisionButtons(letter(), true)).toBe(false)
    // An answer a task gave in his place stays his to change.
    expect(showsDecisionButtons(letter({ thread: [{ from: 'human', by: { taskId: 't2' } }] }), true)).toBe(true)
    for (const open of [letter({ thread: [{ from: 'agent' }] }), letter({ credentialAsk: { host: 'h' } }), letter({ thread: [{ from: 'human', delivery: { status: 'failed' } }] })]) expect(showsDecisionButtons(open, true)).toBe(true)
  })
  it('a pick, a settle or the archive close it', () => {
    const open = letter({ thread: [] })
    expect(awaitsUserDecision({ ...open, answered: { actionId: 'a' } })).toBe(false)
    expect(awaitsUserDecision({ ...open, settled: { at: 1 } })).toBe(false)
    expect(awaitsUserDecision({ ...open, archived: true })).toBe(false)
    expect(awaitsUserDecision({ ...open, type: 'review' })).toBe(false)
  })
})

const walk = (dir: string, out: string[] = []): string[] => {
  for (const e of fss.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) { if (e.name !== 'node_modules') walk(p, out) } else if (/\.tsx?$/.test(e.name)) out.push(p)
  }
  return out
}
const code = (f: string) => fss.readFileSync(f, 'utf8').split('\n').filter((l) => !/^\s*(?:\*|\/\/|\/\*)/.test(l))

describe('guard: every write that takes a task out of WAITING', () => {
  const SITES: Record<string, { count: number; why: string; gate?: RegExp }> = {
    'src/core/sessions/report-phase.ts': { count: 1, why: 'a turn end\'s report: leaves a park only for a concrete ask of the user, or a park Walnut restored for its own work going on', gate: /task\.phase === 'WAITING' && \(\(next === 'NEED_ACTION' && reportAsksUser\(report\)\) \|\| \(restored && next === 'IN_PROGRESS' && saysOwnWork\(report\)\)\)/ },
    'src/core/phase.ts': { count: 1, why: 'the next turn or a prompt for the user, never the turn that set it' },
    'src/core/task-wait-until.ts': { count: 2, why: 'its own wait clock ran out, or the trigger it waits on cannot run' },
    'src/core/sessions/external-session-import.ts': { count: 1, why: 'an imported session\'s own record' },
    'src/core/offline-merge/apply-fields.ts': { count: 1, why: 'a person\'s edit made offline, merged back' },
    // The companion's row shows a phase a session set by name while nobody led, in the journal already; the task's newer writes stand.
    'src/core/leader/own-machine-writes.ts': { count: 1, why: 'a session\'s own task_update made on the companion\'s machine, shown there', gate: /shown = Object\.keys\(said\)\.filter\(\(f\) => f !== 'waiting_on' && !writtenAfter\(/ },
    // A park its own report made while a thread of its own waits on him (user-ask-park.ts), only then.
    'src/core/status-consistency.ts': { count: 1, why: 'a park of a task asking the user, handed back', gate: /shouldUpdate: \(cur\) => cur\.phase === 'WAITING' && asksUserNow\(cur, \{ ownReport: false \}\)/ },
  }
  it('no unlisted leaveHeld write, and each listed one keeps its gate', () => {
    const found: Record<string, number> = {}
    for (const f of walk(path.join(ROOT, 'src'))) {
      const n = code(f).filter((l) => /\bleaveHeld:\s*true\b/.test(l)).length
      if (n) found[path.relative(ROOT, f)] = n
    }
    expect(found, 'A new write that takes a task out of WAITING: list it here with why, and keep a park its turn set (report-phase.ts reportMayMovePhase)').toEqual(
      Object.fromEntries(Object.entries(SITES).map(([f, s]) => [f, s.count])))
    for (const [f, s] of Object.entries(SITES)) if (s.gate) expect(fss.readFileSync(path.join(ROOT, f), 'utf8'), `${f}: ${s.why}`).toMatch(s.gate)
  })
})

describe('guard: one rule for an open decision letter', () => {
  // A line that reads a letter's `answered` beside its type, `archived` or `settled` is a copy of the
  // rule; these read it for something else than "does it still wait on the user".
  const ALLOWED: Record<string, string> = {
    'src/core/human-inbox/open-decision.ts': 'the rule itself',
    'src/core/human-inbox/decision-settle.ts': 'the tidy-up of letters left behind (completion, the 4-hour re-check), which also settles a replied one',
    'src/core/human-inbox/walnut-letters/sweep.ts': 'the tidy-up of Walnut\'s own letters no longer needed, a replied one too',
    'src/core/human-inbox/store.ts': 'settleLettersWhere: the store\'s settle, never over a pick',
    'src/core/human-inbox/credential-ask.ts': 'a sign-in ask, which only the credential answers',
    'src/core/hosts/exec-grants.ts': 'an approval of a command on another host, which only a pick grants',
    'src/core/private-tasks/sync-gate.ts': 'an approval to sync a private task, which only a pick grants',
    'src/core/private-tasks/ask-to-send.ts': 'the same approval, for a batch: an open letter only a pick answers',
    'src/core/human-inbox/duplicate-letter.ts': 'a letter its sender withdrew, not whether it waits',
    'src/core/user-status-sync.ts': 'a review letter, answered by its pick only (decisions ask open-decision.ts on the line above)',
    'web/src/components/inbox/LetterView.tsx': 'whether its option buttons can still be pressed, not whether it waits',
    'web/src/api/human-inbox.ts': 'isDecisionWithoutOptions: a decision letter on disk with no options, not whether it waits',
  }
  it('no inline copy outside open-decision.ts', () => {
    const found: string[] = []
    for (const f of [...walk(path.join(ROOT, 'src')), ...walk(path.join(ROOT, 'web/src'))]) {
      const rel = path.relative(ROOT, f)
      if (ALLOWED[rel]) continue
      if (code(f).some((l) => /\.answered\b/.test(l) && /action_required|\.archived\b|\.settled\b/.test(l))) found.push(rel)
    }
    expect(found, 'Ask src/core/human-inbox/open-decision.ts (awaitsUserDecision / decisionAnswered) instead: a reply written back answers a letter').toEqual([])
  })
})
