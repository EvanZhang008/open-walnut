/**
 * A message or an answer whose target is a session STOPPED on this very host, while the leader is away
 * (offline-host-core.ts startForMessage, 'follower-peer-resume-v1'): this host starts the session with
 * it, as it does for a trigger fire, instead of holding the call for the leader. Every case runs twice:
 * through the daemon's own away answer (`handle`) and through the host's own server's request
 * (`follower.peer {resume: true}`), which end in the one function. Pinned:
 *   - which session: the one a trigger fire resumes; what the rule leaves is held as before;
 *   - the limits (live sessions, journal room, the write brake, the daemon's own): held, nothing started;
 *   - once: a retry of the same call (its answer lost, the first still starting, the daemon restarted
 *     after the write and before its record) starts nothing and writes nothing a second time; a write
 *     that broke off is told as "may have been delivered" and never held; a start that failed before
 *     anything was written is held;
 *   - the journal: `resume` beside the `row`, `delivery` and `settle` of any delivery, all v1 kinds.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanupJournalDirs, JHOME, journalHost, journalTmpDir, jslice, SID_A, SID_B, TASK_A, TASK_B } from '../helpers/offline-journal-harness.js'
import { createOfflineHost, type DeliverResult, type HostSlice, type OfflineHostDeps } from '../../src/providers/offline-host-core.js'
import { JOURNAL_V1_KINDS, JOURNAL_V2_DRAINS } from '../../src/providers/offline-journal-core.js'
import { messageIdOfCall, requestIdOfMessage } from '../../src/lib/op-call-id.js'

const T0 = Date.parse('2026-12-20T12:00:00Z')
const SID_C = 'cccccccc-3333-4333-8333-333333333333'
const TASK_C = 'mtaskccc-0003'
const CALL = 'oc-0123456789abcdef'
const MID = messageIdOfCall(CALL)

afterEach(() => cleanupJournalDirs())

/** `wrote`: the line is in the session and on record, though the start has not answered yet. */
type Resume = (n: number, wrote: () => void) => Promise<DeliverResult>

/** C is the stopped target; A and B run. `restart()` is a new daemon over the same journal dir. */
function world(o: { slice?: Partial<HostSlice>; resume?: Resume; limit?: number; live?: string[]; maxRecords?: number; log?: (msg: string, meta: Record<string, unknown>) => void } = {}) {
  const dir = journalTmpDir()
  const clock = { now: T0 }
  const live = new Set(o.live ?? [SID_A, SID_B])
  const started: Array<{ sid: string; text: string; messageId: string; taskId: string }> = []
  const delivered: Array<{ sid: string; text: string; messageId: string }> = []
  /** What the line records on disk say: they outlive a daemon. */
  const written = new Set<string>()
  const base = jslice()
  const slice: HostSlice = {
    ...base,
    sessions: [...base.sessions, { sid: SID_C, taskId: TASK_C, title: 'Stopped worker' }],
    tasks: [...base.tasks, { id: TASK_C, title: 'Stopped worker', phase: 'IN_PROGRESS', project: 'Acme', session_id: SID_C }],
    ...o.slice,
  }
  const boot = (copy = true) => {
    const h = journalHost(dir, clock, { drains: [...JOURNAL_V2_DRAINS, 'held-op'] })
    const deps: OfflineHostDeps = {
      ...h.deps,
      ...(o.log ? { log: (_level: string, msg: string, meta?: Record<string, unknown>) => o.log!(msg, meta ?? {}) } : {}),
      isLive: (sid) => live.has(sid),
      deliver: async (sid, text, messageId) => { delivered.push({ sid, text, messageId }); written.add(`${sid} ${messageId}`); return { ok: true } },
      resume: async (_home, sid, text, messageId, taskId) => {
        started.push({ sid, text, messageId, taskId })
        const r = o.resume ? await o.resume(started.length, () => written.add(`${sid} ${messageId}`)) : { ok: true as const }
        if (r.ok) { live.add(sid); written.add(`${sid} ${messageId}`) }
        return r
      },
      reached: async (sid, messageId) => written.has(`${sid} ${messageId}`),
      ...(o.limit !== undefined ? { liveLimit: () => o.limit! } : {}),
      ...(o.maxRecords !== undefined ? { maxRecords: o.maxRecords } : {}),
    }
    const host = createOfflineHost(deps)
    if (copy) host.configure(slice)
    return { host, journal: h.journal }
  }
  let now = boot()
  const records = () => now.journal.records(JHOME) as unknown as Array<Record<string, any>>
  const kinds = () => records().map((r) => r.kind)
  return {
    live, started, delivered, clock, slice, records, kinds,
    get host() { return now.host },
    get journal() { return now.journal },
    restart() { now.journal.close(); now = boot() },
    /** The host's server starts again, with the copy its file holds. */
    reboot() { now.journal.close(); now = boot(false) },
    /** A leader takes everything pending, and leaves again. */
    drained() { const { records: r } = now.journal.drain(JHOME, { kinds: [...JOURNAL_V2_DRAINS, 'held-op'] }); now.journal.ack(JHOME, { upTo: Math.max(...r.map((x) => x.seq)) }) },
  }
}
type World = ReturnType<typeof world>
/** The first call reached its session: started it, or wrote into the running one. */
const reachedOne = (w: World) => vi.waitFor(() => expect(w.started.length + w.delivered.length).toBe(1))
/**
 * A call made just before is where it waits. Every step up to there is in memory (promises, no file or
 * timer), so they all run before the loop's next turn: no time is waited for.
 */
