import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-handback'))
// The task's triggers, as task-wait-until.ts reads them from the routines store.
const watching = vi.hoisted(() => ({ triggers: [] as Array<{ state: string; fires?: number }> }))
vi.mock('../../src/core/task-wait-until.js', async (orig) => ({
  ...(await orig<typeof import('../../src/core/task-wait-until.js')>()),
  triggersWatching: async () => watching.triggers,
}))

import { reconcileSessions } from '../../src/core/session-reconciler.js'
import { handBackTaskOnSessionEnd, sessionResultPhase } from '../../src/core/phase.js'
import {
  createSessionRecord,
  updateSessionRecord,
  getSessionByClaudeId,
  _resetSessionTrackerForTesting,
} from '../../src/core/session-tracker.js'
import { addTask, getTask, updateTask } from '../../src/core/task-manager.js'
import * as taskManager from '../../src/core/task-manager.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { startSessionAutoRecover, recoverAfterBoot, resolveAutoRecoverConfig } from '../../src/core/session-auto-recover.js'
import { RESUME_MESSAGE } from '../../src/core/sessions/restart-loss.js'
import { closeDb } from '../../src/core/session-db.js'
import { WALNUT_HOME, TASKS_FILE } from '../../src/constants.js'
import { log } from '../../src/logging/index.js'

const HANDBACK_PHASE = sessionResultPhase('IN_PROGRESS')!

beforeEach(async () => {
  watching.triggers = []
  closeDb()
  _resetSessionTrackerForTesting()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  await fsp.mkdir(path.dirname(TASKS_FILE), { recursive: true })
})

afterEach(async () => {
  vi.restoreAllMocks()
  closeDb()
  _resetSessionTrackerForTesting()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }).catch(() => {})
})

async function seedTask(title: string): Promise<string> {
  const { task } = await addTask({ title })
  return task.id
}

