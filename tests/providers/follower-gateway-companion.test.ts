/**
 * A call this host's Walnut server refuses for want of a leader (`needs_leader`, final) while the
 * cloud companion leads (follower-gateway-core.ts askElsewhere): relayed to the companion, never to
 * the daemon's own away answer. 2026-11-22: with the Mac away and the companion leading, every such
 * refusal went to the daemon's away code, which asked the companion anyway, waited out the call's
 * time for the Mac when it took nothing (82 s for host_list), asked again and was counted twice:
 * 770 "daemon offline answer used" in a night, host_exec and host_exec_read most of them.
 */
import { describe, expect, it, vi } from 'vitest'
import { refusalPasses, takenNotOf, type FollowerGatewayResponse } from '../../src/providers/follower-gateway-core.js'
import { GATEWAY_MIN_RELAY_MS } from '../../src/providers/gateway-core.js'
import { HOST_ACTS_OPS, HOST_ACTS_WHY, hostActsWords } from '../../src/providers/away-host-answers-core.js'
import { call, setup } from '../helpers/follower-gateway-harness.js'

const refused: FollowerGatewayResponse = { ok: false, error: { code: 'needs_leader', message: 'host_load needs your Mac', detail: { final: true } } }
/** A call the companion is asked (it takes none: its "took nothing" leaves the follower's refusal). */
const relayable = { payload: { name: 'host_load', args: {} } }

/** A call handed while the companion leads, refused finally by the follower. */
function refusedWhileCompanionLeads(over: Record<string, unknown> = relayable, linked = true) {
  const s = setup()
  s.state.companion = true
  s.state.companionLinked = linked
  const respond = vi.fn()
  const fallback = vi.fn()
  expect(s.g.handOff(call({ fallback, ...over }), respond)).toBe(true)
  s.g.settle(s.sock, 101, refused)
  return { s, respond, fallback }
}

