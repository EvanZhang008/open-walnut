/**
 * A switch from Settings > Remote Hosts (core/leader/switch/window-switch.ts): the start's gate (the permission, a
 * switch under way, a readiness check of the same host in the last 10 minutes whose verdict is ready), what the window
 * reads of the source job's record (its step, whether it runs, can still be cancelled, was committed, a cancel asked),
 * the begin's label for a window's start, and the cancel refused once it only goes forward. The job's record is
 * written as the job writes it. The window's start runs a stand-in for the job's spawn (startSourceJobFor): one that
 * cannot start, one that never reports, one that could not run, and the refusal it wrote read at its exit only (the
 * log is shared by every source job of the home). The real start runs in the rehearsal.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { START_CHECK_FRESH_MS, STARTING_MS, WindowSwitchRefused, resetWindowSwitchForTests, restartFromWindow, startFromWindow, startRefusal, windowBeganBy, windowSwitchFacts } from '../../../../src/core/leader/switch/window-switch.js'
import { sourceCancelFile, switchStateFile, type SwitchState } from '../../../../src/core/leader/switch/flow.js'
import { switchLockFile } from '../../../../src/core/leader/switch/records.js'
import type { ReadinessCheckState } from '../../../../src/core/leader/switch/readiness.js'

type JobExit = { code: number | null; signal: string | null; error?: string }
/** The stand-ins for the job's spawn and the command's restart; null: the real one. */
const fake = vi.hoisted(() => ({
  start: null as null | ((o: { home: string; switchId: string; to: string }) => { log: string; from: number; pid: number | null; exit: Promise<JobExit> }),
  restart: null as null | (() => Promise<{ sourceExit: unknown }>),
}))
vi.mock('../../../../src/core/leader/switch/switch-command.js', async (orig) => {
  const real = await orig<typeof import('../../../../src/core/leader/switch/switch-command.js')>()
  return {
    ...real,
    startSourceJobFor: (o: Parameters<typeof real.startSourceJobFor>[0]) => fake.start ? fake.start(o) : real.startSourceJobFor(o),
    restartSwitchJobs: (o: Parameters<typeof real.restartSwitchJobs>[0]) => fake.restart ? fake.restart() : real.restartSwitchJobs(o),
  }
})

let home = ''
beforeEach(() => { home = fs.mkdtempSync(path.join(os.tmpdir(), 'window-switch-')) })
afterEach(() => { vi.useRealTimers(); fake.start = null; fake.restart = null; resetWindowSwitchForTests(); fs.rmSync(home, { recursive: true, force: true }) })

const NOW = 100 * START_CHECK_FRESH_MS
const check = (over: Partial<ReadinessCheckState> = {}): ReadinessCheckState => ({ id: 'c1', host: 'cloud-box', machine: 'm-b', startedAt: NOW - 60_000, finishedAt: NOW - 30_000, rows: [], verdict: 'ready', ...over })
const state = (over: Partial<SwitchState> = {}): SwitchState => ({
  id: '20261202T094500-abc123', from: 'm-a', to: 'm-b', sourceHome: home, targetHome: '/b/home', standbyDir: '/b/standby', reverseStandbyDir: '/a/standby',
  sourceVersion: '0.0.0', sourceWasRunning: true, step: 'handover', log: [{ step: 'preflight', at: '2026-12-02T09:45:00.000Z' }, { step: 'handover', at: '2026-12-02T09:45:20.000Z', note: 'record 12' }],
  startedAt: '2026-12-02T09:45:00.000Z', ...over,
})
const write = (file: string, v: unknown) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(v)) }
const gate = (over: Partial<Parameters<typeof startRefusal>[0]> = {}) => startRefusal({ host: 'cloud-box', machine: 'm-b', check: check(), mayAct: true, open: null, lockHeld: false, now: NOW, ...over })

