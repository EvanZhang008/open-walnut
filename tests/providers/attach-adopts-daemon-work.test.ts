/**
 * Work that outlives a turn and began before this server watched the session is still the
 * session's work after an attach (2026-12-05: a session started `gh run ...` in the background and
 * ended its turn; a deploy restarted the server, which re-attached and rebuilt the session's
 * background-task list from a tail of the stream only. The daemon still vetoed its own idle reap
 * (daemon-detached-bg-running), but the server read no outliving work and its 15-minute pressure
 * reap ended the session with its command).
 *
 * The fix is at the list every reader consults (ClaudeCodeSession._bgTasks): an attach reads the
 * daemon's task state once and adopts the detached tasks it lacks, as many as the daemon's own fold
 * counts for the live CLI. So every reader of outliving work (the runner's hasWorkOutlivingTurn and
 * outlivingWorkOf, the status, a request's settling, the idle reap) sees it. The last block keeps
 * the attach wired to the adoption, and the health monitor's tick asking again when the daemon
 * could not answer at attach.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-attach-adopts-daemon-work'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { ClaudeCodeSession, sessionRunner } from '../../src/providers/claude-code-session.js'
import { bus } from '../../src/core/event-bus.js'
import type { DaemonTaskState } from '../../src/providers/daemon-connection.js'

const ROOT = path.resolve(import.meta.dirname, '..', '..')
const SID = 'attach-adopt-0001'

type Internals = {
  _transport: Record<string, unknown>
  _active: boolean
  _processStatus: string
  claudeSessionId: string | null
  _bgTasks: Map<string, { status: string; isBackgrounded?: boolean; description?: string }>
}

function daemonState(tasks: DaemonTaskState['tasks'], liveDetached?: number): DaemonTaskState {
  return {
    tasks, resourceVersion: 1000, updatedAt: 0, derivedRunning: 0, recentTransitions: [],
    ...(liveDetached === undefined ? {} : { liveDetached }),
  }
}

/** A session as attachToExisting leaves it: live CLI between turns, nothing folded of the old command. */
function attachedSession(state: DaemonTaskState | null): ClaudeCodeSession {
  const s = new ClaudeCodeSession('task-attach-adopt', 'test-project')
  const i = s as unknown as Internals
  i._transport = {
    isRemote: true, hasPipe: true, processName: 'claude', pid: null, outputFile: null, host: null, fileSize: 0,
    imageCache: new Map(), lastEventAt: 0, tailOffset: 0,
    getState: async () => state,
  }
  i._active = true
  i._processStatus = 'idle'
  i.claudeSessionId = SID
  return s
}

const runnerSessions = () => (sessionRunner as unknown as { sessions: Map<string, ClaudeCodeSession> }).sessions

beforeEach(() => { bus.clear() })
afterEach(() => { runnerSessions().delete('attach-adopt-key'); bus.clear() })

describe('an attach adopts the detached work the daemon still runs', () => {
  it('a background command started before the restart outlives the turn after the re-attach, for every reader', async () => {
    const s = attachedSession(daemonState({
      'bash-gh-run': { status: 'running', v: 900, t: 0, isBackgrounded: true, description: 'gh run watch 123' },
    }, 1))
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
    // Detached work never gates the turn's end: the session's turn stays over.
    expect(s.hasActiveBackgroundWork()).toBe(false)
    expect(s.awaitsDaemonTasks).toBe(false)
  })

  it('adopts no more than the daemon\'s own fold counts for the live CLI, newest first', async () => {
    const s = attachedSession(daemonState({
      'old-dead-run': { status: 'running', v: 100, t: 0, isBackgrounded: true },
      'new-run': { status: 'running', v: 800, t: 0, isBackgrounded: true },
      'done-run': { status: 'completed', v: 900, t: 0, isBackgrounded: true },
      'gating-run': { status: 'running', v: 950, t: 0 },
    }, 1))
    await s.adoptDaemonWorkAfterAttach()
    const ids = [...(s as unknown as Internals)._bgTasks.keys()]
    expect(ids).toEqual(['new-run'])
  })

  it('adopts nothing when the daemon gives no live count (an older daemon, or a dead CLI)', async () => {
    const s = attachedSession(daemonState({ 'bash-1': { status: 'running', v: 10, t: 0, isBackgrounded: true } }))
    await s.adoptDaemonWorkAfterAttach()
    expect(s.workOutlivesTurn).toBe(false)
  })

  it('a daemon that could not answer at attach is asked again by the health monitor\'s tick', async () => {
    let answer: DaemonTaskState | null = null
    const s = attachedSession(null)
    ;(s as unknown as Internals)._transport.getState = async () => answer
    runnerSessions().set('attach-adopt-key', s)
    await s.adoptDaemonWorkAfterAttach()
    expect(s.awaitsDaemonTasks).toBe(true)
    expect(sessionRunner.hasWorkOutlivingTurn(SID)).toBe(false)
    // The list is empty, so only the attach's mark makes the tick pull.
    answer = daemonState({ 'bash-1': { status: 'running', v: 10, t: 0, isBackgrounded: true } }, 1)
    await sessionRunner.reconcilePendingBackgroundTasks(SID)
    expect(sessionRunner.hasWorkOutlivingTurn(SID)).toBe(true)
    expect(s.awaitsDaemonTasks).toBe(false)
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

  it('the getState client carries the fold\'s live count of detached work', () => {
    const client = fs.readFileSync(path.join(ROOT, 'src/providers/remote-session-manager.ts'), 'utf8')
    expect(client).toMatch(/liveDetached/)
    expect(client).toMatch(/snap\.cliState !== 'dead'/)
  })
})
