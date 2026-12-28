/**
 * The "nothing will wake this session" note is decided again on the task's triggers read right
 * before it goes (user-status-sync.ts nothingWakesNow), through the same filters as the task's
 * status (triggerInputOf): one rule for both, on facts no older than the turn's end.
 *
 * 2026-12-06 on prod: a session armed its deploy watch (watches "own", checked on another host)
 * 13, 17 and 4 seconds before its turn ended, and was told three times that nothing would wake it.
 * The status pass keeps its routine facts between passes and dropped them on cron bus events that
 * never came (the cron engine's events reach the WebSocket clients only), so a trigger made in the
 * turn counted only after the minute's sweep.
 *
 * Guards: a trigger the pass had not read yet, one on another host, a watch of its own work with
 * no idle check after the work ended, and a report that went on its way after the pass read its
 * facts (the task's session or the report's) each stop the note; a watch of its own work that said idle
 * after the work ended, a spent trigger and a watch of its own ask do not, as the status reads them;
 * the status and the note agree on every case; a definition written drops the kept facts
 * (routinesChanged), the engine's switch-offs included; and a ratchet that the note's read and the
 * status take their trigger fields through the same functions.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants())
vi.mock('../../../src/providers/daemon-connection.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/providers/daemon-connection.js')>()),
  pushTriggersToHost: () => {},
}))

import { WALNUT_HOME } from '../../../src/constants.js'
import { CronService } from '../../../src/core/cron/service.js'
import { applyTriggerChecked } from '../../../src/core/cron/trigger-apply.js'
import type { CronEvent, CronJobCreate } from '../../../src/core/cron/types.js'
import type { TriggerCheckedEvent } from '../../../src/providers/trigger-check-core.js'
import { setCronService } from '../../../src/web/routes/cron.js'
import {
  _sweepFactSourcesForTesting, armedTriggersByTask, movesRoutineFacts, noteSessionsOf, nothingWakesNow, routinesChanged,
  triggerFactsNow, triggerInputOf, triggerTaskOf, unwakingWhy, wakingTriggers,
} from '../../../src/core/user-status-sync.js'
import { noteNothingWakes, _resetNothingWakesForTesting } from '../../../src/core/sessions/nothing-wakes.js'
import { setReportPending, __resetReportPending } from '../../../src/core/sessions/report-pending.js'
import { claimsWorkNothingWakes, deriveUserStatus, type StatusReport, type UserStatusInput } from '../../../src/core/user-status.js'
import { noteSnoozes, onSnoozeSet, _resetSnoozesForTesting } from '../../../src/core/org/thread-snooze-times.js'
import { tasksAtWork } from '../../../src/core/org/thread-tasks-at-work.js'
import { createSessionRecord, updateSessionRecord } from '../../../src/core/session-tracker.js'
import type { Task } from '../../../src/core/types.js'

const ROOT = path.resolve(import.meta.dirname, '..', '..', '..')
const TASK = 'task-claims-work'
const MIN = 60_000

function trigger(over: Partial<CronJobCreate> & { host?: string } = {}): CronJobCreate {
  const { host, ...rest } = over
  return {
    name: 'Deploy live', enabled: true, wakeMode: 'now', schedule: { kind: 'every', everyMs: 2 * MIN },
    executor: { type: 'session', config: { target: TASK, prompt: 'Check the deploy' } },
    check: { run: 'true', ...(host ? { host } : {}) },
    ...rest,
  } as CronJobCreate
}

/** A turn that just ended claiming its work, as the pass saw it: no trigger in its facts. */
function turn(o: { reportAt?: number; movedAt?: number; recheck?: string } = {}) {
  const now = Date.now()
  const report = { state: 'working', at: new Date(o.reportAt ?? now - 5_000).toISOString(), now: 'The deploy goes live' } as StatusReport
  const movedAt = new Date(o.movedAt ?? now - 4_000).toISOString()
  const task = {
    id: TASK, phase_changed_at: movedAt, status_report: report,
    ...(o.recheck ? { recheck_watch: [{ trigger: o.recheck }] } : {}),
  } as unknown as Task
  const input: UserStatusInput = { phase: 'IN_PROGRESS', hasSession: true, processStatus: 'idle', phaseChangedAt: movedAt, report, outliving: [] }
  return { task, input, report }
}

