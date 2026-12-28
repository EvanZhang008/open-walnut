/**
 * What he closed while no leader answered stays closed when the leader first hears the session: the
 * end of the turn he closed it in, its report, a wait's clock (core/task-field-times.ts phaseAskedAt,
 * offline-merge/apply-fields.ts phaseOver). A session is attached when its host links and the
 * companion's journal drains when its bridge does or on its 60 s sweep, so either may come first.
 *
 * 2026-12-25: heard first, a turn's end stamped the phase with the time it was heard, a close he had
 * made 45 minutes before lost to it as the older write, and the task he had closed was his to read.
 * What would reopen a complete task online still does: his later message, his later pick, another task's
 * later message (its host's record of it counts from when it was sent). His own park
 * (WAITING), which the end of a turn leaves alone online too, is kept by the same rule.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-drain-close-over-turn-end'))

/** What a host-delivered message does beside its task's phase: the note to its leader, its thread handed on. */
const beside = vi.hoisted(() => ({ told: [] as string[], handed: [] as string[] }))
vi.mock('../../../src/core/org/team-asks.js', async (orig) => ({ ...(await orig<object>()), noteTeamAsk: async (...a: unknown[]) => { beside.told.push(String(a[4])) } }))
vi.mock('../../../src/core/org/thread-handoff-run.js', async (orig) => ({ ...(await orig<object>()), handOffOfHostDelivery: async (_p: unknown, target: string) => { beside.handed.push(target) } }))

/** What lands just before (`after`: behind) a phase edge: another journal's write, in between a message's read and its moves. */
const between = vi.hoisted(() => ({ run: null as null | ((trigger: string) => Promise<void>), after: null as null | (() => Promise<unknown>) }))
vi.mock('../../../src/core/phase.js', async (orig) => {
  // First: loaded by the real phase.ts, it would keep the real one.
  await import('../../../src/core/sessions/person-delivery.js')
  const real = await orig<typeof import('../../../src/core/phase.js')>()
  return { ...real, applySessionPhase: (async (...a: Parameters<typeof real.applySessionPhase>) => { await between.run?.(a[1]); const r = await real.applySessionPhase(...a); await between.after?.(); return r }) as typeof real.applySessionPhase }
})

import { addTask, getTask, updateTask, updateTaskRaw } from '../../../src/core/task-manager.js'
import { applySessionPhase } from '../../../src/core/phase.js'
import { createSessionRecord, updateSessionRecord } from '../../../src/core/session-tracker.js'
import { createSessionRequest } from '../../../src/core/session-requests.js'
import { admitSessionClose } from '../../../src/core/sessions/owed-to-user.js'
import { closeStands, personMessageDelivered } from '../../../src/core/sessions/person-delivery.js'
import { phaseAskedAt } from '../../../src/core/task-field-times.js'
import { closeDb, getDb } from '../../../src/core/task-db.js'
import { runOfflineHandover, _resetOfflineHandoverForTesting, _setHandoverBackoffForTesting } from '../../../src/core/offline-handover.js'

const MIN = 60_000
/** Replayed: made that many minutes ago. The rest reach the leader as they happen, wherever the order puts them. */
const AWAY = { wrote: 60, peer50: 50, hisClose: 45, hisPark: 45, otherPark: 45, otherPark60: 60, agentClose: 40, wroteAgain: 30, peer30: 30, notice30: 30 } as const
type Away = keyof typeof AWAY
type Event = Away | 'turnEnd' | 'report' | 'clock' | 'said' | 'asked' | 'pick' | 'late50' | 'late30' | 'owed'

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
  // Another task's message its host delivered while the leader was away (a `delivery` record), sent 50 or 30 minutes ago.
  ['peer50', 'hisClose'], ['peer50', 'hisClose', 'turnEnd'], ['hisClose', 'peer30'], ['hisClose', 'peer30', 'turnEnd'],
  ['peer50', 'agentClose', 'turnEnd'], ['agentClose', 'peer30', 'turnEnd'], ['peer50', 'hisClose', 'peer30'],
  ['wrote', 'hisClose', 'peer30'], ['peer50', 'hisClose', 'wroteAgain'],
  ['peer50', 'hisPark'], ['peer50', 'hisPark', 'turnEnd'], ['hisPark', 'peer30'], ['hisPark', 'peer30', 'turnEnd'], ['hisPark', 'agentClose', 'peer30'],
  // A host's notice that a request settled asks for nothing.
  ['hisClose', 'notice30'], ['hisClose', 'notice30', 'turnEnd'], ['agentClose', 'notice30'], ['hisPark', 'notice30', 'turnEnd'],
  // A close its session tried, held open for what the user still has of it (sessions/owed-to-user.ts).
  ['hisClose', 'owed'], ['hisClose', 'turnEnd', 'owed'],
  // A wait the user did not set: only what he wrote after it ends it.
  // One from before his own close or park: what he made ends it, and the later message ends that.
  ['otherPark60', 'hisPark'], ['otherPark60', 'hisPark', 'peer30'], ['otherPark60', 'hisPark', 'wroteAgain'],
  ['otherPark60', 'hisClose', 'peer30'], ['otherPark60', 'hisClose'],
  ['otherPark', 'wroteAgain'], ['otherPark', 'wroteAgain', 'turnEnd'], ['otherPark', 'peer30'], ['peer50', 'otherPark'], ['wrote', 'otherPark'],
]

