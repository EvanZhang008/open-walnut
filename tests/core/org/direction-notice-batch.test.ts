/**
 * A leader between turns hears of direction its workers were given from outside its line in one
 * batch, never one wake each (src/core/org/direction-notice.ts). 2026-12-12, the org reflection: one
 * sender's direction to two grandchildren reached their parent as 42 notices in a day, about 18 lone
 * wakes in an hour, each turn only an agent-ack. Held as a batched quiet notice: it rides the
 * leader's next message, or goes on its own once 10 wait or the oldest waited 15 minutes; into a
 * turn the leader runs now it still goes at once (that turn may direct the worker before it ends).
 *
 * Real held-notes store, queue, bus and sweep; only the runner's view of the session is scripted.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/constants.js')>()
  return { ...actual, ...createMockConstants('walnut-direction-batch') }
})

// The leader's task is there (a session whose task is gone is never woken for a note: held-notices-sweep.ts).
vi.mock('../../../src/core/task-manager.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/core/task-manager.js')>()
  return { ...actual, getTask: async (id: string) => (id === 'lead' ? { id, phase: 'IN_PROGRESS' } : actual.getTask(id)) }
})

import { WALNUT_HOME } from '../../../src/constants.js'
import type { Task } from '../../../src/core/types.js'
import { sessionRunner } from '../../../src/providers/claude-code-session.js'
import { bus, EventNames } from '../../../src/core/event-bus.js'
import { getQueue, markProcessing, removeProcessed, resetCache } from '../../../src/core/session-message-queue.js'
import { createSessionRecord, updateSessionRecord, _resetSessionTrackerForTesting } from '../../../src/core/session-tracker.js'
import { resetQuietTurnsForTest } from '../../../src/core/sessions/quiet-turn.js'
import { _resetOrgEnabledForTesting } from '../../../src/core/org/org-enabled.js'
import { stopColdHold, sweepColdHolds } from '../../../src/core/sessions/cold-hold.js'
import { _clearHeldNotices } from '../../../src/core/sessions/held-notices.js'
import { _resetHeldStoreForTesting, held } from '../../../src/core/sessions/held-notices-store.js'
import { _resetQuietDelivery, startHeldNotices, stopHeldNotices } from '../../../src/core/sessions/held-notices-sweep.js'
import { DIRECTION_BATCH, DIRECTION_HELD_KEY, noticeDirection } from '../../../src/core/org/direction-notice.js'

const LEADER = 'bbbbbbbb-1111-4222-8333-555555555555'
const MIN = 60_000

const task = (id: string, extra: Partial<Task> = {}): Task =>
  ({ id, title: `${id} title`, project: 'Garden', phase: 'IN_PROGRESS', created_at: '2026-12-12T00:00:00Z', ...extra }) as Task
// The sender leads its own subtask in another project; the leader is the workers' parent.
const ops = task('ops', { title: 'Beds lead', project: 'Ops' })
const opsKid = task('ops-kid', { project: 'Ops', parent_task_id: 'ops' })
const lead = task('lead', { title: 'Garden lead' })
const w1 = task('w1', { title: 'Raised beds', parent_task_id: 'lead' })
const w2 = task('w2', { title: 'Compost', parent_task_id: 'lead' })
const TASKS = [ops, opsKid, lead, w1, w2]

const direct = (i: number, at: number, to: Task = i % 2 ? w1 : w2) =>
  noticeDirection(TASKS, { fromTaskId: 'ops', to, title: `Move bed ${i}`, words: `Move bed ${i} to the north side.`, messageId: `qm-ops-${i}`, atMs: at })

let sends: string[] = []
const alive = new Set<string>()
const turn = new Set<string>()
const backgroundOnly = new Set<string>()
const partsHeld = () => (held.get(LEADER)?.get(DIRECTION_HELD_KEY)?.parts ?? []) as Array<{ text: string; mid: string }>

beforeEach(async () => {
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  resetCache()
  _clearHeldNotices()
  _resetQuietDelivery()
  _resetSessionTrackerForTesting()
  resetQuietTurnsForTest()
  _resetOrgEnabledForTesting(true)
  alive.clear(); turn.clear(); backgroundOnly.clear()
  sends = []
  vi.spyOn(sessionRunner, 'isTurnRunning').mockImplementation((sid: string) => turn.has(sid))
  vi.spyOn(sessionRunner, 'onlyBackgroundRuns').mockImplementation((sid: string) => backgroundOnly.has(sid))
  vi.spyOn(sessionRunner, 'holdsLiveSession').mockImplementation((sid: string) => alive.has(sid))
  await createSessionRecord(LEADER, 'lead', 'Garden', '/tmp', { initialProcessStatus: 'idle' })
  alive.add(LEADER)
  await startHeldNotices()
  bus.subscribe('direction-batch-test', (e) => {
    if (e.name === EventNames.SESSION_SEND) sends.push((e.data as { sessionId: string }).sessionId)
  }, { global: true, interest: [EventNames.SESSION_SEND] })
})

afterEach(async () => {
  stopColdHold()
  resetQuietTurnsForTest()
  _resetOrgEnabledForTesting()
  bus.unsubscribe('direction-batch-test')
  vi.restoreAllMocks()
  await stopHeldNotices()
  await _resetHeldStoreForTesting()
  resetCache()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('a leader between turns', () => {
  it('is woken by none of them: one held notice, each direction once, sent at 15 minutes in one quiet message', async () => {
    const t0 = Date.now() - 2 * MIN
    for (let i = 1; i <= 4; i++) expect(await direct(i, t0 + i * 1000)).toBe('lead')
    // The same delivery read again (a drain retried, a host journal replayed) holds nothing more.
    await direct(2, t0 + 2000)
    expect(sends).toEqual([])
    expect(await getQueue(LEADER)).toEqual([])
    expect(partsHeld()).toHaveLength(4)

    await sweepColdHolds(t0 + DIRECTION_BATCH.afterMs - 1)
    expect(sends).toEqual([])
    await sweepColdHolds(t0 + DIRECTION_BATCH.afterMs + 1000)
    expect(sends).toEqual([LEADER])
    const rows = await getQueue(LEADER)
    expect(rows).toHaveLength(1)
    for (let i = 1; i <= 4; i++) expect(rows[0].message).toContain(`"Move bed ${i}"`)
    expect(rows[0].message).toContain('answer with the agent-ack line alone')
    expect(rows[0].message).not.toContain('outcome="direction-elsewhere"')
    expect(partsHeld()).toEqual([])
  })

  it('ten waiting go at once, before their 15 minutes', async () => {
    const t0 = Date.now() - MIN
    for (let i = 1; i <= DIRECTION_BATCH.count; i++) await direct(i, t0 + i * 100)
    await sweepColdHolds(t0 + 2 * MIN)
    expect(sends).toEqual([LEADER])
    expect((await getQueue(LEADER))[0].message).toContain(`${DIRECTION_BATCH.count} times a leader outside your line`)
  })

  it('a session that reads running only for its background work is between turns: held too', async () => {
    await updateSessionRecord(LEADER, { process_status: 'running' })
    backgroundOnly.add(LEADER)
    await direct(1, Date.now())
    expect(sends).toEqual([])
    expect(partsHeld()).toHaveLength(1)
  })
})

describe('a leader whose session stopped', () => {
  it('is resumed for it now: the held-notes lap never starts a stopped session for a batch alone', async () => {
    await updateSessionRecord(LEADER, { process_status: 'stopped' })
    alive.delete(LEADER)
    await direct(1, Date.now())
    expect(partsHeld()).toEqual([])
    expect((await getQueue(LEADER))[0]?.message).toContain('outcome="direction-elsewhere"')
  })
})

describe('a leader running a turn', () => {
  it('hears now: that turn may direct the worker before it ends', async () => {
    await updateSessionRecord(LEADER, { process_status: 'running' })
    turn.add(LEADER)
    await direct(1, Date.now())
    expect(partsHeld()).toEqual([])
    const rows = await getQueue(LEADER)
    expect(rows).toHaveLength(1)
    expect(rows[0].message).toContain('outcome="direction-elsewhere"')
  })

  it('a message told in that turn and read again later (a drain retried, a host journal replayed) is neither held nor told again', async () => {
    await updateSessionRecord(LEADER, { process_status: 'running' })
    turn.add(LEADER)
    const at = Date.now()
    await direct(1, at)
    expect(await getQueue(LEADER)).toHaveLength(1)
    // Read again in the same turn: no second row.
    await direct(1, at)
    expect(await getQueue(LEADER)).toHaveLength(1)
    // The turn ended and its row went out; read again between turns: nothing held, nothing queued.
    await markProcessing(LEADER)
    await removeProcessed(LEADER)
    expect(await getQueue(LEADER)).toEqual([])
    await updateSessionRecord(LEADER, { process_status: 'idle' })
    turn.delete(LEADER)
    sends = []
    expect(await direct(1, at)).toBe('lead')
    expect(partsHeld()).toEqual([])
    await sweepColdHolds(at + DIRECTION_BATCH.afterMs + 60_000)
    expect(sends).toEqual([])
  })
})

/**
 * The class: a notice that is held by its message id between turns and told at once into a running
 * turn records the told one's fate (held-notices.ts recordToldNow), so a replay of it is known either
 * way. A new site that does both fails here until it records it.
 */
describe('every notice held by message id that is also told at once', () => {
  it('records the told one by its id', () => {
    const files: string[] = []
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name)
        if (e.isDirectory()) walk(p)
        else if (p.endsWith('.ts')) files.push(p)
      }
    }
    walk(path.resolve(__dirname, '../../../src'))
    const both = files.filter((f) => {
      const src = fs.readFileSync(f, 'utf8')
      return /\bholdFoldedNotice\b/.test(src) && /\bdeliverToSession\(/.test(src)
    }).map((f) => path.relative(path.resolve(__dirname, '../../..'), f))
    expect(both).toEqual(['src/core/org/direction-notice.ts'])
    for (const f of both) expect(fs.readFileSync(path.resolve(__dirname, '../../..', f), 'utf8')).toMatch(/recordToldNow\(/)
  })
})