/** The task's status on its triggers once read (the kept facts dropped): what the note must agree with. */
async function statusRule(t: ReturnType<typeof turn>, workEndedMs: number | undefined): Promise<boolean> {
  _sweepFactSourcesForTesting()
  const facts = (await armedTriggersByTask()).get(TASK) ?? []
  const input = { ...t.input, ...triggerInputOf(t.task, facts, { anyRunning: false, workEndedMs }) }
  if (claimsWorkNothingWakes(input, t.report)) expect(deriveUserStatus(input).state).not.toBe('working')
  return claimsWorkNothingWakes(input, t.report)
}

let service: CronService
let sent: string[]
let texts: string[]
const send = async (sid: string, text: string) => { sent.push(sid); texts.push(text) }
const quietLog = () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), trace: vi.fn(), fatal: vi.fn(), child: vi.fn().mockReturnThis() }) as any

function makeService(file: string, onEvent: (e: CronEvent) => void = () => {}): CronService {
  return new CronService({
    log: quietLog(), storePath: path.join(WALNUT_HOME, file), cronEnabled: false,
    broadcastCronNotification: vi.fn(), runMainAgentWithPrompt: vi.fn(), runIsolatedAgentJob: vi.fn(), runExecutor: vi.fn(), onEvent,
  } as any)
}

/** The note as the pass sends it, deciding again on the triggers read now (and the reports on the way of `sessions`). */
async function note(t: ReturnType<typeof turn>, sid: string, workEndedMs: number | undefined, sessions: readonly string[] = [sid]): Promise<boolean> {
  return noteNothingWakes(TASK, sid, t.report, () => nothingWakesNow(t.task, t.input, workEndedMs, Date.now(), sessions), { send })
}

/** The store read the note waits on, with `during` run inside that wait (after the pass read its facts). */
function duringTheRead(during: () => void) {
  const kept = service.listKept.bind(service)
  return vi.spyOn(service, 'listKept').mockImplementation(async (o) => { during(); return kept(o) })
}

beforeEach(async () => {
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  service = makeService('cron-jobs.json')
  setCronService(service)
  _sweepFactSourcesForTesting()
  _resetNothingWakesForTesting()
  __resetReportPending()
  sent = []
  texts = []
})

afterEach(() => { setCronService(null) })

