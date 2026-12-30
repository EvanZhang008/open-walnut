/**
 * The one recovery path of the lines a leader queued for a session its host runs
 * (src/providers/host-judged-send.ts): a send whose link fails, a send the host refuses, a held
 * row whose hand fails, all stay in the leader's queue and go again (a retry clock that never
 * gives up, and at once when the host's channel links); a resend is a no-op on the host (its queue
 * takes a row id once, session-message-queue.ts `onceById`); a host that keeps refusing parks
 * the rows here with its reason.
 *
 * Real: SessionRunner and its bus subscription, both queues' store, judge-of. Faked: the leader
 * side's requests to the host (a recorder whose answer each test sets).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-host-judged-send'))
vi.mock('../../src/providers/daemon-connection.js', () => ({ disconnectAllDaemons: vi.fn() }))
vi.mock('../../src/providers/cloud-session-link.js', () => ({ CloudSessionLink: vi.fn() }))

import { harness, probeSetup, probeTeardown, settle } from '../helpers/runner-probe-harness.js'
import { _resetHostJudgedRunnerForTesting } from '../../src/providers/host-judged-runner.js'
import { HOST_REFUSED_REASON, REDELIVER_MS, _waitingForTesting, handHeldToHost, redeliverWaitingFor } from '../../src/providers/host-judged-send.js'
import { _resetJudgeOfForTesting, noteHostJudged } from '../../src/core/sessions/judge-of.js'
import { _setActiveLeaderSideForTesting } from '../../src/core/session-channel/leader-boot.js'
import { _resetPersonStopForTesting } from '../../src/core/sessions/person-stop.js'
import { _resetHostSessionTasksForTesting } from '../../src/core/session-channel/leader-tasks.js'
import { _resetRemoteJudgedSessionsForTesting } from '../../src/providers/remote-judged-session.js'
import type { LeaderSide } from '../../src/core/session-channel/leader-side.js'
import { applyHanded } from '../helpers/handed-rows.js'
import { bus, EventNames } from '../../src/core/event-bus.js'
import { AFTER_TURN_REASON } from '../../src/core/relay-fates.js'
import { HostRequestNotSent } from '../../src/core/session-channel/leader-links.js'
import { log } from '../../src/logging/index.js'
import { createHostSessionRoutes } from '../../src/core/session-channel/host-routes.js'
import { StartBundles } from '../../src/core/session-channel/host-port.js'
import { sendMessageToSession } from '../../src/core/session-message-queue.js'

const HOST_SID = '50000000-0000-4000-8000-0000000000e1'

type Mode = 'down' | 'unsent' | 'refuse' | 'late' | 'ok'
function fakeSide(start: Mode) {
  const sent: Array<{ host: string; body: Record<string, unknown> }> = []
  const state = { mode: start }
  const side = {
    sendToHost: async (host: string, body: Record<string, unknown>) => {
      sent.push({ host, body })
      if (state.mode === 'down') throw new Error('the host devbox is not connected')
      if (state.mode === 'unsent') throw new HostRequestNotSent(host, new Error('the host devbox is not connected'))
      if (state.mode === 'late') return { ok: false, error: 'host_task_rows_late' }
      return state.mode === 'refuse' ? { ok: false, error: 'busy' } : { ok: true }
    },
  }
  _setActiveLeaderSideForTesting(side as unknown as LeaderSide)
  return { sent, state }
}

async function hostRow(sid = HOST_SID, over: Record<string, unknown> = {}) {
  await applyHanded({
    hostId: 'devbox', renames: [], cursor: { logId: 'L', seq: 1 },
    rows: [{ sid, born: true, patch: { claudeSessionId: sid, taskId: '', project: 'p', host: 'devbox', judge: 'host', process_status: 'idle', startedAt: 'x', lastActiveAt: 'x', messageCount: 0, ...over } }],
  })
  noteHostJudged(sid, 'devbox')
}

beforeEach(async () => {
  await probeSetup()
  _resetJudgeOfForTesting()
  _resetRemoteJudgedSessionsForTesting()
  _resetHostJudgedRunnerForTesting()
  _resetHostSessionTasksForTesting()
  _resetPersonStopForTesting()
})
afterEach(async () => {
  vi.useRealTimers()
  _setActiveLeaderSideForTesting(null)
  _resetHostJudgedRunnerForTesting()
  _resetJudgeOfForTesting()
  _resetRemoteJudgedSessionsForTesting()
  await probeTeardown()
})

describe('a line that did not reach its host', () => {
  it('a send whose link is down stays queued here and goes when the host links again, once', async () => {
    const h = harness()
    h.runner.init()
    await h.runner.initialized
    await hostRow()
    const { enqueueMessage, getQueue } = await import('../../src/core/session-message-queue.js')
    await enqueueMessage(HOST_SID, 'hello', { id: 'qm-h2-1', sentBy: 'person' })
    const side = fakeSide('down')
    bus.emit(EventNames.SESSION_SEND, { sessionId: HOST_SID, message: 'hello' }, ['*'], { source: 'mobile' })
    await vi.waitFor(() => expect(side.sent).toHaveLength(1))
    await vi.waitFor(() => expect(_waitingForTesting(HOST_SID).scheduled).toBe(true))
    expect((await getQueue(HOST_SID)).map((m) => m.id)).toEqual(['qm-h2-1'])
    // The host links again: what waits goes at once, with the kick of the send it stands for.
    side.state.mode = 'ok'
    expect(await redeliverWaitingFor('devbox')).toBe(1)
    await vi.waitFor(() => expect(side.sent).toHaveLength(2))
    expect(side.sent[1].body).toMatchObject({ sessionId: HOST_SID, queued: [{ id: 'qm-h2-1', message: 'hello', sentBy: 'person' }], busSource: 'mobile' })
    expect(side.sent[1].body.holdOnly).toBeUndefined()
    await vi.waitFor(async () => expect(await getQueue(HOST_SID)).toEqual([]))
    expect(_waitingForTesting(HOST_SID)).toMatchObject({ sessions: 0, scheduled: false })
    // Nothing waits any more: another link sends nothing.
    expect(await redeliverWaitingFor('devbox')).toBe(0)
    await settle(20)
    expect(side.sent).toHaveLength(2)
  })

  it("tells the host which person's stop the person's words ended here, whatever sends the lines", async () => {
    const h = harness()
    h.runner.init()
    await h.runner.initialized
    const stop = { id: 'ps-1', at: '2026-12-27T10:00:00Z', by: 'person' as const, how: 'turn' as const }
    await hostRow(HOST_SID, { personStop: stop })
    const { enqueueMessage } = await import('../../src/core/session-message-queue.js')
    const { endPersonStop } = await import('../../src/core/sessions/person-stop.js')
    const side = fakeSide('ok')
    await enqueueMessage(HOST_SID, 'a note', { id: 'qm-ps-1', sentBy: 'agent' })
    bus.emit(EventNames.SESSION_SEND, { sessionId: HOST_SID, message: 'a note' }, ['*'], { source: 'session' })
    await vi.waitFor(() => expect(side.sent).toHaveLength(1))
    expect(side.sent[0].body.personSpoke).toBeUndefined()
    expect(await endPersonStop(HOST_SID, 'a test')).toBe(true)
    await enqueueMessage(HOST_SID, 'go on', { id: 'qm-ps-2', sentBy: 'person' })
    bus.emit(EventNames.SESSION_SEND, { sessionId: HOST_SID, message: 'go on' }, ['*'], { source: 'session' })
    await vi.waitFor(() => expect(side.sent).toHaveLength(2))
    expect(side.sent[1].body.personSpoke).toBe('ps-1')
  })

  it('a try that never left (no link to the host) logs info, not a warn per try; one with no answer still warns', async () => {
    // 2026-11-28, the log.spike alarm: a sleeping Mac dark-woke every 10 to 17 minutes and each
    // retry fired before the host's link was back, a warn per try per waiting session.
    const LINE = 'host-run session: its lines did not reach its host; they go again'
    const warn = vi.spyOn(log.session, 'warn')
    const info = vi.spyOn(log.session, 'info')
    try {
      const h = harness()
      h.runner.init()
      await h.runner.initialized
      await hostRow()
      const { enqueueMessage } = await import('../../src/core/session-message-queue.js')
      await enqueueMessage(HOST_SID, 'hello', { id: 'qm-h2-unsent', sentBy: 'person' })
      const side = fakeSide('unsent')
      bus.emit(EventNames.SESSION_SEND, { sessionId: HOST_SID, message: 'hello' }, ['*'], { source: 'mobile' })
      await vi.waitFor(() => expect(info.mock.calls.some((c) => c[0] === LINE)).toBe(true))
      expect(warn.mock.calls.some((c) => c[0] === LINE)).toBe(false)
      // A try that left and got no answer may have reached the host: that one still warns.
      side.state.mode = 'down'
      expect(await redeliverWaitingFor('devbox')).toBe(1)
      await vi.waitFor(() => expect(warn.mock.calls.some((c) => c[0] === LINE)).toBe(true))
    } finally {
      warn.mockRestore()
      info.mockRestore()
    }
  })

  it('the retry clock never gives up while the host stays away', async () => {
    await hostRow()
    const { enqueueMessage, getQueue } = await import('../../src/core/session-message-queue.js')
    await enqueueMessage(HOST_SID, 'after the turn', { id: 'qm-h2-held', heldReason: AFTER_TURN_REASON })
    const side = fakeSide('down')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    handHeldToHost(HOST_SID)
    await vi.waitFor(() => expect(side.sent).toHaveLength(1))
    // Every wait of the clock, then the last one again and again: well past the old four tries.
    const waits = [...REDELIVER_MS, ...REDELIVER_MS.slice(-1), ...REDELIVER_MS.slice(-1), ...REDELIVER_MS.slice(-1)]
    for (const [i, ms] of waits.entries()) {
      await vi.waitFor(() => expect(_waitingForTesting(HOST_SID).scheduled).toBe(true))
      await vi.advanceTimersByTimeAsync(ms)
      await vi.waitFor(() => expect(side.sent).toHaveLength(i + 2))
    }
    // A hand of held rows is a hold, not a kick.
    expect(side.sent.at(-1)!.body).toMatchObject({ holdOnly: true, queued: [{ id: 'qm-h2-held', held: { reason: AFTER_TURN_REASON } }] })
    // The row goes back to the queue after the send's answer: wait for it, not for a clock.
    await vi.waitFor(async () => expect((await getQueue(HOST_SID)).map((m) => [m.id, m.status])).toEqual([['qm-h2-held', 'parked']]))
    vi.useRealTimers()
    side.state.mode = 'ok'
    await redeliverWaitingFor('devbox')
    await vi.waitFor(async () => expect(await getQueue(HOST_SID)).toEqual([]))
  })

  it('a host that keeps refusing parks the rows here with its reason; held rows keep their hold', async () => {
    await hostRow()
    const { enqueueMessage, getQueue } = await import('../../src/core/session-message-queue.js')
    await enqueueMessage(HOST_SID, 'go', { id: 'qm-h2-go' })
    await enqueueMessage(HOST_SID, 'later', { id: 'qm-h2-later', heldReason: AFTER_TURN_REASON })
    const side = fakeSide('refuse')
    for (let i = 1; i <= 3; i++) {
      await redeliverWaitingFor('devbox')
      await vi.waitFor(() => expect(side.sent).toHaveLength(i))
      // The refused line is back in this queue, waiting (while it is out with the host it is in no queue row at all).
      if (i < 3) await vi.waitFor(async () => expect((await getQueue(HOST_SID)).find((m) => m.id === 'qm-h2-go')?.status).toBe('pending'))
    }
    await vi.waitFor(async () => {
      const q = await getQueue(HOST_SID)
      expect(q.find((m) => m.id === 'qm-h2-go')).toMatchObject({ status: 'parked', parkedReason: `${HOST_REFUSED_REASON}: busy` })
      expect(q.find((m) => m.id === 'qm-h2-later')).toMatchObject({ status: 'parked', parkedReason: AFTER_TURN_REASON })
    })
    expect(_waitingForTesting(HOST_SID).scheduled).toBe(false)
  })

  it('a host that has not taken the task\'s sessions yet refuses nothing: the rows go again, never park', async () => {
    await hostRow()
    const { enqueueMessage, getQueue } = await import('../../src/core/session-message-queue.js')
    await enqueueMessage(HOST_SID, 'go on', { id: 'qm-late-1' })
    const side = fakeSide('late')
    // One more than the refusals that park.
    for (let i = 1; i <= 4; i++) {
      await redeliverWaitingFor('devbox')
      await vi.waitFor(() => expect(side.sent).toHaveLength(i))
      await vi.waitFor(async () => expect((await getQueue(HOST_SID)).map((m) => `${m.id}:${m.status}`)).toEqual(['qm-late-1:pending']))
    }
    expect(_waitingForTesting(HOST_SID).scheduled).toBe(true)
    side.state.mode = 'ok'
    await redeliverWaitingFor('devbox')
    await vi.waitFor(async () => expect(await getQueue(HOST_SID)).toEqual([]))
  })
})

describe('a row parked here on the gone folder', () => {
  it('rides ahead of the next line to the host, in one hand, older first', async () => {
    // Review N2 (2026-11-24): the row that waited must never go after the line sent later.
    const h = harness()
    h.runner.init()
    await h.runner.initialized
    await hostRow()
    const { enqueueMessage, parkMessages, getQueue } = await import('../../src/core/session-message-queue.js')
    const waited = await enqueueMessage(HOST_SID, 'waited on the folder', { id: 'qm-h2-waited' })
    await parkMessages([waited], { reason: 'Working directory no longer exists: /work/ws', code: 'cwd_missing' })
    expect((await getQueue(HOST_SID))[0]).toMatchObject({ status: 'parked', folderWait: true })
    await enqueueMessage(HOST_SID, 'sent after', { id: 'qm-h2-after', sentBy: 'person' })
    const side = fakeSide('ok')
    bus.emit(EventNames.SESSION_SEND, { sessionId: HOST_SID, message: 'sent after' }, ['*'], { source: 'mobile' })
    await vi.waitFor(() => expect(side.sent).toHaveLength(1))
    expect((side.sent[0].body.queued as Array<{ id: string }>).map((q) => q.id)).toEqual(['qm-h2-waited', 'qm-h2-after'])
  })
})

describe('the host takes a leader row once', () => {
  it('a resend of a row the host already took (its answer lost) queues nothing again', async () => {
    const { enqueueMessage, getQueue, takeLinesForHost } = await import('../../src/core/session-message-queue.js')
    const { queueLinesOnHost } = await import('../../src/core/sessions/handed-holds.js')
    const sid = '50000000-0000-4000-8000-0000000000e2'
    await queueLinesOnHost(sid, [{ id: 'qm-once-1', message: 'hi', sentBy: 'person' }], 'mobile')
    // Still queued: the same id collapses onto the row.
    await queueLinesOnHost(sid, [{ id: 'qm-once-1', message: 'hi', sentBy: 'person' }], 'mobile')
    expect((await getQueue(sid)).map((m) => m.id)).toEqual(['qm-once-1'])
    // It ran (it left the queue): the resend after a lost answer is a no-op.
    await takeLinesForHost(sid)
    await queueLinesOnHost(sid, [{ id: 'qm-once-1', message: 'hi', sentBy: 'person' }], 'mobile')
    expect(await getQueue(sid)).toEqual([])
    // A row queued without onceById keeps today's rule (only a queued id collapses).
    await enqueueMessage(sid, 'plain', { id: 'qm-once-1' })
    expect((await getQueue(sid)).map((m) => m.id)).toEqual(['qm-once-1'])
  })

  it('one row per user line: a copy the leader queued again under another id is that send, not a second', async () => {
    // Review round two: the leader queued a resend again while it could not see the host's parked row.
    const { getQueue, parkMessages } = await import('../../src/core/session-message-queue.js')
    const { queueLinesOnHost } = await import('../../src/core/sessions/handed-holds.js')
    const sid = '50000000-0000-4000-8000-0000000000e3'
    const line = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'
    await queueLinesOnHost(sid, [{ id: 'qm-line-1', message: 'the words', sentBy: 'person', userUuid: line }], 'mobile')
    await parkMessages(await getQueue(sid), { reason: 'Working directory no longer exists: /work/ws', code: 'cwd_missing' })
    await queueLinesOnHost(sid, [
      { id: 'qm-line-copy', message: 'the words', sentBy: 'person', userUuid: line },
      { id: 'qm-line-2', message: 'something new', sentBy: 'person', userUuid: 'bbbbbbbb-cccc-4ddd-8eee-ffffffffffff' },
    ], 'mobile')
    expect((await getQueue(sid)).map((m) => `${m.id}:${m.status}`)).toEqual(['qm-line-1:parked', 'qm-line-2:pending'])
  })
})

it('his presses made while the link is down reach the runner of the host each by its own row, as one made while it is up; no other line does', async () => {
  const kicks: Array<{ data: Record<string, unknown>; source: string }> = [], link = { down: false, refused: 0 }
  // The host's own routes take what the leader sends; the runner there stamps what they emit.
  const routes = createHostSessionRoutes({
    enabled: async () => true, runner: async () => { throw new Error('no runner is asked') }, bundles: new StartBundles(), channel: () => null, spillDir: '',
    enqueue: async () => {}, emit: (_name, data, source) => { kicks.push({ data: data as Record<string, unknown>, source }) },
  })
  _setActiveLeaderSideForTesting({ sendToHost: async (_host: string, body: unknown) => {
    if (link.down) { link.refused++; throw new Error('the host devbox is not connected') }
    return (await routes.call('POST', '/host-api/sessions/send', JSON.parse(JSON.stringify(body)))).body
  } } as unknown as LeaderSide)
  const h = harness(); h.runner.init(); await h.runner.initialized
  await hostRow()
  const send = (words: string, source: string, messageId: string) => sendMessageToSession(HOST_SID, words, { source, messageId })
  /** What the next kick of the host's runner says of the person's lines. */
  const said = async () => { await vi.waitFor(() => expect(kicks).toHaveLength(1), 5_000); return kicks.pop()!.data.rows }
  await send('Linseed oil', 'ui', 'qm-up')
  expect(await said()).toEqual([{ id: 'qm-up', typed: true }])
  link.down = true
  await send('Green paint', 'ui', 'qm-down-1')
  await send('Order the gravel', 'human-inbox', 'qm-letter')
  await send('The pots are dry', 'peer', 'qm-peer')
  await vi.waitFor(() => expect(link.refused).toBe(3), 5_000)
  link.down = false
  await redeliverWaitingFor('devbox')
  expect(await said()).toEqual([{ id: 'qm-down-1', typed: true }, { id: 'qm-letter', typed: false }])
  await send('The pots are wet', 'peer', 'qm-peer-2')
  expect(await said()).toEqual([])
})
