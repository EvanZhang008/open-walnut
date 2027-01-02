/**
 * The follower entry (follower-entry-core.ts): what this host's own Walnut server asks its
 * daemon, as plain functions of (home, params). Both daemon twins call it (the source twin
 * inlines its text), so each case runs on the imported function and on its rebuilt text.
 * Each function is checked with the leader live, the leader away, and a daemon that no
 * longer owns its directory.
 */
import { turnEndOf } from '../../src/providers/turn-moves-core.js'
import { describe, expect, it } from 'vitest'
import { createFollowerEntry, type FollowerEntryDeps } from '../../src/providers/follower-entry-core.js'
import type { HostStartAnswer, HostStartPlan } from '../../src/providers/host-start-core.js'

const HOME = '/home/marina/.open-walnut'
const QUIET = 30_000

type Factory = typeof createFollowerEntry
const rebuilt = new Function('__name', '"use strict"; return ' + createFollowerEntry.toString())((f: unknown) => f) as Factory
const FACTORIES: Array<[string, Factory]> = [['imported', createFollowerEntry], ['rebuilt from text', rebuilt]]

const plan: HostStartPlan = {
  sid: 'sid-new', taskId: 'task-1', mode: 'default', cwd: '/w', message: 'hello', args: ['--x'],
  record: { kind: 'session', sid: 'sid-new', taskId: 'task-1', host: 'h', cwd: '/w' },
} as unknown as HostStartPlan

