/**
 * What he closed while no leader answered stays closed when the leader first hears the session: the
 * end of the turn he closed it in, its report, a wait's clock (core/task-field-times.ts phaseAskedAt,
 * offline-merge/apply-fields.ts phaseOver). A session is attached when its host links and the
 * companion's journal drains when its bridge does or on its 60 s sweep, so either may come first.
 *
 * 2026-12-25: heard first, a turn's end stamped the phase with the time it was heard, a close he had
 * made 45 minutes before lost to it as the older write, and the task he had closed was his to read.
 * What would reopen a complete task online still does: his later message, his later pick. His own park
 * (WAITING), which the end of a turn leaves alone online too, is kept by the same rule.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-drain-close-over-turn-end'))

import { addTask, getTask, updateTask, updateTaskRaw } from '../../../src/core/task-manager.js'
import { applySessionPhase } from '../../../src/core/phase.js'
import { createSessionRecord, updateSessionRecord } from '../../../src/core/session-tracker.js'
import { closeStands } from '../../../src/core/sessions/person-delivery.js'
import { phaseAskedAt } from '../../../src/core/task-field-times.js'
import { closeDb, getDb } from '../../../src/core/task-db.js'
import { runOfflineHandover, _resetOfflineHandoverForTesting, _setHandoverBackoffForTesting } from '../../../src/core/offline-handover.js'

const MIN = 60_000
/** Replayed: made that many minutes ago. The rest reach the leader as they happen, wherever the order puts them. */
const AWAY = { wrote: 60, hisClose: 45, hisPark: 45, agentClose: 40, wroteAgain: 30 } as const
type Away = keyof typeof AWAY
type Event = Away | 'turnEnd' | 'report' | 'clock' | 'said' | 'asked' | 'pick' | 'late50' | 'late30'

