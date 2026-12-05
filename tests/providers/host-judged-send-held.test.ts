/**
 * The leader's hand of a host-run session's lines and its ledger of what the host still holds
 * (src/providers/host-judged-send.ts deliver, src/core/org/host-held-lines.ts), through the real
 * deliver(): at every moment of a hand his line is in this queue or in the ledger, even while
 * another writer holds the sessions.sqlite lock (review 2026-12-05, M2 round 1, F4); a line the host
 * already started is never kept again when its send is put back and sent once more (F1); a session
 * taken back leaves the ledger.
 *
 * Real: SessionRunner, both queues' store, judge-of, the ledger. Faked: the leader side's requests to
 * the host (a recorder), and the host's facts, emitted as the leader's channel says them.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { spawn } from 'node:child_process'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-host-judged-send-held'))
vi.mock('../../src/providers/daemon-connection.js', () => ({ disconnectAllDaemons: vi.fn() }))
vi.mock('../../src/providers/cloud-session-link.js', () => ({ CloudSessionLink: vi.fn() }))

import { harness, probeSetup, probeTeardown, settle } from '../helpers/runner-probe-harness.js'
import { _resetHostJudgedRunnerForTesting } from '../../src/providers/host-judged-runner.js'
import { _waitingForTesting, redeliverWaitingFor } from '../../src/providers/host-judged-send.js'
import { takeStartBack } from '../../src/providers/host-handover.js'
import { _resetJudgeOfForTesting, noteHostJudged } from '../../src/core/sessions/judge-of.js'
import { _setActiveLeaderSideForTesting } from '../../src/core/session-channel/leader-boot.js'
import { _resetHostSessionTasksForTesting } from '../../src/core/session-channel/leader-tasks.js'
import { _resetRemoteJudgedSessionsForTesting } from '../../src/providers/remote-judged-session.js'
import { _stopHandBackRetriesForTesting } from '../../src/core/sessions/handed-holds-back.js'
import type { LeaderSide } from '../../src/core/session-channel/leader-side.js'
import { applyHanded } from '../helpers/handed-rows.js'
import { bus, EventNames } from '../../src/core/event-bus.js'
import { SESSION_DB_PATH, sessionLockWaitStats } from '../../src/core/session-db.js'
import { composeHinted, renderHintBlock } from '../../src/core/hints/hint-format.js'
import { heldOnHost, noteHeldOnHost, noteHostReportsLines, resetHostHeldForTesting, startHostHeldLines } from '../../src/core/org/host-held-lines.js'

const SID = '50000000-0000-4000-8000-0000000000f4'
const HOST = 'devbox'
const OVEN = 'th-0000000000c3'
const hinted = (words: string) => composeHinted(words, { before: [renderHintBlock('threads', `filed under thread ${OVEN} "Oven plan"`)], after: [] })

function fakeSide(answer: (body: Record<string, unknown>) => Promise<{ ok: boolean; error?: string }>) {
  const sent: Array<Record<string, unknown>> = []
  _setActiveLeaderSideForTesting({ sendToHost: async (_host: string, body: Record<string, unknown>) => { sent.push(body); return answer(body) } } as unknown as LeaderSide)
  return sent
}

async function hostRow() {
  await applyHanded({
    hostId: HOST, renames: [], cursor: { logId: 'L', seq: 1 },
    rows: [{ sid: SID, born: true, patch: { claudeSessionId: SID, taskId: '', project: 'p', host: HOST, judge: 'host', process_status: 'idle', startedAt: 'x', lastActiveAt: 'x', messageCount: 0 } }],
  })
  noteHostJudged(SID, HOST)
}

/** Another process takes the store's write lock and keeps it until `release()`. */
async function holdWriteLock(): Promise<{ release: () => Promise<void> }> {
  const holder = spawn(process.execPath, ['-e', `
    const { Database } = require('bun:sqlite')
    const db = new Database(${JSON.stringify(SESSION_DB_PATH)})
    db.exec('PRAGMA busy_timeout = 5000')
    db.exec('BEGIN IMMEDIATE'); db.exec("UPDATE sessions SET title = title WHERE claude_session_id = 'none'")
    console.log('locked')
    process.stdin.once('data', () => { db.exec('COMMIT'); db.close(); process.exit(0) })
  `], { stdio: ['pipe', 'pipe', 'inherit'] })
  await new Promise<void>((resolve, reject) => {
    holder.stdout!.on('data', (d) => { if (String(d).includes('locked')) resolve() })
    holder.once('exit', (code) => reject(new Error(`the lock holder exited with code ${code} before it held the lock`)))
  })
  const exited = new Promise<void>((resolve) => holder.once('exit', () => resolve()))
  return { release: async () => { holder.stdin!.end('go\n'); await exited } }
}

