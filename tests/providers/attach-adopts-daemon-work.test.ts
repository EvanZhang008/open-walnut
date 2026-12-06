/**
 * Work that outlives a turn and began before this server watched the session is still the
 * session's work after an attach (2026-12-05: a session started `gh run ...` in the background and
 * ended its turn; a deploy restarted the server, which re-attached and rebuilt the session's
 * background-task list from a tail of the stream only. The daemon still vetoed its own idle reap
 * (daemon-detached-bg-running), but the server read no outliving work and its 15-minute pressure
 * reap ended the session with its command).
 *
 * The fix is at the list every reader consults (ClaudeCodeSession._bgTasks): an attach reads the
 * daemon's state once and adopts, by id, the detached tasks its fold holds in flight for the live
 * CLI (the ones its idle reaper's veto counts) that the list lacks, and says no turn end of its own.
 * So every reader of outliving work (the runner's hasWorkOutlivingTurn and outlivingWorkOf, the
 * status, a request's settling, the idle reap) sees it. The health monitor's tick asks again when the
 * daemon could not be asked at attach; any reply ends that. The last block keeps it wired.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-attach-adopts-daemon-work'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { ClaudeCodeSession, sessionRunner } from '../../src/providers/claude-code-session.js'
import { bus, EventNames, type BusEvent } from '../../src/core/event-bus.js'
import type { DaemonTaskState } from '../../src/providers/daemon-connection.js'
import { assembleSnapshot, detachedBgIdsOf, initialFoldState } from '../../src/providers/daemon-fold.js'

const ROOT = path.resolve(import.meta.dirname, '..', '..')
const SID = 'attach-adopt-0001'

type Internals = {
  _transport: Record<string, unknown>
  _active: boolean
  _processStatus: string
  _cliSessionState: string | undefined
  resultEmitted: boolean
  _turnResultEmitted: boolean
  claudeSessionId: string | null
  _bgTasks: Map<string, { status: string; isBackgrounded?: boolean; description?: string; endedPerLevel?: boolean }>
}

type Answer = { answered: boolean; state: DaemonTaskState | null; liveDetachedIds?: string[]; levelSeenIds?: string[] }

function daemonState(tasks: DaemonTaskState['tasks']): DaemonTaskState {
  return { tasks, resourceVersion: 1000, updatedAt: 0, derivedRunning: 0, recentTransitions: [] }
}

/** A session as attachToExisting leaves it: live CLI between turns, its turn's result not yet said here. */
function attachedSession(answer: () => Answer): { s: ClaudeCodeSession; asks: () => number; stateAsks: () => number } {
  const s = new ClaudeCodeSession('task-attach-adopt', 'test-project')
  const i = s as unknown as Internals
  let asks = 0
  let stateAsks = 0
  i._transport = {
    isRemote: true, hasPipe: true, processName: 'claude', pid: null, outputFile: null, host: null, fileSize: 0,
    imageCache: new Map(), lastEventAt: 0, tailOffset: 0,
    getAttachState: async () => { asks++; return answer() },
    getState: async () => { stateAsks++; return answer().state },
  }
  i._active = true
  i._processStatus = 'idle'
  // As the attach left it: the fold read idle, and the restart's turn end was not said by this server.
  i._cliSessionState = 'idle'
  i.resultEmitted = false
  i._turnResultEmitted = false
  i.claudeSessionId = SID
  return { s, asks: () => asks, stateAsks: () => stateAsks }
}

const runnerSessions = () => (sessionRunner as unknown as { sessions: Map<string, ClaudeCodeSession> }).sessions
let results: string[] = []

beforeEach(() => {
  bus.clear()
  results = []
  bus.subscribe('attach-adopt-test', (e: BusEvent) => { if (e.name === EventNames.SESSION_RESULT) results.push((e.data as { sessionId?: string }).sessionId ?? '') }, { global: true })
})
afterEach(() => { runnerSessions().delete('attach-adopt-key'); bus.clear() })

