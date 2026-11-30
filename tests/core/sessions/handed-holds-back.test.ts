/**
 * A line held on a host for the end of a turn, its session taken back by the leader: the leader
 * takes it back and delivers it exactly once (src/core/sessions/handed-holds-back.ts).
 *
 * 2026-11-30: a host rolled back to a plain host server; the leader took its sessions back (its
 * lines go by the leader's own delivery), but rows the host held for after the running turn stayed
 * in the host's own queue, where nothing released them any more.
 *
 * Real: the leader's queue file, its after-turn release, its judge; the host is a double that keeps
 * its own queue the way handed-holds-back-host.test.ts shows the real host does (list only, then
 * remove exactly the ids named). The drop's first answer is lost, to show a repeated ask runs nothing twice.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-handed-holds-back'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { sessionRunner } from '../../../src/providers/claude-code-session.js'
import { bus, EventNames } from '../../../src/core/event-bus.js'
import { getQueue, resetCache } from '../../../src/core/session-message-queue.js'
import { removeTaken } from '../../../src/core/session-queue-lines.js'
import { createSessionRecord } from '../../../src/core/session-tracker.js'
import { _resetJudgeOfForTesting, noteHostJudged } from '../../../src/core/sessions/judge-of.js'
import { AFTER_TURN_REASON, releaseAfterTurn, stopQueueAfterTurn } from '../../../src/core/sessions/queue-after-turn.js'
import { _resetHandBackForTesting, _setHandBackCallForTesting, askHeldLinesBack, settleHandBackFor, type HandedBack } from '../../../src/core/sessions/handed-holds-back.js'
import { getStore } from '../../../src/core/session-queue-store.js'
import type { QueuedLine } from '../../../src/core/session-channel/host-api.js'

const HOST = 'devbox'
const SID = 'eeeeeeee-5555-4555-8555-eeeeeeeeeeee'
const STILL_HOSTS = 'ffffffff-6666-4666-8666-ffffffffffff'

/** The host's own queue, as its members answer it. */
let hostQueue: Map<string, QueuedLine[]>
let dropAnswers: Array<'lost' | 'ok'>
let calls: string[]
let sends: string[]

const line = (id: string): QueuedLine => ({ id, message: 'approve, then deploy', sentBy: 'person', lineUuid: `lu-${id}`, held: { reason: AFTER_TURN_REASON } })

beforeEach(async () => {
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  resetCache()
  _resetJudgeOfForTesting()
  _resetHandBackForTesting()
  hostQueue = new Map()
  dropAnswers = []
  calls = []
  sends = []
  vi.spyOn(sessionRunner, 'isTurnRunning').mockReturnValue(false)
  _setHandBackCallForTesting(async (host, member, args) => {
    calls.push(`${host}:${member}`)
    if (member === 'heldLinesForLeader') return [...hostQueue].filter(([, ls]) => ls.length > 0).map(([sid, lines]): HandedBack => ({ sid, lines: [...lines] }))
    const taken = args[0] as Record<string, string[]>
    let n = 0
    for (const [sid, ids] of Object.entries(taken)) {
      const before = hostQueue.get(sid) ?? []
      const keep = before.filter((l) => !ids.includes(l.id!))
      n += before.length - keep.length
      hostQueue.set(sid, keep)
    }
    // The host removed them, but its answer never reached the leader.
    if (dropAnswers.shift() === 'lost') throw new Error('the link went down before the answer')
    return n
  })
  bus.subscribe('test-hand-back-sends', (e) => {
    if (e.name === EventNames.SESSION_SEND) sends.push((e.data as { sessionId: string }).sessionId)
  }, { global: true, interest: [EventNames.SESSION_SEND] })
  await createSessionRecord(SID, 'task-back', 'proj', '/tmp', { host: HOST, initialProcessStatus: 'idle' } as never)
  await createSessionRecord(STILL_HOSTS, 'task-hosted', 'proj', '/tmp', { host: HOST, initialProcessStatus: 'idle' } as never)
})