const nextTurn = () => new Promise<void>((r) => setImmediate(r))

interface Answer { ok: boolean; held: boolean; code?: string; result?: Record<string, any> }
/** The two ways a session's away message reaches this host, each giving what its caller hears. */
const WAYS: Array<{ way: string; send(w: World, args: Record<string, unknown>, call?: string): Promise<Answer>; answer(w: World, id: string, args?: Record<string, unknown>, call?: string): Promise<Answer> }> = [
  {
    way: 'the daemon\'s own away answer',
    send: (w, args, call = CALL) => own(w, SID_B, args, call),
    answer: (w, id, args = {}, call = CALL) => own(w, SID_B, { in_reply_to: id, text: 'The page is built.', ...args }, call),
  },
  {
    way: 'the host\'s own server (follower.peer)',
    send: async (w, args, call = CALL) => {
      const mid = messageIdOfCall(call)
      const to = String(args.to)
      const byTask = w.slice.tasks.some((t) => t.id === to)
      const quiet = args.wake === false && args.force !== true
      if (quiet) return hold(w, args, call)
      const r = await w.host.handleFollowerPeer(JHOME, {
        kind: 'send', resume: true, online: false, fromSessionId: SID_B, ...(byTask ? { toTaskId: to } : { toSessionId: to, toTaskId: TASK_C }),
        text: `<walnut-message kind="peer-note" from="Worker">${String(args.text)}</walnut-message>`, dupText: args.text, messageId: mid,
        ...(args.expect_reply === false ? {} : { ask: { id: requestIdOfMessage(mid), preview: 'p', secs: 3600 } }), opId: `op-${call}`,
      })
      return !r.ok && (r.error.detail as { why?: string } | undefined)?.why === 'not_started' ? hold(w, args, call) : heard(r)
    },
    answer: async (w, id, args = {}, call = CALL) => {
      const r = await w.host.handleFollowerPeer(JHOME, {
        kind: 'reply', resume: true, online: false, fromSessionId: SID_B, toSessionId: SID_C, requestId: id, text: '<walnut-message kind="reply">The page is built.</walnut-message>',
        messageId: messageIdOfCall(call), replierTaskId: TASK_B, opId: `op-${call}`,
      })
      return !r.ok && (r.error.detail as { why?: string } | undefined)?.why === 'not_started' ? hold(w, { in_reply_to: id, text: 'The page is built.', ...args }, call) : heard(r)
    },
  },
]
type Raw = { ok: true; result: Record<string, unknown> } | { ok: false; error: { code: string } }
const heard = (r: Raw): Answer => (r.ok ? { ok: true, held: r.result.held === true, result: r.result } : { ok: false, held: false, code: r.error.code })
async function hold(w: World, args: Record<string, unknown>, call: string): Promise<Answer> {
  return heard(await w.host.handleFollowerPeer(JHOME, { kind: 'hold', fromSessionId: SID_B, args: { ...args, messageId: messageIdOfCall(call) }, callId: call, opId: `op-${call}` }) as Raw)
}
/** The gateway's away path with nobody leading (daemon-standalone.ts): its own answer, else the hold. */
async function own(w: World, sid: string, args: Record<string, unknown>, call: string): Promise<Answer> {
  const payload = { name: 'task_send', args, callId: call }
  const r = await w.host.handle(JHOME, sid, 'tools.call', payload)
  if (r.ok || r.error.code !== 'hub_unreachable') return heard(r)
  const held = w.host.holdWrite(JHOME, sid, 'tools.call', payload)
  return held ? heard(held as Raw) : heard(r)
}

