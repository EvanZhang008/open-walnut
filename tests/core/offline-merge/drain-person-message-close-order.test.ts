/**
 * What the person wrote and who closed the task while no leader answered end the same in every drain
 * order (core/sessions/person-delivery.ts personMessageDelivered and closeStands). The host's journal
 * and the companion's drain apart, so no order is promised.
 *
 * 2026-12-24: each fix for one order broke another (his own close reopened; then his message after it
 * lost). So every order of every mix is run, against the rule said once here:
 *   - his close stands when he wrote nothing after it;
 *   - another writer's close stands the same way, but never on a plugin's program run he wrote to;
 *   - else the task is open, and handed back unread when its session reads ended.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-drain-message-close-order'))

import { addTask, completeTask, getTask, updateTaskRaw } from '../../../src/core/task-manager.js'
import { createSessionRecord, updateSessionRecord } from '../../../src/core/session-tracker.js'
import { closeDb } from '../../../src/core/task-db.js'
import { runOfflineHandover, _resetOfflineHandoverForTesting } from '../../../src/core/offline-handover.js'

const MIN = 60_000
/** When each happened, minutes ago. */
const EVENTS = { wrote: 60, hisClose: 45, wroteAgain: 30, otherClose: 40, lateClose: 15 } as const
type Event = keyof typeof EVENTS

const MIXES: Event[][] = [
  ['wrote', 'hisClose'], ['wrote', 'otherClose'], ['hisClose', 'wroteAgain'], ['otherClose', 'wroteAgain'],
  ['wrote', 'hisClose', 'otherClose'], ['hisClose', 'wroteAgain', 'lateClose'], ['wrote', 'hisClose', 'wroteAgain'],
  ['wrote', 'otherClose', 'wroteAgain'], ['wrote', 'hisClose', 'wroteAgain', 'lateClose'],
]

function orders<T>(xs: T[]): T[][] {
  return xs.length < 2 ? [xs] : xs.flatMap((x, i) => orders([...xs.slice(0, i), ...xs.slice(i + 1)]).map((rest) => [x, ...rest]))
}

let n = 0
let seq = 0
async function drainOne(record: Record<string, unknown>) {
  let sent = false
  return runOfflineHandover({ hostKey: 'devbox', journalV2: true, send: (async (cmd: string) => {
    if (cmd !== 'offline.drain' || sent) return { ok: true, records: [], remaining: 0 }
    sent = true
    return { ok: true, records: [record], now: Date.now() }
  }) as never } as never)
}

async function run(mix: Event[], o: { program: boolean; stopped: boolean; swept: boolean }) {
  n++
  const hex = n.toString(16).padStart(12, '0')
  const sid = `0ff1ce00-0001-400a-800a-${hex}`
  const now = Date.now()
  const id = (await addTask({ title: `Order ${n}`, project: 'Garden' } as never)).task.id
  await updateTaskRaw(id, { phase: 'IN_PROGRESS', ...(o.program ? { tags: ['walnut:plugin-run'] } : {}) }, { pluginRunMarker: true, byPerson: true, fieldTimes: { at: new Date(now - 120 * MIN).toISOString() } })
  await updateTaskRaw(id, { phase_changed_at: new Date(now - 120 * MIN).toISOString() } as never)
  await createSessionRecord(sid, id, 'Garden', '/work', { host: 'devbox', title: `Order ${n}` })
  if (o.stopped) await updateSessionRecord(sid, { process_status: 'stopped' })
  // The idle sweep of the leader itself, before anything drained.
  if (o.swept) await completeTask(id, { source: 'program-run-idle' })
  for (const e of mix) {
    const at = now - EVENTS[e] * MIN
    const base = { seq: ++seq, at }
    if (e === 'wrote' || e === 'wroteAgain') {
      await drainOne(o.stopped
        ? { ...base, kind: 'resume', sid, taskId: id, messageId: `qm-${hex}-${e}`, person: true }
        : { ...base, kind: 'delivery', fromSessionId: '', toSessionId: sid, messageId: `qm-${hex}-${e}`, person: true })
    } else {
      await drainOne({ ...base, v: 2, kind: 'task-fields', op: 'task_update', opId: `op-${hex}-${e}`, rev: 1, taskId: id, fields: { phase: { base: 'IN_PROGRESS', value: 'COMPLETE' } }, ...(e === 'hisClose' ? { person: true } : {}) })
    }
  }
  return getTask(id)
}

/** The rule above. */
function expected(mix: Event[], program: boolean): boolean {
  const times = (of: Event[]) => mix.filter((e) => of.includes(e)).map((e) => -EVENTS[e])
  const last = Math.max(...times(['wrote', 'wroteAgain']))
  return times(['hisClose']).some((t) => t > last) || (!program && times(['otherClose', 'lateClose']).some((t) => t > last))
}

beforeEach(() => { _resetOfflineHandoverForTesting() })
afterAll(() => { closeDb() })

