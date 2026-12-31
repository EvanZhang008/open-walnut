/**
 * The companion's own machine while it leads (offline-host-core.ts, start-places.ts): its claim gives the
 * number of live sessions, one count holds live processes, starts and resumes under way, and what an
 * agent or a clock starts past it is kept for the primary, never "try again". A person's message
 * passes and is counted. And a message the leader routes here starts a session stopped on this host
 * (`leader.deliver {start}`), by the rules of a message of this host's own. Pinned:
 *   - no number given (an older companion, the primary leading): the host's own rule, as before;
 *   - no `start` (an older companion): a stopped target is refused as before;
 *   - once: a retry starts nothing twice; a write that broke off is told so, never as "not taken".
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanupJournalDirs, DEVICE, JHOME, journalHost, journalTmpDir, jslice, SID_A, SID_B } from '../helpers/offline-journal-harness.js'
import { createOfflineHost, type DeliverResult, type OfflineHostDeps } from '../../src/providers/offline-host-core.js'
import { createStartPlaces } from '../../src/providers/start-places.js'
import { JOURNAL_V2_DRAINS } from '../../src/providers/offline-journal-core.js'

const SID_C = 'cccccccc-3333-4333-8333-333333333333'
const TASK_C = 'mtaskccc-0003'
const SID_D = 'dddddddd-4444-4444-8444-444444444444'
const TASK_D = 'mtaskddd-0004'
const FAR = { sid: 'eeeeeeee-5555-4555-8555-555555555555', taskId: 'mtaskeee-0005', title: 'Quay lead', host: 'harbourbox' }

afterEach(() => cleanupJournalDirs())

/** A and B run, C and D are stopped. `limit`: the companion's number (undefined: none). */
function machine(o: { limit?: number; live?: string[]; memory?: number; resume?: (sid: string) => Promise<DeliverResult> } = {}) {
  const live = new Set(o.live ?? [SID_A, SID_B])
  const places = createStartPlaces(() => live)
  const started: string[] = []
  const base = jslice()
  const h = journalHost(journalTmpDir(), { now: Date.parse('2026-12-20T12:00:00Z') }, { drains: [...JOURNAL_V2_DRAINS, 'held-op', 'task-start', 'routine-run', 'device-actor'] })
  const deps: OfflineHostDeps = {
    ...h.deps,
    isLive: (sid) => live.has(sid),
    resume: async (_home, sid) => {
      started.push(sid)
      const r = o.resume ? await o.resume(sid) : { ok: true as const }
      if (r.ok) live.add(sid)
      return r
    },
    ...(o.memory !== undefined ? { liveLimit: () => o.memory! } : {}),
    places: { ...places, limit: () => o.limit },
  }
  const host = createOfflineHost(deps)
  host.configure({
    ...base,
    sessions: [...base.sessions, { sid: SID_C, taskId: TASK_C, title: 'Rope count' }, { sid: SID_D, taskId: TASK_D, title: 'Lamp check' }],
    tasks: [...base.tasks,
      { id: TASK_C, title: 'Rope count', phase: 'IN_PROGRESS', project: 'Acme', session_id: SID_C },
      { id: TASK_D, title: 'Lamp check', phase: 'IN_PROGRESS', project: 'Acme', session_id: SID_D }],
  })
  const kinds = () => (h.journal.records(JHOME) as Array<{ kind: string }>).map((r) => r.kind)
  const send = async (to: string) => {
    const payload = { name: 'task_send', args: { to, text: 'Count it again' } }
    const r = await host.handle(JHOME, SID_A, 'tools.call', payload)
    return r.ok ? r : host.holdWrite(JHOME, SID_A, 'tools.call', payload) ?? r
  }
  return { host, live, places, started, kinds, send }
}
const deliver = (m: ReturnType<typeof machine>, over: Record<string, unknown> = {}) =>
  m.host.deliverFromLeader(JHOME, { kind: 'peer', from: FAR, to: TASK_C, text: 'Count it again', messageId: 'qm-far-1', start: true, ...over } as never)

