/**
 * A session stopped through the companion while this server was away, then given new work there: taking
 * the host back ends nothing of that work (core/offline-handover.ts, core/sessions/session-stop.ts).
 * The host answers for a stop it carried out before (daemon-session-stop.ts); a host of an older build
 * would end what runs now, so where its journal shows that it started the session again, it is not asked.
 *
 * Through the real drain, the real session store and the real queue; only the host is made up.
 */
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { quotedStrings } from '../helpers/source-literals.js'

vi.mock('../../src/constants.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/constants.js')>()), ...createMockConstants('walnut-handover-stop-once'),
}))
const link = vi.hoisted(() => ({ current: null as unknown }))
vi.mock('../../src/providers/daemon-connection.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/providers/daemon-connection.js')>()), getConnectedDaemonConnection: () => link.current,
}))

import { WALNUT_HOME } from '../../src/constants.js'
import { _resetOfflineHandoverForTesting, _setHandoverBackoffForTesting, runOfflineHandover } from '../../src/core/offline-handover.js'
import { _resetHostClocksForTesting, _setHostClockForTesting } from '../../src/core/offline-merge/host-clock.js'
import { personMessageDelivered } from '../../src/core/sessions/person-delivery.js'
import { _resetAwayWorkForTesting } from '../../src/core/sessions/away-work.js'
import { _setFirstStopLookForTesting, sessionStops, STOP_OVERTAKEN, STOP_UNCLEAR } from '../../src/core/sessions/session-stop.js'
import { enqueueMessage, getQueue, resetCache } from '../../src/core/session-message-queue.js'
import { _resetSessionTrackerForTesting, createSessionRecord, getSessionByClaudeId, updateSessionRecord } from '../../src/core/session-tracker.js'
import * as personStop from '../../src/core/sessions/person-stop.js'
import { addTask } from '../../src/core/task-manager.js'
import { stopWasAsked } from '../../src/core/sessions/end-cause.js'
import type { OfflineRecord } from '../../src/providers/offline-host-core.js'

const { heldByPersonStop } = personStop
const S = 'cccccccc-1111-4222-8333-888888888888'
const STOP = 'aaaaaaaa-1111-4111-8111-888888888888'
const LATER = 'bbbbbbbb-1111-4111-8111-888888888888'
const AT = '2026-10-10T10:00:00.000Z'
const [OLD_PID, NEW_PID] = [4_101_001, 4_202_002]

const rec = (seq: number, body: Record<string, unknown>) => ({ seq, at: Date.parse(AT) + seq * 1_000, ...body }) as unknown as OfflineRecord
const stop = (seq: number, id = STOP) => rec(seq, { kind: 'stop', sid: S, stopRequestId: id, requestedAt: new Date(Date.parse(AT) + seq * 1_000).toISOString() })
const resume = (seq: number) => rec(seq, { kind: 'resume', sid: S, messageId: `qm-new-${seq}` })
const delivery = (seq: number) => rec(seq, { kind: 'delivery', fromSessionId: '', toSessionId: S, messageId: `qm-new-${seq}` })

