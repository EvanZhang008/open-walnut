/**
 * A call the leader had before it went away, asked again of this host (leader-had-core.ts, and what
 * offline-host-core.ts does with it): what the first one did is looked for (a message's line in its
 * session, a task's session in the spawn journal) and answered as done; where nothing shows it and the
 * leader may have done it, the caller is told "it may have run" and nothing is written.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { cleanupJournalDirs, JHOME, journalHost, journalTmpDir, jslice, SID_A, SID_B, TASK_A } from '../helpers/offline-journal-harness.js'
import { createOfflineHost, type GatewayResult } from '../../src/providers/offline-host-core.js'
import { JOURNAL_V2_DRAINS } from '../../src/providers/offline-journal-core.js'
import { callOfOpId, createLeaderHad, didNothing } from '../../src/providers/leader-had-core.js'
import { messageIdOfCall, messageIdOfOpId, messageIdOfStart, writeOpId } from '../../src/lib/op-call-id.js'
import { sendMessageId } from '../../src/replica/write-port.js'

const CALL = 'oc-gdn_water-bed-0001'
const MID = messageIdOfCall(CALL)
const SEND_OP = writeOpId(CALL, 'POST', '/messages', 0)
const CREATE_OP = writeOpId(CALL, 'POST', '/v1/tasks', 0)
const BED = '11111111-1111-5111-8111-111111111111'
const LED = 'dddddddd-4444-4444-8444-444444444444'
const START_OP = writeOpId(CALL, 'POST', `/v1/tasks/${BED}/start`, 0)
const JOB = { kind: 'plugin-job' as const, plugin: 'garden', job: 'worker' }

const DID = {}
const REFUSED = { error: 'not a task', errorCode: 'internal', apiStatus: 400 }

afterEach(() => cleanupJournalDirs())

function world(drains: string[] = []) {
  const clock = { now: Date.parse('2026-12-20T12:00:00Z') }
  const h = journalHost(journalTmpDir(), clock, { drains: [...JOURNAL_V2_DRAINS, 'held-op', 'plugin-job-actor', 'task-create-keyed', ...drains] })
  const had = createLeaderHad()
  const written = new Set<string>()
  const delivered: string[] = []
  const ran = new Map<string, Array<{ sid: string; at: number }>>()
  const st = { unread: false }
  const host = createOfflineHost({
    ...h.deps,
    isLive: (sid) => sid === SID_A || sid === SID_B,
    deliver: async (sid, _text, messageId) => { delivered.push(messageId); written.add(`${sid} ${messageId}`); return { ok: true } },
    reached: async (sid, messageId) => { if (st.unread) throw new Error('its worker does not answer'); return written.has(`${sid} ${messageId}`) },
    leaderHad: had,
    startedForTask: (_home, taskId) => ran.get(taskId) ?? [],
  })
  host.configure(jslice())
  let relay = 0
  return {
    host, had, written, delivered, ran, st, clock,
    records: () => h.journal.records(JHOME) as unknown as Array<Record<string, any>>,
    /** The call goes to the leader; returns its relay id. */
    relayed: (name: string, callId = CALL) => { had.sent(++relay, 'tools.call', { name, callId }); return relay },
    op: (name: string, args: Record<string, unknown>, opId: string) => host.handleFollower(JHOME, { op: name, args, actor: JOB, opId }),
  }
}
type World = ReturnType<typeof world>
const codeOf = (r: GatewayResult) => (r.ok ? 'ok' : r.error.code)

