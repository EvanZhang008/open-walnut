/**
 * A permission mode saved on a session's record before any CLI of it could be told is the mode
 * that session runs in: its record keeps it, and the next CLI that can be told is told it
 * (src/core/sessions/untold-mode.ts, settleUntoldMode in src/providers/claude-code-session.ts).
 *
 * The bug (2026-12-25, a side chat set to Plan 40 ms after it was made): the
 * change was saved on the record and answered as done, no CLI existed to tell,
 * and the spawning instance's record writes (its landing, then every status
 * commit and turn end) put the launch mode back. The CLI ran the launch mode
 * for its whole life: a session set to "ask me each step" did not ask.
 *
 * What's real: ClaudeCodeSession.send(), changeSessionMode (what the mode
 * PATCH runs), the runner's changePermissionMode, SQLite persistence. What's
 * mocked: the transport (the test controls when the spawn lands or fails,
 * captures what is written to the CLI and answers as the CLI would), the cwd
 * pre-flight and the launch-mode read.
 *
 * The rule the cases hold together: only a mark is kept, never a mode, and the mode told is
 * always the one the record says then. The mark goes only by the CLI's own answer (it took the
 * record's mode, or it runs and did not, and the record follows it); it outlives a start that
 * fails and a CLI that ends before it answers.
 *
 * Every wait is on the event itself (the spawn at the CLI's door, the landing's
 * record write, the kept store work), never on a clock.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-mode-spawn'))

const writes: string[] = []
/** The arguments each CLI was started with. */
const startArgs: string[][] = []
let releaseStart: (() => void) | null = null
let failStart: ((err: Error) => void) | null = null
/** Resolved by the transport's start: the spawn reached the CLI's door. */
let spawnStarted: Promise<void>
let markStarted: () => void
function armStart(): void {
  spawnStarted = new Promise<void>((resolve) => { markStarted = resolve }) // held-work-ok: a signal the tests wait on (the spawn reached the CLI's door)
}

vi.mock('../../src/providers/session-manager.js', () => ({
  createSessionManager: () => ({
    start: async (opts: { args: string[] }) => {
      startArgs.push([...opts.args])
      markStarted()
      await new Promise<void>((resolve, reject) => { releaseStart = resolve; failStart = reject })
      return { pid: 4545, outputFile: '/tmp/mode-spawn.jsonl', fileSize: 0 }
    },
    interrupt: async () => {},
    writeMessage: async (_message: string, opts?: { onDispatch?: () => void }) => { opts?.onDispatch?.(); return true },
    writeRaw: async (json: string) => { writes.push(json); return true },
    setMode: async () => true,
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
    outputFile: '/tmp/mode-spawn.jsonl',
  }),
  registerSessionManager: () => {},
  unregisterSessionManager: () => {},
  getRegisteredSessionManager: () => null,
}))

type Launch = { mode: string; source: string; cli?: string; degraded?: true }
const ENGINE_DEFAULT: Launch = { mode: 'default', source: 'engine' }
/** What a start that names no mode reads on its host; a test may hold the read back. */
let readLaunch: () => Promise<Launch> = async () => ENGINE_DEFAULT
vi.mock('../../src/providers/claude-launch-mode.js', () => ({
  resolveClaudeLaunchMode: () => readLaunch(),
}))
const refreshed = vi.hoisted(() => vi.fn())
vi.mock('../../src/core/hosts/host-readiness.js', async (orig) => ({ ...await orig<object>(), refreshHostReadiness: refreshed }))

import { ClaudeCodeSession, launchModeForStart, resumeModeFor, sessionRunner } from '../../src/providers/claude-code-session.js'
import { markModeUntold, modeIsUntold, resetUntoldModesForTesting } from '../../src/core/sessions/untold-mode.js'
import { changeSessionMode } from '../../src/core/sessions/session-lifecycle.js'
import * as tracker from '../../src/core/session-tracker.js'
import { keptWork } from '../../src/lib/kept-work.js'
import type { SessionMode } from '../../src/core/types.js'
// What the spawn's scope step imports lazily (applySpawnClaudeScope), loaded with the test file.
import '../../src/core/task-manager.js'
import '../../src/core/config-manager.js'
import '../../src/core/sessions/claude-plugins-off.js'
import '../../src/providers/claude-scope-settings.js'

interface ModeRequest { id: string; mode: string }

/** The permission modes this CLI was told over the control channel, in the CLI's words. */
function modeRequests(): ModeRequest[] {
  return writes
    .map((w) => JSON.parse(w) as { request_id?: string; request?: { subtype?: string; mode?: string } })
    .filter((m) => m.request?.subtype === 'set_permission_mode')
    .map((m) => ({ id: m.request_id!, mode: m.request!.mode! }))
}

/** A line the CLI writes on its stream. */
function feed(session: ClaudeCodeSession, line: unknown): void {
  (session as unknown as { handleStreamLine(line: string): void }).handleStreamLine(JSON.stringify(line))
}

/** The permission mode the last CLI was started in, in the CLI's words. */
function startedIn(): string | undefined {
  const args = startArgs[startArgs.length - 1] ?? []
  const at = args.indexOf('--permission-mode')
  return at >= 0 ? args[at + 1] : undefined
}