describe('handBackTaskOnSessionEnd', () => {
  it('flips a TODO task to NEED_ACTION (the incident shape: session Stopped, row grey)', async () => {
    const taskId = await seedTask('dead session, grey row')
    await createSessionRecord('sid-todo', taskId, 'proj')
    await updateSessionRecord('sid-todo', { process_status: 'stopped' })

    expect((await getTask(taskId)).phase).toBe('TODO')
    const changed = await handBackTaskOnSessionEnd(taskId, 'sid-todo', 'test')
    expect(changed).toBe(true)
    expect((await getTask(taskId)).phase).toBe(HANDBACK_PHASE)
  })

  it('flips an IN_PROGRESS task too (the pre-existing phase-debt shape)', async () => {
    const taskId = await seedTask('left behind at in-progress')
    await updateTask(taskId, { phase: 'IN_PROGRESS' })
    await createSessionRecord('sid-inp', taskId, 'proj')
    await updateSessionRecord('sid-inp', { process_status: 'idle' })

    expect(await handBackTaskOnSessionEnd(taskId, 'sid-inp', 'test')).toBe(true)
    expect((await getTask(taskId)).phase).toBe(HANDBACK_PHASE)
  })

  it('a clean turn end logs as routine; only a real end (death, reap, missed result) warns', async () => {
    // 2026-11-16: a daemon's snapshot of a settled turn usually lands before the server's own
    // result handler, so most turn ends came through here as an "out-of-band" warn and tripped
    // the log-spike alarm. A clean turn end is info; anything else stays a warn.
    const warns: string[] = []
    const infos: string[] = []
    vi.spyOn(log.session, 'warn').mockImplementation((msg: string) => { warns.push(msg) })
    vi.spyOn(log.session, 'info').mockImplementation((msg: string) => { infos.push(msg) })
    const clean = await seedTask('turn ended cleanly')
    await updateTask(clean, { phase: 'IN_PROGRESS' })
    await createSessionRecord('sid-clean', clean, 'proj')
    await updateSessionRecord('sid-clean', { process_status: 'idle' })
    expect(await handBackTaskOnSessionEnd(clean, 'sid-clean', 'snapshot-apply:daemon-push', { turnEnd: true })).toBe(true)
    expect(infos).toContain('task handed back at its turn end')
    expect(warns.filter((m) => /out-of-band/.test(m))).toEqual([])

    const died = await seedTask('process died')
    await updateTask(died, { phase: 'IN_PROGRESS' })
    await createSessionRecord('sid-died', died, 'proj')
    await updateSessionRecord('sid-died', { process_status: 'stopped' })
    expect(await handBackTaskOnSessionEnd(died, 'sid-died', 'snapshot-apply:daemon-push')).toBe(true)
    expect(warns).toContain('task handed back after out-of-band session end')
  })

  describe('the end of a quiet turn read again after its mark is gone', () => {
    // 2026-12-23: held notes went to an idle task in a quiet turn, and the 30 s snapshot pull moved it to
    // Needs you 75 s later.
    const ago = (ms: number) => new Date(Date.now() - ms).toISOString()
    const MINUTE = 60_000
    /** A session whose history is `before` (newest first), then a held-notes quiet turn that ended now. */
    async function quietTurnOn(sid: string, phaseAt: string, before: Array<{ process_status: string; timestamp: string }>): Promise<string> {
      const { beginQuietTurn, noteQuietTurnDelivery, noteQuietTurnSettled, endQuietTurn, isQuietTurn } = await import('../../src/core/sessions/quiet-turn.js')
      const t = await seedTask(sid)
      await updateTask(t, { phase: 'IN_PROGRESS' })
      await taskManager.updateTaskRaw(t, { phase_changed_at: phaseAt } as never)
      await createSessionRecord(sid, t, 'proj')
      beginQuietTurn(sid, 'held-notes', 'held-notes', Date.now(), 'row-q')
      noteQuietTurnDelivery(sid, ['row-q'])
      noteQuietTurnSettled(sid)
      await updateSessionRecord(sid, { process_status: 'idle', last_status_change: ago(0) })
      await updateSessionRecord(sid, { status_history: [{ process_status: 'idle', timestamp: ago(0) }, { process_status: 'running', timestamp: ago(20) }, ...before] } as never)
      endQuietTurn(sid, 'settled')
      expect(isQuietTurn(sid)).toBe(false)
      return t
    }
    const back = (t: string, sid: string) => handBackTaskOnSessionEnd(t, sid, 'snapshot-apply:pull-30s', { turnEnd: true })
    afterEach(async () => { (await import('../../src/core/sessions/quiet-turn.js')).resetQuietTurnsForTest() })

    it('moves no task that went on In Progress after its last work turn; a later work turn hands it back', async () => {
      const t = await quietTurnOn('sid-quiet', ago(10 * MINUTE), [{ process_status: 'idle', timestamp: ago(20 * MINUTE) }])
      expect(await back(t, 'sid-quiet')).toBe(false)
      expect((await getTask(t)).phase).toBe('IN_PROGRESS')
      await updateSessionRecord('sid-quiet', { last_status_change: new Date(Date.now() + 5 * MINUTE).toISOString() })
      expect(await back(t, 'sid-quiet')).toBe(true)
    })

    it('still hands back a task whose work turn before it never did', async () => {
      const t = await quietTurnOn('sid-owed', ago(30 * MINUTE), [{ process_status: 'idle', timestamp: ago(20 * MINUTE) }])
      expect(await back(t, 'sid-owed')).toBe(true)
    })

    it('still hands back a task whose background work ended inside it', async () => {
      const t = await quietTurnOn('sid-bg', ago(20 * MINUTE), [{ process_status: 'running', timestamp: ago(20 * MINUTE) }, { process_status: 'idle', timestamp: ago(60 * MINUTE) }])
      expect(await back(t, 'sid-bg')).toBe(true)
    })

    it('an idle compaction\'s end, whose window is on the session record, moves nothing either', async () => {
      const t = await seedTask('compacted')
      await updateTask(t, { phase: 'IN_PROGRESS' })
      await taskManager.updateTaskRaw(t, { phase_changed_at: ago(10 * MINUTE) } as never)
      await createSessionRecord('sid-compact', t, 'proj')
      await updateSessionRecord('sid-compact', { process_status: 'idle', last_status_change: ago(0) })
      await updateSessionRecord('sid-compact', {
        idleCompaction: { sentAt: ago(20_000), endedAt: ago(0), priorTurnEnd: ago(20 * MINUTE) },
        status_history: [{ process_status: 'idle', timestamp: ago(0) }, { process_status: 'running', timestamp: ago(19_000) }, { process_status: 'idle', timestamp: ago(20 * MINUTE) }],
      } as never)
      expect(await back(t, 'sid-compact')).toBe(false)
    })
  })

  it('never regresses a COMPLETE task', async () => {
    const taskId = await seedTask('already finished')
    await updateTask(taskId, { phase: 'COMPLETE' })

    expect(await handBackTaskOnSessionEnd(taskId, 'sid-done', 'test')).toBe(false)
    expect((await getTask(taskId)).phase).toBe('COMPLETE')
  })

  it('is a no-op when the task is already NEED_ACTION (no repeat notification)', async () => {
    const taskId = await seedTask('already red')
    await updateTask(taskId, { phase: HANDBACK_PHASE })

    expect(await handBackTaskOnSessionEnd(taskId, 'sid-red', 'test')).toBe(false)
  })

  it('a task has no second session to keep it busy; another task\'s running session does not count', async () => {
    // One session per task: the old "sibling still running" shape cannot be built.
    const taskId = await seedTask('one session, now stopped')
    await createSessionRecord('sid-dead', taskId, 'proj')
    await updateSessionRecord('sid-dead', { process_status: 'stopped' })
    await expect(createSessionRecord('sid-live', taskId, 'proj')).rejects.toMatchObject({ code: 'task_has_session' })
    const otherTaskId = await seedTask('someone else, still working')
    await createSessionRecord('sid-live', otherTaskId, 'proj')
    await updateSessionRecord('sid-live', { process_status: 'running' })

    expect(await handBackTaskOnSessionEnd(taskId, 'sid-dead', 'test')).toBe(true)
    expect((await getTask(taskId)).phase).toBe(HANDBACK_PHASE)
    expect((await getTask(otherTaskId)).phase).toBe('TODO')
  })

  it('a live process that is IDLE does not count as working (idle IS the handed-back state)', async () => {
    const taskId = await seedTask('process idle between turns')
    await createSessionRecord('sid-dead2', taskId, 'proj')
    await updateSessionRecord('sid-dead2', { process_status: 'stopped' })
    vi.spyOn(sessionRunner, 'findSessionByClaudeId')
      .mockImplementation((id) => id === 'sid-dead2' ? { processStatus: 'idle' } as never : undefined)

    expect(await handBackTaskOnSessionEnd(taskId, 'sid-dead2', 'test')).toBe(true)
    expect((await getTask(taskId)).phase).toBe(HANDBACK_PHASE)
  })

  it('ignores an archived ACP redirect row that is recorded as running', async () => {
    // The one second row a task may hold: the archived pointer an ACP identity
    // migration leaves behind for a moment (one-session-per-task.ts).
    const taskId = await seedTask('archived redirect must not block')
    await createSessionRecord('sid-arch', taskId, 'proj')
    await updateSessionRecord('sid-arch', {
      process_status: 'running', archived: true, archive_reason: 'acp_identity_replaced:sid-dead3',
    } as never)
    await createSessionRecord('sid-dead3', taskId, 'proj')
    await updateSessionRecord('sid-dead3', { process_status: 'stopped' })

    expect(await handBackTaskOnSessionEnd(taskId, 'sid-dead3', 'test')).toBe(true)
  })

  it.each(['source-record', 'source-live'])('rejects a resume before the task write: %s', async (kind) => {
    // One session per task: the resume that can race the hand-back is the ending
    // session's own (a sibling session no longer exists to resume).
    const taskId = await seedTask('resume while handing back')
    await updateTask(taskId, { phase: 'IN_PROGRESS' })
    await createSessionRecord('sid-resume', taskId, 'proj')
    await updateSessionRecord('sid-resume', { process_status: 'stopped' })
    const lookup = vi.spyOn(sessionRunner, 'findSessionByClaudeId').mockReturnValue(undefined)
    const write = taskManager.updateTaskRaw
    const spy = vi.spyOn(taskManager, 'updateTaskRaw').mockImplementationOnce(async (...args) => {
      const sid = 'sid-resume'
      if (kind.endsWith('record')) await updateSessionRecord(sid, { process_status: 'running' })
      else lookup.mockImplementation((id) => id === sid ? { processStatus: 'running' } as never : undefined)
      return write(...args)
    })
    expect(await handBackTaskOnSessionEnd(taskId, 'sid-resume', 'test')).toBe(false)
    expect(spy).toHaveBeenCalledOnce()
    expect((await getTask(taskId)).phase).toBe('IN_PROGRESS')
  })

  it.each(['eligible', 'pending', 'disabled', 'exhausted'] as const)('respects automatic recovery: %s', async (mode) => {
    const taskId = await seedTask('interrupted work')
    await updateTask(taskId, { phase: 'IN_PROGRESS' })
    await createSessionRecord('sid-recovery', taskId, 'proj')
    const rec = await updateSessionRecord('sid-recovery', {
      process_status: 'stopped', status_reason: 'server_restart', type: 'interactive',
      ...(mode === 'exhausted' ? { autoRecover: { attempts: 3, lastAt: new Date().toISOString(), cause: 'server_restart' } } : {}),
    })
    const recovery = startSessionAutoRecover({
      ...resolveAutoRecoverConfig(), enabled: mode !== 'disabled', delayMs: 20000, staggerMs: 0, maxAttempts: 3,
    }, { setTimer: () => 1 as never, clearTimer: () => {}, send: vi.fn(), fetchSnapshot: async () => null })
    try {
      // Its process was mid-turn when the restart killed it.
      if (mode === 'pending') expect(recovery.instance.noteLoss(rec, 'server_restart', { ...rec, process_status: 'running' })).toBe(true)
      const shouldHandBack = mode === 'disabled'
      expect(await handBackTaskOnSessionEnd(taskId, 'sid-recovery', 'test')).toBe(shouldHandBack)
      expect((await getTask(taskId)).phase).toBe(shouldHandBack ? HANDBACK_PHASE : 'IN_PROGRESS')
      // A spent budget is judged with the loss, which then hands the task back with the reason; until then it is held.
      if (mode !== 'exhausted') return
      expect(recovery.instance.noteLoss(rec, 'server_restart', { ...rec, process_status: 'running' })).toBe(true)
      await vi.waitFor(async () => expect((await getTask(taskId)).phase).toBe(HANDBACK_PHASE), { timeout: 5_000 })
    } finally {
      recovery.stop()
    }
  })

  describe('a standing routine (an armed trigger that keeps firing)', () => {
    // Its own last report waits on the outside thing it watches: the park is its own word (2026-11-18).
    const waitsOutside = { state: 'waiting', waiting_kind: 'outside', waiting_on: 'the release pipeline', at: new Date().toISOString() }
    async function routineTask(sid: string, report: Record<string, unknown> | null = waitsOutside): Promise<string> {
      const taskId = await seedTask('a watch between fires')
      await updateTask(taskId, { phase: 'IN_PROGRESS' })
      if (report) await taskManager.updateTaskRaw(taskId, { status_report: report } as never)
      await createSessionRecord(sid, taskId, 'proj')
      await updateSessionRecord(sid, { process_status: 'stopped' })
      watching.triggers = [{ state: 'armed', fires: 5 }]
      return taskId
    }

    it('waits on its next fire when Walnut stopped its session (an idle reap)', async () => {
      const taskId = await routineTask('sid-reaped')
      vi.spyOn(sessionRunner, 'findSessionByClaudeId')
        .mockImplementation((id) => id === 'sid-reaped' ? { processStatus: 'stopped', teardownReason: 'idle_timeout' } as never : undefined)
      expect(await handBackTaskOnSessionEnd(taskId, 'sid-reaped', 'test')).toBe(true)
      const task = await getTask(taskId)
      expect(task.phase).toBe('WAITING')
      expect(task.wait_until).toBeTruthy()
    })

    it('is handed back when its own last report does not wait outside: work left, its own test run, none', async () => {
      for (const [i, report] of [
        { state: 'working', at: new Date().toISOString() },
        { state: 'waiting', waiting_kind: 'own', waiting_on: 'my test run', at: new Date().toISOString() },
        null,
      ].entries()) {
        const sid = `sid-reaped-own-${i}`
        const taskId = await routineTask(sid, report)
        vi.spyOn(sessionRunner, 'findSessionByClaudeId')
          .mockImplementation((id) => id === sid ? { processStatus: 'stopped', teardownReason: 'idle_timeout' } as never : undefined)
        expect(await handBackTaskOnSessionEnd(taskId, sid, 'test')).toBe(true)
        expect((await getTask(taskId)).phase, JSON.stringify(report)).toBe(HANDBACK_PHASE)
      }
    })

    it('waits too when the reap is known only from the session record', async () => {
      const taskId = await routineTask('sid-reaped-record')
      await updateSessionRecord('sid-reaped-record', { status_reason: 'idle_timeout' } as never)
      expect(await handBackTaskOnSessionEnd(taskId, 'sid-reaped-record', 'test')).toBe(true)
      expect((await getTask(taskId)).phase).toBe('WAITING')
    })

    it('is handed back when the user stopped it (any stop but an idle reap)', async () => {
      const taskId = await routineTask('sid-user-stop')
      vi.spyOn(sessionRunner, 'findSessionByClaudeId')
        .mockImplementation((id) => id === 'sid-user-stop' ? { processStatus: 'stopped', teardownReason: 'user_terminated' } as never : undefined)
      expect(await handBackTaskOnSessionEnd(taskId, 'sid-user-stop', 'test')).toBe(true)
      expect((await getTask(taskId)).phase).toBe(HANDBACK_PHASE)
    })

    it('never parks the main agent', async () => {
      const taskId = await routineTask('sid-main')
      await taskManager.updateTaskRaw(taskId, { org_role: 'main' } as never)
      vi.spyOn(sessionRunner, 'findSessionByClaudeId')
        .mockImplementation((id) => id === 'sid-main' ? { processStatus: 'stopped', teardownReason: 'idle_timeout' } as never : undefined)
      await handBackTaskOnSessionEnd(taskId, 'sid-main', 'test')
      expect((await getTask(taskId)).phase).not.toBe('WAITING')
    })

    it('is still handed back when its process ended on its own (it may have crashed)', async () => {
      const taskId = await routineTask('sid-died')
      expect(await handBackTaskOnSessionEnd(taskId, 'sid-died', 'test')).toBe(true)
      expect((await getTask(taskId)).phase).toBe(HANDBACK_PHASE)
    })

    it('is handed back when the stopped session had failed', async () => {
      const taskId = await routineTask('sid-failed')
      await updateSessionRecord('sid-failed', { process_status: 'error' })
      vi.spyOn(sessionRunner, 'findSessionByClaudeId')
        .mockImplementation((id) => id === 'sid-failed' ? { processStatus: 'error', teardownReason: 'idle_timeout' } as never : undefined)
      expect(await handBackTaskOnSessionEnd(taskId, 'sid-failed', 'test')).toBe(true)
      expect((await getTask(taskId)).phase).toBe(HANDBACK_PHASE)
    })
  })

  it('is a no-op for a session with no task', async () => {
    expect(await handBackTaskOnSessionEnd(null, 'sid-orphan', 'test')).toBe(false)
    expect(await handBackTaskOnSessionEnd(undefined, 'sid-orphan', 'test')).toBe(false)
  })
})

