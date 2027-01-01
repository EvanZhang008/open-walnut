/**
 * The host's real stop command (daemon-session-stop.ts cmdStop) over the real resume record, supervision
 * store and gate; only the processes are made up. For the host's own tests and for those that put a
 * server's stop (core/sessions/session-stop.ts) on top of it.
 */
import nodeFs from 'node:fs'
import path from 'node:path'
import { vi } from 'vitest'
import { CronSupervisionController, DaemonSessionGate } from '../../src/providers/daemon-cron-controller.js'
import { CronSupervisionStore } from '../../src/providers/daemon-cron-store.js'
import { createDaemonSessionStop } from '../../src/providers/daemon-session-stop.js'
import { createHostResume } from '../../src/providers/host-resume-core.js'

export const SID = '11111111-2222-4333-8444-555555555555'
export const BOOT = 'boot-1'
/** Above any real pid limit: nothing real answers to them. */
export const OLD_PID = 2 ** 22 + 101
export const NEW_PID = 2 ** 22 + 202
/** The clock the fence is recorded by. */
export const NOW = Date.parse('2026-12-01T10:00:00.000Z')

interface Session { pid: number; state: string; startTime: string | null; bootId?: string; spawnTs?: number; args: string[]; jsonlPath: string; pgidPath: string }

export async function stopHost(dir: string, service: boolean) {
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
  /** What the OS says of a process (unread: undefined is the session's own start), and a worker the registry does not hold. */
  const os_: { start?: string | null; line: string | null; outside: boolean } = { line: null, outside: false }
  const disables: Array<string | undefined> = []
  const cron = {
    get: (sid: string) => store.get(sid),
    disable: (sid: string, id?: string) => { disables.push(id); return controller.disable(sid, id) },
  }
  vi.spyOn(process, 'kill').mockImplementation(((pid: number, sig?: string | number) => {
    if (sig !== 0) throw new Error(`no real signal here (${String(sig)} to ${pid})`)
    if (!alive.has(pid)) throw Object.assign(new Error('gone'), { code: 'ESRCH' })
    return true
  }) as typeof process.kill)
  const stop = createDaemonSessionStop({
    SERVICE_MODE: false, sessions, cronRuntime: () => (service ? cron : null), hostResume, daemonBootId: () => BOOT, sessionStartGate: gate, sessionStopVersions: versions,
    acp: { heldBy: () => (os_.outside ? { pid: null } : null) }, engines: { engineOf: () => null }, servedStopRefusal: () => null,
    isProcessGroupAlive: (pid: number) => alive.has(pid),
    killProcessGroup: (pid: number, sig: string) => { signals.push([pid, sig]); if (!stubborn.has(pid)) alive.delete(pid) },
    commandLineOf: async () => os_.line, cliArgvFiles: { spawnedForms: (a: string[]) => ({ forms: [a.slice(1)], files: [] }) },
    readStartTimeAsync: async (pid: number) => os_.start !== undefined ? os_.start : [...sessions.values()].find((s) => s.pid === pid)?.startTime ?? null,
    reapSession: (sid: string) => { const s = sessions.get(sid); if (s) s.state = 'dead' },
    persistRegistry: () => {}, persistRegistryDurable: async () => {}, cancelTurnRetry: () => {}, wsId: () => 1,
    setTimeout: (fn: () => void) => setImmediate(fn), logMsg: () => {},
    sendOk: (_ws: unknown, _id: unknown, data: Record<string, unknown>) => { answers.push({ ok: true, ...data }) },
    sendError: (_ws: unknown, _id: unknown, error: string) => { answers.push({ ok: false, error }) },
  } as never)
  return {
    store, hostResume, sessions, alive, stubborn, signals, versions, gate, os: os_, disables,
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