describe('the calls a leader had', () => {
  it('a call is the leader\'s from the moment it goes, answered or not, until the leader refuses it', () => {
    const w = world()
    expect(w.had.message(MID)).toBe(false)
    const id = w.relayed('task_send')
    expect([w.had.message(MID), w.had.write(SEND_OP)]).toEqual([true, true])
    w.had.settled(id, DID)
    // Relayed again and refused: the first one still counts.
    w.had.settled(w.relayed('task_send'), REFUSED)
    expect(w.had.message(MID)).toBe(true)
  })

  it('a refusal forgets the call, "may have run" does not; a read, a call with no id and the oldest are not kept', () => {
    const w = world()
    w.had.settled(w.relayed('task_create'), REFUSED)
    expect(w.had.write(CREATE_OP)).toBe(false)
    w.had.settled(w.relayed('task_create'), { error: 'timed out', errorCode: 'hub_timeout' })
    expect(w.had.write(CREATE_OP)).toBe(true)
    w.relayed('task_get', 'oc-read0000001')
    expect(w.had.message(messageIdOfCall('oc-read0000001'))).toBe(false)
    const few = createLeaderHad(2)
    for (const c of ['oc-aaaaaaaa1', 'oc-aaaaaaaa2', 'oc-aaaaaaaa3']) few.sent(1, 'tools.call', { name: 'task_send', callId: c })
    expect(['oc-aaaaaaaa1', 'oc-aaaaaaaa2', 'oc-aaaaaaaa3'].map((c) => few.message(messageIdOfCall(c)))).toEqual([false, true, true])
  })

  it('is forgotten only when every forward of it was refused, a resend of one relay too', () => {
    const go = (...steps: Array<[sent: number] | [settled: number, answer: Record<string, unknown>]>) => {
      const had = createLeaderHad()
      for (const [id, answer] of steps) answer ? had.settled(id, answer) : had.sent(id, 'tools.call', { name: 'task_send', callId: CALL })
      return had.message(MID)
    }
    expect(go([1], [1, REFUSED])).toBe(false)
    // One relay that went twice: the first forward came late, the second may run.
    expect(go([1], [1], [1, REFUSED])).toBe(true)
    expect(go([1], [1], [1, REFUSED], [1, REFUSED])).toBe(false)
    // Late, then sent once more, and that one did it.
    expect(go([1], [1, REFUSED], [1], [1, DID])).toBe(true)
    // The first relay had no answer, or its answer came after the retry went; the retry was refused.
    expect(go([1], [2], [2, REFUSED])).toBe(true)
    expect(go([1], [2], [2, REFUSED], [1, REFUSED])).toBe(false)
    expect(go([1], [2], [1, DID], [2, REFUSED])).toBe(true)
  })

  it('an answer says nothing was done by what it carries: no result, no "may have run", no task made', () => {
    expect(didNothing('task_send', REFUSED)).toBe(true)
    expect(didNothing('task_send', DID)).toBe(false)
    expect(didNothing('task_send', { error: 'x', errorCode: 'hub_timeout' })).toBe(false)
    expect(didNothing('task_start', { error: 'x', errorCode: 'internal', apiStatus: 504 })).toBe(false)
    // The task was made, its start failed (ops/tasks.ts): a create alone names one it made.
    for (const detail of [{ id: BED }, { task: { id: BED } }]) expect(didNothing('task_create', { ...REFUSED, detail })).toBe(false)
    expect(didNothing('task_create', { ...REFUSED, detail: { why: 'full' } })).toBe(true)
    expect(didNothing('task_start', { ...REFUSED, detail: { taskId: BED } })).toBe(true)
  })

  it('names one call by every write it makes', () => {
    expect([CREATE_OP, START_OP, `${START_OP}-session`].map(callOfOpId)).toEqual([CALL, CALL, CALL])
    expect(['op-minted-1', `${CALL}-zz-0`, undefined].map(callOfOpId)).toEqual(['', '', ''])
  })
})

describe('one message id for one call, whoever writes it', () => {
  it('the call\'s own, and the op id\'s for a second message of the same call', () => {
    expect(messageIdOfOpId(SEND_OP)).toBe(MID)
    expect(sendMessageId(undefined, SEND_OP)).toBe(MID)
    expect(messageIdOfOpId(CREATE_OP)).toBeNull()
    const second = messageIdOfOpId(writeOpId(CALL, 'POST', '/messages', 1))
    expect(second).toMatch(/^qm-[A-Za-z0-9-]{1,64}$/)
    expect(second).not.toBe(MID)
  })

  it('a start\'s words too, which its call alone sends; no op call\'s start keeps its own', () => {
    expect(messageIdOfStart(START_OP)).toBe(MID)
    expect(['op-minted-1', `${CALL}-zz-0`, ''].map(messageIdOfStart)).toEqual([null, null, null])
  })
})

/** The three ways a message's retry reaches this host, each with the message's one id. */
const SENDS: Array<{ way: string; to: string; send(w: World): Promise<GatewayResult> }> = [
  { way: 'a plugin job\'s (follower.send)', to: SID_A, send: (w) => w.host.deliverHuman(JHOME, SID_A, 'bed 1 is dry', MID, { opId: SEND_OP }) },
  {
    way: 'a session\'s, by the host\'s own server (follower.peer)', to: SID_A,
    send: (w) => w.host.handleFollowerPeer(JHOME, { kind: 'send', online: false, fromSessionId: SID_B, toSessionId: SID_A, toTaskId: TASK_A, text: '<walnut-message kind="peer-note" from="Worker">bed 1 is dry</walnut-message>', messageId: MID, opId: SEND_OP }),
  },
  { way: 'a session\'s, by this daemon', to: SID_A, send: (w) => w.host.handle(JHOME, SID_B, 'tools.call', { name: 'task_send', args: { to: TASK_A, text: 'bed 1 is dry', expect_reply: false }, callId: CALL }) },
]

