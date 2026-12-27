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
import { COLD_HOLD_REASON, PERSON_STOP_REASON } from '../../../src/core/relay-fates.js'
import { HANDED_HOLD_REASONS } from '../../../src/core/sessions/handed-holds.js'
import { stopColdHold } from '../../../src/core/sessions/cold-hold.js'
import { _resetHandBackForTesting, _setHandBackCallForTesting, askHeldLinesBack, settleHandBackFor, type HandedBack } from '../../../src/core/sessions/handed-holds-back.js'
import { getStore } from '../../../src/core/session-queue-store.js'
import type { QueuedLine } from '../../../src/core/session-channel/host-api.js'

const HOST = 'devbox'
const SID = 'eeeeeeee-5555-4555-8555-eeeeeeeeeeee'
const STILL_HOSTS = 'ffffffff-6666-4666-8666-ffffffffffff'

/** The host's own queue, as its members answer it. */
let hostQueue: Map<string, QueuedLine[]>
/** Sessions the host judges again: its drop leaves them and names them. */
let judgedOnHost: Set<string>
let dropAnswers: Array<'lost' | 'ok'>
let calls: string[]
let sends: string[]
/** The source each of those sends went out with. */
let sources: string[]

const line = (id: string): QueuedLine => ({ id, message: 'approve, then deploy', sentBy: 'person', lineUuid: `lu-${id}`, held: { reason: AFTER_TURN_REASON } })

beforeEach(async () => {
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  resetCache()
  _resetJudgeOfForTesting()
  _resetHandBackForTesting()
  hostQueue = new Map()
  judgedOnHost = new Set()
  dropAnswers = []
  calls = []
  sends = []
  sources = []
  vi.spyOn(sessionRunner, 'isTurnRunning').mockReturnValue(false)
  _setHandBackCallForTesting(async (host, member, args) => {
    calls.push(`${host}:${member}`)
    if (member === 'heldLinesForLeader') return [...hostQueue].filter(([, ls]) => ls.length > 0).map(([sid, lines]): HandedBack => ({ sid, lines: [...lines] }))
    const taken = args[0] as Record<string, string[]>
    let n = 0
    const skipped: string[] = []
    for (const [sid, ids] of Object.entries(taken)) {
      if (judgedOnHost.has(sid)) { skipped.push(sid); continue }
      const before = hostQueue.get(sid) ?? []
      const keep = before.filter((l) => !ids.includes(l.id!))
      n += before.length - keep.length
      hostQueue.set(sid, keep)
    }
    // The host removed them, but its answer never reached the leader.
    if (dropAnswers.shift() === 'lost') throw new Error('the link went down before the answer')
    return { removed: n, skipped }
  })
  bus.subscribe('test-hand-back-sends', (e) => {
    if (e.name === EventNames.SESSION_SEND) { sends.push((e.data as { sessionId: string }).sessionId); sources.push(e.source) }
  }, { global: true, interest: [EventNames.SESSION_SEND] })
  await createSessionRecord(SID, 'task-back', 'proj', '/tmp', { host: HOST, initialProcessStatus: 'idle' } as never)
  await createSessionRecord(STILL_HOSTS, 'task-hosted', 'proj', '/tmp', { host: HOST, initialProcessStatus: 'idle' } as never)
})