describe('follower gateway: a final refusal while the companion leads', () => {
  it('goes to the companion, whose answer is the caller\'s; the daemon\'s away answer is never used nor counted', () => {
    const { s, respond, fallback } = refusedWhileCompanionLeads({ payload: { name: 'task_get', args: { id: 't9' } } })
    expect(fallback).not.toHaveBeenCalled()
    expect(respond).not.toHaveBeenCalled()
    expect(s.relayed).toHaveLength(1)
    expect(s.relayed[0]!.call.payload).toEqual({ name: 'task_get', args: { id: 't9' } })
    const ok: FollowerGatewayResponse = { ok: true, result: { id: 't9', viaLeader: true } }
    s.relayed[0]!.answer(ok)
    expect(respond).toHaveBeenCalledWith(ok)
    expect(s.holds).toEqual([])
    expect(s.g.ownAnswers().total).toBe(0)
    expect(s.logs.map((l) => l.msg)).toContain('gateway: this host\'s Walnut server needs a leader for the call; asked of the cloud companion, which leads')
  })

  it('a refusal about a task the Mac keeps local (task_kept_local) is never relayed to the companion: it stands, at once', () => {
    const s = setup()
    s.state.companion = true
    s.state.companionLinked = true
    const respond = vi.fn()
    const fallback = vi.fn()
    expect(s.g.handOff(call({ fallback, payload: { name: 'task_get', args: { id: 'tprivate' } } }), respond)).toBe(true)
    const kept: FollowerGatewayResponse = { ok: false, error: { code: 'needs_leader', message: 'This task is kept on your Mac alone', detail: { why: 'task_kept_local', final: true } } }
    s.g.settle(s.sock, 101, kept)
    expect(s.relayed).toHaveLength(0)
    expect(respond).toHaveBeenCalledWith(kept)
    expect(fallback).not.toHaveBeenCalled()
  })

  it('a command or a copy on a host (HOST_ACTS_OPS) is never relayed to the companion, which never runs one: the follower\'s refusal stands, at once', () => {
    for (const name of HOST_ACTS_OPS) {
      const { s, respond, fallback } = refusedWhileCompanionLeads({ payload: { name, args: { host: 'box', command: 'ls' } } })
      expect(s.relayed, name).toHaveLength(0)
      expect(respond, name).toHaveBeenCalledWith(refused)
      expect(fallback, name).not.toHaveBeenCalled()
      expect(s.g.ownAnswers().total, name).toBe(0)
    }
  })

  it('an api call to the route of one is the same call: never relayed (2026-12 review: api {POST .../exec} was)', () => {
    for (const args of [{ method: 'POST', path: '/api/v1/hosts/box/exec', body: { command: 'ls' } }, { method: 'POST', path: '/api/v1/host-copy', body: { from: '/a', to: '/b' } }]) {
      const { s, respond } = refusedWhileCompanionLeads({ payload: { name: 'api', args } })
      expect(s.relayed, args.path).toHaveLength(0)
      expect(respond, args.path).toHaveBeenCalledWith(refused)
    }
    // Any other api route goes to the companion as before.
    const other = refusedWhileCompanionLeads({ payload: { name: 'api', args: { method: 'GET', path: '/api/v1/hosts/box' } } })
    expect(other.s.relayed).toHaveLength(1)
  })

  it('the follower\'s refusal is said again with who leads: the companion named only when it leads', () => {
    const hostActs: FollowerGatewayResponse = { ok: false, error: { code: 'needs_leader', message: hostActsWords('host_exec', { host: 'devbox' }, 'devbox'), detail: { why: HOST_ACTS_WHY, final: true, host: 'devbox' } } }
    const said = (companion: boolean) => {
      const s = setup()
      s.state.companion = companion
      const respond = vi.fn()
      s.g.handOff(call({ fallback: vi.fn(), payload: { name: 'host_exec', args: { host: 'devbox', command: 'ls' } } }), respond)
      s.g.settle(s.sock, 101, hostActs)
      expect(s.relayed).toHaveLength(0)
      return (respond.mock.calls[0]![0] as { error: { message: string; detail: unknown } }).error
    }
    const leads = said(true)
    expect(leads.message).toBe(hostActsWords('host_exec', { host: 'devbox', command: 'ls' }, 'devbox', true))
    expect(leads.detail).toMatchObject({ why: HOST_ACTS_WHY, final: true })
    const none = said(false)
    expect(none.message).toBe(hostActsWords('host_exec', { host: 'devbox', command: 'ls' }, 'devbox', false))
    expect(none.message).not.toMatch(/companion/)
    expect(none.message).toContain('devbox is the host you run on')
  })

  it('a companion answer that ran (an op error, a timeout that may have run) is the caller\'s as it is', () => {
    for (const answer of [
      { ok: false, error: { code: 'unknown_peer', message: 'no task "x"' } },
      { ok: false, error: { code: 'hub_timeout', message: 'the cloud companion did not answer in time' } },
      { ok: false, error: { code: 'internal', message: 'task_get failed', api: { status: 404, code: 'not_found' } } },
    ] satisfies FollowerGatewayResponse[]) {
      const { s, respond } = refusedWhileCompanionLeads()
      s.relayed[0]!.answer(answer)
      expect(respond).toHaveBeenCalledWith(answer)
      expect(s.holds).toEqual([])
    }
  })

  it('what the companion does not take (it needs the Mac too) ends as the follower said, at once', () => {
    for (const notTaken of [
      { ok: false, error: { code: 'hub_unreachable', message: '"host_load" needs the Walnut server, which is away' } },
      { ok: false, error: { code: 'needs_leader', message: 'needs the Mac' } },
      // The companion's replica route refusing for the Mac: its API's code, not lifted.
      { ok: false, error: { code: 'internal', message: 'needs the Mac', api: { status: 503, code: 'needs_leader' } } },
    ] satisfies FollowerGatewayResponse[]) {
      const { s, respond, fallback } = refusedWhileCompanionLeads()
      s.relayed[0]!.answer(notTaken)
      expect(respond).toHaveBeenCalledWith(refused)
      expect(fallback).not.toHaveBeenCalled()
      expect(s.timers.filter((t) => !t.cleared)).toEqual([])
      expect(s.g.ownAnswers().total).toBe(0)
    }
  })

  it('the companion is given only what is left of the call\'s deadline, never a whole hub wait on top of the follower\'s', () => {
    // The call is due at 31 000; the follower answered at 13 000: 18 s are left for the companion.
    const s = setup()
    s.state.companion = true
    const respond = vi.fn()
    expect(s.g.handOff(call({ fallback: vi.fn(), ...relayable }), respond)).toBe(true)
    s.state.now = 13_000
    s.g.settle(s.sock, 101, refused)
    expect(s.relayed).toHaveLength(1)
    expect(s.relayed[0]!.timeoutMs).toBe(18_000)
    expect(s.logs.find((l) => l.msg.startsWith('gateway: this host\'s Walnut server needs a leader'))?.data).toMatchObject({ timeoutMs: 18_000 })
  })

  it('with less than the floor left of the call\'s deadline, nothing is asked of the companion: held for the Mac, else the refusal stands', () => {
    // An older companion knows no limit of ours and would run the call past the moment this host gave up.
    for (const [held, now] of [[null, 31_000], [{ ok: true, result: { held: true } }, 31_000], [null, 31_000 - GATEWAY_MIN_RELAY_MS + 1]] as Array<[FollowerGatewayResponse | null, number]>) {
      const s = setup()
      s.state.companion = true
      s.state.held = held
      const respond = vi.fn()
      const fallback = vi.fn()
      expect(s.g.handOff(call({ fallback, ...relayable }), respond)).toBe(true)
      s.state.now = now
      s.g.settle(s.sock, 101, refused)
      expect(s.relayed).toEqual([])
      expect(fallback).not.toHaveBeenCalled()
      expect(respond).toHaveBeenCalledWith(held ?? refused)
      expect(s.logs.find((l) => l.data?.why === 'no_time')).toBeTruthy()
      expect(s.g.ownAnswers().total).toBe(0)
    }
  })

  it('no link to the companion now: the follower\'s refusal stands, nothing relayed, nothing waits', () => {
    const { s, respond, fallback } = refusedWhileCompanionLeads(relayable, false)
    expect(s.relayed).toEqual([])
    expect(fallback).not.toHaveBeenCalled()
    expect(respond).toHaveBeenCalledWith(refused)
    expect(s.logs.find((l) => l.msg === 'gateway: this host\'s Walnut server\'s refusal stands')?.data).toMatchObject({ why: 'no_link', op: 'host_load' })
  })

  it('a message nobody leading takes is held for the Mac, as the daemon holds it (its hold is refused to the follower while the companion leads)', () => {
    const held: FollowerGatewayResponse = { ok: true, result: { queued: true, seq: 7 } }
    const send = { payload: { name: 'task_send', args: { to: 't2', text: 'hi' } } }
    // The companion could not deliver it.
    const a = setup()
    a.state.companion = true
    a.state.held = held
    const respond = vi.fn()
    a.g.handOff(call({ fallback: vi.fn(), ...send }), respond)
    a.g.settle(a.sock, 101, refused)
    a.relayed[0]!.answer({ ok: false, error: { code: 'hub_unreachable', message: '"t2" has no running session; starting one needs the Walnut server' } })
    expect(a.holds.map((c) => c.payload.name)).toEqual(['task_send'])
    expect(respond).toHaveBeenCalledWith(held)
    // No link: held at once.
    const b = setup()
    b.state.companion = true
    b.state.companionLinked = false
    b.state.held = held
    const respondB = vi.fn()
    b.g.handOff(call({ fallback: vi.fn(), ...send }), respondB)
    b.g.settle(b.sock, 101, refused)
    expect(respondB).toHaveBeenCalledWith(held)
  })

  it('only a final needs_leader of a session\'s call: a plugin job\'s answer, a refusal that is not final, and a same-host send keep their ways', () => {
    // A plugin job's call (no fallback): the follower's answer is final.
    const job = setup()
    job.state.companion = true
    const respondJob = vi.fn()
    job.g.handOff(call({ callerSid: 'external', caller: { kind: 'plugin-job', plugin: 'acme', job: 'sync' } }), respondJob)
    job.g.settle(job.sock, 101, refused)
    expect(respondJob).toHaveBeenCalledWith(refused)
    expect(job.relayed).toEqual([])
    // Not final (no host key yet): the daemon's path, as before.
    const nf = setup()
    nf.state.companion = true
    const fallback = vi.fn()
    nf.g.handOff(call({ fallback }), vi.fn())
    nf.g.settle(nf.sock, 101, { ok: false, error: { code: 'needs_leader', message: 'no host key', detail: { why: 'no_host_key' } } })
    expect(fallback).toHaveBeenCalledOnce()
    expect(nf.relayed).toEqual([])
    // A same-host send handed while the leader answers: to the leader, as before.
    const on = setup()
    on.state.companion = true
    on.sock.answersOnline = true
    const relay = vi.fn()
    on.g.handOff(call({ payload: { name: 'task_send', args: { to: 't2', text: 'hi' } }, online: true, fallback: relay }), vi.fn())
    on.g.settle(on.sock, 101, refused)
    expect(relay).toHaveBeenCalledOnce()
    expect(on.relayed).toEqual([])
  })

  it('with no companion leading, a final refusal is offered to the hold only: nothing relayed, and with no hold it stands as before', () => {
    const s = setup()
    const respond = vi.fn()
    s.g.handOff(call({ fallback: vi.fn(), ...relayable }), respond)
    s.g.settle(s.sock, 101, refused)
    expect(respond).toHaveBeenCalledWith(refused)
    expect(s.relayed).toEqual([])
    // The daemon's hold decides by the op (offlineHost.holdWrite): host_load is none it holds.
    expect(s.holds.map((c) => c.payload.name)).toEqual(['host_load'])
  })
})