/** The CLI's answer to a mode request: `mode` is what it says it runs in now. */
function answer(session: ClaudeCodeSession, req: ModeRequest, mode: string | undefined): void {
  feed(session, {
    type: 'control_response',
    response: { subtype: 'success', request_id: req.id, response: mode ? { mode } : {} },
  })
}

/** The CLI answers a mode request with an error. */
function fail(session: ClaudeCodeSession, req: ModeRequest): void {
  feed(session, { type: 'control_response', response: { subtype: 'error', request_id: req.id, error: 'not now' } })
}

/** The modes this CLI was told so far, in the CLI's words. */
const told = (): string[] => modeRequests().map((r) => r.mode)

/** Everything a mode change set off and nobody awaited (its live apply) has ended. */
async function storeWorkDone(): Promise<void> {
  const w = keptWork('storeWork')
  while (w.running.size > 0) await Promise.allSettled([...w.running])
}

const rowOf = async (sid: string) => (await tracker.getSessionByClaudeId(sid))!
const runnerSessions = (sessionRunner as unknown as { sessions: Map<string, ClaudeCodeSession> }).sessions

/** A fresh session on `sid` in `mode`; its spawn stays in flight until releaseStart. */
async function spawn(sid: string, mode: SessionMode, opts: { inRunner?: boolean } = {}): Promise<ClaudeCodeSession> {
  const session = new ClaudeCodeSession(`task-${sid}`, 'Proj', 'claude')
  // As the runner holds every session it starts, from before its spawn goes out.
  if (opts.inRunner) runnerSessions.set(`task-${sid}`, session)
  session.send(
    'first turn', '/tmp', undefined, mode, 'opus', undefined,
    undefined, undefined, undefined, false, undefined, undefined, undefined,
    undefined, { preassignedSessionId: sid },
  )
  await spawnStarted
  return session
}

/** The record of a session on `sid`, as its start path makes it before any CLI exists. */
async function seed(sid: string, mode: SessionMode, status: 'idle' | 'stopped' = 'idle'): Promise<void> {
  await tracker.createSessionRecord(sid, `task-${sid}`, 'Proj', undefined, {
    initialProcessStatus: status, ...(status === 'idle' ? { initialStatusReason: 'awaiting_spawn' } : {}),
    cliModel: 'opus', mode, modeChosen: true,
  } as never)
}

async function launch(sid: string, mode: SessionMode, opts: { inRunner?: boolean } = {}): Promise<ClaudeCodeSession> {
  await seed(sid, mode)
  return spawn(sid, mode, opts)
}

/**
 * The spawn lands and its record write is on the row. Never a wait for all store work here: the
 * telling of a marked mode stays open until the CLI answers.
 */
async function land(session: ClaudeCodeSession, sid: string): Promise<void> {
  releaseStart!()
  await session.sessionReady
  await vi.waitFor(async () => expect((await rowOf(sid)).pid).toBe(4545))
}

/** Lets a status commit a test holds back go on. */
let openStatusCommits: (() => void) | null = null

// A spawn or a status commit a test left held ends with it (held-work-released-per-test-guard.test.ts).
afterEach(() => {
  releaseStart?.()
  openStatusCommits?.()
  openStatusCommits = null
  runnerSessions.clear()
})

/** What the tests reach into of a session: its status commits, its mode as held, its CLI's end. */
interface SessionInside {
  _statusCommit: Promise<void>
  _mode: SessionMode
  _modeUnverified: boolean
  emitStatusChanged(phase: string): void
  handleQuietProcessExit(): void
  persistSessionRecord(sid: string): Promise<void>
}
const inside = (session: ClaudeCodeSession): SessionInside => session as unknown as SessionInside

/**
 * Queue a status commit of `session` behind one that does not end until openStatusCommits():
 * it carries what the session was when it was queued, and writes later.
 */
function queueHeldStatusCommit(session: ClaudeCodeSession): void {
  inside(session)._statusCommit = new Promise<void>((resolve) => { openStatusCommits = resolve }) // held-work-ok: released by the test, and by afterEach when it fails first
  inside(session).emitStatusChanged('IN_PROGRESS')
}

beforeEach(() => {
  readLaunch = async () => ENGINE_DEFAULT
  writes.length = 0
  startArgs.length = 0
  releaseStart = null
  failStart = null
  resetUntoldModesForTesting()
  armStart()
})

