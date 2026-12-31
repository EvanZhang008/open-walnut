/**
 * Side-thread lifecycle — the manager is the ONLY reaper that will ever touch a
 * side thread (taskless + lane-hidden = every other reaper skips it), so these
 * are the tests that keep prewarmed forks from leaking `claude` processes.
 *
 * SAFETY: every destructive primitive is STUBBED before any test body runs —
 * `terminateSession`, `sessionRunner.markExpectedTeardown` and
 * `sendMessageToSession` are pure spies, and no `claude` is ever spawned (the
 * 'session-runner' subscriber is a fake that just marks the record as spawned).
 * Only ARGUMENTS are asserted. Nothing here may signal a real process.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../helpers/mock-constants.js'

const mocks = vi.hoisted(() => ({
  terminateSession: vi.fn(async (sessionId: string): Promise<{ status: 'terminated' | 'pending'; sessionId: string }> => ({ status: 'terminated', sessionId })),
  markExpectedTeardown: vi.fn(),
  // Typed args (unused): the output-mode assertions below read call[1], which a
  // zero-arg vi.fn() would type as never.
  sendMessageToSession: vi.fn(async (
    _sessionId: string, _message: string, _opts?: { source?: string },
  ) => ({ id: 'qm-test' })),
  // A lifecycle call to the host that runs a session (no host exists here): what it was asked.
  onJudgingHost: vi.fn(async (
    _sessionId: string, _member: string, _args?: unknown[], _opts?: { timeoutMs?: number },
  ): Promise<unknown> => ({ lane: null, taskId: '', project: '' })),
}))

vi.mock('../../src/constants.js', () => createMockConstants('walnut-side-mgr'))
// The parent's task is no real one: every copy asks whether it shares its conversations (copy-scope.ts).
vi.mock('../../src/core/router/context-sharing.js', async (orig) => ({
  ...(await orig<object>()),
  taskContextSharing: async () => ({ sharing: 'shared' as const }),
}))
vi.mock('../../src/core/sessions/session-lifecycle.js', () => ({
  terminateSession: mocks.terminateSession,
}))
vi.mock('../../src/providers/claude-code-session.js', () => ({
  sessionRunner: { markExpectedTeardown: mocks.markExpectedTeardown },
}))
vi.mock('../../src/core/session-message-queue.js', () => ({
  sendMessageToSession: mocks.sendMessageToSession,
}))
vi.mock('../../src/core/sessions/host-judged-controls.js', async (orig) => ({
  ...(await orig<object>()),
  onJudgingHost: mocks.onJudgingHost,
}))

/**
 * What this server reads of the parent's task. A side thread is a copy of the parent's conversation,
 * so the fork asks the copy rule first (core/sessions/copy-scope.ts), and the test home holds no
 * task: each test says what the read gives. Only the read of a task is stood in for; the rule
 * itself runs, so a parent that names no task never reaches this.
 */
type TaskRead = { sharing: 'shared' | 'scoped' } | { sharing: 'unreadable'; why: string }
const scope = vi.hoisted(() => ({ read: { sharing: 'shared' } as TaskRead, asked: 0 }))
vi.mock('../../src/core/router/context-sharing.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  taskContextSharing: async () => { scope.asked++; return scope.read },
}))

import { bus, EventNames, type BusEvent } from '../../src/core/event-bus.js'
import { WALNUT_HOME } from '../../src/constants.js'
import {
  createSessionRecord, getSessionByClaudeId, updateSessionRecord,
} from '../../src/core/session-tracker.js'
import { launchPromptFor } from '../../src/core/sessions/launch-prompts.js'
import { sideThreadManager } from '../../src/core/sessions/side-thread-manager.js'
import { _resetJudgeOfForTesting, setHostJudgeProbe } from '../../src/core/sessions/judge-of.js'
import { _resetHostBindsForTesting, noteHostBindsSessions } from '../../src/core/sessions/session-binding.js'
import { writingAsHost } from '../../src/core/sessions/session-row-owner.js'
import { RICH_OUTPUT_MODE_ON_INSTRUCTION } from '../../src/core/sessions/output-mode.js'
import { parseHinted, renderHintBlock } from '../../src/core/hints/hint-format.js'
import { frameForSource, readsAsPerson } from '../../src/core/sessions/send-frame.js'
import { sentByPerson } from '../../src/core/sessions/send-sent-by.js'
import { withTestRun } from '../../src/core/test-run.js'

/** The full rich instruction as the `rich-output` message hint carries it. */
const RICH_ON = renderHintBlock('rich-output', RICH_OUTPUT_MODE_ON_INSTRUCTION)
const shown = (text: string) => parseHinted(text).text
import { listSideQuestions } from '../../src/core/side-questions.js'
import { keptWork } from '../../src/lib/kept-work.js'
import type { SessionStartEvent } from '../../src/core/event-types.js'

const PARENT = '11111111-1111-4111-8111-111111111111'
let started: SessionStartEvent[] = []

type AskInput = Parameters<typeof sideThreadManager.createThread>[1]
/** The person's own ask, as the create route passes it; `source` and `callerSid` name another asker. */
const askThread = (parent: string, input: Omit<AskInput, 'source'> & { source?: string }) =>
  sideThreadManager.createThread(parent, { source: 'side-thread', ...input })

/** Stand in for the runner: no spawn, just the record state a spawned CLI leaves
 *  behind (idle + an output file, which is what makes it live and resumable). */
function installFakeRunner(): void {
  bus.subscribe('session-runner', (event: BusEvent) => {
    if (event.name !== EventNames.SESSION_START) return
    const data = event.data as SessionStartEvent
    started.push(data)
    const sid = data.preassignedSessionId
    if (!sid) return
    void updateSessionRecord(sid, {
      process_status: 'idle',
      outputFile: `/tmp/streams/${sid}.jsonl`,
    }).catch(() => {})
  })
}

beforeEach(async () => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-08-31T10:00:00.000Z'))
  bus.clear()
  started = []
  mocks.terminateSession.mockClear()
  mocks.markExpectedTeardown.mockClear()
  mocks.sendMessageToSession.mockClear()
  mocks.onJudgingHost.mockClear()
  scope.read = { sharing: 'shared' }
  scope.asked = 0
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  const [sessionDb, sessionTracker] = await Promise.all([
    import('../../src/core/session-db.js'),
    import('../../src/core/session-tracker.js'),
  ])
  sessionDb.closeDb()
  sessionTracker._resetSessionTrackerForTesting()
  installFakeRunner()
  await createSessionRecord(PARENT, 'task-77', 'proj', '/repo/walnut', {
    title: 'Fix the FIFO stall',
    cliModel: 'opus[1m]',
    outputFile: '/tmp/streams/parent.jsonl',
  })
})

afterEach(async () => {
  sideThreadManager.stop()
  bus.clear()
  vi.useRealTimers()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true, maxRetries: 3 }).catch(() => {})
})

/**
 * Let the manager's fire-and-forget tails settle. Most of those chains are long (dynamic
 * imports + sqlite reads/writes) but purely microtask-bound, so spinning the microtask queue
 * covers them; the timer flushes cover any 0ms hop.
 *
 * A standby's expiry and the two sweeps are not among them: each reads the thread store from disk
 * before it retires anything, and a file read ends in no fixed number of spins (2026-12-25: three
 * runs of this file beside other tests found the stop not made yet, in a different test each
 * time). They are kept work (src/lib/kept-work.ts), so they are waited out by their own promises.
 */
