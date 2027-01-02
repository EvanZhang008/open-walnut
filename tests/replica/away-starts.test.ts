/**
 * A task's start by this host's own `walnut` calls while the Mac is away
 * (replica/away-starts.ts; a message is away-sends.ts's, tests/replica/away-sends*.test.ts):
 * the start only where the task would run (its project's default host is this host, or it has
 * a session here), the live session brake, and a daemon that cannot start it. A device never
 * gets these answers: its row answers needs_leader before the handler (route-table.ts).
 * Only a task this host's journal made starts here alone (the Mac adopts no other's session),
 * a start's session id comes from its op id (a retry is the same start), concurrent starts
 * each take a slot of the brake before they start, and one start of a task runs at a time
 * (held before the task's sessions are read). The mode meets the Mac's start-mode ceiling
 * (start-ceiling.ts): a session starts work at most as loose as its own mode, and a plugin job only
 * its host's daemon vouched for goes uncapped.
 */
import { writeOpId } from '../../src/lib/op-call-id.js'
import { describe, expect, it, vi } from 'vitest'
import * as fs from 'node:fs'
import * as path from 'node:path'
import type { Request, Response } from 'express'
import { awayStarts, frameAsCaller, startSessionId, startsPrimaryTasks, type AwayStartsDeps } from '../../src/replica/away-starts.js'
import { parseWalnutMessage } from '../../src/core/peers/walnut-message-tag.js'
import type { ReplicaWrite, ReplicaWriteResult } from '../../src/replica/dispatch.js'
import type { PortAnswer, WriteActor, WritePort } from '../../src/replica/write-port.js'
import { noStartHere } from '../../src/replica/start-core.js'
import { awayStartCaller, replicaStartCaller, type StartCallerDeps } from '../../src/replica/start-ceiling.js'
import { UNPROVEN_NOTE, applyStartModeCeiling } from '../../src/core/sessions/delegated-mode.js'
import { holdRelayJob, _clearRelayJobsForTesting } from '../../src/core/plugin-jobs/job-caller.js'
import { getSelfCallToken, setSelfApiRoot } from '../../src/lib/self-api-root.js'
import { hostOrigin } from '../../src/lib/caller-origin.js'
import type { IncomingMessage } from 'node:http'

const HOST = 'devbox'
const JOB: WriteActor = { kind: 'plugin-job', plugin: 'acme', job: 'sync' }

const SID_1 = startSessionId('op-1', 't1')
/** The job's own daemon vouched for it (its in-process token): no ceiling, as on the Mac. */
const VOUCHED: StartCallerDeps = { sessionMode: async () => undefined, vouchedJob: () => ({ plugin: 'acme', job: 'sync', host: HOST }) }
/** A session of each mode (an unknown one reads none). */
const SESSIONS: StartCallerDeps = { sessionMode: async (sid) => ({ 'sess-default': 'default', 'sess-bypass': 'bypass', 'sess-plan': 'plan' } as Record<string, string>)[sid], vouchedJob: () => null }
const asSession = (sid: string): Partial<AwayStartsDeps> => ({ actorOf: () => ({ kind: 'session', sid }), startCaller: SESSIONS })

function harness(over: Partial<AwayStartsDeps> = {}, o: { start?: ReplicaWriteResult; live?: number; gate?: Promise<void>; submit?: ReplicaWriteResult } = {}) {
  const calls: Array<{ cmd: string; params: Record<string, unknown> }> = []
  /** follower.op writes (a start kept for the Mac: keepForMac). */
  const submits: Array<{ op: string; args: Record<string, unknown>; actor?: object }> = []
  const sends: Array<{ sid: string; text: string; framed?: boolean; handOff?: Record<string, unknown> }> = []
  const writeOf = (opId: string): ReplicaWrite => ({
    opId, away: 'host-write', raw: Buffer.from(''),
    submit: vi.fn(async (op: string, args: Record<string, unknown>, _base?: unknown, actor?: object) => {
      submits.push({ op, args, ...(actor ? { actor } : {}) })
      return o.submit as ReplicaWriteResult
    }),
    call: async (cmd, params) => {
      calls.push({ cmd, params })
      if (o.gate) await o.gate
      return o.start ?? { kind: 'applied', reply: { sid: params.sid } }
    },
  })
  const port = {
    send: async (_w: ReplicaWrite, sid: string, text: string, _m?: string, opts?: { framed?: boolean; handOff?: Record<string, unknown> }): Promise<PortAnswer> => {
      sends.push({ sid, text, framed: opts?.framed, ...(opts?.handOff ? { handOff: opts.handOff } : {}) })
      return { answered: false, status: 202, body: { delivered: true, messageId: 'qm-1', offline: true } }
    },
  } as unknown as WritePort
  const tasks: Record<string, Record<string, unknown>> = {
    t1: { id: 't1', title: 'Sync the board', project: 'Acme' },
    t2: { id: 't2', title: 'Elsewhere', project: 'Marina' },
    t3: { id: 't3', title: 'Has a session here', project: 'Marina' },
    t4: { id: 't4', title: 'Made on the Mac', project: 'Acme' },
    t5: { id: 't5', title: 'Also made here', project: 'Acme' },
  }
  const deps: AwayStartsDeps = {
    port, actorOf: () => JOB, hostKey: HOST,
    task: async (id) => (tasks[id] ? { ...tasks[id], id } as never : null),
    capabilities: () => ['replica-ops-v1', 'follower-gateway-v1'],
    request: async () => ({ ok: true, sessions: Array.from({ length: o.live ?? 0 }, (_, i) => ({ sid: `s${i}`, state: 'idle' })) }),
    sessionsOfTask: async (id) => (id === 't3' ? [{ sid: 'sid-3', host: HOST, startedAt: '2026-11-18T00:00:00Z' }] : []),
    projectMeta: async (p) => (p === 'Acme' ? { default_host: HOST, default_cwd: '/work/acme' } : { default_host: 'other-box' }),
    madeHere: (id) => id !== 't4',
    sessionExists: (task) => `Task "${task.title ?? ''}" is already started or starting.`,
    liveLimit: () => 4,
    freshStart: async () => ({ mode: 'default', modeNamed: false, context: 'ctx for __WALNUT_ROUTINE_TASK_ID__' }),
    frame: async (text) => `[framed] ${text}`,
    startCaller: VOUCHED,
    started: vi.fn(),
    log: () => {},
    ...over,
  }
  const handler = awayStarts(deps)
  async function post(path: string, body: Record<string, unknown>, opId = 'op-1', headers: Record<string, string> = {}): Promise<{ status: number; body: any }> {
    return new Promise((resolve, reject) => {
      const req = { method: 'POST', path, body, replicaWrite: writeOf(opId), headers } as unknown as Request
      let status = 0
      const res = {
        headersSent: false,
        setHeader: () => {},
        status(s: number) { status = s; return this },
        json(b: unknown) { resolve({ status, body: b }); return this },
      } as unknown as Response
      handler(req, res, () => reject(new Error('passed on')))
    })
  }
  return { post, calls, sends, submits, deps }
}