const ASKED = 'rq-0c0c0c0c0c0c'
/** C asked B's task, then stopped: B's answer finds its asker stopped here. */
const asked = (over: Record<string, unknown> = {}) => ({ requests: [{ id: ASKED, fromSessionId: SID_C, toSessionId: SID_B, toTaskId: TASK_B, preview: 'build it', status: 'pending' as const, createdAt: '2026-12-20T11:00:00Z', deadlineAt: T0 + 3_600_000, ...over }] })

describe.each(WAYS)('a session stopped on this host gets a message while the leader is away: $way', ({ send, answer }) => {
  it('is started with it once: the resume, the request and the delivery are journaled, nothing is held', async () => {
    const w = world()
    const r = await send(w, { to: TASK_C, text: 'Please check the page.' })
    expect(r).toMatchObject({ ok: true, held: false, result: { targetSessionId: SID_C, resumed: true, messageId: MID, requestId: requestIdOfMessage(MID) } })
    expect(w.started).toEqual([{ sid: SID_C, messageId: MID, taskId: TASK_C, text: expect.stringContaining('Please check the page.') }])
    // The reply line names the request the row opens.
    expect(w.started[0]!.text).toContain(requestIdOfMessage(MID))
    expect(w.delivered).toEqual([])
    expect(w.kinds()).toEqual(['resume', 'row', 'delivery'])
    expect(w.records()[0]).toMatchObject({ sid: SID_C, taskId: TASK_C, messageId: MID })
    expect(w.records()[1]!.row).toMatchObject({ id: requestIdOfMessage(MID), fromSessionId: SID_B, toSessionId: SID_C, status: 'pending', messageId: MID })
    expect(w.records()[2]).toMatchObject({ fromSessionId: SID_B, toSessionId: SID_C, toTaskId: TASK_C, messageId: MID, requestId: requestIdOfMessage(MID) })
    // Every kind an older Mac drains too: none needs a word it does not know.
    for (const k of w.kinds()) expect(JOURNAL_V1_KINDS).toContain(k)
  })

  // 2026-12-30: a task had moved to another host a minute before the server restarted. This host's copy still
  // gave it the session it had left, which was started again with a message sent to the task. A move now takes
  // that session out of this copy before it stops it (host-slice-sync.ts takeSessionFromHostCopy).
  it.each([
    ['as the copy has it while the move runs', SID_C],
    ['as the copy has it after the move', 'dddddddd-4444-4444-8444-444444444444'],
  ])('its task moved to another host: held for the server, the old session never started (%s)', async (_name, session_id) => {
    const w = world()
    const { sessions, tasks } = w.slice
    w.host.configure({
      ...w.slice, hash: 'moved', asOf: T0 + 1_000,
      sessions: sessions.filter((s) => s.sid !== SID_C), tasks: tasks.map((t) => (t.id === TASK_C ? { ...t, session_id } : t)),
    })
    const byTask = await send(w, { to: TASK_C, text: 'Also add a test.' })
    const bySession = await send(w, { to: SID_C, text: 'And a second one.' }, 'oc-0123456789abcde0')
    expect([byTask.held, bySession.held]).toEqual([true, true])
    // Neither a trigger's fire nor a person's words start it.
    expect(await w.host.deliverTrigger(JHOME, TASK_C, 'The build ended.', 'qm-fire-1')).toMatchObject({ ok: false })
    expect(await w.host.deliverHuman(JHOME, SID_C, 'Hello.', 'qm-person-1', { person: true } as never)).toMatchObject({ ok: false })
    expect(w.started).toEqual([])
    expect(w.delivered).toEqual([])
    expect(w.kinds().filter((k) => k === 'resume')).toEqual([])
  })

  // The same told by one small command (session.left), which waits for no copy; a copy built before it can still come after it.
  it.each([
    ['told alone', (_w: World) => {}],
    ['and an older copy came after it', (w: World) => { w.host.configure({ ...w.slice, hash: 'older', asOf: T0 + 500 }) }],
    ['and this host started again', (w: World) => { w.reboot() }],
  ])('its task left it for another host, %s: the old session is never started', async (_name, then) => {
    const w = world()
    w.host.sessionLeft(JHOME, SID_C, T0 + 1_000)
    then(w)
    expect((await send(w, { to: TASK_C, text: 'Also add a test.' })).held).toBe(true)
    expect((await send(w, { to: SID_C, text: 'And a second one.' }, 'oc-0123456789abcde0')).held).toBe(true)
    expect(await w.host.deliverTrigger(JHOME, TASK_C, 'The build ended.', 'qm-fire-1')).toMatchObject({ ok: false })
    expect(await w.host.deliverHuman(JHOME, SID_C, 'Hello.', 'qm-person-1', { person: true } as never)).toMatchObject({ ok: false })
    expect(w.started).toEqual([])
    // The move failed: a copy made after it gives the task its session back.
    w.host.configure({ ...w.slice, hash: 'back', asOf: T0 + 2_000 })
    expect(await send(w, { to: TASK_C, text: 'Go on.' }, 'oc-0123456789abcde1')).toMatchObject({ ok: true, held: false, result: { targetSessionId: SID_C } })
  })

  it('a session that left is noted only on a copy, and the next delta is still made against the copy the server sent', () => {
    const w = world()
    expect(w.host.sessionLeft(JHOME, SID_C, T0 + 1_000)).toBe(true)
    // Read without the session, but the base of the server's next delta is what the server sent, whole.
    expect(w.host.heldSlice(JHOME)).toMatchObject({ hash: w.slice.hash, sessions: w.slice.sessions })
    expect(w.host.holdsSlice(JHOME, w.slice.hash)).toBe(false)
    // A copy made later that still names it, or no copy at all: not noted, so the server sends one without it.
    w.host.configure({ ...w.slice, hash: 'later', asOf: T0 + 3_000 })
    expect(w.host.heldSlice(JHOME)).toMatchObject({ hash: 'later' })
    expect(w.host.holdsSlice(JHOME, 'later')).toBe(true)
    expect(w.host.sessionLeft(JHOME, SID_C, T0 + 2_000)).toBe(false)
    expect(w.host.sessionLeft('/home/dev/.other-walnut', SID_C, T0 + 4_000)).toBe(false)
  })

  it('a session this host started itself is let go of with the copy too, once a copy listed it', async () => {
    const w = world()
    const SID_D = 'dddddddd-4444-4444-8444-444444444444'
    w.host.noteSession(JHOME, { sid: SID_D, taskId: TASK_C, title: 'Started here' } as never)
    w.drained()
    const listed = { ...w.slice, hash: 'listed', asOf: T0 + 1_000, sessions: [...w.slice.sessions, { sid: SID_D, taskId: TASK_C }] }
    w.host.configure(listed)
    w.host.configure({ ...listed, hash: 'moved', asOf: T0 + 2_000, sessions: w.slice.sessions.filter((s) => s.sid !== SID_C) })
    expect(await w.host.deliverHuman(JHOME, SID_D, 'Hello.', 'qm-person-2', { person: true } as never)).toMatchObject({ ok: false })
    expect(w.started).toEqual([])
  })

  it('is started by its session id too, and the next message goes into the running session', async () => {
    const w = world()
    expect(await send(w, { to: SID_C, text: 'one', expect_reply: false })).toMatchObject({ ok: true, held: false, result: { resumed: true } })
    const next = await send(w, { to: TASK_C, text: 'two', expect_reply: false }, 'oc-second0000000001')
    expect(next).toMatchObject({ ok: true, held: false, result: { targetSessionId: SID_C } })
    expect(next.result!.resumed).toBeUndefined()
    expect(w.started).toHaveLength(1)
    expect(w.delivered.map((d) => d.sid)).toEqual([SID_C])
    expect(w.kinds()).toEqual(['resume', 'delivery', 'delivery'])
  })

  it('an answer whose asker is stopped here starts the asker with it and settles the request once', async () => {
    const w = world({ slice: asked() })
    expect(await answer(w, ASKED)).toMatchObject({ ok: true, held: false, result: { targetSessionId: SID_C, repliedTo: ASKED, resumed: true } })
    expect(w.started).toEqual([expect.objectContaining({ sid: SID_C, messageId: MID })])
    expect(w.kinds()).toEqual(['resume', 'settle', 'delivery'])
    expect(w.records()[1]).toMatchObject({ requestId: ASKED, status: 'replied' })
    // The same call again: the first one's answer. Another answer: refused, never held.
    expect(await answer(w, ASKED)).toMatchObject({ ok: true, held: false, result: { duplicate: true } })
    expect(w.started).toHaveLength(1)
    expect(w.kinds()).toHaveLength(3)
  })

  // ── which session: a trigger fire's rule; what it leaves keeps the hold ──
  const HELD: Array<[string, { slice?: Partial<HostSlice> }, Record<string, unknown>]> = [
    ['one the server would not wake (noResume)', { slice: sessions({ noResume: true }) }, { to: TASK_C }],
    ['a lane or environment session (aside)', { slice: sessions({ aside: true }) }, { to: TASK_C }],
    ['one on an ACP engine', { slice: sessions({ acp: true }) }, { to: TASK_C }],
    ['a task whose current session is on another host', { slice: tasks({ session_id: 'ffffffff-0000-4000-8000-000000000000' }) }, { to: TASK_C }],
    ['the same, named by its old session here', { slice: tasks({ session_id: 'ffffffff-0000-4000-8000-000000000000' }) }, { to: SID_C }],
    ['a quiet note (wake false)', {}, { to: TASK_C, wake: false }],
    ['a complete task, forced (the server reopens it)', { slice: tasks({ phase: 'COMPLETE' }) }, { to: TASK_C, force: true, reason: 'the review found a broken link' }],
  ]
  it.each(HELD)('%s is held as before, nothing started', async (_name, o, args) => {
    const w = world(o)
    expect(await send(w, { text: 'x', ...args })).toMatchObject({ ok: true, held: true })
    expect([w.started, w.delivered]).toEqual([[], []])
    expect(w.kinds()).toEqual(['op'])
  })

  it('an asker the request puts on another host is not started here', async () => {
    const w = world({ slice: asked({ fromHost: 'farbox' }) })
    expect(await answer(w, ASKED)).toMatchObject({ ok: true, held: true })
    expect(w.started).toEqual([])
  })

  // ── the limits: held, never an error the call did not get before ──
  it('over the live limit, the journal\'s room, or the daemon\'s own limits: held, nothing started', async () => {
    const full = world({ limit: 2 })
    expect(await send(full, { to: TASK_C, text: 'x' })).toMatchObject({ ok: true, held: true })
    expect(full.started).toEqual([])
    // Room for the hold's one record, not for the start's three.
    const tight = world({ maxRecords: 2 })
    expect(await send(tight, { to: TASK_C, text: 'x' })).toMatchObject({ ok: true, held: true })
    expect(tight.started).toEqual([])
    const busy = world({ resume: async () => ({ ok: false, reason: 'other sessions are starting on this host' }) })
    expect(await send(busy, { to: TASK_C, text: 'x' })).toMatchObject({ ok: true, held: true })
    expect(busy.kinds()).toEqual(['op'])
    expect(Object.keys(busy.journal.state(JHOME).rows)).toEqual([])
  })

  it('the caller\'s write brake counts a started message once, and a held one once', async () => {
    const w = world({ limit: 2 })
    // 30 held calls in the window are taken, as before a stopped target could be started.
    let ok = 0
    for (let i = 0; i < 40; i++) if ((await send(w, { to: TASK_C, text: `n${i}` }, `oc-brake${String(i).padStart(11, '0')}`)).ok) ok++
    const before = world({ slice: sessions({ noResume: true }) })
    let was = 0
    for (let i = 0; i < 40; i++) if ((await send(before, { to: TASK_C, text: `n${i}` }, `oc-brake${String(i).padStart(11, '0')}`)).ok) was++
    expect(ok).toBe(was)
    expect(ok).toBeLessThan(40)
  })

  // ── exactly once ──
  it('a retry whose first answer was lost is answered from the first', async () => {
    const w = world()
    await send(w, { to: TASK_C, text: 'x' })
    const again = await send(w, { to: TASK_C, text: 'x' })
    expect(again).toMatchObject({ ok: true, held: false, result: { duplicate: true, requestId: requestIdOfMessage(MID), targetSessionId: SID_C } })
    w.restart()
    expect(await send(w, { to: TASK_C, text: 'x' })).toMatchObject({ ok: true, held: false, result: { duplicate: true } })
    expect(w.started).toHaveLength(1)
    expect(w.delivered).toEqual([])
    expect(w.kinds()).toEqual(['resume', 'row', 'delivery'])
  })

  it('a retry while the first still starts waits for it; another message meanwhile goes into the started session', async () => {
    let go!: () => void
    const gate = new Promise<void>((r) => { go = r })
    const w = world({ resume: async () => { await gate; return { ok: true } } })
    const first = send(w, { to: TASK_C, text: 'x' })
    const retry = send(w, { to: TASK_C, text: 'x' })
    const other = send(w, { to: TASK_C, text: 'y' }, 'oc-other00000000001')
    await reachedOne(w)
    await nextTurn()
    expect(w.started).toHaveLength(1)
    go()
    expect((await first).result).toMatchObject({ resumed: true })
    expect((await retry).result).toMatchObject({ duplicate: true })
    expect(await other).toMatchObject({ ok: true, held: false })
    expect(w.started).toHaveLength(1)
    expect(w.delivered.map((d) => d.messageId)).toEqual([messageIdOfCall('oc-other00000000001')])
  })

  it('the daemon killed after the write and before its record: the retry writes nothing, and the request is the one the session was asked under', async () => {
    for (const alive of [true, false]) {
      const w = world()
      // The journal refuses the append: what the disk holds after such a kill (the line is in, no record is).
      const real = w.journal.append
      w.journal.append = (() => { throw new Error('killed') }) as never
      await send(w, { to: TASK_C, text: 'x' })
      w.journal.append = real
      expect(w.started).toHaveLength(1)
      if (!alive) w.live.delete(SID_C)
      w.restart()
      expect(await send(w, { to: TASK_C, text: 'x' }), `the session ${alive ? 'runs' : 'stopped again'}`).toMatchObject({ ok: true, held: false, result: { requestId: requestIdOfMessage(MID) } })
      expect(w.started).toHaveLength(1)
      expect(w.delivered).toEqual([])
      expect(w.records().filter((r) => r.kind === 'row')).toHaveLength(1)
      expect(w.kinds()).not.toContain('op')
    }
  })

  it('a write that broke off may be there: told so, never held, never started again', async () => {
    const w = world({ resume: async () => ({ ok: false, reason: 'the CLI went', mayHaveRun: true }) })
    expect(await send(w, { to: TASK_C, text: 'x' })).toMatchObject({ ok: false, code: 'hub_timeout' })
    expect(await send(w, { to: TASK_C, text: 'x' })).toMatchObject({ ok: false, code: 'hub_timeout' })
    w.restart()
    expect(await send(w, { to: TASK_C, text: 'x' })).toMatchObject({ ok: false, code: 'hub_timeout' })
    expect(await hold(w, { to: TASK_C, text: 'x' }, CALL)).toMatchObject({ ok: false, code: 'hub_timeout' })
    expect(w.started).toHaveLength(1)
    expect(w.kinds()).toEqual(['resume', 'row', 'delivery'])
    expect(w.records()[2]).toMatchObject({ unsure: true })
    // An answer the same: its request stays open, its asker hears at the deadline.
    const a = world({ slice: asked(), resume: async () => ({ ok: false, reason: 'the CLI went', mayHaveRun: true }) })
    expect(await answer(a, ASKED)).toMatchObject({ ok: false, code: 'hub_timeout' })
    expect(await answer(a, ASKED)).toMatchObject({ ok: false, code: 'hub_timeout' })
    expect(a.started).toHaveLength(1)
    expect(a.kinds()).toEqual(['resume', 'delivery'])
  })

  it('a start that failed before anything was written is held once, and its retry is that hold, also once the session runs', async () => {
    const w = world({ resume: async () => ({ ok: false, reason: 'its folder is gone from this host' }) })
    expect(await send(w, { to: TASK_C, text: 'x' })).toMatchObject({ ok: true, held: true })
    w.live.add(SID_C)
    expect(await send(w, { to: TASK_C, text: 'x' })).toMatchObject({ ok: true, held: true, result: { duplicate: true } })
    expect(w.delivered).toEqual([])
    expect(w.kinds()).toEqual(['op'])
  })
})

