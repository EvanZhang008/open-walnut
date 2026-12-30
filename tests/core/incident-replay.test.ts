/**
 * Synthetic stream-tail scenarios for the fold/reconcile pipeline. Each one
 * builds a stream tail that disagrees with the session record and asserts the
 * correct verdict, so a regression in any guard/fold rule fails here.
 *
 * Scenarios:
 *   A: daemon tailer offset is frozen; UI idle, CLI running.
 *     Fold-side assertion: a tail with NO terminal evidence must not converge
 *     (the daemon-side self-heal is tested by the parity suite).
 *   B: server restart lands in the result window; record stuck
 *     'running' while the stream tail has result+idle. Must converge.
 *   C: resultEmitted seeded from a guessed task phase swallows the
 *     replayed result; record settles 'idle' but task stays IN_PROGRESS.
 *     Phase-debt reconcile must advance the phase without touching the record.
 *   D: invented event sequence with synthetic ids, stored as a fixture:
 *     an is_backgrounded grep (synth_000005) has no terminal event;
 *     the CLI ends the turn (result turns=16 + idle). gatingBgCount must be 0
 *     and the verdict turnEnded.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants())
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { foldSessionTail, reconcileProcessStatus } from '../../src/core/session-reconcile.js'
import {
  createSessionRecord,
  updateSessionRecord,
  getSessionByClaudeId,
  _resetSessionTrackerForTesting,
} from '../../src/core/session-tracker.js'
import { closeDb } from '../../src/core/session-db.js'
import { foldLine, initialFoldState, assembleSnapshot } from '../../src/providers/daemon-fold.js'
import { WALNUT_HOME, TASKS_FILE } from '../../src/constants.js'

const FIXTURE_DIR = path.join(__dirname, '..', 'fixtures', 'incident-replays')
const CWD = '/Users/test/incident-replay'

function user(sid: string): string {
  return JSON.stringify({ type: 'user', session_id: sid, message: { role: 'user', content: [{ type: 'text', text: 'go' }] } })
}
function assistant(sid: string): string {
  return JSON.stringify({
    type: 'assistant', session_id: sid,
    message: { id: 'm1', role: 'assistant', model: 'mock', content: [{ type: 'text', text: 'working...' }] },
  })
}
function result(sid: string, turns: number): string {
  return JSON.stringify({
    type: 'result', subtype: 'success', is_error: false, num_turns: turns,
    duration_ms: 1000, result: 'done', session_id: sid, total_cost_usd: 0.01,
  })
}
function idle(sid: string): string {
  return JSON.stringify({ type: 'system', subtype: 'session_state_changed', session_id: sid, state: 'idle' })
}

let streamsDir: string
let savedStreamsEnv: string | undefined
let tmpDir: string

async function writeStream(sid: string, content: string): Promise<void> {
  await fsp.mkdir(streamsDir, { recursive: true })
  await fsp.writeFile(path.join(streamsDir, `${sid}.jsonl`), content)
}

beforeEach(async () => {
  tmpDir = WALNUT_HOME
  savedStreamsEnv = process.env.WALNUT_STREAMS_DIR
  streamsDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'walnut-incident-replay-'))
  process.env.WALNUT_STREAMS_DIR = streamsDir
  closeDb()
  _resetSessionTrackerForTesting()
  await fsp.rm(tmpDir, { recursive: true, force: true })
  await fsp.mkdir(tmpDir, { recursive: true })
  await fsp.mkdir(path.dirname(TASKS_FILE), { recursive: true })
})

afterEach(async () => {
  closeDb()
  _resetSessionTrackerForTesting()
  await fsp.rm(tmpDir, { recursive: true, force: true })
  await fsp.rm(streamsDir, { recursive: true, force: true })
  if (savedStreamsEnv === undefined) delete process.env.WALNUT_STREAMS_DIR
  else process.env.WALNUT_STREAMS_DIR = savedStreamsEnv
})

describe('scenario A, frozen tailer: mid-turn tail must NOT converge', () => {
  it('a tail whose turn is visibly mid-flight (no result after anchor) refuses convergence', async () => {
    const sid = 'incident-a'
    // The CLI is still working while the tailer is frozen: the stream tail shows
    // a live turn: user → assistant output, NO result, NO idle. The reconcile
    // channel must refuse (R1: no positive terminal evidence), leaving liveness
    // to decide, and never manufacture completion for a running turn.
    await writeStream(sid, [user(sid), assistant(sid), assistant(sid)].join('\n') + '\n')
    await createSessionRecord(sid, '', 'proj', CWD, { pid: process.pid })
    const record = await updateSessionRecord(sid, {
      process_status: 'running',
      last_status_change: new Date(Date.now() - 3600_000).toISOString(),
    })

    const outcome = await reconcileProcessStatus(record, { isAlive: true })
    expect(outcome).toEqual({ converged: false, reason: 'turn-not-terminal' })
    expect((await getSessionByClaudeId(sid))?.process_status).toBe('running')
  })
})

describe('scenario B, result lost across a restart: stuck running must converge', () => {
  it('record stuck running + stream tail proves result(turns=3)+idle → converged', async () => {
    const sid = 'incident-b'
    // The turn is complete (result turns=3 + idle in the stream), but a server
    // restart in the result window leaves the record 'running', so only the
    // reconcile can pull it back.
    await writeStream(sid, [user(sid), assistant(sid), result(sid, 3), idle(sid)].join('\n') + '\n')
    await createSessionRecord(sid, '', 'proj', CWD)
    const record = await updateSessionRecord(sid, {
      process_status: 'running',
      last_status_change: new Date(Date.now() - 2 * 3600_000).toISOString(),
    })

    const outcome = await reconcileProcessStatus(record, { isAlive: false })
    expect(outcome).toEqual({ converged: true, from: 'running', to: 'stopped' })
    const after = await getSessionByClaudeId(sid)
    expect(after?.process_status).toBe('stopped')
    expect(after?.status_reason).toBe('reconciled_authoritative')
  })
})

describe('scenario C, swallowed result: task stuck IN_PROGRESS behind a settled record', () => {
  it('phase debt converges the task to NEED_ACTION without touching the idle record', async () => {
    const { addTaskFull, getTask } = await import('../../src/core/task-manager.js')
    const task = await addTaskFull({
      title: 'incident-c task', type: 'task', status: 'in_progress', phase: 'IN_PROGRESS',
      project: 'proj', source: 'local', created_at: new Date().toISOString(),
    } as any)

    const sid = 'incident-c'
    // Terminal state: the stream has a result (turns=5) + idle; the session
    // record is settled to idle (companion idle takes the "already completed"
    // branch); but the result event itself is swallowed by the resultEmitted
    // guard, so the task phase does not advance.
    await writeStream(sid, [user(sid), assistant(sid), result(sid, 5), idle(sid)].join('\n') + '\n')
    await createSessionRecord(sid, task.id, 'proj', CWD)
    const record = await updateSessionRecord(sid, {
      process_status: 'idle',
      last_status_change: new Date(Date.now() - 3600_000).toISOString(),
    })

    const outcome = await reconcileProcessStatus(record, { isAlive: true })
    expect(outcome.converged).toBe(true)
    expect((outcome as { phaseSynced?: boolean }).phaseSynced).toBe(true)
    expect((await getTask(task.id)).phase).toBe('NEED_ACTION')
    expect((await getSessionByClaudeId(sid))?.process_status).toBe('idle') // untouched
  })
})

describe('scenario D, synthetic event sequence: backgrounded grep must not gate turn-over', () => {
  it('fold of the fixture tail: gatingBgCount=0, turnEnded, synth_000005 visible-but-backgrounded', async () => {
    const content = await fsp.readFile(
      path.join(FIXTURE_DIR, 'incident-d-backgrounded-grep.shape.jsonl'), 'utf-8')
    const fold = foldSessionTail(content)

    expect(fold.foundTurnAnchor).toBe(true)
    // The backgrounded grep: started + is_backgrounded, NO terminal event.
    expect(fold.bgTasks['synth_000005']).toBeDefined()
    expect(fold.bgTasks['synth_000005'].status).toBe('running')
    expect(fold.bgTasks['synth_000005'].isBackgrounded).toBe(true)
    // The other four local_bash tasks all reached terminal.
    for (const tid of ['synth_000002', 'synth_000003', 'synth_000004', 'synth_000006']) {
      expect(fold.bgTasks[tid]?.status).toBe('completed')
    }
    // Key assertion: the CLI ends the turn (result turns=16 + idle), and the
    // backgrounded task must not gate. Counting it as gating work would hold
    // the turn active for as long as the grep runs.
    expect(fold.gatingBgCount).toBe(0)
    expect(fold.lastResult?.numTurns).toBe(16)
    expect(fold.trailingIdle).toBe(true)
    expect(fold.turnEnded).toBe(true)
    expect(fold.workStatus).toBe('agent_complete')

    // The incremental daemon fold must agree with the historical tail fold.
    // Restart builds from byte zero, not from a made-up task phase.
    let state = initialFoldState()
    let offset = 0
    for (const line of content.trim().split('\n')) {
      offset += Buffer.byteLength(line) + 1
      state = foldLine(state, line, offset)
    }
    const snapshot = assembleSnapshot({ foldState: state, pendingCtrl: null, dead: false, pid: null, exitCode: null })
    expect(snapshot.turnActive).toBe(false)
    expect(snapshot.gatingBgCount).toBe(fold.gatingBgCount)
    expect(snapshot.detachedBgCount).toBe(1)
  })

  it('keeps the session running until its detached task finishes', async () => {
    const sid = 'incident-d'
    const content = await fsp.readFile(
      path.join(FIXTURE_DIR, 'incident-d-backgrounded-grep.shape.jsonl'), 'utf-8')
    await writeStream(sid, content)
    await createSessionRecord(sid, '', 'proj', CWD, { pid: process.pid })
    const record = await updateSessionRecord(sid, {
      process_status: 'running',
      last_status_change: new Date(Date.now() - 900_000).toISOString(), // stale record
    })

    const outcome = await reconcileProcessStatus(record, { isAlive: true })
    expect(outcome).toEqual({ converged: false, reason: 'detached-bg-running' })
    expect((await getSessionByClaudeId(sid))?.process_status).toBe('running')

    await fsp.appendFile(path.join(streamsDir, `${sid}.jsonl`), JSON.stringify({
      type: 'system', subtype: 'task_notification', session_id: sid,
      task_id: 'synth_000005', status: 'completed',
    }) + '\n')
    expect(await reconcileProcessStatus(record, { isAlive: true }))
      .toEqual({ converged: true, from: 'running', to: 'idle' })
    expect((await getSessionByClaudeId(sid))?.process_status).toBe('idle')
  })
})