describe('the note decides again on the triggers read now, by the status\'s own rule', () => {
  it('with nothing armed for the task, it goes', async () => {
    const t = turn()
    expect(await note(t, 'sid-none', Date.now() - 4_000)).toBe(true)
    expect(sent).toEqual(['sid-none'])
    expect(await statusRule(t, Date.now() - 4_000)).toBe(true)
  })

  it('a trigger armed after the pass read its facts (in the turn that just ended) stops it', async () => {
    const t = turn()
    // The pass's kept facts, read before the trigger existed, and still kept as read after it.
    expect((await armedTriggersByTask()).get(TASK)).toBeUndefined()
    const job = await service.add(trigger({ ownWork: true } as Partial<CronJobCreate>))
    expect((await armedTriggersByTask()).get(TASK)).toBeUndefined()
    expect((await triggerFactsNow(TASK))?.map((f) => f.id)).toEqual([job.id])
    expect(await note(t, 'sid-new', Date.now() - 4_000)).toBe(false)
    expect(sent).toEqual([])
    expect(await statusRule(t, Date.now() - 4_000)).toBe(false)
  })

  it('a snooze it set on a thread stops it while the timer that ends one runs, and only its own, till it was dealt with', async () => {
    const t = turn()
    const file = (by: string, ended?: { at: string }) => ({ threads: [{ id: 'th-00000000000a', title: 'Roses', state: 'pending', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), messages: [],
      snoozed: { until: new Date(Date.now() + 120_000).toISOString(), at: new Date().toISOString(), by, ...(ended ? { ended } : {}) } }] }) as never
    try {
      noteSnoozes('garden', file(`task:${TASK}`))
      expect(await note(t, 'sid-no-timer', Date.now() - 4_000)).toBe(true)
      onSnoozeSet(() => {})
      expect(await note(t, 'sid-snooze', Date.now() - 4_000)).toBe(false)
      noteSnoozes('garden', file('task:another'))
      expect(await note(t, 'sid-other', Date.now() - 4_000)).toBe(true)
      noteSnoozes('garden', file(`task:${TASK}`, { at: new Date().toISOString() }))
      expect(await note(t, 'sid-ended', Date.now() - 4_000)).toBe(true)
      expect(sent).toEqual(['sid-no-timer', 'sid-other', 'sid-ended'])
    } finally { _resetSnoozesForTesting() }
  })

  it('a turn end heard after the pass read its facts stops it: that turn\'s report is on the way', async () => {
    // 2026-12-10: the note went on the turn before's "working", and its send cancelled the status
    // question of the turn that had just ended (tests/e2e/reply-card-turn-end-once.test.ts MF1).
    // The pass read no report pending; the question armed while the read waited on the store.
    const t = turn()
    const spy = duringTheRead(() => setReportPending('sid-late', true))
    expect(await note(t, 'sid-late', Date.now() - 4_000)).toBe(false)
    expect(sent).toEqual([])
    spy.mockRestore()
    // The report came and still claims the work, nothing armed: the pass after it tells the session.
    setReportPending('sid-late', false)
    expect(await note(t, 'sid-late', Date.now() - 4_000)).toBe(true)
    expect(sent).toEqual(['sid-late'])
  })

  it('so does one of the task\'s current session when the stored report came from an older one', async () => {
    const t = turn()
    const sessions = noteSessionsOf({ session_id: 'sid-current' }, ['sid-current', 'sid-older'], 'sid-older')
    expect(sessions.sort()).toEqual(['sid-current', 'sid-older'])
    duringTheRead(() => setReportPending('sid-current', true))
    expect(await note(t, 'sid-older', Date.now() - 4_000, sessions)).toBe(false)
    expect(sent).toEqual([])
    // With no slot, every live session linked to the task counts, as its status reads them.
    expect(noteSessionsOf({}, ['sid-a', 'sid-b'], 'sid-a').sort()).toEqual(['sid-a', 'sid-b'])
  })

  it('a trigger checked on another host stops it', async () => {
    const t = turn()
    await service.add(trigger({ host: 'devbox-2' }))
    expect(await note(t, 'sid-host', Date.now() - 4_000)).toBe(false)
    expect(sent).toEqual([])
    expect(await statusRule(t, Date.now() - 4_000)).toBe(false)
  })

  it('a watch of its own work stops it while no check after the work ended said idle', async () => {
    const t = turn()
    const ended = Date.now() - 4_000
    // Its last check said idle BEFORE the work ended: that work may have started after it.
    await service.add(trigger({ ownWork: true, state: { lastCheck: { atMs: ended - MIN, outcome: 'quiet', idle: true } } } as Partial<CronJobCreate>))
    expect(await note(t, 'sid-own', ended)).toBe(false)
    expect(await statusRule(t, ended)).toBe(false)
  })

  it('a watch of its own work that said idle after the work ended does not: the status reads it stopped, and the note goes', async () => {
    const t = turn()
    const ended = Date.now() - 60_000
    const job = await service.add(trigger({ ownWork: true, state: { lastCheck: { atMs: ended + 30_000, outcome: 'quiet', idle: true } } } as Partial<CronJobCreate>))
    expect(await statusRule(t, ended)).toBe(true)
    expect(await note(t, 'sid-idle', ended)).toBe(true)
    expect(sent).toEqual(['sid-idle'])
    // The note names the watch it saw and why it did not count it, so the session fixes it, not copies it.
    expect(texts[0]).toContain(`- ${job.id} (`)
    expect(texts[0]).toMatch(/is armed but does not count: it watches your own work.*"idle": true/)
    expect(texts[0]).toMatch(/never arm a copy of it/)
  })

  it('a spent trigger (fired once, the phase moved after, no report since) does not', async () => {
    const now = Date.now()
    const firedAt = now - 8 * MIN
    const t = turn({ reportAt: now - 9 * MIN, movedAt: now - 7 * MIN })
    const job = await service.add(trigger({ state: { fireCount: 1, fireLog: [{ atMs: firedAt, outcome: 'fired', items: 1 }] } } as Partial<CronJobCreate>))
    expect(await statusRule(t, now - 7 * MIN)).toBe(true)
    expect(await note(t, 'sid-spent', now - 7 * MIN)).toBe(true)
    expect(texts[0]).toContain(`- ${job.id} (`)
    expect(texts[0]).toMatch(/does not count: it fired once and your turn already took that fire/)
    // A spent trigger needs no change: no advice to fix or copy it.
    expect(texts[0]).not.toMatch(/arm a copy/)
  })

  it('a trigger fired once that a report since speaks of again still stops it', async () => {
    const now = Date.now()
    const t = turn({ reportAt: now - 5_000, movedAt: now - 4_000 })
    await service.add(trigger({ state: { fireCount: 1, fireLog: [{ atMs: now - 8 * MIN, outcome: 'fired', items: 1 }] } } as Partial<CronJobCreate>))
    expect(await note(t, 'sid-fired', now - 4_000)).toBe(false)
    expect(await statusRule(t, now - 4_000)).toBe(false)
  })

  it('a watch of its own ask (recheck_watch) does not: that is a wait on the user', async () => {
    const job = await service.add(trigger())
    const t = turn({ recheck: job.id })
    expect(await statusRule(t, Date.now() - 4_000)).toBe(true)
    expect(await note(t, 'sid-ask', Date.now() - 4_000)).toBe(true)
    expect(texts[0]).toMatch(new RegExp(`- ${job.id} \\(.*does not count: it waits on the user's answer`))
  })

  it('a routine that does not deliver into the task does not: paused, another task, no check, an agent run', async () => {
    const t = turn()
    await service.add(trigger({ enabled: false }))
    await service.add(trigger({ executor: { type: 'session', config: { target: 'another-task', prompt: 'p' } } } as Partial<CronJobCreate>))
    await service.add(trigger({ check: undefined }))
    await service.add(trigger({ executor: { type: 'main-agent', config: { target: TASK, prompt: 'p' } } } as Partial<CronJobCreate>))
    expect(await triggerFactsNow(TASK)).toEqual([])
    expect(await note(t, 'sid-other', Date.now() - 4_000)).toBe(true)
    // None of them is the task's trigger: the note names none.
    expect(texts[0]).not.toMatch(/does not count/)
  })

  it('a store it cannot read now is no answer: no note', async () => {
    setCronService(null)
    expect(await triggerFactsNow(TASK)).toBeNull()
    expect(await note(turn(), 'sid-unread', Date.now() - 4_000)).toBe(false)
    expect(sent).toEqual([])
  })

  it('a trigger that wakes it gives the window back: once it is gone, a later stop is told', async () => {
    const job = await service.add(trigger())
    expect(await note(turn(), 'sid-back', Date.now() - 4_000)).toBe(false)
    await service.remove(job.id)
    expect(await note(turn(), 'sid-back', Date.now() - 4_000)).toBe(true)
    expect(sent).toEqual(['sid-back'])
  })
})