describe('his messages and the closes of a task made while no leader answered', () => {
  for (const program of [true, false]) for (const stopped of [true, false]) for (const swept of program ? [false, true] : [false]) {
    const what = `${program ? 'a plugin\'s program run' : 'a regular task'}, its session ${stopped ? 'stopped' : 'live'}${swept ? ', swept before the drain' : ''}`
    it(`${what}: every drain order ends the same`, async () => {
      for (const mix of MIXES) {
        const closed = expected(mix, program)
        for (const order of orders(mix)) {
          const t = await run(order, { program, stopped, swept })
          const says = `${what}: ${order.map((e) => `${e} (-${EVENTS[e]}m)`).join(', then ')}`
          expect(t.phase === 'COMPLETE', `${says}: ${t.phase}`).toBe(closed)
          if (!closed && stopped) expect(t, says).toMatchObject({ phase: 'NEED_ACTION', unread: true })
          expect(t.tags ?? [], says).toEqual([])
          if (!closed) expect(t.completed_by_person ?? t.person_closed_at, says).toBeUndefined()
        }
      }
    }, 120_000)
  }

  it('a task completed before field times existed, edited since: his later message still reopens it, another write drained first or not', async () => {
    for (const otherFirst of [false, true]) {
      n++
      const hex = n.toString(16).padStart(12, '0')
      const sid = `0ff1ce00-0002-400a-800a-${hex}`
      const id = (await addTask({ title: `Order ${n}`, project: 'Garden' } as never)).task.id
      await createSessionRecord(sid, id, 'Garden', '/work', { host: 'devbox', title: `Order ${n}` })
      await updateSessionRecord(sid, { process_status: 'stopped' })
      await completeTask(id)
      const old = new Date(Date.now() - 2 * 86_400_000).toISOString()
      await updateTaskRaw(id, { completed_at: old, phase_changed_at: old, updated_at: new Date(Date.now() - 30 * MIN).toISOString(), field_at: null } as never)
      if (otherFirst) await drainOne({ v: 2, seq: ++seq, at: Date.now(), kind: 'task-fields', op: 'task_update', opId: `op-${hex}`, rev: 1, taskId: id, fields: { priority: { base: 'none', value: 'immediate' } } })
      await drainOne({ seq: ++seq, at: Date.now() - 60 * MIN, kind: 'resume', sid, taskId: id, messageId: `qm-${hex}`, person: true })
      expect(await getTask(id), `another write first: ${otherFirst}`).toMatchObject({ phase: 'NEED_ACTION', unread: true })
    }
  })

  it('a task whose phase never moved, edited since: his message hands it back unread, another write drained first or not', async () => {
    for (const otherFirst of [false, true]) {
      n++
      const hex = n.toString(16).padStart(12, '0')
      const sid = `0ff1ce00-0003-400a-800a-${hex}`
      const id = (await addTask({ title: `Order ${n}`, project: 'Garden' } as never)).task.id
      await createSessionRecord(sid, id, 'Garden', '/work', { host: 'devbox', title: `Order ${n}` })
      await updateSessionRecord(sid, { process_status: 'stopped' })
      await updateTaskRaw(id, { created_at: new Date(Date.now() - 120 * MIN).toISOString(), updated_at: new Date(Date.now() - 30 * MIN).toISOString(), phase_changed_at: null, field_at: null } as never)
      expect((await getTask(id)).phase).toBe('TODO')
      if (otherFirst) await drainOne({ v: 2, seq: ++seq, at: Date.now(), kind: 'task-fields', op: 'task_update', opId: `op-${hex}`, rev: 1, taskId: id, fields: { priority: { base: 'none', value: 'immediate' } } })
      await drainOne({ seq: ++seq, at: Date.now() - 60 * MIN, kind: 'resume', sid, taskId: id, messageId: `qm-${hex}`, person: true })
      expect(await getTask(id), `another write first: ${otherFirst}`).toMatchObject({ phase: 'NEED_ACTION', unread: true })
    }
  })

  it('a session whose close of a task his later message undid hears that it stays open', async () => {
    n++
    const hex = n.toString(16).padStart(12, '0')
    const sid = `0ff1ce00-0004-400a-800a-${hex}`
    const id = (await addTask({ title: `Order ${n}`, project: 'Garden' } as never)).task.id
    await updateTaskRaw(id, { phase: 'IN_PROGRESS' }, { fieldTimes: { at: new Date(Date.now() - 120 * MIN).toISOString() } })
    await createSessionRecord(sid, id, 'Garden', '/work', { host: 'devbox', title: `Order ${n}` })
    await drainOne({ seq: ++seq, at: Date.now() - 30 * MIN, kind: 'delivery', fromSessionId: '', toSessionId: sid, messageId: `qm-${hex}`, person: true })
    const close = { v: 2, seq: ++seq, at: Date.now() - 60 * MIN, kind: 'task-fields', op: 'task_complete', opId: `op-${hex}`, rev: 1, taskId: id, actor: { kind: 'session', sid }, fields: { phase: { base: 'IN_PROGRESS', value: 'COMPLETE' } } }
    const { applyV2 } = await import('../../../src/core/offline-merge/apply-v2.js')
    const ctx = { hostKey: 'devbox', at: close.at, offset: 0, conflicts: { addDurable: () => {}, retract: () => {} }, remap: new Map(), result: { replayed: 0, skipped: 0 } }
    await expect(applyV2(ctx as never, close as never)).rejects.toThrow(/The user wrote to this task while the Walnut server was away/)
    await drainOne(close)
    expect((await getTask(id)).phase).toBe('IN_PROGRESS')
  })
})