function rig(over: { live?: boolean; owner?: boolean; handover?: boolean; backup?: boolean } = {}) {
  const calls: Array<[string, ...unknown[]]> = []
  /** `waits`: a session whose records the primary leaves here until its task reaches it. */
  const st = { waits: undefined as string | undefined, live: over.live ?? false, owner: over.owner ?? true, handover: over.handover ?? false, backup: over.backup ?? false }
  const owners = new Map<string, string>([['sid-a', HOME]])
  const firsts = new Map<string, Promise<HostStartAnswer>>()
  const pendings: Array<Record<string, unknown>> = []
  let noteOk = true
  const ok = (result: unknown) => ({ ok: true as const, result })
  const deps = {
    fs: { statSync: () => ({ mtime: new Date(Date.UTC(2026, 10, 1)) }) },
    leaderBook: {
      recordOf: (h: string) => (h === HOME ? { walnutId: 'w-1', epoch: 3, holder: 'primary', backup: null } : null),
      primaryAgeMs: () => (st.live ? 1_000 : QUIET + 1),
      heardSinceBoot: () => true,
      backupLead: () => (st.backup ? { epoch: 4 } : null),
    },
    offline: {
      journalStats: () => ({ drainable: 2, records: 2 }),
      sessionsOf: (h: string) => (h === HOME ? { host: 'h', asOf: 'now', sessions: [{ sid: 'sid-a' }, { sid: 'sid-b' }, { sid: 'sid-c' }] } : null),
      ownerOf: (sid: string) => owners.get(sid),
      sessionStops: () => new Map([['sid-b', { id: 's-1', at: '2026-11-01T00:00:00.000Z', by: 'agent', how: 'session' }]]),
      pendingHandover: (_h: string, sid?: string) => st.handover || (sid !== undefined && sid === st.waits),
      deliverHuman: async (...a: unknown[]) => { calls.push(['deliverHuman', ...a]); return ok({ messageId: 'qm-1' }) },
      handleFollowerPeer: async (...a: unknown[]) => { calls.push(['peer', ...a]); return ok({ sent: true }) },
      handleFollowerWaiting: async (_h: string, req: Record<string, unknown>) => {
        calls.push(['op', req])
        return req.op === 'bad' ? { ok: false, error: { code: 'queue_full', message: 'full', detail: { n: 1 }, retryAfterMs: 50 } } : ok({ seq: 7 })
      },
      followerTriggers: (h: string, id: unknown) => ({ home: h, id }),
      followerTriggerTest: async () => ({ ok: false, error: { code: 'bad_request', message: 'no check' } }),
      pendingFor: (h: string, since: unknown) => ({ home: h, since }),
      taskStarted: () => null,
      checkTaskStart: (...a: unknown[]) => { calls.push(['checkTaskStart', ...a]); return { ok: true } },
      checkSession: (...a: unknown[]) => { calls.push(['checkSession', ...a]); return { ok: true } },
      noteSessionWaiting: async (...a: unknown[]) => { calls.push(['noteSessionWaiting', ...a]); return noteOk ? ok({ seq: 9 }) : { ok: false, error: { code: 'journal_unwritable', message: 'no room' } } },
      noteSession: (...a: unknown[]) => { calls.push(['noteSession', ...a]); return noteOk ? ok({ seq: 1 }) : { ok: false, error: { code: 'journal_unwritable', message: 'no room' } } },
      noteRoutineTask: () => ok({}),
    },
    hostStart: {
      firstStart: (_h: string, sid: string) => firsts.get(sid) ?? null,
      precheck: () => null,
      plan: () => ({ ok: true, plan }),
      planTask: () => ({ ok: true, plan }),
      once: (_h: string, sid: string, run: () => Promise<HostStartAnswer>) => { const p = run(); firsts.set(sid, p); return p },
      begin: () => () => { calls.push(['released']) },
      holdPending: (_h: string, e: Record<string, unknown>) => { pendings.push(e) },
      releasePending: (h: string, sid: string) => { calls.push(['releasePending', h, sid]) },
      pendingStarts: () => [{ home: HOME, sid: 'sid-cut', record: { taskId: 'task-9' }, opId: 'op-9', at: 0 }],
    },
    primarySocketOpen: () => st.live,
    followerLinked: () => true,
    bridgeLink: () => ({ config: { enabled: true, url: 'wss://companion.example/bridge' }, adapter: {} }),
    settingsOf: () => ({ s: 1 }),
    reportServer: (...a: unknown[]) => { calls.push(['report', ...a]) },
    offlineAnswers: () => ({ total: 0 }),
    triggerAnswer: async (link: unknown) => (link === 'ws-1' ? ok({ delivered: true }) : { ok: false, code: 'wrong_socket', message: 'not that socket' }),
    takeoverMs: 60_000,
    quietMs: QUIET,
    ownsDir: () => st.owner,
    session: (sid: string) => (sid === 'sid-b' ? { state: 'dead', jsonlPath: '/b.jsonl' } : sid === 'sid-a' ? { state: 'running', jsonlPath: '/s.jsonl', foldState: { turnActive: true }, pendingCtrl: { reqId: 'r1', toolName: 'Bash', request: { subtype: 'can_use_tool', input: { c: 1 } } } } : undefined),
    sidTaken: (sid: string) => sid === 'sid-used',
    ran: (sid: string) => sid === 'sid-cut',
    answerPermission: async (...a: unknown[]) => { calls.push(['answerPermission', ...a]); return { ok: true as const, allow: true } },
    turnMoves: { endOf: turnEndOf, of: (sid: string) => (sid === 'sid-a' ? [{ at: '2026-11-01T00:00:00.000Z', state: 'working' as const }] : []) },
    sessionControl: {
      stop: async (...a: unknown[]) => { calls.push(['stopSession', ...a]); return ok({ stopped: true }) },
      interrupt: async (...a: unknown[]) => { calls.push(['interruptSession', ...a.slice(0, 2), (a[4] as () => unknown)()]); return ok({ interrupted: true }) },
      spoke: (...a: unknown[]) => { calls.push(['spoke', ...a]) },
    },
    spawn: async (...a: unknown[]) => { calls.push(['spawn', ...a]) },
    stop: (sid: string) => { calls.push(['stop', sid]) },
    randomHex: () => 'abcd',
    log: () => {},
  } as unknown as FollowerEntryDeps<string>
  return { deps, calls, st, owners, pendings, failNotes: () => { noteOk = false } }
}

