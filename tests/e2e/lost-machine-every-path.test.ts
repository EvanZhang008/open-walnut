/**
 * E2E: a machine is lost while a task works, and comes back. Whichever way Walnut hears of it, and whether its own
 * server restarts before or after the machine is back, the task never reads as waiting on its owner, and the
 * session goes on once.
 *
 * 2026-12-31, two drills on real machines, after three separate fixes of single paths: one task stood in Needs you
 * for good (its earlier resumes had all worked, and had used up the budget for failed ones, so the next loss was
 * refused without a word), one read Needs you for half a minute (its pod's own recovery had it, and no record said
 * so). Both are one gap: the gate every hand-back passes (phase.ts) holds only what the session's record says is
 * being brought back. So each owner of a loss writes `restartLoss`, and this runs every edge against each of them.
 *
 * Real: the server and its restart, the boot reconciler, the snapshot apply, restart recovery, the pods' recovery
 * of sessions, the health monitor's phase check, applySessionPhase, the stores. Faked: what the hosts answer, and
 * the start of a CLI.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'
import { endKeptWork } from '../helpers/end-kept-work.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-lost-machine'))
vi.mock('../../src/utils/session-liveness.js', () => ({ isSessionProcessAlive: async () => true }))
vi.mock('../../src/providers/daemon-connection.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../src/providers/daemon-connection.js')>(),
  getPooledSnapshotConnection: () => null,
}))
vi.mock('../../src/core/sessions/session-lifecycle.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../src/core/sessions/session-lifecycle.js')>(),
  restartSession: async (sid: string) => { await started(sid) },
}))

import { WALNUT_HOME, SESSIONS_FILE, TASKS_FILE } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import * as autoRecover from '../../src/core/session-auto-recover.js'
import * as podSessions from '../../src/core/pods/sessions-back.js'
import { getTask } from '../../src/core/task-manager.js'
import { getSessionByClaudeId, listSessions, updateSessionRecord } from '../../src/core/session-tracker.js'
import { applySnapshot } from '../../src/core/session-snapshot-apply.js'
import { applySessionPhase, handBackTaskOnSessionEnd } from '../../src/core/phase.js'
import { getQueue, markProcessing, removeProcessed } from '../../src/core/session-message-queue.js'
import { bus, EventNames } from '../../src/core/event-bus.js'
import type { SessionSnapshot } from '../../src/providers/daemon-fold.js'
import type { Task } from '../../src/core/types.js'

const MIN = 60_000
const ago = (ms: number) => new Date(Date.now() - ms).toISOString()
const taskOf = (sid: string) => `task-${sid}`
const POD = 'pod-kiln'
const S = {
  worked: 'lm-worked',         // resumed three times today, each time with work done since: lost a fourth time
  workedBoot: 'lm-worked-boot', // the same, and Walnut restarts before its machine is back
  queued: 'lm-queued',         // its resume waits in the queue as Walnut restarts
  sent: 'lm-sent',             // its resume is out and its CLI not up yet as Walnut restarts
  podCopy: 'lm-pod-copy',      // its pod is made again from a copy
  podSnap: 'lm-pod-snap',      // its pod goes back to its snapshot, and links before its sessions are told
  podGone: 'lm-pod-gone',      // nothing of its pod was kept
  loop: 'lm-loop',             // three resumes in a row that got nowhere
  done: 'lm-done',             // its turn had finished
  stopped: 'lm-stopped',       // its owner stopped it
} as const
const HELD: string[] = [S.worked, S.workedBoot, S.queued, S.podCopy, S.podSnap]
const PODS: string[] = [S.podCopy, S.podSnap, S.podGone]
const resumes = (lastAt: string) => ({ autoRecover: { attempts: 3, lastAt } })

const sends: string[] = []
const alive = new Set<string>()
/** Every phase each task was in, in order. */
const seen = new Map<string, string[]>()
const envBackup: Record<string, string | undefined> = {}
function setEnv(key: string, value: string): void {
  if (!(key in envBackup)) envBackup[key] = process.env[key]
  process.env[key] = value
}
let v = 10_000
function snapshot(sid: string): SessionSnapshot {
  const up = alive.has(sid)
  return {
    v: up ? ++v : 4096, cliState: up ? 'running' : 'dead', turnActive: up || sid !== S.done, pendingPermission: null, gatingBgCount: 0, detachedBgCount: 0,
    teamActive: false, cronActive: false, wakeupAt: null, lastResult: sid === S.done ? { isError: false, endOffset: 4000 } : null,
    pid: up ? 4242 : null, exitCode: null, streamEpoch: `epoch-${sid}`,
  } as SessionSnapshot
}
/** Its CLI is up again. */
async function started(sid: string): Promise<void> {
  sends.push(sid)
  alive.add(sid)
  // It takes what waits for it, as a real CLI does.
  await markProcessing(sid)
  await removeProcessed(sid, (await getQueue(sid)).map((m) => m.id))
  await updateSessionRecord(sid, { process_status: 'running' })
}
const phaseOf = async (sid: string) => (await getTask(taskOf(sid))).phase
const lossOf = async (sid: string) => (await getSessionByClaudeId(sid))?.restartLoss

