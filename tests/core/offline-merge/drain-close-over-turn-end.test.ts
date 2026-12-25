/**
 * What he closed while no leader answered stays closed when the leader first hears the session: the
 * end of the turn he closed it in, its report, a wait's clock (core/task-field-times.ts phaseAskedAt,
 * offline-merge/apply-fields.ts closeOver). A session is attached when its host links and the
 * companion's journal drains when its bridge does or on its 60 s sweep, so either may come first.
 *
 * 2026-12-25: heard first, a turn's end stamped the phase with the time it was heard, a close he had
 * made 45 minutes before lost to it as the older write, and the task he had closed was his to read.
 * What would reopen a complete task online still does: his later message, his later pick.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-drain-close-over-turn-end'))

import { addTask, getTask, updateTask, updateTaskRaw } from '../../../src/core/task-manager.js'
import { applySessionPhase } from '../../../src/core/phase.js'
import { createSessionRecord, updateSessionRecord } from '../../../src/core/session-tracker.js'
import { closeDb, getDb } from '../../../src/core/task-db.js'
import { runOfflineHandover, _resetOfflineHandoverForTesting, _setHandoverBackoffForTesting } from '../../../src/core/offline-handover.js'

const MIN = 60_000
/** Replayed: made that many minutes ago. The rest reach the leader as they happen, wherever the order puts them. */
const AWAY = { wrote: 60, hisClose: 45, agentClose: 40, wroteAgain: 30 } as const
type Away = keyof typeof AWAY
type Event = Away | 'turnEnd' | 'report' | 'clock' | 'said' | 'pick'

const MIXES: Event[][] = [
  ['hisClose', 'turnEnd'], ['agentClose', 'turnEnd'], ['wrote', 'hisClose', 'turnEnd'], ['wrote', 'agentClose', 'turnEnd'],
  ['hisClose', 'wroteAgain', 'turnEnd'], ['hisClose', 'turnEnd', 'report'], ['hisClose', 'turnEnd', 'clock'],
  ['hisClose', 'said'], ['hisClose', 'turnEnd', 'said'], ['agentClose', 'said'], ['hisClose', 'turnEnd', 'pick'],
]

function orders<T>(xs: T[]): T[][] {
  return xs.length < 2 ? [xs] : xs.flatMap((x, i) => orders([...xs.slice(0, i), ...xs.slice(i + 1)]).map((rest) => [x, ...rest]))
}

let n = 0
let seq = 0
async function drainOne(record: Record<string, unknown>): Promise<void> {
  let sent = false
  await runOfflineHandover({ hostKey: 'devbox', journalV2: true, send: (async (cmd: string) => {
    if (cmd !== 'offline.drain' || sent) return { ok: true, records: [], remaining: 0 }
    sent = true
    return { ok: true, records: [record], now: Date.now() }
  }) as never } as never)
}

async function start(o: { program: boolean; stopped: boolean }) {
  n++
  const hex = n.toString(16).padStart(12, '0')
  const sid = `0ff1ce00-0005-400a-800a-${hex}`
  const before = new Date(Date.now() - 120 * MIN).toISOString()
  const id = (await addTask({ title: `Order ${n}`, project: 'Garden' } as never)).task.id
  await updateTaskRaw(id, { phase: 'IN_PROGRESS', ...(o.program ? { tags: ['walnut:plugin-run'] } : {}) }, { pluginRunMarker: true, byPerson: true, fieldTimes: { at: before } } as never)
  await updateTaskRaw(id, { phase_changed_at: before } as never)
  await createSessionRecord(sid, id, 'Garden', '/work', { host: 'devbox', title: `Order ${n}` })
  if (o.stopped) await updateSessionRecord(sid, { process_status: 'stopped' })
  return { id, sid, hex }
}

const message = (t: { id: string; sid: string; hex: string }, e: string, at: number, stopped: boolean) => (stopped
  ? { seq: ++seq, at, kind: 'resume', sid: t.sid, taskId: t.id, messageId: `qm-${t.hex}-${e}`, person: true }
  : { seq: ++seq, at, kind: 'delivery', fromSessionId: '', toSessionId: t.sid, messageId: `qm-${t.hex}-${e}`, person: true })