describe.each(SENDS)('a message asked again after the leader: $way', ({ to, send }) => {
  it('in its session already: answered as delivered, not written and not journaled again', async () => {
    const w = world()
    w.had.settled(w.relayed('task_send'), DID)
    w.written.add(`${to} ${MID}`)
    const r = await send(w)
    expect(r).toMatchObject({ ok: true, result: { duplicate: true, targetSessionId: to, messageId: MID } })
    expect([w.delivered, w.records()]).toEqual([[], []])
  })

  it('not in its session, and the leader may have it: told so, nothing written, also when asked once more', async () => {
    const w = world()
    w.relayed('task_send')
    for (let i = 0; i < 2; i++) {
      const r = await send(w)
      expect(r).toMatchObject({ ok: false, error: { code: 'hub_timeout', message: expect.stringContaining('the very same call again') } })
    }
    expect([w.delivered, w.records()]).toEqual([[], []])
  })

  it('its session cannot be asked: told so, nothing written', async () => {
    const w = world()
    w.relayed('task_send')
    w.st.unread = true
    expect(codeOf(await send(w))).toBe('hub_timeout')
    expect(w.delivered).toEqual([])
  })

  it('a leader that refused it, or never had it: written here, once', async () => {
    const w = world()
    w.had.settled(w.relayed('task_send'), REFUSED)
    expect(codeOf(await send(w))).toBe('ok')
    expect(codeOf(await send(w))).toBe('ok')
    expect(w.delivered).toEqual([MID])
  })
})

it('a job\'s message whose write has no record here (a daemon killed between the two) is recorded, not written again', async () => {
  const w = world()
  w.written.add(`${SID_A} ${MID}`)
  expect(await SENDS[0]!.send(w)).toMatchObject({ ok: true, result: { duplicate: true } })
  expect(w.delivered).toEqual([])
  expect(w.records()).toEqual([expect.objectContaining({ kind: 'delivery', messageId: MID, toSessionId: SID_A, opId: SEND_OP })])
})

