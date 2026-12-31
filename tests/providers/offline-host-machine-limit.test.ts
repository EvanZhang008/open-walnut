/**
 * The companion's own machine while it leads (offline-host-core.ts, start-places.ts): its claim gives the
 * number of live sessions, one count holds live processes, starts and resumes under way, and what an
 * agent or a clock starts past it is kept for the primary, never "try again". A person's message
 * passes and is counted. Pinned:
 *   - no number given (an older companion, the primary leading): the host's own rule, as before.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { cleanupJournalDirs, DEVICE, JHOME, journalHost, journalTmpDir, jslice, SID_A, SID_B } from '../helpers/offline-journal-harness.js'
import { createOfflineHost, type DeliverResult, type OfflineHostDeps } from '../../src/providers/offline-host-core.js'
import { createStartPlaces } from '../../src/providers/start-places.js'
import { JOURNAL_V2_DRAINS } from '../../src/providers/offline-journal-core.js'

const SID_C = 'cccccccc-3333-4333-8333-333333333333'
const TASK_C = 'mtaskccc-0003'
const SID_D = 'dddddddd-4444-4444-8444-444444444444'
const TASK_D = 'mtaskddd-0004'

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
