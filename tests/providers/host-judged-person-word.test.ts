/**
 * A person's word after their own Stop reaches the host that judges the session (person-stop.ts,
 * host-judged-send.ts personSpoke): the stop and what it held are that host's, so a word this server
 * keeps to itself leaves the session stopped. Both gaps were found by the review of 2026-12-27: a Retry
 * with nothing in this server's queue sent nothing at all, and a message that waited here for its host
 * across a restart of this server went as nobody's word, and was held as such.
 *
 * Real: SessionRunner, both queues' store, the session store. Faked: the host's link and its answers.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'

const m = vi.hoisted(() => ({ alive: false }))
vi.mock('../../src/constants.js', () => createMockConstants('walnut-host-person-word'))
vi.mock('../../src/providers/daemon-connection.js', () => ({
  disconnectAllDaemons: vi.fn(), pushHostSliceToHost: vi.fn(), isDaemonConnected: () => true,
  getConnectedDaemonConnection: () => ({ connected: true, hasCapability: () => true, send: async () => ({ ok: true }) }),
}))
vi.mock('../../src/providers/cloud-session-link.js', () => ({ CloudSessionLink: vi.fn() }))
vi.mock('../../src/utils/session-liveness.js', async (actual) => ({ ...(await actual<object>()), isSessionProcessAlive: async () => m.alive }))

import { harness, probeSetup, probeTeardown } from '../helpers/runner-probe-harness.js'
import { applyHanded } from '../helpers/handed-rows.js'
import { _resetHostJudgedRunnerForTesting } from '../../src/providers/host-judged-runner.js'
import { _waitingForTesting, redeliverWaitingFor } from '../../src/providers/host-judged-send.js'
import { _resetRemoteJudgedSessionsForTesting, setRemoteJudgedCaller } from '../../src/providers/remote-judged-session.js'
import { _resetJudgeOfForTesting, noteHostJudged } from '../../src/core/sessions/judge-of.js'
import { _setActiveLeaderSideForTesting } from '../../src/core/session-channel/leader-boot.js'
import { _resetHostSessionTasksForTesting } from '../../src/core/session-channel/leader-tasks.js'
import { _resetPersonStopForTesting } from '../../src/core/sessions/person-stop.js'
import { sendMessageToSession } from '../../src/core/session-message-queue.js'
import { stopColdHold } from '../../src/core/sessions/cold-hold.js'
import { DaemonFileReader } from '../../src/core/daemon-file-reader.js'

const HOST_SID = '50000000-0000-4000-8000-0000000000e7'
const STOP = { id: 'ps-1', at: '2026-12-27T10:00:00Z', by: 'person' as const, how: 'turn' as const }

function hostLink() {
  const link = { down: false, sent: [] as Record<string, unknown>[] }
  _setActiveLeaderSideForTesting({
    sendToHost: async (_host: string, body: Record<string, unknown>) => {
      link.sent.push(body)
      if (link.down) throw new Error('the host devbox is not connected')
      return { ok: true }
    },
  } as never)
  return link
}

async function stoppedOnHost(patch: Record<string, unknown>) {
  const h = harness()
  h.runner.init()
  await h.runner.initialized
  await applyHanded({
    hostId: 'devbox', renames: [], cursor: { logId: 'L', seq: 1 },
    rows: [{ sid: HOST_SID, born: true, patch: { claudeSessionId: HOST_SID, taskId: '', project: 'p', host: 'devbox', cwd: '/tmp', judge: 'host', process_status: 'idle', startedAt: 'x', lastActiveAt: 'x', messageCount: 3, personStop: STOP, ...patch } as never }],
  })
  noteHostJudged(HOST_SID, 'devbox')
}

/** What a restart of this server loses: everything in memory. The queue and the rows stay. */
function forget() {
  _resetHostJudgedRunnerForTesting()
  _resetPersonStopForTesting()
}
function reset() {
  forget()
  _resetJudgeOfForTesting()
  _resetRemoteJudgedSessionsForTesting()
  _resetHostSessionTasksForTesting()
}
beforeEach(async () => { await probeSetup(); reset(); m.alive = false })
afterEach(async () => {
  stopColdHold()
  _setActiveLeaderSideForTesting(null)
  reset()
  vi.restoreAllMocks()
  await probeTeardown()
})

it('a message that waited here for its host across a restart of this server is still the person\'s word there', async () => {
  await stoppedOnHost({})
  const link = hostLink()
  link.down = true
  await sendMessageToSession(HOST_SID, 'please go on', { source: 'ui', messageId: 'qm-word' })
  await vi.waitFor(() => expect(_waitingForTesting(HOST_SID).scheduled).toBe(true))
  forget()
  link.down = false
  const before = link.sent.length
  await redeliverWaitingFor('devbox')
  await vi.waitFor(() => expect(link.sent.length).toBeGreaterThan(before))
  expect(link.sent.at(-1)).toMatchObject({ personSpoke: 'ps-1', queued: [{ id: 'qm-word' }] })
})

it.each([{ alive: true }, { alive: false }])('a person\'s Retry with nothing queued here still tells the host (process alive: $alive)', async ({ alive }) => {
  m.alive = alive
  await stoppedOnHost({ taskId: 't-word', process_status: 'stopped' })
  const link = hostLink()
  setRemoteJudgedCaller(async (_host, call) => (call.member === 'retryCancelledLines' || call.member === 'recoverCancelledForSession' ? true : null))
  vi.spyOn(DaemonFileReader.prototype, 'findSessionPath').mockResolvedValue('/x.jsonl')
  const { retrySession } = await import('../../src/core/sessions/session-lifecycle.js')
  await retrySession(HOST_SID, { person: true })
  await vi.waitFor(() => expect(link.sent.some((b) => b.personSpoke === 'ps-1' && !b.holdOnly)).toBe(true))
  // A second press says it again: the first may have failed on its way to the host.
  const before = link.sent.length
  await retrySession(HOST_SID, { person: true })
  await vi.waitFor(() => expect(link.sent.slice(before).some((b) => b.personSpoke === 'ps-1' && !b.holdOnly)).toBe(true))
})