const MANAGER_WORK = ['sideThreadStandbyTtl', 'sideThreadSweep']
async function settle(): Promise<void> {
  const spin = async (): Promise<void> => {
    for (let round = 0; round < 12; round++) {
      for (let i = 0; i < 25; i++) await Promise.resolve()
      await vi.advanceTimersByTimeAsync(0)
    }
  }
  await spin()
  for (;;) {
    const running = MANAGER_WORK.flatMap((kind) => [...keptWork(kind).running])
    if (running.length === 0) return
    await Promise.all(running)
    await spin()
  }
}

describe('standby prewarm', () => {
  it('forks one init-only standby and reuses it on the next call', async () => {
    const first = await sideThreadManager.ensureStandby(PARENT)
    const second = await sideThreadManager.ensureStandby(PARENT)
    expect(second).toBe(first)
    expect(started).toHaveLength(1)
    expect(started[0]!.message).toBe('')
    expect(started[0]!.lane).toBe(`side:${PARENT}:standby`)
  })

  it('dedupes concurrent prewarms into ONE fork', async () => {
    const [a, b, c] = await Promise.all([
      sideThreadManager.ensureStandby(PARENT),
      sideThreadManager.ensureStandby(PARENT),
      sideThreadManager.ensureStandby(PARENT),
    ])
    expect(new Set([a, b, c]).size).toBe(1)
    expect(started).toHaveLength(1)
  })

  it('retires an unconsumed standby after its TTL (terminate + archive)', async () => {
    const sid = await sideThreadManager.ensureStandby(PARENT)
    expect(mocks.terminateSession).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(120_000)
    await settle()

    expect(mocks.markExpectedTeardown).toHaveBeenCalledWith(sid, 'side_thread_standby_ttl')
    expect(mocks.terminateSession).toHaveBeenCalledWith(sid, { force: true, by: 'walnut', why: 'side_thread_ended' })
    const record = await getSessionByClaudeId(sid!)
    expect(record?.archived).toBe(true)
    expect(record?.archive_reason).toBe('side_thread_standby_ttl')
  })

  it('replaces a standby the parent has moved past', async () => {
    const stale = await sideThreadManager.ensureStandby(PARENT)
    // The parent's TRANSCRIPT grew (stream events consumed) — bookkeeping-only
    // writes (activity/status) must NOT count as staleness, only this does.
    vi.setSystemTime(new Date('2026-08-31T10:00:05.000Z'))
    await updateSessionRecord(PARENT, { consumedOffset: 4321 })

    const fresh = await sideThreadManager.ensureStandby(PARENT)
    expect(fresh).not.toBe(stale)
    expect(started).toHaveLength(2)
    // The stale standby's retire is fire-and-forget (out of the ask path).
    await settle()
    expect(mocks.terminateSession).toHaveBeenCalledWith(stale, { force: true, by: 'walnut', why: 'side_thread_ended' })
    expect((await getSessionByClaudeId(stale!))?.archived).toBe(true)
  })
})

/**
 * A standby is taken by renaming its lane. On a session its host's own service judges, the lane is
 * that host's field: the leader's rename is left out, the session stays "the standby", and the
 * next prewarm retired it under the question it was answering (2026-12-25: 5 of 5 on a host, the
 * follow-up read "side thread is archived"). So the host is asked to rename it; a parent whose
 * host cannot (an older one) gets no standby, and every ask there forks.
 */