afterEach(async () => {
  _resetHandBackForTesting()
  stopQueueAfterTurn()
  stopColdHold()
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

  it('a line a stand-in sent comes back naming it: the leader sends it as that stand-in\'s own, never as a task\'s', async () => {
    // 2026-12-25: released as `api-agent`, a task's send, it would reopen a finished task.
    hostQueue.set(SID, [{ id: 'qm-held-run', message: 'Is the page up?', sentBy: 'agent', standIn: 'test-run', held: { reason: AFTER_TURN_REASON } }])
    await askHeldLinesBack(HOST)
    const [row] = (await getQueue(SID)).filter((m) => m.id === 'qm-held-run')
    expect(row).toMatchObject({ status: 'parked', parkedReason: AFTER_TURN_REASON, sentBy: 'agent', standIn: 'test-run' })
    expect(await releaseAfterTurn(SID, { viaEvent: true })).toBe('released')
    expect(sources).toEqual(['test-run'])
  })

  it('a notice of Walnut\'s own comes back naming its send: the leader releases it as that, never as a task\'s', async () => {
    hostQueue.set(SID, [{ id: 'qm-held-note', message: 'Two answers wait on this page.', sentBy: 'agent', sentAs: { source: 'walnut-notify' }, held: { reason: AFTER_TURN_REASON } }])
    await askHeldLinesBack(HOST)
    expect(await releaseAfterTurn(SID, { viaEvent: true })).toBe('released')
    expect(sources).toEqual(['walnut-notify'])
  })

  it('the person\'s line and a task\'s come back as before, naming no stand-in', async () => {
    hostQueue.set(SID, [line('qm-held-his'), { id: 'qm-held-task', message: 'Next step, please', sentBy: 'agent', held: { reason: AFTER_TURN_REASON } }])
    await askHeldLinesBack(HOST)
    const back = await getQueue(SID)
    expect(back.map((m) => [m.id, m.sentBy])).toEqual([['qm-held-his', 'person'], ['qm-held-task', 'agent']])
    for (const m of back) expect(m, m.id).not.toHaveProperty('standIn')
    expect(await releaseAfterTurn(SID, { viaEvent: true })).toBe('released')
    // His line went out and left the queue: the task's follows at the next turn end.
    const [first] = await getQueue(SID)
    await removeTaken(SID, [first.id], { ran: true, rows: [first] })
    expect(await releaseAfterTurn(SID, { viaEvent: true })).toBe('released')
    expect(sources).toEqual(['mobile', 'api-agent'])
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
  it('a session the host judges again when the drop comes keeps its record: taken back again later, its line is not queued twice', async () => {
    hostQueue.set(SID, [line('qm-held-3')])
    // Between the list and the drop the session went back to the host: it keeps its copy and says so.
    _setHandBackCallForTesting(async (host, member, args) => {
      calls.push(`${host}:${member}`)
      if (member === 'heldLinesForLeader') return [{ sid: SID, lines: [...(hostQueue.get(SID) ?? [])] }]
      judgedOnHost.add(SID)
      return { removed: 0, skipped: Object.keys(args[0] as Record<string, string[]>).filter((s) => judgedOnHost.has(s)) }
    })
    await askHeldLinesBack(HOST)
    expect((await getStore()).handedBack?.[HOST]?.[SID]).toHaveProperty('qm-held-3')
    expect(await settleHandBackFor(SID, HOST)).toBe(false)
    // The leader delivered its copy; the session is taken back once more, the host lists the line again.
    expect(await releaseAfterTurn(SID, { viaEvent: true })).toBe('released')
    const [row] = await getQueue(SID)
    await removeTaken(SID, [row.id], { ran: true, rows: [row] })
    judgedOnHost.clear()
    _setHandBackCallForTesting(async (_host, member, args) => {
      if (member === 'heldLinesForLeader') return [{ sid: SID, lines: [...(hostQueue.get(SID) ?? [])] }]
      hostQueue.set(SID, (hostQueue.get(SID) ?? []).filter((l) => !((args[0] as Record<string, string[]>)[SID] ?? []).includes(l.id!)))
      return { removed: 1, skipped: [] }
    })
    await askHeldLinesBack(HOST)
    expect(await getQueue(SID)).toEqual([])
    expect(sends).toEqual([SID])
    expect(hostQueue.get(SID)).toEqual([])
    expect((await getStore()).handedBack).toBeUndefined()
  })

  it('a host rolled back to one without the members has no removal to confirm: its records go, and the session may go to it again', async () => {
    hostQueue.set(SID, [line('qm-held-4')])
    dropAnswers = ['lost']
    await askHeldLinesBack(HOST)
    expect((await getStore()).handedBack?.[HOST]?.[SID]).toHaveProperty('qm-held-4')
    _setHandBackCallForTesting(async (_host, member) => { throw new Error(`${member}: no_such_member`) })
    expect(await settleHandBackFor(SID, HOST)).toBe(true)
    expect((await getStore()).handedBack).toBeUndefined()
  })

  it('a line with no sender is queued as the host stored it, never wrapped as an agent\'s', async () => {
    hostQueue.set(SID, [{ id: 'qm-nosender', message: 'plain words the host stored', held: { reason: AFTER_TURN_REASON } }])
    await askHeldLinesBack(HOST)
    const [row] = await getQueue(SID)
    expect([row.id, row.message, row.sentBy]).toEqual(['qm-nosender', 'plain words the host stored', undefined])
  })

  it('every hold a host is handed comes back under its own reason, a cold hold with its send', async () => {
    // A new reason that crosses to a host needs its release here too (takeIn notes each by reason).
    expect([...HANDED_HOLD_REASONS].sort()).toEqual([AFTER_TURN_REASON, COLD_HOLD_REASON, PERSON_STOP_REASON].sort())
    hostQueue.set(SID, [
      line('qm-after-1'),
      { id: 'qm-cold-1', message: 'when it wakes', sentBy: 'agent', held: { reason: COLD_HOLD_REASON, coldSend: { source: 'api-agent' } } },
      { id: 'qm-not-handed', message: 'parked for a failure', held: { reason: 'some other parking' } },
    ])
    await askHeldLinesBack(HOST)
    const rows = await getQueue(SID)
    expect(rows.map((m) => [m.id, m.status, m.parkedReason, m.coldSend ?? null])).toEqual([
      ['qm-after-1', 'parked', AFTER_TURN_REASON, null],
      ['qm-cold-1', 'parked', COLD_HOLD_REASON, { source: 'api-agent' }],
    ])
    // Only the rows it holds now are removed there; the other stays on the host.
    expect(hostQueue.get(SID)!.map((l) => l.id)).toEqual(['qm-not-handed'])
  })
})