describe('the start from the window', () => {
  it('goes only on a ready check of the same host and machine, finished in the last 10 minutes', () => {
    expect(gate()).toBeNull()
    expect(gate({ check: null })?.code).toBe('check_first')
    expect(gate({ check: check({ host: 'spare-box' }) })?.code).toBe('check_first')
    expect(gate({ check: check({ machine: 'm-x' }) })?.code).toBe('check_first')
    expect(gate({ check: check({ finishedAt: undefined }) })?.code).toBe('check_first')
    expect(gate({ check: check({ finishedAt: NOW - START_CHECK_FRESH_MS - 1 }) })?.code).toBe('check_first')
    expect(gate({ check: check({ verdict: 'one-way' }) })).toEqual({ code: 'not_ready', why: 'your main Walnut could not move back here after this switch' })
    expect(gate({ check: check({ verdict: 'refused' }) })?.code).toBe('not_ready')
  })

  it('never while this Walnut does not hold the permission, or another switch is open or its job runs', () => {
    expect(gate({ mayAct: false })?.code).toBe('not_the_leader')
    expect(gate({ open: state() })).toEqual({ code: 'switch_under_way', why: 'switch 20261202T094500-abc123 to m-b is under way (step handover)' })
    expect(gate({ lockHeld: true })?.code).toBe('switch_under_way')
    // A switch that ended is no obstacle.
    expect(gate({ open: state({ step: 'rolled-back' }) })).toBeNull()
    expect(gate({ open: state({ step: 'done' }) })).toBeNull()
  })

  it('the begin of a window\'s start is labelled window, for that switch and machine only', () => {
    expect(windowBeganBy('x', 'm-b')).toBeNull()
  })
})

describe('what the window reads of the switch', () => {
  it('none: null; one at its handover: cancellable, not committed, not running without the job\'s lock', async () => {
    expect(await windowSwitchFacts(home)).toBeNull()
    write(switchStateFile(home), state())
    expect(await windowSwitchFacts(home)).toMatchObject({ id: '20261202T094500-abc123', to: 'm-b', step: 'handover', running: false, cancellable: true, committed: false, cancelAsked: false, last: { step: 'handover', note: 'record 12' } })
  })

  it('the job\'s lock held by a live process: running; a cancel asked for this switch: said', async () => {
    write(switchStateFile(home), state())
    write(switchLockFile(home), { pid: process.pid })
    write(sourceCancelFile(home), { switchId: '20261202T094500-abc123', at: '2026-12-02T09:46:00.000Z' })
    expect(await windowSwitchFacts(home)).toMatchObject({ running: true, cancelAsked: true })
    write(sourceCancelFile(home), { switchId: 'another', at: '2026-12-02T09:46:00.000Z' })
    expect((await windowSwitchFacts(home))?.cancelAsked).toBe(false)
  })

  it('from the switch stop on: no cancel offered (the new leader may commit whatever this side does)', async () => {
    write(switchStateFile(home), state({ step: 'stop-source' }))
    expect(await windowSwitchFacts(home)).toMatchObject({ committed: false, cancellable: false })
    const e = await restartFromWindow({ home, cancel: true, resumeAllowed: () => null }).catch((err: unknown) => err)
    expect(e).toMatchObject({ code: 'not_cancellable', message: 'switch 20261202T094500-abc123 is at stop-source: from the switch stop on, m-b may take over whatever this side does, so a cancel is not taken here' })
    expect(fs.existsSync(sourceCancelFile(home))).toBe(false)
    write(switchStateFile(home), state({ step: 'wait-target' }))
    expect((await windowSwitchFacts(home))?.cancellable).toBe(false)
  })

  it('a cancel asked after the final mark: the record\'s time of it, as the job kept it', async () => {
    write(switchStateFile(home), state({ step: 'wait-target', cancelTooLate: '2026-12-02T09:46:10.000Z' }))
    expect(await windowSwitchFacts(home)).toMatchObject({ cancellable: false, cancelTooLate: '2026-12-02T09:46:10.000Z' })
    write(switchStateFile(home), state())
    expect((await windowSwitchFacts(home))?.cancelTooLate).toBeNull()
  })

  it('committed (a commit number, or past it): no cancel, only forward', async () => {
    write(switchStateFile(home), state({ step: 'wait-target', commit: 13 }))
    expect(await windowSwitchFacts(home)).toMatchObject({ committed: true, cancellable: false })
    write(switchStateFile(home), state({ step: 'hand-off' }))
    expect(await windowSwitchFacts(home)).toMatchObject({ committed: true, cancellable: false })
    write(switchStateFile(home), state({ step: 'rolled-back', rollbackWhy: 'cancelled by hand' }))
    expect(await windowSwitchFacts(home)).toMatchObject({ committed: false, cancellable: false, rollbackWhy: 'cancelled by hand' })
  })

  it('a cancel once it only goes forward is refused, and nothing is written', async () => {
    write(switchStateFile(home), state({ step: 'hand-off', commit: 13 }))
    const e = await restartFromWindow({ home, cancel: true, resumeAllowed: () => null }).catch((err: unknown) => err)
    expect(e).toBeInstanceOf(WindowSwitchRefused)
    expect(e).toMatchObject({ code: 'not_cancellable', message: 'switch 20261202T094500-abc123 was committed: it only goes forward now' })
    expect(fs.existsSync(sourceCancelFile(home))).toBe(false)
  })

  it('a resume before the commit is refused while the start\'s gate is closed', async () => {
    write(switchStateFile(home), state())
    const e = await restartFromWindow({ home, cancel: false, resumeAllowed: () => 'your main Walnut could not move back here after this switch' }).catch((err: unknown) => err)
    expect(e).toMatchObject({ code: 'not_ready', message: 'your main Walnut could not move back here after this switch' })
  })
})