describe('a parent another server judges', () => {
  const HOSTED = '22222222-2222-4222-8222-222222222222'
  const STANDBY_LANE = `side:${HOSTED}:standby`

  beforeEach(async () => {
    _resetJudgeOfForTesting()
    _resetHostBindsForTesting()
    setHostJudgeProbe((host) => host === 'devbox')
    // Its own task: a task has one active session, and the parent on this machine holds task-77.
    await createSessionRecord(HOSTED, 'task-78', 'proj', '/repo/walnut', {
      title: 'Runs on the dev box',
      cliModel: 'opus[1m]',
      outputFile: '/tmp/streams/hosted.jsonl',
      host: 'devbox',
    })
  })
  afterEach(() => {
    setHostJudgeProbe(null)
    _resetJudgeOfForTesting()
    _resetHostBindsForTesting()
  })

  /** A prewarmed copy of the hosted parent, its row the host's as the start's hand-over leaves it. */
  async function hostedStandby(): Promise<string> {
    const sid = await sideThreadManager.ensureStandby(HOSTED)
    expect(sid).toBeTruthy()
    await updateSessionRecord(sid!, { judge: 'host' })
    return sid!
  }

  describe('whose host renames a lane when asked', () => {
    beforeEach(() => noteHostBindsSessions('devbox', true))

    it('takes the prewarmed copy by asking the host, and this server\'s copy of the row follows', async () => {
      const standby = await hostedStandby()
      expect(started).toHaveLength(1)
      expect(started[0]!.lane).toBe(STANDBY_LANE)

      const thread = await askThread(HOSTED, { question: 'why hasPipe?' })

      expect(thread.threadSessionId).toBe(standby)
      expect(started).toHaveLength(1)
      const lane = `side:${HOSTED}:${thread.id}`
      expect(mocks.onJudgingHost).toHaveBeenCalledTimes(1)
      expect(mocks.onJudgingHost.mock.calls[0]!.slice(0, 3)).toEqual([standby, 'bindSession', [{ lane }]])
      expect((await getSessionByClaudeId(standby))?.lane).toBe(lane)
      expect(mocks.sendMessageToSession.mock.calls[0]![0]).toBe(standby)
    })

    it('leaves the taken copy alone at the page\'s next prewarm, which makes a new one', async () => {
      const standby = await hostedStandby()
      const thread = await askThread(HOSTED, { question: 'why hasPipe?' })
      expect(thread.threadSessionId).toBe(standby)

      const next = await sideThreadManager.ensureStandby(HOSTED)
      await settle()

      expect(next).not.toBe(standby)
      expect(started).toHaveLength(2)
      expect(started[1]!.lane).toBe(STANDBY_LANE)
      expect(mocks.terminateSession).not.toHaveBeenCalled()
      expect((await getSessionByClaudeId(standby))?.archived).toBeFalsy()
    })

    it('never retires a taken copy whose row reads "standby" again for a moment', async () => {
      const standby = await hostedStandby()
      await askThread(HOSTED, { question: 'why hasPipe?' })
      // A row record the host sent before the rename, applied after it.
      await writingAsHost(() => updateSessionRecord(standby, { lane: STANDBY_LANE }))
      expect((await getSessionByClaudeId(standby))?.lane).toBe(STANDBY_LANE)

      const next = await sideThreadManager.ensureStandby(HOSTED)
      const second = await askThread(HOSTED, { question: 'and the FIFO?' })
      await settle()

      expect(next).not.toBe(standby)
      expect(second.threadSessionId).not.toBe(standby)
      expect(mocks.terminateSession).not.toHaveBeenCalledWith(standby, expect.anything())
      expect((await getSessionByClaudeId(standby))?.archived).toBeFalsy()
    })

    it('forks for the question when the host does not answer, and retires the copy it could not take', async () => {
      const standby = await hostedStandby()
      mocks.onJudgingHost.mockRejectedValueOnce(new Error('the host did not answer in time'))

      const thread = await askThread(HOSTED, { question: 'why hasPipe?' })
      await settle()

      expect(thread.threadSessionId).not.toBe(standby)
      expect(started).toHaveLength(2)
      expect(started[1]!.lane).toBe(`side:${HOSTED}:${thread.id}`)
      expect(started[1]!.message).toContain('why hasPipe?')
      expect(mocks.terminateSession).toHaveBeenCalledWith(standby, { force: true, by: 'walnut', why: 'side_thread_ended' })
      // Nothing of the rename was written here: the row is not this question's.
      expect((await getSessionByClaudeId(standby))?.lane).toBe(STANDBY_LANE)
    })

    it('neither takes nor retires a copy whose start is still on its way to the host, and keeps it for the next question', async () => {
      // Its row does not say whose it is yet (the start's hand-over marks it): the host holds no
      // session of it, so it could neither rename nor stop it. Archived now, the CLI that start
      // parks there would be one no reaper looks at.
      const standby = await sideThreadManager.ensureStandby(HOSTED)
      const thread = await askThread(HOSTED, { question: 'why hasPipe?' })
      await settle()

      expect(thread.threadSessionId).not.toBe(standby)
      expect(mocks.onJudgingHost).not.toHaveBeenCalled()
      expect(started[1]!.lane).toBe(`side:${HOSTED}:${thread.id}`)
      expect(mocks.terminateSession).not.toHaveBeenCalled()
      expect((await getSessionByClaudeId(standby!))?.archived).toBeFalsy()

      // The page's next prewarm keeps it: no second copy beside it.
      expect(await sideThreadManager.ensureStandby(HOSTED)).toBe(standby)
      expect(started).toHaveLength(2)

      // Handed over, it is the next question's.
      await updateSessionRecord(standby!, { judge: 'host' })
      const second = await askThread(HOSTED, { question: 'and the FIFO?' })
      expect(second.threadSessionId).toBe(standby)
      expect(started).toHaveLength(2)
    })

    it('keeps the record of a copy its host did not confirm stopped, and the next sweep stops it', async () => {
      sideThreadManager.start()
      await settle()
      const standby = await hostedStandby()
      mocks.terminateSession.mockResolvedValueOnce({ status: 'pending', sessionId: standby })

      // Its TTL: the host is away, the stop is not answered.
      await vi.advanceTimersByTimeAsync(120_000)
      await settle()
      expect(mocks.terminateSession).toHaveBeenCalledTimes(1)
      expect(mocks.terminateSession).toHaveBeenCalledWith(standby, { force: true, by: 'walnut', why: 'side_thread_ended' })
      // Not archived: every reaper skips an archived row, and its CLI may still run there.
      expect((await getSessionByClaudeId(standby))?.archived).toBeFalsy()

      // The idle sweep tries again, and the host answers this time.
      await vi.advanceTimersByTimeAsync(5 * 60_000)
      await settle()
      expect(mocks.terminateSession).toHaveBeenCalledTimes(2)
      const row = await getSessionByClaudeId(standby)
      expect(row?.archived).toBe(true)
      expect(row?.archive_reason).toBe('side_thread_standby_orphan')
    })

    it('never takes or retires a copy a thread holds, though its rows still read "standby"', async () => {
      const standby = await hostedStandby()
      const thread = await askThread(HOSTED, { question: 'why hasPipe?' })
      expect(thread.threadSessionId).toBe(standby)
      // As on a host from before it renamed lanes: both rows kept the standby lane for good.
      await writingAsHost(() => updateSessionRecord(standby, { lane: STANDBY_LANE }))
      // A restart forgets what this server took; the thread store still says whose the copy is.
      sideThreadManager.stop()
      sideThreadManager.start()
      await settle()
      await vi.advanceTimersByTimeAsync(1_000)

      const next = await sideThreadManager.ensureStandby(HOSTED)
      const second = await askThread(HOSTED, { question: 'and the FIFO?' })
      // Past the idle sweep too.
      await vi.advanceTimersByTimeAsync(5 * 60_000)
      await settle()

      expect(next).not.toBe(standby)
      expect(second.threadSessionId).not.toBe(standby)
      expect(mocks.terminateSession).not.toHaveBeenCalledWith(standby, expect.anything())
      expect((await getSessionByClaudeId(standby))?.archived).toBeFalsy()
    })
  })

  it('is given no standby, however often the page asks for one', async () => {
    expect(await sideThreadManager.ensureStandby(HOSTED)).toBeNull()
    expect(await sideThreadManager.ensureStandby(HOSTED)).toBeNull()
    await settle()
    expect(started).toHaveLength(0)
    expect(mocks.terminateSession).not.toHaveBeenCalled()
  })

  it('has every question answered by a fork of its own, which a later prewarm leaves alone', async () => {
    const first = await askThread(HOSTED, { question: 'why hasPipe?' })
    expect(started).toHaveLength(1)
    expect(started[0]!.lane).toBe(`side:${HOSTED}:${first.id}`)
    expect(started[0]!.message).toContain('why hasPipe?')

    // The page asks for the next standby right after the ask.
    expect(await sideThreadManager.ensureStandby(HOSTED)).toBeNull()
    const second = await askThread(HOSTED, { question: 'and the FIFO?' })
    await settle()

    expect(started).toHaveLength(2)
    expect(started[1]!.lane).toBe(`side:${HOSTED}:${second.id}`)
    expect(mocks.terminateSession).not.toHaveBeenCalled()
    for (const thread of [first, second]) {
      expect((await getSessionByClaudeId(thread.threadSessionId))?.archived).toBeFalsy()
    }
  })

  it('still gets no standby while its host is not linked (the row says whose it is)', async () => {
    await updateSessionRecord(HOSTED, { judge: 'host' })
    setHostJudgeProbe(() => false)
    expect(await sideThreadManager.ensureStandby(HOSTED)).toBeNull()
    expect(started).toHaveLength(0)
  })

  it('never takes a standby whose row is its host\'s: the ask forks, the leftover is retired', async () => {
    // A standby made before this rule (or while the probe said "here") whose row became the host's.
    setHostJudgeProbe(() => false)
    const leftover = await sideThreadManager.ensureStandby(HOSTED)
    expect(started).toHaveLength(1)
    await updateSessionRecord(leftover!, { judge: 'host', host: 'devbox' })
    setHostJudgeProbe((host) => host === 'devbox')

    const thread = await askThread(HOSTED, { question: 'why hasPipe?' })
    await settle()

    expect(thread.threadSessionId).not.toBe(leftover)
    expect(started).toHaveLength(2)
    expect(started[1]!.lane).toBe(`side:${HOSTED}:${thread.id}`)
    expect(mocks.terminateSession).toHaveBeenCalledTimes(1)
    expect(mocks.terminateSession).toHaveBeenCalledWith(leftover, { force: true, by: 'walnut', why: 'side_thread_ended' })
    expect((await getSessionByClaudeId(thread.threadSessionId))?.archived).toBeFalsy()
  })

  it('leaves a parent on this machine its standby', async () => {
    const standby = await sideThreadManager.ensureStandby(PARENT)
    const thread = await askThread(PARENT, { question: 'why hasPipe?' })
    expect(thread.threadSessionId).toBe(standby)
    expect(started).toHaveLength(1)
  })
})