describe('a session\'s start this host cannot run, of a task it made: kept for the Mac (2026-12-03)', () => {
  const kept: ReplicaWriteResult = { kind: 'applied', reply: { ok: true, queued: true, offline: true, kind: 'start-asked', seq: 7, opId: 'op-1' } }

  it('a task whose project runs elsewhere: journaled as task_start with its start settings, answered 202 kept_for_mac', async () => {
    const h = harness(asSession('sess-default'), { submit: kept })
    const r = await h.post('/v1/tasks/t2/start', { message: 'go', cwd: '/work/marina', cwd_chosen: true, no_workspace: true })
    expect(r).toEqual({ status: 202, body: {
      taskId: 't2', started: false, kept_for_mac: true, offline: true,
      kept_why: 'This task\'s project runs its sessions on another machine; starting it needs your Mac',
    } })
    // The op's own arguments (cwd_chosen is the op's mark, never an argument; no mode named, none
    // kept: an implied mode stays implied); nothing started here.
    expect(h.submits).toEqual([{ op: 'task_start', args: { id: 't2', message: 'go', cwd: '/work/marina', workspace: false }, actor: { kind: 'session', sid: 'sess-default' } }])
    expect(h.calls).toEqual([])
  })

  it('a field only the Mac takes, another host, another engine: kept the same way', async () => {
    for (const body of [{ message: 'go', user_request: 'Please run it now' }, { message: 'go', host: 'mac' }, { message: 'go', engine: 'codex' }]) {
      const h = harness(asSession('sess-default'), { submit: kept })
      const r = await h.post('/v1/tasks/t1/start', body)
      expect(r.status, JSON.stringify(body)).toBe(202)
      expect(r.body.kept_for_mac).toBe(true)
      expect(h.submits).toHaveLength(1)
    }
  })

  it('keeps the unproven mark and a mode only as named (passed by the ceiling): the Mac starts it under the same ceiling', async () => {
    // A session its daemon could not prove, naming a bypass sibling's sid, asks with no mode: the mark
    // goes, no mode (the Mac's ceiling gives it the outside caller's, as online).
    const unproven = harness(asSession('sess-bypass'), { submit: kept })
    const r = await unproven.post('/v1/tasks/t2/start', { message: 'go' }, 'op-1', { 'x-walnut-caller-unproven': '1' })
    expect(r.status).toBe(202)
    expect(unproven.submits[0]!.args).toEqual({ id: 't2', message: 'go', unproven: true })
    const named = harness(asSession('sess-bypass'), { submit: kept })
    expect((await named.post('/v1/tasks/t2/start', { message: 'go', mode: 'plan' }, 'op-1', { 'x-walnut-caller-unproven': '1' })).status).toBe(202)
    expect(named.submits[0]!.args).toEqual({ id: 't2', message: 'go', mode: 'plan', unproven: true })
    // Asking for bypass as an unproven caller is refused here, before anything is kept.
    const loose = harness(asSession('sess-bypass'), { submit: kept })
    expect((await loose.post('/v1/tasks/t2/start', { message: 'go', mode: 'bypass' }, 'op-1', { 'x-walnut-caller-unproven': '1' })).status).toBeGreaterThanOrEqual(400)
    expect(loose.submits).toEqual([])
    // A proven bypass session keeps what it asked for, unmarked.
    const proven = harness(asSession('sess-bypass'), { submit: kept })
    expect((await proven.post('/v1/tasks/t2/start', { message: 'go', mode: 'bypass' })).status).toBe(202)
    expect(proven.submits[0]!.args).toEqual({ id: 't2', message: 'go', mode: 'bypass' })
  })

  it('the create\'s thread rides a kept start as its thread, and is no field a start here refuses', async () => {
    const mac = harness(asSession('sess-default'), { submit: kept })
    expect((await mac.post('/v1/tasks/t2/start', { message: 'go', create_thread: 'th-0123456789ab' })).status).toBe(202)
    expect(mac.submits[0]!.args).toMatchObject({ thread: 'th-0123456789ab' })
    const here = harness(asSession('sess-default'), { submit: kept })
    expect((await here.post('/v1/tasks/t1/start', { message: 'go', create_thread: 'th-0123456789ab' })).status).toBe(200)
    expect(here.submits).toEqual([])
  })

  it('a daemon or Mac that does not keep it (older: needs_leader): the refusal as before', async () => {
    const h = harness(asSession('sess-default'), { submit: { kind: 'refused', code: 'needs_leader', message: 'task_start needs your Mac', detail: { why: 'not_queueable' } } })
    const r = await h.post('/v1/tasks/t2/start', { message: 'go' })
    expect(r.status).toBe(503)
    expect(r.body.error).toMatchObject({ code: 'needs_leader', why: 'task_runs_elsewhere' })
  })

  it('never for a task made on the Mac, a plugin job\'s start, or a start this host runs itself', async () => {
    const mac = harness(asSession('sess-default'), { submit: kept })
    expect((await mac.post('/v1/tasks/t4/start', { message: 'go' })).body.error).toMatchObject({ code: 'needs_leader', why: 'task_made_on_mac' })
    const job = harness({}, { submit: kept })
    expect((await job.post('/v1/tasks/t2/start', { message: 'go' })).body.error).toMatchObject({ code: 'needs_leader', why: 'task_runs_elsewhere' })
    const here = harness(asSession('sess-default'), { submit: kept })
    expect((await here.post('/v1/tasks/t1/start', { message: 'go' })).status).toBe(200)
    expect([...mac.submits, ...job.submits, ...here.submits]).toEqual([])
  })
})