afterEach(async () => {
  _resetHandBackForTesting()
  stopQueueAfterTurn()
  bus.unsubscribe('test-hand-back-sends')
  vi.restoreAllMocks()
  _resetJudgeOfForTesting()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('the leader takes back the held lines a host kept for a session it took back', () => {
  it('a line held on the host, its session taken back, is delivered exactly once by the leader', async () => {
    hostQueue.set(SID, [line('qm-held-1')])
    // The drop's answer is lost the first time: the host removed the row, the leader does not know.
    dropAnswers = ['lost']
    await askHeldLinesBack(HOST)
    const held = (await getQueue(SID)).filter((m) => m.id === 'qm-held-1')
    expect(held.map((m) => [m.status, m.parkedReason, m.sentBy])).toEqual([['parked', AFTER_TURN_REASON, 'person']])
    // Asked again (the retry, the host's next link): the host still lists it here, as if its removal had not landed.
    hostQueue.set(SID, [line('qm-held-1')])
    await askHeldLinesBack(HOST)
    expect((await getQueue(SID)).filter((m) => m.id === 'qm-held-1')).toHaveLength(1)
    expect(hostQueue.get(SID)).toEqual([])
    // The turn ends here: the leader delivers it, once.
    expect(await releaseAfterTurn(SID, { viaEvent: true })).toBe('released')
    expect(sends).toEqual([SID])
    // It went out as a line and left the queue; the host lists it once more: nothing is queued again.
    const [row] = await getQueue(SID)
    await removeTaken(SID, [row.id], { ran: true, rows: [row] })
    hostQueue.set(SID, [line('qm-held-1')])
    await askHeldLinesBack(HOST)
    expect(await getQueue(SID)).toEqual([])
    expect(await releaseAfterTurn(SID, { viaEvent: true })).toBe('none')
    expect(sends).toEqual([SID])
    expect(hostQueue.get(SID)).toEqual([])
  })

  it('a session is never handed back to the host while its removal there is unconfirmed: the host would send its old copy too', async () => {
    hostQueue.set(SID, [line('qm-held-2')])
    // Every drop's answer is lost, and the host's removal did not land either: its copy stays.
    _setHandBackCallForTesting(async (host, member) => {
      calls.push(`${host}:${member}`)
      if (member === 'heldLinesForLeader') return [{ sid: SID, lines: [...(hostQueue.get(SID) ?? [])] }]
      throw new Error('the link went down before the answer')
    })
    await askHeldLinesBack(HOST)
    expect((await getStore()).handedBack?.[HOST]?.[SID]).toHaveProperty('qm-held-2')
    // The leader delivers the line itself; then a send would hand the session back to that host.
    expect(await releaseAfterTurn(SID, { viaEvent: true })).toBe('released')
    const [row] = await getQueue(SID)
    await removeTaken(SID, [row.id], { ran: true, rows: [row] })
    expect(await settleHandBackFor(SID, HOST)).toBe(false)
    // Asked again (its next link), the host still lists it: nothing is queued again here.
    await askHeldLinesBack(HOST)
    expect(await getQueue(SID)).toEqual([])
    // The host's removal lands and is confirmed: the record goes, and the session may go to it again.
    let removed = 0
    _setHandBackCallForTesting(async (_host, member, args) => {
      if (member === 'heldLinesForLeader') return [{ sid: SID, lines: [...(hostQueue.get(SID) ?? [])] }]
      removed += ((args[0] as Record<string, string[]>)[SID] ?? []).length
      hostQueue.set(SID, [])
      return 1
    })
    expect(await settleHandBackFor(SID, HOST)).toBe(true)
    expect(removed).toBe(1)
    expect((await getStore()).handedBack).toBeUndefined()
    expect(sends).toEqual([SID])
  })

  it('the lines of a session the host still judges stay there: nothing is queued here or removed there', async () => {
    noteHostJudged(STILL_HOSTS, HOST)
    hostQueue.set(STILL_HOSTS, [line('qm-hosted-1')])
    await askHeldLinesBack(HOST)
    expect(await getQueue(STILL_HOSTS)).toEqual([])
    expect(hostQueue.get(STILL_HOSTS)).toHaveLength(1)
    expect(calls).toEqual([`${HOST}:heldLinesForLeader`])
  })

  it('a host that cannot be asked is asked again; an older host without the members is left alone', async () => {
    let fail = true
    _setHandBackCallForTesting(async (_host, member) => {
      calls.push(member)
      if (fail) throw new Error('the link is down')
      return member === 'heldLinesForLeader' ? [] : 0
    })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      await askHeldLinesBack(HOST)
      expect(calls).toEqual(['heldLinesForLeader'])
      fail = false
      await vi.advanceTimersByTimeAsync(30_000)
      expect(calls).toEqual(['heldLinesForLeader', 'heldLinesForLeader'])
      // Settled: no further asks scheduled.
      await vi.advanceTimersByTimeAsync(600_000)
      expect(calls).toHaveLength(2)
      _setHandBackCallForTesting(async (_host, member) => { calls.push(member); throw new Error(`${member}: no_such_member`) })
      await askHeldLinesBack(HOST)
      await vi.advanceTimersByTimeAsync(600_000)
      expect(calls).toHaveLength(3)
    } finally {
      vi.useRealTimers()
    }
  })
})