describe('ACP reconnect hands the task back', () => {
  async function seedAcp(phase: 'IN_PROGRESS' | 'COMPLETE' = 'IN_PROGRESS') {
    const taskId = await seedTask('ACP reconnect')
    await updateTask(taskId, { phase })
    await createSessionRecord('sid-acp', taskId, 'proj')
    await updateSessionRecord('sid-acp', {
      engine: 'opencode', acpRuntimeId: 'runtime-acp', process_status: 'running',
      lastAcceptedAcpCommandId: 'command-before',
    })
    return taskId
  }

  async function reconnect(probe: () => Promise<Record<string, unknown>>) {
    const { DaemonConnection } = await import('../../src/providers/daemon-connection.js')
    const conn = new DaemonConnection('__local__', null)
    const send = vi.spyOn(conn, 'send').mockImplementation(async (command, payload) => {
      expect(command).toBe('acpState')
      expect(payload).toEqual({ sid: 'runtime-acp' })
      return await probe() as never
    })
    try {
      await (conn as unknown as { recoverDisconnectedSessions(): Promise<void> }).recoverDisconnectedSessions()
    } finally {
      send.mockRestore()
    }
  }

  it('R2-M8: a session its host runs and judges is left to that host: the leader\'s reconnect probes nothing and moves no phase', async () => {
    const taskId = await seedTask('host-run reconnect')
    await updateTask(taskId, { phase: 'IN_PROGRESS' })
    await createSessionRecord('sid-host-acp', taskId, 'proj', '/w', { host: 'devbox' })
    const { writingAsHost } = await import('../../src/core/sessions/session-row-owner.js')
    await writingAsHost(() => updateSessionRecord('sid-host-acp', { judge: 'host', engine: 'opencode', acpRuntimeId: 'runtime-host', process_status: 'running' }))
    const { DaemonConnection } = await import('../../src/providers/daemon-connection.js')
    const { bus } = await import('../../src/core/event-bus.js')
    const said: string[] = []
    bus.subscribe('m8-probe', (e) => { if (e.source === 'daemon-reconnect') said.push(e.name) }, { global: true, interest: ['session:'] })
    const conn = new DaemonConnection('devbox', null)
    const probes: string[] = []
    const send = vi.spyOn(conn, 'send').mockImplementation(async (command) => { probes.push(String(command)); return { ok: false, errorKind: 'no_worker' } as never })
    try {
      await (conn as unknown as { recoverDisconnectedSessions(): Promise<void> }).recoverDisconnectedSessions()
    } finally {
      send.mockRestore()
      bus.unsubscribe('m8-probe')
    }
    expect(probes).toEqual([])
    expect(said).toEqual([])
    expect((await getTask(taskId)).phase).toBe('IN_PROGRESS')
    expect(await getSessionByClaudeId('sid-host-acp')).toMatchObject({ process_status: 'running', judge: 'host' })
  })

  it('hands back a missing worker without losing the lazy-resume identity or repeating the edge', async () => {
    const taskId = await seedAcp()
    await updateSessionRecord('sid-acp', { pendingPermission: { toolName: 'Bash' } as never })
    await reconnect(async () => ({ ok: false, errorKind: 'no_worker' }))
    const { getSessionByClaudeId } = await import('../../src/core/session-tracker.js')
    const settled = await getSessionByClaudeId('sid-acp')
    expect(settled).toMatchObject({ process_status: 'idle', acpRuntimeId: 'runtime-acp' })
    expect(settled?.pendingPermission).toBeUndefined()
    expect((await getTask(taskId)).phase).toBe(HANDBACK_PHASE)
    await updateTask(taskId, { phase: 'IN_PROGRESS' })
    await reconnect(async () => ({ ok: false, errorKind: 'no_worker' }))
    expect((await getTask(taskId)).phase).toBe('IN_PROGRESS')
  })

  /** A reconnect that finds the worker gone, on a session whose journal ends with these facts. */
  async function workerGoneAfter(events: Array<Record<string, unknown>>) {
    const taskId = await seedAcp()
    await updateSessionRecord('sid-acp', { acpJournalPath: '/streams/runtime-acp.acp.jsonl' })
    const { startSessionAutoRecover, resolveAutoRecoverConfig } = await import('../../src/core/session-auto-recover.js')
    const { getSessionByClaudeId } = await import('../../src/core/session-tracker.js')
    const { DaemonConnection } = await import('../../src/providers/daemon-connection.js')
    const recovery = startSessionAutoRecover({ ...resolveAutoRecoverConfig(), delayMs: 600_000 },
      { fetchSnapshot: async () => null, recoveryOwner: async () => 'server' } as never)
    const journal = Buffer.from(events.map((event) => `${JSON.stringify({ kind: 'meta', ts: 1, event })}\n`).join(''))
    const conn = new DaemonConnection('__local__', null)
    const send = vi.spyOn(conn, 'send').mockImplementation(async (command, payload) => {
      if (command === 'acpState') return { ok: false, errorKind: 'no_worker' } as never
      expect(payload).toMatchObject({ path: '/streams/runtime-acp.acp.jsonl' })
      return (command === 'fs.stat' ? { ok: true, exists: true, size: journal.length }
        : { ok: true, bytesRead: journal.length, data: journal.toString('base64') }) as never
    })
    try {
      await (conn as unknown as { recoverDisconnectedSessions(): Promise<void> }).recoverDisconnectedSessions()
      const taken = recovery.instance.hasPending('sid-acp')
      if (taken) await vi.waitFor(() => expect(recovery.instance.queuedIds()).toEqual(['sid-acp']))
      return { taken, status: (await getSessionByClaudeId('sid-acp'))?.process_status, phase: (await getTask(taskId)).phase }
    } finally { send.mockRestore(); recovery.stop() }
  }
  const TURN = [{ type: 'prompt-accepted', commandId: 'c1' }, { type: 'turn-started', commandId: 'c1' }]

  it.each([
    ['still open', TURN],
    ['closed by the restart', [...TURN, { type: 'turn-interrupted', reason: 'daemon-restart', commandId: 'c1' }]],
  ])('a worker gone at a reconnect with its turn %s is given to restart recovery: the task stays', async (_what, events) => {
    expect(await workerGoneAfter(events)).toEqual({ taken: true, status: 'stopped', phase: 'IN_PROGRESS' })
  })

  it.each([
    ['ended while nobody listened, its idle worker reaped since', [...TURN, { type: 'turn-ended', commandId: 'c1', stopReason: 'end_turn' }]],
    ['stopped by its user', [...TURN, { type: 'turn-interrupted', reason: 'user-cancelled', commandId: 'c1' }]],
  ])('a worker gone at a reconnect whose turn %s is handed back, and nothing goes on', async (_what, events) => {
    expect(await workerGoneAfter(events)).toEqual({ taken: false, status: 'idle', phase: HANDBACK_PHASE })
  })

  it.each(['revision', 'runtime', 'command'] as const)('rejects a stale missing-worker probe after a newer %s', async (change) => {
    const taskId = await seedAcp()
    const { getSessionByClaudeId } = await import('../../src/core/session-tracker.js')
    let newer: Awaited<ReturnType<typeof getSessionByClaudeId>>
    await reconnect(async () => {
      await updateSessionRecord('sid-acp', change === 'revision'
        ? { activity: 'New work' }
        : change === 'runtime' ? { acpRuntimeId: 'runtime-new' }
          : { lastAcceptedAcpCommandId: 'command-new' })
      newer = await getSessionByClaudeId('sid-acp')
      return { ok: false, errorKind: 'no_worker' }
    })
    expect(await getSessionByClaudeId('sid-acp')).toEqual(newer!)
    expect((await getTask(taskId)).phase).toBe('IN_PROGRESS')
  })

  const workerState = (turnActive: boolean, controlActive = false) => ({
    ok: true, result: { turnActive, controlActive, pendingPermissions: [] },
  })

  it('hands back an ended turn even when its worker remains alive', async () => {
    const taskId = await seedAcp()
    await reconnect(async () => workerState(false))
    const { getSessionByClaudeId } = await import('../../src/core/session-tracker.js')
    expect((await getSessionByClaudeId('sid-acp'))?.process_status).toBe('idle')
    expect((await getTask(taskId)).phase).toBe(HANDBACK_PHASE)
    await updateTask(taskId, { phase: 'IN_PROGRESS' })
    await reconnect(async () => workerState(false))
    expect((await getTask(taskId)).phase).toBe('IN_PROGRESS')
  })

  it('keeps an idle session idle during a self-report control request', async () => {
    const taskId = await seedAcp()
    await updateSessionRecord('sid-acp', { process_status: 'idle', status_reason: 'turn_completed' })
    await updateTask(taskId, { phase: HANDBACK_PHASE })
    const { getSessionByClaudeId } = await import('../../src/core/session-tracker.js')
    const before = await getSessionByClaudeId('sid-acp')
    const reattach = vi.fn(async () => true)
    vi.spyOn(sessionRunner, 'findAcpSession').mockReturnValue({ reattachWatcher: reattach } as never)
    await reconnect(async () => workerState(false, true))
    expect(reattach).toHaveBeenCalledOnce()
    expect(await getSessionByClaudeId('sid-acp')).toEqual(before)
    expect((await getTask(taskId)).phase).toBe(HANDBACK_PHASE)
  })

  it.each(['unchanged', 'incomplete', 'superseded'] as const)('restores subscriptions without a status write: %s', async (kind) => {
    await seedAcp()
    await updateSessionRecord('sid-acp', { process_status: 'idle', status_reason: 'turn_completed' })
    const { getSessionByClaudeId } = await import('../../src/core/session-tracker.js')
    let before = await getSessionByClaudeId('sid-acp')
    const reattach = vi.fn(async () => {
      if (kind === 'superseded') {
        await updateSessionRecord('sid-acp', { process_status: 'running', lastAcceptedAcpCommandId: 'command-new' })
        before = await getSessionByClaudeId('sid-acp')
      }
      return true
    })
    vi.spyOn(sessionRunner, 'findAcpSession').mockReturnValue({ reattachWatcher: reattach } as never)
    await reconnect(async () => kind === 'incomplete' ? { ok: true } : workerState(false))
    expect(reattach).toHaveBeenCalledOnce()
    expect(await getSessionByClaudeId('sid-acp')).toEqual(before)
  })

  it.each(['turn', 'control', 'permission', 'missing-state'] as const)('does not settle a live worker with %s', async (kind) => {
    const taskId = await seedAcp()
    await reconnect(async () => kind === 'missing-state' ? { ok: true }
      : kind === 'permission' ? { ok: true, result: { turnActive: false, controlActive: false, pendingPermissions: [{ providerRequestId: 'pending-1' }] } }
        : workerState(kind === 'turn', kind === 'control'))
    const { getSessionByClaudeId } = await import('../../src/core/session-tracker.js')
    expect((await getSessionByClaudeId('sid-acp'))?.process_status).toBe('running')
    expect((await getTask(taskId)).phase).toBe('IN_PROGRESS')
  })

  it('does not let a slow live-worker response erase a newer waiting state', async () => {
    const taskId = await seedAcp()
    await reconnect(async () => {
      await updateSessionRecord('sid-acp', { pendingPermission: { toolName: 'AskUserQuestion' } as never, activity: 'Waiting' })
      return workerState(false)
    })
    const { getSessionByClaudeId } = await import('../../src/core/session-tracker.js')
    expect(await getSessionByClaudeId('sid-acp')).toMatchObject({ activity: 'Waiting', pendingPermission: { toolName: 'AskUserQuestion' } })
    expect((await getTask(taskId)).phase).toBe('IN_PROGRESS')
  })

  it('rejects a new turn between session settlement and the task write', async () => {
    const taskId = await seedAcp()
    const write = taskManager.updateTaskRaw
    const spy = vi.spyOn(taskManager, 'updateTaskRaw').mockImplementationOnce(async (...args) => {
      await updateSessionRecord('sid-acp', { process_status: 'running', lastAcceptedAcpCommandId: 'command-new' })
      return write(...args)
    })
    await reconnect(async () => ({ ok: false, errorKind: 'no_worker' }))
    expect(spy).toHaveBeenCalledOnce()
    expect((await getTask(taskId)).phase).toBe('IN_PROGRESS')
  })

  it.each(['timeout', 'rpc-error', 'live', 'complete'] as const)('does not hand back on %s', async (kind) => {
    const taskId = await seedAcp(kind === 'complete' ? 'COMPLETE' : 'IN_PROGRESS')
    await reconnect(async () => {
      if (kind === 'timeout') throw new Error('Probe timed out')
      return kind === 'live' ? workerState(true)
        : { ok: false, errorKind: kind === 'complete' ? 'no_worker' : 'rpc_error' }
    })
    expect((await getTask(taskId)).phase).toBe(kind === 'complete' ? 'COMPLETE' : 'IN_PROGRESS')
    if (kind === 'rpc-error' || kind === 'timeout') {
      const { getSessionByClaudeId } = await import('../../src/core/session-tracker.js')
      expect((await getSessionByClaudeId('sid-acp'))?.process_status).toBe('running')
    }
  })
})

