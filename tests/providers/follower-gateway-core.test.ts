/**
 * The daemon's hand-off of a host's `walnut` calls to its own Walnut server while the leader
 * is away (follower-gateway-core.ts): who gets a call, what comes back, and when the
 * daemon's own away answer takes over. tests/providers/follower-gateway-twins.test.ts holds
 * the daemon's wiring of it.
 */
import { describe, expect, it, vi } from 'vitest'
import { type FollowerGatewayResponse } from '../../src/providers/follower-gateway-core.js'
import { call, setup, type Sock } from '../helpers/follower-gateway-harness.js'

describe('follower gateway', () => {
  it('no follower linked, or one that does not answer local calls: nothing is sent and the caller goes on', () => {
    expect(setup({ linked: null }).g.handOff(call(), vi.fn())).toBe(false)
    const quiet: Sock = { name: 'f', answersLocal: false, sent: [] }
    const s = setup({ linked: quiet })
    expect(s.g.answers('/h')).toBe(false)
    expect(s.g.handOff(call(), vi.fn())).toBe(false)
    expect(quiet.sent).toEqual([])
  })

  it('a write the socket refused was never sent: false, nothing pending', () => {
    const s = setup()
    s.sock.broken = true
    expect(s.g.handOff(call(), vi.fn())).toBe(false)
    expect(s.g.pendingCount()).toBe(0)
  })

  it('a linked follower gets the gateway-request, a plugin job named; its answer is the caller\'s', () => {
    const s = setup()
    const respond = vi.fn()
    expect(s.g.handOff(call({ callerSid: 'external', caller: { kind: 'plugin-job', plugin: 'acme', job: 'sync' } }), respond)).toBe(true)
    expect(s.sock.sent).toEqual([{ ev: 'gateway-request', data: {
      relayId: 101, instanceId: 'inst-1', capability: 'tools.call', callerSid: 'external',
      payload: { name: 'task_update', args: { id: 't1' } }, caller: { kind: 'plugin-job', plugin: 'acme', job: 'sync' }, answerInMs: 30_000,
    } }])
    expect(s.timers[0]!.ms).toBe(30_000)
    expect(s.g.holds(101)).toBe(true)
    expect(s.g.settle(s.sock, 101, { ok: true, result: { ok: 1 } })).toBe('ok')
    expect(respond).toHaveBeenCalledWith({ ok: true, result: { ok: 1 } })
    expect(s.timers[0]!.cleared).toBe(true)
    expect(s.g.settle(s.sock, 101, { ok: true, result: {} })).toBe('stale')
  })

  it('a session\'s call handed back (needs_leader, unsupported) takes the daemon\'s own path; a plugin job\'s answer is final', () => {
    for (const code of ['needs_leader', 'unsupported_replica', 'unsupported_version']) {
      const s = setup()
      const respond = vi.fn()
      const fallback = vi.fn()
      s.g.handOff(call({ fallback }), respond)
      s.g.settle(s.sock, 101, { ok: false, error: { code, message: 'no' } })
      expect(fallback).toHaveBeenCalledOnce()
      expect(respond).not.toHaveBeenCalled()
    }
    const s = setup()
    const respond = vi.fn()
    s.g.handOff(call({ callerSid: 'external', caller: { kind: 'plugin-job', plugin: 'acme', job: 'sync' } }), respond)
    const refused: FollowerGatewayResponse = { ok: false, error: { code: 'needs_leader', message: 'needs your Mac' } }
    s.g.settle(s.sock, 101, refused)
    expect(respond).toHaveBeenCalledWith(refused)
  })

  it('a needs_leader the follower marks final (a task kept local) is the caller\'s answer; a same-host send of it still goes to the leader', () => {
    const s = setup()
    const respond = vi.fn()
    const fallback = vi.fn()
    s.g.handOff(call({ fallback }), respond)
    const kept: FollowerGatewayResponse = { ok: false, error: { code: 'needs_leader', message: 'kept local', detail: { why: 'task_kept_local', final: true } } }
    s.g.settle(s.sock, 101, kept)
    expect(fallback).not.toHaveBeenCalled()
    expect(respond).toHaveBeenCalledWith(kept)
    // `final` only as a boolean true.
    s.g.handOff(call({ fallback }), respond)
    s.g.settle(s.sock, 102, { ok: false, error: { code: 'needs_leader', message: 'no', detail: { final: 'yes' } } })
    expect(fallback).toHaveBeenCalledOnce()
    // Online, the leader still takes it.
    s.sock.answersOnline = true
    const relay = vi.fn()
    s.g.handOff(call({ payload: { name: 'task_send', args: { to: 't2', text: 'hi' } }, online: true, fallback: relay }), vi.fn())
    s.g.settle(s.sock, 103, kept)
    expect(relay).toHaveBeenCalledOnce()
  })

  it('a final refusal goes on to the leader that answers again: the Mac back (no write allowed) takes the daemon\'s path', () => {
    const kept: FollowerGatewayResponse = { ok: false, error: { code: 'needs_leader', message: 'needs the Mac', detail: { final: true } } }
    const s = setup()
    const respond = vi.fn()
    const fallback = vi.fn()
    s.g.handOff(call({ fallback }), respond)
    // Handed while away; by its answer the Mac answers again.
    s.state.mayWrite = false
    s.g.settle(s.sock, 101, kept)
    expect(fallback).toHaveBeenCalledOnce()
    expect(respond).not.toHaveBeenCalled()
    expect(s.relayed).toEqual([])
  })

  it('an error that is no hand-back goes to the caller as it is, never to the daemon\'s path', () => {
    const s = setup()
    const respond = vi.fn()
    const fallback = vi.fn()
    s.g.handOff(call({ fallback }), respond)
    s.g.settle(s.sock, 101, { ok: false, error: { code: 'bad_request', message: 'bad id' } })
    expect(fallback).not.toHaveBeenCalled()
    expect(respond).toHaveBeenCalledWith({ ok: false, error: { code: 'bad_request', message: 'bad id' } })
  })

  it('no answer in time: a read takes the daemon\'s path, a write is hub_timeout (it may have run, never twice)', () => {
    const read = setup()
    const readFallback = vi.fn()
    read.g.handOff(call({ payload: { name: 'task_get' }, readable: true, fallback: readFallback }), vi.fn())
    read.fire()
    expect(readFallback).toHaveBeenCalledOnce()
    const write = setup()
    const respond = vi.fn()
    const writeFallback = vi.fn()
    write.g.handOff(call({ fallback: writeFallback }), respond)
    write.fire()
    expect(writeFallback).not.toHaveBeenCalled()
    expect(respond.mock.calls[0]![0]).toMatchObject({ ok: false, error: { code: 'hub_timeout' } })
    expect(write.g.pendingCount()).toBe(0)
  })

  it('only the socket it was sent to answers it; a closed socket ends what it held', () => {
    const s = setup()
    const respond = vi.fn()
    s.g.handOff(call(), respond)
    expect(s.g.settle({ name: 'other', answersLocal: true, sent: [] }, 101, { ok: true, result: {} })).toBe('wrong_socket')
    expect(respond).not.toHaveBeenCalled()
    s.g.dropSocket(s.sock)
    expect(respond.mock.calls[0]![0]).toMatchObject({ error: { code: 'hub_timeout' } })
  })

  it('a gateway-result\'s fields as the caller\'s answer', () => {
    const { g } = setup()
    expect(g.responseOf({ result: { a: 1 } })).toEqual({ ok: true, result: { a: 1 } })
    expect(g.responseOf({ error: 'x', errorCode: 'needs_leader', detail: { why: 'w', retryAfterMs: 5000 }, api: { status: 503 } }))
      .toEqual({ ok: false, error: { code: 'needs_leader', message: 'x', detail: { why: 'w', retryAfterMs: 5000 }, retryAfterMs: 5000, api: { status: 503 } } })
    expect(g.responseOf({})).toEqual({ ok: false, error: { code: 'internal', message: 'gateway request failed' } })
  })

  it('a lost read this host\'s server names readOnly keeps the word, and only the literal true counts', () => {
    const { g } = setup()
    expect(g.responseOf({ error: 'lost', errorCode: 'hub_timeout', readOnly: true })).toEqual({ ok: false, error: { code: 'hub_timeout', message: 'lost', readOnly: true } })
    expect(g.responseOf({ error: 'lost', errorCode: 'hub_timeout', readOnly: 'yes' })).toEqual({ ok: false, error: { code: 'hub_timeout', message: 'lost' } })
  })

  it('one rule for "away": a follower that may not write yet takes no call, and a session\'s goes its own way', () => {
    const s = setup()
    s.state.mayWrite = false
    expect(s.g.answers('/h')).toBe(false)
    expect(s.g.handOff(call(), vi.fn())).toBe(false)
    expect(s.sock.sent).toEqual([])
    s.state.mayWrite = true
    expect(s.g.answers('/h')).toBe(true)
  })

  it('one session\'s records wait while the leader answers again: its call is handed over, another session\'s is not', () => {
    const s = setup()
    s.state.mayWrite = (sid) => sid === 'sess-1'
    expect([s.g.answers('/h'), s.g.answers('/h', 'sess-2'), s.g.answers('/h', 'sess-1')]).toEqual([false, false, true])
    expect(s.g.handOff(call({ callerSid: 'sess-2' }), vi.fn())).toBe(false)
    const respond = vi.fn()
    expect(s.g.handOff(call(), respond)).toBe(true)
    // A kept-local word it gives is final for that session too: the leader does not know its task yet.
    const kept: FollowerGatewayResponse = { ok: false, error: { code: 'needs_leader', message: 'kept local', detail: { final: true } } }
    s.g.settle(s.sock, 101, kept)
    expect(respond).toHaveBeenCalledWith(kept)
  })

  it('a plugin job\'s call in that window waits: handed over once the follower may write', () => {
    const s = setup()
    s.state.mayWrite = false
    const respond = vi.fn()
    const job = call({ callerSid: 'external', caller: { kind: 'plugin-job', plugin: 'acme-sync', job: 'poll' } })
    let again = 0
    const route = (waited: boolean): string => s.g.routeJob(job, respond, () => { again++; route(true) }, waited)
    expect(route(false)).toBe('waiting')
    expect(s.sock.sent).toEqual([])
    s.fire()
    expect(again).toBe(1)
    expect(s.sock.sent).toEqual([])
    s.state.mayWrite = true
    s.state.now = 25_000
    s.fire()
    expect(s.sock.sent.map((x) => x.ev)).toEqual(['gateway-request'])
    // Handed over after its wait with what is left of its time, so the server never runs past it.
    expect(s.sock.sent[0]!.data.answerInMs).toBe(job.deadline - 25_000)
    expect(respond).not.toHaveBeenCalled()
  })

  it('a plugin job\'s waiting call routed afresh goes elsewhere when the leader answers again; no time left or no follower: none', () => {
    const s = setup()
    s.state.mayWrite = false
    const job = call({ callerSid: 'external', caller: { kind: 'plugin-job', plugin: 'acme-sync', job: 'poll' } })
    let routedAgain = 0
    expect(s.g.routeJob(job, vi.fn(), () => { routedAgain++ })).toBe('waiting')
    s.fire()
    // The daemon routes it afresh: its leader target found, it relays there and never asks the follower.
    expect(routedAgain).toBe(1)
    expect(s.sock.sent).toEqual([])
    s.state.now = job.deadline - 1_000
    expect(s.g.routeJob(job, vi.fn(), () => {})).toBe('none')
    expect(setup({ linked: null }).g.routeJob(job, vi.fn(), () => {})).toBe('none')
    // Its wait ends sooner than its time where the waits have an end of their own (unled-calls-core.ts); what is handed over then keeps all of its time.
    s.state.now = job.deadline - 9_000
    expect(s.g.routeJob({ ...job, waitBy: job.deadline - 8_900 }, vi.fn(), () => {})).toBe('none')
    expect(s.g.routeJob({ ...job, waitBy: job.deadline - 8_000 }, vi.fn(), () => {})).toBe('waiting')
    s.state.mayWrite = true
    expect(s.g.routeJob({ ...job, waitBy: job.deadline - 8_900 }, vi.fn(), () => {})).toBe('handed')
    expect(s.sock.sent[0]!.data.answerInMs).toBe(9_000)
  })

  describe('a same-host send while the leader answers (online, follower-peer-v1)', () => {
    const send = (over: Record<string, unknown> = {}) => call({ payload: { name: 'task_send', args: { to: 't2', text: 'hi', messageId: 'qm-host-x' } }, online: true, ...over })

    it('goes only to a follower that said answersOnline, whatever the write gate says, marked online', () => {
      const s = setup()
      s.state.mayWrite = false
      expect(s.g.answersOnline('/h')).toBe(false)
      expect(s.g.handOff(send({ fallback: vi.fn() }), vi.fn())).toBe(false)
      s.sock.answersOnline = true
      expect(s.g.answersOnline('/h')).toBe(true)
      expect(s.g.handOff(send({ fallback: vi.fn() }), vi.fn())).toBe(true)
      expect(s.sock.sent[0]!.data).toMatchObject({ online: true, payload: { args: { messageId: 'qm-host-x' } } })
      // An away call still keeps the write gate.
      expect(s.g.handOff(call({ fallback: vi.fn() }), vi.fn())).toBe(false)
    })

    it('what the follower leaves (needs_leader), and no answer in time, go to the leader: never a hub_timeout', () => {
      const s = setup()
      s.sock.answersOnline = true
      const relay = vi.fn()
      const respond = vi.fn()
      s.g.handOff(send({ fallback: relay }), respond)
      s.g.settle(s.sock, 101, { ok: false, error: { code: 'needs_leader', message: 'your Mac delivers it' } })
      expect(relay).toHaveBeenCalledTimes(1)
      s.g.handOff(send({ fallback: relay }), respond)
      s.fire()
      expect(relay).toHaveBeenCalledTimes(2)
      expect(respond).not.toHaveBeenCalled()
      // Its answer is the caller's otherwise.
      s.g.handOff(send({ fallback: relay }), respond)
      s.g.settle(s.sock, 103, { ok: true, result: { delivery: 'queued', via: 'host' } })
      expect(respond).toHaveBeenCalledWith({ ok: true, result: { delivery: 'queued', via: 'host' } })
    })
  })
})
