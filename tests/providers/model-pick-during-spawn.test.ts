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
 * Review 3 (2026-12-25): the pick itself was kept for the landing, and a spawn much later adopted
 * it over a model picked since. Only the session is marked now, and the landing reads the record.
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
/** The pid the next spawn lands with: a test that spawns twice tells the two landings apart by it. */
let spawnPid = 4545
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
      return { pid: spawnPid, outputFile: '/tmp/model-spawn.jsonl', fileSize: 0 }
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

import { ClaudeCodeSession, sessionRunner } from '../../src/providers/claude-code-session.js'
import { applySessionEffortChange, applySessionModelChange } from '../../src/core/sessions/session-controls.js'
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

/** What this CLI was told over the control channel, in the order it was told. */
function flags(): unknown[] {
  return writes
    .map((w) => JSON.parse(w) as { request?: { subtype?: string; settings?: unknown } })
    .filter((m) => m.request?.subtype === 'apply_flag_settings')
    .map((m) => m.request!.settings)
}

/** A CLI of `sid` spawned with `model`, as a start or a restart names it; the spawn stays in flight. */
async function spawn(sid: string, model: string): Promise<ClaudeCodeSession> {
  const session = new ClaudeCodeSession(`task-${sid}`, 'Proj', 'claude')
  session.send(
    'a turn', '/tmp', undefined, undefined, model, undefined,
    undefined, undefined, undefined, false, undefined, undefined, undefined,
    undefined, { preassignedSessionId: sid },
  )
  await spawnStarted
  return session
}

/** Start a fresh session on `sid` with the launch model; the spawn stays in flight. */
async function launch(sid: string): Promise<ClaudeCodeSession> {
  await tracker.createSessionRecord(sid, `task-${sid}`, 'Proj', undefined, {
    initialProcessStatus: 'idle', initialStatusReason: 'awaiting_spawn', cliModel: 'opus',
  } as never)
  return spawn(sid, 'opus')
}

/** The spawn in flight lands, and its landing has written the record (the pid it landed with is there). */
async function land(session: ClaudeCodeSession, sid: string): Promise<void> {
  releaseStart!()
  await session.sessionReady
  await vi.waitFor(async () => expect((await tracker.getSessionByClaudeId(sid))?.pid).toBe(spawnPid))
}

// A spawn a test left held ends with it (held-work-released-per-test-guard.test.ts).
afterEach(() => { releaseStart?.(); vi.restoreAllMocks() })

beforeEach(() => {
  writes.length = 0
  releaseStart = null
  spawnPid = 4545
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

  // The effort's tell is judged by the model the session runs: adopted after the effort, a pick
  // from a model that takes no effort to one that does left the CLI without the effort.
  it('adopts the model before an effort picked in the same moment, and tells the CLI in that order', async () => {
    const sid = '42111111-2222-4333-8444-555555555555'
    const session = await launch(sid)
    const picked = (await applySessionModelChange(sid, 'sonnet') as { cliModel: string }).cliModel
    await applySessionEffortChange(sid, 'low')
    await land(session, sid)
    await vi.waitFor(() => expect(flags()).toEqual([{ model: picked }, { effortLevel: 'low' }]))
    session.detach()
  })
})

/**
 * 2026-12-25 (review 3). The model of a pick no CLI answered for was kept until the session's next
 * spawn landed, whatever was picked or put back in between: a running CLI that did not answer the
 * first pick in time, a second pick it took, and the CLI's next start, with the second model,
 * adopted the first one and wrote it to the record as the session's model.
 */
describe('a model picked that no CLI answered for, and the session\'s model changed after it', () => {
  /** A running CLI of `sid`: its first spawn landed, and the model control finds its session object. */
  async function running(sid: string): Promise<ClaudeCodeSession> {
    const session = await launch(sid)
    await land(session, sid)
    vi.spyOn(sessionRunner, 'getOrAttachLiveSession').mockResolvedValue(session as never)
    // The CLI's read-back says the model its record says: it took what it was told.
    vi.spyOn(session, 'refreshAppliedSettings').mockImplementation(async () => ({ model: (await tracker.getSessionByClaudeId(sid))?.cliModel }) as never)
    return session
  }
  /** What the session object does with a pick its CLI answers `took` for: it takes the value first, then asks (applyModel). */
  const answers = (session: ClaudeCodeSession, took: boolean) => async (model: string): Promise<boolean> => {
    (session as unknown as { _cliModel: string })._cliModel = model
    return took
  }
  /** The CLI's next start, which names the record's model as a restart does; it lands with another pid. */
  async function restart(sid: string): Promise<ClaudeCodeSession> {
    writes.length = 0
    armStart()
    spawnPid = 4646
    const next = await spawn(sid, (await tracker.getSessionByClaudeId(sid))!.cliModel!)
    await land(next, sid)
    return next
  }

  it('a second pick the CLI took is the session\'s model after its next start: the first is never adopted over it', async () => {
    const sid = '52111111-2222-4333-8444-555555555555'
    const session = await running(sid)
    const applyModel = vi.spyOn(session, 'applyModel')
    // The running CLI does not answer the first pick in time.
    applyModel.mockImplementationOnce(answers(session, false))
    const first = await applySessionModelChange(sid, 'sonnet') as { cliModel: string; appliedLive: boolean }
    expect(first.appliedLive).toBe(false)
    // It takes the second.
    applyModel.mockImplementationOnce(answers(session, true))
    const second = await applySessionModelChange(sid, 'haiku') as { cliModel: string; appliedLive: boolean }
    expect(second.appliedLive).toBe(true)
    expect(second.cliModel).not.toBe(first.cliModel)
    expect((await tracker.getSessionByClaudeId(sid))?.cliModel).toBe(second.cliModel)
    session.detach()

    const next = await restart(sid)
    // Started with the second pick, the CLI is told nothing, and the record still says it.
    expect(flagModels()).toEqual([])
    expect((await tracker.getSessionByClaudeId(sid))?.cliModel).toBe(second.cliModel)
    next.detach()
  })

  it('a model put back on the record since (a switch back that did not take, a safeguard\'s restore) is not written over either', async () => {
    const sid = '62111111-2222-4333-8444-555555555555'
    const session = await running(sid)
    vi.spyOn(session, 'applyModel').mockImplementationOnce(answers(session, false))
    const first = await applySessionModelChange(sid, 'sonnet') as { cliModel: string }
    expect((await tracker.getSessionByClaudeId(sid))?.cliModel).toBe(first.cliModel)
    // As core/sessions/model-restore.ts keepModel and safeguard-switch.ts write it: the record alone.
    await tracker.updateSessionRecord(sid, { cliModel: 'opus' })
    session.detach()

    const next = await restart(sid)
    expect(flagModels()).toEqual([])
    expect((await tracker.getSessionByClaudeId(sid))?.cliModel).toBe('opus')
    next.detach()
  })

  it('while a pick nobody changed since still reaches the CLI of the next start, when that start named another model', async () => {
    const sid = '72111111-2222-4333-8444-555555555555'
    const session = await running(sid)
    vi.spyOn(session, 'applyModel').mockImplementationOnce(answers(session, false))
    const first = await applySessionModelChange(sid, 'sonnet') as { cliModel: string }
    session.detach()
    // A start that names the launch model again, not the record's.
    writes.length = 0
    armStart()
    spawnPid = 4646
    const next = await spawn(sid, 'opus')
    await land(next, sid)
    await vi.waitFor(() => expect(flagModels()).toEqual([first.cliModel]))
    expect((await tracker.getSessionByClaudeId(sid))?.cliModel).toBe(first.cliModel)
    next.detach()
  })
})
