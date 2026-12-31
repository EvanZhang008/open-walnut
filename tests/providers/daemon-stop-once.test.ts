/**
 * A stop, by its id, ends what ran when it was asked, once, on the host that carries it out
 * (daemon-session-stop.ts cmdStop). A server that was away asks again for the stop its companion made
 * meanwhile: the process started since is somebody's newer work, and nothing about it changes. The
 * process that was there before the stop (a first try that failed) is still ended.
 *
 * The real stop command over the real resume record, supervision store and gate; only the processes are
 * made up. A process manager that is no service keeps no supervision: the rule is the same there.
 */
import nodeFs from 'node:fs'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CronSupervisionController, DaemonSessionGate } from '../../src/providers/daemon-cron-controller.js'
import { CronSupervisionStore } from '../../src/providers/daemon-cron-store.js'
import { createDaemonSessionStop, startedAfterStop, type StopDone } from '../../src/providers/daemon-session-stop.js'
import { createHostResume } from '../../src/providers/host-resume-core.js'

const SID = '11111111-2222-4333-8444-555555555555'
const STOP = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'
const LATER_STOP = 'bbbbbbbb-bbbb-4ccc-8ddd-eeeeeeeeeeee'
const BOOT = 'boot-1'
/** Above any real pid limit: nothing real answers to them. */
const OLD_PID = 2 ** 22 + 101
const NEW_PID = 2 ** 22 + 202
/** The clock the fence is recorded by. */
const NOW = Date.parse('2026-12-01T10:00:00.000Z')

interface Session { pid: number; state: string; startTime: string | null; bootId?: string; spawnTs?: number; args: string[]; jsonlPath: string; pgidPath: string }

async function host(dir: string, service: boolean) {
  const store = new CronSupervisionStore(path.join(dir, 'supervision'))
  await store.load()
  const gate = new DaemonSessionGate()
  let now = NOW
  const hostResume = createHostResume({ fs: nodeFs, path, dir: path.join(dir, 'resume-records'), now: () => now, log: () => {}, modeCli: {}, live: () => true })
  const controller = new CronSupervisionController({ store, gate, observe: async () => ({ process: 'unknown', cron: 'unknown' }), ensureRunning: async () => null, changed: () => {}, clock: () => now })
  const sessions = new Map<string, Session>()
  /** Live processes, and those that outlive every signal. */
  const alive = new Set<number>()
  const stubborn = new Set<number>()
  const signals: Array<[number, string]> = []
  const versions = new Map<string, number>()
  const answers: Array<Record<string, unknown>> = []
  const cron = {
    get: (sid: string) => store.get(sid),
    disable: (sid: string, id?: string) => controller.disable(sid, id),
  }
  vi.spyOn(process, 'kill').mockImplementation(((pid: number, sig?: string | number) => {
    if (sig !== 0) throw new Error(`no real signal here (${String(sig)} to ${pid})`)
    if (!alive.has(pid)) throw Object.assign(new Error('gone'), { code: 'ESRCH' })
    return true
  }) as typeof process.kill)
  const stop = createDaemonSessionStop({
    SERVICE_MODE: false, sessions, cronRuntime: () => (service ? cron : null), hostResume, daemonBootId: () => BOOT, sessionStartGate: gate, sessionStopVersions: versions,
    acp: { heldBy: () => null }, servedStopRefusal: () => null,
    isProcessGroupAlive: (pid: number) => alive.has(pid),
    killProcessGroup: (pid: number, sig: string) => { signals.push([pid, sig]); if (!stubborn.has(pid)) alive.delete(pid) },
    readStartTimeAsync: async (pid: number) => [...sessions.values()].find((s) => s.pid === pid)?.startTime ?? null,
    reapSession: (sid: string) => { const s = sessions.get(sid); if (s) s.state = 'dead' },
    persistRegistry: () => {}, persistRegistryDurable: async () => {}, cancelTurnRetry: () => {}, wsId: () => 1,
    setTimeout: (fn: () => void) => setImmediate(fn), logMsg: () => {},
    sendOk: (_ws: unknown, _id: unknown, data: Record<string, unknown>) => { answers.push({ ok: true, ...data }) },
    sendError: (_ws: unknown, _id: unknown, error: string) => { answers.push({ ok: false, error }) },
  } as never)
  return {
    store, hostResume, sessions, alive, stubborn, signals, versions, gate,
    disable: cron.disable,
    at: (ms: number) => { now = ms },
    /** A CLI of the session runs as `pid` now, in place of the one before. */
    runs: (pid: number, over: Partial<Session> = {}) => {
      alive.add(pid)
      // Every start writes the session's record anew.
      hostResume.remember(SID, { args: ['claude'], cwd: '/w' })
      sessions.set(SID, { pid, state: 'running', startTime: String(pid), bootId: BOOT, args: [], jsonlPath: '/none', pgidPath: '/none', ...over })
    },
    stop: async (id: string | undefined, more: Record<string, unknown> = {}) => {
      await stop.cmdStop({} as never, 1, { sid: SID, reason: 'user', ...(id ? { stopRequestId: id } : {}), ...more })
      return answers.at(-1)!
    },
  }
}