describe('the copy rule at the side-thread door', () => {
  const refused = (code: string) => ({ statusCode: 409, extra: { code } })

  /** No standby, no thread, no start and no row left for a later message to turn into the copy. */
  async function nothingWasMade(): Promise<void> {
    await settle()
    expect(started).toHaveLength(0)
    expect(await listSideQuestions(PARENT)).toHaveLength(0)
    expect((await sideThreadManager.listThreads(PARENT)).threads).toHaveLength(0)
    expect(mocks.sendMessageToSession).not.toHaveBeenCalled()
  }

  it('a parent whose task cannot be read gets no standby and no thread', async () => {
    scope.read = { sharing: 'unreadable', why: 'No exact task task-77' }
    await expect(sideThreadManager.ensureStandby(PARENT)).rejects.toMatchObject(refused('scope_unreadable'))
    await expect(askThread(PARENT, { question: 'why?' })).rejects.toMatchObject(refused('scope_unreadable'))
    await nothingWasMade()
  })

  it('a router\'s parent gets no standby and no thread', async () => {
    scope.read = { sharing: 'scoped' }
    await expect(sideThreadManager.ensureStandby(PARENT)).rejects.toMatchObject(refused('area_scoped'))
    await expect(askThread(PARENT, { question: 'why?' })).rejects.toMatchObject(refused('area_scoped'))
    await nothingWasMade()
  })

  it('a parent that names no task opens a thread, and no task is read for it', async () => {
    // A session with no task (a side thread, a chat's session) shares its conversation by the rule
    // itself: the read of a task, which says "unreadable" here, is never asked.
    const TASKLESS = '22222222-2222-4222-8222-222222222222'
    await createSessionRecord(TASKLESS, '', 'proj', '/repo/walnut', {
      title: 'No task', cliModel: 'opus[1m]', outputFile: '/tmp/streams/taskless.jsonl',
    })
    scope.read = { sharing: 'unreadable', why: 'never asked' }
    const thread = await askThread(TASKLESS, { question: 'what broke?' })
    expect(started).toHaveLength(1)
    expect(started[0]!.lane).toBe(`side:${TASKLESS}:${thread.id}`)
    expect(scope.asked).toBe(0)
  })
})

describe('warmStandby (retired warm-up endpoint)', () => {
  it('is a pure no-op: no message, no spawn, no TTL change', async () => {
    // The typing-triggered cache warm-up was removed 2026-09-22: a fork is born
    // warm since the spawn-prefix fix, so the warm-up only read the whole
    // prefix twice and left junk lines in the transcript. The method survives
    // as a no-op because older clients still POST the /standby/warm route.
    const standby = await sideThreadManager.ensureStandby(PARENT)
    expect(await sideThreadManager.warmStandby(PARENT)).toEqual({ warmed: false, reason: 'warmup_retired' })
    expect(mocks.sendMessageToSession).not.toHaveBeenCalled()

    // The standby keeps its plain 2-minute TTL — nothing extended it.
    await vi.advanceTimersByTimeAsync(120_000)
    await settle()
    expect(mocks.terminateSession).toHaveBeenCalledWith(standby, { force: true, by: 'walnut', why: 'side_thread_ended' })
  })

  it('answers the same with no standby at all', async () => {
    expect(await sideThreadManager.warmStandby(PARENT)).toEqual({ warmed: false, reason: 'warmup_retired' })
    expect(mocks.sendMessageToSession).not.toHaveBeenCalled()
    expect(started).toHaveLength(0)
  })
})

/**
 * Whose words the first question is. The manager named every asker the person until 2026-12-25, and a
 * check's script asked 27 questions as him. Three deliveries (a fresh fork, the standby on this
 * machine, the standby on another host) times who asked: the person's goes in as typed; anyone
 * else's is framed and attributed to nobody, before it leaves this server.
 */
describe('who asked', () => {
  const HOSTED = '33333333-3333-4333-8333-333333333333'
  const ASKER = '44444444-4444-4444-8444-444444444444'
  const Q = 'may I delete the old branch?'

  beforeEach(async () => {
    _resetJudgeOfForTesting()
    _resetHostBindsForTesting()
    setHostJudgeProbe((host) => host === 'devbox')
    noteHostBindsSessions('devbox', true)
    await createSessionRecord(HOSTED, 'task-79', 'proj', '/repo/walnut', {
      title: 'Runs on the dev box', cliModel: 'opus[1m]', outputFile: '/tmp/streams/hosted.jsonl', host: 'devbox',
    })
    await createSessionRecord(ASKER, 'task-80', 'proj', '/repo/walnut', { title: 'Tidy the repo', outputFile: '/tmp/streams/asker.jsonl' })
  })
  afterEach(() => {
    setHostJudgeProbe(null)
    _resetJudgeOfForTesting()
    _resetHostBindsForTesting()
  })

  /** One ask delivered in one shape: the text that left this server, and who it is attributed to. */
  const SHAPES: Record<string, (input: Omit<AskInput, 'question'>, question?: string) => Promise<{ text: string; person: boolean; named: string | undefined }>> = {
    'a fresh fork': async (input, question = Q) => {
      await askThread(PARENT, { question, ...input })
      const ev = started.at(-1)!
      return { text: ev.message, person: ev.attributed === true, named: ev.attributionSource }
    },
    'a fresh fork on another host': async (input, question = Q) => {
      await askThread(HOSTED, { question, ...input })
      const ev = started.at(-1)!
      expect(ev.host).toBe('devbox')
      return { text: ev.message, person: ev.attributed === true, named: ev.attributionSource }
    },
    'the standby': async (input, question) => askStandby(PARENT, input, question),
    'the standby on another host': async (input, question) => askStandby(HOSTED, input, question),
  }
  async function askStandby(parent: string, input: Omit<AskInput, 'question'>, question = Q) {
    const standby = await sideThreadManager.ensureStandby(parent)
    if (parent === HOSTED) await updateSessionRecord(standby!, { judge: 'host' })
    const thread = await askThread(parent, { question, ...input })
    expect(thread.threadSessionId).toBe(standby)
    const [, text, opts] = mocks.sendMessageToSession.mock.calls.at(-1)! as unknown as [string, string, { source: string }]
    // What the drawer shows before the CLI writes it names the same sender.
    expect(readsAsPerson(launchPromptFor(standby!)!.text)).toBe(sentByPerson(opts.source))
    return { text, person: sentByPerson(opts.source), named: opts.source }
  }

  for (const [shape, ask] of Object.entries(SHAPES)) {
    it(`${shape}: the person's question goes in as typed, as his`, async () => {
      const got = await ask({ source: 'side-thread' })
      expect(shown(got.text)).toBe(Q)
      expect(got.person).toBe(true)
    })

    it(`${shape}: a caller that is not the person is framed, and attributed to nobody`, async () => {
      const got = await ask({ source: 'api-agent' })
      expect(got).toMatchObject({ person: false, named: 'api-agent' })
      expect(readsAsPerson(got.text)).toBe(false)
      expect(got.text).toContain(Q)
      // One envelope around the question and its hints: the queue's own net has nothing left to frame.
      expect(frameForSource(got.text, 'api-agent')).toBe(got.text)
      expect(got.text.trimEnd().endsWith('</walnut-message>')).toBe(true)
    })

    it(`${shape}: an agent's question that starts with a slash is words: framed, with its hints`, async () => {
      const got = await ask({ source: 'api-agent' }, '/tmp is full, may I clear it?')
      expect(readsAsPerson(got.text)).toBe(false)
      expect(got.text).toContain('/tmp is full, may I clear it?')
      expect(got.text).toContain('Walnut (rich-output')
    })

    it(`${shape}: the person's slash command stays byte for byte`, async () => {
      expect((await ask({ source: 'side-thread' }, '/context')).text).toBe('/context')
    })

    it(`${shape}: a session's question reads as its task's note`, async () => {
      const got = await ask({ source: 'api-agent', callerSid: ASKER })
      expect(got.person).toBe(false)
      expect(readsAsPerson(got.text)).toBe(false)
      expect(got.text).toContain('from-task="task-80"')
    })

    it(`${shape}: a test run's is named by its label, whatever source the route passed`, async () => {
      const got = await withTestRun('garden check', () => ask({ source: 'side-thread' }))
      expect(got.person).toBe(false)
      expect(readsAsPerson(got.text)).toBe(false)
      expect(got.text).toContain('test run garden check')
    })
  }
})