/** The session's host: the stop it holds, the process it runs, and whether it knows a stop it did before. */
function makeHost(o: { fence?: string; pid: number | null; older?: boolean }) {
  const host = { fence: o.fence, pid: o.pid, asked: [] as string[], looked: [] as string[], startedMsAgo: 3_600_000, silent: null as null | 'throws' | 'refuses', worker: null as null | string, notOwned: false }
  const command = async (cmd: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> => {
    host.asked.push(cmd)
    if (host.silent === 'throws') throw new Error('timed out after 10000 ms')
    if (host.silent === 'refuses') return { ok: false, error: 'Daemon is shutting down; retry after reconnecting' }
    // A worker of another engine: known by its runtime id, and by nothing else (acp-daemon.ts).
    if (cmd === 'acpState') return params.sid === host.worker ? { ok: true, result: {} } : { ok: false, errorKind: 'no_worker' }
    if (cmd === 'status' && host.worker) return { ok: true, exists: false }
    if (cmd === 'status') return { ok: true, exists: true, alive: host.pid !== null, pid: host.pid }
    if (cmd !== 'stop') throw new Error(`the host was asked for ${cmd}`)
    if (host.notOwned) return { ok: true, stopped: false, reason: 'not_owned', detail: 'not_this_server' }
    if (!o.older && host.fence === params.stopRequestId) return { ok: true, stopped: true, noop: true, reason: 'stop_already_done', running: host.pid !== null, ...(host.pid ? { pid: host.pid, startedMsAgo: host.startedMsAgo } : {}) }
    host.fence = params.stopRequestId as string
    host.pid = null
    return { ok: true, stopped: true }
  }
  link.current = { connected: true, hasCapability: () => true, send: command, lookAgainAt: (sids: string[]) => { host.looked.push(...sids) } }
  return Object.assign(host, {
    drain: async (...records: OfflineRecord[]) => {
      let given = false
      return runOfflineHandover({
        hostKey: 'devbox',
        send: async (cmd, params) => {
          if (cmd === 'offline.ack') return { ok: true }
          if (cmd !== 'offline.drain') return command(cmd, params)
          if (given) return { ok: true, records: [] }
          given = true
          return { ok: true, records }
        },
        rescue: async (sids) => { host.looked.push(...sids) },
      })
    },
  })
}

beforeEach(async () => {
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  await createSessionRecord(S, 'stop-once-task', 'Orchard', undefined, { host: 'devbox', cwd: '/w' })
  await updateSessionRecord(S, { process_status: 'running', pid: OLD_PID })
})
afterEach(async () => {
  _resetOfflineHandoverForTesting()
  personStop._resetPersonStopForTesting()
  _setHandoverBackoffForTesting(null)
  _setFirstStopLookForTesting(null)
  _resetAwayWorkForTesting()
  _resetHostClocksForTesting()
  link.current = null
  resetCache()
  _resetSessionTrackerForTesting()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
})
const row = async () => (await getSessionByClaudeId(S))!

describe('a stop made while this server was away, taken when it is back', () => {
  it('new work the journal does not show (a direct message, or only a delivery): the host answers, the record goes on running', async () => {
    const host = makeHost({ fence: STOP, pid: NEW_PID })
    await enqueueMessage(S, 'from before the stop', { id: 'qm-before', sentBy: 'person', source: 'phone', relayTaken: true })
    expect(await host.drain(stop(1), delivery(2))).toMatchObject({ failed: 0 })
    expect(host.pid).toBe(NEW_PID)
    expect(await row()).toMatchObject({ process_status: 'running', pid: NEW_PID, stopRequest: { id: STOP, state: 'confirmed' } })
    await vi.waitFor(() => expect(host.looked).toEqual([S]))
    // What waited here from before the stop stays set aside, and the session takes messages again.
    expect((await getQueue(S)).map((m) => [m.id, m.status])).toEqual([['qm-before', 'parked']])
    expect(await sessionStops.fence(S)).toBe(STOP)
  })

  it.each([['this build', false], ['an older build', true]] as const)('started again after it, as its journal says: a host of %s is not sent the stop', async (_name, older) => {
    const host = makeHost({ fence: STOP, pid: NEW_PID, older })
    await host.drain(stop(1), resume(2))
    expect(host.asked).not.toContain('stop')
    expect(host.pid).toBe(NEW_PID)
    expect(await row()).toMatchObject({ process_status: 'running', pid: NEW_PID, stopRequest: { id: STOP, state: 'confirmed' } })
    expect(host.looked).toEqual([S])
  })

  it('the session here names the process that works on before the record does, so no later write of its own puts the old one back', async () => {
    const said: Array<[number, number | undefined]> = []
    const { sessionRunner } = await import('../../src/providers/claude-code-session.js')
    const live = { runsAs: async (pid: number) => { said.push([pid, (await row()).pid]) }, keepUnreadStartLine: async () => {} }
    const found = vi.spyOn(sessionRunner, 'findSessionByClaudeId').mockReturnValue(live as never)
    const host = makeHost({ fence: STOP, pid: NEW_PID })
    await host.drain(stop(1))
    expect(said).toEqual([[NEW_PID, OLD_PID]])
    expect((await row()).pid).toBe(NEW_PID)
    found.mockRestore()
  })

  it('started again and ended by itself since: the record says stopped, and not by that stop', async () => {
    const host = makeHost({ fence: STOP, pid: null })
    await host.drain(stop(1), resume(2))
    expect(await row()).toMatchObject({ process_status: 'stopped', status_changed_by: 'daemon', stopRequest: { id: STOP, state: 'confirmed' } })
  })

  it.each([
    ['ended well', { process_status: 'stopped', status_reason: 'snapshot_projection', pid: undefined }],
    ['crashed', { process_status: 'error', status_reason: 'daemon_reported_exit', errorMessage: 'It ran out of memory', pid: undefined }],
    ['still running, as the host said last', { process_status: 'running', status_reason: 'snapshot_projection', pid: NEW_PID }],
  ] as const)('the same, where the host\'s own record was taken before its journal was read to the end (it %s): that stop is settled too, and the rest is the record\'s to say', async (_name, said) => {
    const { markSnapshotCovered, unmarkSnapshotCovered } = await import('../../src/core/session-snapshot-gate.js')
    await updateSessionRecord(S, { ...said, status_changed_by: 'snapshot' })
    markSnapshotCovered(S, 400)
    try {
      const host = makeHost({ fence: STOP, pid: null })
      await host.drain(stop(1), resume(2))
      const { pid: _pid, ...stands } = said
      expect(await row()).toMatchObject({ ...stands, status_changed_by: 'snapshot', stopRequest: { id: STOP, state: 'confirmed' } })
      // What became of the process is asked of the host right after.
      expect(host.looked).toEqual([S])
    } finally { unmarkSnapshotCovered(S) }
  })

  it.each([
    ['asked after the new work', () => [resume(1), stop(2)]],
    ['asked again after the new work', () => [stop(1), resume(2), stop(3, LATER)]],
    ['the host never carried out', () => [stop(1)]],
  ])('a stop %s ends it', async (_name, records) => {
    const host = makeHost({ pid: NEW_PID })
    await host.drain(...records())
    expect(host.asked).toEqual(['stop'])
    expect(host.pid).toBeNull()
    expect((await row()).process_status).toBe('stopped')
    expect((await row()).stopRequest?.state).toBe('confirmed')
  })

  it('stopped and left so: still stopped', async () => {
    const host = makeHost({ fence: STOP, pid: null })
    await host.drain(stop(1))
    expect(await row()).toMatchObject({ process_status: 'stopped', stopRequest: { id: STOP, state: 'confirmed' } })
    expect(host.looked).toEqual([])
  })

  it.each([
    ['a person', { by: 'human' }, { status_reason: 'user_terminated', status_changed_by: 'user', endCause: undefined }],
    ['another task', { by: 'task:mk1' }, { status_reason: 'expected_teardown', status_changed_by: 'system', endCause: { by: 'task:mk1', why: 'asked' } }],
    ['a script', { by: 'agent' }, { status_reason: 'expected_teardown', status_changed_by: 'system', endCause: { by: 'agent', why: 'asked' } }],
    ['nobody it names (an older companion or host)', {}, { status_reason: 'expected_teardown', status_changed_by: 'system', endCause: { by: 'unknown', why: 'asked' } }],
    ['something that is no name', { by: { human: true } }, { endCause: { by: 'unknown', why: 'asked' } }],
  ])('the record says who asked for it: %s', async (_name, asker, end) => {
    const host = makeHost({ fence: STOP, pid: null })
    await host.drain({ ...stop(1), ...asker } as unknown as OfflineRecord)
    const now = await row()
    expect({ ...now, endCause: now.endCause ?? undefined }).toMatchObject({ process_status: 'stopped', ...end })
    // Whoever it was, no clock of Walnut's own brings it back; and a person's, or one that may be, waits for their word.
    expect(stopWasAsked(now)).toBe(true)
    const by = end.endCause?.by
    expect(heldByPersonStop(now)?.by).toBe(by === undefined ? 'person' : by === 'unknown' ? 'unknown' : undefined)
  })

  it.each([
    ['it found nothing running: the person\'s stop is the end', { idle: true }, [], 'user_terminated', 'human'],
    ['the session ran again in between, which no record says: the later stop is the end', {}, [], 'expected_teardown', 'agent'],
    ['it found nothing running, but the session was given work in between that is over', { idle: true }, [resume(2)], 'expected_teardown', 'agent'],
    ['the session ran again in between, as its journal says', {}, [resume(2)], 'expected_teardown', 'agent'],
  ] as const)('a person stops it away, then a script does: %s', async (_name, second, between, reason, by) => {
    const host = makeHost({ fence: LATER, pid: null })
    await host.drain({ ...stop(1), by: 'human' } as unknown as OfflineRecord, ...between, { ...stop(3, LATER), by: 'agent', ...second } as unknown as OfflineRecord)
    expect(await row()).toMatchObject({ process_status: 'stopped', status_reason: reason, stopRequest: { id: LATER, by, state: 'confirmed' } })
  })

  it.each([
    ['works on', NEW_PID, [] as OfflineRecord[]],
    ['was started again, as its journal says, and ended by itself', null, [resume(2)]],
  ] as const)('a person stopped it away and the session %s: nothing waits for their word', async (_name, pid, after) => {
    await makeHost({ fence: STOP, pid }).drain({ ...stop(1), by: 'human' } as unknown as OfflineRecord, ...after)
    expect(heldByPersonStop(await row())).toBeNull()
  })

  it('a person stopped it away, it worked on and a script stopped that: the hold of their stop is over too', async () => {
    await makeHost({ fence: LATER, pid: null }).drain({ ...stop(1), by: 'human' } as unknown as OfflineRecord, resume(2), { ...stop(3, LATER), by: 'agent' } as unknown as OfflineRecord)
    expect(await row()).toMatchObject({ stopRequest: { id: LATER, state: 'confirmed' } })
    expect(heldByPersonStop(await row())).toBeNull()
  })

  it.each([['person', 'human'], ['nobody it names', undefined]] as const)('a stop of %s made away that its host refuses in the end: nothing waits for their word, and what waited here goes', async (_who, by) => {
    await enqueueMessage(S, 'Carry on', { id: 'qm-peer', sentBy: 'agent', source: 'peer' })
    const host = makeHost({ pid: OLD_PID })
    host.notOwned = true
    await host.drain({ ...stop(1), by } as unknown as OfflineRecord)
    expect(await row()).toMatchObject({ process_status: 'running', stopRequest: { id: STOP, state: 'failed', refused: true } })
    expect(heldByPersonStop(await row())).toBeNull()
    expect((await getQueue(S)).map((m) => [m.id, m.status, m.stopFence])).toEqual([['qm-peer', 'pending', STOP]])
  })

  it('a turn they ended away before that refused stop still waits for their word', async () => {
    await personStop.markPersonStop(S, 'person', 'turn')
    await updateSessionRecord(S, { personStop: { ...(await row()).personStop!, at: AT } })
    const host = makeHost({ pid: OLD_PID })
    host.notOwned = true
    await host.drain({ ...stop(1), by: 'human' } as unknown as OfflineRecord)
    expect(heldByPersonStop(await row())).toMatchObject({ how: 'turn', at: AT })
  })

  it('a message of theirs that waits here, sent before the stop and queued after it, takes nothing from the hold', async () => {
    await enqueueMessage(S, 'from before the stop', { id: 'qm-late', sentBy: 'person', source: 'phone', relayTaken: true })
    await makeHost({ fence: STOP, pid: null }).drain({ ...stop(1), by: 'human' } as unknown as OfflineRecord)
    expect(heldByPersonStop(await row())).toMatchObject({ id: STOP, by: 'person', how: 'session' })
  })

  it.each([['after', 5_000, null], ['before', -5_000, STOP]] as const)('they wrote to it %s the stop, as its task already says: held by what came last', async (_name, ms, held) => {
    const { task } = await addTask({ title: 'Prune the orchard', project: 'Orchard' })
    await updateSessionRecord(S, { taskId: task.id })
    await personMessageDelivered({ sessionId: S, taskId: task.id, at: Date.parse(AT) + 1_000 + ms, via: 'companion-send-direct', messageId: 'qm-direct', reached: 'cli' })
    await makeHost({ fence: STOP, pid: null }).drain({ ...stop(1), by: 'human' } as unknown as OfflineRecord)
    expect(await row()).toMatchObject({ status_reason: 'user_terminated' })
    expect(heldByPersonStop(await row())?.id ?? null).toBe(held)
  })

  it('the hold that could not be written fails the record, and the retry writes it', async () => {
    const mark = vi.spyOn(personStop, 'keepPersonStopMadeAway').mockRejectedValueOnce(new Error('disk full'))
    const host = makeHost({ fence: STOP, pid: null })
    await host.drain({ ...stop(1), by: 'human' } as unknown as OfflineRecord)
    expect((await row()).stopRequest).toBeUndefined()
    _setHandoverBackoffForTesting(null)
    await host.drain({ ...stop(1), by: 'human' } as unknown as OfflineRecord)
    mark.mockRestore()
    expect(heldByPersonStop(await row())?.id).toBe(STOP)
    expect((await row()).stopRequest).toMatchObject({ id: STOP, state: 'confirmed' })
  })

  it('a person\'s Stop that waits here stays theirs, though a task stopped it over there after them', async () => {
    await updateSessionRecord(S, { stopRequest: { id: LATER, requestedAt: AT, state: 'pending', by: 'human', why: 'asked' } })
    await makeHost({ fence: STOP, pid: null }).drain({ ...stop(1), by: 'task:mk1' } as unknown as OfflineRecord)
    expect(await row()).toMatchObject({ status_reason: 'user_terminated', status_changed_by: 'user', stopRequest: { id: STOP, by: 'human' } })
  })

  it('their Stop waits here, they write to it over there, and a task stops that: the task ended it', async () => {
    await updateSessionRecord(S, { stopRequest: { id: LATER, requestedAt: AT, state: 'pending', by: 'human', why: 'asked' } })
    const spoke = { ...delivery(1), person: true, sentBy: 'person', words: 'carry on' } as unknown as OfflineRecord
    await makeHost({ fence: STOP, pid: null }).drain(spoke, { ...stop(2), by: 'task:mk1' } as unknown as OfflineRecord)
    expect(await row()).toMatchObject({ status_reason: 'expected_teardown', stopRequest: { id: STOP, by: 'task:mk1' } })
  })

  it.each(['throws', 'refuses'] as const)('no word on whether it runs (%s) is no end: the stop waits, unsent, and is settled by the next look', async (silent) => {
    _setFirstStopLookForTesting(10)
    const other = 'dddddddd-1111-4222-8333-888888888888'
    await createSessionRecord(other, 'stop-once-task-2', 'Orchard', undefined, { host: 'devbox', cwd: '/w' })
    const host = makeHost({ fence: STOP, pid: NEW_PID, older: true })
    host.silent = silent
    await host.drain(stop(1), { ...stop(2, LATER), sid: other } as OfflineRecord, resume(3))
    expect(await row()).toMatchObject({ process_status: 'running', stopRequest: { id: STOP, state: 'pending' } })
    // The other session's stop is sent; this one never is, which a host of an older build would end the new work by.
    expect(host.asked.filter((cmd) => cmd === 'stop')).toHaveLength(1)
    host.silent = null
    // Each look that gets no word doubles the wait for the next: on a busy machine several pass before this line.
    await vi.waitFor(async () => expect((await row()).stopRequest?.state).toBe('confirmed'), { timeout: 15_000 })
    expect(host.asked.filter((cmd) => cmd === 'stop')).toHaveLength(1)
    expect(await row()).toMatchObject({ process_status: 'running', pid: NEW_PID, stopRequest: { id: STOP } })
    expect(host.pid).toBe(NEW_PID)
  }, 30_000)

  it('a session of another engine started again after it is asked for by its worker, and goes on running', async () => {
    await updateSessionRecord(S, { engine: 'codex', acpRuntimeId: 'acp-orchard', pid: undefined })
    const host = makeHost({ pid: null })
    host.worker = 'acp-orchard'
    await host.drain(stop(1), resume(2))
    expect(host.asked).toEqual(['acpState'])
    expect(await row()).toMatchObject({ process_status: 'running', stopRequest: { id: STOP, state: 'confirmed' } })
    expect(host.looked).toEqual([S])
  })

  it.each([['the host is out of reach', null], ['its answer does not come', 'timed out after 10000 ms']])('a second press while the first waits and %s stops the new work once the host answers', async (_name, error) => {
    const host = makeHost({ fence: STOP, pid: NEW_PID })
    const up = link.current as { send: unknown }
    link.current = error ? { ...up, send: async () => { throw new Error(error) } } : { ...up, connected: false }
    await updateSessionRecord(S, { pid: NEW_PID, stopRequest: { id: STOP, requestedAt: AT, state: 'pending' } })
    expect(await sessionStops.request(S, { by: 'human', why: 'asked' })).toMatchObject({ id: STOP, state: 'pending' })
    link.current = up
    await sessionStops.flush('devbox')
    expect(host.pid).toBeNull()
    const after = await row()
    expect(after).toMatchObject({ process_status: 'stopped', status_changed_by: 'user', stopRequest: { state: 'confirmed', by: 'human' } })
    expect(after.stopRequest!.id).not.toBe(STOP)
  })

  it('a person who presses Stop while that one still waits stops the new work', async () => {
    const host = makeHost({ fence: STOP, pid: NEW_PID })
    await updateSessionRecord(S, { stopRequest: { id: STOP, requestedAt: AT, state: 'pending' } })
    const pressed = await sessionStops.request(S, { by: 'human', why: 'asked' })
    expect(pressed).toMatchObject({ state: 'confirmed', by: 'human' })
    expect(pressed.id).not.toBe(STOP)
    expect(host.pid).toBeNull()
    expect((await row()).process_status).toBe('stopped')
    expect(host.looked).toEqual([])
  })
})

describe('a stop pressed here that its host never received, the session given new work from the phone', () => {
  const before = (minutes: number) => new Date(Date.parse(AT) - minutes * 60_000).toISOString()
  const person = (seq: number) => rec(seq, { kind: 'delivery', fromSessionId: '', toSessionId: S, messageId: `qm-new-${seq}`, person: true })
  /** Pressed here while the host was out of reach, so the session reads as stopped here. */
  const pressedAt = (requestedAt: string, over: object = {}) => updateSessionRecord(S, {
    process_status: 'stopped', pid: undefined, hostLost: { at: requestedAt, host: 'devbox', why: 'no route' },
    stopRequest: { id: STOP, requestedAt, state: 'pending', by: 'human', why: 'asked', ...over },
  })

  it.each([
    ['its host started it again for a message', () => resume(1)],
    ['a person\'s message went into it while it lived', () => person(1)],
  ])('is not sent (%s): the work goes on, and the record says that nothing was stopped', async (_name, given) => {
    _setHostClockForTesting('devbox', 0)
    await pressedAt(before(5))
    const host = makeHost({ pid: NEW_PID, older: true })
    await host.drain(given())
    await sessionStops.flush('devbox')
    expect(host.asked).toEqual(['status'])
    expect(host.pid).toBe(NEW_PID)
    const after = await row()
    expect(after).toMatchObject({ pid: NEW_PID, stopRequest: { id: STOP, state: 'failed', error: STOP_OVERTAKEN, by: 'human' } })
    expect(after.hostLost).toBeUndefined()
    await vi.waitFor(() => expect(host.looked).toContain(S))
    // The session takes messages again.
    expect(await sessionStops.fence(S)).toBe(STOP)
  })

  it('is not sent either when only the companion says that the person wrote', async () => {
    _setHostClockForTesting('companion', 0)
    await pressedAt(before(5))
    const host = makeHost({ pid: NEW_PID })
    await personMessageDelivered({ sessionId: S, at: Date.parse(AT), via: 'companion-send-direct', messageId: 'qm-phone', reached: 'host-queue', clock: 'companion' })
    await sessionStops.flush('devbox')
    expect(host.pid).toBe(NEW_PID)
    expect((await row()).stopRequest).toMatchObject({ state: 'failed', error: STOP_OVERTAKEN })
  })

  it.each([
    ['the two came within what the clocks may be off', 0, AT],
    ['the clock of the host was never compared', null, before(5)],
  ])('is not sent, and says so, when which came first cannot be told: %s', async (_name, clock, at) => {
    _setHostClockForTesting('devbox', clock)
    await pressedAt(at)
    const host = makeHost({ pid: NEW_PID })
    await host.drain(resume(1))
    await sessionStops.flush('devbox')
    expect(host.pid).toBe(NEW_PID)
    expect((await row()).stopRequest).toMatchObject({ state: 'failed', error: STOP_UNCLEAR })
  })

  it.each([
    ['nothing was given', () => []],
    ['the work was there before the press', () => [resume(1)]],
    ['another session wrote to it', () => [delivery(700)]],
  ])('is sent when %s', async (_name, records) => {
    _setHostClockForTesting('devbox', 0)
    await pressedAt(before(-5))
    const host = makeHost({ pid: NEW_PID })
    await host.drain(...records())
    await sessionStops.flush('devbox')
    expect(host.pid).toBeNull()
    expect(await row()).toMatchObject({ process_status: 'stopped', stopRequest: { id: STOP, state: 'confirmed' } })
  })

  it.each([
    ['before the work the phone gave it', 2, NEW_PID],
    ['after it', -5, null],
  ] as const)('pressed again here %s, on top of the stop the phone made', async (_name, minutes, pid) => {
    _setHostClockForTesting('devbox', 0)
    const again = { at: new Date(Date.parse(AT) - minutes * 60_000).toISOString(), by: 'human', why: 'asked' as const }
    await pressedAt(before(5), { again })
    const host = makeHost({ fence: LATER, pid: NEW_PID })
    host.startedMsAgo = Date.now() - Date.parse(AT)
    const made = { ...stop(1, LATER), requestedAt: before(3) } as unknown as OfflineRecord
    await host.drain(made, resume(2))
    expect(host.pid).toBe(pid)
    expect((await row()).stopRequest).toMatchObject({ state: 'confirmed' })
  })
})

describe('the next look at a session whose host did not say whether it runs', () => {
  const other = 'dddddddd-1111-4222-8333-888888888888'

  it('comes also when it falls due while the same handover still runs', async () => {
    _setFirstStopLookForTesting(5)
    await createSessionRecord(other, 'stop-once-task-2', 'Orchard', undefined, { host: 'devbox', cwd: '/w' })
    const host = makeHost({ fence: STOP, pid: NEW_PID })
    const up = link.current as { send(cmd: string, p: Record<string, unknown>): Promise<unknown> }
    let free = () => {}
    const held = new Promise<void>((resolve) => { free = resolve })
    let asked = false
    link.current = { ...up, send: async (cmd: string, p: Record<string, unknown>) => {
      if (cmd === 'status' && !asked) { asked = true; throw new Error('timed out after 10000 ms') }
      if (cmd === 'status') return up.send(cmd, p)
      // The other session's stop holds the handover.
      await held
      return { ok: true, stopped: true }
    } }
    const due = vi.spyOn(sessionStops as never as { again(): Promise<void> }, 'again')
    const drained = host.drain(stop(1), resume(2), { ...stop(3, LATER), sid: other } as OfflineRecord)
    await vi.waitFor(() => expect(due).toHaveBeenCalled())
    expect((await row()).stopRequest).toMatchObject({ state: 'pending' })
    free()
    await drained
    await vi.waitFor(async () => expect((await row()).stopRequest?.state).toBe('confirmed'))
    expect(host.pid).toBe(NEW_PID)
  })

  it('is kept by the record: a server started again meanwhile does not send the stop to a host of an older build', async () => {
    const host = makeHost({ fence: STOP, pid: NEW_PID, older: true })
    host.silent = 'refuses'
    await host.drain(stop(1), resume(2))
    expect((await row()).stopRequest).toMatchObject({ state: 'pending' })
    _resetOfflineHandoverForTesting()
    _resetSessionTrackerForTesting()
    host.silent = null
    await sessionStops.flush('devbox')
    expect(host.asked).not.toContain('stop')
    expect(await row()).toMatchObject({ pid: NEW_PID, stopRequest: { state: 'confirmed' } })
  })
})

describe('what a person did to a session through the companion, done on its host already', () => {
  /** Each control the companion sends a host it leads, and the records it leaves; none: nothing to take. */
  const CONTROLS: Record<string, Array<Record<string, unknown>>> = {
    stop: [{ kind: 'stop', stopRequestId: STOP, requestedAt: AT }],
    mode: [{ kind: 'settings', mode: 'plan' }],
    interrupt: [{ kind: 'session-act', act: 'interrupt' }, { kind: 'session-act', act: 'spoke' }],
    queue: [{ kind: 'session-act', act: 'queue-remove', rowId: 'qm-a' }, { kind: 'session-act', act: 'queue-edit', rowId: 'qm-b', text: 'in new words' }],
    // The host answers its prompt once by the prompt's own id, and journals nothing.
    permission: [],
    // A read: the messages that wait in the session.
    waiting: [],
  }

  it('is every control the host takes', () => {
    const src = fs.readFileSync(path.resolve(__dirname, '../../src/providers/daemon-standalone.ts'), 'utf8')
    const from = src.indexOf('async function cmdLeaderControl(')
    const taken = [...src.slice(from, src.indexOf('\n}\n', from)).matchAll(/cmd\.action === ('\w[\w-]*')/g)].flatMap((m) => quotedStrings(m[1]!))
    expect([...new Set(taken)].sort()).toEqual(Object.keys(CONTROLS).sort())
  })

  it('makes nothing happen on the host a second time: only a stop is asked again, by its id', async () => {
    const host = makeHost({ fence: STOP, pid: NEW_PID })
    await enqueueMessage(S, 'removed', { id: 'qm-a', sentBy: 'person', source: 'phone', relayTaken: true })
    await enqueueMessage(S, 'reworded', { id: 'qm-b', sentBy: 'person', source: 'phone', relayTaken: true })
    const records = Object.values(CONTROLS).flat().map((r, i) => rec(i + 1, {
      sid: S, ...(r.kind === 'session-act' ? { v: 2, opId: `act-${i}`, actId: LATER, requestedAt: AT } : {}), ...r,
    }))
    expect(await host.drain(...records)).toMatchObject({ records: records.length, failed: 0 })
    expect(host.asked).toEqual(['stop'])
    expect(host.pid).toBe(NEW_PID)
  })
})