async function run(mix: Event[], o: { program: boolean; stopped: boolean }) {
  const t = await start(o)
  const now = Date.now()
  for (const e of mix) {
    if (e === 'turnEnd') await applySessionPhase(t.id, 'session:result', 'test', { sessionId: t.sid })
    else if (e === 'report') await updateTaskRaw(t.id, { phase: 'IN_PROGRESS' }, { source: 'status-report', leaveHeld: true })
    else if (e === 'clock') await updateTaskRaw(t.id, { phase: 'NEED_ACTION' }, { source: 'wait-until', leaveHeld: true })
    else if (e === 'pick') await updateTask(t.id, { phase: 'TODO' }, { source: 'api', byPerson: true })
    else if (e === 'said') {
      // As the send does (claude-code-session.ts handleSend).
      await applySessionPhase(t.id, 'session:input', 'test', { sessionId: t.sid, sendSource: 'mobile', reopenTerminal: true })
      await updateSessionRecord(t.sid, { humanInputAt: new Date().toISOString() })
    } else {
      const at = now - AWAY[e] * MIN
      await drainOne(e === 'wrote' || e === 'wroteAgain' ? message(t, e, at, o.stopped)
        : { seq: ++seq, at, v: 2, kind: 'task-fields', op: 'task_update', opId: `op-${t.hex}-${e}`, rev: 1, taskId: t.id, ...(e === 'hisClose' ? { person: true } : { actor: { kind: 'session', sid: t.sid } }), fields: { phase: { base: 'IN_PROGRESS', value: 'COMPLETE' } } })
    }
  }
  return getTask(t.id)
}

function expected(mix: Event[], program: boolean): boolean {
  if (mix.includes('said') || mix.includes('pick')) return false
  const last = mix.includes('wroteAgain') ? -AWAY.wroteAgain : mix.includes('wrote') ? -AWAY.wrote : -Infinity
  return (mix.includes('hisClose') && -AWAY.hisClose > last)
    || (mix.includes('agentClose') && -AWAY.agentClose > last && !(program && mix.includes('wrote')))
}

beforeEach(() => { _resetOfflineHandoverForTesting() })
afterAll(() => { _setHandoverBackoffForTesting(null); closeDb() })

describe('a close made while no leader answered, and what the leader heard of the session meanwhile', () => {
  for (const program of [true, false]) for (const stopped of [true, false]) {
    const what = `${program ? 'a plugin\'s program run' : 'a regular task'}, its session ${stopped ? 'stopped' : 'live'}`
    it(`${what}: every order ends the same`, async () => {
      for (const mix of MIXES) for (const order of orders(mix)) {
        const t = await run(order, { program, stopped })
        const says = `${what}: ${order.join(', then ')}`
        expect(t.phase === 'COMPLETE', `${says}: ${t.phase}`).toBe(expected(mix, program))
        if (t.phase === 'COMPLETE') expect(t.completed_by_person ?? false, says).toBe(mix.includes('hisClose'))
      }
    }, 120_000)
  }
})

describe('a store error while his message is made its task\'s input', () => {
  /** Every write of the row fails while `break` is in place, as a full disk makes it. */
  const breakRow = (id: string) => getDb()!.exec(`CREATE TRIGGER t_break BEFORE UPDATE ON tasks WHEN NEW.id = '${id}' BEGIN SELECT RAISE(ABORT, 'disk full'); END`)
  const mend = () => getDb()!.exec('DROP TRIGGER IF EXISTS t_break')

  it('the record is not taken, and its retry makes the run his', async () => {
    _setHandoverBackoffForTesting([100, 100, 100])
    for (const stopped of [true, false]) {
      const t = await start({ program: true, stopped })
      const record = message(t, 'wrote', Date.now() - 60 * MIN, stopped)
      // The host keeps the record until it is acked.
      let acked = false
      const drain = () => runOfflineHandover({ hostKey: 'devbox', journalV2: true, send: (async (cmd: string) => {
        if (cmd === 'offline.ack') { acked = true; return { ok: true } }
        return cmd === 'offline.drain' ? { ok: true, records: acked ? [] : [record], remaining: 0, now: Date.now() } : { ok: true }
      }) as never } as never)
      breakRow(t.id)
      try { await drain() } finally { mend() }
      expect(acked, 'taken with the store broken').toBe(false)
      expect((await getTask(t.id)).tags).toEqual(['walnut:plugin-run'])
      await vi.waitFor(async () => { await drain(); expect(acked, 'taken once it works').toBe(true) }, { timeout: 20_000, interval: 50 })
      const now = await getTask(t.id)
      expect(now.phase, `stopped ${stopped}`).toBe(stopped ? 'NEED_ACTION' : 'IN_PROGRESS')
      expect(now.tags ?? []).toEqual([])
    }
  }, 60_000)
})