describe('a permission mode saved before a CLI of the session could be told', () => {
  it.each([
    ['an instance the runner holds', true],
    ['an instance the runner does not hold', false],
  ])('survives the spawn landing and reaches the CLI (%s)', async (_what, inRunner) => {
    const sid = inRunner ? '21111111-3333-4333-8444-555555555555' : '22111111-3333-4333-8444-555555555555'
    const session = await launch(sid, 'default', { inRunner })

    const updated = await changeSessionMode(await rowOf(sid), sid, 'plan')
    expect(updated.mode).toBe('plan')
    await storeWorkDone()
    // No CLI exists yet: nothing is written to it, the pick waits for the landing.
    expect(told()).toEqual([])

    await land(session, sid)
    // The landing's record writes left the pick on the row.
    expect((await rowOf(sid)).mode).toBe('plan')
    // The CLI was spawned in the launch mode, so it is told, once.
    await vi.waitFor(() => expect(told()).toEqual(['plan']))
    // Until it answers, the instance says what the CLI runs in.
    expect(session.mode).toBe('default')

    answer(session, modeRequests()[0]!, 'plan')
    await vi.waitFor(() => expect(session.mode).toBe('plan'))
    await storeWorkDone()
    expect((await rowOf(sid)).mode).toBe('plan')
    expect(modeIsUntold(sid)).toBe(false)
    expect(told()).toEqual(['plan'])
    session.detach()
  })

  it('a pick the CLI does not take leaves the row saying what the CLI runs in', async () => {
    const sid = '31111111-3333-4333-8444-555555555555'
    const session = await launch(sid, 'default')
    await changeSessionMode(await rowOf(sid), sid, 'bypass')
    await storeWorkDone()

    await land(session, sid)
    await vi.waitFor(() => expect(told()).toEqual(['bypassPermissions']))
    expect((await rowOf(sid)).mode).toBe('bypass')

    // The CLI answers with the mode it kept.
    answer(session, modeRequests()[0]!, 'default')
    await vi.waitFor(async () => expect((await rowOf(sid)).mode).toBe('default'))
    await storeWorkDone()
    expect(session.mode).toBe('default')
    expect(modeIsUntold(sid)).toBe(false)
    session.detach()
  })

  it('tells the CLI nothing when nobody picked a mode', async () => {
    const sid = '41111111-3333-4333-8444-555555555555'
    const session = await launch(sid, 'accept')
    await land(session, sid)
    await storeWorkDone()
    expect(told()).toEqual([])
    expect((await rowOf(sid)).mode).toBe('accept')
    session.detach()
  })

  it('a pick of the very mode the start names is still the CLI\'s to answer for', async () => {
    const sid = '42111111-3333-4333-8444-555555555555'
    const session = await launch(sid, 'accept')
    await changeSessionMode(await rowOf(sid), sid, 'accept')
    await storeWorkDone()
    await land(session, sid)
    await vi.waitFor(() => expect(told()).toEqual(['acceptEdits']))
    answer(session, modeRequests()[0]!, 'acceptEdits')
    await vi.waitFor(() => expect(modeIsUntold(sid)).toBe(false))
    await storeWorkDone()
    expect((await rowOf(sid)).mode).toBe('accept')
    expect(told()).toEqual(['acceptEdits'])
    session.detach()
  })

  it('the last pick made during the spawn is the one the CLI is told', async () => {
    const sid = '51111111-3333-4333-8444-555555555555'
    const session = await launch(sid, 'default', { inRunner: true })
    await changeSessionMode(await rowOf(sid), sid, 'plan')
    await changeSessionMode(await rowOf(sid), sid, 'accept')
    await storeWorkDone()

    await land(session, sid)
    await vi.waitFor(() => expect(told()).toEqual(['acceptEdits']))
    answer(session, modeRequests()[0]!, 'acceptEdits')
    await vi.waitFor(() => expect(session.mode).toBe('accept'))
    await storeWorkDone()
    expect((await rowOf(sid)).mode).toBe('accept')
    expect(told()).toEqual(['acceptEdits'])
    session.detach()
  })

  it('a newer pick the CLI took while the first was unanswered is the one on the row', async () => {
    const sid = '81111111-3333-4333-8444-555555555555'
    const session = await launch(sid, 'default', { inRunner: true })
    await changeSessionMode(await rowOf(sid), sid, 'plan')
    await storeWorkDone()
    await land(session, sid)
    await vi.waitFor(() => expect(told()).toEqual(['plan']))

    // The CLI is up now: a second pick goes to it at once, behind the first.
    await changeSessionMode(await rowOf(sid), sid, 'accept')
    await vi.waitFor(() => expect(told()).toEqual(['plan', 'acceptEdits']))
    const [first, second] = modeRequests()
    // It did not take the first, and took the second.
    answer(session, first!, 'default')
    answer(session, second!, 'acceptEdits')
    await vi.waitFor(() => expect(session.mode).toBe('accept'))
    await storeWorkDone()
    expect((await rowOf(sid)).mode).toBe('accept')
    expect(modeIsUntold(sid)).toBe(false)
    session.detach()
  })

  it('an older request that fails late never takes a newer pick back', async () => {
    const sid = '82111111-3333-4333-8444-555555555555'
    const session = await launch(sid, 'default', { inRunner: true })
    await changeSessionMode(await rowOf(sid), sid, 'plan')
    await storeWorkDone()
    await land(session, sid)
    await vi.waitFor(() => expect(told()).toEqual(['plan']))

    await changeSessionMode(await rowOf(sid), sid, 'accept')
    await vi.waitFor(() => expect(told()).toEqual(['plan', 'acceptEdits']))
    const [first, second] = modeRequests()
    // The newer one is answered first; the older one fails after it.
    answer(session, second!, 'acceptEdits')
    await vi.waitFor(() => expect(session.mode).toBe('accept'))
    fail(session, first!)
    await storeWorkDone()
    expect((await rowOf(sid)).mode).toBe('accept')
    expect(session.mode).toBe('accept')
    expect(modeIsUntold(sid)).toBe(false)
    // Plan was never told again.
    expect(told().filter((m) => m === 'plan')).toHaveLength(1)
    session.detach()
  })

  it('the CLI naming another mode while the pick is unanswered does not write over it', async () => {
    const sid = '91111111-3333-4333-8444-555555555555'
    const session = await launch(sid, 'default')
    await changeSessionMode(await rowOf(sid), sid, 'plan')
    await storeWorkDone()
    await land(session, sid)
    await vi.waitFor(() => expect(told()).toEqual(['plan']))

    // Its own settings picked another mode as it started.
    feed(session, { type: 'system', subtype: 'status', session_id: sid, permissionMode: 'acceptEdits' })
    await vi.waitFor(() => expect(session.mode).toBe('accept'))
    answer(session, modeRequests()[0]!, 'plan')
    await vi.waitFor(() => expect(session.mode).toBe('plan'))
    await storeWorkDone()
    expect((await rowOf(sid)).mode).toBe('plan')
    session.detach()
  })

  it('a mode line of the CLI that arrives before the landing does not write over the pick', async () => {
    const sid = '92111111-3333-4333-8444-555555555555'
    const session = await launch(sid, 'default')
    await changeSessionMode(await rowOf(sid), sid, 'plan')
    await storeWorkDone()

    // The CLI's first lines can be read before the start's answer is.
    feed(session, { type: 'system', subtype: 'status', session_id: sid, permissionMode: 'acceptEdits' })
    await vi.waitFor(() => expect(session.mode).toBe('accept'))
    await storeWorkDone()
    expect((await rowOf(sid)).mode).toBe('plan')
    expect(told()).toEqual([])

    await land(session, sid)
    await vi.waitFor(() => expect(told()).toEqual(['plan']))
    expect((await rowOf(sid)).mode).toBe('plan')
    answer(session, modeRequests()[0]!, 'plan')
    await vi.waitFor(() => expect(session.mode).toBe('plan'))
    await storeWorkDone()
    expect((await rowOf(sid)).mode).toBe('plan')
    session.detach()
  })

  it('a pick a live CLI took leaves no mark: the next start is told nothing', async () => {
    const sid = '61111111-3333-4333-8444-555555555555'
    const first = await launch(sid, 'default', { inRunner: true })
    await land(first, sid)

    await changeSessionMode(await rowOf(sid), sid, 'accept')
    await vi.waitFor(() => expect(told()).toEqual(['acceptEdits']))
    answer(first, modeRequests()[0]!, 'acceptEdits')
    await vi.waitFor(() => expect(first.mode).toBe('accept'))
    await storeWorkDone()
    expect(modeIsUntold(sid)).toBe(false)
    expect(told()).toEqual(['acceptEdits'])
    first.detach()
    runnerSessions.clear()

    // The session starts again, in the mode it was left in.
    writes.length = 0
    armStart()
    const second = await spawn(sid, 'accept')
    await land(second, sid)
    await storeWorkDone()
    expect(told()).toEqual([])
    second.detach()
  })

  it('a mode a caller got confirmed before saving it ends an older mark', async () => {
    const sid = '62111111-3333-4333-8444-555555555555'
    const session = await launch(sid, 'default', { inRunner: true })
    await land(session, sid)
    // A pick saved while no CLI of the session could be reached.
    await tracker.updateSessionRecord(sid, { mode: 'plan' })
    markModeUntold(sid)

    // A caller that saves only what the CLI confirmed (a recovery).
    const applying = sessionRunner.changePermissionMode(sid, 'default')
    await vi.waitFor(() => expect(told()).toEqual(['default']))
    answer(session, modeRequests()[0]!, 'default')
    expect(await applying).toBe('applied')
    expect(modeIsUntold(sid)).toBe(false)
    await storeWorkDone()
    // The older pick is never told behind it.
    expect(told()).toEqual(['default'])
    session.detach()
  })

  it('the mode told is the one the record says then, never an older pick', async () => {
    const sid = 'a1111111-3333-4333-8444-555555555555'
    await seed(sid, 'default', 'stopped')
    // Picked while the session was not running: saved, and marked for its next start.
    await changeSessionMode(await rowOf(sid), sid, 'bypass')
    await storeWorkDone()
    // A newer mode named some other way (a plan's execution names its own), and a start in it.
    await tracker.updateSessionRecord(sid, { mode: 'accept' })
    const session = await spawn(sid, 'accept')
    await land(session, sid)
    // Never switched to the older, looser pick: the CLI answers for the record's mode.
    await vi.waitFor(() => expect(told()).toEqual(['acceptEdits']))
    answer(session, modeRequests()[0]!, 'acceptEdits')
    await vi.waitFor(() => expect(modeIsUntold(sid)).toBe(false))
    await storeWorkDone()
    expect(told()).toEqual(['acceptEdits'])
    expect(session.mode).toBe('accept')
    expect((await rowOf(sid)).mode).toBe('accept')
    session.detach()
  })

  it('a stricter mode picked while a resume is being prepared is the mode its CLI starts in', async () => {
    const sid = 'b1111111-3333-4333-8444-555555555555'
    await seed(sid, 'bypass', 'stopped')
    // The runner holds the resume's instance before its start goes out; the mode it starts in
    // was read from the record before the pick.
    const session = ClaudeCodeSession.forResume(await rowOf(sid), 'claude')
    runnerSessions.set(`task-${sid}`, session)
    await changeSessionMode(await rowOf(sid), sid, 'plan')
    await storeWorkDone()
    expect(told()).toEqual([])

    // No line with it: a resume that carries one first asks its host for the transcript.
    session.send('', '/tmp', sid, 'bypass', 'opus')
    await spawnStarted
    // Never a first turn in the looser launch mode: the CLI is started in the pick.
    expect(startedIn()).toBe('plan')
    expect(session.mode).toBe('plan')
    releaseStart!()
    await vi.waitFor(async () => expect((await rowOf(sid)).pid).toBe(4545))
    // And answers for it itself.
    await vi.waitFor(() => expect(told()).toEqual(['plan']))
    answer(session, modeRequests()[0]!, 'plan')
    await vi.waitFor(() => expect(modeIsUntold(sid)).toBe(false))
    await storeWorkDone()
    expect((await rowOf(sid)).mode).toBe('plan')
    session.detach()
  })

  it('a looser mode picked while a resume is being prepared is told to the CLI that resume starts', async () => {
    const sid = 'b2111111-3333-4333-8444-555555555555'
    await seed(sid, 'plan', 'stopped')
    const session = ClaudeCodeSession.forResume(await rowOf(sid), 'claude')
    runnerSessions.set(`task-${sid}`, session)
    await changeSessionMode(await rowOf(sid), sid, 'accept')
    await storeWorkDone()
    expect(told()).toEqual([])

    session.send('', '/tmp', sid, 'plan', 'opus')
    await spawnStarted
    expect(startedIn()).toBe('plan')
    releaseStart!()
    await vi.waitFor(async () => expect((await rowOf(sid)).pid).toBe(4545))
    await vi.waitFor(() => expect(told()).toEqual(['acceptEdits']))
    expect((await rowOf(sid)).mode).toBe('accept')
    expect(session.mode).toBe('plan')
    answer(session, modeRequests()[0]!, 'acceptEdits')
    await vi.waitFor(() => expect(session.mode).toBe('accept'))
    await storeWorkDone()
    expect((await rowOf(sid)).mode).toBe('accept')
    session.detach()
  })

  it('a Stop before the CLI answered keeps the pick: the next start begins in it, whatever mode it names', async () => {
    const sid = 'c1111111-3333-4333-8444-555555555555'
    const session = await launch(sid, 'bypass', { inRunner: true })
    await changeSessionMode(await rowOf(sid), sid, 'plan')
    await storeWorkDone()
    await land(session, sid)
    await vi.waitFor(() => expect(told()).toEqual(['plan']))

    await session.stopProcess({ by: 'human', why: 'asked' })
    await storeWorkDone()
    // Not taken back to the launch mode: the stopped session's record still says the pick.
    expect((await rowOf(sid)).process_status).toBe('stopped')
    expect((await rowOf(sid)).mode).toBe('plan')
    expect(modeIsUntold(sid)).toBe(true)
    session.detach()
    runnerSessions.clear()

    // Its next start names the old, looser mode (a caller that read the record before the pick).
    writes.length = 0
    armStart()
    const next = await spawn(sid, 'bypass')
    expect(startedIn()).toBe('plan')
    await land(next, sid)
    await vi.waitFor(() => expect(told()).toEqual(['plan']))
    answer(next, modeRequests()[0]!, 'plan')
    await vi.waitFor(() => expect(modeIsUntold(sid)).toBe(false))
    await storeWorkDone()
    expect((await rowOf(sid)).mode).toBe('plan')
    expect(next.mode).toBe('plan')
    next.detach()
  })

  it('a start that fails leaves the pick on the record, and the retry begins in it', async () => {
    const sid = 'd1111111-3333-4333-8444-555555555555'
    const session = await launch(sid, 'default')
    await changeSessionMode(await rowOf(sid), sid, 'plan')
    await storeWorkDone()

    failStart!(new Error('host unreachable'))
    // The failed start's own status write is on the row, and did not take the pick back.
    await vi.waitFor(async () => expect(['error', 'stopped']).toContain((await rowOf(sid)).process_status))
    await storeWorkDone()
    expect((await rowOf(sid)).mode).toBe('plan')
    expect(modeIsUntold(sid)).toBe(true)
    session.detach()

    // The retry names the launch mode again.
    armStart()
    const retry = await spawn(sid, 'default')
    expect(startedIn()).toBe('plan')
    await land(retry, sid)
    await vi.waitFor(() => expect(told()).toEqual(['plan']))
    answer(retry, modeRequests()[0]!, 'plan')
    await vi.waitFor(() => expect(modeIsUntold(sid)).toBe(false))
    await storeWorkDone()
    expect((await rowOf(sid)).mode).toBe('plan')
    retry.detach()
  })

  it('an instance held as not running whose CLI lives is still told a pick', async () => {
    const sid = 'e1111111-3333-4333-8444-555555555555'
    const session = await launch(sid, 'default', { inRunner: true })
    await land(session, sid)
    await storeWorkDone()
    // A start whose outcome was never learned, a stop its process outlived: the instance says
    // it has no running CLI, and the CLI is there.
    ;(session as unknown as { _active: boolean })._active = false

    await changeSessionMode(await rowOf(sid), sid, 'plan')
    await vi.waitFor(() => expect(told()).toEqual(['plan']))
    answer(session, modeRequests()[0]!, 'plan')
    await vi.waitFor(() => expect(session.mode).toBe('plan'))
    await storeWorkDone()
    expect((await rowOf(sid)).mode).toBe('plan')
    expect(modeIsUntold(sid)).toBe(false)
    session.detach()
  })

  it('a pick such a CLI did not answer is told again when the CLI next names its mode', async () => {
    const sid = 'e2111111-3333-4333-8444-555555555555'
    const session = await launch(sid, 'default', { inRunner: true })
    await land(session, sid)
    await storeWorkDone()
    ;(session as unknown as { _active: boolean })._active = false

    await changeSessionMode(await rowOf(sid), sid, 'plan')
    await vi.waitFor(() => expect(told()).toEqual(['plan']))
    fail(session, modeRequests()[0]!)
    await storeWorkDone()
    // Nothing says the CLI runs: the record keeps the pick, for whichever CLI is told next.
    expect((await rowOf(sid)).mode).toBe('plan')
    expect(modeIsUntold(sid)).toBe(true)
    expect(told()).toEqual(['plan'])

    // It lives after all: its next turn's first line names the mode it runs in.
    feed(session, { type: 'system', subtype: 'status', session_id: sid, permissionMode: 'default' })
    await vi.waitFor(() => expect(told()).toEqual(['plan', 'plan']))
    answer(session, modeRequests()[1]!, 'plan')
    await vi.waitFor(() => expect(session.mode).toBe('plan'))
    await storeWorkDone()
    expect((await rowOf(sid)).mode).toBe('plan')
    expect(modeIsUntold(sid)).toBe(false)
    session.detach()
  })

  it.each([
    ['while the pick is still unanswered', false],
    ['after the CLI took the pick', true],
  ])('a status write queued before the pick never puts the old mode back (%s)', async (_when, answeredFirst) => {
    const sid = answeredFirst ? 'f2111111-3333-4333-8444-555555555555' : 'f1111111-3333-4333-8444-555555555555'
    const session = await launch(sid, 'bypass', { inRunner: true })
    await land(session, sid)
    await storeWorkDone()
    // A turn just ended: its status write waits its turn, queued while the session ran bypass.
    queueHeldStatusCommit(session)

    await changeSessionMode(await rowOf(sid), sid, 'plan')
    await vi.waitFor(() => expect(told()).toEqual(['plan']))
    if (answeredFirst) {
      answer(session, modeRequests()[0]!, 'plan')
      await vi.waitFor(() => expect(session.mode).toBe('plan'))
    }
    // The queued write lands only now, after the pick's own.
    openStatusCommits!()
    await inside(session)._statusCommit
    expect((await rowOf(sid)).mode).toBe('plan')
    if (!answeredFirst) {
      answer(session, modeRequests()[0]!, 'plan')
      await vi.waitFor(() => expect(session.mode).toBe('plan'))
    }
    await storeWorkDone()
    expect((await rowOf(sid)).mode).toBe('plan')
    // The CLI was never told the old mode again.
    expect(told()).toEqual(['plan'])
    expect(modeIsUntold(sid)).toBe(false)
    session.detach()
  })

  it('a Restart while the CLI\'s answer is awaited keeps the pick: the new CLI starts in it', async () => {
    const sid = 'f3111111-3333-4333-8444-555555555555'
    const session = await launch(sid, 'bypass', { inRunner: true })
    await changeSessionMode(await rowOf(sid), sid, 'plan')
    await storeWorkDone()
    await land(session, sid)
    await vi.waitFor(() => expect(told()).toEqual(['plan']))

    // A Restart's first step: the requests the old CLI has not answered end, then it is stopped.
    // The instance still holds it as running.
    await session.gracefulStop()
    await storeWorkDone()
    expect((await rowOf(sid)).mode).toBe('plan')
    expect(modeIsUntold(sid)).toBe(true)

    // The restart reads the mode it names from a record read before the pick.
    writes.length = 0
    armStart()
    session.send('', '/tmp', sid, 'bypass', 'opus')
    await spawnStarted
    expect(startedIn()).toBe('plan')
    releaseStart!()
    await vi.waitFor(() => expect(told()).toEqual(['plan']))
    answer(session, modeRequests()[0]!, 'plan')
    await vi.waitFor(() => expect(modeIsUntold(sid)).toBe(false))
    await storeWorkDone()
    expect((await rowOf(sid)).mode).toBe('plan')
    expect(session.mode).toBe('plan')
    session.detach()
  })

  it('a CLI that exits before it answered ends the wait at once and leaves the pick for the next one', async () => {
    const sid = 'f4111111-3333-4333-8444-555555555555'
    const session = await launch(sid, 'default', { inRunner: true })
    await changeSessionMode(await rowOf(sid), sid, 'plan')
    await storeWorkDone()
    await land(session, sid)
    await vi.waitFor(() => expect(told()).toEqual(['plan']))

    // Its turn is over and the process is gone, the request unanswered.
    inside(session).handleQuietProcessExit()
    // Nothing waits out the request's own 45 s on a process that is gone.
    await storeWorkDone()
    expect((await rowOf(sid)).mode).toBe('plan')
    expect(modeIsUntold(sid)).toBe(true)
    session.detach()
  })

  it('an instance that only copied its mode from the record puts the record back to what the CLI names', async () => {
    const sid = 'f5111111-3333-4333-8444-555555555555'
    const session = await launch(sid, 'default', { inRunner: true })
    await land(session, sid)
    await storeWorkDone()
    // As an attach leaves it: a pick was saved while nothing held the session, and the instance
    // made for its running CLI took the record's mode as its own.
    await tracker.updateSessionRecord(sid, { mode: 'auto' })
    markModeUntold(sid)
    inside(session)._mode = 'auto'
    inside(session)._modeUnverified = true

    session.settleUntoldMode()
    await vi.waitFor(() => expect(told()).toEqual(['auto']))
    // The CLI does not take it, and says what it runs in.
    answer(session, modeRequests()[0]!, 'default')
    await vi.waitFor(async () => expect((await rowOf(sid)).mode).toBe('default'))
    await storeWorkDone()
    expect(session.mode).toBe('default')
    expect(modeIsUntold(sid)).toBe(false)
    session.detach()
  })

  it('such an instance keeps the pick on the record until the CLI says which mode it runs in', async () => {
    const sid = 'f6111111-3333-4333-8444-555555555555'
    const session = await launch(sid, 'default', { inRunner: true })
    await land(session, sid)
    await storeWorkDone()
    await tracker.updateSessionRecord(sid, { mode: 'auto' })
    markModeUntold(sid)
    inside(session)._mode = 'auto'
    inside(session)._modeUnverified = true

    session.settleUntoldMode()
    await vi.waitFor(() => expect(told()).toEqual(['auto']))
    // It does not take it, and names no mode: nothing says what to put the record back to.
    answer(session, modeRequests()[0]!, undefined)
    await storeWorkDone()
    expect((await rowOf(sid)).mode).toBe('auto')
    expect(modeIsUntold(sid)).toBe(true)

    // Its next turn's first line names the mode it runs in: asked again, the record follows it.
    feed(session, { type: 'system', subtype: 'status', session_id: sid, permissionMode: 'default' })
    await vi.waitFor(() => expect(told()).toEqual(['auto', 'auto']))
    answer(session, modeRequests()[1]!, undefined)
    await vi.waitFor(async () => expect((await rowOf(sid)).mode).toBe('default'))
    await storeWorkDone()
    expect(session.mode).toBe('default')
    expect(modeIsUntold(sid)).toBe(false)
    session.detach()
  })

  it('a change nobody saved on the record leaves no mark', async () => {
    const sid = '71111111-3333-4333-8444-555555555555'
    const session = await launch(sid, 'default')
    // Asked of the runner alone (a recovery that persists only once the CLI took it).
    expect(await sessionRunner.changePermissionMode(sid, 'plan')).toBe('not-live')
    expect(modeIsUntold(sid)).toBe(false)
    await land(session, sid)
    await storeWorkDone()
    expect(told()).toEqual([])
    expect((await rowOf(sid)).mode).toBe('default')
    session.detach()
  })
})