describe('a thread\'s reminder asks the same rule who a trigger will wake (org/thread-tasks-at-work.ts)', () => {
  const now = Date.now()
  /** A task that asks him, with an idle session whose last turn ended a minute ago, under a lead. */
  const pair = (over: Partial<Task> = {}) => [
    { id: 'task-lead', phase: 'NEED_ACTION', user_status: { state: 'needs' } },
    { id: TASK, parent_task_id: 'task-lead', phase: 'NEED_ACTION', user_status: { state: 'needs' }, phase_changed_at: new Date(now - 7 * MIN).toISOString(), status_report: { at: new Date(now - 9 * MIN).toISOString() }, ...over },
  ] as unknown as Task[]
  const idle = (atMs: number) => ({ ownWork: true, state: { lastCheck: { atMs, outcome: 'quiet', idle: true } } }) as Partial<CronJobCreate>
  const fired = (times: number) => ({ state: { fireCount: times, fireLog: [{ atMs: now - 8 * MIN, outcome: 'fired', items: 1 }] } }) as Partial<CronJobCreate>

  it.each<[string, Partial<CronJobCreate>, boolean]>([
    ['one that watches something outside', {}, true],
    ['one that watches its own work', { ownWork: true } as Partial<CronJobCreate>, true],
    ['a standing one that fired twice', fired(2), true],
    ['one that fired its one time, taken by a turn', fired(1), false],
    ['a watch of its own work with none in flight since its last turn (the Mac queue)', idle(now + MIN), false],
  ])('%s', async (_what, over, wakes) => {
    await createSessionRecord('sid-watch', TASK, 'Deploys')
    await updateSessionRecord('sid-watch', { process_status: 'running' } as never)
    await updateSessionRecord('sid-watch', { process_status: 'stopped' } as never)
    await service.add(trigger(over))
    expect([...await tasksAtWork(pair())].sort()).toEqual(wakes ? [TASK, 'task-lead'].sort() : [])
  })

  it('a watch of his own answer', async () => {
    const job = await service.add(trigger())
    expect([...await tasksAtWork(pair({ recheck_watch: [{ trigger: job.id }] } as never))]).toEqual([])
  })
})