describe.each(FACTORIES)('follower entry (%s)', (_name, make) => {
  it('the leader answers only inside the quiet window and once heard since boot; a handover keeps the journal the writer', () => {
    const live = rig({ live: true })
    const e = make(live.deps)
    expect(e.primaryAnswers(HOME)).toBe(true)
    expect(e.mayWrite(HOME)).toBe(false)
    expect(e.quietWithFollower(HOME)).toBe(false)
    live.st.handover = true
    expect(e.mayWrite(HOME)).toBe(true)
    const away = make(rig().deps)
    expect(away.primaryAnswers(HOME)).toBe(false)
    expect(away.mayWrite(HOME)).toBe(true)
    expect(away.quietWithFollower(HOME)).toBe(true)
  })

  it('the leader answers again and one session\'s records wait there: that session alone goes on being answered here', async () => {
    const live = rig({ live: true })
    const e = make(live.deps)
    live.st.waits = 'sid-a'
    expect([e.mayWrite(HOME), e.mayWrite(HOME, 'sid-b'), e.mayWrite(HOME, 'sid-a')]).toEqual([false, false, true])
    const write = (sid: string) => e.op(HOME, { op: 'task_update', args: { id: 't1' }, actor: { kind: 'session', sid }, opId: 'op-1' })
    expect(await write('sid-a')).toMatchObject({ ok: true })
    expect(await write('sid-b')).toMatchObject({ ok: false, extra: { errorKind: 'leader_answers' } })
    expect(await e.op(HOME, { op: 'task_update', args: {}, actor: { kind: 'device', name: 'phone' }, opId: 'op-2' })).toMatchObject({ ok: false, extra: { errorKind: 'leader_answers' } })
    expect(await e.send(HOME, { sid: 'sid-a', text: 'Go on' })).toMatchObject({ ok: true })
    expect(await e.send(HOME, { sid: 'sid-b', text: 'Go on' })).toMatchObject({ ok: false, extra: { errorKind: 'leader_answers' } })
    expect(await e.peer(HOME, { kind: 'live', fromSessionId: 'sid-a' })).toMatchObject({ ok: true })
    expect(await e.peer(HOME, { kind: 'live', fromSessionId: 'sid-b' })).toMatchObject({ ok: false, extra: { errorKind: 'leader_answers' } })
  })

  it('view: the leader record, the windows, the companion origin and the journal line; null for a Walnut it does not know', () => {
    const e = make(rig({ live: true }).deps)
    expect(e.view('/other')).toBeNull()
    expect(e.view(HOME)).toMatchObject({
      walnutId: 'w-1', home: HOME, epoch: 3, primaryConnected: true, takeoverMs: 60_000, quietMs: QUIET,
      bridge: { connected: true, companion: 'https://companion.example' }, settings: { s: 1 },
      journal: { drainable: 2 }, drainablePending: 2, offlineAnswers: { total: 0 },
    })
  })

  it('sessions: the copy with what runs here now (state, prompt, last activity)', () => {
    const e = make(rig().deps)
    expect(e.sessions('/other')).toEqual({ host: '', asOf: null, sessions: [] })
    const out = e.sessions(HOME) as { sessions: Array<Record<string, unknown>> }
    expect(out.sessions[0]).toMatchObject({ sid: 'sid-a', state: 'working', prompt: { requestId: 'r1', toolName: 'Bash', input: { c: 1 } }, lastActiveAt: '2026-11-01T00:00:00.000Z' })
    expect(out.sessions[0]!.moves).toEqual([{ at: '2026-11-01T00:00:00.000Z', state: 'working' }])
    // The stop that stands over it, and nothing of a turn that was never folded here.
    expect(out.sessions[1]).toEqual({ sid: 'sid-b', state: 'stopped', lastActiveAt: '2026-11-01T00:00:00.000Z', stop: { id: 's-1', at: '2026-11-01T00:00:00.000Z', by: 'agent', how: 'session' } })
    // One this process manager does not know: no state at all, never "stopped".
    expect(out.sessions[2]).toEqual({ sid: 'sid-c' })
  })

  it('sessions: one of another engine is told as its worker says it, and that it was the worker that said it', () => {
    const r = rig()
    const as = (live: unknown) => {
      r.deps.session = ((sid: string) => (sid === 'sid-c' ? live : undefined)) as typeof r.deps.session
      return (make(r.deps).sessions(HOME) as { sessions: Array<Record<string, unknown>> }).sessions[2]
    }
    const worker = { worker: true, state: 'running', jsonlPath: '/c.acp.jsonl' }
    expect(as({ ...worker, foldState: { turnActive: true }, pendingCtrl: { reqId: 'perm-1', request: { subtype: 'can_use_tool' } } })).toMatchObject({ state: 'working', worker: true, prompt: { requestId: 'perm-1' } })
    expect(as({ ...worker, foldState: { turnActive: false, lastResult: { isError: false, aborted: true } } })).toMatchObject({ state: 'idle', lastTurn: 'interrupted', worker: true })
    expect(as({ ...worker, state: 'dead' })).toMatchObject({ state: 'stopped', worker: true })
  })

  it('sessions: how the last turn ended, and nothing where the fold does not know', () => {
    const r = rig(), session = r.deps.session
    for (const [lastResult, lastTurn] of [
      [{ isError: false, aborted: false }, 'completed'], [{ isError: false, aborted: true }, 'interrupted'], [{ isError: true, aborted: false }, 'failed'],
      [{ isError: false }, undefined], [null, undefined],
    ] as const) {
      r.deps.session = ((sid: string) => { const s = session(sid); return s && { ...s, foldState: { turnActive: false, lastResult } } }) as typeof session
      const [a] = (make(r.deps).sessions(HOME) as { sessions: Array<Record<string, unknown>> }).sessions
      expect([a!.state, a!.lastTurn], JSON.stringify(lastResult)).toEqual(['idle', lastTurn])
    }
  })

  it('send and permission: refused while the leader answers and for another Walnut\'s session; delivered while it is away', async () => {
    const live = make(rig({ live: true }).deps)
    expect(await live.send(HOME, { sid: 'sid-a', text: 'hi' })).toEqual({ ok: false, error: 'follower.send: your Mac answers again; write through it', extra: { errorKind: 'leader_answers' } })
    const r = rig()
    const away = make(r.deps)
    expect(await away.send(HOME, { sid: 'sid-x', text: 'hi' })).toEqual({ ok: false, error: 'follower.send: not a session of this Walnut on this host', extra: { errorKind: 'not_found' } })
    expect(await away.send(HOME, { sid: 'sid-a', text: 'hi', messageId: 'qm-1' })).toEqual({ ok: true, result: { delivered: true, messageId: 'qm-1' } })
    expect(r.calls).toContainEqual(['deliverHuman', HOME, 'sid-a', 'hi', 'qm-1', { threadId: undefined, person: undefined }])
    // Every call names its op id; only a send that says so has it on its record (the leader's ledger then knows the call).
    await away.send(HOME, { sid: 'sid-a', text: 'once', messageId: 'qm-4', opId: 'op-1' })
    await away.send(HOME, { sid: 'sid-a', text: 'once', messageId: 'qm-5', opId: 'op-2', ownOpId: true })
    expect(r.calls.filter((c) => c[3] === 'once').map((c) => (c[5] as { opId?: unknown }).opId)).toEqual([undefined, 'op-2'])
    // A Follow up's thread goes on to the record (offline-host-core.ts checks its shape).
    await away.send(HOME, { sid: 'sid-a', text: 'and more', messageId: 'qm-2', threadId: 'th-0a1b2c3d4e5f', person: true })
    expect(r.calls).toContainEqual(['deliverHuman', HOME, 'sid-a', 'and more', 'qm-2', { threadId: 'th-0a1b2c3d4e5f', person: true }])
    // And the box of the card it was typed in (threads_box_input), checked where the record is written.
    await away.send(HOME, { sid: 'sid-a', text: 'how deep?', messageId: 'qm-3', threadId: 'th-0a1b2c3d4e5f', person: true, threadRe: 'tm-0a1b2c3d4e5f', threadReAt: '2026-12-07T09:01:00.000Z' })
    expect(r.calls).toContainEqual(['deliverHuman', HOME, 'sid-a', 'how deep?', 'qm-3', { threadId: 'th-0a1b2c3d4e5f', person: true, threadRe: 'tm-0a1b2c3d4e5f', threadReAt: '2026-12-07T09:01:00.000Z' }])
    expect(await away.permission(HOME, { sid: 'sid-a', requestId: 'r1', allow: true })).toEqual({ ok: true, result: { status: 'resolved', requestId: 'r1', allow: true } })
    expect(r.calls.find((c) => c[0] === 'answerPermission')?.[3]).toBe('follower.permission')
  })

  it('a stop and an interrupt: of this Walnut\'s session here, while the leader is away; a person\'s words end the wait of theirs', async () => {
    for (const action of ['stop', 'interrupt']) {
      expect(await make(rig({ live: true }).deps).control(HOME, { sid: 'sid-a', action })).toMatchObject({ ok: false, extra: { errorKind: 'leader_answers' } })
      expect(await make(rig().deps).control(HOME, { sid: 'sid-x', action })).toMatchObject({ ok: false, extra: { errorKind: 'not_found' } })
    }
    const r = rig()
    const e = make(r.deps)
    const cmd = { sid: 'sid-a', action: 'stop', stopRequestId: 's-1' }
    expect(await e.control(HOME, cmd)).toEqual({ ok: true, result: { stopped: true } })
    expect(await e.control(HOME, { sid: 'sid-a', action: 'interrupt' })).toEqual({ ok: true, result: { interrupted: true } })
    expect(r.calls).toEqual([['stopSession', HOME, 'sid-a', cmd, 'follower.control'], ['interruptSession', HOME, 'sid-a', null]])
    expect(await e.control(HOME, { sid: 'sid-a', action: 'mode' })).toMatchObject({ ok: false, extra: { errorKind: 'bad_request' } })
    await e.send(HOME, { sid: 'sid-a', text: 'an agent\'s words' })
    await e.send(HOME, { sid: 'sid-a', text: 'their words', person: true })
    expect(r.calls.filter((c) => c[0] === 'spoke')).toEqual([['spoke', HOME, 'sid-a']])
  })

  it('op: the leader first, then the directory owner, then the journal; a refusal keeps its kind, detail and retry', async () => {
    expect(await make(rig({ live: true }).deps).op(HOME, { op: 'task_update' })).toMatchObject({ ok: false, extra: { errorKind: 'leader_answers' } })
    expect(await make(rig({ owner: false }).deps).op(HOME, { op: 'task_update' })).toEqual({
      ok: false, error: 'follower.op: this Walnut server no longer owns its directory', extra: { errorKind: 'journal_unwritable', detail: { why: 'not_owner' } },
    })
    const r = rig()
    const e = make(r.deps)
    expect(await e.op(HOME, { op: 'task_update', args: { id: 't' }, actor: 'me', opId: 'o1', base: 2, extra: 'dropped' })).toEqual({ ok: true, result: { seq: 7 } })
    expect(r.calls).toContainEqual(['op', { op: 'task_update', args: { id: 't' }, actor: 'me', opId: 'o1', base: 2 }])
    expect(await e.op(HOME, { op: 'bad' })).toEqual({ ok: false, error: 'follower.op: full', extra: { errorKind: 'queue_full', detail: { n: 1 }, retryAfterMs: 50 } })
  })

  it('peer: an online message passes whoever leads; a hold goes to a leading companion; the owner check holds', async () => {
    const live = rig({ live: true })
    expect(await make(live.deps).peer(HOME, { online: true })).toEqual({ ok: true, result: { sent: true } })
    expect(await make(rig({ live: true }).deps).peer(HOME, {})).toMatchObject({ ok: false, extra: { errorKind: 'leader_answers' } })
    expect(await make(rig({ backup: true }).deps).peer(HOME, { kind: 'hold' })).toMatchObject({ ok: false, extra: { errorKind: 'needs_leader', detail: { why: 'companion_leads' } } })
    expect(await make(rig({ owner: false }).deps).peer(HOME, {})).toMatchObject({ ok: false, extra: { errorKind: 'journal_unwritable' } })
  })

  it('triggers, trigger test, pending, report and a trigger delivery answer', async () => {
    const r = rig({ live: true })
    const e = make(r.deps)
    expect(e.triggers(HOME, { triggerId: 'tr-1' })).toEqual({ home: HOME, id: 'tr-1' })
    expect(e.pending(HOME, { sinceSeq: 4 })).toEqual({ home: HOME, since: 4 })
    expect(await e.triggerTest(HOME, {})).toEqual({ ok: false, error: 'follower.trigger.test: no check', extra: { errorKind: 'bad_request' } })
    e.report(HOME, { up: true })
    expect(r.calls).toContainEqual(['report', HOME, { up: true }])
    expect(await e.triggerDeliver('ws-1', {})).toEqual({ ok: true, result: { delivered: true } })
    expect(await e.triggerDeliver('ws-2', {})).toEqual({ ok: false, error: 'follower.trigger.deliver: not that socket', extra: { errorKind: 'wrong_socket' } })
  })

  it('start: refused while the leader answers or the dir is not ours; a used sid is taken; check runs the checks only', async () => {
    expect(await make(rig({ live: true }).deps).start(HOME, { sid: 's' })).toEqual({ ok: false, error: 'follower.start: your Mac answers again; start the ask through it', extra: { errorKind: 'leader_answers' } })
    expect(await make(rig({ owner: false }).deps).start(HOME, { sid: 's' })).toMatchObject({ ok: false, extra: { errorKind: 'journal_unwritable' } })
    const e = make(rig().deps)
    expect(await e.start(HOME, { sid: 'sid-used' })).toEqual({ ok: false, error: 'follower.start: that session id is taken on this host', extra: { errorKind: 'bad_request', ran: true } })
    expect(await e.start(HOME, { sid: 'sid-a' })).toEqual({ ok: true, result: { sid: 'sid-a', duplicate: true } })
    expect(await e.start(HOME, { sid: 'sid-new', check: true })).toEqual({ ok: true, result: { sid: 'sid-new', checked: true } })
  })

  it('start: a task the leader made is no plain start: a door that never asked the companion is refused, and nothing runs', async () => {
    const { deps, calls } = rig()
    const entry = createFollowerEntry(deps)
    const cmd = { walnutId: 'w-1', sid: 'sid-new', taskId: 'task-9', message: 'Go', primaryTask: true }
    expect(await entry.start(HOME, cmd)).toMatchObject({ ok: false, extra: { errorKind: 'needs_leader', detail: { why: 'task_made_on_mac' } } })
    expect(calls.some(([c]) => c === 'spawn')).toBe(false)
  })

  it('start: a check says how many records are still to come, the task\'s own create too; the start itself asks as a write', async () => {
    const r = rig()
    const e = make(r.deps)
    await e.start(HOME, { sid: 'sid-1', check: true })
    await e.start(HOME, { sid: 'sid-2', check: true, run: 'task' })
    await e.start(HOME, { sid: 'sid-3', check: true, run: 'task', unmade: true })
    await e.start(HOME, { sid: 'sid-4', run: 'task' })
    const ahead = r.calls.filter((c) => String(c[0]).startsWith('check')).map((c) => [c[0], c[2], c[5]])
    expect(ahead.slice(0, 3)).toEqual([['checkSession', 'sid-1', 1], ['checkTaskStart', 'sid-2', 1], ['checkTaskStart', 'sid-3', 2]])
    expect(ahead.slice(3).map((c) => c[2])).toEqual(ahead.slice(3).map(() => undefined))
  })

  it('start: a session the leader started for the task is answered before any limit, and a check asks for it only by `started`', async () => {
    const r = rig()
    const offline = r.deps.offline as unknown as Record<string, unknown>
    offline.checkTaskStart = () => ({ ok: false, error: { code: 'needs_leader', message: 'this machine is full', detail: { why: 'machine_full' } } })
    offline.taskStarted = () => ({ ok: true, result: { sid: 'sid-led', taskId: 'task-1' } })
    const e = make(r.deps)
    const led = { ok: true, result: { sid: 'sid-led', taskId: 'task-1', duplicate: true } }
    expect(await e.start(HOME, { sid: 'sid-1', run: 'task', taskId: 'task-1' })).toEqual(led)
    expect(await e.start(HOME, { sid: 'sid-1', run: 'task', taskId: 'task-1', check: true, started: true })).toEqual(led)
    expect(await e.start(HOME, { sid: 'sid-1', run: 'task', taskId: 'task-1', check: true })).toMatchObject({ ok: false, extra: { errorKind: 'needs_leader' } })
    offline.taskStarted = () => ({ ok: false, error: { code: 'start_unconfirmed', message: 'it may have started' } })
    // `ran`: the companion that asked keeps no such start for the leader (leader-start-core.ts).
    expect(await e.start(HOME, { sid: 'sid-1', run: 'task', taskId: 'task-1' })).toEqual({ ok: false, error: 'follower.start: it may have started', extra: { errorKind: 'start_unconfirmed', ran: true } })
    expect(r.calls.filter((c) => c[0] === 'noteSessionWaiting')).toEqual([])
  })

  it('start: after the wait for a start of the leader\'s coming up here, who leads is asked again before anything is written', async () => {
    for (const moved of [true, false]) {
      const r = rig()
      let over = () => {}
      const coming = new Promise<null>((resolve) => { over = () => resolve(null) })
      let waits = 1
      Object.assign(r.deps, { oneStart: { leaderComing: () => (waits-- > 0 ? coming : null), engineStarted: () => undefined, hostStarts: () => () => {} } })
      const asked: number[] = []
      const led = () => { asked.push(r.pendings.length); return moved ? { ok: false as const, error: 'the lead moved', extra: { errorKind: 'needs_leader' } } : null }
      const going = make(r.deps).start(HOME, { sid: 'sid-new', run: 'task', taskId: 'task-1' }, { led })
      expect(asked).toEqual([])
      over()
      expect(await going).toMatchObject(moved ? { ok: false, error: 'the lead moved' } : { ok: true })
      expect([asked, r.pendings.length]).toEqual([[0], moved ? 0 : 1])
    }
  })

  it('start: the CLI runs, its record is journaled, the turn starts in the stream; a retry gets the first answer', async () => {
    const r = rig()
    const e = make(r.deps)
    const first = await e.start(HOME, { sid: 'sid-new', opId: 'op-1', actor: 'me' })
    expect(first).toEqual({ ok: true, result: { sid: 'sid-new', taskId: 'task-1', mode: 'default', cwd: '/w', messageId: 'qm-ask-abcd', seq: 9 } })
    expect(r.pendings).toEqual([{ sid: 'sid-new', record: plan.record, opId: 'op-1-session', actor: 'me' }])
    const order = r.calls.map((c) => c[0])
    expect(order.indexOf('spawn')).toBeLessThan(order.indexOf('noteSessionWaiting'))
    // Its first message goes with its id: the line that opens its turn is written with it, never after the answer.
    expect(r.calls).toContainEqual(['spawn', HOME, 'task-1', plan, 'qm-ask-abcd'])
    expect(order).toContain('released')
    expect(await e.start(HOME, { sid: 'sid-new' })).toEqual({ ok: true, result: { ...(first as { result: Record<string, unknown> }).result, duplicate: true } })
  })

  it('start: a record that is not kept stops the CLI and answers the refusal', async () => {
    const r = rig()
    r.failNotes()
    const e = make(r.deps)
    expect(await e.start(HOME, { sid: 'sid-new' })).toEqual({ ok: false, error: 'follower.start: no room', extra: { errorKind: 'journal_unwritable', ran: true } })
    expect(r.calls).toContainEqual(['stop', 'sid-new'])
  })

  it('recoverPendingAsks: a start whose CLI ran is journaled under its op id, one that cannot be is stopped; each is released', () => {
    const r = rig()
    make(r.deps).recoverPendingAsks()
    expect(r.calls).toContainEqual(['noteSession', HOME, { taskId: 'task-9' }, 'op-9', undefined])
    expect(r.calls).toContainEqual(['releasePending', HOME, 'sid-cut'])
    const bad = rig()
    bad.failNotes()
    make(bad.deps).recoverPendingAsks()
    expect(bad.calls).toContainEqual(['stop', 'sid-cut'])
    expect(bad.calls).toContainEqual(['releasePending', HOME, 'sid-cut'])
  })
})