function orders<T>(xs: T[]): T[][] {
  return xs.length < 2 ? [xs] : xs.flatMap((x, i) => orders([...xs.slice(0, i), ...xs.slice(i + 1)]).map((rest) => [x, ...rest]))
}

/** The dev box's own journal drains in the order it was written: the older wait there never comes after a message there. */
const drains = (order: Event[]) => !order.includes('otherPark60') || !order.slice(0, order.indexOf('otherPark60')).some((e) => e === 'peer30' || e === 'wroteAgain')

let n = 0
let seq = 0
async function drainOne(record: Record<string, unknown>, hostKey = 'devbox'): Promise<void> {
  let sent = false
  await runOfflineHandover({ hostKey, journalV2: true, send: (async (cmd: string) => {
    if (cmd !== 'offline.drain' || sent) return { ok: true, records: [], remaining: 0 }
    sent = true
    return { ok: true, records: [record] }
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

/** Another task's session, and a request the task's session had asked it. */
const PEER = '0ff1ce00-0006-400a-800a-000000000001'
const peerRecord = (t: { sid: string; hex: string }, e: string, at: number) => ({ seq: ++seq, at, kind: 'delivery', fromSessionId: PEER, toSessionId: t.sid, messageId: `qm-${t.hex}-${e}` })
async function noticeRecord(t: { sid: string; hex: string }, at: number) {
  const request = await createSessionRequest({ fromSessionId: t.sid, toSessionId: PEER, text: 'Which bed first?' })
  return { ...peerRecord(t, 'notice30', at), requestId: request.id }
}

const LATER = new Date(Date.now() + 1440 * MIN).toISOString()
const parkRecord = (t: { id: string; sid: string; hex: string }, at: number, base = 'IN_PROGRESS', his = true) => ({ seq: ++seq, at, v: 2, kind: 'task-fields', op: 'task_update', opId: `op-${t.hex}-park-${his}-${at}`, rev: 1, taskId: t.id, ...(his ? { person: true } : { actor: { kind: 'plugin-job', pluginId: 'orchard' } }), fields: { phase: { base, value: 'WAITING' }, wait_until: { base: null, value: LATER } } })

async function run(mix: Event[], o: { program: boolean; stopped: boolean }) {
  const t = await start(o)
  const now = Date.now()
  for (const e of mix) {
    if (e === 'turnEnd') await applySessionPhase(t.id, 'session:result', 'test', { sessionId: t.sid })
    else if (e === 'report') await updateTaskRaw(t.id, { phase: 'IN_PROGRESS' }, { source: 'status-report', leaveHeld: true })
    else if (e === 'clock') await updateTaskRaw(t.id, { phase: 'NEED_ACTION' }, { source: 'wait-until', leaveHeld: true })
    else if (e === 'pick') await updateTask(t.id, { phase: 'TODO' }, { source: 'api', byPerson: true })
    else if (e === 'owed') {
      // Its session tries to close it with an item of the user's still open: held (holdOpen).
      if ((await getTask(t.id)).phase !== 'COMPLETE') {
        await updateTaskRaw(t.id, { note: '## Progress\n- [TODO] You: pick the hedge\n' })
        expect((await admitSessionClose(t.id, t.sid)).ok).toBe(false)
        expect((await getTask(t.id)).phase).toBe('NEED_ACTION')
      }
    } else if (e === 'said' || e === 'asked' || e === 'late50' || e === 'late30') {
      // As the send does (claude-code-session.ts syncPhaseAfterSend): his, another task's, or his that waited.
      const sentAt = e === 'late50' ? now - 50 * MIN : e === 'late30' ? now - 30 * MIN : undefined
      await applySessionPhase(t.id, 'session:input', 'test', { sessionId: t.sid, sendSource: e === 'asked' ? 'peer' : 'mobile', reopenTerminal: true, ...(sentAt !== undefined ? { sentAt } : {}) })
    } else {
      const at = now - AWAY[e] * MIN
      await drainOne(e === 'wrote' || e === 'wroteAgain' ? message(t, e, at, o.stopped)
        : e === 'peer50' || e === 'peer30' ? peerRecord(t, e, at)
        : e === 'notice30' ? await noticeRecord(t, at)
        : e === 'hisPark' || e === 'otherPark' || e === 'otherPark60' ? parkRecord(t, at, 'IN_PROGRESS', e === 'hisPark')
        : { seq: ++seq, at, v: 2, kind: 'task-fields', op: 'task_update', opId: `op-${t.hex}-${e}`, rev: 1, taskId: t.id, ...(e === 'hisClose' ? { person: true } : { actor: { kind: 'session', sid: t.sid } }), fields: { phase: { base: 'IN_PROGRESS', value: 'COMPLETE' } } })
    }
  }
  return getTask(t.id)
}

/** His park stands unless he or another task asked for the task after it, or it was closed since; a wait he did not set yields to him only. */
const parked = (mix: Event[]) => (mix.includes('hisPark') && !mix.some((e) => ['said', 'asked', 'pick', 'late30', 'peer30', 'wroteAgain', 'agentClose'].includes(e)))
  || (mix.some((e) => e === 'otherPark' || e === 'otherPark60') && !mix.some((e) => ['hisPark', 'hisClose', 'wroteAgain'].includes(e)))

function expected(mix: Event[], program: boolean): boolean {
  if (mix.includes('hisPark') || mix.includes('otherPark')) return mix.includes('agentClose') && !mix.includes('peer30')
  if (mix.some((e) => e === 'peer30' || e === 'said' || e === 'asked' || e === 'pick' || e === 'late30')) return false
  if (mix.includes('late50')) return mix.includes('hisClose')
  const last = mix.includes('wroteAgain') ? -AWAY.wroteAgain : mix.includes('wrote') ? -AWAY.wrote : -Infinity
  return (mix.includes('hisClose') && -AWAY.hisClose > last)
    || (mix.includes('agentClose') && -AWAY.agentClose > last && !(program && mix.includes('wrote')))
}

beforeEach(() => { _resetOfflineHandoverForTesting() })
afterAll(() => { _setHandoverBackoffForTesting(null); closeDb() })

describe('two journals drained at once, as when the Mac is back', () => {
  // The dev box holds the message, another machine his close or park: neither waits for the other.
  for (const his of ['hisClose', 'hisPark'] as const) for (const sent of ['peer30', 'wroteAgain'] as const) {
    it(`${sent} beside ${his}: his edit was made before it, so the task is open again`, async () => {
      for (let i = 0; i < 24; i++) {
        const t = await start({ program: false, stopped: i % 2 === 0 })
        const now = Date.now()
        const edit = his === 'hisPark' ? parkRecord(t, now - AWAY.hisPark * MIN)
          : { seq: ++seq, at: now - AWAY.hisClose * MIN, v: 2, kind: 'task-fields', op: 'task_update', opId: `op-${t.hex}-close`, rev: 1, taskId: t.id, person: true, fields: { phase: { base: 'IN_PROGRESS', value: 'COMPLETE' } } }
        const said = sent === 'peer30' ? peerRecord(t, sent, now - 30 * MIN) : message(t, sent, now - 30 * MIN, i % 2 === 0)
        // The gap between the two moves a step each round, both ways.
        const after = async (turns: number, run: () => Promise<void>) => { for (let k = 0; k < turns; k++) await Promise.resolve(); if (turns > 6) await new Promise((r) => setImmediate(r)); await run() }
        await Promise.all([after(i % 12, () => drainOne(edit, 'laptop')), after(11 - (i % 12), () => drainOne(said))])
        expect(['IN_PROGRESS', 'NEED_ACTION'], `round ${i}: ${(await getTask(t.id)).phase}`).toContain((await getTask(t.id)).phase)
      }
    }, 60_000)
  }

  it('his edit that lands between the read of the task and the write of the message is seen', async () => {
    const { taskMessageDelivered } = await import('../../../src/core/sessions/host-delivery.js')
    for (const his of ['hisClose', 'hisPark'] as const) {
      const t = await start({ program: false, stopped: false })
      const read = await getTask(t.id)
      const ago = { byPerson: true, fieldTimes: { at: new Date(Date.now() - 45 * MIN).toISOString() } }
      await updateTaskRaw(t.id, his === 'hisClose' ? { phase: 'COMPLETE' } : { phase: 'WAITING', wait_until: LATER }, ago)
      await taskMessageDelivered({ task: read, sessionId: t.sid, source: 'offline-handover-peer', at: Date.now() - 30 * MIN, via: 'offline-handover' })
      expect((await getTask(t.id)).phase, his).toBe('IN_PROGRESS')
    }
  })
})

describe('his edit made after his message, landing while that message is made the input', () => {
  // The session is stopped, so the message moves the phase twice (at work, then handed back): his edit may land before either.
  for (const his of ['hisClose', 'hisPark'] as const) for (const before of ['session:input', 'reconciler'] as const) {
    it(`${his}, just before the ${before} edge: it stands`, async () => {
      const t = await start({ program: false, stopped: true })
      const now = Date.now()
      let landed = 0
      between.run = async (trigger) => {
        if (trigger !== before || landed++) return
        await updateTaskRaw(t.id, his === 'hisClose' ? { phase: 'COMPLETE' } : { phase: 'WAITING', wait_until: LATER }, { byPerson: true, leaveHeld: true, fieldTimes: { at: new Date(now - 45 * MIN).toISOString() } } as never)
      }
      try { await personMessageDelivered({ sessionId: t.sid, taskId: t.id, at: now - 60 * MIN, via: 'offline-handover' }) } finally { between.run = null }
      expect(landed).toBeGreaterThan(0)
      expect((await getTask(t.id)).phase).toBe(his === 'hisClose' ? 'COMPLETE' : 'WAITING')
    })
  }

  it('a task that changes under every try is not taken as done: the record waits', async () => {
    const { taskMessageDelivered } = await import('../../../src/core/sessions/host-delivery.js')
    const t = await start({ program: false, stopped: false })
    const at = Date.now() - 30 * MIN
    const set = (phase: string, min: number) => updateTaskRaw(t.id, { phase } as never, { byPerson: true, reopenTerminal: true, fieldTimes: { at: new Date(Date.now() - min * MIN).toISOString() } } as never)
    await set('COMPLETE', 45)
    const read = await getTask(t.id)
    // Open when the edge is judged, closed again by the next look.
    let looks = 0
    between.run = async () => { looks++; await set('TODO', 44) }
    between.after = () => set('COMPLETE', 43)
    try {
      await expect(taskMessageDelivered({ task: read, sessionId: t.sid, source: 'offline-handover-peer', at, via: 'offline-handover' })).rejects.toThrow(/changed under every try/)
    } finally { between.run = null; between.after = null }
    expect(looks).toBe(3)
    // The retry, with nothing in its way.
    await taskMessageDelivered({ task: read, sessionId: t.sid, source: 'offline-handover-peer', at, via: 'offline-handover' })
    expect((await getTask(t.id)).phase).toBe('IN_PROGRESS')
  })
})

describe('a host-delivered message the leader could not make its task\'s input', () => {
  /** One journal, kept until acked; `acked`: the seqs taken so far. */
  const journal = (records: Array<{ seq: number }>, journalV2 = true) => {
    const acked: number[] = []
    const drain = () => runOfflineHandover({ hostKey: 'devbox', journalV2, send: (async (cmd: string, p?: { seqs?: number[]; upTo?: number }) => {
      if (cmd === 'offline.ack') { acked.push(...(p?.seqs ?? records.map((r) => r.seq).filter((s) => s <= (p?.upTo ?? 0) && !acked.includes(s)))); return { ok: true } }
      return cmd === 'offline.drain' ? { ok: true, records: records.filter((r) => !acked.includes(r.seq)), remaining: 0 } : { ok: true }
    }) as never } as never)
    return { acked, drain }
  }
  const asked = (t: { id: string; sid: string; hex: string }) => ({ ...peerRecord(t, 'peer30', Date.now() - 30 * MIN), v: 2, opId: `op-${t.hex}-peer`, rev: 1, peerOpen: '<walnut-message kind="peer-note">', peerWords: 'Prune the hedge', handOff: { thread: 'th-0a1b2c3d4e5f' } })
  const beat = (id: string, phase: string, min: number) => updateTaskRaw(id, { phase } as never, { byPerson: true, reopenTerminal: true, fieldTimes: { at: new Date(Date.now() - min * MIN).toISOString() } } as never)

  it('its task kept changing: the records behind it go on, and once given up it still told the leader and handed its thread on', async () => {
    _setHandoverBackoffForTesting([20, 20, 20])
    beside.told = []; beside.handed = []
    const t = await start({ program: false, stopped: false })
    const next = await start({ program: false, stopped: false })
    await beat(t.id, 'COMPLETE', 45)
    const mine = asked(t)
    const behind = parkRecord(next, Date.now() - 20 * MIN)
    const { acked, drain } = journal([mine, behind])
    between.run = () => beat(t.id, 'TODO', 44).then(() => undefined)
    between.after = () => beat(t.id, 'COMPLETE', 43)
    try {
      await drain()
      expect(acked, 'only the one behind it is taken').toEqual([behind.seq])
      expect(beside, 'nothing is told while it is still tried').toEqual({ told: [], handed: [] })
      await vi.waitFor(async () => { await drain(); expect(acked).toContain(mine.seq) }, { timeout: 20_000, interval: 25 })
    } finally { between.run = null; between.after = null }
    expect(beside).toEqual({ told: [mine.messageId], handed: [t.id] })
    await drain()
    expect(beside.handed).toEqual([t.id])
  }, 60_000)

  it('a host that acks by watermark keeps the whole journal behind it', async () => {
    _setHandoverBackoffForTesting([20, 20, 20])
    const t = await start({ program: false, stopped: false })
    await beat(t.id, 'COMPLETE', 45)
    const mine = asked(t)
    const behind = asked(await start({ program: false, stopped: false }))
    const { acked, drain } = journal([mine, behind], false)
    between.run = () => beat(t.id, 'TODO', 44).then(() => undefined)
    between.after = () => beat(t.id, 'COMPLETE', 43)
    beside.told = []
    try { await drain() } finally { between.run = null; between.after = null }
    expect(acked).toEqual([])
    expect(beside.told, 'the one behind it is not run ahead of an ack that cannot name it').toEqual([])
    await vi.waitFor(async () => { await drain(); expect(acked).toEqual([mine.seq, behind.seq]) }, { timeout: 20_000, interval: 25 })
    expect((await getTask(t.id)).phase).toBe('IN_PROGRESS')
  }, 60_000)

  it('the store failed every try: given up, it told the leader and handed its thread on all the same', async () => {
    _setHandoverBackoffForTesting([20, 20])
    for (const whose of ['another task', 'the person'] as const) {
      beside.told = []; beside.handed = []
      const t = await start({ program: false, stopped: false })
      const mine = whose === 'the person' ? { ...asked(t), fromSessionId: '', person: true, peerOpen: undefined, peerWords: undefined } : asked(t)
      const { acked, drain } = journal([mine])
      getDb()!.exec(`CREATE TRIGGER t_break BEFORE UPDATE ON tasks WHEN NEW.id = '${t.id}' BEGIN SELECT RAISE(ABORT, 'disk full'); END`)
      try { await vi.waitFor(async () => { await drain(); expect(acked).toEqual([mine.seq]) }, { timeout: 20_000, interval: 25 }) } finally { getDb()!.exec('DROP TRIGGER IF EXISTS t_break') }
      expect(beside, whose).toEqual({ told: whose === 'the person' ? [] : [mine.messageId], handed: [t.id] })
    }
  }, 60_000)

  for (const his of ['hisClose', 'hisPark'] as const) {
    it(`${his} that ended an older wait: a failed opening of the task is done by the retry`, async () => {
      _setHandoverBackoffForTesting([20, 20, 20])
      const t = await start({ program: false, stopped: false })
      const now = Date.now()
      await drainOne(parkRecord(t, now - 60 * MIN, 'IN_PROGRESS', false))
      await drainOne(peerRecord(t, 'peer30', now - 30 * MIN))
      expect((await getTask(t.id)).phase).toBe('WAITING')
      const park = parkRecord(t, now - 45 * MIN)
      const edit = { ...park, fields: { ...(his === 'hisPark' ? park.fields : { phase: { base: 'IN_PROGRESS', value: 'COMPLETE' } }), summary: { base: '', value: 'Hedge first' } } }
      const { acked, drain } = journal([edit])
      getDb()!.exec(`CREATE TRIGGER t_break BEFORE UPDATE ON tasks WHEN NEW.id = '${t.id}' AND NEW.phase = 'IN_PROGRESS' BEGIN SELECT RAISE(ABORT, 'disk full'); END`)
      try { await drain() } finally { getDb()!.exec('DROP TRIGGER IF EXISTS t_break') }
      expect(acked, 'taken with the task still waiting').toEqual([])
      expect((await getTask(t.id)).phase).toBe('WAITING')
      await vi.waitFor(async () => { await drain(); expect(acked).toEqual([edit.seq]) }, { timeout: 20_000, interval: 25 })
      expect(await getTask(t.id)).toMatchObject({ phase: 'IN_PROGRESS', summary: 'Hedge first' })
    }, 60_000)
  }
})

describe('a message that waited for the leader', () => {
  const late = (t: { id: string; sid: string }, min: number, now = Date.now()) => applySessionPhase(t.id, 'session:input', 'test', { sessionId: t.sid, sendSource: 'mobile', reopenTerminal: true, sentAt: now - min * MIN })

  it('delivered beside an older one a host replays: both are kept, so a session\'s earlier close does not stand', async () => {
    for (let i = 0; i < 5; i++) {
      const t = await start({ program: true, stopped: false })
      const at = Date.now()
      await Promise.all([drainOne(message(t, 'wrote', at - 60 * MIN, false)), late(t, 50, at)])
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
    // Closed: the tasks of the later tests have no lead, so what they owe is his Needs you.
    await updateTaskRaw(t.id, { phase: 'COMPLETE' })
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
      for (const mix of MIXES) for (const order of orders(mix).filter(drains)) {
        const t = await run(order, { program, stopped })
        const says = `${what}: ${order.join(', then ')}`
        expect(t.phase === 'COMPLETE', `${says}: ${t.phase}`).toBe(expected(mix, program))
        expect(t.phase === 'WAITING', `${says}: ${t.phase}`).toBe(parked(mix))
        if (t.phase === 'WAITING') expect(t.wait_until, says).toBe(LATER)
        expect(!!t.person_parked_at, says).toBe(t.phase === 'WAITING' && mix.includes('hisPark'))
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
      return cmd === 'offline.drain' ? { ok: true, records: taken ? [] : [record], remaining: 0 } : { ok: true }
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

  it('another task\'s message is not taken either, and its retry reopens what he had closed before it, handed back', async () => {
    _setHandoverBackoffForTesting([100, 100, 100])
    for (const closed of [true, false]) {
      const t = await start({ program: false, stopped: true })
      if (closed) await updateTaskRaw(t.id, { phase: 'COMPLETE' }, { byPerson: true, fieldTimes: { at: new Date(Date.now() - 45 * MIN).toISOString() } })
      const at = Date.now() - 30 * MIN
      const { drain, acked } = keeping(peerRecord(t, 'peer30', at))
      breakRow(t.id)
      try { await drain() } finally { mend() }
      expect(acked(), 'taken with the store broken').toBe(false)
      await vi.waitFor(async () => { await drain(); expect(acked()).toBe(true) }, { timeout: 20_000, interval: 50 })
      const now = await getTask(t.id)
      expect(now).toMatchObject(closed ? { phase: 'NEED_ACTION', unread: true } : { phase: 'IN_PROGRESS' })
      expect(phaseAskedAt(now)).toBe(at)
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