describe('an attach adopts the detached work the daemon still runs', () => {
  it('a background command started before the restart outlives the turn after the re-attach, for every reader, and no turn end is said', async () => {
    const { s } = attachedSession(() => ({
      answered: true,
      state: daemonState({ 'bash-gh-run': { status: 'running', v: 900, t: 0, isBackgrounded: true, description: 'gh run watch 123' } }),
      liveDetachedIds: ['bash-gh-run'],
    }))
    runnerSessions().set('attach-adopt-key', s)
    // Before the daemon answered: the rebuilt list holds nothing, the bug's state.
    expect(s.workOutlivesTurn).toBe(false)
    expect(sessionRunner.hasWorkOutlivingTurn(SID)).toBe(false)

    await s.adoptDaemonWorkAfterAttach()

    expect(s.workOutlivesTurn).toBe(true)
    // The runner's readers: the idle reap's veto (hasWorkOutlivingTurn) and the status (outlivingWorkOf).
    expect(sessionRunner.hasWorkOutlivingTurn(SID)).toBe(true)
    expect(sessionRunner.outlivingWorkOf(SID)).toContain('background')
    expect((s as unknown as Internals)._bgTasks.get('bash-gh-run')).toMatchObject({ status: 'running', isBackgrounded: true, description: 'gh run watch 123' })
    // Detached work never gates the turn's end, and the attach says no turn end of its own.
    expect(s.hasActiveBackgroundWork()).toBe(false)
    expect(results).toEqual([])
    expect(s.awaitsDaemonTasks).toBe(false)
  })

  it('adopts the very tasks the daemon\'s fold holds live, never a stale one its task state still lists', async () => {
    const { s } = attachedSession(() => ({
      answered: true,
      state: daemonState({
        // Ended only by a level payload: the task state never saw its end, the fold did.
        'stale-run': { status: 'running', v: 950, t: 0, isBackgrounded: true },
        'live-run': { status: 'running', v: 100, t: 0, isBackgrounded: true },
      }),
      liveDetachedIds: ['live-run'],
    }))
    await s.adoptDaemonWorkAfterAttach()
    expect([...(s as unknown as Internals)._bgTasks.keys()]).toEqual(['live-run'])
  })

  it('adopts nothing from a daemon that names no live ids (an older daemon), and its outliving work stays unknown, never none', async () => {
    const { s } = attachedSession(() => ({ answered: true, state: daemonState({ 'bash-1': { status: 'running', v: 10, t: 0, isBackgrounded: true } }) }))
    runnerSessions().set('attach-adopt-key', s)
    await s.adoptDaemonWorkAfterAttach()
    expect(s.workOutlivesTurn).toBe(false)
    expect(s.awaitsDaemonTasks).toBe(false)
    // The status and the nothing-wakes note read this as unknown (user-status-sync.ts outlivingUnknown).
    expect(s.outlivingWorkKnown).toBe(false)
    expect(sessionRunner.seesOutlivingWorkOf(SID)).toBe(false)
  })

  it('a daemon that names its ids, even none, makes the outliving work known', async () => {
    const { s } = attachedSession(() => ({ answered: true, state: daemonState({}), liveDetachedIds: [] }))
    runnerSessions().set('attach-adopt-key', s)
    await s.adoptDaemonWorkAfterAttach()
    expect(sessionRunner.seesOutlivingWorkOf(SID)).toBe(true)
    expect(sessionRunner.outlivingWorkOf(SID)).toEqual([])
  })

  it('a daemon that could not be asked at attach is asked again by the health monitor\'s tick, and any reply ends that', async () => {
    let answer: Answer = { answered: false, state: null }
    const { s, asks } = attachedSession(() => answer)
    runnerSessions().set('attach-adopt-key', s)
    await s.adoptDaemonWorkAfterAttach()
    expect(s.awaitsDaemonTasks).toBe(true)
    expect(sessionRunner.hasWorkOutlivingTurn(SID)).toBe(false)
    // Unknown while the daemon has not answered: the status never reads "nothing will wake it" then.
    expect(sessionRunner.seesOutlivingWorkOf(SID)).toBe(false)
    // The list is empty, so only the attach's mark makes the tick ask.
    answer = { answered: true, state: daemonState({ 'bash-1': { status: 'running', v: 10, t: 0, isBackgrounded: true } }), liveDetachedIds: ['bash-1'] }
    await sessionRunner.reconcilePendingBackgroundTasks(SID)
    expect(sessionRunner.hasWorkOutlivingTurn(SID)).toBe(true)
    expect(s.awaitsDaemonTasks).toBe(false)
    expect(sessionRunner.seesOutlivingWorkOf(SID)).toBe(true)
    expect(results).toEqual([])
    // Answered once: later ticks never ask the attach question again.
    const before = asks()
    await sessionRunner.reconcilePendingBackgroundTasks(SID)
    expect(asks()).toBe(before)
  })

  it('a reply with no record (the daemon lost the session) ends the mark too', async () => {
    const { s } = attachedSession(() => ({ answered: true, state: null }))
    await s.adoptDaemonWorkAfterAttach()
    expect(s.awaitsDaemonTasks).toBe(false)
    expect(s.workOutlivesTurn).toBe(false)
    expect(s.outlivingWorkKnown).toBe(true)
  })

  it('a tick that gets the attach\'s answer reconciles with it: one round trip to the daemon', async () => {
    let answer: Answer = { answered: false, state: null }
    const { s, asks, stateAsks } = attachedSession(() => answer)
    runnerSessions().set('attach-adopt-key', s)
    await s.adoptDaemonWorkAfterAttach()
    // A turn-gating task the stream left running, which the daemon saw end.
    ;(s as unknown as Internals)._bgTasks.set('fg-1', { status: 'running' })
    answer = { answered: true, state: daemonState({ 'fg-1': { status: 'completed', v: 20, t: 0 } }), liveDetachedIds: [] }
    const before = asks()
    await sessionRunner.reconcilePendingBackgroundTasks(SID)
    expect(asks()).toBe(before + 1)
    expect(stateAsks()).toBe(0)
    expect((s as unknown as Internals)._bgTasks.get('fg-1')?.status).toBe('completed')
  })

  it('an adopted task whose end shows only as a later level list without it ends here too (its bookends lost)', async () => {
    const { s } = attachedSession(() => ({
      answered: true,
      state: daemonState({
        'bash-listed': { status: 'running', v: 10, t: 0, isBackgrounded: true },
        'bash-never-listed': { status: 'running', v: 11, t: 0, isBackgrounded: true },
      }),
      liveDetachedIds: ['bash-listed', 'bash-never-listed'],
      levelSeenIds: ['bash-listed'],
    }))
    await s.adoptDaemonWorkAfterAttach()
    const level = JSON.stringify({ type: 'system', subtype: 'background_tasks_changed', session_id: SID, tasks: [] })
    ;(s as unknown as { handleStreamLine(line: string): void }).handleStreamLine(level)
    const tasks = (s as unknown as Internals)._bgTasks
    expect(tasks.get('bash-listed')?.endedPerLevel).toBe(true)
    // Outside the level's proven universe: a level list says nothing of it.
    expect(tasks.get('bash-never-listed')?.endedPerLevel).toBeFalsy()
  })

  it('a host replica asks again for every attach its daemon has not answered (no health monitor runs there)', async () => {
    let answer: Answer = { answered: false, state: null }
    const { s, asks } = attachedSession(() => answer)
    runnerSessions().set('attach-adopt-key', s)
    await s.adoptDaemonWorkAfterAttach()
    expect(await sessionRunner.retryAttachReads()).toBe(1)
    answer = { answered: true, state: daemonState({}), liveDetachedIds: [] }
    expect(await sessionRunner.retryAttachReads()).toBe(1)
    expect(s.awaitsDaemonTasks).toBe(false)
    const n = asks()
    expect(await sessionRunner.retryAttachReads()).toBe(0)
    expect(asks()).toBe(n)
    const hostResend = fs.readFileSync(path.join(ROOT, 'src/core/session-channel/host-resend.ts'), 'utf8')
    expect(hostResend).toMatch(/step\('attach-retry'[\s\S]{0,300}sessionRunner\.retryAttachReads\(\)/)
  })

  it('a fresh process clears the mark: this server then sees every line of it', () => {
    const src = fs.readFileSync(path.join(ROOT, 'src/providers/claude-code-session.ts'), 'utf8')
    expect(src).toMatch(/this\._bgTasks\.clear\(\)\n\s*this\._adoptDaemonTasks = false\n\s*this\._daemonNamedNoIds = false/)
  })
})

describe('a host-run session: the leader hears whether its host sees the outliving work', () => {
  it('the host\'s live state says it, and the leader\'s proxy reads it (an older host says nothing: known, as before)', async () => {
    const { liveStateOf } = await import('../../src/core/session-channel/host-live.js')
    const { RemoteJudgedSession } = await import('../../src/providers/remote-judged-session.js')
    const runner = { findSessionByClaudeId: () => ({}), outlivingWorkOf: () => [], seesOutlivingWorkOf: () => false }
    const live = liveStateOf(runner as never, 'host-sid')
    expect(live).toMatchObject({ outliving: [], outlivingKnown: false })
    const proxy = new RemoteJudgedSession('host-sid', 'devbox', 'native')
    proxy.noteLive(live!)
    expect(proxy.outlivingWorkKnown).toBe(false)
    proxy.noteLive({ outliving: [] })
    expect(proxy.outlivingWorkKnown).toBe(true)
  })
})

describe('one rule for the detached work the daemon counts and the ids it names', () => {
  it('the snapshot\'s detachedBgCount is the number of ids detachedBgIdsOf names', () => {
    const fold = initialFoldState()
    fold.bgTasks = {
      a: { terminal: false, isBackgrounded: true },
      b: { terminal: true, isBackgrounded: true },
      c: { terminal: false, isBackgrounded: true, endedPerLevel: true },
      d: { terminal: false, isBackgrounded: false },
    }
    const snap = assembleSnapshot({ foldState: fold, pendingCtrl: null, dead: false, pid: 1, exitCode: null })
    expect(detachedBgIdsOf(fold)).toEqual(['a'])
    expect(snap.detachedBgCount).toBe(1)
    expect(snap.gatingBgCount).toBe(1)
  })
})

describe('the attach and the getState client are wired to it', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src/providers/claude-code-session.ts'), 'utf8')

  it('attachToExisting adopts the daemon\'s work before it returns the session', () => {
    const start = src.indexOf('static async attachToExisting(')
    expect(start).toBeGreaterThan(0)
    const end = src.indexOf('\n  }\n', src.indexOf('session._startSettledAtMs = Date.now()', start))
    const body = src.slice(start, end)
    expect(body).toContain('session.adoptDaemonWorkAfterAttach()')
  })

  it('the daemon names its live detached work by id with the fold\'s own rule, and the client reads it only for a live CLI', () => {
    const daemon = fs.readFileSync(path.join(ROOT, 'src/providers/daemon-session-state.ts'), 'utf8')
    expect(daemon).toContain('detachedIds: detachedBgIdsOf(session.foldState)')
    expect(daemon).toMatch(/detachedLevelSeen: detachedBgIdsOf\(session\.foldState\)\.filter\(\(tid\) => session\.foldState\?\.seenInLevel\?\.\[tid\] === 1\)/)
    const fold = fs.readFileSync(path.join(ROOT, 'src/providers/daemon-fold.ts'), 'utf8')
    expect(fold).toContain('const detached = detachedBgIdsOf(s).length')
    const client = fs.readFileSync(path.join(ROOT, 'src/providers/remote-session-manager.ts'), 'utf8')
    expect(client).toMatch(/result\.snapshot\.cliState !== 'dead' && Array\.isArray\(result\.detachedIds\)/)
  })
})
