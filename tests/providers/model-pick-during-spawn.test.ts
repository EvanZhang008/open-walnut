/**
 * A model picked while the session's CLI is still spawning is the session's model once the spawn
 * lands (src/core/sessions/model-held-for-spawn.ts, adoptModelHeldForSpawn in
 * src/providers/claude-code-session.ts).
 *
 * The bug (2026-12-25): the session panel takes a pick the moment the session's id is there,
 * before its CLI runs. applySessionModelChange saved it on the record and answered it as done.
 * The CLI was spawned with the launch model and nothing told it: the pill showed the pick, the
 * session answered on the launch model, and only its next start named the pick. An effort picked
 * in that moment was already adopted by the landing spawn (tests/providers/effort-pick-during-spawn.test.ts).
 *
 * What's real: ClaudeCodeSession.send(), applySessionModelChange, SQLite persistence. What's
 * mocked: the transport (the test controls when the spawn lands and captures what is written to
 * the CLI) and the launch-mode read (it reads this machine's Claude settings). The spawn's arrival
 * is awaited as the event it is (spawnStarted), never on a clock.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-model-spawn'))

const writes: string[] = []
let releaseStart: (() => void) | null = null
/** Resolved by the transport's start: the spawn reached the CLI's door. */
let spawnStarted: Promise<void>
let markStarted: () => void
function armStart(): void {
  spawnStarted = new Promise<void>((resolve) => { markStarted = resolve }) // held-work-ok: a signal the tests wait on (the spawn reached the CLI's door)
}

vi.mock('../../src/providers/session-manager.js', () => ({
  createSessionManager: () => ({
    start: async () => {
      markStarted()
      await new Promise<void>((resolve) => { releaseStart = resolve })
      return { pid: 4545, outputFile: '/tmp/model-spawn.jsonl', fileSize: 0 }
    },
    writeMessage: async (_message: string, opts?: { onDispatch?: () => void }) => { opts?.onDispatch?.(); return true },
    writeRaw: async (json: string) => { writes.push(json); return true },
    writeSyntheticUserEvent: () => {},
    renameForSession: () => {},
    deletePipe: () => {},
    detach: () => {},
    stop: async () => {},
    kill: () => {},
    flushTail: () => {},
    stopTail: () => {},
    hasPipe: true,
    fileSize: 0,
    pid: 4545,
    outputFile: '/tmp/model-spawn.jsonl',
  }),
  registerSessionManager: () => {},
  unregisterSessionManager: () => {},
  getRegisteredSessionManager: () => null,
}))

vi.mock('../../src/providers/claude-launch-mode.js', () => ({
  resolveClaudeLaunchMode: async () => ({ mode: 'default', source: 'engine' }),
}))

import { ClaudeCodeSession } from '../../src/providers/claude-code-session.js'
import { applySessionModelChange } from '../../src/core/sessions/session-controls.js'
import { _resetModelsHeldForSpawnForTesting } from '../../src/core/sessions/model-held-for-spawn.js'
import * as tracker from '../../src/core/session-tracker.js'
// What the spawn's scope step imports lazily (applySpawnClaudeScope), loaded with the test file.
import '../../src/core/task-manager.js'
import '../../src/core/config-manager.js'
import '../../src/core/sessions/claude-plugins-off.js'
import '../../src/providers/claude-scope-settings.js'

/** The models this CLI was told over the control channel. */
function flagModels(): unknown[] {
  return writes
    .map((w) => JSON.parse(w) as { request?: { subtype?: string; settings?: { model?: unknown } } })
    .filter((m) => m.request?.subtype === 'apply_flag_settings' && m.request.settings?.model !== undefined)
    .map((m) => m.request!.settings!.model)
}

/** Start a fresh session on `sid` with the launch model; the spawn stays in flight. */
async function launch(sid: string): Promise<ClaudeCodeSession> {
  await tracker.createSessionRecord(sid, `task-${sid}`, 'Proj', undefined, {
    initialProcessStatus: 'idle', initialStatusReason: 'awaiting_spawn', cliModel: 'opus',
  } as never)
  const session = new ClaudeCodeSession(`task-${sid}`, 'Proj', 'claude')
  session.send(
    'first turn', '/tmp', undefined, undefined, 'opus', undefined,
    undefined, undefined, undefined, false, undefined, undefined, undefined,
    undefined, { preassignedSessionId: sid },
  )
  await spawnStarted
  return session
}

// A spawn a test left held ends with it (held-work-released-per-test-guard.test.ts).
afterEach(() => { releaseStart?.() })

beforeEach(() => {
  writes.length = 0
  releaseStart = null
  _resetModelsHeldForSpawnForTesting()
  armStart()
})

describe('a model picked while the CLI is spawning', () => {
  it('survives the spawn landing and reaches the CLI', async () => {
    const sid = '22111111-2222-4333-8444-555555555555'
    const session = await launch(sid)
    const res = await applySessionModelChange(sid, 'sonnet')
    // No CLI could take it yet: saved, and answered as not applied live.
    expect(res).toMatchObject({ appliedLive: false })
    const picked = (res as { cliModel: string }).cliModel
    expect(picked).toBeTruthy()
    expect((await tracker.getSessionByClaudeId(sid))?.cliModel).toBe(picked)

    releaseStart!()
    await session.sessionReady
    await vi.waitFor(async () => expect((await tracker.getSessionByClaudeId(sid))?.pid).toBe(4545))
    // The spawn's own record write carries the pick, not the launch model.
    expect((await tracker.getSessionByClaudeId(sid))?.cliModel).toBe(picked)
    // The CLI was spawned with the launch model, so it is told.
    await vi.waitFor(() => expect(flagModels()).toEqual([picked]))
    session.detach()
  })

  it('tells the CLI nothing when no model was picked', async () => {
    const sid = '32111111-2222-4333-8444-555555555555'
    const session = await launch(sid)
    const tell = vi.spyOn(session as unknown as { sendFlagSettings: () => Promise<boolean> }, 'sendFlagSettings')
    releaseStart!()
    await session.sessionReady
    // The landing decides what it tells its CLI before it writes the record: once the pid is there, it has.
    await vi.waitFor(async () => expect((await tracker.getSessionByClaudeId(sid))?.pid).toBe(4545))
    expect(tell).not.toHaveBeenCalled()
    expect(flagModels()).toEqual([])
    session.detach()
  })
})
