/**
 * Every line held for the end of a turn has a release, whoever stored it and whatever happened
 * since (src/core/sessions/queue-after-turn.ts).
 *
 * A line held for after the turn, handed to the host that runs the session, must go out at the next
 * turn end. Background commands can keep the session Running past that point (the runner waits for
 * them before it settles), so the hold must not read Running as a turn. The CLI's own turn ends at
 * each result; only its background work runs on.
 *
 * The class: a held row loses its release when the module that releases it does not know of it (a
 * writer that never told it, a restart, a session taken back from its host, a row moved to another
 * session id) or misreads its turn (background work read as a turn). Its guards:
 *   - the sweep reads the durable queue every lap, so a row any path stored is released by it;
 *   - the turn is the CLI's own: background work alone never holds a line;
 *   - a ratchet over src/: every file that touches these holds is listed with its role, so a new
 *     holder of such lines outside the durable queue is seen and given a release path.
 *
 * Real queue file, real bus, real judge; only the runner's view of the turn is scripted.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-after-turn-holders'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { ClaudeCodeSession, sessionRunner } from '../../../src/providers/claude-code-session.js'
import { bus, EventNames } from '../../../src/core/event-bus.js'
import { enqueueMessage, getQueue, resetCache, sendMessageToSession } from '../../../src/core/session-message-queue.js'
import { migrateSessionQueue } from '../../../src/core/session-queue-park.js'
import { createSessionRecord } from '../../../src/core/session-tracker.js'
import { _resetJudgeOfForTesting, forgetHostJudged, noteHostJudged } from '../../../src/core/sessions/judge-of.js'
import {
  AFTER_TURN_REASON, holdsForRunningTurn, releaseAfterTurn, startQueueAfterTurn, stopQueueAfterTurn, sweepAfterTurnHolds,
} from '../../../src/core/sessions/queue-after-turn.js'
import { endKeptWork } from '../../helpers/end-kept-work.js'

const running = new Set<string>()
const backgroundOnly = new Set<string>()
let sends: string[] = []

beforeEach(async () => {
  await endKeptWork()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  resetCache()
  _resetJudgeOfForTesting()
  running.clear()
  backgroundOnly.clear()
  sends = []
  vi.spyOn(sessionRunner, 'isTurnRunning').mockImplementation((sid: string) => running.has(sid))
  vi.spyOn(sessionRunner, 'onlyBackgroundRuns').mockImplementation((sid: string) => backgroundOnly.has(sid))
  bus.subscribe('test-holders-sends', (e) => {
    if (e.name === EventNames.SESSION_SEND) sends.push((e.data as { sessionId: string }).sessionId)
  }, { global: true, interest: [EventNames.SESSION_SEND] })
})

afterEach(async () => {
  await endKeptWork()
  stopQueueAfterTurn()
  bus.unsubscribe('test-holders-sends')
  vi.restoreAllMocks()
  _resetJudgeOfForTesting()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

async function until(what: string, ok: () => Promise<boolean> | boolean, ms = 8_000): Promise<void> {
  const end = Date.now() + ms
  while (!(await ok())) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`)
    await new Promise((r) => setTimeout(r, 25))
  }
}

/** A held row stored the way a writer that never tells queue-after-turn would store it. */
const storeHeld = (sid: string, text: string) => enqueueMessage(sid, text, { heldReason: AFTER_TURN_REASON })
const statusOf = async (sid: string, id: string) => (await getQueue(sid)).find((m) => m.id === id)?.status