describe('startup reconciler hands the task back', () => {
  it('a zombie session killed by the server restart turns its TODO task red', async () => {
    const taskId = await seedTask('was mid-turn when the server died')
    // 'interactive' + non-terminal + no pid → the reconciler's dead-zombie path.
    await createSessionRecord('zombie-1', taskId, 'proj')
    await updateSessionRecord('zombie-1', { process_status: 'running', type: 'interactive' } as never)

    const result = await reconcileSessions()
    expect(result.reconciled).toBeGreaterThan(0)

    // Both halves of the fix: the record AND the phase.
    const task = await getTask(taskId)
    expect(task.phase).toBe(HANDBACK_PHASE)
  })

  it('keeps interrupted work recoverable until the scheduler sends the resume', async () => {
    const taskId = await seedTask('resume after restart')
    await updateTask(taskId, { phase: 'IN_PROGRESS' })
    await createSessionRecord('zombie-recover', taskId, 'proj')
    await updateSessionRecord('zombie-recover', { process_status: 'running', type: 'interactive' })
    const send = vi.fn(async () => ({}))
    const recovery = startSessionAutoRecover({
      ...resolveAutoRecoverConfig(), enabled: true, delayMs: 0, staggerMs: 0, settleTimeoutMs: 2_000, maxLoadPerCpu: 1000,
    }, { send, recoveryOwner: async () => 'server', fetchSnapshot: async () => null })
    try {
      const before = await getSessionByClaudeId('zombie-recover')
      const result = await reconcileSessions()
      // The reconciler's own hand-back waits for restart recovery to decide.
      expect((await getTask(taskId)).phase).toBe('IN_PROGRESS')
      const { taken } = await recoverAfterBoot(result.dead, new Map([['zombie-recover', before!]]))
      expect(taken).toBe(1)
      await vi.waitFor(() => expect(send).toHaveBeenCalledOnce(), { timeout: 5_000 })
      // The resume rides its own message id, so a retry after a host that could
      // not take it is the same message, never a second one (ce1bf9896).
      expect(send).toHaveBeenCalledWith('zombie-recover', RESUME_MESSAGE, {
        source: 'auto-recover', taskId, messageId: expect.stringMatching(/^qm-recover-/),
      })
      expect((await getTask(taskId)).phase).toBe('IN_PROGRESS')
      expect((await getSessionByClaudeId('zombie-recover'))?.restartLoss).toMatchObject({ verdict: 'resume', lost: ['turn'] })
    } finally {
      recovery.stop()
    }
  })

  it('an idle session the restart killed is handed back once recovery has decided', async () => {
    const taskId = await seedTask('finished its turn before the restart')
    await updateTask(taskId, { phase: 'IN_PROGRESS' })
    await createSessionRecord('zombie-idle', taskId, 'proj')
    await updateSessionRecord('zombie-idle', { process_status: 'idle', type: 'interactive', pid: 999_999_999 })
    const send = vi.fn(async () => ({}))
    const recovery = startSessionAutoRecover({ ...resolveAutoRecoverConfig(), enabled: true, delayMs: 0, maxLoadPerCpu: 1000 },
      { send, recoveryOwner: async () => 'server', fetchSnapshot: async () => null })
    try {
      const before = await getSessionByClaudeId('zombie-idle')
      const result = await reconcileSessions()
      await recoverAfterBoot(result.dead, new Map([['zombie-idle', before!]]))
      await vi.waitFor(async () => expect((await getTask(taskId)).phase).toBe(HANDBACK_PHASE), { timeout: 5_000 })
      expect(send).not.toHaveBeenCalled()
    } finally {
      recovery.stop()
    }
  })

  it('does not touch a task the human already completed', async () => {
    const taskId = await seedTask('finished, session never cleaned up')
    await updateTask(taskId, { phase: 'COMPLETE' })
    await createSessionRecord('zombie-2', taskId, 'proj')
    await updateSessionRecord('zombie-2', { process_status: 'running', type: 'interactive' } as never)

    await reconcileSessions()
    expect((await getTask(taskId)).phase).toBe('COMPLETE')
  })
})