describe('a create asked again after the leader', () => {
  const make = (w: World, over: Record<string, unknown> = {}) => w.op('task_create', { id: BED, title: 'Water bed 1', ...over }, CREATE_OP)
  const keyed = { private: true, created_by_key: `${'a'.repeat(64)}`, create_key: 'garden:bed-1' }

  it('with no key it is not made a second time', () => {
    const w = world()
    w.relayed('task_create')
    expect(make(w)).toMatchObject({ ok: false, error: { code: 'hub_timeout', message: expect.stringContaining('nothing was made here') } })
    expect(w.records()).toEqual([])
  })

  it('one the leader never had is made', () => {
    const w = world()
    expect(codeOf(make(w))).toBe('ok')
  })

  /** The create of this host's journal, under the same call or another one. */
  function madeHere(w: World, opId = CREATE_OP) {
    const saved = w.host.journal.append(JHOME, { kind: 'task-create', taskId: BED, fields: { title: 'Water bed 1' }, placement: {} } as never, { opId } as never)
    expect(saved.ok).toBe(true)
  }

  it('the session the leader started for it is its start, and this Walnut\'s from then on', () => {
    const w = world()
    madeHere(w)
    w.ran.set(BED, [{ sid: LED, at: w.clock.now }])
    expect(w.host.taskStarted(JHOME, BED, START_OP, 'Water bed 1')).toMatchObject({ ok: true, result: { sid: LED, taskId: BED } })
    expect(w.host.ownerOf(LED)).toBe(JHOME)
  })

  it('another call\'s start of it may be that one or bring its own words: told it may have run', () => {
    const w = world()
    madeHere(w, writeOpId('oc-other0000001', 'POST', '/v1/tasks', 0))
    w.ran.set(BED, [{ sid: LED, at: w.clock.now }])
    const r = w.host.taskStarted(JHOME, BED, START_OP)
    expect(r).toMatchObject({ ok: false, error: { code: 'start_unconfirmed', message: expect.stringContaining('task_send'), detail: { sessionId: LED, taskId: BED } } })
    // The way on: that session is the task's here from now on, so a message to the task goes into it.
    expect(w.host.ownerOf(LED)).toBe(JHOME)
  })

  it('a session from before the leader\'s last copy stands in the way only while that copy names it for the task', () => {
    const w = world()
    madeHere(w, writeOpId('oc-other0000001', 'POST', '/v1/tasks', 0))
    const asOf = jslice().asOf
    w.ran.set(BED, [{ sid: LED, at: asOf - 3_600_000 }])
    expect(w.host.taskStarted(JHOME, BED, START_OP)).toBeNull()
    w.ran.set(BED, [{ sid: LED, at: asOf - 1_000 }])
    expect(w.host.taskStarted(JHOME, BED, START_OP)).toMatchObject({ ok: false })
    w.ran.set(TASK_A, [{ sid: SID_A, at: asOf - 3_600_000 }])
    expect(w.host.taskStarted(JHOME, TASK_A, START_OP)).toMatchObject({ ok: false, error: { detail: { sessionId: SID_A } } })
  })

  it('no session of it here: starts, unless the leader may have started it', () => {
    const w = world()
    madeHere(w)
    expect(w.host.taskStarted(JHOME, BED, START_OP)).toBeNull()
    w.relayed('task_create')
    expect(w.host.taskStarted(JHOME, BED, START_OP)).toMatchObject({ ok: false, error: { code: 'start_unconfirmed' } })
  })

  it('a keyed one is made under the leader\'s own id', () => {
    const w = world()
    w.relayed('task_create')
    expect(codeOf(make(w, keyed))).not.toBe('hub_timeout')
  })

  /** As the process manager relays a job's create: each call under a new id of its own. */
  const KEY = 'garden:bed-1'
  const ask = (had: ReturnType<typeof createLeaderHad>, n: number, args: Record<string, unknown>) => had.sent(n, 'tools.call', { name: 'task_create', callId: `oc-outer-0000${n}`, args: { title: 'Water bed 1', idempotency_key: KEY, ...args } })

  it('is known by the call id in its arguments and by its key, whatever id this call of it has', () => {
    const had = createLeaderHad()
    ask(had, 1, { _call_id: CALL })
    expect([had.write(CREATE_OP), had.key(KEY), had.key('garden:bed-2')]).toEqual([true, true, false])
    had.settled(1, REFUSED)
    expect([had.write(CREATE_OP), had.key(KEY)]).toEqual([false, false])
  })

  it('the same key with other words for the task is refused; another way to start it is not', () => {
    const had = createLeaderHad()
    ask(had, 1, { tags: ['bed:one'], message: 'water bed 1' })
    const said = (args: Record<string, unknown>) => had.conflict('tools.call', { name: 'task_create', callId: 'oc-outer-00009', args: { title: 'Water bed 1', idempotency_key: KEY, tags: ['bed:one'], message: 'water bed 1', ...args } })
    expect(said({})).toBeNull()
    expect(said({ mode: 'plan', expect_reply: false, _call_id: CALL })).toBeNull()
    for (const other of [{ title: 'Water bed 2' }, { tags: ['bed:two'] }]) expect(said(other)).toMatchObject({ ok: false, error: { code: 'idempotency_conflict' } })
    expect(said({ idempotency_key: 'garden:bed-2', title: 'Water bed 2' })).toBeNull()
  })

  it('a start the leader had is made here only where that leader takes the host\'s session for its own, and only for a start that names its machine', () => {
    const start = (drains: string[], placed: boolean, engine?: { sid: string; here: boolean }) => {
      const w = world(drains)
      const other = writeOpId('oc-other0000001', 'POST', '/v1/tasks', 0)
      w.host.journal.append(JHOME, { kind: 'task-create', taskId: BED, fields: { title: 'Water bed 1' }, placement: {}, createKey: KEY } as never, { opId: other } as never)
      ask(w.had, 1, {})
      return w.host.taskStarted(JHOME, BED, writeOpId('oc-other0000001', 'POST', `/v1/tasks/${BED}/start`, 0), undefined, { placed, engine })
    }
    expect(start(['one-start'], true)).toBeNull()
    expect(start(['one-start'], false)).toMatchObject({ ok: false, error: { code: 'start_unconfirmed' } })
    // A leader from before it would start a second one: nothing is started, as before.
    expect(start([], true)).toMatchObject({ ok: false, error: { code: 'start_unconfirmed' } })
    expect(start(['one-start'], true, { sid: 'acp-rake', here: false })).toMatchObject({ ok: false, error: { code: 'start_unconfirmed' } })
  })
})