describe('follower gateway: the line about a call the companion took nothing of says the companion\'s reason', () => {
  const took = (error: Record<string, unknown>): FollowerGatewayResponse => ({ ok: false, error: { code: 'hub_unreachable', message: '"Fix the tray count" needs the Walnut server', ...error } as never })
  const line = (s: ReturnType<typeof setup>, msg: string) => s.logs.find((l) => l.msg === msg)?.data
  const STANDS = 'gateway: this host\'s Walnut server\'s refusal stands'
  const HELD = 'gateway: a call nobody leading takes now is held for the Mac'

  it('its code and field names, on the refusal and on the hold', () => {
    const { s } = refusedWhileCompanionLeads()
    s.relayed[0]!.answer(took({ detail: { why: 'op' } }))
    expect(line(s, STANDS)).toEqual({ relayId: 101, op: 'host_load', why: 'not_taken', takenNot: 'op' })
    const held = refusedWhileCompanionLeads({ payload: { name: 'task_send', args: { to: 't9', text: 'x', evidence: 'the run log' } } })
    held.s.state.held = { ok: true, result: { held: true } }
    held.s.relayed[0]!.answer(took({ detail: { why: 'primary_fields', fields: ['evidence', 'score'] } }))
    expect(line(held.s, HELD)).toEqual({ relayId: 101, op: 'task_send', why: 'not_taken', takenNot: 'primary_fields', takenNotFields: ['evidence', 'score'] })
  })

  it('the target\'s host by name, when it could not be reached', () => {
    expect(takenNotOf(took({ detail: { why: 'target_host_unreachable', targetHost: 'oldbox' } }))).toEqual({ takenNot: 'target_host_unreachable', takenNotHost: 'oldbox' })
    expect(takenNotOf(took({ detail: { why: 'target_host_unreachable', targetHost: 'the box in shed two' } }))).toEqual({ takenNot: 'target_host_unreachable' })
  })

  it('how its cause passes is the list\'s word; a reason nobody here knows, or none, waits for a leader', () => {
    const passes = (why?: string) => refusalPasses(took(why ? { detail: { why } } : {}))
    expect(['op', 'own_machine', 'target_on_primary', 'primary_fields'].map(passes)).toEqual(['no', 'no', 'no', 'no'])
    expect(['target_lead_lost', 'target_host_judged', 'target_host_unreachable'].map(passes)).toEqual(['soon', 'soon', 'soon'])
    expect([passes('not_leading'), passes('a_newer_reason'), passes(), refusalPasses(undefined)]).toEqual(['leader', 'leader', 'leader', 'leader'])
  })

  it('an older companion says none: the line says that, and nothing else is made up', () => {
    const { s } = refusedWhileCompanionLeads()
    s.relayed[0]!.answer(took({}))
    expect(line(s, STANDS)).toEqual({ relayId: 101, op: 'host_load', why: 'not_taken', takenNot: 'not_said' })
    // Not asked at all: no reason of the companion's to give.
    const none = refusedWhileCompanionLeads(relayable, false)
    expect(line(none.s, STANDS)).toEqual({ relayId: 101, op: 'host_load', why: 'no_link' })
  })

  it('its API\'s own needs_leader is named; words are never logged, wherever they stand', () => {
    expect(takenNotOf(took({ code: 'internal', api: { status: 503, code: 'needs_leader' } }))).toEqual({ takenNot: 'api_needs_leader' })
    expect(takenNotOf(took({ detail: { why: 'Fix the tray count', fields: ['evidence', 'the run log', 7] } }))).toEqual({ takenNot: 'not_said', takenNotFields: ['evidence'] })
    const { s } = refusedWhileCompanionLeads()
    s.relayed[0]!.answer(took({ detail: { why: 'Fix the tray count' } }))
    expect(JSON.stringify(s.logs)).not.toContain('tray count')
  })
})
