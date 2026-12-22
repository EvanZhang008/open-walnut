/**
 * respawnOnNewCli: moving an idle session onto an updated Claude Code (sessions/endpoint-wait.ts, an
 * 'outdated' wait) never cuts anything. By this server's view and the daemon's: no turn, no line on its
 * way, no prompt, no work that outlives the turn, the work that began before this server attached included.
 * A process that is gone is started; one the daemon cannot speak for is left alone and asked again.
 * Spies only: no spawn, no signal, no network.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-respawn-new-cli'))
const records = new Map<string, Record<string, unknown>>()
vi.mock('../../src/core/session-tracker.js', () => ({
  getSessionByClaudeId: vi.fn(async (sid: string) => records.get(sid) ?? null),
  getSessionsForTask: vi.fn(async () => []),
  updateSessionRecord: vi.fn(async (sid: string, patch: Record<string, unknown>) => Object.assign(records.get(sid) ?? {}, patch)),
}))
vi.mock('../../src/core/config-manager.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()), getConfig: vi.fn(async () => ({})),
}))

import { ClaudeCodeSession, sessionRunner } from '../../src/providers/claude-code-session.js'
import { RemoteSessionManager } from '../../src/providers/remote-session-manager.js'

const SID = '5f000000-0000-4000-8000-0000000000a1'
const runner = sessionRunner as unknown as { sessions: Map<string, ClaudeCodeSession>; isSessionStillAlive: (r: unknown) => Promise<boolean> }
let stops: ReturnType<typeof vi.spyOn>
let sends: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  records.clear()
  runner.sessions.clear()
  records.set(SID, { claudeSessionId: SID, taskId: 'task-1', cwd: '/work', process_status: 'error', mode: 'bypass' })
  vi.spyOn(runner, 'isSessionStillAlive').mockResolvedValue(false)
  stops = vi.spyOn(ClaudeCodeSession.prototype, 'gracefulStop').mockResolvedValue(undefined as never)
  sends = vi.spyOn(ClaudeCodeSession.prototype, 'send').mockImplementation(((...args: unknown[]) => {
    (args[13] as ((ok: boolean) => void) | undefined)?.(true)
  }) as never)
})
afterEach(() => { vi.restoreAllMocks(); runner.sessions.clear() })

/** A wrapper on a process, with what its host's daemon answers. */
function live(opts: { nothingToCut?: boolean; attach?: { adopt: boolean; ids: string[] } } = {}): ClaudeCodeSession {
  const s = ClaudeCodeSession.forResume(records.get(SID) as never, 'claude')
  const inner = s as unknown as Record<string, unknown>
  inner._transport = {
    nothingToCut: async () => opts.nothingToCut ?? true,
    getAttachState: async () => ({ answered: true, state: { tasks: {} }, liveDetachedIds: opts.attach?.ids ?? [] }),
  }
  inner._adoptDaemonTasks = opts.attach?.adopt ?? false
  runner.sessions.set('task-1', s)
  return s
}

describe('respawnOnNewCli', () => {
  it('respawns an idle session, as a step of Walnut, never a person\'s restart', async () => {
    live()
    expect(await sessionRunner.respawnOnNewCli(SID)).toBe(true)
    expect(stops).toHaveBeenCalledTimes(1)
    expect(sends).toHaveBeenCalledTimes(1)
    expect(records.get(SID)).toMatchObject({ process_status: 'idle', status_changed_by: 'system' })
  })

  it('starts a session whose process is gone', async () => {
    expect(await sessionRunner.respawnOnNewCli(SID)).toBe(true)
    expect(sends).toHaveBeenCalledTimes(1)
  })

  it('gives way to what the daemon still sees in the process', async () => {
    live({ nothingToCut: false })
    expect(await sessionRunner.respawnOnNewCli(SID)).toBe(false)
    expect(stops).not.toHaveBeenCalled()
    expect(sends).not.toHaveBeenCalled()
  })

  it('reads the work that began before this server attached, before it decides', async () => {
    live({ attach: { adopt: true, ids: ['bg-1'] } })
    expect(await sessionRunner.respawnOnNewCli(SID)).toBe(false)
    expect(stops).not.toHaveBeenCalled()
  })

  it('never touches an ACP session or one with no record', async () => {
    records.set(SID, { ...records.get(SID)!, engine: 'codex' })
    expect(await sessionRunner.respawnOnNewCli(SID)).toBe(false)
    expect(await sessionRunner.respawnOnNewCli('5f000000-0000-4000-8000-0000000000ff')).toBe(false)
    expect(stops).not.toHaveBeenCalled()
  })
})

describe('the daemon\'s word on stopping a process', () => {
  const ask = async (reply: Record<string, unknown> | Error, connected = true): Promise<boolean> => {
    const conn = { send: async () => { if (reply instanceof Error) throw reply; return reply } }
    const self = { _sid: SID, _bindsPending: 0, _startRefused: false, ensureConnected: async () => { if (!connected) throw new Error('no link'); return conn } }
    return RemoteSessionManager.prototype.nothingToCut.call(self as never)
  }
  const quiet = { turnActive: false, lineAwaitingAnswer: false, promptOpen: false }
  it.each([
    ['idle', { ok: true, alive: true, quiet, protection: { source: null } }, true],
    ['only a cron armed', { ok: true, alive: true, quiet, protection: { source: 'cron' } }, true],
    ['dead', { ok: true, alive: false }, true],
    ['not held at all', { ok: true, snapshotAvailable: false }, true],
    ['background work', { ok: true, alive: true, quiet, protection: { source: 'bg' } }, false],
    ['a team beside a cron', { ok: true, alive: true, quiet, protection: { source: 'cron' }, snapshot: { teamActive: true } }, false],
    ['a task beside a cron', { ok: true, alive: true, quiet, protection: { source: 'cron' }, taskState: { derivedRunning: true } }, false],
    ['a turn open', { ok: true, alive: true, quiet: { ...quiet, turnActive: true } }, false],
    ['a line waiting', { ok: true, alive: true, quiet: { ...quiet, lineAwaitingAnswer: true } }, false],
    ['a prompt open', { ok: true, alive: true, quiet: { ...quiet, promptOpen: true } }, false],
    ['an older daemon', { ok: true, alive: true }, false],
    ['a refusal', { ok: false, error: 'x' }, false],
  ] as const)('%s', async (_name, reply, want) => { expect(await ask(reply as never)).toBe(want) })
  it('a start that never bound a session has nothing to cut; one still on its way may', async () => {
    const say = (self: Record<string, unknown>): Promise<boolean> => RemoteSessionManager.prototype.nothingToCut.call({ ensureConnected: async () => { throw new Error('no link') }, ...self } as never)
    expect(await say({ _sid: null, _bindsPending: 0, _startRefused: false })).toBe(true)
    expect(await say({ _sid: SID, _bindsPending: 0, _startRefused: true })).toBe(true)
    expect(await say({ _sid: null, _bindsPending: 1, _startRefused: false })).toBe(false)
  })
  it('no link or no answer is no yes', async () => {
    expect(await ask({ ok: true, alive: false }, false)).toBe(false)
    expect(await ask(new Error('gone'))).toBe(false)
  })
})