describe('away starts', () => {
  it('a task of a project whose default host is this host starts here from the plain-session template', async () => {
    const h = harness()
    const r = await h.post('/v1/tasks/t1/start', { message: 'go' })
    expect(r).toEqual({ status: 200, body: { taskId: 't1', sessionId: SID_1, started: true, offline: true } })
    expect(h.calls).toEqual([{ cmd: 'follower.start', params: expect.objectContaining({
      run: 'task', sid: SID_1, taskId: 't1', title: 'Sync the board', cwd: '/work/acme', mode: 'default', modeNamed: false,
      context: 'ctx for __WALNUT_ROUTINE_TASK_ID__', taskToken: '__WALNUT_ROUTINE_TASK_ID__', firstMessage: '[framed] go', host: HOST, actor: JOB,
    }) }])
    // Shown here at once: a message right after the start finds the session on this host.
    expect(h.deps.started).toHaveBeenCalledWith({ sid: SID_1, taskId: 't1', cwd: '/work/acme', mode: 'default', title: 'Sync the board', project: 'Acme' })
  })

  it('a task this host did not make (made on the Mac) never starts here alone: the Mac would not adopt its session', async () => {
    const h = harness()
    const r = await h.post('/v1/tasks/t4/start', { message: 'go' })
    expect(r.status).toBe(503)
    expect(r.body.error).toMatchObject({ code: 'needs_leader', why: 'task_made_on_mac' })
    expect(h.calls).toEqual([])
    // One that already has its session here still continues it, wherever it was made.
    const has = harness({ madeHere: () => false })
    expect((await has.post('/v1/tasks/t3/start', { message: 'more' })).body).toMatchObject({ sessionId: 'sid-3', continued: true })
  })

  it('a start\'s session id comes from its op id: the same call asked again is the same start', async () => {
    expect(startSessionId('op-1', 't1')).toBe(SID_1)
    expect(SID_1).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    expect(startSessionId('op-2', 't1')).not.toBe(SID_1)
    expect(startSessionId('op-1', 't5')).not.toBe(SID_1)
    // This replica restarted, or the caller resent after a lost answer: the session it started is
    // listed for the task, so nothing is sent or started again.
    const h = harness({ sessionsOfTask: async (id) => (id === 't1' ? [{ sid: SID_1, host: HOST, startedAt: '2026-11-18T00:00:00Z' }] : []) })
    const r = await h.post('/v1/tasks/t1/start', { message: 'go' })
    expect(r.body).toEqual({ taskId: 't1', sessionId: SID_1, started: true, offline: true, duplicate: true })
    expect(h.calls).toEqual([])
    expect(h.sends).toEqual([])
    // Not listed yet (the copy lags): the daemon gets the same id again, and starts one session per id.
    const lag = harness()
    await lag.post('/v1/tasks/t1/start', { message: 'go' })
    await lag.post('/v1/tasks/t1/start', { message: 'go' })
    expect(lag.calls.map((c) => c.params.sid)).toEqual([SID_1, SID_1])
  })

  it('a session the Mac recorded for the create and never started here is none: the create\'s own start makes the first', async () => {
    const recorded = async (id: string) => (id === 't4' ? [{ sid: 'sid-never-here', host: HOST, startedAt: '2026-11-18T00:00:00Z' }] : [])
    const h = harness({ sessionsOfTask: recorded, primaryTask: async () => null } as never)
    h.deps.port.send = (async () => ({ answered: false, status: 404, body: { error: { code: 'not_found' } } })) as never
    expect(await h.post('/v1/tasks/t4/start', { message: 'go', cwd: '/work/acme', with_create: true })).toMatchObject({ status: 200, body: { started: true, sessionId: startSessionId('op-1', 't4') } })
    expect(h.calls.map((c) => c.params.taskId)).toEqual(['t4'])
    // Any other start is no create's: the refusal stands, as its conversation may be there.
    expect((await h.post('/v1/tasks/t4/start', { message: 'go' }, 'op-2')).status).toBe(404)
    expect(h.calls).toHaveLength(1)
  })

  it('concurrent starts at the limit: each takes its slot before it starts, so only the ones that fit start', async () => {
    let open!: () => void
    const gate = new Promise<void>((r) => { open = r })
    const h = harness({}, { live: 3, gate })
    const a = h.post('/v1/tasks/t1/start', { message: 'go' }, 'op-a')
    const b = h.post('/v1/tasks/t5/start', { message: 'go' }, 'op-b')
    const second = await b
    expect(second.status).toBe(429)
    expect(second.body.error).toMatchObject({ code: 'throttled', why: 'live_limit' })
    open()
    expect((await a).status).toBe(200)
    expect(h.calls.map((c) => c.params.taskId)).toEqual(['t1'])
    // A start that ended gives its slot back.
    expect((await h.post('/v1/tasks/t5/start', { message: 'go' }, 'op-c')).status).toBe(200)
  })

  it('one start of a task at a time: held before its sessions are read, a second under another op id hears 409 and starts nothing', async () => {
    // The first start waits in its read of the task's sessions; the second comes in meanwhile.
    let open!: () => void
    const gate = new Promise<void>((r) => { open = r })
    let reads = 0
    const h = harness({ sessionsOfTask: async () => { if (reads++ === 0) await gate; return [] } })
    const first = h.post('/v1/tasks/t1/start', { message: 'go' }, 'op-a')
    const second = await h.post('/v1/tasks/t1/start', { message: 'go' }, 'op-b')
    expect(second).toEqual({ status: 409, body: { error: { code: 'session_exists', message: 'Task "Sync the board" is already started or starting.' }, existing_session_id: startSessionId('op-a', 't1') } })
    // The same op asked again is the same start: it goes on, and the daemon starts one session per id.
    const same = h.post('/v1/tasks/t1/start', { message: 'go' }, 'op-a')
    open()
    expect((await first).status).toBe(200)
    expect((await same).status).toBe(200)
    expect(h.calls.map((c) => c.params.sid)).toEqual([startSessionId('op-a', 't1'), startSessionId('op-a', 't1')])
    // Released with the start, also when it fails; another task is never held by it.
    const failing = harness({}, { start: { kind: 'refused', code: 'internal', message: 'spawn failed' } })
    expect((await failing.post('/v1/tasks/t1/start', { message: 'go' }, 'op-a')).status).toBe(503)
    expect((await failing.post('/v1/tasks/t1/start', { message: 'go' }, 'op-b')).status).toBe(503)
    expect(failing.calls).toHaveLength(2)
  })

  it('the brake reads this machine\'s memory only, never the Mac\'s copied setting (its local_live_limit, a 0 idle timeout)', () => {
    const src = fs.readFileSync(path.resolve(__dirname, '../../src/replica/away-starts.ts'), 'utf8')
    expect(src).toContain('liveLimit: () => memoryLiveLimit()')
    expect(src).not.toContain('localLiveLimit')
  })

  it('a retry right after a replica restart: the daemon already runs its session, so it is done, never held by the brake', async () => {
    // The overlay does not list the session yet; the daemon's own list names it, at the limit.
    const sessions = [SID_1, 's1', 's2', 's3'].map((sid) => ({ sid, state: 'working' }))
    const h = harness({ request: async () => ({ ok: true, sessions }) })
    const r = await h.post('/v1/tasks/t1/start', { message: 'go' })
    expect(r).toEqual({ status: 200, body: { taskId: 't1', sessionId: SID_1, started: true, offline: true, duplicate: true } })
    expect(h.calls).toEqual([])
  })

  it('the live count cannot be read: a retryable refusal that says nothing was started', async () => {
    const h = harness({ request: async () => { throw new Error('follower.sessions: timed out') } })
    const r = await h.post('/v1/tasks/t1/start', { message: 'go' })
    expect(r.status).toBe(429)
    expect(r.body.error).toMatchObject({ code: 'throttled', why: 'live_count_unread', retryAfter: 5 })
    expect(r.body.error.message).toContain('nothing was started')
    expect(h.calls).toEqual([])
  })

  it('a first start alone only while this host\'s journal still holds the create (one the Mac took may have been refused there)', () => {
    const src = fs.readFileSync(path.resolve(__dirname, '../../src/replica/away-starts.ts'), 'utf8')
    expect(src).toContain('madeHere: (taskId) => o.away.overlay.createPending(taskId)')
    expect(src).not.toContain('createdTaskIds')
  })

  it('a start that fails gives its slot back', async () => {
    const h = harness({}, { live: 3, start: { kind: 'refused', code: 'internal', message: 'spawn failed' } })
    expect((await h.post('/v1/tasks/t1/start', { message: 'go' }, 'op-a')).status).toBe(503)
    expect((await h.post('/v1/tasks/t5/start', { message: 'go' }, 'op-b')).status).toBe(503)
    expect(h.calls).toHaveLength(2)
  })

  it('a task that runs elsewhere needs the Mac, with why', async () => {
    const h = harness()
    expect((await h.post('/v1/tasks/t2/start', { message: 'go' })).body.error).toMatchObject({ code: 'needs_leader', why: 'task_runs_elsewhere' })
    expect((await h.post('/v1/tasks/t1/start', { message: 'go', host: 'other-box' })).body.error).toMatchObject({ why: 'task_runs_elsewhere' })
    expect((await h.post('/v1/tasks/t1/start', { message: 'go', expect_reply: true })).body.error).toMatchObject({ why: 'start_needs_mac', fields: ['expect_reply'] })
    expect(h.calls).toEqual([])
  })

  it('asking for no reply asks nothing of the Mac: it starts here', async () => {
    const h = harness()
    expect((await h.post('/v1/tasks/t1/start', { message: 'go', expect_reply: false })).status).toBe(200)
    expect(h.calls).toHaveLength(1)
  })

  it('a start that names this machine goes before the project\'s default machine', async () => {
    const h = harness()
    const r = await h.post('/v1/tasks/t2/start', { message: 'go', host: HOST, cwd: '/work/marina' })
    expect(r).toMatchObject({ status: 200, body: { taskId: 't2', started: true } })
    expect(h.calls).toEqual([{ cmd: 'follower.start', params: expect.objectContaining({ taskId: 't2', host: HOST, cwd: '/work/marina' }) }])
    // The project's folder is on its own machine: with none named here, there is no folder to start in.
    expect((await harness().post('/v1/tasks/t2/start', { message: 'go', host: HOST })).body.error).toMatchObject({ why: 'no_folder', message: expect.stringContaining('on this host') })
  })

  it('a session\'s start that continues a session here hands its work on with the message, as the Mac\'s start route does', async () => {
    const h = harness(asSession('sess-caller'))
    await h.post('/v1/tasks/t3/start', { message: 'stake the tomatoes', thread: 'th-0a1b2c3d4e5f' }, 'op-st-1')
    await h.post('/v1/tasks/t3/start', { message: 'tie the vines', thread_handed: true, hands_on: 'rq-0a0a0a0a0a0a' }, 'op-st-2')
    await h.post('/v1/tasks/t3/start', { message: 'pick the beans' }, 'op-st-3')
    expect(h.sends.map((x) => x.handOff)).toEqual([
      { thread: 'th-0a1b2c3d4e5f', asks: true, by: 'sess-caller' },
      // thread_handed: its create handed a thread on already.
      { handsOn: true, by: 'sess-caller' },
      { asks: true, by: 'sess-caller' },
    ])
    // A plugin job's start keeps no Threads: none.
    const job = harness()
    await job.post('/v1/tasks/t3/start', { message: 'more', thread: 'th-0a1b2c3d4e5f' })
    expect(job.sends[0]!.handOff).toBeUndefined()
  })

  it('a task with its session here continues it: the message goes to that session, which is watched again', async () => {
    const continued = vi.fn()
    const h = harness({ continued })
    const r = await h.post('/v1/tasks/t3/start', { message: 'more' })
    expect(r.body).toMatchObject({ taskId: 't3', sessionId: 'sid-3', continued: true })
    expect(h.sends).toEqual([{ sid: 'sid-3', text: '[framed] more', framed: true }])
    expect(h.calls).toEqual([])
    // Its turn reaches the console and its task's readers, however long it sat idle.
    expect(continued).toHaveBeenCalledWith('sid-3')
  })

  it('the brake: this host runs its live session limit, so the start is refused for now and says why', async () => {
    const h = harness({}, { live: 4 })
    const r = await h.post('/v1/tasks/t1/start', { message: 'go' })
    expect(r.status).toBe(429)
    expect(r.body.error).toMatchObject({ code: 'throttled', why: 'live_limit', retryAfter: 60 })
    expect(h.calls).toEqual([])
  })

  it('the brake never hides what the Mac started here just before it went away: its session, or "it may have started"', async () => {
    const full = (said: Record<string, unknown>) => {
      const asked: Array<Record<string, unknown>> = []
      const h = harness({ request: async (cmd, params) => {
        if (cmd === 'follower.sessions') return { ok: true, sessions: Array.from({ length: 4 }, (_, i) => ({ sid: `s${i}`, state: 'idle' })) }
        asked.push({ cmd, ...params })
        return said
      } })
      return { h, asked }
    }
    const ran = full({ ok: true, sid: 'sid-led', taskId: 't1', duplicate: true })
    expect(await ran.h.post('/v1/tasks/t1/start', { message: 'go' })).toEqual({ status: 200, body: { taskId: 't1', sessionId: 'sid-led', started: true, offline: true, duplicate: true } })
    expect(ran.asked).toEqual([expect.objectContaining({ cmd: 'follower.start', run: 'task', check: true, started: true, taskId: 't1', opId: 'op-1' })])
    expect(ran.h.deps.started).toHaveBeenCalledWith(expect.objectContaining({ sid: 'sid-led', taskId: 't1' }))
    const unsure = full({ ok: false, errorKind: 'start_unconfirmed', error: 'follower.start: Your Mac may have started it' })
    expect(await unsure.h.post('/v1/tasks/t1/start', { message: 'go' })).toMatchObject({ status: 504, body: { error: { code: 'start_unconfirmed', message: 'Your Mac may have started it' } } })
    // Nothing of it ran, or an older daemon that only checks: the brake.
    expect(await full({ ok: true, sid: 'x', checked: true }).h.post('/v1/tasks/t1/start', { message: 'go' })).toMatchObject({ status: 429 })
    for (const x of [ran, unsure]) expect(x.h.calls).toEqual([])
  })

  it('a start the Mac may have made shows its session here; the same one asked again hears the same, never a message', async () => {
    const h = harness({}, { start: { kind: 'refused', code: 'start_unconfirmed', message: 'this may be that start', detail: { sessionId: 'sid-led', taskId: 't1' } } })
    const first = await h.post('/v1/tasks/t1/start', { message: 'go' }, 'op-again')
    expect(first).toMatchObject({ status: 504, body: { error: { code: 'start_unconfirmed' } } })
    expect(h.deps.started).toHaveBeenCalledWith(expect.objectContaining({ sid: 'sid-led', taskId: 't1' }))
    expect(await h.post('/v1/tasks/t1/start', { message: 'go' }, 'op-again')).toEqual(first)
    expect([h.calls.length, h.sends]).toEqual([1, []])
  })

  it('the words of a call\'s start go into the session under the call\'s own message id', async () => {
    const ids: unknown[] = []
    const h = harness({ port: { send: async (_w: unknown, _sid: string, _text: string, messageId?: string) => { ids.push(messageId); return { answered: false, status: 202, body: {} } } } as never })
    await h.post('/v1/tasks/t3/start', { message: 'more' }, writeOpId('oc-gardenbed0001', 'POST', '/v1/tasks/t3/start', 0))
    await h.post('/v1/tasks/t3/start', { message: 'more' }, 'op-minted')
    expect(ids).toEqual(['qm-host-gardenbed0001', undefined])
  })

  it('a daemon that cannot start a task here, and an older Mac\'s refusal from the daemon, need the Mac', async () => {
    const old = harness({ capabilities: () => ['replica-ops-v1'] })
    expect((await old.post('/v1/tasks/t1/start', { message: 'go' })).body.error).toMatchObject({ code: 'needs_leader', why: 'daemon_needs_upgrade' })
    const olderMac = harness({}, { start: { kind: 'refused', code: 'needs_leader', message: 'your Mac runs an older Walnut', detail: { why: 'mac_too_old' } } })
    const r = await olderMac.post('/v1/tasks/t1/start', { message: 'go' })
    expect(r.status).toBe(503)
    expect(r.body.error).toMatchObject({ code: 'needs_leader', why: 'mac_too_old' })
  })

  it('a device never starts or sends here', async () => {
    const h = harness({ actorOf: () => ({ kind: 'device', deviceId: 'd1' }) })
    expect((await h.post('/v1/tasks/t1/start', { message: 'go' })).body.error).toMatchObject({ code: 'needs_leader' })
    expect(h.calls).toEqual([])
  })

  describe('the Mac\'s start-mode ceiling', () => {
    const REFUSED = 'A default session cannot start a task in bypass mode. Change the caller\'s mode first.'

    it('a default session asking bypass: the Mac\'s 403 with its words, final, and nothing sent to the daemon', async () => {
      const h = harness(asSession('sess-default'))
      const r = await h.post('/v1/tasks/t1/start', { message: 'go', mode: 'bypass' })
      expect(r).toEqual({ status: 403, body: { error: { code: 'bad_request', message: REFUSED } } })
      expect(h.calls).toEqual([])
      // Also on a task whose session runs here: the ceiling comes before anything else, as on the Mac.
      expect((await h.post('/v1/tasks/t3/start', { message: 'more', mode: 'bypass' })).status).toBe(403)
      expect(h.sends).toEqual([])
    })

    it('a default session naming no mode, its project defaulting to bypass: started in default, named', async () => {
      const h = harness({ ...asSession('sess-default'), freshStart: async () => ({ mode: 'bypass', modeNamed: true, context: 'ctx' }) })
      expect((await h.post('/v1/tasks/t1/start', { message: 'go' })).status).toBe(200)
      expect(h.calls[0]!.params).toMatchObject({ mode: 'default', modeNamed: true })
      expect(h.deps.started).toHaveBeenCalledWith(expect.objectContaining({ mode: 'default' }))
      // The engine's own setting would be bypass: the mode is still named, so the CLI never falls to it.
      const engine = harness({ ...asSession('sess-default'), freshStart: async () => ({ mode: 'bypass', modeNamed: false, context: 'ctx' }) })
      await engine.post('/v1/tasks/t1/start', { message: 'go' })
      expect(engine.calls[0]!.params).toMatchObject({ mode: 'default', modeNamed: true })
      // A stricter session gives its own mode, as the Mac's task start does.
      const plan = harness({ ...asSession('sess-plan'), freshStart: async () => ({ mode: 'bypass', modeNamed: true, context: 'ctx' }) })
      await plan.post('/v1/tasks/t1/start', { message: 'go' })
      expect(plan.calls[0]!.params).toMatchObject({ mode: 'plan', modeNamed: true })
    })

    it('a bypass session asking bypass starts in bypass; naming none, the project\'s own default stands', async () => {
      const h = harness(asSession('sess-bypass'))
      expect((await h.post('/v1/tasks/t1/start', { message: 'go', mode: 'bypass' })).status).toBe(200)
      expect(h.calls[0]!.params).toMatchObject({ mode: 'bypass', modeNamed: true })
      const none = harness({ ...asSession('sess-bypass'), freshStart: async () => ({ mode: 'accept', modeNamed: false, context: 'ctx' }) })
      await none.post('/v1/tasks/t1/start', { message: 'go' })
      expect(none.calls[0]!.params).toMatchObject({ mode: 'accept', modeNamed: false })
    })

    it('a session whose mode cannot be read is a default one (fail closed)', async () => {
      for (const sessionMode of [async () => undefined, async () => { throw new Error('copy unreadable') }]) {
        const deps = { actorOf: () => ({ kind: 'session' as const, sid: 'sess-unknown' }), startCaller: { sessionMode, vouchedJob: () => null } }
        const asks = harness(deps)
        expect(await asks.post('/v1/tasks/t1/start', { message: 'go', mode: 'bypass' })).toEqual({ status: 403, body: { error: { code: 'bad_request', message: REFUSED } } })
        const none = harness({ ...deps, freshStart: async () => ({ mode: 'bypass', modeNamed: true, context: 'ctx' }) })
        await none.post('/v1/tasks/t1/start', { message: 'go' })
        expect(none.calls[0]!.params).toMatchObject({ mode: 'default', modeNamed: true })
      }
    })

    it('a plugin job its daemon vouched for starts in bypass; one it did not (or another job\'s token) is an outside caller', async () => {
      const vouched = harness()
      expect((await vouched.post('/v1/tasks/t1/start', { message: 'go', mode: 'bypass' })).status).toBe(200)
      expect(vouched.calls[0]!.params).toMatchObject({ mode: 'bypass', modeNamed: true })
      for (const vouchedJob of [() => null, () => ({ plugin: 'acme', job: 'other', host: HOST })]) {
        const h = harness({ startCaller: { sessionMode: async () => undefined, vouchedJob } })
        const r = await h.post('/v1/tasks/t1/start', { message: 'go', mode: 'bypass' })
        expect(r).toEqual({ status: 403, body: { error: { code: 'bad_request', message: REFUSED } } })
        expect(h.calls).toEqual([])
      }
    })

    it('the start\'s words of a vouched job are its App\'s job, as on the Mac; an unvouched one stays an automation', async () => {
      const frames: Array<{ text: string; job: unknown }> = []
      const frame: AwayStartsDeps['frame'] = async (text, actor, job) => { frames.push({ text, job: job ?? null }); return frameAsCaller(text, actor, async () => null, job) }
      const vouched = harness({ frame })
      expect((await vouched.post('/v1/tasks/t1/start', { message: 'go' })).status).toBe(200)
      const first = parseWalnutMessage(String(vouched.calls[0]!.params.firstMessage))!
      expect(first.attrs).toMatchObject({ from: 'acme job sync (App)', host: HOST, app: 'true' })
      // A start into the session it already has here is the same job's message.
      expect((await vouched.post('/v1/tasks/t3/start', { message: 'more' })).status).toBe(200)
      expect(parseWalnutMessage(vouched.sends[0]!.text)!.attrs.from).toBe('acme job sync (App)')
      expect(frames.map((f) => f.job)).toEqual([{ plugin: 'acme', job: 'sync', host: HOST }, { plugin: 'acme', job: 'sync', host: HOST }])
      for (const vouchedJob of [() => null, () => ({ plugin: 'acme', job: 'other', host: HOST })]) {
        const h = harness({ frame, startCaller: { sessionMode: async () => undefined, vouchedJob } })
        expect((await h.post('/v1/tasks/t1/start', { message: 'go' })).status).toBe(200)
        expect(parseWalnutMessage(String(h.calls[0]!.params.firstMessage))!.attrs).toMatchObject({ from: 'automation: plugin job acme/sync', anonymous: 'true' })
      }
    })

    // The host's daemon could not prove the session sid (src/lib/caller-unproven.ts): this replica's
    // own self-calls for the relayed call carry the mark, and the caller is an outside one.
    it('a call marked unproven is an outside caller, even naming a bypass session\'s sid or a vouched job', async () => {
      const UNPROVEN = { 'x-walnut-caller-unproven': '1' }
      const h = harness(asSession('sess-bypass'))
      // The leader's words, its note on the unproven caller included (delegated-mode.ts capStartMode).
      expect(await h.post('/v1/tasks/t1/start', { message: 'go', mode: 'bypass' }, 'op-1', UNPROVEN)).toEqual({ status: 403, body: { error: { code: 'bad_request', message: `${REFUSED} ${UNPROVEN_NOTE}` } } })
      expect(h.calls).toEqual([])
      const none = harness({ ...asSession('sess-bypass'), freshStart: async () => ({ mode: 'bypass', modeNamed: true, context: 'ctx' }) })
      expect((await none.post('/v1/tasks/t1/start', { message: 'go' }, 'op-1', UNPROVEN)).status).toBe(200)
      expect(none.calls[0]!.params).toMatchObject({ mode: 'default', modeNamed: true })
      // The same session without the mark keeps its own ceiling.
      expect((await harness(asSession('sess-bypass')).post('/v1/tasks/t1/start', { message: 'go', mode: 'bypass' }, 'op-2')).status).toBe(200)
      // The vouched job's token counts for nothing beside the mark.
      expect((await harness().post('/v1/tasks/t1/start', { message: 'go', mode: 'bypass' }, 'op-1', UNPROVEN)).status).toBe(403)
      // Before the actor: a device carrying it caps only itself.
      expect(await awayStartCaller({ headers: UNPROVEN } as unknown as IncomingMessage, { kind: 'device', deviceId: 'd1' }, SESSIONS)).toEqual({ kind: 'external' })
    })

    it('a device is the person: no ceiling (it still starts nothing here, needs_leader above)', async () => {
      const caller = await awayStartCaller({ headers: {} } as IncomingMessage, { kind: 'device', deviceId: 'd1' }, SESSIONS)
      expect(caller).toEqual({ kind: 'person' })
      expect(applyStartModeCeiling(caller, 'bypass')).toBe('bypass')
    })

    it('the real read: only this replica\'s own self-call carrying the relay\'s token for that job is vouched', () => {
      setSelfApiRoot('http://127.0.0.1:45998', { credential: true })
      try {
        const token = holdRelayJob({ plugin: 'acme', job: 'sync' }, HOST)!
        const headers = (over: Record<string, string> = {}) => ({
          authorization: `Bearer ${getSelfCallToken()}`, 'x-walnut-caller-sid': 'external', 'x-walnut-origin': hostOrigin(HOST),
          'x-walnut-plugin-id': 'acme', 'x-walnut-plugin-job': 'sync', 'x-walnut-caller-job': token, ...over,
        })
        // Every port of a host replica is a tunnel port: the socket proves nothing, the self-call does.
        const req = (h: Record<string, string>) => ({ headers: h, socket: { remoteAddress: '10.0.0.9' } }) as unknown as IncomingMessage
        expect(replicaStartCaller.vouchedJob(req(headers()))).toEqual({ plugin: 'acme', job: 'sync', host: HOST })
        expect(replicaStartCaller.vouchedJob(req(headers({ authorization: 'Bearer forged' })))).toBeNull()
        expect(replicaStartCaller.vouchedJob(req(headers({ 'x-walnut-caller-job': 'made-up' })))).toBeNull()
        expect(replicaStartCaller.vouchedJob(req(headers({ 'x-walnut-caller-sid': 'sess-1' })))).toBeNull()
        expect(replicaStartCaller.vouchedJob(req(headers({ 'x-walnut-origin': hostOrigin('other-box') })))).toBeNull()
        expect(replicaStartCaller.vouchedJob(req(headers({ 'x-walnut-plugin-job': 'other' })))).toBeNull()
      } finally {
        setSelfApiRoot(null)
        _clearRelayJobsForTesting()
      }
    })
  })
})