/** Every way a dead session's task is handed back: the reports of its end, then the looks at its record. */
async function everyEdge(sids: readonly string[]): Promise<void> {
  for (const sid of sids) {
    await applySessionPhase(taskOf(sid), 'session:error', 'test:session-error', { sessionId: sid })
    await applySessionPhase(taskOf(sid), 'session:result', 'test:process-death', { sessionId: sid, processAlive: false })
  }
  await everyLook(sids)
}
async function everyLook(sids: readonly string[]): Promise<void> {
  for (const sid of sids) await handBackTaskOnSessionEnd(taskOf(sid), sid, 'test:session-end')
  const { SessionHealthMonitor } = await import('../../src/core/session-health-monitor.js')
  const old = '2026-01-01T00:00:00Z'
  const tasks = new Map((await Promise.all(sids.map((sid) => getTask(taskOf(sid))))).map((t) => [t.id, { ...t, updated_at: old, phase_changed_at: old, last_session_update: old } as Task]))
  await (new SessionHealthMonitor() as unknown as {
    reconcileTaskPhases(s: unknown[], m: Map<string, Task>, a: () => Promise<boolean>): Promise<void>
  }).reconcileTaskPhases((await listSessions()).filter((s) => sids.includes(s.claudeSessionId)), tasks, async () => false)
}

function watchPhases(): void {
  bus.subscribe('lost-machine-phases', (e) => {
    const t = (e.data as { task?: { id?: string; phase?: string } }).task
    if (t?.id && t.phase) seen.set(t.id, [...(seen.get(t.id) ?? []), t.phase])
  }, { global: true, interest: [EventNames.TASK_UPDATED] })
}
async function restartWalnut(): Promise<void> {
  bus.unsubscribe('lost-machine-phases')
  await stopServer()
  await startServer({ port: 0, dev: true })
  watchPhases()
}

beforeAll(async () => {
  await endKeptWork()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.mkdir(path.dirname(TASKS_FILE), { recursive: true })
  await fs.mkdir(path.dirname(SESSIONS_FILE), { recursive: true })
  const at = '2026-01-01T00:00:00Z'
  await fs.writeFile(TASKS_FILE, JSON.stringify({ version: 1, tasks: Object.values(S).map((sid) => ({
    id: taskOf(sid), title: `Task ${sid}`, status: 'in_progress', phase: 'IN_PROGRESS', priority: 'none', project: 'Drill',
    session_ids: [sid], active_session_ids: [sid], created_at: at, updated_at: at, phase_changed_at: at, description: '', summary: '', note: '', subtasks: [],
    ...(sid === S.podCopy ? { pod: { backend: 'one', name: POD, state: 'waking', at, back: { at: ago(MIN), to: 'copy', working: [S.podCopy, S.podSnap] } } } : {}),
  })) }))
  await fs.writeFile(SESSIONS_FILE, JSON.stringify({ version: 2, sessions: Object.values(S).map((sid) => ({
    claudeSessionId: sid, taskId: taskOf(sid), project: 'Drill', type: 'interactive', provider: 'cli', engine: 'claude',
    process_status: 'running', mode: 'bypass', cwd: '/home/dev/pier', host: PODS.includes(sid) ? POD : 'larch', pid: 4242,
    startedAt: ago(300 * MIN), lastActiveAt: ago(8 * MIN), last_status_change: ago(8 * MIN), messageCount: 4,
    ...(sid === S.worked || sid === S.workedBoot ? resumes(ago(30 * MIN)) : sid === S.loop ? resumes(ago(2 * MIN)) : {}),
    ...(sid === S.stopped ? { personStop: { id: 'p1', at: ago(MIN), by: 'person', how: 'turn' } } : {}),
  })) }))
  // Long enough for every edge to come before any resume.
  setEnv('WALNUT_AUTO_RECOVER_DELAY_MS', '8000')
  setEnv('WALNUT_AUTO_RECOVER_STAGGER_MS', '0')
  setEnv('WALNUT_AUTO_RECOVER_CONCURRENCY', '4')
  setEnv('WALNUT_AUTO_RECOVER_SETTLE_MS', '5000')
  setEnv('WALNUT_AUTO_RECOVER_MAX_LOAD', '1000')
  const start = autoRecover.startSessionAutoRecover
  vi.spyOn(autoRecover, 'startSessionAutoRecover').mockImplementation((config) => start(config, {
    recoveryOwner: async (rec) => (rec.host === POD ? 'unknown' : 'server'),
    fetchSnapshot: async (rec) => snapshot(rec.claudeSessionId),
    cwdExists: async () => true,
    taskDir: async () => null,
    send: async (sid) => { await started(sid) },
  }))
  await startServer({ port: 0, dev: true })
  watchPhases()
}, 180_000)