describe('the companion\'s number on its own machine', () => {
  it('full: a message to a stopped session is held for the primary, nothing starts', async () => {
    const m = machine({ limit: 2 })
    expect(await m.send(TASK_C)).toMatchObject({ ok: true, result: { held: true } })
    expect(m.started).toEqual([])
    expect(m.kinds()).toEqual(['op'])
  })

  it('one place left and two messages of one moment: one starts, the other is held', async () => {
    const m = machine({ limit: 3 })
    const [one, two] = await Promise.all([m.send(TASK_C), m.send(TASK_D)])
    expect(m.started).toHaveLength(1)
    expect([one, two].filter((r) => r.ok && r.result.held === true)).toHaveLength(1)
  })

  it('a start under way of any kind takes a place, a message then waits for the primary', async () => {
    const m = machine({ limit: 3 })
    const leave = m.places.hold('ffffffff-6666-4666-8666-666666666666')
    expect(await m.send(TASK_C)).toMatchObject({ ok: true, result: { held: true } })
    leave()
    await m.send(TASK_D)
    expect(m.started).toEqual([SID_D])
  })

  it('a person\'s message starts its session on a full machine, and is counted', async () => {
    const m = machine({ limit: 2 })
    expect(await m.host.deliverHuman(JHOME, SID_C, 'Carry on', 'qm-person-1')).toMatchObject({ ok: true, result: { resumed: true } })
    expect(m.places.taken()).toBe(3)
  })

  it('full: a new session of an agent, a routine or a trigger fire is the primary\'s; a person\'s device passes', async () => {
    const m = machine({ limit: 2 })
    const sid = 'abcdabcd-7777-4777-8777-777777777777'
    const kept = { ok: false, error: { code: 'needs_leader', detail: { why: 'machine_full' } } }
    expect(m.host.checkTaskStart(JHOME, sid)).toMatchObject(kept)
    expect(m.host.checkRoutineRun(JHOME, sid)).toMatchObject(kept)
    expect(m.host.checkSession(JHOME, sid, DEVICE)).toMatchObject({ ok: true })
    expect(await m.host.deliverTrigger(JHOME, TASK_C, 'The tide turned', 'qm-fire-1')).toMatchObject({ ok: false })
    expect(m.started).toEqual([])
  })

  it('a start asks of the others\' places: its own, held already, never refuses it', () => {
    const m = machine({ limit: 3 })
    const sid = 'abcdabcd-7777-4777-8777-777777777777'
    m.places.hold(sid)
    expect(m.host.checkTaskStart(JHOME, sid)).toMatchObject({ ok: true })
  })

  it('no number given: the memory rule alone decides a message, and no new session is refused', async () => {
    const m = machine({ memory: 3, live: [SID_A, SID_B] })
    m.places.hold('ffffffff-6666-4666-8666-666666666666')
    await m.send(TASK_C)
    expect(m.started).toEqual([SID_C])
    expect(m.host.checkTaskStart(JHOME, 'abcdabcd-7777-4777-8777-777777777777')).toMatchObject({ ok: true })
  })
})

describe('a message the leader routes to a session stopped here', () => {
  it('starts it once with the message, its request owned here; the same delivery again starts nothing', async () => {
    const m = machine()
    const first = await deliver(m)
    expect(first).toMatchObject({ ok: true, result: { targetSessionId: SID_C, targetTaskId: TASK_C, resumed: true, requestId: expect.stringMatching(/^rq-/) } })
    expect(m.kinds()).toEqual(['resume', 'row', 'delivery'])
    expect(await deliver(m)).toMatchObject({ ok: true, result: { duplicate: true } })
    expect(m.started).toEqual([SID_C])
  })

  it('without the leader\'s word (an older companion) it is refused as before, nothing starts', async () => {
    const m = machine()
    expect(await deliver(m, { start: undefined })).toMatchObject({ ok: false, error: { code: 'hub_unreachable' } })
    expect(m.started).toEqual([])
    expect(m.kinds()).toEqual([])
  })

  it('a full machine starts nothing and says it did not', async () => {
    const m = machine({ limit: 2 })
    expect(await deliver(m)).toMatchObject({ ok: false, error: { code: 'needs_leader', detail: { why: 'not_started' } } })
    expect(m.started).toEqual([])
    expect(m.kinds()).toEqual([])
  })

  it('a write that broke off is told as maybe delivered, also when it is asked again', async () => {
    const m = machine({ resume: async () => ({ ok: false, reason: 'the pipe closed', mayHaveRun: true }) })
    expect(await deliver(m)).toMatchObject({ ok: false, error: { code: 'hub_timeout' } })
    expect(await deliver(m)).toMatchObject({ ok: false, error: { code: 'hub_timeout' } })
    expect(m.started).toEqual([SID_C])
  })

  it('a second message while the first still starts it goes into the started session', async () => {
    let up = () => {}
    const m = machine({ resume: () => new Promise((r) => { up = () => r({ ok: true }) }) })
    const one = deliver(m)
    await vi.waitFor(() => expect(m.started).toHaveLength(1))
    const two = deliver(m, { messageId: 'qm-far-2' })
    up()
    expect((await one).ok && (await two).ok).toBe(true)
    expect(m.started).toEqual([SID_C])
  })

  it('an answer starts its asker; a notice does not', async () => {
    const m = machine()
    const text = { kind: 'text', toSid: SID_C, text: '<walnut-message kind="reply">Forty ropes.</walnut-message>', requestId: 'rq-0c0c0c0c0c0c', fromSessionId: FAR.sid, start: true }
    expect(await m.host.deliverFromLeader(JHOME, { ...text, messageId: 'qm-note-1' } as never)).toMatchObject({ ok: false, error: { code: 'not_running' } })
    expect(await m.host.deliverFromLeader(JHOME, { ...text, reply: true, messageId: 'qm-answer-1' } as never)).toMatchObject({ ok: true, result: { resumed: true } })
    expect(m.started).toEqual([SID_C])
    expect(m.kinds()).toEqual(['resume', 'delivery'])
  })
})