/**
 * 2026-12-31: a session in Walnut's Auto fallback was respawned with no turn. The respawn wrote its
 * placeholder 'default' on the record before it had read the host's settings, and nothing wrote
 * again. After a server restart the next resume named that 'default' as if someone had picked it.
 */
describe('a launch that names no mode', () => {
  const AUTO: Launch = { mode: 'auto', source: 'fallback', cli: 'auto' }

  /** A respawn of `sid` with no turn and no mode named, as the runner's reinitialize sends it. */
  function respawn(sid: string): ClaudeCodeSession {
    const session = new ClaudeCodeSession(`task-${sid}`, 'Proj', 'claude')
    runnerSessions.set(`task-${sid}`, session)
    session.send('', '/tmp', sid, undefined, 'opus')
    return session
  }

  /** A resume announces no new session: its landing is the row's new process. */
  async function landRespawn(sid: string): Promise<void> {
    await spawnStarted
    releaseStart!()
    await vi.waitFor(async () => expect((await rowOf(sid)).pid).toBe(4545))
  }

  it('never writes its placeholder over the mode the session ran in, and the next resume names none', async () => {
    const sid = '7a111111-3333-4333-8444-555555555555'
    await tracker.createSessionRecord(sid, `task-${sid}`, 'Proj', undefined, { mode: 'auto', cliModel: 'opus' })
    let openRead!: () => void
    const reading = new Promise<void>((resolve) => { openRead = resolve }) // held-work-ok: opened below, before the landing
    readLaunch = async () => { await reading; return AUTO }

    const session = respawn(sid)
    inside(session).emitStatusChanged('IN_PROGRESS')
    await inside(session)._statusCommit
    await inside(session).persistSessionRecord(sid)
    expect((await rowOf(sid)).mode).toBe('auto')

    openRead()
    await spawnStarted
    await storeWorkDone()
    expect(startedIn()).toBe('auto')
    const row = await rowOf(sid)
    expect(row.mode).toBe('auto')
    expect(row.modeChosen).toBeUndefined()
    expect(await resumeModeFor(row)).toEqual({ mode: undefined, unnamed: false })
    session.detach()
  })

  it('says the mode it came to on the record at once, with no turn to write it later', async () => {
    const sid = '7b111111-3333-4333-8444-555555555555'
    await tracker.createSessionRecord(sid, `task-${sid}`, 'Proj')
    expect(await rowOf(sid)).toMatchObject({ mode: 'default', modeFromLaunch: true })
    readLaunch = async () => AUTO
    const session = respawn(sid)
    await spawnStarted
    await storeWorkDone()
    expect(await rowOf(sid)).toMatchObject({ mode: 'auto', modeFromLaunch: true })
    session.detach()
  })

  it('a host that did not answer leaves the record alone, and the next resume decides again', async () => {
    const sid = '7c111111-3333-4333-8444-555555555555'
    await tracker.createSessionRecord(sid, `task-${sid}`, 'Proj', undefined, { mode: 'auto', cliModel: 'opus' })
    readLaunch = async () => ({ ...ENGINE_DEFAULT, degraded: true })
    const session = respawn(sid)
    await landRespawn(sid)
    inside(session).emitStatusChanged('IN_PROGRESS')
    await inside(session)._statusCommit
    await storeWorkDone()
    const row = await rowOf(sid)
    expect(row.mode).toBe('auto')
    expect((await resumeModeFor(row)).mode).toBeUndefined()
    // Nor does the instance the runner holds carry its placeholder into the next try.
    expect(session.modeToCarry).toBeUndefined()

    // Its CLI says what it runs in: that is no placeholder, and still nobody's choice.
    feed(session, { type: 'system', subtype: 'init', session_id: sid, permissionMode: 'default' })
    inside(session).emitStatusChanged('IN_PROGRESS')
    await inside(session)._statusCommit
    await storeWorkDone()
    const said = await rowOf(sid)
    expect(said).toMatchObject({ mode: 'default', modeFromLaunch: true })
    expect((await resumeModeFor(said)).mode).toBeUndefined()
    session.detach()
  })

  it('a linked host that did not answer is checked and read once more', async () => {
    const answers: Launch[] = [{ ...ENGINE_DEFAULT, degraded: true }, AUTO]
    readLaunch = async () => answers.shift()!
    refreshed.mockResolvedValueOnce({})
    expect(await launchModeForStart('devbox', '/tmp', undefined)).toEqual(AUTO)
    expect(refreshed).toHaveBeenCalledWith('devbox')
    // No link: the first answer stands, with no second wait.
    readLaunch = async () => ({ ...ENGINE_DEFAULT, degraded: true })
    refreshed.mockResolvedValueOnce(null)
    expect(await launchModeForStart('devbox', '/tmp', undefined)).toMatchObject({ mode: 'default', degraded: true })
  })

  it('a "default" someone picked in such a session stays', async () => {
    const sid = '7d111111-3333-4333-8444-555555555555'
    await tracker.createSessionRecord(sid, `task-${sid}`, 'Proj', undefined, { mode: 'auto', cliModel: 'opus' })
    readLaunch = async () => AUTO
    const session = respawn(sid)
    await landRespawn(sid)
    await changeSessionMode(await rowOf(sid), sid, 'default')
    await vi.waitFor(() => expect(told()).toEqual(['default']))
    answer(session, modeRequests()[0]!, 'default')
    await vi.waitFor(() => expect(session.mode).toBe('default'))
    await storeWorkDone()
    const row = await rowOf(sid)
    expect(row).toMatchObject({ mode: 'default', modeChosen: true })
    expect((await resumeModeFor(row)).mode).toBe('default')
    expect(session.modeToCarry).toBe('default')
    session.detach()
  })

  it('a "default" its CLI moved to later stays', async () => {
    const sid = '7e111111-3333-4333-8444-555555555555'
    await tracker.createSessionRecord(sid, `task-${sid}`, 'Proj', undefined, { mode: 'auto', cliModel: 'opus' })
    readLaunch = async () => AUTO
    const session = respawn(sid)
    await landRespawn(sid)
    feed(session, { type: 'system', subtype: 'status', session_id: sid, permissionMode: 'default' })
    await vi.waitFor(async () => expect((await rowOf(sid)).mode).toBe('default'))
    await storeWorkDone()
    const row = await rowOf(sid)
    expect(row.modeFromLaunch).toBeUndefined()
    expect((await resumeModeFor(row)).mode).toBe('default')
    session.detach()
  })
})

describe('every write of the running mode to the record', () => {
  it('goes through modeForRow, which holds a launch\'s placeholder back', async () => {
    const { readFileSync } = await import('node:fs')
    const text = readFileSync(new URL('../../src/providers/claude-code-session.ts', import.meta.url), 'utf8')
    const literals = [...text.matchAll(/(?:updateSessionRecord|updateSessionRecordConditionally|createSessionRecord)\((?:[^(){}]|\([^()]*\))*\{[^{}]*\}/g)].map((m) => m[0])
    expect(literals.length).toBeGreaterThan(10)
    expect(literals.filter((w) => /\bmode: this\._?mode\b/.test(w))).toEqual([])
  })
})
