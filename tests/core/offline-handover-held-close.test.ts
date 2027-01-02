/**
 * The leader's drain of a close its host held while it was away (offline-handover.ts, offline-merge/
 * held-close.ts replayHeldClose), nothing dropped without a word (round 1 review, finding 4):
 *
 *   store      a task store that does not answer is no "task gone": the record is tried again
 *   closed     a task complete already (a person closed it meanwhile) runs the close as online, where a
 *              close of a complete task keeps the reviewer's score and reopens nothing; a toggle,
 *              which would reopen it, is dropped
 *   names      the call's own start of an id names another task here, or several: refused, the
 *              session told to close again with the whole id; nothing run
 *   ships      what the session shipped could not be read (held-close-ships.ts ShipsUnknown): it waits
 *              apart (the records after it drain on, its own task's too; no error line), and past its
 *              tries it is not run, the task left open, only its session told what to do (one warn,
 *              an entry in the drain's log, no letter)
 *   not yet    ships that cannot be read yet (the host answers no read now, a read under way): the
 *              wait takes none of the close's tries, up to a bound of its own; a read that failed for
 *              itself still takes one
 *   cascade    a close given up because an earlier record of its task was given up: its session told
 * The op executor, the task store and the ship read are stubbed; the e2e is tests/e2e/held-close-replay-e2e.test.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-handover-held-close'))
const executeOp = vi.hoisted(() => vi.fn())
const tasks = vi.hoisted(() => new Map<string, { id: string; title: string; phase: string }>())
const storeDown = vi.hoisted(() => ({ on: false }))
const getTask = vi.hoisted(() => vi.fn(async (ref: string) => {
  if (storeDown.on) throw new Error('EBUSY: the task store did not answer')
  const { matchIdRef, missingIdMessage, ambiguousIdMessage } = await import('../../src/lib/id-ref.js')
  const hits = matchIdRef([...tasks.values()], ref)
  if (!hits.length) throw new Error(missingIdMessage(ref))
  if (hits.length > 1) throw new Error(ambiguousIdMessage(ref, hits))
  return { ...hits[0]! }
}))
const deliverToSession = vi.hoisted(() => vi.fn(async () => undefined))
const sendLetter = vi.hoisted(() => vi.fn(async () => ({ id: 'letter-1' })))
const catchUpShips = vi.hoisted(() => vi.fn(async () => 0))
vi.mock('../../src/ops/index.js', () => ({ executeOp }))
vi.mock('../../src/core/task-manager.js', () => ({ getTask, updateTaskRaw: async () => ({ changed: false }) }))
/** Whether this server holds a record of the calling session (it can be told only then). */
const sessionKnown = vi.hoisted(() => ({ value: true }))
vi.mock('../../src/core/session-tracker.js', () => ({ getSessionByClaudeId: async (sid: string) => (sessionKnown.value ? { claudeSessionId: sid, taskId: 'mtaskaaa-0001' } : null) }))
vi.mock('../../src/core/sessions/session-send-core.js', () => ({ deliverToSession }))
vi.mock('../../src/core/human-inbox/store.js', () => ({ sendLetter }))
vi.mock('../../src/core/offline-merge/held-close-ships.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/core/offline-merge/held-close-ships.js')>()), catchUpShips,
}))

import fs from 'node:fs'
import { runOfflineHandover, _setHandoverBackoffForTesting } from '../../src/core/offline-handover.js'
import { ShipsUnknown } from '../../src/core/offline-merge/held-close-ships.js'
import { conflictDir, readConflictLog, type ConflictEntry } from '../../src/core/offline-merge/conflict-log.js'
import { log } from '../../src/logging/index.js'
import type { OfflineRecord } from '../../src/providers/offline-host-core.js'

const SID = 'eeeeeeee-6666-4666-8666-666666666666'
const OWN = 'mtaskaaa-0001'
const OTHER = 'mtaskbbb-0002'

async function replay(records: OfflineRecord[]) {
  let drained = false
  const acks: number[] = []
  const result = await runOfflineHandover({
    hostKey: 'devbox',
    send: async (cmd, params) => {
      if (cmd === 'offline.ack') { acks.push(Number(params?.upTo)); return { ok: true } }
      if (cmd !== 'offline.drain') return { ok: true }
      if (drained) return { ok: true, records: [] }
      drained = true
      return { ok: true, records }
    },
  })
  return { result, acks }
}

