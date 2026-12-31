/**
 * A stop, by its id, ends what ran when it was asked, once, on the host that carries it out
 * (daemon-session-stop.ts cmdStop). A server that was away asks again for the stop its companion made
 * meanwhile: the process started since is somebody's newer work, and nothing about it changes. The
 * process that was there before the stop (a first try that failed) is still ended.
 *
 * The real stop command over the real fence store, controller and gate; only the processes are made up.
 */
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CronSupervisionController, DaemonSessionGate } from '../../src/providers/daemon-cron-controller.js'
import { CronSupervisionStore } from '../../src/providers/daemon-cron-store.js'
import { startedAfterStop, type CronSupervisionRecord } from '../../src/providers/daemon-cron-supervision.js'
import { createDaemonSessionStop } from '../../src/providers/daemon-session-stop.js'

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

async function host(dir: string) {
  const store = new CronSupervisionStore(path.join(dir, 'supervision'))
  await store.load()
  const gate = new DaemonSessionGate()
  let now = NOW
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
    noteStopFound: controller.noteStopFound.bind(controller),
  }
  vi.spyOn(process, 'kill').mockImplementation(((pid: number, sig?: string | number) => {
    if (sig !== 0) throw new Error(`no real signal here (${String(sig)} to ${pid})`)
    if (!alive.has(pid)) throw Object.assign(new Error('gone'), { code: 'ESRCH' })
    return true
  }) as typeof process.kill)
  const stop = createDaemonSessionStop({
    SERVICE_MODE: false, sessions, cronRuntime: () => cron, daemonBootId: () => BOOT, sessionStartGate: gate, sessionStopVersions: versions,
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
    store, sessions, alive, stubborn, signals, versions, gate,
    at: (ms: number) => { now = ms },
    /** A CLI of the session runs as `pid` now, in place of the one before. */
    runs: (pid: number, over: Partial<Session> = {}) => {
      alive.add(pid)
      sessions.set(SID, { pid, state: 'running', startTime: String(pid), bootId: BOOT, args: [], jsonlPath: '/none', pgidPath: '/none', ...over })
    },
    stop: async (id: string | undefined, more: Record<string, unknown> = {}) => {
      await stop.cmdStop({} as never, 1, { sid: SID, reason: 'user', ...(id ? { stopRequestId: id } : {}), ...more })
      return answers.at(-1)!
    },
  }
}

describe('a stop asked again of the host that carried it out', () => {
  let dir: string
  let h: Awaited<ReturnType<typeof host>>
  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'walnut-stop-once-'))
    h = await host(dir)
  })
  afterEach(async () => { vi.restoreAllMocks(); await fs.rm(dir, { recursive: true, force: true }) })

  it('leaves what was started since, and changes nothing about it', async () => {
    h.runs(OLD_PID)
    expect(await h.stop(STOP)).toMatchObject({ ok: true, stopped: true })
    expect(h.alive.has(OLD_PID)).toBe(false)
    h.runs(NEW_PID)
    h.at(NOW + 60_000)
    const [fence, version] = [h.store.get(SID), h.versions.get(SID)]
    h.signals.length = 0
    expect(await h.stop(STOP)).toEqual({ ok: true, stopped: true, noop: true, reason: 'stop_already_done', running: true, pid: NEW_PID })
    expect(h.signals).toEqual([])
    expect(h.sessions.get(SID)!.state).toBe('running')
    expect(h.store.get(SID)).toEqual(fence)
    expect(h.versions.get(SID)).toBe(version)
  })

  it('knows its own by identity after the host\'s Walnut server restarted, whatever the clocks say', async () => {
    h.runs(OLD_PID)
    await h.stop(STOP)
    vi.restoreAllMocks()
    h = await host(dir)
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
    expect(h.store.get(SID)).toMatchObject({ stopRequestId: LATER_STOP, stopFound: { stop: LATER_STOP, process: { pid: NEW_PID } } })
    h.runs(OLD_PID)
    expect(await h.stop(undefined)).toEqual({ ok: true, stopped: true })
    expect(h.alive.size).toBe(0)
  })
})

describe('a stop whose finding was not kept (recorded by an older build)', () => {
  const fence = (over: Partial<CronSupervisionRecord> = {}): CronSupervisionRecord => ({
    sid: SID, generation: 2, stopRequestId: STOP, stopRecordedAt: NOW, enabled: false, state: 'disabled', launch: null, process: null,
    attempts: [], retryAt: null, reason: 'user-disabled', updatedAt: NOW, ...over,
  })
  const since = (record: CronSupervisionRecord, startedAt: number | null, exact = true) => startedAfterStop(record, { pid: NEW_PID, startTime: '900', bootId: BOOT, startedAt, exact })

  it('is judged by when the process started, on this host\'s clock', () => {
    expect(since(fence(), NOW + 1)).toBe(true)
    expect(since(fence(), NOW - 1)).toBe(false)
    // What the OS says is only right to a second or two: a process it cannot place is left running.
    expect(since(fence(), NOW - 1_000, false)).toBe(true)
    expect(since(fence(), NOW - 10_000, false)).toBe(false)
  })

  it('leaves a process whose start, or whose stop, cannot be told', () => {
    expect(since(fence(), null)).toBe(true)
    expect(since(fence({ stopRecordedAt: undefined }), NOW - 60_000)).toBe(true)
  })

  it('never reads what another stop found as its own', () => {
    const stale = fence({ stopFound: { stop: LATER_STOP, process: { pid: NEW_PID, startTime: '900' } } })
    expect(since(stale, NOW + 1)).toBe(true)
    expect(since(fence({ stopFound: { stop: LATER_STOP, process: null } }), NOW - 1)).toBe(false)
  })

  it('tells a pid given again from the process it stopped', () => {
    const found = (startTime: string | null) => fence({ stopFound: { stop: STOP, process: { pid: NEW_PID, startTime, bootId: BOOT } } })
    expect(since(found('900'), NOW + 1)).toBe(false)
    expect(since(found('100'), NOW - 1)).toBe(true)
    // Its start was not read then: by time.
    expect(since(found(null), NOW + 1)).toBe(true)
    expect(since(found(null), NOW - 1)).toBe(false)
  })
})