describe('the sweep releases every held row the durable queue holds', () => {
  it('a row a writer stored without telling this module goes out at the next lap once its turn ended', async () => {
    const row = await storeHeld('w1', 'after the turn')
    await sweepAfterTurnHolds()
    await until('the row to go out', async () => sends.includes('w1'))
    expect(await statusOf('w1', row.id)).not.toBe('parked')
  })

  it('the sweep\'s own clock reads the queue: a row stored after boot, never noted, goes at the next 30 s lap', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    try {
      await startQueueAfterTurn()
      const row = await storeHeld('w0', 'stored after boot')
      expect(sends).toEqual([])
      vi.advanceTimersByTime(30_000)
      await until('the lap to release the row', async () => sends.includes('w0'))
      expect(await statusOf('w0', row.id)).not.toBe('parked')
    } finally {
      vi.useRealTimers()
    }
  })

  it('a hold a restart left behind (no note in this process) goes out at boot', async () => {
    const row = await storeHeld('w2', 'left by a restart')
    resetCache()
    await startQueueAfterTurn()
    await until('the leftover to go out', async () => sends.includes('w2'))
    expect(await statusOf('w2', row.id)).not.toBe('parked')
  })

  it('a session its host judges is left to its host; taken back by the leader, the next lap releases its row here', async () => {
    noteHostJudged('w3', 'devbox')
    const row = await storeHeld('w3', 'waits for its hand to the host')
    // The lap arms nothing for a session this server does not judge.
    await sweepAfterTurnHolds()
    expect(sends).toEqual([])
    expect(await statusOf('w3', row.id)).toBe('parked')
    // The leader takes the session back (host-handover.ts takeStartBack): nobody tells this module.
    forgetHostJudged('w3')
    await sweepAfterTurnHolds()
    await until('the taken-back row to go out', async () => sends.includes('w3'))
  })

  it('a held row moved to another session id goes out under its new id', async () => {
    const row = await storeHeld('w4-old', 'moved with its session')
    await migrateSessionQueue('w4-old', 'w4-new')
    await sweepAfterTurnHolds()
    await until('the moved row to go out', async () => sends.includes('w4-new'))
    expect(await statusOf('w4-new', row.id)).not.toBe('parked')
  })

  it('a row whose turn still runs waits for it, lap after lap', async () => {
    running.add('w5')
    const row = await storeHeld('w5', 'not yet')
    expect(await releaseAfterTurn('w5', { viaEvent: false })).toBe('running')
    expect(await statusOf('w5', row.id)).toBe('parked')
  })
})