/** A drain over a journal v2 link (acks name their seqs): each read hands over what the host still holds. */
async function replayV2(records: OfflineRecord[]) {
  const acked: number[] = []
  let left = records
  const result = await runOfflineHandover({
    hostKey: 'devbox',
    journalV2: true,
    send: async (cmd, params) => {
      if (cmd === 'offline.ack') {
        const seqs = (params?.seqs as number[] | undefined) ?? []
        acked.push(...seqs)
        left = left.filter((r) => !seqs.includes(r.seq))
        return { ok: true }
      }
      if (cmd !== 'offline.drain') return { ok: true }
      return { ok: true, records: left, now: Date.now() }
    },
  })
  return { result, acked, left }
}

/** The drain's lines at error (the notification centre's), warn and info. */
function spyLogs() {
  const spies = { error: vi.spyOn(log.session, 'error'), warn: vi.spyOn(log.session, 'warn'), info: vi.spyOn(log.session, 'info') }
  const of = (s: (typeof spies)[keyof typeof spies]) => () => s.mock.calls.map(([m]) => String(m)).filter((m) => /offline handover|drain record/.test(m))
  return { errors: of(spies.error), warns: of(spies.warn), info: of(spies.info), restore: () => { for (const s of Object.values(spies)) s.mockRestore() } }
}

/** Every entry the drains wrote to their logs, as the log is read back (offline-merge/conflict-log.ts). */
function loggedEntries(): ConflictEntry[] {
  const dir = conflictDir()
  if (!fs.existsSync(dir)) return []
  return fs.readdirSync(dir).filter((f) => f.endsWith('.ndjson')).flatMap((f) => readConflictLog(f.slice(0, -'.ndjson'.length))?.entries ?? [])
}

const AT = Date.parse('2026-12-08T02:22:51.000Z')
const SINCE = Date.parse('2026-12-08T02:00:00.000Z')
const heldClose = (seq: number, op: string, args: Record<string, unknown>, callId = `oc-heldclose${seq}_0001`): OfflineRecord => ({
  seq, at: AT, kind: 'op', op, args, callerSid: SID, callId, opId: `held-${callId.slice(3).split('_').join('-')}`, held: true, closes: OWN, since: SINCE,
} as OfflineRecord)
/** A held write of the task (a MEMORY.md append names the task it writes); `name` keeps its op id its own. */
const heldMemory = (seq: number, name = 'memnote'): OfflineRecord => ({
  seq, at: AT - 10_000, kind: 'op', op: 'agent_memory_write', args: { task: OWN, mode: 'append', content: 'The docs page is up.' }, callerSid: SID, callId: `oc-${name}_0001`, opId: `held-${name}-0001`, held: true,
} as OfflineRecord)
const toldText = () => (deliverToSession.mock.calls as unknown as Array<[unknown, { enqueueText: string }]>).map((c) => c[1].enqueueText).join('\n')

beforeEach(() => {
  executeOp.mockReset(); getTask.mockClear(); deliverToSession.mockClear(); sendLetter.mockClear(); catchUpShips.mockReset()
  catchUpShips.mockResolvedValue(0)
  storeDown.on = false
  tasks.clear()
  tasks.set(OWN, { id: OWN, title: 'Leader work', phase: 'IN_PROGRESS' })
  tasks.set(OTHER, { id: OTHER, title: 'Worker', phase: 'IN_PROGRESS' })
  _setHandoverBackoffForTesting(null)
})
afterEach(() => _setHandoverBackoffForTesting(null))