describe('a start from the window and its job', () => {
  const start = () => startFromWindow({ home, host: 'cloud-box', machine: 'm-b', me: 'm-a', check: check({ finishedAt: Date.now() - 1_000 }), mayAct: true })
  /** A job stand-in: its log in the home, how it exits when told. */
  const job = (o: { pid?: number | null; lines?: string } = {}) => {
    const log = path.join(home, 'switch', 'source-job.log')
    fs.mkdirSync(path.dirname(log), { recursive: true })
    fs.appendFileSync(log, 'leader: an earlier job of the home was refused\n')
    const from = fs.statSync(log).size
    let end: (e: JobExit) => void = () => {}
    const exit = new Promise<JobExit>((r) => { end = r })
    fake.start = () => ({ log, from, pid: o.pid === undefined ? 999_999 : o.pid, exit })
    return { log, end: (e: JobExit, lines = '') => { if (lines) fs.appendFileSync(log, lines); end(e) } }
  }

  it('a job that cannot start: refused job_not_started (500), and the next start is not held back by it', async () => {
    fake.start = () => { throw new Error('EACCES: permission denied, open source-job.log') }
    const e = await start().catch((err: unknown) => err)
    expect(e).toBeInstanceOf(WindowSwitchRefused)
    expect(e).toMatchObject({ code: 'job_not_started', status: 500, message: 'the switch job could not start: EACCES: permission denied, open source-job.log' })
    expect(await windowSwitchFacts(home)).toBeNull()
    job()
    expect((await start()).switchId).toMatch(/^\d{8}T\d{6}-/)
  })

  it('a job that neither takes the lock nor reports its exit holds later starts back only for a moment', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    job()
    const { switchId } = await start()
    expect(windowBeganBy(switchId, 'm-b')).toEqual({ machine: 'm-a', via: 'window' })
    expect(await windowSwitchFacts(home)).toMatchObject({ id: switchId, step: 'preflight', running: true, refused: null })
    expect(await start().catch((err: unknown) => err)).toMatchObject({ code: 'switch_under_way' })
    vi.setSystemTime(Date.now() + STARTING_MS + 1)
    expect(await windowSwitchFacts(home)).toMatchObject({ id: switchId, running: false, refused: 'the switch job did not take its lock or report how it ended' })
    job()
    expect((await start()).switchId).not.toBe(switchId)
  })

  it('a job that holds its lock counts as under way however long its preflight takes', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    job({ pid: process.pid })
    write(switchLockFile(home), { pid: process.pid })
    const { switchId } = await start().catch(() => ({ switchId: '' }))
    // The lock was held before the start: refused. Free it, start, then the job takes it.
    expect(switchId).toBe('')
    fs.rmSync(switchLockFile(home))
    const s = await start()
    write(switchLockFile(home), { pid: process.pid })
    vi.setSystemTime(Date.now() + 10 * STARTING_MS)
    expect(await windowSwitchFacts(home)).toMatchObject({ id: s.switchId, step: 'preflight', running: true })
  })

  it('a job that could not run says why, as the start\'s refusal', async () => {
    const j = job({ pid: null })
    const { switchId } = await start()
    j.end({ code: null, signal: null, error: 'spawn /usr/bin/node ENOENT' })
    await vi.waitFor(async () => expect(await windowSwitchFacts(home)).toMatchObject({ id: switchId, step: 'rolled-back', running: false, refused: 'the switch job could not run: spawn /usr/bin/node ENOENT' }))
  })

  it('the refusal is the one the job wrote before its exit: a later job\'s line in the shared log is not taken, nor an earlier one', async () => {
    const j = job()
    const { switchId } = await start()
    j.end({ code: 1, signal: null }, 'refused: the standby copy is 9 min behind\n')
    await vi.waitFor(async () => expect((await windowSwitchFacts(home))?.running).toBe(false))
    fs.appendFileSync(j.log, 'leader: another `walnut leader switch` runs on this home (pid 4242): wait for it, or stop it first\n')
    expect(await windowSwitchFacts(home)).toMatchObject({ id: switchId, refused: 'the standby copy is 9 min behind', rollbackWhy: 'the standby copy is 9 min behind' })
  })

  it('an ended start while another job holds the lock with no record yet: no stale refusal shown, and no start offered', async () => {
    const j = job()
    await start()
    j.end({ code: 1, signal: null }, 'refused: the standby copy is 9 min behind\n')
    await vi.waitFor(async () => expect((await windowSwitchFacts(home))?.refused).toBe('the standby copy is 9 min behind'))
    write(switchLockFile(home), { pid: process.pid })
    expect(await windowSwitchFacts(home)).toBeNull()
    expect(await start().catch((err: unknown) => err)).toMatchObject({ code: 'switch_under_way' })
  })
})