/** C's own session or task, changed. */
function sessions(c: Record<string, unknown>): Partial<HostSlice> {
  const base = jslice()
  return { sessions: [...base.sessions, { sid: SID_C, taskId: TASK_C, title: 'Stopped worker', ...c }] }
}
function tasks(c: Record<string, unknown>): Partial<HostSlice> {
  const base = jslice()
  return { tasks: [...base.tasks, { id: TASK_C, title: 'Stopped worker', phase: 'IN_PROGRESS', project: 'Acme', session_id: SID_C, ...c }] }
}

describe('what the leader would refuse is refused before anything starts (the daemon\'s own away answer)', () => {
  const daemon = WAYS[0]!
  it('a complete target without force, a lead that handed over', async () => {
    const done = world({ slice: tasks({ phase: 'COMPLETE' }) })
    expect(await daemon.send(done, { to: TASK_C, text: 'x' })).toMatchObject({ ok: false, code: 'target_complete' })
    const lead = world({ slice: tasks({ handed_over_to: { id: TASK_A, title: 'Leader work' } }) })
    expect((await daemon.send(lead, { to: TASK_C, text: 'x' })).ok).toBe(false)
    for (const w of [done, lead]) expect([w.started, w.kinds()]).toEqual([[], []])
  })

  it('answers_ask stays held; a daemon that starts nothing (no resume) holds as before', async () => {
    const w = world()
    expect(await daemon.send(w, { to: TASK_C, text: 'x', answers_ask: true })).toMatchObject({ ok: true, held: true })
    expect(w.started).toEqual([])
  })
})

