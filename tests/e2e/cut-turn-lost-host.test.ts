/**
 * E2E: a machine is lost in the middle of a turn, and Walnut learns that the CLI is gone from a refused write
 * (a message, or a side request), before the reconnect pull reads the host.
 *
 * 2026-12-31: a pod's machine was lost mid-turn and came back at its last snapshot. The message that waited
 * was refused with "session_dead, exit code 0" (the clean end of the OLDER turn that snapshot held), and the
 * quiet exit took the half-said reply for a finished turn: `turn_ok` in the delivery ledger, and the task
 * read Needs you until the resume. With no message waiting nothing would have moved it back: the row then
 * read stopped, so the reconnect pull and restart recovery had nothing to take on.
 *
 * Real: the server, the session object and its exit path, the runner's and the server's turn-end handlers,
 * the delivery ledger, restart recovery, the task and session stores. Faked: the host's answers (its fold),
 * the transport, and the final send (no CLI may start).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'
import { endKeptWork } from '../helpers/end-kept-work.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-cut-turn'))
vi.mock('../../src/utils/session-liveness.js', () => ({ isSessionProcessAlive: async () => true }))
vi.mock('../../src/providers/daemon-connection.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../src/providers/daemon-connection.js')>(),
  getPooledSnapshotConnection: () => null,
}))

import { WALNUT_HOME, SESSIONS_FILE, TASKS_FILE } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import * as autoRecover from '../../src/core/session-auto-recover.js'
import { getTask } from '../../src/core/task-manager.js'
import { getSessionByClaudeId, updateSessionRecord } from '../../src/core/session-tracker.js'
import { deliveryLedgerWritten, readDeliveryLines } from '../../src/core/sessions/delivery-ledger.js'
import { bus, EventNames } from '../../src/core/event-bus.js'
import { ClaudeCodeSession, sessionRunner } from '../../src/providers/claude-code-session.js'
import { noteHostLinkDown, noteHostLinkUp } from '../../src/providers/host-link-ledger.js'
import type { SessionSnapshot } from '../../src/providers/daemon-fold.js'

const HOST = 'larch'
/** A host whose link never dropped. */
const STEADY = 'lighthouse'
const READ_TO = 4000
const S = {
  refused: 'ct-refused', // back at an earlier state; a waiting message is refused
  silent: 'ct-silent',   // the same, with no message waiting
  reboot: 'ct-reboot',   // a reboot: the stream is whole, its turn still open
  unheard: 'ct-unheard', // the turn finished on the host, and Walnut had not read its end
  done: 'ct-done',       // its result was read, then the CLI went
  crash: 'ct-crash',     // the CLI ended by itself in the turn, on a host that was there all along
} as const
const CUT: string[] = [S.refused, S.silent, S.reboot]
const folds: Record<string, Partial<SessionSnapshot>> = {
  [S.refused]: { v: 2500 }, [S.silent]: { v: 2500 },
  [S.reboot]: { v: 4200, turnActive: true, lastResult: null },
  [S.unheard]: { v: 5000, lastResult: { isError: false, endOffset: 4900 } },
}
const ago = (ms: number) => new Date(Date.now() - ms).toISOString()
const taskOf = (sid: string) => `task-${sid}`
const resumed = new Set<string>()
const sends: string[] = []
/** Every phase each task was in, in order. */
const seen = new Map<string, string[]>()
const envBackup: Record<string, string | undefined> = {}
function setEnv(key: string, value: string): void {
  if (!(key in envBackup)) envBackup[key] = process.env[key]
  process.env[key] = value
}
const snapshot = (sid: string): SessionSnapshot => ({
  v: 4096, cliState: resumed.has(sid) ? 'running' : 'dead', turnActive: false, pendingPermission: null, gatingBgCount: 0, detachedBgCount: 0,
  teamActive: false, cronActive: false, wakeupAt: null, lastResult: { isError: false, endOffset: 2400 },
  pid: null, exitCode: 0, streamEpoch: `epoch-${sid}`, ...folds[sid],
} as SessionSnapshot)

interface Inner {
  handleStreamLine(line: string, v?: number): void
  handleQuietProcessExit(): void
  writeMessage(message: string): Promise<boolean>
  _transport: { hasPipe: boolean }
}
const live = new Map<string, Inner>()