describe.each([['a service', true], ['no service', false]] as const)('a stop asked again of the host that carried it out (%s)', (_name, service) => {
  let dir: string
  let h: Awaited<ReturnType<typeof host>>
  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'walnut-stop-once-'))
    h = await host(dir, service)
    h.hostResume.remember(SID, { args: ['claude'], cwd: '/w' })
  })
  afterEach(async () => { vi.restoreAllMocks(); await fs.rm(dir, { recursive: true, force: true }) })

  it('leaves what was started since, and changes nothing about it', async () => {
    h.runs(OLD_PID)
    expect(await h.stop(STOP)).toMatchObject({ ok: true, stopped: true })
    expect(h.alive.has(OLD_PID)).toBe(false)
    h.runs(NEW_PID)
    h.at(NOW + 60_000)
    const [fence, mark, version] = [h.store.get(SID), h.hostResume.stopOf(SID), h.versions.get(SID)]
    h.signals.length = 0
    expect(await h.stop(STOP)).toEqual({ ok: true, stopped: true, noop: true, reason: 'stop_already_done', running: true, pid: NEW_PID })
    expect(h.signals).toEqual([])
    expect(h.sessions.get(SID)!.state).toBe('running')
    expect(h.store.get(SID)).toEqual(fence)
    expect(h.hostResume.stopOf(SID)).toEqual(mark)
    expect(h.versions.get(SID)).toBe(version)
  })

  it('knows its own by identity after the host\'s Walnut server restarted, whatever the clocks say', async () => {
    h.runs(OLD_PID)
    await h.stop(STOP)
    vi.restoreAllMocks()
    h = await host(dir, service)
    // Adopted: no spawn time of this daemon's, and a start nothing can read as a date.
    h.runs(NEW_PID, { startTime: 'unreadable' })
    expect(await h.stop(STOP)).toMatchObject({ noop: true, running: true, pid: NEW_PID })
    expect(h.signals).toEqual([])
  })

  it('found nothing when it was asked: whatever runs now is newer', async () => {
    await h.stop(STOP)
    h.runs(NEW_PID, { spawnTs: NOW - 60_000 })
    expect(await h.stop(STOP)).toMatchObject({ noop: true, running: true, pid: NEW_PID })
    expect(h.signals).toEqual([])
  })

  it('ends the process that was there before it, when its first try did not', async () => {
    h.runs(OLD_PID)
    h.stubborn.add(OLD_PID)
    expect(await h.stop(STOP)).toMatchObject({ ok: false })
    h.stubborn.clear()
    h.signals.length = 0
    expect(await h.stop(STOP)).toEqual({ ok: true, stopped: true })
    expect(h.signals).toEqual([[OLD_PID, 'SIGINT']])
  })

  it('a start queued before it lands first and counts; with nothing at work the one behind it is not superseded', async () => {
    h.runs(OLD_PID)
    await h.stop(STOP)
    const version = h.versions.get(SID)
    expect(await h.stop(STOP)).toEqual({ ok: true, stopped: true, noop: true, reason: 'stop_already_done', running: false })
    expect(h.versions.get(SID)).toBe(version)
    const starting = h.gate.run(SID, async () => { h.runs(NEW_PID) })
    const again = h.stop(STOP)
    await starting
    expect(await again).toMatchObject({ running: true, pid: NEW_PID })
    expect(h.alive.has(NEW_PID)).toBe(true)
  })

  it('a stop of another id, or of none, asked after the new work ends it', async () => {
    h.runs(OLD_PID)
    await h.stop(STOP)
    h.runs(NEW_PID)
    expect(await h.stop(LATER_STOP)).toEqual({ ok: true, stopped: true })
    expect(h.hostResume.stopOf(SID)).toMatchObject({ id: LATER_STOP, found: { pid: NEW_PID } })
    h.runs(OLD_PID)
    expect(await h.stop(undefined)).toEqual({ ok: true, stopped: true })
    expect(h.alive.size).toBe(0)
  })
})

describe('whether a process was started after a stop', () => {
  const since = (stop: StopDone, startedAt: number | null, exact = true) => startedAfterStop(stop, { pid: NEW_PID, startTime: '900', bootId: BOOT, startedAt, exact })

  it('goes by time where the stop kept no finding (an older build carried it out)', () => {
    expect(since({ at: NOW }, NOW + 1)).toBe(true)
    expect(since({ at: NOW }, NOW - 1)).toBe(false)
    // What the OS says is only right to a second or two: a process it cannot place is left running.
    expect(since({ at: NOW }, NOW - 1_000, false)).toBe(true)
    expect(since({ at: NOW }, NOW - 10_000, false)).toBe(false)
  })

  it('leaves a process whose start, or whose stop, cannot be told', () => {
    expect(since({ at: NOW }, null)).toBe(true)
    expect(since({ at: undefined }, NOW - 60_000)).toBe(true)
  })

  it('tells a pid given again from the process it stopped', () => {
    const found = (startTime: string | null): StopDone => ({ at: NOW, found: { pid: NEW_PID, startTime, bootId: BOOT } })
    expect(since(found('900'), NOW + 1)).toBe(false)
    expect(since(found('100'), NOW - 1)).toBe(true)
    // Its start was not read then: by time.
    expect(since(found(null), NOW + 1)).toBe(true)
    expect(since(found(null), NOW - 1)).toBe(false)
  })
})

describe('a stop an older build of a service carried out', () => {
  it('is known by the fence it left, with no mark in the record', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'walnut-stop-once-'))
    try {
      const h = await host(dir, true)
      h.hostResume.remember(SID, { args: ['claude'], cwd: '/w' })
      await h.disable(SID, STOP)
      h.runs(NEW_PID, { spawnTs: NOW + 5_000 })
      expect(await h.stop(STOP)).toMatchObject({ noop: true, running: true, pid: NEW_PID })
      h.runs(OLD_PID, { spawnTs: NOW - 5_000 })
      expect(await h.stop(STOP)).toEqual({ ok: true, stopped: true })
      expect(h.signals).toEqual([[OLD_PID, 'SIGINT']])
    } finally { vi.restoreAllMocks(); await fs.rm(dir, { recursive: true, force: true }) }
  })
})