describe('cancel and resume from the window', () => {
  it('in preflight no cancel is offered (the job reads none there); an ended switch says it ended', async () => {
    write(switchStateFile(home), state({ step: 'preflight', log: [{ step: 'preflight', at: '2026-12-02T09:45:00.000Z' }] }))
    expect((await windowSwitchFacts(home))?.cancellable).toBe(false)
    write(switchStateFile(home), state({ step: 'rolled-back', rollbackWhy: 'cancelled by hand' }))
    expect(await restartFromWindow({ home, cancel: true, resumeAllowed: () => null }).catch((err: unknown) => err))
      .toMatchObject({ code: 'not_cancellable', message: 'switch 20261202T094500-abc123 has ended (rolled-back)' })
  })

  it('one at a time from this server\'s windows: a second while the first is handed to the job is refused busy', async () => {
    write(switchStateFile(home), state())
    let done: ((v: { sourceExit: unknown }) => void) | null = null
    fake.restart = () => new Promise((r) => { done = r })
    const first = restartFromWindow({ home, cancel: true, resumeAllowed: () => null })
    // Handed to the job: the command's restart was called and has not answered.
    await vi.waitFor(() => expect(done).not.toBeNull())
    expect(await restartFromWindow({ home, cancel: true, resumeAllowed: () => null }).catch((err: unknown) => err)).toMatchObject({ code: 'busy' })
    done!({ sourceExit: null })
    expect(await first).toEqual({ restarted: false })
    fake.restart = () => Promise.resolve({ sourceExit: Promise.resolve({ code: 0, signal: null }) })
    expect(await restartFromWindow({ home, cancel: true, resumeAllowed: () => null })).toEqual({ restarted: true })
  })
})