/** A session in the middle of a turn that took one message and said half a reply. */
function midTurn(sid: string, host: string): Inner {
  const s = new ClaudeCodeSession(taskOf(sid), 'Drill', '/bin/true') as unknown as Inner & Record<string, unknown>
  /** As RemoteSessionManager reports a refused write: the pipe is gone, the exit, then false. */
  const refused = (): boolean => { s._transport.hasPipe = false; s.handleQuietProcessExit(); return false }
  Object.assign(s, {
    claudeSessionId: sid, _host: host, _active: true, _processStatus: 'running', pid: 4242,
    _transport: {
      isRemote: true, hasPipe: true, pid: 4242, outputFile: null, host, fileSize: READ_TO, imageCache: new Map(), lastEventAt: 0, tailOffset: 0,
      writeMessage: async (_m: string, o?: { onDispatch?: () => void }) => { o?.onDispatch?.(); return refused() },
      writeRaw: () => refused(), writeSyntheticUserEvent: () => {}, deletePipe: () => {}, detach: () => {}, renameForSession: () => {},
      kill: () => {}, stop: async () => {}, stopTail: () => {}, flushTail: () => {}, isAlive: async () => true,
    },
  })
  ;(sessionRunner as unknown as { sessions: Map<string, unknown> }).sessions.set(sid, s)
  live.set(sid, s)
  bus.emit(EventNames.SESSION_USER_LINE, { sessionId: sid, taskId: taskOf(sid), uuid: `line-${sid}`, rowIds: [`qm-${sid}`] }, ['*'], { source: 'test' })
  s.handleStreamLine(JSON.stringify({
    type: 'assistant', session_id: sid,
    message: { id: `msg-${sid}`, type: 'message', role: 'assistant', model: 'mock-model', content: [{ type: 'text', text: 'Looking at the tide tables first' }], stop_reason: null, usage: { input_tokens: 1, output_tokens: 1 } },
  }), READ_TO)
  return s
}
const phaseOf = async (sid: string) => (await getTask(taskOf(sid))).phase
async function ends(sid: string): Promise<string[]> {
  await deliveryLedgerWritten()
  return (await readDeliveryLines()).filter((l) => l.sessionId === sid && (l.step === 'turn_ok' || l.step === 'turn_failed')).map((l) => l.step)
}

beforeAll(async () => {
  await endKeptWork()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.mkdir(path.dirname(TASKS_FILE), { recursive: true })
  await fs.mkdir(path.dirname(SESSIONS_FILE), { recursive: true })
  const at = '2026-01-01T00:00:00Z'
  await fs.writeFile(TASKS_FILE, JSON.stringify({ version: 1, tasks: Object.values(S).map((sid) => ({
    id: taskOf(sid), title: `Task ${sid}`, status: 'in_progress', phase: 'IN_PROGRESS', priority: 'none', project: 'Drill',
    session_ids: [sid], active_session_ids: [sid], created_at: at, updated_at: at, phase_changed_at: at,
    description: '', summary: '', note: '', subtasks: [],
  })) }))
  await fs.writeFile(SESSIONS_FILE, JSON.stringify({ version: 2, sessions: Object.values(S).map((sid) => ({
    claudeSessionId: sid, taskId: taskOf(sid), project: 'Drill', type: 'interactive', provider: 'cli', engine: 'claude',
    process_status: 'running', mode: 'bypass', cwd: '/home/dev/pier', host: sid === S.crash ? STEADY : HOST, pid: 4242,
    startedAt: ago(3_600_000), lastActiveAt: ago(300_000), last_status_change: ago(300_000), messageCount: 4,
  })) }))
  setEnv('WALNUT_AUTO_RECOVER_DELAY_MS', '3000')
  setEnv('WALNUT_AUTO_RECOVER_STAGGER_MS', '0')
  setEnv('WALNUT_AUTO_RECOVER_SETTLE_MS', '5000')
  setEnv('WALNUT_AUTO_RECOVER_MAX_LOAD', '1000')
  const start = autoRecover.startSessionAutoRecover
  vi.spyOn(autoRecover, 'startSessionAutoRecover').mockImplementation((config) => start(config, {
    recoveryOwner: async () => 'server',
    fetchSnapshot: async (rec) => snapshot(rec.claudeSessionId),
    cwdExists: async () => true,
    taskDir: async () => null,
    send: async (sessionId) => {
      sends.push(sessionId)
      resumed.add(sessionId)
      await updateSessionRecord(sessionId, { process_status: 'running' })
    },
  }))
  await startServer({ port: 0, dev: true })
  bus.subscribe('cut-turn-phases', (e) => {
    const t = (e.data as { task?: { id?: string; phase?: string } }).task
    if (t?.id && t.phase) seen.set(t.id, [...(seen.get(t.id) ?? []), t.phase])
  }, { global: true, interest: [EventNames.TASK_UPDATED] })
}, 180_000)