describe('a definition written, or a switch-off, drops the kept routine facts', () => {
  it('an add, an edit or a delete does; a plain run or check does not', async () => {
    expect((await armedTriggersByTask()).get(TASK)).toBeUndefined()
    const job = await service.add(trigger())
    routinesChanged({ action: 'started' })
    routinesChanged({ action: 'updated', job } as CronEvent)
    routinesChanged({ action: 'finished' })
    expect((await armedTriggersByTask()).get(TASK)).toBeUndefined()
    routinesChanged({ action: 'added' })
    expect((await armedTriggersByTask()).get(TASK)?.map((t) => t.id)).toEqual([job.id])
    for (const evt of [{ action: 'added' }, { action: 'removed' }, { action: 'updated', edit: true }, { action: 'finished', edit: true }] as const) expect(movesRoutineFacts(evt)).toBe(true)
    for (const evt of [{ action: 'updated' }, { action: 'started' }, { action: 'finished' }] as const) expect(movesRoutineFacts(evt)).toBe(false)
  })

  it('every edit the cron engine writes says so, and the engine\'s one hook passes each event on', async () => {
    const events: CronEvent[] = []
    const s = makeService('cron-edit.json', (e) => { events.push(e) })
    const job = await s.add(trigger())
    await s.update(job.id, { name: 'Renamed' })
    await s.updateMany([{ id: job.id, patch: { enabled: false } }])
    await s.toggle(job.id)
    await s.remove(job.id)
    expect(events.map((e) => [e.action, movesRoutineFacts(e)])).toEqual([
      ['added', true], ['updated', true], ['updated', true], ['updated', true], ['removed', true],
    ])
    const server = fs.readFileSync(path.join(ROOT, 'src/web/server.ts'), 'utf8')
    const hook = server.slice(server.indexOf('onEvent: (evt) => {'), server.indexOf('cronServiceInstance = cronService'))
    expect(hook).toContain('m.routinesChanged(evt)')
  })

  it('a trigger stopped after its errors says so', async () => {
    const events: CronEvent[] = []
    const s = makeService('cron-errors.json', (e) => { events.push(e) })
    const job = await s.add(trigger())
    const state = (s as unknown as { state: Parameters<typeof applyTriggerChecked>[0] }).state
    for (let i = 1; i <= 6; i++) {
      const atMs = Date.now() + i * 1_000
      await applyTriggerChecked(state, { type: 'trigger.checked', id: job.id, atMs, outcome: 'error', error: 'exit 1', durationMs: 10, nextRunAtMs: atMs + MIN, consecutiveErrors: i } as TriggerCheckedEvent)
    }
    expect((await s.listKept({ includeDisabled: true })).find((j) => j.id === job.id)?.enabled).toBe(false)
    const flagged = events.filter((e) => e.jobId === job.id && e.action === 'updated' && movesRoutineFacts(e))
    expect(flagged.length).toBeGreaterThan(0)
  })

  it('a one-shot\'s run that switches it off says so, in each place a run is recorded', () => {
    const marks = ['src/core/cron/timer.ts', 'src/core/cron/trigger-apply.ts']
      .map((rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8').match(/wasOn && !(target|job)\.enabled \? \{ edit: true as const \}/g)?.length ?? 0)
    // executeJob and settleSentRuns (timer.ts), and a host's fire (trigger-apply.ts).
    expect(marks).toEqual([2, 1])
  })
})

describe('ratchet: the note\'s read and the status take their trigger fields through the same functions', () => {
  const sync = fs.readFileSync(path.join(ROOT, 'src/core/user-status-sync.ts'), 'utf8')
  const body = (fn: string) => { const i = sync.indexOf(fn); expect(i, fn).toBeGreaterThan(0); return sync.slice(i + fn.length, sync.indexOf('\n}\n', i)) }
  // Every function a body calls (any form: filter, flatMap, reduce, a helper), comments and the signature left out.
  const KEYWORDS = new Set(['if', 'for', 'while', 'switch', 'catch', 'return', 'typeof', 'function'])
  const calls = (fn: string) => new Set([...body(fn).split('\n').filter((l) => !/^\s*(\/\/|\*)/.test(l)).join('\n').matchAll(/\b([A-Za-z_]\w*)\s*\(/g)]
    .map((m) => m[1]).filter((name) => !KEYWORDS.has(name)))

  it('the read now admits a trigger as the facts do, and adds no step of its own', () => {
    expect([...calls('export async function triggerFactsNow(')].sort())
      .toEqual(['errText', 'debug', 'filter', 'import', 'listRoutines', 'map', 'rethrowFrozenWrite', 'triggerTaskOf'].sort())
    expect(body('export async function triggerFactsNow(')).toContain('.map(triggerFactOf)')
    const routines = body('async function readRoutines(')
    expect(routines).toContain('triggerTaskOf(job) === target')
    expect(routines).toContain('list.push(triggerFactOf(job))')
  })

  it('the note judges by the status\'s functions only', () => {
    const read = calls('export async function nothingWakesNow(')
    // Which triggers it names is wakingTriggers' word; unwakingWhy only gives the reason.
    for (const f of ['claimsWorkNothingWakes', 'triggerFactsNow', 'triggerInputOf', 'wakingTriggers', 'unwakingWhy']) expect(read.has(f), f).toBe(true)
    for (const f of ['standingTriggers', 'outsideTriggers', 'ownWorkInFlight', 'triggerSpent']) expect(read.has(f), f).toBe(false)
  })

  it('a trigger the note names as not counted is exactly one the status does not count', () => {
    // Every mix of the facts the filters read: a watch of his ask, fired once and taken, a watch of own work idle after it ended.
    const now = Date.now()
    const ended = now - 60_000
    for (const ask of [false, true]) for (const fires of [0, 1, 2]) for (const ownWork of [false, true]) for (const idleAfter of [false, true]) for (const anyRunning of [false, true]) {
      const t = { id: 'tr-1', name: 'w', fires, ...(fires ? { firedAtMs: now - 8 * MIN } : {}), ...(ownWork ? { ownWork: true as const } : {}),
        ...(ownWork && idleAfter ? { lastCheck: { idle: true as const, atMs: ended + 1_000 } } : {}) }
      const task = { phase_changed_at: new Date(now - 7 * MIN).toISOString(), status_report: { at: new Date(now - 9 * MIN).toISOString() } as never,
        ...(ask ? { recheck_watch: [{ trigger: 'tr-1' }] } : {}) } as never
      const s = { anyRunning, workEndedMs: ended }
      const waking = wakingTriggers(task, [t], s).length > 0
      expect(unwakingWhy(task, t, s) === null, JSON.stringify({ ask, fires, ownWork, idleAfter, anyRunning })).toBe(waking)
      // The status's own fields agree with the same read.
      const fields = triggerInputOf(task, [t], s)
      expect(fields.triggers.length + fields.ownWorkTriggers.length > 0).toBe(waking)
    }
  })

  it('the status takes its trigger fields from triggerInputOf, and only it produces them', () => {
    const input = calls('export function statusInputOf(')
    expect(input.has('triggerInputOf')).toBe(true)
    for (const f of ['standingTriggers', 'outsideTriggers', 'wakingTriggers', 'ownWorkInFlight', 'triggerSpent']) expect(input.has(f), f).toBe(false)
    // Object fields, not the facts' type members (which end in `;`).
    const producers = sync.split('\n').filter((l) => /^\s*(triggers|ownWorkTriggers):/.test(l) && !/;\s*$/.test(l))
    const shared = body('export function triggerInputOf(')
    expect(producers.length).toBe(2)
    for (const p of producers) expect(shared).toContain(p.trim())
  })

  it('the pass sends the note only through that read', () => {
    // The pass's own input as it is: the reports on the way are read inside the read, after its wait.
    const pass = body('function noteIfNothingWakes(')
    expect(pass).toContain('void noteNothingWakes(task.id, sid, report, () => nothingWakesNow(task, input, workEndedMs, Date.now(), sessions));')
    expect(pass).toContain('const sessions = noteSessionsOf(task, own.map(([id]) => id), sid);')
    expect(triggerTaskOf({ enabled: true, check: { run: 'true' }, executor: { type: 'router', config: { target: TASK } } } as never)).toBe(TASK)
    expect(triggerTaskOf({ enabled: false, check: { run: 'true' }, executor: { type: 'session', config: { target: TASK } } } as never)).toBeNull()
  })
})