describe('every thrower of WaitsApart says whether its input is not here yet', () => {
  /** File -> its throw sites: how many say `notYet`, how many do not, and why those do not. */
  const PLACED: Record<string, { notYet: number; plain: number; why: string }> = {
    'src/core/offline-merge/apply-v2.ts': {
      notYet: 1, plain: 0,
      why: 'a task whose maker or a task above it is not here yet: another journal brings it, and past the bound it is filed local (thenTaken)',
    },
    'src/core/offline-merge/held-close-ships.ts': {
      notYet: 2, plain: 5,
      why: 'not yet: the read has not ended, or its host is away now. Plain: the read was made and failed (no session record, no transcript, a stretch not read back, a subagent\'s transcript not found, stopped past its deadline)',
    },
    'src/core/offline-merge/apply-session.ts': {
      notYet: 2, plain: 0,
      why: 'not yet: the task a host ran a session for, or the companion\'s word that it gave that host the start, came through another journal, which this server has not drained',
    },
    'src/core/offline-merge/apply-session-send-direct.ts': {
      notYet: 0, plain: 1,
      why: 'the session a message went to is not known here: its record comes with a drain of the same reconnect or not at all, and nothing says a host is away; a best-effort record, given up quietly',
    },
    'src/core/offline-merge/apply-session-act.ts': {
      notYet: 0, plain: 1,
      why: 'a queued message he changed is in a delivery, or the queue cannot be written: each wait takes a try, and past them the row is set aside and the record waits on (untilDone), never given up',
    },
    'src/core/sessions/host-delivery.ts': {
      notYet: 0, plain: 1,
      why: 'the message\'s task changed under every try to make it the input: nothing is missing, so each wait takes a try; its session read the message already, so past them it is given up quietly, its leader told and its thread handed on',
    },
  }

  it('lists them, a new one included', async () => {
    const fsp = await import('node:fs/promises')
    const path = await import('node:path')
    const { stripComments } = await import('../helpers/source-files.js')
    const root = path.resolve(__dirname, '../..')
    const files: string[] = []
    const walk = async (dir: string): Promise<void> => {
      for (const e of await fsp.readdir(path.join(root, dir), { withFileTypes: true })) {
        if (e.isDirectory()) await walk(`${dir}/${e.name}`)
        else if (/\.tsx?$/.test(e.name)) files.push(`${dir}/${e.name}`)
      }
    }
    await walk('src')
    const sources = new Map<string, string>()
    for (const f of files) sources.set(f, stripComments(await fsp.readFile(path.join(root, f), 'utf8')))
    // The class and every class that extends it: a new subclass's throw sites are counted too.
    const classes = ['WaitsApart']
    for (const text of sources.values()) for (const m of text.matchAll(/class (\w+) extends WaitsApart\b/g)) classes.push(m[1]!)
    expect(classes.sort()).toEqual(['ShipsUnknown', 'WaitsApart'])
    const site = new RegExp(`new (?:${classes.join('|')})\\(`)
    const found: Record<string, { notYet: number; plain: number }> = {}
    for (const [f, text] of sources) {
      const lines = text.split('\n').filter((l) => site.test(l))
      if (lines.length) found[f] = { notYet: lines.filter((l) => /notYet/.test(l)).length, plain: lines.filter((l) => !/notYet/.test(l)).length }
    }
    const placed = Object.fromEntries(Object.entries(PLACED).map(([f, p]) => [f, { notYet: p.notYet, plain: p.plain }]))
    expect(found, 'a new thrower of WaitsApart: say whether its input may come by itself ({ notYet: true }: the wait takes no try) or not, and place it here with why').toEqual(placed)
  })
})