afterAll(async () => {
  for (const sid of live.keys()) (sessionRunner as unknown as { sessions: Map<string, unknown> }).sessions.delete(sid)
  try { await stopServer() } catch { /* already down */ }
  vi.restoreAllMocks()
  for (const [k, v] of Object.entries(envBackup)) {
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
  // A record write nobody awaits ends before its folder goes.
  await endKeptWork()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
}, 60_000)

describe('a turn whose process went with its machine', () => {
  it('is never a finished turn, and its task never reads as handed back; one that finished still is', async () => {
    noteHostLinkDown(HOST, Date.now() - 240_000)
    for (const sid of Object.values(S)) midTurn(sid, sid === S.crash ? STEADY : HOST)
    live.get(S.done)!.handleStreamLine(JSON.stringify({
      type: 'result', subtype: 'success', is_error: false, duration_ms: 10, num_turns: 1, result: 'High water is at nine.', session_id: S.done, total_cost_usd: 0.001, usage: { input_tokens: 1, output_tokens: 1 },
    }), READ_TO + 100)
    noteHostLinkUp(HOST)

    expect(await live.get(S.refused)!.writeMessage('and the ferry times')).toBe(false)
    for (const sid of [S.silent, S.reboot, S.unheard, S.done, S.crash]) {
      const s = live.get(sid)!
      s._transport.hasPipe = false
      s.handleQuietProcessExit()
    }

    await vi.waitFor(async () => {
      for (const sid of [...CUT, S.unheard]) expect((await getSessionByClaudeId(sid))?.restartLoss?.verdict, sid).toBeTruthy()
      for (const sid of [S.unheard, S.done, S.crash]) expect(await phaseOf(sid), sid).toBe('NEED_ACTION')
    }, { timeout: 15_000 })
    for (const sid of CUT) {
      expect((await getSessionByClaudeId(sid))?.restartLoss, sid).toMatchObject({ verdict: 'resume', lost: ['turn'] })
      expect(await phaseOf(sid), sid).toBe('IN_PROGRESS')
      expect(await ends(sid), sid).toEqual(['turn_failed'])
    }
    expect(await ends(S.done)).toEqual(['turn_ok'])
    // Died by itself on a host that was there: no finished turn either, and handed back.
    expect(await ends(S.crash)).toEqual(['turn_failed'])
    expect((await getSessionByClaudeId(S.crash))?.restartLoss).toBeUndefined()
    // The host knows that turn finished: not resumed. Its end, read after all, makes it a finished one.
    expect((await getSessionByClaudeId(S.unheard))?.restartLoss?.verdict).toBe('settled')
    live.get(S.unheard)!.handleStreamLine(JSON.stringify({
      type: 'result', subtype: 'success', is_error: false, duration_ms: 10, num_turns: 1, result: 'Low water is at three.', session_id: S.unheard, total_cost_usd: 0.002, usage: { input_tokens: 1, output_tokens: 1 },
    }), 4900)
    await vi.waitFor(async () => expect((await ends(S.unheard)).at(-1)).toBe('turn_ok'), { timeout: 5_000 })
  }, 60_000)

  it('goes on by itself, with nothing sent to it, and once', async () => {
    await vi.waitFor(() => expect([...sends].sort()).toEqual([...CUT].sort()), { timeout: 30_000 })
    for (const sid of CUT) {
      expect(await phaseOf(sid), sid).toBe('IN_PROGRESS')
      expect(seen.get(taskOf(sid)) ?? [], sid).not.toContain('NEED_ACTION')
    }
  }, 60_000)
})