it('a session with no task is started by its id, by the same rule', async () => {
  const base = jslice()
  const w = world({ slice: { sessions: [...base.sessions, { sid: SID_C, title: 'Loose session' }] } })
  expect(await WAYS[0]!.send(w, { to: SID_C, text: 'x' })).toMatchObject({ ok: true, held: false, result: { resumed: true } })
  const aside = world({ slice: { sessions: [...base.sessions, { sid: SID_C, title: 'Lane', aside: true }] } })
  expect(await WAYS[0]!.send(aside, { to: SID_C, text: 'x' })).toMatchObject({ held: true })
})

const of = (w: World, kind: string) => w.records().filter((r) => r.kind === kind)
const CALL_2 = 'oc-second0000000001'
/** A start that waits for `end`. */
function gated(r: DeliverResult = { ok: true }) {
  let end!: () => void
  const gate = new Promise<void>((done) => { end = done })
  return { end: () => end(), start: async (): Promise<DeliverResult> => { await gate; return r } }
}

describe.each(WAYS)('while a stopped session is being started, or after it broke off: $way', ({ send, answer }) => {
  it.each([
    ['being started for the first', [SID_A, SID_B]],
    ['running already', [SID_A, SID_B, SID_C]],
  ])('two answers to one request, its asker %s: it reads one', async (_name, live) => {
    const g = gated()
    const w = world({ slice: asked(), live, resume: g.start })
    const one = answer(w, ASKED)
    await reachedOne(w)
    const two = answer(w, ASKED, {}, CALL_2)
    await nextTurn()
    g.end()
    expect(await one).toMatchObject({ ok: true, held: false })
    expect((await two).code).toMatch(/^already_answer(ed|ing)$/)
    expect(w.started.length + w.delivered.length).toBe(1)
    expect(of(w, 'delivery')).toHaveLength(1)
    // The first call asked again is still answered from its own record.
    expect(await answer(w, ASKED)).toMatchObject({ ok: true, held: false, result: { duplicate: true } })
    expect(w.started.length + w.delivered.length).toBe(1)
  })

  it('an answer whose asker came up while it waited goes in, once, when the message that started it was another', async () => {
    const g = gated()
    const w = world({ slice: asked(), resume: g.start })
    const other = send(w, { to: TASK_C, text: 'x', expect_reply: false }, CALL_2)
    await reachedOne(w)
    const reply = answer(w, ASKED)
    await nextTurn()
    g.end()
    expect(await other).toMatchObject({ ok: true, held: false })
    expect(await reply).toMatchObject({ ok: true, held: false })
    expect([w.started.length, w.delivered.length]).toEqual([1, 1])
    expect(await answer(w, ASKED, {}, 'oc-third00000000001')).toMatchObject({ ok: false, code: 'already_answered' })
    expect(w.delivered).toHaveLength(1)
  })

  /** The daemon is restarted while C is being started, after another message saved the journal's state (the request with it). */
  async function restartedMidStart(wrote: boolean, again: Resume) {
    const w = world({ resume: async (n, line) => { if (n > 1) return again(n, line); if (wrote) line(); return new Promise<DeliverResult>(() => {}) } })
    void send(w, { to: TASK_C, text: 'x' })
    await reachedOne(w)
    expect(await send(w, { to: TASK_A, text: 'other', expect_reply: true }, CALL_2)).toMatchObject({ ok: true, held: false })
    w.restart()
    expect((w.journal.state(JHOME).rows as Record<string, { messageId?: string }>)[requestIdOfMessage(MID)]).toMatchObject({ messageId: MID })
    return w
  }

  it('the daemon restarted mid-start, the line not in: the same call starts it, or is held once', async () => {
    const goes = await restartedMidStart(false, async () => ({ ok: true }))
    expect(await send(goes, { to: TASK_C, text: 'x' })).toMatchObject({ ok: true, held: false, result: { requestId: requestIdOfMessage(MID) } })
    expect(goes.started).toHaveLength(2)
    expect(of(goes, 'delivery').filter((r) => r.messageId === MID)).toHaveLength(1)
    const full = await restartedMidStart(false, async () => ({ ok: false, reason: 'this host is busy', code: 'host_busy' }))
    for (let i = 0; i < 2; i++) expect(await send(full, { to: TASK_C, text: 'x' })).toMatchObject({ ok: true, held: true })
    expect(full.kinds().filter((k) => k === 'op')).toHaveLength(1)
    expect(of(full, 'delivery').filter((r) => r.messageId === MID)).toEqual([])
  })

  it.each([['stopped again', false], ['running', true]])('the daemon restarted mid-start, the line in, the session %s: nothing is written a second time', async (_name, runs) => {
    const w = await restartedMidStart(true, async () => ({ ok: true }))
    if (runs) w.live.add(SID_C)
    const before = w.delivered.length
    expect(await send(w, { to: TASK_C, text: 'x' })).toMatchObject({ ok: true, held: false, result: { requestId: requestIdOfMessage(MID) } })
    expect([w.started.length, w.delivered.length]).toEqual([1, before])
    expect(of(w, 'delivery').filter((r) => r.messageId === MID)).toHaveLength(1)
  })

  it('a write that broke off, its record taken by a leader that left again: told the same, never held, never written', async () => {
    const broke: Resume = async () => ({ ok: false, reason: 'the pipe closed', mayHaveRun: true })
    const w = world({ slice: asked(), resume: broke })
    expect(await send(w, { to: TASK_C, text: 'x' })).toMatchObject({ code: 'hub_timeout' })
    expect(await answer(w, ASKED, {}, CALL_2)).toMatchObject({ code: 'hub_timeout' })
    w.drained()
    expect(w.kinds()).toEqual([])
    for (const live of [false, true]) {
      if (live) w.live.add(SID_C)
      expect(await send(w, { to: TASK_C, text: 'x' })).toMatchObject({ code: 'hub_timeout' })
      expect(await answer(w, ASKED, {}, CALL_2)).toMatchObject({ code: 'hub_timeout' })
    }
    expect([w.started.length, w.delivered.length, w.kinds()]).toEqual([2, 0, []])
  })

  it('the person writes to the session being started: his message waits for that start and goes in, once', async () => {
    const g = gated()
    const w = world({ resume: async (n) => (n > 1 ? { ok: false, reason: 'this host resumed that session moments ago', code: 'resumed_recently' } : g.start()) })
    const peer = send(w, { to: TASK_C, text: 'x' })
    await reachedOne(w)
    const his = () => w.host.deliverHuman(JHOME, SID_C, 'hello', 'qm-person-1', { person: true })
    const [first, asked2] = [his(), his()]
    await nextTurn()
    expect(w.delivered).toEqual([])
    g.end()
    expect(await peer).toMatchObject({ ok: true, held: false })
    expect(await first).toMatchObject({ ok: true, result: { delivered: true, targetSessionId: SID_C } })
    expect(await asked2).toMatchObject({ ok: true, result: { duplicate: true } })
    expect(w.delivered.map((d) => d.messageId)).toEqual(['qm-person-1'])
    expect(w.started).toHaveLength(1)
  })

  it('the person writes to a session whose start fails: started again with his message, or told as before', async () => {
    for (const again of [{ ok: true as const }, { ok: false as const, reason: 'this host resumed that session moments ago' }]) {
      const g = gated({ ok: false, reason: 'the CLI did not start' })
      const w = world({ resume: async (n) => (n > 1 ? again : g.start()) })
      const peer = send(w, { to: TASK_C, text: 'x' })
      await reachedOne(w)
      const his = w.host.deliverHuman(JHOME, SID_C, 'hello', 'qm-person-1', { person: true })
      await nextTurn()
      g.end()
      expect(await peer).toMatchObject({ ok: true, held: true })
      expect(await his).toMatchObject(again.ok ? { ok: true, result: { resumed: true } } : { ok: false, error: { code: 'not_running' } })
      expect(w.started).toHaveLength(2)
    }
  })
})

it('the person\'s message asked again while its own first try starts the session: written once', async () => {
  const g = gated()
  const w = world({ resume: g.start })
  const his = () => w.host.deliverHuman(JHOME, SID_C, 'hello', 'qm-person-1', { person: true })
  const first = his()
  await reachedOne(w)
  const again = his()
  await nextTurn()
  g.end()
  expect(await first).toMatchObject({ ok: true, result: { resumed: true } })
  expect(await again).toMatchObject({ ok: true, result: { duplicate: true } })
  expect([w.started.length, w.delivered.length]).toEqual([1, 0])
})

it('the log of a start that failed carries a code, never the error\'s words', async () => {
  const lines: Array<Record<string, unknown>> = []
  for (const [r, code] of [[{ ok: false, reason: 'cannot open /home/dev/acme', code: 'start_failed' }, 'start_failed'], [{ ok: false, reason: 'cannot open /home/dev/acme' }, 'needs_leader']] as const) {
    const w = world({ resume: async () => r, log: (msg, meta) => { if (msg.includes('could not be started')) lines.push(meta) } })
    await WAYS[1]!.send(w, { to: TASK_C, text: 'x' })
    expect(lines.pop()).toEqual({ home: JHOME, from: SID_B, to: SID_C, code })
  }
})