describe('the turn a hold waits on is the CLI\'s own, never its background work', () => {
  it('a session Running only for its background work releases the held row', async () => {
    await createSessionRecord('b1', 'task-b1', 'proj', '/tmp', { initialProcessStatus: 'running' })
    const row = await storeHeld('b1', 'after the turn')
    expect(await releaseAfterTurn('b1', { viaEvent: true })).toBe('running')
    // The CLI's turn ended; a background command runs on and keeps the session Running.
    backgroundOnly.add('b1')
    expect(await releaseAfterTurn('b1', { viaEvent: true })).toBe('released')
    expect(await statusOf('b1', row.id)).toBe('pending')
  })

  it('a send that asks to wait for the turn is not held while only background work runs', async () => {
    await createSessionRecord('b2', 'task-b2', 'proj', '/tmp', { initialProcessStatus: 'running' })
    expect(await holdsForRunningTurn('b2')).toBe(true)
    backgroundOnly.add('b2')
    expect(await holdsForRunningTurn('b2')).toBe(false)
    const row = await sendMessageToSession('b2', 'now, please', { source: 'mobile', afterTurn: true })
    expect(row.status).toBe('pending')
  })

  it('a person\'s own words from the console never wait for a running turn, a card reply included', async () => {
    // A turn can run for a long time, so a card reply must not be held for its end. The send has
    // the shape of a card reply that asks for the hold (thread-reply.ts sendReplies): the person's
    // text, the reply row prefix, afterTurn.
    await createSessionRecord('c1', 'task-c1', 'proj', '/tmp', { initialProcessStatus: 'running' })
    const reply = { source: 'ui', taskId: 'task-c1', hinted: true, messageId: 'qm-reply-00000000-0000-4000-8000-000000000001', afterTurn: true } as const
    running.add('c1')
    expect((await sendMessageToSession('c1', 'paint the shed after the seed list is done', reply)).status).toBe('pending')
    expect(sends).toEqual(['c1'])
    // A task's note asked for after the turn still waits, and a wait asked for from a phone too.
    expect((await sendMessageToSession('c1', 'a note', { source: 'agent', taskId: 'task-c1', afterTurn: true })).status).toBe('parked')
    expect((await sendMessageToSession('c1', 'after this turn', { source: 'mobile', afterTurn: true })).status).toBe('parked')
  })

  it('thread-reply.ts asks the turn\'s end only for a task\'s reply, never for a person\'s', async () => {
    const src = await fsp.readFile(path.join(__dirname, '../../../src/core/org/thread-reply.ts'), 'utf8')
    expect(src).toContain("...(human ? {} : { afterTurn: true })")
    expect(src).not.toMatch(/messageId: qm, afterTurn: true/)
  })

  it('the background ledger saying the CLI\'s turn is over releases the row at once, not at the next lap', async () => {
    await startQueueAfterTurn()
    await createSessionRecord('b3', 'task-b3', 'proj', '/tmp', { initialProcessStatus: 'running' })
    running.add('b3')
    // Stored without a note, then watched by one lap whose look finds the turn running: no timer is
    // left that could release it, and the next lap is 30 s away.
    const row = await storeHeld('b3', 'after the turn')
    const looked = vi.mocked(sessionRunner.isTurnRunning).mock.calls.length
    await sweepAfterTurnHolds()
    await until('the lap\'s look to find the turn running', () => vi.mocked(sessionRunner.isTurnRunning).mock.calls.slice(looked).some(([sid]) => sid === 'b3'))
    expect(await statusOf('b3', row.id)).toBe('parked')
    // The CLI's turn ends; a background command runs on. A ledger update that still says the
    // foreground runs ends nothing; the one that says it is over releases the row.
    running.delete('b3')
    backgroundOnly.add('b3')
    bus.emit(EventNames.SESSION_BACKGROUND_TASKS, { sessionId: 'b3', inFlight: 1, foregroundActive: true, tasks: [] }, ['web-ui'], { source: 'session-runner' })
    bus.emit(EventNames.SESSION_BACKGROUND_TASKS, { sessionId: 'b3', inFlight: 1, foregroundActive: false, tasks: [] }, ['web-ui'], { source: 'session-runner' })
    await until('the row to go out', async () => sends.includes('b3'), 5_000)
  })

  it('a prompt that waits for an answer keeps the row held, even with the CLI\'s own turn over', async () => {
    await createSessionRecord('b4', 'task-b4', 'proj', '/tmp', { initialProcessStatus: 'running' })
    const row = await storeHeld('b4', 'not an answer to the prompt')
    backgroundOnly.add('b4')
    const pending = vi.spyOn(sessionRunner, 'hasPendingPermission').mockImplementation((sid: string) => sid === 'b4')
    expect(await releaseAfterTurn('b4', { viaEvent: true })).toBe('running')
    expect(await statusOf('b4', row.id)).toBe('parked')
    pending.mockReturnValue(false)
    expect(await releaseAfterTurn('b4', { viaEvent: true })).toBe('released')
  })

  it('a line the runner writes while only background work runs starts a turn: background-only ends at the write', async () => {
    const s = new ClaudeCodeSession('task-bg-write', 'proj', '/bin/true')
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const raw = s as any
    raw._transport = {
      writeMessage: (_m: string, o?: { onDispatch?: () => void }) => { o?.onDispatch?.(); return true },
      writeRaw: () => true, writeSyntheticUserEvent: () => {}, deletePipe: () => {}, kill: () => {}, stop: async () => {},
      hasPipe: true, fileSize: 0, pid: 12345,
    }
    raw.claudeSessionId = 'sess-bg-write'
    // A result withheld for a background subagent: the session reads Running, the turn's result not settled.
    raw._processStatus = 'running'
    raw._turnResultEmitted = false
    raw._bgTasks.set('bg-1', { status: 'running' })
    raw._foregroundActive = false
    expect(s.onlyBackgroundRuns()).toBe(true)
    expect(await s.writeMessage('the line held for after the turn')).toBe(true)
    // A second held line must not read this as background-only and follow it into the same turn.
    expect(s.onlyBackgroundRuns()).toBe(false)
  })

  it('a background command\'s follow-up result after the write ends the CLI\'s follow-up, not the written line\'s turn', async () => {
    const s = new ClaudeCodeSession('task-bg', 'proj', '/bin/true')
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const raw = s as any
    raw._transport = {
      writeMessage: (_m: string, o?: { onDispatch?: () => void }) => { o?.onDispatch?.(); return true },
      writeRaw: () => true, writeSyntheticUserEvent: () => {}, deletePipe: () => {}, kill: () => {}, stop: async () => {},
      hasPipe: true, fileSize: 0, pid: 12345, isRemote: false, processName: 'claude', outputFile: null, host: null,
      imageCache: new Map(), lastEventAt: 0, tailOffset: 0,
    }
    raw._active = true
    raw.claudeSessionId = 'sess-bg-follow'
    raw._processStatus = 'running'
    raw._turnResultEmitted = false
    raw._bgTasks.set('bg-y', { status: 'running', isBackgrounded: true })
    raw._foregroundActive = false
    const feed = (ev: Record<string, unknown>) => raw.handleStreamLine(JSON.stringify({ session_id: 'sess-bg-follow', ...ev }))
    const result = (extra: Record<string, unknown> = {}) => ({ type: 'result', subtype: 'success', is_error: false, duration_ms: 10, num_turns: 1, result: 'ok', usage: { input_tokens: 1, output_tokens: 1 }, ...extra })
    // Held line A goes out while only background work Y runs.
    expect(await s.writeMessage('line A, held for after the turn')).toBe(true)
    expect(s.onlyBackgroundRuns()).toBe(false)
    // An earlier background command's follow-up ends before A's turn: A's turn still runs, so B waits.
    feed(result({ origin: { kind: 'task-notification' } }))
    expect(s.onlyBackgroundRuns()).toBe(false)
    // A's own result: its turn is over, Y runs on: background-only again, B may go.
    feed({ type: 'assistant', message: { id: 'msg-a', type: 'message', role: 'assistant', model: 'm', content: [{ type: 'text', text: 'done with A' }], usage: { input_tokens: 1, output_tokens: 1 } } })
    feed(result())
    expect(s.onlyBackgroundRuns()).toBe(true)
    // With no line awaiting its turn, a follow-up result ends the foreground as before.
    raw._foregroundActive = true
    feed(result({ origin: { kind: 'task-notification' } }))
    expect(s.onlyBackgroundRuns()).toBe(true)
  })

  it('the runner reads background-only from its own state: the CLI quiet, background work in flight', () => {
    const s = new ClaudeCodeSession('task-bg', 'proj', '/bin/true')
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const raw = s as any
    expect(s.onlyBackgroundRuns()).toBe(false)
    raw._bgTasks.set('bg-1', { status: 'running', isBackgrounded: true })
    // The foreground turn runs (or nothing is known yet): not background-only.
    raw._foregroundActive = true
    expect(s.onlyBackgroundRuns()).toBe(false)
    raw._foregroundActive = undefined
    expect(s.onlyBackgroundRuns()).toBe(false)
    // The CLI's turn ended: a detached command runs on.
    raw._foregroundActive = false
    expect(s.onlyBackgroundRuns()).toBe(true)
    // A subagent the turn waits on counts the same.
    raw._bgTasks.set('bg-1', { status: 'running' })
    expect(s.onlyBackgroundRuns()).toBe(true)
    // Everything ended: an idle CLI, not background work.
    raw._bgTasks.set('bg-1', { status: 'completed' })
    expect(s.onlyBackgroundRuns()).toBe(false)
  })
})