let stop: () => void = () => {}
beforeEach(async () => {
  await probeSetup()
  _resetJudgeOfForTesting()
  _resetRemoteJudgedSessionsForTesting()
  _resetHostJudgedRunnerForTesting()
  _resetHostSessionTasksForTesting()
  resetHostHeldForTesting()
  stop = startHostHeldLines()
  noteHostReportsLines(HOST, true)
})
afterEach(async () => {
  stop()
  resetHostHeldForTesting()
  _stopHandBackRetriesForTesting()
  _setActiveLeaderSideForTesting(null)
  _resetHostJudgedRunnerForTesting()
  _resetJudgeOfForTesting()
  _resetRemoteJudgedSessionsForTesting()
  await probeTeardown()
})

const heldIds = () => (heldOnHost(SID, HOST).get(OVEN) ?? []).map((l) => l.id)

describe('a hand of his line to its host', () => {
  it('while another writer holds the store\'s lock, his line is in this queue or in the ledger at every moment (F4)', async () => {
    const h = harness()
    h.runner.init()
    await settle(100)
    await hostRow()
    const { enqueueMessage, getQueue } = await import('../../src/core/session-message-queue.js')
    await enqueueMessage(SID, hinted('How many loaves?'), { id: 'qm-f4-1', sentBy: 'person' })
    const sent = fakeSide(async () => ({ ok: true }))
    const lock = await holdWriteLock()
    const retries = sessionLockWaitStats().retries
    let released = false
    const gaps: string[] = []
    bus.emit(EventNames.SESSION_SEND, { sessionId: SID, message: 'How many loaves?' }, ['*'], { source: 'mobile' })
    try {
      // Every turn of the loop until the host has it: a turn end applied at that moment would copy the ledger now.
      for (let tick = 0; tick < 20_000 && !(released && sent.length > 0 && _waitingForTesting(SID).sessions === 0); tick++) {
        const queued = (await getQueue(SID)).some((m) => m.id === 'qm-f4-1')
        if (!queued && !heldIds().includes('qm-f4-1')) gaps.push(`tick ${tick}`)
        // Held long enough that a write of this hand waited for the lock, then let go.
        if (!released && sessionLockWaitStats().retries - retries >= 3) { await lock.release(); released = true }
        await new Promise((r) => setImmediate(r))
      }
    } finally { if (!released) await lock.release() }
    expect(released).toBe(true)
    expect(sent).toHaveLength(1)
    expect(gaps).toEqual([])
    expect(heldIds()).toEqual(['qm-f4-1'])
  })

  it('a send whose answer was lost after the host started the line: sent again, it is not kept as held (F1)', async () => {
    const h = harness()
    h.runner.init()
    await settle(100)
    await hostRow()
    const { enqueueMessage, getQueue } = await import('../../src/core/session-message-queue.js')
    await enqueueMessage(SID, hinted('How many loaves?'), { id: 'qm-f1-1', sentBy: 'person' })
    let tries = 0
    const sent = fakeSide(async () => {
      tries++
      if (tries === 1) {
        // The host queued and started the line; its fact reached the leader before the send's answer, which was lost.
        bus.emit(EventNames.SESSION_USER_LINE, { sessionId: SID, uuid: 'line-1', rowIds: ['qm-f1-1'] }, ['*'], { source: 'host-channel' })
        throw new Error('the host devbox is not connected')
      }
      return { ok: true }
    })
    bus.emit(EventNames.SESSION_SEND, { sessionId: SID, message: 'How many loaves?' }, ['*'], { source: 'mobile' })
    await vi.waitFor(() => expect(_waitingForTesting(SID).scheduled).toBe(true))
    expect((await getQueue(SID)).map((m) => m.id)).toEqual(['qm-f1-1'])
    expect(await redeliverWaitingFor(HOST)).toBe(1)
    await vi.waitFor(async () => expect(await getQueue(SID)).toEqual([]))
    expect(sent).toHaveLength(2)
    // The host takes an id once: it says nothing more of it, so the ledger must not keep it.
    expect(heldIds()).toEqual([])
  })

  it('a session taken back from its host leaves the ledger', async () => {
    await hostRow()
    await noteHeldOnHost(SID, [{ id: 'qm-back-1', message: hinted('And rolls?'), enqueuedAt: new Date().toISOString() }])
    expect(heldIds()).toEqual(['qm-back-1'])
    await takeStartBack(SID, HOST, false)
    expect(heldIds()).toEqual([])
  })
})