afterAll(async () => {
  try { await stopServer() } catch { /* already down */ }
  vi.restoreAllMocks()
  for (const [k, val] of Object.entries(envBackup)) {
    if (val === undefined) delete process.env[k]
    else process.env[k] = val
  }
  await endKeptWork()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
}, 60_000)

describe('a machine lost while its task works', () => {
  it('its task is never handed back while it is on its way, over every edge and a restart of Walnut', async () => {
    // The pods' recovery knows first: one pod is made again, one goes back to its snapshot (its record still reads running).
    await podSessions.endedWithPod(taskOf(S.podCopy), [S.podCopy])
    await podSessions.endedWithPod(taskOf(S.podGone), [S.podGone])
    await podSessions.carriedByPod?.([S.podSnap])
    // The other hosts are back, and say each CLI is gone; so does the pod at its snapshot.
    for (const sid of [S.worked, S.queued, S.podSnap, S.loop, S.done, S.stopped]) await applySnapshot(sid, snapshot(sid), 'reconnect-pull')
    await everyEdge([S.worked, S.queued, S.podCopy, S.podSnap])
    for (const sid of HELD) expect(await phaseOf(sid), sid).toBe('IN_PROGRESS')

    // Walnut restarts: one machine is not back yet, the others wait for their resume.
    await vi.waitFor(async () => expect((await lossOf(S.queued))?.state).toBe('queued'), { timeout: 5_000 })
    expect(sends).toEqual([])
    const now = new Date().toISOString()
    await updateSessionRecord(S.sent, {
      process_status: 'error', status_reason: 'host_unreachable',
      restartLoss: { at: now, cause: 'host_restart', lost: ['turn'], verdict: 'resume', state: 'sent', sentAt: now, told: true, reason: 'lost: turn' },
    })
    await restartWalnut()
    await everyLook([S.sent])
    expect(await phaseOf(S.sent)).toBe('IN_PROGRESS')
    alive.add(S.sent)
    await updateSessionRecord(S.sent, { process_status: 'running' })
    await applySnapshot(S.workedBoot, snapshot(S.workedBoot), 'reconnect-pull')
    await everyEdge(HELD)
    for (const sid of HELD) expect(await phaseOf(sid), sid).toBe('IN_PROGRESS')
  }, 90_000)

  it('each goes on by itself, and once', async () => {
    await podSessions.bringSessionsBack(POD, { at: ago(MIN), text: 'This machine was lost.', working: [S.podCopy, S.podSnap] })
    await vi.waitFor(() => expect([...new Set(sends)].sort()).toEqual(expect.arrayContaining([...HELD].sort())), { timeout: 40_000 })
    // Nothing of a second owner comes after it.
    await new Promise((r) => setTimeout(r, 3_000))
    await restartWalnut()
    await new Promise((r) => setTimeout(r, 10_000))
    for (const sid of HELD) {
      expect(sends.filter((s) => s === sid), sid).toEqual([sid])
      expect(await phaseOf(sid), sid).toBe('IN_PROGRESS')
      expect(seen.get(taskOf(sid)) ?? [], sid).not.toContain('NEED_ACTION')
      // 'sent' where Walnut stopped before it saw it back.
      expect((await lossOf(sid))?.state, sid).toMatch(/^(sent|resumed)$/)
    }
    // Its resume was out already: no second one, and never its owner's.
    expect(sends).not.toContain(S.sent)
    expect(seen.get(taskOf(S.sent)) ?? []).not.toContain('NEED_ACTION')
  }, 120_000)

  it('what finished, what its owner stopped, what nothing was kept of and what never gets anywhere goes to its owner', async () => {
    expect(await phaseOf(S.done)).toBe('NEED_ACTION')
    await podSessions.endedWithPod(taskOf(S.podGone), [S.podGone], 'Nothing of it was kept.')
    await vi.waitFor(async () => { for (const sid of [S.loop, S.podGone]) expect(await phaseOf(sid), sid).toBe('NEED_ACTION') }, { timeout: 40_000 })
    expect(await lossOf(S.loop)).toMatchObject({ state: 'gave_up', reason: expect.stringContaining('before it got anywhere') })
    for (const sid of [S.done, S.loop, S.stopped]) expect(sends, sid).not.toContain(sid)
  }, 60_000)
})