/**
 * Every file under src/ that stores, moves, hands, reads or releases a line held for the end of a
 * turn, with its role. A new file here is a new holder: keep its line a row of the durable queue
 * (session-message-queue.ts enqueueMessage `heldReason`), which every lap of queue-after-turn
 * reads, and add it with its role. A holder that keeps such lines anywhere else (a map in memory,
 * another file) has no release, which is the bug this guards.
 */
const HOLD_FILES: Record<string, string> = {
  'src/core/relay-fates.ts': 'defines the reason',
  'src/core/sessions/queue-after-turn.ts': 'releases: its sweep reads the durable queue every lap',
  'src/core/sessions/handed-holds.ts': 'host: queues handed lines as rows of its durable queue (queueLinesOnHost)',
  'src/core/sessions/handed-holds-back.ts': 'a session taken back from its host: the leader queues the lines the host still holds, by id, then the host removes them',
  'src/core/session-channel/leader-boot.ts': 'leader: asks a host for the held lines it keeps at each link of its channel (handed-holds-back.ts)',
  'src/core/sessions/host-lifecycle.ts': 'host: the lifecycle members that list and remove the held lines its leader takes back (handed-holds-back.ts)',
  'src/core/session-channel/host-boot.ts': 'host: its routes enqueue handed lines through handed-holds.ts',
  'src/core/session-channel/host-resend.ts': 'host: starts queue-after-turn with the resend family',
  'src/web/server.ts': 'leader: starts queue-after-turn',
  'src/core/session-message-queue.ts': 'stores held rows in the durable queue; takes them for a host only until it took them',
  'src/core/session-queue-park.ts': 'reads and sets aside held rows in the durable queue; moves rows between session ids',
  'src/core/sessions/delivery-retry.ts': 'reads: never retries a held row',
  'src/core/sessions/event-rows.ts': 'reads: a held row is no event row',
  'src/core/event-types.ts': 'the stored row\'s fact says it is held: holds nothing',
  'src/core/session-channel/fact-keys.ts': 'classifies that fact\'s key: holds nothing',
  'src/core/sessions/voice-aside.ts': 'reads: a held row gets no answer beside the step it waits out',
  'src/core/sessions/host-queue-rows.ts': 'reads: presents a held row as pending (presentQueueRows, the leader\'s queue read and the companion\'s of a host-run session)',
  'src/web/routes/session-chat.ts': 'reads: presents a held row as pending',
  'src/web/routes/session-send-v1.ts': 'reads: answers a send that was held',
  'src/core/sessions/session-lifecycle.ts': 'sets held rows aside at a Stop',
  'src/core/offline-merge/apply-session-act.ts': 'sets held rows aside at a Stop made through the companion while this server was away',
  'src/core/sessions/session-stop.ts': 'sets held rows aside at a Stop',
  'src/providers/host-judged-send.ts': 'hands held rows to the host; a row stays in the durable queue until the host took it (putBack)',
  'src/providers/host-lines.ts': 'reads: a held row crosses to its host as a line that carries its hold (host-judged-send.ts and host-resume.ts hand it)',
  'src/providers/host-handover.ts': 'reads: parks only the rows that would run',
  'src/providers/host-resume.ts': 'reads: lines waiting include held rows',
  // Senders that ask for the hold (sendMessageToSession `afterTurn`): their line is a row of the durable queue.
  'src/core/org/thread-reply.ts': 'sends: a task\'s card reply, held for the receiver\'s turn end (his own goes at once since 2026-12-03: one waited 936 s)',
  'src/core/org/organize/ask.ts': 'sends: the Organize key\'s request to the agent of its cards, held for the receiver\'s turn end',
  'src/core/org/thread-snooze-wake.ts': 'sends: the note of a snooze that ended (sendThreadNote), held for the receiver\'s turn end',
  'src/core/org/thread-recheck.ts': 'sends: a thread note (sendThreadNote), held for the receiver\'s turn end when asked',
  'src/core/org/reply-card-told.ts': 'sends: a late refusal of a decision line, held for the receiver\'s turn end',
}

const MARK = /AFTER_TURN_REASON|queue-after-turn\.js|handed-holds(-back)?\.js|\bafterTurn\b/

async function srcFiles(dir: string): Promise<string[]> {
  const out: string[] = []
  for (const e of await fsp.readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) out.push(...await srcFiles(p))
    else if (/\.tsx?$/.test(e.name)) out.push(p)
  }
  return out
}

describe('the holders of lines held for the turn\'s end', () => {
  it('every file that touches them is listed with its role, and every listed file still does', async () => {
    const root = path.resolve(__dirname, '../../..')
    const found: string[] = []
    for (const f of await srcFiles(path.join(root, 'src'))) {
      if (MARK.test(await fsp.readFile(f, 'utf8'))) found.push(path.relative(root, f).split(path.sep).join('/'))
    }
    const unlisted = found.filter((f) => !(f in HOLD_FILES)).sort()
    expect(unlisted, 'a new holder of after-turn lines: keep each a row of the durable queue (enqueueMessage heldReason), which queue-after-turn\'s every lap reads, then list the file in HOLD_FILES with its role').toEqual([])
    expect(Object.keys(HOLD_FILES).filter((f) => !found.includes(f)).sort(), 'listed files that no longer touch the holds: remove them').toEqual([])
  })
})