describe('createThread', () => {
  it('consumes the standby: lane re-pointed, TTL cancelled, question sent', async () => {
    const standby = await sideThreadManager.ensureStandby(PARENT)
    const thread = await askThread(PARENT, { question: 'why hasPipe?' })

    expect(thread.threadSessionId).toBe(standby)
    expect((await getSessionByClaudeId(standby!))?.lane)
      .toBe(`side:${PARENT}:${thread.id}`)
    // The drawer can show the question before the standby's CLI has written it.
    expect(launchPromptFor(standby!)).toMatchObject({ fork: true, text: 'why hasPipe?' })
    // Consuming means the ordinary send path delivers — no second spawn.
    expect(started).toHaveLength(1)
    const [sentTo, sentText, sentOpts] = mocks.sendMessageToSession.mock.calls.at(-1)!
    expect(sentTo).toBe(standby)
    // The ask's step clock rides along (core/sessions/send-steps.ts).
    // The question as he typed it, with no hint, is what a Stop hands back.
    expect(sentOpts).toEqual({ source: 'side-thread', hinted: true, words: 'why hasPipe?', clock: expect.objectContaining({ mark: expect.any(Function) }) })
    // The question itself is verbatim; rich mode (the default) rides behind it.
    expect(shown(sentText)).toBe('why hasPipe?')

    await vi.advanceTimersByTimeAsync(120_000)
    await settle()
    expect(mocks.terminateSession).not.toHaveBeenCalled()
  })

  it('forks fresh with the question as the first turn when no standby exists', async () => {
    const thread = await askThread(PARENT, { question: 'what broke?' })
    expect(started).toHaveLength(1)
    expect(shown(started[0]!.message)).toBe('what broke?')
    expect(started[0]!.lane).toBe(`side:${PARENT}:${thread.id}`)
    // Riding the spawn is the only race-free delivery — no send is issued.
    expect(mocks.sendMessageToSession).not.toHaveBeenCalled()
  })

  it('persists the thread in the parent\'s store', async () => {
    const thread = await askThread(PARENT, { question: 'q1', title: 'FIFO' })
    const stored = await listSideQuestions(PARENT)
    expect(stored).toHaveLength(1)
    expect(stored[0]!.id).toBe(thread.id)
    expect(stored[0]!.threadSessionId).toBe(thread.threadSessionId)
    expect(stored[0]!.title).toBe('FIFO')
    expect(stored[0]!.answer).toBeUndefined()
  })

  it('two concurrent creates never both consume the one standby', async () => {
    await sideThreadManager.ensureStandby(PARENT)
    const [t1, t2] = await Promise.all([
      askThread(PARENT, { question: 'q-a' }),
      askThread(PARENT, { question: 'q-b' }),
    ])
    // Distinct sessions: exactly ONE consumed the standby (ordinary send),
    // the loser forked fresh (question rides the spawn, no send).
    expect(t1.threadSessionId).not.toBe(t2.threadSessionId)
    expect(mocks.sendMessageToSession).toHaveBeenCalledTimes(1)
    expect(started).toHaveLength(2) // standby fork + the loser's fresh fork
    const stored = await listSideQuestions(PARENT)
    expect(stored.map((e) => e.id).sort()).toEqual([t1.id, t2.id].sort())
  })

  it('does NOT consume the standby when the ask picks a different model', async () => {
    const standby = await sideThreadManager.ensureStandby(PARENT)
    const thread = await askThread(PARENT, {
      question: 'answer this one cheaply', model: 'haiku-5',
    })

    // --model is a SPAWN argument, so a process prewarmed on the parent's model
    // cannot serve this ask: fork fresh with the override.
    expect(thread.threadSessionId).not.toBe(standby)
    expect(started).toHaveLength(2)
    expect(started[1]!.model).toBe('haiku-5')
    // …and the standby is left ALONE (not retired): it is still exactly right for
    // the next ask that doesn't override anything.
    await settle()
    expect(mocks.terminateSession).not.toHaveBeenCalled()
    const parked = await getSessionByClaudeId(standby!)
    expect(parked?.lane).toBe(`side:${PARENT}:standby`)
    expect(parked?.archived).toBeFalsy()

    const next = await askThread(PARENT, { question: 'and now the default' })
    expect(next.threadSessionId).toBe(standby)
    expect(started).toHaveLength(2)
  })

  it('does NOT consume the standby when the parent\'s mode changed since the prewarm', async () => {
    // The mode is a spawn argument: a standby forked while the parent ran in another mode would
    // answer in that one (2026-12-25: a parent set to Default, its aside not asking).
    await updateSessionRecord(PARENT, { mode: 'bypass', modeChosen: true })
    const standby = await sideThreadManager.ensureStandby(PARENT)
    expect(started[0]!.mode).toBe('bypass')
    await updateSessionRecord(PARENT, { mode: 'default', modeChosen: true })

    const thread = await askThread(PARENT, { question: 'ask me before you run it' })
    expect(thread.threadSessionId).not.toBe(standby)
    expect(started).toHaveLength(2)
    expect(started[1]!.mode).toBe('default')
    await settle()
    expect(mocks.terminateSession).toHaveBeenCalledWith(standby, { force: true, by: 'walnut', why: 'side_thread_ended' })
  })

  it('still consumes the standby when the parent\'s mode is the one it was forked in', async () => {
    await updateSessionRecord(PARENT, { mode: 'default', modeChosen: true })
    const standby = await sideThreadManager.ensureStandby(PARENT)
    const thread = await askThread(PARENT, { question: 'same mode as before' })
    expect(thread.threadSessionId).toBe(standby)
    expect(started).toHaveLength(1)
  })

  it('starts a fresh fork in the mode the ask picked, named on its row', async () => {
    // The mode is a spawn argument. Set after the start instead, it reached a CLI that was not up
    // yet and the start's own record replaced it (2026-12-25, on a host: picked Plan, ran Default
    // for every turn under a pill that showed Plan).
    const thread = await askThread(PARENT, { question: 'read it, change nothing', mode: 'plan' })
    expect(started).toHaveLength(1)
    expect(started[0]!.mode).toBe('plan')
    const row = await getSessionByClaudeId(thread.threadSessionId)
    expect(row?.mode).toBe('plan')
    expect(row?.modeChosen).toBe(true)
  })

  it('does NOT consume a standby whose start named another mode than the ask picked', async () => {
    await updateSessionRecord(PARENT, { mode: 'default', modeChosen: true })
    const standby = await sideThreadManager.ensureStandby(PARENT)
    expect(started[0]!.mode).toBe('default')

    const thread = await askThread(PARENT, { question: 'read it, change nothing', mode: 'plan' })
    expect(thread.threadSessionId).not.toBe(standby)
    expect(started).toHaveLength(2)
    expect(started[1]!.mode).toBe('plan')
    // Declined, not retired: it still serves the next ask that picks nothing.
    expect((await getSessionByClaudeId(standby!))?.lane).toBe(`side:${PARENT}:standby`)
    await settle()
    expect(mocks.terminateSession).not.toHaveBeenCalled()
  })

  it('does NOT consume a standby whose start named no mode for an ask that picked one', async () => {
    // It runs in whatever its host's settings say, which nothing here knows: not the pick for sure.
    const standby = await sideThreadManager.ensureStandby(PARENT)
    expect(started[0]!.mode).toBeUndefined()

    const thread = await askThread(PARENT, { question: 'ask me before each step', mode: 'default' })
    expect(thread.threadSessionId).not.toBe(standby)
    expect(started[1]!.mode).toBe('default')
    expect((await getSessionByClaudeId(thread.threadSessionId))?.modeChosen).toBe(true)
  })

  it('still consumes the standby when the ask picks the mode its start named', async () => {
    await updateSessionRecord(PARENT, { mode: 'default', modeChosen: true })
    const standby = await sideThreadManager.ensureStandby(PARENT)
    const thread = await askThread(PARENT, { question: 'ask me before each step', mode: 'default' })
    expect(thread.threadSessionId).toBe(standby)
    expect(started).toHaveLength(1)
  })

  it('does NOT consume the standby when the ask picks an effort it was not spawned with', async () => {
    const standby = await sideThreadManager.ensureStandby(PARENT)
    const thread = await askThread(PARENT, {
      question: 'think harder', effort: 'max',
    })
    expect(thread.threadSessionId).not.toBe(standby)
    expect(started[1]!.effort).toBe('max')
    expect((await getSessionByClaudeId(standby!))?.lane).toBe(`side:${PARENT}:standby`)
  })

  it('still consumes the standby when the ask picks the SAME model', async () => {
    const standby = await sideThreadManager.ensureStandby(PARENT)
    const thread = await askThread(PARENT, {
      question: 'same prefix, nothing to re-spawn', model: 'opus[1m]',
    })
    expect(thread.threadSessionId).toBe(standby)
    expect(started).toHaveLength(1)
  })

  it('a SLASH COMMAND first question is never wrapped, and still owes the instruction', async () => {
    // inc-1788194545341: a prefixed/appended slash command stops being a command.
    const thread = await askThread(PARENT, { question: '/compact' })
    expect(started[0]!.message).toBe('/compact')
    expect(started[0]!.message).not.toContain(RICH_ON)
    // Nothing recorded as told: the next real message must still carry the instruction.
    const rec = await getSessionByClaudeId(thread.threadSessionId)
    expect(rec?.output_mode_injected).toBeUndefined()
    expect(rec?.hintState).toBeUndefined()
  })

  it('a consumed standby re-seeds the output mode from the parent\'s CURRENT style', async () => {
    // The standby froze the parent's mode when it forked; the parent switched after.
    const standby = await sideThreadManager.ensureStandby(PARENT)
    await updateSessionRecord(standby!, { output_mode: 'rich' })
    await updateSessionRecord(PARENT, { output_mode: 'markdown' })

    const thread = await askThread(PARENT, { question: 'plain, please' })
    expect(thread.threadSessionId).toBe(standby)
    expect((await getSessionByClaudeId(standby!))?.output_mode).toBe('markdown')
    expect(mocks.sendMessageToSession.mock.calls.at(-1)![1]).toBe('plain, please')
  })

  it('a differing OUTPUT MODE still consumes the standby (per-record, not a spawn arg)', async () => {
    const standby = await sideThreadManager.ensureStandby(PARENT)
    const thread = await askThread(PARENT, {
      question: 'plain please', outputMode: 'markdown',
    })
    expect(thread.threadSessionId).toBe(standby)
    expect(started).toHaveLength(1)
    expect((await getSessionByClaudeId(standby!))?.output_mode).toBe('markdown')
    // markdown = the model's native style, so nothing is appended.
    expect(mocks.sendMessageToSession.mock.calls.at(-1)![1]).toBe('plain please')
  })

  it('wraps the FIRST question of a FRESH fork while the store keeps the plain text', async () => {
    const thread = await askThread(PARENT, { question: 'what broke?' })

    // Rich is the default effective mode, and a brand-new CLI has never been told
    // it — so the question that rides the spawn carries the full instruction.
    const spawned = started[0]!.message
    expect(spawned.startsWith('what broke?')).toBe(true)
    expect(spawned).toContain(RICH_ON)
    expect(shown(spawned)).toBe('what broke?')
    // Recorded as told, so the thread's next send doesn't repeat it.
    const rec = await getSessionByClaudeId(thread.threadSessionId)
    expect(rec?.output_mode_injected).toBe('rich')
    expect(rec?.hintState?.told['rich-output']?.hash).toBe('rich')
    // The stored row is the user's words only (chip label + promoted task read it).
    const stored = await listSideQuestions(PARENT)
    expect(stored[0]!.question).toBe('what broke?')
  })

  it('wraps the FIRST question of a CONSUMED standby and advances its edge', async () => {
    const standby = await sideThreadManager.ensureStandby(PARENT)
    const thread = await askThread(PARENT, {
      question: 'why hasPipe?', outputMode: 'rich',
    })
    expect(thread.threadSessionId).toBe(standby)

    const sent = mocks.sendMessageToSession.mock.calls.at(-1)![1]
    expect(sent.startsWith('why hasPipe?')).toBe(true)
    expect(sent).toContain(RICH_ON)
    const record = await getSessionByClaudeId(standby!)
    expect(record?.output_mode).toBe('rich')
    expect(record?.output_mode_injected).toBe('rich')
    expect((await listSideQuestions(PARENT))[0]!.question).toBe('why hasPipe?')
  })

  it('keeps the image preamble first and the rich hint last', async () => {
    await askThread(PARENT, {
      question: 'what is wrong here?', imageContext: 'Read this file: /tmp/shot.png',
    })
    const spawned = started[0]!.message
    expect(spawned.startsWith('Read this file: /tmp/shot.png')).toBe(true)
    expect(shown(spawned).endsWith('what is wrong here?')).toBe(true)
  })

  it('a consumed standby still owes the full output-mode instruction on its first real question', async () => {
    // The standby's init-only spawn must not advance the output-mode edge: the
    // first REAL question is the first thing its CLI ever hears, and it carries
    // the full instruction.
    const standby = await sideThreadManager.ensureStandby(PARENT)
    expect((await getSessionByClaudeId(standby!))?.output_mode_injected).toBeUndefined()

    const thread = await askThread(PARENT, { question: 'now the real one' })
    expect(mocks.sendMessageToSession.mock.calls.at(-1)![1]).toContain(RICH_ON)
    expect((await getSessionByClaudeId(thread.threadSessionId))?.output_mode_injected).toBe('rich')
  })

  it('rejects an empty question', async () => {
    await expect(askThread(PARENT, { question: '  ' }))
      .rejects.toMatchObject({ statusCode: 400 })
  })

  it('terminates the least-recently-active thread past the live cap', async () => {
    const ids: string[] = []
    for (let i = 0; i < 3; i++) {
      vi.setSystemTime(new Date(`2026-08-31T10:0${i}:00.000Z`))
      ids.push((await askThread(PARENT, { question: `q${i}` })).threadSessionId)
      await settle()
    }
    expect(mocks.terminateSession).not.toHaveBeenCalled()

    vi.setSystemTime(new Date('2026-08-31T10:05:00.000Z'))
    await askThread(PARENT, { question: 'q4' })
    // Cap enforcement is deliberately background (never in the ask path).
    await settle()

    // Oldest one evicted — and only its PROCESS: the record stays resumable.
    expect(mocks.terminateSession).toHaveBeenCalledTimes(1)
    expect(mocks.terminateSession).toHaveBeenCalledWith(ids[0], { force: true, by: 'walnut', why: 'side_thread_ended' })
    expect(mocks.markExpectedTeardown).toHaveBeenCalledWith(ids[0], 'side_thread_live_cap')
    expect((await getSessionByClaudeId(ids[0]!))?.archived).toBeFalsy()
  })
})

