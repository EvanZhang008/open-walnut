/**
 * The "nothing will wake this session" note never goes while any enabled trigger delivers into the
 * task, read right before the note (user-status-sync.ts enabledTriggersNow), whatever its host, its
 * watches kind or its age, and whatever the status's own filters make of it.
 *
 * 2026-12-06 on prod: a session armed its deploy watch (watches "own", checked on another host)
 * 13, 17 and 4 seconds before its turn ended, and was told three times that nothing would wake it.
 * The status pass keeps its routine facts between passes and dropped them on cron bus events that
 * never came (the cron engine's events reach the WebSocket clients only), so a trigger made in the
 * turn counted only after the minute's sweep.
 *
 * Guards: each kind of trigger the status's filters drop or the pass may not have read yet still
 * stops the note; a routine that does not deliver into the task does not; a definition written
 * drops the kept facts (routinesChanged); and a ratchet that the note's read admits a trigger by
 * the one admission alone, so a new filter of the status facts cannot drop one from it.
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
import type { CronEvent, CronJobCreate } from '../../../src/core/cron/types.js'
import { setCronService } from '../../../src/web/routes/cron.js'
import {
  _sweepFactSourcesForTesting, armedTriggersByTask, enabledTriggersNow, movesRoutineFacts, routinesChanged,
  standingTriggers, triggerTaskOf, wakingTriggers,
} from '../../../src/core/user-status-sync.js'
import { noteNothingWakes, _resetNothingWakesForTesting } from '../../../src/core/sessions/nothing-wakes.js'
import type { StatusReport } from '../../../src/core/user-status.js'

const ROOT = path.resolve(import.meta.dirname, '..', '..', '..')
const TASK = 'task-claims-work'
const MIN = 60_000

const report = (): StatusReport => ({ state: 'working', at: new Date(Date.now() - 5_000).toISOString(), now: 'The deploy goes live' } as StatusReport)

function trigger(over: Partial<CronJobCreate> & { host?: string } = {}): CronJobCreate {
  const { host, ...rest } = over
  return {
    name: 'Deploy live', enabled: true, wakeMode: 'now', schedule: { kind: 'every', everyMs: 2 * MIN },
    executor: { type: 'session', config: { target: TASK, prompt: 'Check the deploy' } },
    check: { run: 'true', ...(host ? { host } : {}) },
    ...rest,
  } as CronJobCreate
}

let service: CronService
let sent: string[]
const send = async (sid: string) => { sent.push(sid) }

beforeEach(async () => {
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), trace: vi.fn(), fatal: vi.fn(), child: vi.fn().mockReturnThis() } as any
  service = new CronService({
    log, storePath: path.join(WALNUT_HOME, 'cron-jobs.json'), cronEnabled: false,
    broadcastCronNotification: vi.fn(), runMainAgentWithPrompt: vi.fn(), runIsolatedAgentJob: vi.fn(), runExecutor: vi.fn(), onEvent: vi.fn(),
  } as any)
  setCronService(service)
  _sweepFactSourcesForTesting()
  _resetNothingWakesForTesting()
  sent = []
})

afterEach(() => { setCronService(null) })

describe('the note reads the triggers again right before it goes', () => {
  it('with nothing armed for the task, it goes', async () => {
    expect(await enabledTriggersNow(TASK)).toEqual([])
    expect(await noteNothingWakes(TASK, 'sid-none', report(), { send })).toBe(true)
    expect(sent).toEqual(['sid-none'])
  })

  it('a trigger made after the pass read its facts (in the turn that just ended) stops it', async () => {
    // The pass's kept facts, read before the trigger existed.
    expect((await armedTriggersByTask()).get(TASK)).toBeUndefined()
    const job = await service.add(trigger())
    // Still kept as read: the pass alone would say nothing wakes it.
    expect((await armedTriggersByTask()).get(TASK)).toBeUndefined()
    expect(await enabledTriggersNow(TASK)).toEqual([job.id])
    expect(await noteNothingWakes(TASK, 'sid-new', report(), { send })).toBe(false)
    expect(sent).toEqual([])
  })

  it('a trigger checked on another host stops it', async () => {
    const job = await service.add(trigger({ host: 'devbox-2' }))
    expect(await enabledTriggersNow(TASK)).toEqual([job.id])
    expect(await noteNothingWakes(TASK, 'sid-host', report(), { send })).toBe(false)
    expect(sent).toEqual([])
  })

  it('a watch of its own work whose last check said idle stops it, though the status does not count it', async () => {
    const at = Date.now() - 10_000
    const job = await service.add(trigger({ ownWork: true, state: { lastCheck: { atMs: at, outcome: 'quiet', idle: true } } } as Partial<CronJobCreate>))
    const facts = (await armedTriggersByTask()).get(TASK) ?? []
    expect(facts.map((t) => t.id)).toEqual([job.id])
    // The status's filters: its work ended before that check, so the watch wakes nothing.
    expect(wakingTriggers({}, facts, { anyRunning: false, workEndedMs: at - MIN })).toEqual([])
    expect(await noteNothingWakes(TASK, 'sid-idle', report(), { send })).toBe(false)
    expect(sent).toEqual([])
  })

  it('a spent trigger (fired once, the phase moved after) stops it, though the status does not count it', async () => {
    const firedAt = Date.now() - 5 * MIN
    const job = await service.add(trigger({ state: { fireCount: 1, fireLog: [{ atMs: firedAt, outcome: 'fired', items: 1 }] } } as Partial<CronJobCreate>))
    const facts = (await armedTriggersByTask()).get(TASK) ?? []
    expect(facts.map((t) => t.id)).toEqual([job.id])
    const task = { phase_changed_at: new Date(firedAt + MIN).toISOString(), status_report: { state: 'working', at: new Date(firedAt - MIN).toISOString() } as StatusReport }
    expect(standingTriggers(task, facts, false)).toEqual([])
    expect(await noteNothingWakes(TASK, 'sid-spent', report(), { send })).toBe(false)
    expect(sent).toEqual([])
  })

  it('a watch of its own ask (recheck_watch) stops it, though the status does not count it', async () => {
    const job = await service.add(trigger())
    const facts = (await armedTriggersByTask()).get(TASK) ?? []
    expect(standingTriggers({ recheck_watch: [{ trigger: job.id }] as never }, facts, false)).toEqual([])
    expect(await noteNothingWakes(TASK, 'sid-ask', report(), { send })).toBe(false)
  })

  it('a routine that does not deliver into the task leaves it: paused, another task, no check, an agent run', async () => {
    await service.add(trigger({ enabled: false }))
    await service.add(trigger({ executor: { type: 'session', config: { target: 'another-task', prompt: 'p' } } } as Partial<CronJobCreate>))
    await service.add(trigger({ check: undefined }))
    await service.add(trigger({ executor: { type: 'main-agent', config: { target: TASK, prompt: 'p' } } } as Partial<CronJobCreate>))
    expect(await enabledTriggersNow(TASK)).toEqual([])
    expect(await noteNothingWakes(TASK, 'sid-other', report(), { send })).toBe(true)
  })

  it('a store it cannot read now is no answer: no note', async () => {
    setCronService(null)
    expect(await enabledTriggersNow(TASK)).toBeNull()
    expect(await noteNothingWakes(TASK, 'sid-unread', report(), { send })).toBe(false)
    expect(sent).toEqual([])
  })

  it('an armed trigger gives the window back: once it is gone, a later stop is told', async () => {
    const job = await service.add(trigger())
    expect(await noteNothingWakes(TASK, 'sid-back', report(), { send })).toBe(false)
    await service.remove(job.id)
    expect(await noteNothingWakes(TASK, 'sid-back', report(), { send })).toBe(true)
    expect(sent).toEqual(['sid-back'])
  })
})

describe('a definition written drops the kept routine facts', () => {
  it('an add, an edit or a delete does; a run or a check does not', async () => {
    expect((await armedTriggersByTask()).get(TASK)).toBeUndefined()
    const job = await service.add(trigger())
    routinesChanged({ action: 'started' })
    routinesChanged({ action: 'updated', job } as CronEvent)
    expect((await armedTriggersByTask()).get(TASK)).toBeUndefined()
    routinesChanged({ action: 'added' })
    expect((await armedTriggersByTask()).get(TASK)?.map((t) => t.id)).toEqual([job.id])
    for (const evt of [{ action: 'added' }, { action: 'removed' }, { action: 'updated', edit: true }] as const) expect(movesRoutineFacts(evt)).toBe(true)
    for (const evt of [{ action: 'updated' }, { action: 'started' }, { action: 'finished' }] as const) expect(movesRoutineFacts(evt)).toBe(false)
  })

  it('every edit the cron engine writes says so, and the engine\'s one hook passes each event on', async () => {
    const events: CronEvent[] = []
    const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), trace: vi.fn(), fatal: vi.fn(), child: vi.fn().mockReturnThis() } as any
    const s = new CronService({
      log, storePath: path.join(WALNUT_HOME, 'cron-edit.json'), cronEnabled: false,
      broadcastCronNotification: vi.fn(), runMainAgentWithPrompt: vi.fn(), runIsolatedAgentJob: vi.fn(), runExecutor: vi.fn(),
      onEvent: (e: CronEvent) => { events.push(e) },
    } as any)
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
})

describe('ratchet: the note\'s read admits a trigger by the one admission alone', () => {
  const sync = fs.readFileSync(path.join(ROOT, 'src/core/user-status-sync.ts'), 'utf8')
  const body = (fn: string) => { const i = sync.indexOf(fn); expect(i, fn).toBeGreaterThan(0); return sync.slice(i, sync.indexOf('\n}\n', i)) }

  it('enabledTriggersNow reads the store now and filters by triggerTaskOf only', () => {
    const read = body('export async function enabledTriggersNow(')
    expect(read).toContain('.filter((job) => triggerTaskOf(job) === taskId)')
    expect(read.match(/\.filter\(/g)).toHaveLength(1)
    expect(read).not.toMatch(/\bcontinue\b/)
    // Never the pass's kept facts, nor any filter the status puts on them.
    const statusFilters = [...sync.matchAll(/export function (\w+)\([^)]*readonly TriggerFact\[\]/g)].map((m) => m[1])
    expect(statusFilters).toEqual(expect.arrayContaining(['standingTriggers', 'outsideTriggers', 'wakingTriggers']))
    for (const name of [...statusFilters, 'cachedSlow', 'armedTriggersByTask', 'slow[', 'ownWorkInFlight', 'triggerSpent', 'recheck_watch']) {
      expect(read, name).not.toContain(name)
    }
  })

  it('the status facts admit a trigger by the same rule, so what they hold the note\'s read holds too', () => {
    const routines = body('async function readRoutines(')
    expect(routines).toContain('triggerTaskOf(job) === target')
    expect(triggerTaskOf({ enabled: true, check: { run: 'true' }, executor: { type: 'router', config: { target: TASK } } } as never)).toBe(TASK)
    expect(triggerTaskOf({ enabled: false, check: { run: 'true' }, executor: { type: 'session', config: { target: TASK } } } as never)).toBeNull()
  })

  it('the note always reads them: noteNothingWakes defaults to enabledTriggersNow and its one caller passes no other', () => {
    const note = fs.readFileSync(path.join(ROOT, 'src/core/sessions/nothing-wakes.ts'), 'utf8')
    expect(note).toContain('return enabledTriggersNow(taskId);')
    expect(note).toContain('await (d.armed ?? defaultArmed)(taskId)')
    expect(body('function noteIfNothingWakes(')).toContain('void noteNothingWakes(task.id, sid, report);')
  })
})