const MIXES: Event[][] = [
  ['hisClose', 'turnEnd'], ['agentClose', 'turnEnd'], ['wrote', 'hisClose', 'turnEnd'], ['wrote', 'agentClose', 'turnEnd'],
  ['hisClose', 'wroteAgain', 'turnEnd'], ['hisClose', 'turnEnd', 'report'], ['hisClose', 'turnEnd', 'clock'],
  ['hisClose', 'said'], ['hisClose', 'turnEnd', 'said'], ['agentClose', 'said'], ['hisClose', 'turnEnd', 'pick'],
  ['hisClose', 'asked'], ['hisClose', 'turnEnd', 'asked'],
  // A message that waited for the leader, delivered by it only now: sent 50 or 30 minutes ago.
  ['late50', 'hisClose'], ['late50', 'hisClose', 'turnEnd'], ['hisClose', 'late30'], ['hisClose', 'late30', 'turnEnd'],
  // Nobody who closed it before the message was delivered had read it: only his own close holds it off.
  ['late50', 'agentClose'], ['late50', 'agentClose', 'turnEnd'], ['late50', 'agentClose', 'hisClose'],
  // An older message delivered later never makes a newer ask older.
  ['pick', 'late50', 'hisClose'], ['asked', 'late50', 'hisClose'],
  // His own park.
  ['hisPark', 'turnEnd'], ['wrote', 'hisPark', 'turnEnd'], ['hisPark', 'wroteAgain', 'turnEnd'], ['hisPark', 'said'],
  ['hisPark', 'turnEnd', 'said'], ['hisPark', 'turnEnd', 'asked'], ['hisPark', 'turnEnd', 'agentClose'],
  ['late50', 'hisPark'], ['late50', 'hisPark', 'turnEnd'], ['hisPark', 'late30'], ['hisPark', 'late30', 'turnEnd'],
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

const LATER = new Date(Date.now() + 1440 * MIN).toISOString()
const parkRecord = (t: { id: string; hex: string }, at: number, base = 'IN_PROGRESS') => ({ seq: ++seq, at, v: 2, kind: 'task-fields', op: 'task_update', opId: `op-${t.hex}-park`, rev: 1, taskId: t.id, person: true, fields: { phase: { base, value: 'WAITING' }, wait_until: { base: null, value: LATER } } })

async function run(mix: Event[], o: { program: boolean; stopped: boolean }) {
  const t = await start(o)
  const now = Date.now()
  for (const e of mix) {
    if (e === 'turnEnd') await applySessionPhase(t.id, 'session:result', 'test', { sessionId: t.sid })
    else if (e === 'report') await updateTaskRaw(t.id, { phase: 'IN_PROGRESS' }, { source: 'status-report', leaveHeld: true })
    else if (e === 'clock') await updateTaskRaw(t.id, { phase: 'NEED_ACTION' }, { source: 'wait-until', leaveHeld: true })
    else if (e === 'pick') await updateTask(t.id, { phase: 'TODO' }, { source: 'api', byPerson: true })
    else if (e === 'said' || e === 'asked' || e === 'late50' || e === 'late30') {
      // As the send does (claude-code-session.ts syncPhaseAfterSend): his, another task's, or his that waited.
      const sentAt = e === 'late50' ? now - 50 * MIN : e === 'late30' ? now - 30 * MIN : undefined
      await applySessionPhase(t.id, 'session:input', 'test', { sessionId: t.sid, sendSource: e === 'asked' ? 'peer' : 'mobile', reopenTerminal: true, ...(sentAt !== undefined ? { sentAt } : {}) })
    } else {
      const at = now - AWAY[e] * MIN
      await drainOne(e === 'wrote' || e === 'wroteAgain' ? message(t, e, at, o.stopped)
        : e === 'hisPark' ? parkRecord(t, at)
        : { seq: ++seq, at, v: 2, kind: 'task-fields', op: 'task_update', opId: `op-${t.hex}-${e}`, rev: 1, taskId: t.id, ...(e === 'hisClose' ? { person: true } : { actor: { kind: 'session', sid: t.sid } }), fields: { phase: { base: 'IN_PROGRESS', value: 'COMPLETE' } } })
    }
  }
  return getTask(t.id)
}

/** His park stands unless he or another task asked for the task after it, or it was closed since. */
const parked = (mix: Event[]) => mix.includes('hisPark') && !mix.some((e) => ['said', 'asked', 'pick', 'late30', 'wroteAgain', 'agentClose'].includes(e))

function expected(mix: Event[], program: boolean): boolean {
  if (mix.includes('hisPark')) return mix.includes('agentClose')
  if (mix.some((e) => e === 'said' || e === 'asked' || e === 'pick' || e === 'late30')) return false
  if (mix.includes('late50')) return mix.includes('hisClose')
  const last = mix.includes('wroteAgain') ? -AWAY.wroteAgain : mix.includes('wrote') ? -AWAY.wrote : -Infinity
  return (mix.includes('hisClose') && -AWAY.hisClose > last)
    || (mix.includes('agentClose') && -AWAY.agentClose > last && !(program && mix.includes('wrote')))
}

beforeEach(() => { _resetOfflineHandoverForTesting() })
afterAll(() => { _setHandoverBackoffForTesting(null); closeDb() })

describe('a message that waited for the leader', () => {
  const late = (t: { id: string; sid: string }, min: number) => applySessionPhase(t.id, 'session:input', 'test', { sessionId: t.sid, sendSource: 'mobile', reopenTerminal: true, sentAt: Date.now() - min * MIN })

  it('delivered beside an older one a host replays: both are kept, so a session\'s earlier close does not stand', async () => {
    for (let i = 0; i < 5; i++) {
      const t = await start({ program: true, stopped: false })
      const at = Date.now()
      await Promise.all([drainOne(message(t, 'wrote', at - 60 * MIN, false)), late(t, 50)])
      const after = Date.now()
      const { person_wrote } = await getTask(t.id)
      expect(Date.parse(person_wrote!.at), `round ${i}`).toBeGreaterThanOrEqual(at - 50 * MIN)
      expect(Date.parse(person_wrote!.at) + 50 * MIN, `round ${i}`).toBeLessThanOrEqual(after)
      expect(Date.parse(person_wrote!.took!), `round ${i}`).toBeGreaterThanOrEqual(at)
      expect(closeStands(await getTask(t.id), at - AWAY.agentClose * MIN, false), `round ${i}`).toBe(false)
    }
  })

  it('never reopens a lead that handed its project over since', async () => {
    const t = await start({ program: false, stopped: true })
    const vp = (await addTask({ title: 'Orchard lead', project: 'Orchard' } as never)).task.id
    const close = (id: string) => updateTaskRaw(id, { phase: 'COMPLETE' }, { fieldTimes: { at: new Date(Date.now() - 40 * MIN).toISOString() } })
    await updateTaskRaw(t.id, { org_role: 'lead' } as never)
    await close(t.id)
    await updateTaskRaw(vp, { org_role: 'lead', org_leads: ['Garden'] } as never)
    await late(t, 50)
    expect((await getTask(t.id)).phase).toBe('COMPLETE')
    // One that still leads its project is anybody's task: it reopens.
    await updateTaskRaw(vp, { org_leads: [] } as never)
    await late(t, 50)
    expect((await getTask(t.id)).phase).toBe('IN_PROGRESS')
  })
})

describe('his own park against what the leader heard since', () => {
  const at = () => Date.now() - AWAY.hisPark * MIN

  it('an older wait\'s clock that ran out leaves it, with its own clock', async () => {
    const t = await start({ program: false, stopped: true })
    await updateTaskRaw(t.id, { phase: 'WAITING', wait_until: new Date(Date.now() - 10 * MIN).toISOString() }, { fieldTimes: { at: new Date(Date.now() - 90 * MIN).toISOString() } })
    await updateTaskRaw(t.id, { phase: 'NEED_ACTION' }, { source: 'wait-until', leaveHeld: true })
    await drainOne(parkRecord(t, at(), 'WAITING'))
    expect(await getTask(t.id)).toMatchObject({ phase: 'WAITING', wait_until: LATER })
  })

  it('what the task asked him since is not hidden: a prompt that waits, its report\'s ask', async () => {
    for (const what of ['prompt', 'report'] as const) for (const min of [20, 50]) {
      const t = await start({ program: false, stopped: false })
      const when = new Date(Date.now() - min * MIN).toISOString()
      await applySessionPhase(t.id, 'session:awaiting-human', 'test', { sessionId: t.sid })
      if (what === 'prompt') await updateSessionRecord(t.sid, { pendingPermission: { requestId: `rq-${t.hex}`, toolName: 'Bash', receivedAt: when } } as never)
      else await updateTaskRaw(t.id, { status_report: { state: 'needs', ask: 'Which hedge first?', turn_ended_at: when } } as never)
      await drainOne(parkRecord(t, at(), 'NEED_ACTION'))
      // Asked before he parked it: he knew, and parked it all the same.
      expect((await getTask(t.id)).phase, `${what}, ${min} minutes ago`).toBe(min < AWAY.hisPark ? 'NEED_ACTION' : 'WAITING')
    }
  })
})

describe('the phase he picked on the phone while it already was that', () => {
  it('counts as asked for then, so a session\'s earlier close does not end it', async () => {
    const t = await start({ program: false, stopped: false })
    const at = Date.now() - 30 * MIN
    await drainOne({ seq: ++seq, at, v: 2, kind: 'task-fields', op: 'task_update', opId: `op-${t.hex}-again`, rev: 1, taskId: t.id, person: true, fields: { phase: { base: 'NEED_ACTION', value: 'IN_PROGRESS' } } })
    expect(phaseAskedAt(await getTask(t.id))).toBeGreaterThanOrEqual(at)
    const after = Date.now()
    expect(phaseAskedAt(await getTask(t.id)) + 30 * MIN).toBeLessThanOrEqual(after)
    expect(closeStands(await getTask(t.id), Date.now() - AWAY.agentClose * MIN, false)).toBe(false)
  })
})

describe('a close made while no leader answered, and what the leader heard of the session meanwhile', () => {
  for (const program of [true, false]) for (const stopped of [true, false]) {
    const what = `${program ? 'a plugin\'s program run' : 'a regular task'}, its session ${stopped ? 'stopped' : 'live'}`
    it(`${what}: every order ends the same`, async () => {
      for (const mix of MIXES) for (const order of orders(mix)) {
        const t = await run(order, { program, stopped })
        const says = `${what}: ${order.join(', then ')}`
        expect(t.phase === 'COMPLETE', `${says}: ${t.phase}`).toBe(expected(mix, program))
        expect(t.phase === 'WAITING', `${says}: ${t.phase}`).toBe(parked(mix))
        if (t.phase === 'WAITING') expect(t.wait_until, says).toBe(LATER)
        expect(!!t.person_parked_at, says).toBe(t.phase === 'WAITING')
        if (t.phase === 'COMPLETE') expect(t.completed_by_person ?? false, says).toBe(mix.includes('hisClose'))
      }
    }, 120_000)
  }
})

describe('a store error while his message is made its task\'s input', () => {
  /** Every write of the row fails while `break` is in place, as a full disk makes it. */
  const breakRow = (id: string) => getDb()!.exec(`CREATE TRIGGER t_break BEFORE UPDATE ON tasks WHEN NEW.id = '${id}' BEGIN SELECT RAISE(ABORT, 'disk full'); END`)
  const mend = () => getDb()!.exec('DROP TRIGGER IF EXISTS t_break')

  /** A host that keeps the record until it is acked. */
  const keeping = (record: Record<string, unknown>) => {
    let taken = false
    const drain = () => runOfflineHandover({ hostKey: 'devbox', journalV2: true, send: (async (cmd: string) => {
      if (cmd === 'offline.ack') { taken = true; return { ok: true } }
      return cmd === 'offline.drain' ? { ok: true, records: taken ? [] : [record], remaining: 0, now: Date.now() } : { ok: true }
    }) as never } as never)
    return { drain, acked: () => taken }
  }

  it('the record is not taken, and its retry makes the run his', async () => {
    _setHandoverBackoffForTesting([100, 100, 100])
    for (const stopped of [true, false]) {
      const t = await start({ program: true, stopped })
      const record = message(t, 'wrote', Date.now() - 60 * MIN, stopped)
      const { drain, acked } = keeping(record)
      breakRow(t.id)
      try { await drain() } finally { mend() }
      expect(acked(), 'taken with the store broken').toBe(false)
      expect((await getTask(t.id)).tags).toEqual(['walnut:plugin-run'])
      await vi.waitFor(async () => { await drain(); expect(acked(), 'taken once it works').toBe(true) }, { timeout: 20_000, interval: 50 })
      const now = await getTask(t.id)
      expect(now.phase, `stopped ${stopped}`).toBe(stopped ? 'NEED_ACTION' : 'IN_PROGRESS')
      expect(now.tags ?? []).toEqual([])
    }
  }, 60_000)

  it('its unread mark lost to the error comes with the retry', async () => {
    _setHandoverBackoffForTesting([100, 100, 100])
    const t = await start({ program: true, stopped: false })
    // The program's own hand-back, filed read, before the leader hears of his message.
    await applySessionPhase(t.id, 'session:result', 'test', { sessionId: t.sid })
    expect(await getTask(t.id)).toMatchObject({ phase: 'NEED_ACTION', unread: false })
    const { drain, acked } = keeping(message(t, 'wrote', Date.now() - 60 * MIN, false))
    getDb()!.exec(`CREATE TRIGGER t_break BEFORE UPDATE ON tasks WHEN NEW.id = '${t.id}' AND json_extract(NEW.payload, '$.unread') = 1 BEGIN SELECT RAISE(ABORT, 'disk full'); END`)
    try { await drain() } finally { mend() }
    expect(acked()).toBe(false)
    await vi.waitFor(async () => { await drain(); expect(acked()).toBe(true) }, { timeout: 20_000, interval: 50 })
    expect(await getTask(t.id)).toMatchObject({ phase: 'NEED_ACTION', unread: true })
    expect((await getTask(t.id)).tags ?? []).toEqual([])
    // He read it since: the same message taken once more (a drain run again) is nothing new.
    await updateTaskRaw(t.id, { unread: false })
    await drainOne(message(t, 'wrote', Date.now() - 60 * MIN, false))
    expect((await getTask(t.id)).unread ?? false).toBe(false)
  }, 60_000)

  it('Walnut\'s own upkeep turn holds nothing of an earlier message back', async () => {
    const t = await start({ program: false, stopped: true })
    const ago = (min: number) => ({ fieldTimes: { at: new Date(Date.now() - min * MIN).toISOString() } })
    await updateTaskRaw(t.id, { phase: 'COMPLETE' }, ago(90))
    const { beginQuietTurn, resetQuietTurnsForTest } = await import('../../../src/core/sessions/quiet-turn.js')
    beginQuietTurn(t.sid, 'idle-compact', 'test')
    try { await drainOne(message(t, 'wrote', Date.now() - 60 * MIN, true)) } finally { resetQuietTurnsForTest() }
    expect(await getTask(t.id)).toMatchObject({ phase: 'NEED_ACTION', unread: true })
  })

  it('a step a rule skips is no error: his message to the main agent is taken at once', async () => {
    const t = await start({ program: false, stopped: true })
    await updateTaskRaw(t.id, { org_role: 'main', phase: 'NEED_ACTION' } as never, { byPerson: true, fieldTimes: { at: new Date(Date.now() - 90 * MIN).toISOString() } })
    const { drain, acked } = keeping(message(t, 'wrote', Date.now() - 60 * MIN, true))
    await drain()
    expect(acked()).toBe(true)
    expect((await getTask(t.id)).phase).toBe('IN_PROGRESS')
  })
})