describe('requestDigest', () => {
  it('sends the tagged digest RAW to the thread and returns its session id', async () => {
    const { SIDE_THREAD_DIGEST_MESSAGE } = await import('../../src/core/sessions/side-thread-digest.js')
    const thread = await askThread(PARENT, { question: 'why hasPipe?' })
    await settle()
    mocks.sendMessageToSession.mockClear()

    const res = await sideThreadManager.requestDigest(PARENT, thread.id)
    expect(res).toEqual({ threadSessionId: thread.threadSessionId })
    expect(mocks.sendMessageToSession).toHaveBeenCalledWith(
      thread.threadSessionId, SIDE_THREAD_DIGEST_MESSAGE, { source: 'side-thread-digest' })
    // RAW: a machine turn must not carry the output-mode instruction (the digest
    // asks for plain text — its destination is a composer, not a bubble).
    const [, sentText] = mocks.sendMessageToSession.mock.calls.at(-1)!
    expect(sentText).not.toContain(RICH_ON)
  })

  it('404s an unknown thread', async () => {
    await expect(sideThreadManager.requestDigest(PARENT, 'sth-nope'))
      .rejects.toMatchObject({ statusCode: 404 })
  })

  /** Every refusal below must ALSO not send. Asserted as "no digest text was sent",
   *  never with `toContain(expect.stringContaining(...))` — vitest compares array
   *  members by identity there, so an asymmetric matcher can never match and the
   *  negation passes no matter what was sent. */
  const SIDE_THREAD_DIGEST_TAG = '<walnut-side-thread-digest>'
  const noDigestSent = () => expect(
    mocks.sendMessageToSession.mock.calls.some((c) => String(c[1]).includes(SIDE_THREAD_DIGEST_TAG)),
  ).toBe(false)

  it('409s an archived thread rather than cold-resuming one for a summary', async () => {
    const thread = await askThread(PARENT, { question: 'q' })
    await settle()
    await updateSessionRecord(thread.threadSessionId, { archived: true })

    await expect(sideThreadManager.requestDigest(PARENT, thread.id))
      .rejects.toMatchObject({ statusCode: 409 })
    noDigestSent()
  })

  /** The state the reapers in THIS class actually produce: the live-cap eviction and
   *  the 30-minute idle sweep both terminate WITHOUT archiving. An hour-old aside is
   *  exactly what a summary is for, so this is the common case, not an edge one. */
  it('409s a thread whose process was reaped but not archived', async () => {
    const thread = await askThread(PARENT, { question: 'q' })
    await settle()
    await updateSessionRecord(thread.threadSessionId, { process_status: 'stopped' })
    mocks.sendMessageToSession.mockClear()

    await expect(sideThreadManager.requestDigest(PARENT, thread.id))
      .rejects.toMatchObject({ statusCode: 409 })
    noDigestSent()
  })

  it('409s a thread waiting on a permission prompt instead of auto-denying it', async () => {
    const thread = await askThread(PARENT, { question: 'q' })
    await settle()
    await updateSessionRecord(thread.threadSessionId, {
      process_status: 'idle',
      pendingPermission: { tool: 'Bash', requestId: 'perm-1', requestedAt: new Date().toISOString() },
    })
    mocks.sendMessageToSession.mockClear()

    await expect(sideThreadManager.requestDigest(PARENT, thread.id))
      .rejects.toMatchObject({ statusCode: 409 })
    noDigestSent()
  })

  it('409s mid-turn (the caller cannot tell which reply is the summary)', async () => {
    const thread = await askThread(PARENT, { question: 'q' })
    await settle()
    await updateSessionRecord(thread.threadSessionId, { process_status: 'running' })
    mocks.sendMessageToSession.mockClear()

    await expect(sideThreadManager.requestDigest(PARENT, thread.id))
      .rejects.toMatchObject({ statusCode: 409 })
    noDigestSent()
  })

  /** A promoted thread is a real task session: no side-thread lane, so a turn on it
   *  runs the task machinery (phase → NEED_ACTION, session hooks, the triage's own
   *  extra model call rewriting the task note). Never for a plumbing summary. */
  it('409s a promoted thread', async () => {
    const thread = await askThread(PARENT, { question: 'q' })
    await settle()
    const { markThreadPromoted } = await import('../../src/core/side-questions.js')
    await markThreadPromoted(PARENT, thread.id, 'task-1')
    mocks.sendMessageToSession.mockClear()

    await expect(sideThreadManager.requestDigest(PARENT, thread.id))
      .rejects.toMatchObject({ statusCode: 409 })
    noDigestSent()
  })
})