describe('offline handover: a held close is never dropped without a word', () => {
  it('a task store that does not answer is tried again, not taken as a task gone: nothing run, acked or told', async () => {
    storeDown.on = true
    const { result, acks } = await replay([heldClose(4, 'task_complete', { id: OWN, result: 'Shipped' })])
    expect(result).toMatchObject({ replayed: 0, skipped: 0, failed: 1 })
    expect(acks).toEqual([])
    expect(executeOp).not.toHaveBeenCalled()
    expect(deliverToSession).not.toHaveBeenCalled()
    // Once the store answers, the same record runs.
    storeDown.on = false
    executeOp.mockResolvedValue({ ok: true, result: {} })
    _setHandoverBackoffForTesting(null)
    expect((await replay([heldClose(4, 'task_complete', { id: OWN, result: 'Shipped' })])).result).toMatchObject({ replayed: 1, failed: 0 })
  })

  it('a task already complete runs the close as online (the route keeps its score and reopens nothing); its ships are not read', async () => {
    tasks.set(OWN, { id: OWN, title: 'Leader work', phase: 'COMPLETE' })
    executeOp.mockResolvedValue({ ok: true, result: {} })
    const args = { id: OWN, result: 'Shipped the page', score: { function: 8, ux: 7, ui: 9 } }
    const { result, acks } = await replay([heldClose(6, 'task_complete', args)])
    expect(result).toMatchObject({ replayed: 1, skipped: 0, failed: 0 })
    expect(acks).toEqual([6])
    expect(executeOp.mock.calls.map(([name, a, ctx]) => [name, a, ctx.callerSid, ctx.callId])).toEqual([['task_complete', args, SID, 'oc-heldclose6_0001']])
    expect(catchUpShips).not.toHaveBeenCalled()
    expect(deliverToSession).not.toHaveBeenCalled()
  })

  it('a held toggle of a task already complete would reopen it: dropped, nothing run, nobody told', async () => {
    tasks.set(OWN, { id: OWN, title: 'Leader work', phase: 'COMPLETE' })
    const { result, acks } = await replay([heldClose(7, 'api', { method: 'POST', path: `/api/tasks/${OWN}/toggle-complete` })])
    expect(result).toMatchObject({ replayed: 0, skipped: 1, failed: 0 })
    expect(acks).toEqual([7])
    expect(executeOp).not.toHaveBeenCalled()
    expect(deliverToSession).not.toHaveBeenCalled()
  })

  it('a start of an id that names another task here, or several, is refused and its session told; nothing is run', async () => {
    for (const [ref, words] of [['mtask', 'matches 2 tasks'], ['mtaskb', `names task ${OTHER} on the Walnut server, not this session's own task ${OWN}`]] as const) {
      deliverToSession.mockClear()
      _setHandoverBackoffForTesting(null)
      const { result, acks } = await replay([heldClose(8, 'task_complete', { id: ref, result: 'Shipped' }, `oc-heldprefix${ref.length}_0001`)])
      expect(result, ref).toMatchObject({ replayed: 0, failed: 1 })
      expect(acks, ref).toEqual([8])
      expect(executeOp, ref).not.toHaveBeenCalled()
      await vi.waitFor(() => expect(deliverToSession).toHaveBeenCalled(), { timeout: 5_000, interval: 20 })
      expect(toldText(), ref).toContain(words)
      expect(toldText(), ref).toContain(`complete task ${OWN} again with its whole id`)
    }
    expect(sendLetter).not.toHaveBeenCalled()
  })

  it('ships that could not be read: the close waits apart, the records after it drain (its own task\'s too), nothing logs an error; past its tries it is not run, the task stays open, ONLY its session is told what to do, one warn, no letter', async () => {
    catchUpShips.mockRejectedValue(new ShipsUnknown('its transcript was not found'))
    executeOp.mockResolvedValue({ ok: true, result: {} })
    // Round 2 review, N1: as a plain error the close stopped the drain on each of its tries, so every
    // later record of its host waited (and the host read as away) for minutes, each try rang the
    // notification centre, and the give-up lettered the user about a close only its session can make.
    _setHandoverBackoffForTesting([60_000])
    const logs = spyLogs()
    try {
      const first = await replayV2([heldClose(9, 'task_complete', { id: OWN, result: 'Shipped' }), heldMemory(10, 'memlater')])
      expect(first.acked).toEqual([10])
      expect(first.left.map((r) => r.seq)).toEqual([9])
      // The later record of the same task is applied; the close is not run, so nothing completes the task.
      expect(executeOp.mock.calls.map(([name]) => name)).toEqual(['agent_memory_write'])
      expect(first.result).toMatchObject({ replayed: 1, failed: 0, pending: true })
      expect(catchUpShips.mock.calls[0]![0]).toMatchObject({ sid: SID, taskId: OWN, untilHostMs: AT, sinceMs: SINCE })
      expect(logs.errors()).toEqual([])
      expect(logs.info()).toContain('offline handover: a session\'s record waits apart; the rest drain on')
      expect(deliverToSession).not.toHaveBeenCalled()
      // No tries left: given up.
      _setHandoverBackoffForTesting([])
      const last = await replayV2(first.left)
      expect(last.acked).toEqual([9])
      expect(last.result).toMatchObject({ replayed: 0, failed: 1 })
      expect(executeOp.mock.calls.map(([name]) => name)).toEqual(['agent_memory_write'])
      await vi.waitFor(() => expect(deliverToSession).toHaveBeenCalled(), { timeout: 5_000, interval: 20 })
      expect(toldText()).toContain('These were NOT applied')
      expect(toldText()).toContain('its close was not run and the task stays open')
      expect(toldText()).toContain('complete it again now that the Walnut server answers')
      expect(logs.errors()).toEqual([])
      expect(logs.warns().filter((m) => /given up/.test(m))).toEqual(['offline handover: a session\'s record that waited apart was given up; only its session is told'])
      // Kept in the drain's log, never lettered to the user.
      expect(loggedEntries().filter((e) => e.seq === 9).map((e) => [e.kind, e.why])).toEqual([['given-up', 'held-close-unchecked']])
      expect(sendLetter).not.toHaveBeenCalled()
      // Exactly this case: the same session's record given up for any other reason still letters the user.
      const { conflictNeedsUser } = await import('../../src/core/offline-merge/letter-rules.js')
      const entry = loggedEntries().find((e) => e.seq === 9)!
      expect(conflictNeedsUser(entry)).toBe(false)
      expect(conflictNeedsUser({ ...entry, why: undefined })).toBe(true)
    } finally { logs.restore() }
  })

  /** The drain's clock, moved past a record's wait between two drains (its real retry timer never fires here). */
  const skipWaits = () => {
    const real = Date.now.bind(Date)
    let ahead = 0
    const spy = vi.spyOn(Date, 'now').mockImplementation(() => real() + ahead)
    return { next: (ms = 61_000) => { ahead += ms }, restore: () => spy.mockRestore() }
  }
  const notYet = () => new ShipsUnknown('the host devbox does not answer reads now', { notYet: true })

  // 2026-12-09: the leader came back after 135 minutes; its host answered no read for the first minutes,
  // the close's three tries were spent in 31 s, and it was given up (its session had to close again).
  // A moment awake in the middle of the absence had spent the first try the same way.
  it('ships that cannot be read yet (the host answers no read now, a read under way): the wait takes none of the close\'s tries, and the close runs once they are read', async () => {
    catchUpShips.mockImplementation(async () => { throw notYet() })
    executeOp.mockResolvedValue({ ok: true, result: {} })
    // One try: before, the second read that could not be made gave the close up.
    _setHandoverBackoffForTesting([60_000])
    const logs = spyLogs()
    const clock = skipWaits()
    try {
      let left = [heldClose(29, 'task_complete', { id: OWN, result: 'Shipped' })]
      for (let i = 1; i <= 5; i++) {
        const round = await replayV2(left)
        expect(round.acked, `drain ${i}`).toEqual([])
        // Only this task's close is left: the starts asked of the host's other tasks need not wait for it.
        expect(round.result, `drain ${i}`).toMatchObject({ replayed: 0, failed: 0, pending: true, waitsOnCloses: [OWN] })
        left = round.left
        clock.next()
      }
      expect(catchUpShips).toHaveBeenCalledTimes(5)
      expect(executeOp).not.toHaveBeenCalled()
      expect(deliverToSession).not.toHaveBeenCalled()
      expect(logs.errors()).toEqual([])
      expect(logs.warns()).toEqual([])
      expect(logs.info().filter((m) => /not here yet/.test(m)).length).toBe(5)
      // The host answers: the close runs as its session, with every try it had.
      catchUpShips.mockImplementation(async () => 1)
      const last = await replayV2(left)
      expect(last.acked).toEqual([29])
      expect(last.result).toMatchObject({ replayed: 1, failed: 0 })
      expect(executeOp.mock.calls.map(([name, , ctx]) => [name, ctx.callerSid])).toEqual([['task_complete', SID]])
      expect(deliverToSession).not.toHaveBeenCalled()
    } finally { clock.restore(); logs.restore() }
  })

  it('a wait for ships that never come is bounded: past its free waits each one is a try, and the close is given up to its session', async () => {
    catchUpShips.mockImplementation(async () => { throw notYet() })
    _setHandoverBackoffForTesting([60_000], { notYetTries: 2 })
    const logs = spyLogs()
    const clock = skipWaits()
    try {
      let left = [heldClose(39, 'task_complete', { id: OWN, result: 'Shipped' })]
      // Two free waits, then the one try the backoff names.
      for (let i = 1; i <= 3; i++) {
        const round = await replayV2(left)
        expect(round.acked, `drain ${i}`).toEqual([])
        // A wait that takes a try is a record left as any other: the host's starts wait for it.
        expect(round.result.waitsOnCloses, `drain ${i}`).toEqual(i <= 2 ? [OWN] : undefined)
        left = round.left
        clock.next()
      }
      expect(logs.info().filter((m) => /not here yet/.test(m)).length).toBe(2)
      expect(logs.info().filter((m) => /waits apart/.test(m)).length).toBe(1)
      const last = await replayV2(left)
      expect(last.acked).toEqual([39])
      expect(last.result).toMatchObject({ replayed: 0, failed: 1 })
      expect(executeOp).not.toHaveBeenCalled()
      await vi.waitFor(() => expect(deliverToSession).toHaveBeenCalled(), { timeout: 5_000, interval: 20 })
      expect(toldText()).toContain('complete it again now that the Walnut server answers')
      expect(logs.errors()).toEqual([])
      expect(sendLetter).not.toHaveBeenCalled()
    } finally { clock.restore(); logs.restore() }
  })

  it('a try long after the last wait was due starts the free waits anew (the server slept, or the link was down)', async () => {
    catchUpShips.mockImplementation(async () => { throw notYet() })
    _setHandoverBackoffForTesting([60_000], { notYetTries: 2 })
    const logs = spyLogs()
    const clock = skipWaits()
    try {
      let left = [heldClose(59, 'task_complete', { id: OWN, result: 'Shipped' })]
      // Two free waits a minute apart, then eleven minutes of nothing (a sleep), twice over.
      for (const gap of [61_000, 11 * 60_000, 61_000, 11 * 60_000, 61_000]) {
        const round = await replayV2(left)
        expect(round.acked).toEqual([])
        left = round.left
        clock.next(gap)
      }
      expect(logs.info().filter((m) => /not here yet/.test(m)).length).toBe(5)
      expect(logs.info().filter((m) => /waits apart/.test(m))).toEqual([])
    } finally { clock.restore(); logs.restore() }
  })

  // Round 2 review, N1: a link that comes and goes for ever started a new stretch each time.
  it('the free waits of all stretches together are bounded: past them each wait takes a try', async () => {
    catchUpShips.mockImplementation(async () => { throw notYet() })
    _setHandoverBackoffForTesting([60_000], { notYetTries: 2, notYetTotal: 3 })
    const logs = spyLogs()
    const clock = skipWaits()
    try {
      let left = [heldClose(79, 'task_complete', { id: OWN, result: 'Shipped' })]
      // Each try comes eleven minutes after the last: a new stretch every time.
      for (let i = 1; i <= 4; i++) {
        const round = await replayV2(left)
        expect(round.acked, `drain ${i}`).toEqual([])
        left = round.left
        clock.next(11 * 60_000)
      }
      expect(logs.info().filter((m) => /not here yet/.test(m)).length).toBe(3)
      expect(logs.info().filter((m) => /waits apart/.test(m)).length).toBe(1)
      // The one try is taken: the next gives the close up to its session.
      expect((await replayV2(left)).acked).toEqual([79])
    } finally { clock.restore(); logs.restore() }
  })

  it('a plain failure between two waits for what is not here yet does not start their count anew', async () => {
    _setHandoverBackoffForTesting([60_000, 60_000, 60_000], { notYetTries: 2 })
    const logs = spyLogs()
    const clock = skipWaits()
    try {
      let left = [heldClose(69, 'task_complete', { id: OWN, result: 'Shipped' })]
      const answers: Array<() => Promise<number>> = [
        async () => { throw notYet() }, async () => { throw new Error('EBUSY: the ships store did not answer') },
        async () => { throw notYet() }, async () => { throw notYet() },
      ]
      for (const [i, answer] of answers.entries()) {
        catchUpShips.mockImplementation(answer)
        const round = await replayV2(left)
        expect(round.acked, `drain ${i + 1}`).toEqual([])
        // A record stopped on a plain failure is left as any other.
        if (i === 1) expect(round.result.waitsOnCloses).toBeUndefined()
        left = round.left
        clock.next()
      }
      // The third wait is past the two free ones: it takes a try (before: the plain failure reset the count).
      expect(logs.info().filter((m) => /not here yet/.test(m)).length).toBe(2)
      expect(logs.info().filter((m) => /waits apart/.test(m)).length).toBe(1)
    } finally { clock.restore(); logs.restore() }
  })

  it('a read that failed for itself between two waits still takes its try, and the free waits are not counted against it', async () => {
    _setHandoverBackoffForTesting([60_000, 60_000])
    executeOp.mockResolvedValue({ ok: true, result: {} })
    const clock = skipWaits()
    try {
      let left = [heldClose(49, 'task_complete', { id: OWN, result: 'Shipped' })]
      const answers: Array<() => Promise<number>> = [
        async () => { throw notYet() }, async () => { throw new ShipsUnknown('its transcript was not found') },
        async () => { throw notYet() }, async () => { throw new ShipsUnknown('its transcript was not found') }, async () => 0,
      ]
      for (const [i, answer] of answers.entries()) {
        catchUpShips.mockImplementation(answer)
        const round = await replayV2(left)
        // Two tries taken by the fourth drain, of two: the fifth still runs, and its read answers.
        expect(round.acked, `drain ${i + 1}`).toEqual(i === 4 ? [49] : [])
        left = round.left
        clock.next()
      }
      expect(executeOp.mock.calls.map(([name]) => name)).toEqual(['task_complete'])
    } finally { clock.restore() }
  })

  // Round 3 review, R3-1: the notice skips a session this server has no record of, and the mark kept
  // the give-up out of every letter: the close was not run and nobody heard of it.
  it('ships that could not be read for a session this server does not know: past its tries the entry carries no mark, so the user\'s letter lists it', async () => {
    catchUpShips.mockRejectedValue(new ShipsUnknown('the Walnut server has no record of session'))
    sessionKnown.value = false
    _setHandoverBackoffForTesting([])
    const logs = spyLogs()
    try {
      // Its own seq: the drain's log is one file for the whole test file.
      const last = await replayV2([heldClose(19, 'task_complete', { id: OWN, result: 'Shipped' })])
      expect(last.acked).toEqual([19])
      expect(executeOp).not.toHaveBeenCalled()
      const entry = loggedEntries().find((e) => e.seq === 19)!
      expect([entry.kind, entry.why]).toEqual(['given-up', undefined])
      const { conflictNeedsUser } = await import('../../src/core/offline-merge/letter-rules.js')
      expect(conflictNeedsUser(entry)).toBe(true)
      expect(logs.errors()).toEqual([])
      expect(logs.warns().filter((m) => /given up/.test(m))).toEqual(['offline handover: a session\'s record that waited apart was given up; its session is not known here, the user\'s letter lists it'])
    } finally { logs.restore(); sessionKnown.value = true }
  })

  it('a held close given up because an earlier record of its task was given up: its session is told, with the reason', async () => {
    _setHandoverBackoffForTesting([])
    // The earlier record of the task fails in a way the drain tries again: with no tries left, given up.
    executeOp.mockResolvedValue({ ok: false, message: 'connect ECONNREFUSED 127.0.0.1:3456', unreachable: true })
    const { result, acks } = await replay([heldMemory(10), heldClose(11, 'task_complete', { id: OWN, result: 'Shipped' })])
    expect(result).toMatchObject({ replayed: 0, failed: 2 })
    expect(acks).toEqual([11])
    expect(executeOp.mock.calls.map(([name]) => name)).toEqual(['agent_memory_write'])
    await vi.waitFor(() => expect(toldText()).toContain('task_complete'), { timeout: 5_000, interval: 20 })
    expect(toldText()).toContain('an earlier change to this task could not be applied, so this later one was not applied either')
  })
})
