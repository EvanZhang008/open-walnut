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

type Answer = { answered: boolean; state: DaemonTaskState | null; liveDetachedIds?: string[] }

function daemonState(tasks: DaemonTaskState['tasks']): DaemonTaskState {
  return { tasks, resourceVersion: 1000, updatedAt: 0, derivedRunning: 0, recentTransitions: [] }
}

/** A session as attachToExisting leaves it: live CLI between turns, its turn's result not yet said here. */
function attachedSession(answer: () => Answer): { s: ClaudeCodeSession; asks: () => number } {
  const s = new ClaudeCodeSession('task-attach-adopt', 'test-project')
  const i = s as unknown as Internals
  let asks = 0
  i._transport = {
    isRemote: true, hasPipe: true, processName: 'claude', pid: null, outputFile: null, host: null, fileSize: 0,
    imageCache: new Map(), lastEventAt: 0, tailOffset: 0,
    getAttachState: async () => { asks++; return answer() },
    getState: async () => answer().state,
  }
  i._active = true
  i._processStatus = 'idle'
  // As the attach left it: the fold read idle, and the restart's turn end was not said by this server.
  i._cliSessionState = 'idle'
  i.resultEmitted = false
  i._turnResultEmitted = false
  i.claudeSessionId = SID
  return { s, asks: () => asks }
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

  it('adopts nothing from a daemon that names no live ids (an older daemon, or a dead CLI)', async () => {
    const { s } = attachedSession(() => ({ answered: true, state: daemonState({ 'bash-1': { status: 'running', v: 10, t: 0, isBackgrounded: true } }) }))
    await s.adoptDaemonWorkAfterAttach()
    expect(s.workOutlivesTurn).toBe(false)
    expect(s.awaitsDaemonTasks).toBe(false)
  })

  it('a daemon that could not be asked at attach is asked again by the health monitor\'s tick, and any reply ends that', async () => {
    let answer: Answer = { answered: false, state: null }
    const { s, asks } = attachedSession(() => answer)
    runnerSessions().set('attach-adopt-key', s)
    await s.adoptDaemonWorkAfterAttach()
    expect(s.awaitsDaemonTasks).toBe(true)
    expect(sessionRunner.hasWorkOutlivingTurn(SID)).toBe(false)
    // The list is empty, so only the attach's mark makes the tick ask.
    answer = { answered: true, state: daemonState({ 'bash-1': { status: 'running', v: 10, t: 0, isBackgrounded: true } }), liveDetachedIds: ['bash-1'] }
    await sessionRunner.reconcilePendingBackgroundTasks(SID)
    expect(sessionRunner.hasWorkOutlivingTurn(SID)).toBe(true)
    expect(s.awaitsDaemonTasks).toBe(false)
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
  })

  it('a fresh process clears the mark: this server then sees every line of it', () => {
    const src = fs.readFileSync(path.join(ROOT, 'src/providers/claude-code-session.ts'), 'utf8')
    expect(src).toMatch(/this\._bgTasks\.clear\(\)\n\s*this\._adoptDaemonTasks = false/)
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
    expect(daemon).toContain('detachedIds: detachedIdsOf(session.foldState)')
    expect(daemon).toMatch(/t\.isBackgrounded && !t\.terminal && !t\.endedPerLevel/)
    const client = fs.readFileSync(path.join(ROOT, 'src/providers/remote-session-manager.ts'), 'utf8')
    expect(client).toMatch(/result\.snapshot\.cliState !== 'dead' && Array\.isArray\(result\.detachedIds\)/)
  })
})