describe('retire + list', () => {
  it('retireThread terminates, archives and forgets', async () => {
    const thread = await askThread(PARENT, { question: 'q' })
    await settle()
    await sideThreadManager.retireThread(PARENT, thread.id)

    expect(mocks.terminateSession).toHaveBeenCalledWith(thread.threadSessionId, { force: true, by: 'walnut', why: 'side_thread_ended' })
    expect((await getSessionByClaudeId(thread.threadSessionId))?.archived).toBe(true)
    expect(await listSideQuestions(PARENT)).toHaveLength(0)
  })

  it('404s an unknown thread', async () => {
    await expect(sideThreadManager.retireThread(PARENT, 'sth-nope'))
      .rejects.toMatchObject({ statusCode: 404 })
  })

  /** The × in the drawer. The whole point is that the ENTRY survives: an aside is
   *  often the only place a decision was reasoned out. */
  it('archiveThread keeps the entry, stamps it, and retires only the process', async () => {
    const thread = await askThread(PARENT, { question: 'q' })
    await settle()
    const { archivedAt } = await sideThreadManager.archiveThread(PARENT, thread.id)

    expect(archivedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/)
    expect(mocks.terminateSession).toHaveBeenCalledWith(thread.threadSessionId, { force: true, by: 'walnut', why: 'side_thread_ended' })
    const entries = await listSideQuestions(PARENT)
    expect(entries).toHaveLength(1)
    expect(entries[0]!.archivedAt).toBe(archivedAt)
    // Still addressable: question + thread session id untouched, so the transcript
    // (and therefore "inject full") keeps working.
    expect(entries[0]!.question).toBe('q')
    expect(entries[0]!.threadSessionId).toBe(thread.threadSessionId)
    const view = await sideThreadManager.listThreads(PARENT)
    expect(view.threads[0]!.archivedAt).toBe(archivedAt)
  })

  it('archiveThread is idempotent — the first stamp is when you filed it', async () => {
    const thread = await askThread(PARENT, { question: 'q' })
    await settle()
    const first = await sideThreadManager.archiveThread(PARENT, thread.id)
    const second = await sideThreadManager.archiveThread(PARENT, thread.id)
    expect(second.archivedAt).toBe(first.archivedAt)
  })

  it('archiveThread leaves a PROMOTED thread session alone (it belongs to its task)', async () => {
    const thread = await askThread(PARENT, { question: 'q' })
    await settle()
    const { markThreadPromoted } = await import('../../src/core/side-questions.js')
    await markThreadPromoted(PARENT, thread.id, 'task-1')
    mocks.terminateSession.mockClear()

    await sideThreadManager.archiveThread(PARENT, thread.id)
    expect(mocks.terminateSession).not.toHaveBeenCalled()
    expect((await getSessionByClaudeId(thread.threadSessionId))?.archived).toBeFalsy()
    expect((await listSideQuestions(PARENT))[0]!.archivedAt).toBeTruthy()
  })

  /** Restore has to make the aside USABLE again, not merely visible: the record
   *  un-archives so the composer unlocks and the next follow-up cold-resumes it. */
  it('restoreThread clears the stamp and un-archives the record', async () => {
    const thread = await askThread(PARENT, { question: 'q' })
    await settle()
    await sideThreadManager.archiveThread(PARENT, thread.id)
    expect((await getSessionByClaudeId(thread.threadSessionId))?.archived).toBe(true)

    await sideThreadManager.restoreThread(PARENT, thread.id)
    expect((await listSideQuestions(PARENT))[0]!.archivedAt).toBeUndefined()
    expect((await getSessionByClaudeId(thread.threadSessionId))?.archived).toBe(false)
  })

  /** Filing must stay UNDOABLE. A fork whose CLI never wrote a transcript cannot be
   *  cold-resumed, so killing it strands it — the same reason the idle sweep refuses
   *  to. Hitting × on the aside you just started is exactly when this happens. */
  it('archiveThread files the row but does NOT kill a thread that has no transcript yet', async () => {
    const thread = await askThread(PARENT, { question: 'q' })
    await settle()
    // Never-turned: no outputFile, no consumedOffset, process still live.
    await updateSessionRecord(thread.threadSessionId, { outputFile: '', process_status: 'running' })
    mocks.terminateSession.mockClear()

    const { archivedAt } = await sideThreadManager.archiveThread(PARENT, thread.id)
    expect(archivedAt).toBeTruthy()
    expect(mocks.terminateSession).not.toHaveBeenCalled()
    // Record stays live, so restore + follow-up has something to resume; the sweep
    // still owns this process (it is not archived, so threadRecords sees it).
    expect((await getSessionByClaudeId(thread.threadSessionId))?.archived).toBeFalsy()
    expect((await listSideQuestions(PARENT))[0]!.archivedAt).toBe(archivedAt)
  })

  /** A promote landing INSIDE archive's ~8s terminate used to lose: our
   *  `archived: true` overwrote the promote's `archived: false`, handing the new task
   *  a session it can never work. Promote runs outside this manager's queue, so the
   *  window is real — the fix re-reads the row afterwards and undoes the archive. */
  it('archiveThread un-archives the record when a promote lands mid-terminate', async () => {
    const thread = await askThread(PARENT, { question: 'q' })
    await settle()
    const { markThreadPromoted } = await import('../../src/core/side-questions.js')
    mocks.terminateSession.mockClear()
    mocks.terminateSession.mockImplementation(async () => {
      // The interleave: promote stamps the row and un-archives the record while our
      // terminate is still running.
      await markThreadPromoted(PARENT, thread.id, 'task-9')
      await updateSessionRecord(thread.threadSessionId, { taskId: 'task-9', archived: false })
    })

    await sideThreadManager.archiveThread(PARENT, thread.id)
    expect(mocks.terminateSession).toHaveBeenCalledTimes(1)
    const record = await getSessionByClaudeId(thread.threadSessionId)
    expect(record?.archived).toBeFalsy()
    expect(record?.taskId).toBe('task-9')
    // The row is still filed — the user did ask for that; only the dead-session part
    // of it is undone.
    expect((await listSideQuestions(PARENT))[0]!.archivedAt).toBeTruthy()
  })

  /** Filing an aside must not make the NEXT ask wait. The terminate is a daemon RPC
   *  bounded at 8s and `createThread`/`ensureStandby` share this parent's queue, so
   *  holding it for the kill would stall a new question asked right after filing. Only
   *  the stamp is serialized; the promote race is closed by the re-read, not the lock. */
  it('archiveThread does not hold the parent queue while the process is terminating', async () => {
    const a = await askThread(PARENT, { question: 'a' })
    await settle()
    const b = await askThread(PARENT, { question: 'b' })
    await settle()

    let releaseKill: () => void = () => {}
    const killStarted = new Promise<void>((resolveStarted) => {
      mocks.terminateSession.mockImplementationOnce(async () => {
        resolveStarted()
        await new Promise<void>((r) => { releaseKill = r })
      })
    })

    const filing = sideThreadManager.archiveThread(PARENT, a.id)
    await killStarted

    // Another queued op on the SAME parent completes while the kill is still pending.
    // Raced against a timer so a regression fails as an assertion, not as a 5s hang.
    const queued = sideThreadManager.restoreThread(PARENT, b.id).then(() => 'ran' as const)
    const winner = await Promise.race([
      queued,
      new Promise<'blocked'>((r) => setTimeout(() => r('blocked'), 300)),
    ])
    expect(winner).toBe('ran')

    releaseKill()
    await Promise.all([filing, queued])
    expect((await listSideQuestions(PARENT)).find((q) => q.id === a.id)?.archivedAt).toBeTruthy()
  })

  it('restoreThread reports the SESSION state it actually achieved', async () => {
    const thread = await askThread(PARENT, { question: 'q' })
    await settle()
    await sideThreadManager.archiveThread(PARENT, thread.id)
    const { recordArchived } = await sideThreadManager.restoreThread(PARENT, thread.id)
    // A rubber-stamped `false` would let the drawer unlock a composer whose send the
    // server refuses; this is read back from the record.
    expect(recordArchived).toBe(false)
  })

  it('404s archive/restore for an unknown thread', async () => {
    await expect(sideThreadManager.archiveThread(PARENT, 'sth-nope'))
      .rejects.toMatchObject({ statusCode: 404 })
    await expect(sideThreadManager.restoreThread(PARENT, 'sth-nope'))
      .rejects.toMatchObject({ statusCode: 404 })
  })

  it('listThreads splits threads from legacy Q&As and flags archived', async () => {
    const { addSideQuestion } = await import('../../src/core/side-questions.js')
    await addSideQuestion(PARENT, 'legacy q', 'legacy a')
    const thread = await askThread(PARENT, { question: 'thread q' })
    await settle()

    let view = await sideThreadManager.listThreads(PARENT)
    expect(view.legacy.map((e) => e.question)).toEqual(['legacy q'])
    expect(view.threads).toHaveLength(1)
    expect(view.threads[0]!.archived).toBe(false)

    await updateSessionRecord(thread.threadSessionId, { archived: true })
    view = await sideThreadManager.listThreads(PARENT)
    expect(view.threads[0]!.archived).toBe(true)
  })
})

