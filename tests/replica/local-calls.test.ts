/**
 * A host replica's answer to its host's own `walnut` calls (replica/local-calls.ts), through
 * the leader's own path (core/peers/gateway-answer.ts): the capability router runs once per
 * relay, a plugin job is named to it, a route's `needs_leader` goes back with that code (the
 * daemon then answers a session's call itself), and nothing runs while the Mac answers.
 * A full journal and the brake go back as their own retryable codes with the route's wait; a
 * big answer goes gzipped as the leader's does; and with no host key nothing runs at all.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { gunzipSync } from 'node:zlib'

const router = vi.hoisted(() => ({ calls: [] as unknown[][], answerBy: [] as Array<number | undefined>, outcome: { ok: true, result: { done: 1 } } as Record<string, unknown> }))
vi.mock('../../src/core/peers/capability-router.js', async () => {
  const { ambientAnswerBy } = await import('../../src/lib/answer-by.js')
  return {
    handleGatewayCapability: async (...args: unknown[]) => { router.calls.push(args); router.answerBy.push(ambientAnswerBy()); return router.outcome },
  }
})

import { CALL_LEFT_MS, START_LEFT_MS, createLocalCalls } from '../../src/replica/local-calls.js'
import { resetRelayedCallsForTest } from '../../src/core/peers/gateway-answer.js'

function setup(o: { leader?: boolean; hostKey?: string | null; caps?: string[] } = {}) {
  const sent: Array<Record<string, unknown>> = []
  const handle = createLocalCalls({
    request: async (cmd, params) => { sent.push({ cmd, ...params }); return { ok: true } },
    hostKey: o.hostKey === undefined ? 'devbox' : o.hostKey,
    capabilities: () => o.caps ?? ['caller-proof-v1'],
    leaderAnswers: () => o.leader === true,
  })
  return { handle, sent }
}

const event = (over: Record<string, unknown> = {}) => ({
  ev: 'gateway-request', relayId: 7, instanceId: 'inst-a', capability: 'tools.call', callerSid: 'sess-1',
  payload: { name: 'task_update', args: { id: 't1', tags: ['team:acme'] } }, ...over,
})

beforeEach(() => {
  router.calls = []
  router.outcome = { ok: true, result: { done: 1 } }
  resetRelayedCallsForTest()
})

describe('local calls', () => {
  it('runs the call through the capability router as this host\'s, and answers with gateway-result', async () => {
    const s = setup()
    await s.handle(event())
    expect(router.calls).toHaveLength(1)
    expect(router.calls[0]!.slice(0, 4)).toEqual(['tools.call', 'sess-1', { name: 'task_update', args: { id: 't1', tags: ['team:acme'] } }, 'devbox'])
    expect(s.sent).toEqual([{ cmd: 'gateway-result', relayId: 7, result: { done: 1 } }])
  })

  it('a plugin job is named to the router; a relay asked again runs once', async () => {
    const s = setup()
    await s.handle(event({ callerSid: 'external', caller: { kind: 'plugin-job', plugin: 'acme', job: 'sync' } }))
    await s.handle(event({ callerSid: 'external', caller: { kind: 'plugin-job', plugin: 'acme', job: 'sync' } }))
    expect(router.calls).toHaveLength(1)
    expect(router.calls[0]![5]).toEqual({ pluginJob: { plugin: 'acme', job: 'sync' } })
    expect(s.sent).toHaveLength(2)
  })

  it('an outside caller\'s read (no session, no job: a person\'s terminal on this host) runs through the router as the leader\'s does', async () => {
    // The daemon hands it over while this server answers (daemon-standalone.ts sendGatewayRequest, D2):
    // the router's anonymous `external` caller, the same op catalog and refusals the leader applies.
    router.outcome = { ok: true, result: { task: { id: 't1' } } }
    const s = setup()
    await s.handle(event({ callerSid: 'external', payload: { name: 'task_get', args: { id: 't1' } } }))
    expect(router.calls).toHaveLength(1)
    expect(router.calls[0]!.slice(0, 4)).toEqual(['tools.call', 'external', { name: 'task_get', args: { id: 't1' } }, 'devbox'])
    expect(router.calls[0]![5]).toEqual({})
    expect(s.sent).toEqual([{ cmd: 'gateway-result', relayId: 7, result: { task: { id: 't1' } } }])
  })

  it('a route\'s needs_leader goes back with that code, final: the caller\'s answer, never the daemon\'s own away answer', async () => {
    router.outcome = { ok: false, error: { code: 'internal', message: 'This needs your Mac', api: { status: 503, code: 'needs_leader' }, detail: { error: { why: 'fields' } } }, opStatus: 503 }
    const s = setup()
    await s.handle(event())
    expect(s.sent[0]).toMatchObject({ cmd: 'gateway-result', relayId: 7, errorCode: 'needs_leader', error: 'This needs your Mac', detail: { final: true } })
    // A plugin job's answer is final too (the daemon never hands it back).
    resetRelayedCallsForTest()
    const job = setup()
    await job.handle(event({ callerSid: 'external', caller: { kind: 'plugin-job', plugin: 'acme', job: 'sync' } }))
    expect(job.sent[0]).toMatchObject({ errorCode: 'needs_leader', detail: { final: true } })
  })

  it('while the Mac answers, a same-host send the daemon marked online runs (follower-peer-v1); nothing else does', async () => {
    const s = setup({ leader: true })
    const send = { name: 'task_send', args: { to: 't2', text: 'hi', messageId: 'qm-host-x' } }
    await s.handle(event({ online: true, payload: send }))
    expect(router.calls).toHaveLength(1)
    expect(s.sent[0]).toEqual({ cmd: 'gateway-result', relayId: 7, result: { done: 1 } })
    // Another op marked online, or a send not marked: refused before anything runs.
    await Promise.all([s.handle(event({ relayId: 8, online: true })), s.handle(event({ relayId: 9, payload: send }))])
    expect(router.calls).toHaveLength(1)
    expect(s.sent.slice(1)).toEqual([expect.objectContaining({ relayId: 8, errorCode: 'needs_leader' }), expect.objectContaining({ relayId: 9, errorCode: 'needs_leader' })])
  })

  it('while the Mac answers, a same-host send this server does not deliver goes to the Mac: an error, a give-up, too little time', async () => {
    const send = { name: 'task_send', args: { to: 't2', text: 'hi', messageId: 'qm-host-x' } }
    const outcomes: Array<Record<string, unknown>> = [
      { ok: false, error: { code: 'internal', message: 'This host could not do it.', api: { status: 500, code: 'internal' } }, opStatus: 500 },
      { ok: false, error: { code: 'internal', message: 'the journal could not be written', api: { status: 503, code: 'journal_unwritable' } }, opStatus: 503 },
      { ok: false, error: { code: 'internal', message: 'target resolves to the calling session itself', api: { status: 409, code: 'self_send' } }, opStatus: 409 },
    ]
    for (const outcome of outcomes) {
      resetRelayedCallsForTest()
      router.outcome = outcome
      const s = setup({ leader: true })
      await s.handle(event({ online: true, payload: send }))
      expect(s.sent[0]).toMatchObject({ cmd: 'gateway-result', relayId: 7, errorCode: 'needs_leader', detail: { why: 'server_delivers' } })
    }
    // Too little time left: refused before it runs, and the Mac's too.
    resetRelayedCallsForTest()
    const late = setup({ leader: true })
    await late.handle(event({ online: true, payload: send, answerInMs: CALL_LEFT_MS }))
    expect(late.sent[0]).toMatchObject({ relayId: 7, errorCode: 'needs_leader', detail: { why: 'server_delivers' } })
    // The daemon's brake is final, as handleLocal answered it; away, a failure stays what it is.
    resetRelayedCallsForTest()
    router.outcome = { ok: false, error: { code: 'internal', message: 'peer send throttled', api: { status: 429, code: 'throttled' }, retryAfterMs: 5_000 }, opStatus: 429 }
    const brake = setup({ leader: true })
    await brake.handle(event({ online: true, payload: send }))
    expect(brake.sent[0]).toMatchObject({ errorCode: 'throttled' })
    resetRelayedCallsForTest()
    router.outcome = outcomes[0]!
    const away = setup()
    await away.handle(event({ payload: send }))
    expect(away.sent[0]).toMatchObject({ errorCode: 'internal' })
  })

  it('while the Mac answers nothing runs: needs_leader', async () => {
    const s = setup({ leader: true })
    await s.handle(event())
    expect(router.calls).toEqual([])
    // Meant for the Mac: not final, so the daemon relays it there.
    expect(s.sent[0]).toMatchObject({ relayId: 7, errorCode: 'needs_leader', detail: { why: 'leader_answers' } })
    expect((s.sent[0]!.detail as { final?: unknown }).final).toBeUndefined()
  })

  it('a full journal, the live session brake and "it may have run" go back as their own codes, with the route\'s wait', async () => {
    for (const [code, status] of [['queue_full', 503], ['throttled', 429], ['hub_timeout', 504]] as const) {
      resetRelayedCallsForTest()
      router.outcome = { ok: false, error: { code: 'internal', message: `Walnut API error (${code}): this host already holds 5000 records`, api: { status, code }, retryAfterMs: 60_000 }, opStatus: status }
      const s = setup()
      await s.handle(event())
      expect(s.sent[0]).toMatchObject({ cmd: 'gateway-result', relayId: 7, errorCode: code, detail: { retryAfterMs: 60_000 } })
    }
  })

  it('a big answer goes gzipped to a daemon that reads it, a small one and an older daemon\'s plain', async () => {
    const big = { rows: Array.from({ length: 2000 }, (_, i) => ({ id: `task-${i}`, title: 'Sync the acme board' })) }
    router.outcome = { ok: true, result: big }
    const s = setup({ caps: ['caller-proof-v1', 'gateway-result-gz-v1'] })
    await s.handle(event())
    expect(s.sent[0]).not.toHaveProperty('result')
    expect(JSON.parse(gunzipSync(Buffer.from(String(s.sent[0]!.resultGz), 'base64')).toString('utf8'))).toEqual(big)
    resetRelayedCallsForTest()
    const old = setup()
    await old.handle(event())
    expect(old.sent[0]).toMatchObject({ result: big })
    expect(old.sent[0]).not.toHaveProperty('resultGz')
  })

  it('with no host key nothing runs: an empty key would act as the Mac\'s own origin', async () => {
    for (const hostKey of [null, '']) {
      const s = setup({ hostKey })
      await s.handle(event())
      expect(router.calls).toEqual([])
      expect(s.sent[0]).toMatchObject({ relayId: 7, errorCode: 'needs_leader', detail: { why: 'no_host_key' } })
      expect((s.sent[0]!.detail as { final?: unknown }).final).toBeUndefined()
    }
  })

  // A plugin job's call the daemon held while the Mac went quiet comes with little of its time
  // left: a start then would outlive the daemon's wait, and the job would hear "may have run".
  it('a call handed over with too little time left for its op is refused before anything runs, retryable', async () => {
    for (const [name, args] of [['task_start', { id: 't1' }], ['task_create', { title: 'x' }]] as const) {
      resetRelayedCallsForTest()
      router.calls = []
      const s = setup()
      await s.handle(event({ payload: { name, args }, answerInMs: START_LEFT_MS - 1_000 }))
      expect(router.calls, name).toEqual([])
      expect(s.sent[0]).toMatchObject({ relayId: 7, errorCode: 'hub_unreachable', detail: { why: 'too_little_time', retryAfterMs: 1_000 } })
      expect(String(s.sent[0]!.error)).toContain('nothing was done')
    }
    // The same time is enough for a plain write, and a placeholder create starts nothing.
    for (const payload of [{ name: 'task_update', args: { id: 't1' } }, { name: 'task_create', args: { title: 'x', record_only: true } }]) {
      resetRelayedCallsForTest()
      router.calls = []
      const s = setup()
      await s.handle(event({ payload, answerInMs: START_LEFT_MS - 1_000 }))
      expect(router.calls, payload.name).toHaveLength(1)
    }
    // Under the plain call's own need: refused too.
    const s = setup()
    await s.handle(event({ relayId: 8, answerInMs: CALL_LEFT_MS }))
    expect(s.sent[0]).toMatchObject({ relayId: 8, errorCode: 'hub_unreachable' })
  })

  it('runs within what the daemon still waits for; an older daemon that names none gets the hub timeout', async () => {
    router.answerBy = []
    const at = Date.now()
    const s = setup()
    await s.handle(event({ payload: { name: 'task_start', args: { id: 't1' } }, answerInMs: 15_000 }))
    resetRelayedCallsForTest()
    const old = setup()
    await old.handle(event({ relayId: 9, payload: { name: 'task_start', args: { id: 't1' } } }))
    expect(router.calls).toHaveLength(2)
    // Answered before the daemon's own timer: what is left, less a margin; the hub timeout (20 s) otherwise.
    expect(router.answerBy[0]! - at).toBeGreaterThan(13_000)
    expect(router.answerBy[0]! - at).toBeLessThan(15_000) // wall-clock-ok: answerBy is the deadline the code chose; time passing only lowers it
    expect(router.answerBy[1]! - at).toBeGreaterThan(19_000)
  })

  it('a trigger call naming a kept-local task\'s trigger: its own session\'s runs, any other caller\'s is refused before it runs, final; asked only away', async () => {
    const asked: Array<[string, string]> = []
    const sent: Array<Record<string, unknown>> = []
    let leader = false
    const handle = createLocalCalls({
      request: async (cmd, params) => { sent.push({ cmd, ...params }); return { ok: true } },
      hostKey: 'devbox', capabilities: () => ['caller-proof-v1'], leaderAnswers: () => leader,
      localTasks: async () => ({ tasks: new Set(['kept-task-0001']), sessions: new Set(['kept-session-0001']), taskOf: new Map([['kept-session-0001', 'kept-task-0001']]) }),
      // As away-triggers.ts keptTrigger answers: whose the trigger is, for the session that calls.
      keptTrigger: async (id, callerSid) => { asked.push([id, callerSid]); return id !== 'trig-kept-1' ? 'no' : callerSid === 'kept-session-0001' ? 'own' : 'other' },
    })
    const REFUSED = { errorCode: 'needs_leader', detail: { why: 'task_kept_local', final: true } }
    await handle(event({ payload: { name: 'trigger_delete', args: { id: 'trig-kept-1' } } }))
    expect(router.calls).toEqual([])
    expect(sent[0]).toMatchObject({ relayId: 7, ...REFUSED })
    expect(String(sent[0]!.error)).toMatch(/^that trigger is not this session's own/)
    await handle(event({ relayId: 8, payload: { name: 'trigger_delete', args: { id: 'trig-open-1' } } }))
    expect(router.calls).toHaveLength(1)
    // The kept task's own session: each op that names its own trigger runs through the router, as this host's.
    const own = [
      ['trigger_pause', { id: 'trig-kept-1' }], ['trigger_resume', { id: 'trig-kept-1' }], ['trigger_update', { id: 'trig-kept-1', every: '10m' }],
      ['trigger_test', { id: 'trig-kept-1', run: 'bash check.sh' }], ['trigger_delete', { id: 'trig-kept-1' }],
    ] as const
    for (const [i, [name, args]] of own.entries()) {
      await handle(event({ relayId: 20 + i, callerSid: 'kept-session-0001', payload: { name, args } }))
      expect(router.calls, name).toHaveLength(2 + i)
      expect(router.calls.at(-1)!.slice(0, 4), name).toEqual(['tools.call', 'kept-session-0001', { name, args }, 'devbox'])
      expect(sent.at(-1), name).toEqual({ cmd: 'gateway-result', relayId: 20 + i, result: { done: 1 } })
    }
    // Its other calls are as before: one that falls back on its own task is refused, its trigger_create too (held by the process manager).
    await handle(event({ relayId: 30, callerSid: 'kept-session-0001', payload: { name: 'trigger_create', args: { run: 'a', prompt: 'p', every: '5m', description: 'd' } } }))
    expect(sent.at(-1)).toMatchObject({ relayId: 30, ...REFUSED })
    expect(router.calls).toHaveLength(1 + own.length)
    // The leader answers: nothing changes, the call goes to it and whose the trigger is is not asked.
    const before = asked.length
    leader = true
    for (const [i, callerSid] of ['sess-1', 'kept-session-0001'].entries()) {
      await handle(event({ relayId: 50 + i, callerSid, payload: { name: 'trigger_pause', args: { id: 'trig-kept-1' } } }))
      expect(sent.at(-1)).toMatchObject({ relayId: 50 + i, errorCode: 'needs_leader', detail: { why: 'leader_answers' } })
    }
    expect(asked).toHaveLength(before)
    expect(asked.slice(0, 3)).toEqual([['trig-kept-1', 'sess-1'], ['trig-open-1', 'sess-1'], ['trig-kept-1', 'kept-session-0001']])
    expect(router.calls).toHaveLength(1 + own.length)
  })

  // Review of 2026-12-12: a read that failed read as "no kept-local task's trigger", so the call ran
  // and any session's pause, resume or delete could land on one. Not knowing is never "nobody's".
  it('whose the trigger is could not be read while a task is kept local: every by-id trigger op is refused before it runs, to be tried again, not final', async () => {
    const KEPT = { tasks: new Set(['kept-task-0001']), sessions: new Set(['kept-session-0001']), taskOf: new Map([['kept-session-0001', 'kept-task-0001']]) }
    const ops = [
      ['trigger_pause', { id: 'trig-kept-1' }], ['trigger_resume', { id: 'trig-kept-1' }], ['trigger_update', { id: 'trig-kept-1', every: '10m' }],
      ['trigger_test', { id: 'trig-kept-1', run: 'bash check.sh' }], ['trigger_delete', { id: 'trig-kept-1' }],
    ] as const
    const failing: Array<[string, Partial<Parameters<typeof createLocalCalls>[0]>]> = [
      ['the trigger read threw (the link went)', { keptTrigger: async () => { throw new Error('link down') } }],
      ['the trigger read could not tell', { keptTrigger: async () => 'unread' }],
      ['the list of kept ids could not be read', { localTasks: async () => { throw new Error('EIO: local-tasks.json') }, keptTrigger: async () => 'no' }],
    ]
    let relayId = 100
    for (const [label, over] of failing) {
      const sent: Array<Record<string, unknown>> = []
      const handle = createLocalCalls({
        request: async (cmd, params) => { sent.push({ cmd, ...params }); return { ok: true } },
        hostKey: 'devbox', capabilities: () => ['caller-proof-v1'], leaderAnswers: () => false,
        localTasks: async () => KEPT, ...over,
      })
      // Whoever calls: another session, and the kept task's own.
      for (const callerSid of ['sess-1', 'kept-session-0001']) {
        for (const [name, args] of ops) {
          await handle(event({ relayId: ++relayId, callerSid, payload: { name, args } }))
          const at = `${label}, ${callerSid}: ${name}`
          expect(sent.at(-1), at).toMatchObject({ cmd: 'gateway-result', relayId, errorCode: 'hub_unreachable', detail: { why: 'kept_trigger_unread', retryAfterMs: 1_000 } })
          expect((sent.at(-1)!.detail as { final?: unknown }).final, at).toBeUndefined()
          expect(String(sent.at(-1)!.error), at).toMatch(/could not read whose trigger that is.*nothing was done or changed\. Try again/)
        }
      }
      // Nothing ran: the router (the op and its route) was never reached.
      expect(router.calls, label).toEqual([])
      // A call that names no trigger by id is not held up by it.
      await handle(event({ relayId: ++relayId, payload: { name: 'trigger_list', args: {} } }))
      expect(sent.at(-1), label).toEqual({ cmd: 'gateway-result', relayId, result: { done: 1 } })
      router.calls = []
    }
    // Nothing kept local: a trigger read that failed is as before, the call runs.
    const sent: Array<Record<string, unknown>> = []
    const none = createLocalCalls({
      request: async (cmd, params) => { sent.push({ cmd, ...params }); return { ok: true } },
      hostKey: 'devbox', capabilities: () => ['caller-proof-v1'], leaderAnswers: () => false,
      localTasks: async () => ({ tasks: new Set<string>(), sessions: new Set<string>() }),
      keptTrigger: async () => { throw new Error('link down') },
    })
    for (const [i, [name, args]] of ops.entries()) {
      await none(event({ relayId: 200 + i, payload: { name, args } }))
      expect(sent.at(-1), name).toEqual({ cmd: 'gateway-result', relayId: 200 + i, result: { done: 1 } })
    }
    expect(router.calls).toHaveLength(ops.length)
  })

  // The gateway keeps the session id of a caller whose process it could not read and marks the call
  // `callerUnproven` (lib/caller-unproven.ts): it only claims the session, so it is never the task's own.
  it('a caller its host could not prove, naming the kept task\'s own session: its "own" trigger is refused as anyone else\'s, final; proven, it runs', async () => {
    const sent: Array<Record<string, unknown>> = []
    const handle = createLocalCalls({
      request: async (cmd, params) => { sent.push({ cmd, ...params }); return { ok: true } },
      hostKey: 'devbox', capabilities: () => ['caller-proof-v1'], leaderAnswers: () => false,
      localTasks: async () => ({ tasks: new Set(['kept-task-0001']), sessions: new Set(['kept-session-0001']), taskOf: new Map([['kept-session-0001', 'kept-task-0001']]) }),
      keptTrigger: async (id, callerSid) => (id !== 'trig-kept-1' ? 'no' : callerSid === 'kept-session-0001' ? 'own' : 'other'),
    })
    const ops = [
      ['trigger_pause', { id: 'trig-kept-1' }], ['trigger_resume', { id: 'trig-kept-1' }], ['trigger_update', { id: 'trig-kept-1', every: '10m' }],
      ['trigger_test', { id: 'trig-kept-1', run: 'bash check.sh' }], ['trigger_delete', { id: 'trig-kept-1' }],
    ] as const
    for (const [i, [name, args]] of ops.entries()) {
      await handle(event({ relayId: 300 + i, callerSid: 'kept-session-0001', payload: { name, args, callerUnproven: true } }))
      expect(sent.at(-1), name).toMatchObject({ relayId: 300 + i, errorCode: 'needs_leader', detail: { why: 'task_kept_local', final: true } })
      expect(String(sent.at(-1)!.error), name).toMatch(/^that trigger is not this session's own/)
    }
    expect(router.calls).toEqual([])
    // Only the literal mark counts, as everywhere (lib/caller-unproven.ts): the proven session's call runs.
    await handle(event({ relayId: 310, callerSid: 'kept-session-0001', payload: { name: 'trigger_pause', args: { id: 'trig-kept-1' } } }))
    expect(sent.at(-1)).toEqual({ cmd: 'gateway-result', relayId: 310, result: { done: 1 } })
    expect(router.calls).toHaveLength(1)
  })

  it('an approval\'s asker op naming a kept-local task: refused here with led asks off, as before; with them on it runs and its route\'s plain needs_leader is the answer', async () => {
    const asked: string[] = []
    const sent: Array<Record<string, unknown>> = []
    let on = false
    const handle = createLocalCalls({
      request: async (cmd, params) => { sent.push({ cmd, ...params }); return { ok: true } },
      hostKey: 'devbox', capabilities: () => ['caller-proof-v1'], leaderAnswers: () => false,
      localTasks: async () => ({ tasks: new Set(['kept-task-0001']), sessions: new Set(['kept-session-0001']) }),
      ledAsks: async () => { asked.push('read'); return on },
    })
    // What the approvals route of a follower answers such a call (route-table.ts: no away row).
    router.outcome = { ok: false, error: { code: 'internal', message: 'Approvals are kept on the Mac, which does not answer right now.', api: { status: 503, code: 'needs_leader' } }, opStatus: 503 }
    const ask = { name: 'approval_request', args: { what: 'Push the release', single_use: true, cwd: '/home/user/work/kept-task-0001/repo' } }
    handle(event({ callerSid: 'kept-session-0001', payload: ask }))
    await vi.waitFor(() => expect(sent).toHaveLength(1))
    expect(router.calls).toEqual([])
    expect(sent[0]).toMatchObject({ relayId: 7, errorCode: 'needs_leader', detail: { why: 'task_kept_local', final: true } })
    on = true
    handle(event({ relayId: 8, callerSid: 'kept-session-0001', payload: ask }))
    await vi.waitFor(() => expect(sent).toHaveLength(2))
    expect(router.calls).toHaveLength(1)
    // Final, and not a kept-local refusal: the process manager relays it to a cloud companion that leads this host.
    expect(sent[1]).toMatchObject({ relayId: 8, errorCode: 'needs_leader', error: 'Approvals are kept on the Mac, which does not answer right now.', detail: { final: true } })
    expect((sent[1]!.detail as Record<string, unknown>).why).toBeUndefined()
    // The switch is read only for an asker op: a call about the kept task is refused without it, on or off.
    handle(event({ relayId: 9, payload: { name: 'task_get', args: { id: 'kept-task-0001' } } }))
    await vi.waitFor(() => expect(sent).toHaveLength(3))
    expect(sent[2]).toMatchObject({ relayId: 9, errorCode: 'needs_leader', detail: { why: 'task_kept_local', final: true } })
    expect(asked).toEqual(['read', 'read'])
    expect(router.calls).toHaveLength(1)
  })

  it('with led asks off, a wait, consume or cancel of an ask the leading box already made still runs: the switch stops new asks only', async () => {
    const asked: string[] = []
    const sent: Array<Record<string, unknown>> = []
    const handle = createLocalCalls({
      request: async (cmd, params) => { sent.push({ cmd, ...params }); return { ok: true } },
      hostKey: 'devbox', capabilities: () => ['caller-proof-v1'], leaderAnswers: () => false,
      localTasks: async () => ({ tasks: new Set(['kept-task-0001']), sessions: new Set(['kept-session-0001']) }),
      ledAsks: async () => { asked.push('read'); return false },
    })
    router.outcome = { ok: false, error: { code: 'internal', message: 'Approvals are kept on the Mac, which does not answer right now.', api: { status: 503, code: 'needs_leader' } }, opStatus: 503 }
    const LED = 'apr-C1AAAAAAAAAAAAAAAA'
    const calls = [
      { name: 'approval_wait', args: { id: LED, token: 'tok', wait_ms: 0, reader: 'kept-session-0001' } },
      { name: 'approval_consume', args: { id: LED, token: 'tok', digest: 'a'.repeat(64), detail: '/home/user/work/kept-task-0001/repo' } },
      { name: 'approval_cancel', args: { id: LED, token: 'tok', reason: 'kept-task-0001' } },
    ]
    for (const [i, payload] of calls.entries()) {
      handle(event({ relayId: 20 + i, callerSid: 'kept-session-0001', payload }))
      await vi.waitFor(() => expect(sent).toHaveLength(i + 1))
      // Not a kept-local refusal: its route's plain needs_leader, which the process manager relays to the box that keeps the ask.
      expect(sent[i], payload.name).toMatchObject({ relayId: 20 + i, errorCode: 'needs_leader', detail: { final: true } })
      expect((sent[i]!.detail as Record<string, unknown>).why, payload.name).toBeUndefined()
    }
    expect(router.calls).toHaveLength(calls.length)
    // The id says it: the switch is not even read for them.
    expect(asked).toEqual([])
    // An ask of the Mac's, and a new ask, are refused here as before with the switch off.
    for (const [i, payload] of [
      { name: 'approval_wait', args: { id: 'apr-AAAAAAAAAAAA', token: 'tok', reader: 'kept-session-0001' } },
      { name: 'approval_request', args: { what: 'Push the release', cwd: '/home/user/work/kept-task-0001/repo' } },
    ].entries()) {
      handle(event({ relayId: 30 + i, callerSid: 'kept-session-0001', payload }))
      await vi.waitFor(() => expect(sent).toHaveLength(calls.length + i + 1))
      expect(sent.at(-1), payload.name).toMatchObject({ relayId: 30 + i, errorCode: 'needs_leader', detail: { why: 'task_kept_local', final: true } })
    }
    expect(router.calls).toHaveLength(calls.length)
    expect(asked).toEqual(['read', 'read'])
  })

  it('an event that is no relay is ignored', async () => {
    const s = setup()
    await s.handle({ ev: 'gateway-request', relayId: 'x' })
    expect(s.sent).toEqual([])
  })
})