describe('the start check beside a start under way (start-core.ts noStartHere)', () => {
  it('a start the process manager does not list yet takes its place: nothing is promised until it ends', async () => {
    let open = () => {}
    const h = harness({}, { live: 3, gate: new Promise<void>((r) => { open = r }) })
    const check = () => noStartHere({
      ...h.deps, liveLimit: () => 4, port: { createRefusal: async () => null },
      request: async (cmd, params, ms) => (cmd === 'follower.start' ? { ok: true } : h.deps.request(cmd, params, ms)),
    }, JOB)
    expect(await check()).toBeNull()
    const under = h.post('/v1/tasks/t1/start', { message: 'go' })
    await vi.waitFor(() => expect(h.calls).toHaveLength(1))
    expect(await check()).toEqual({ passing: true, reason: expect.stringContaining('already runs 4 live sessions, its limit (4)') })
    open()
    expect(await under).toMatchObject({ status: 200 })
    expect(await check()).toBeNull()
  })
})

/** A task the Mac made, placed on this host: with the switch and the daemon's word, the daemon is asked to start it (providers/start-given-core.ts). */
describe('a task the Mac made itself, with the experiment that lets its other machines start it', () => {
  const given: Partial<AwayStartsDeps> = { takesPrimaryTasks: async () => true, primaryTask: async () => null }

  it('a job\'s start asks the daemon as one of the Mac\'s tasks, with the job\'s own mode, words and session id', async () => {
    const h = harness({ ...given, frame: async (text, actor, job) => `${(job as { plugin?: string } | null)?.plugin}/${(actor as { job?: string }).job}: ${text}` })
    expect(await h.post('/v1/tasks/t4/start', { message: 'Row 3 is dry', mode: 'bypass' }, 'op-4')).toMatchObject({ status: 200, body: { sessionId: startSessionId('op-4', 't4'), started: true } })
    expect(h.calls).toEqual([{ cmd: 'follower.start', params: expect.objectContaining({
      run: 'task', sid: startSessionId('op-4', 't4'), taskId: 't4', primaryTask: true, mode: 'bypass', modeNamed: true, host: HOST, actor: JOB, firstMessage: 'acme/sync: Row 3 is dry',
    }) }])
    // The same call again names the same session, which the daemon starts once; one of this host's own says nothing of the Mac.
    await h.post('/v1/tasks/t4/start', { message: 'Row 3 is dry' }, 'op-4')
    expect(h.calls[1]!.params.sid).toBe(h.calls[0]!.params.sid)
    await h.post('/v1/tasks/t1/start', { message: 'go' })
    expect(h.calls[2]!.params).not.toHaveProperty('primaryTask')
  })

  it('refused by the companion, or the companion silent: its words, and nothing is kept', async () => {
    for (const why of ['start_not_given', 'given_to_host', 'task_kept_private', 'copy_behind']) {
      const h = harness({ ...given, ...asSession('sess-bypass') }, { start: { kind: 'refused', code: 'needs_leader', message: `no: ${why}`, detail: { why, nothingStarted: true } } })
      const r = await h.post('/v1/tasks/t4/start', { message: 'go' })
      expect(r).toMatchObject({ status: 503, body: { error: { code: 'needs_leader', why, message: `no: ${why}` } } })
      expect(h.submits).toEqual([])
    }
  })

  it('one placed on another machine, and the switch off: refused before the daemon is asked; off, with today\'s answer', async () => {
    const away = harness({ ...given, projectMeta: async () => ({ default_host: 'newdev' }) })
    expect((await away.post('/v1/tasks/t4/start', { message: 'go' })).body.error.why).toBe('task_runs_elsewhere')
    const off = await harness({ takesPrimaryTasks: async () => false, primaryTask: async () => null }).post('/v1/tasks/t4/start', { message: 'go' })
    expect(off).toEqual(await harness().post('/v1/tasks/t4/start', { message: 'go' }))
    expect([...away.calls, ...away.submits]).toEqual([])
  })

  it('a daemon that cannot ask the companion, or the switch off: this host starts none', async () => {
    const on = async () => true
    expect(await startsPrimaryTasks(['task-start-v1', 'start-given-v1'], on)).toBe(true)
    for (const older of [['task-start-v1'], [], null]) expect(await startsPrimaryTasks(older, on)).toBe(false)
    expect(await startsPrimaryTasks(['start-given-v1'], async () => false)).toBe(false)
  })

  it('its session is on another machine: never a second one. The words say how to reach it; off, as before', async () => {
    const on = (host: string | null): Partial<AwayStartsDeps> => ({ sessionsOfTask: async () => [{ sid: 's-1', host, startedAt: '2026-11-18T00:00:00Z' }] })
    const words = async (over: Partial<AwayStartsDeps>) => {
      const h = harness(over)
      const r = await h.post('/v1/tasks/t4/start', { message: 'go' })
      expect(r.body.error.why).toBe('task_runs_elsewhere')
      expect([...h.calls, ...h.submits]).toEqual([])
      return r.body.error.message as string
    }
    expect(await words({ ...given, ...on('newdev') })).toMatch(/session on newdev.*task_send/)
    for (const mac of [null, 'local', '__local__']) expect(await words({ ...given, ...on(mac) })).toMatch(/session on your Mac.*waits for your Mac/)
    expect(await words(on('newdev'))).toBe('This task\'s session runs on another machine; starting it needs your Mac.')
  })
})