describe('sweeps', () => {
  it('archives standbys orphaned by a previous process at boot', async () => {
    const orphan = await sideThreadManager.ensureStandby(PARENT)
    // Simulate a restart: the TTL timer lived in the dead process's memory.
    sideThreadManager.stop()
    sideThreadManager.start()
    await settle()

    expect(mocks.terminateSession).toHaveBeenCalledWith(orphan, { force: true, by: 'walnut', why: 'side_thread_ended' })
    // The archive is a real store write after the terminate: on a slow runner it
    // lands after settle()'s microtask rounds, so wait for the record itself.
    await vi.waitFor(async () => {
      const record = await getSessionByClaudeId(orphan!)
      expect(record?.archived).toBe(true)
      expect(record?.archive_reason).toBe('side_thread_standby_orphan')
    }, { timeout: 10_000, interval: 50 })
  })

  it('terminates (never archives) a thread idle past 30 minutes', async () => {
    const thread = await askThread(PARENT, { question: 'q' })
    await settle()
    sideThreadManager.start()

    vi.setSystemTime(new Date('2026-08-31T11:00:00.000Z'))
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    await settle()

    expect(mocks.markExpectedTeardown).toHaveBeenCalledWith(thread.threadSessionId, 'side_thread_idle')
    expect(mocks.terminateSession).toHaveBeenCalledWith(thread.threadSessionId, { force: true, by: 'walnut', why: 'side_thread_ended' })
    expect((await getSessionByClaudeId(thread.threadSessionId))?.archived).toBeFalsy()
  })
})
