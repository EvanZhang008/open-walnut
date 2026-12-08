/**
 * A set-up call this host's own Walnut server refuses for want of a leader is held for the leader
 * (follower-gateway-core.ts settle, the daemon's holdForLeader: offlineHost.holdWrite), never
 * handed back as a refusal the task must remember to redo.
 *
 * 2026-12-08, the Mac asleep and the cloud companion leading: a session's `usage_watch exempt` came
 * back needs_leader (the companion takes no usage_watch, and the daemon held only messages and
 * memory writes), and the same session's `trigger_create` of its own kept-local task came back
 * `task_kept_local` (never asked of the companion, never held). Both had to be run again by hand.
 *
 *   - a kept-local final refusal is offered to the hold, named as kept local; never relayed to the
 *     companion, whether it leads or not; with no hold it stands as before
 *   - a final needs_leader with nobody leading elsewhere is offered to the hold too
 *   - the companion leading and not taking it: held (as for a message)
 *   - a plugin job's call (no fallback), a not-final refusal and a `leader_answers` refusal keep their ways
 */
import { describe, expect, it, vi } from 'vitest'
import type { FollowerGatewayResponse } from '../../src/providers/follower-gateway-core.js'
import { call, setup } from '../helpers/follower-gateway-harness.js'

const exempt = { payload: { name: 'usage_watch', args: { action: 'exempt', kind: 'docs', reason: 'a docs-only change, nothing to watch' }, callId: 'oc-exempt12_0001' } }
const ownTrigger = { payload: { name: 'trigger_create', args: { run: 'test -f /tmp/x', prompt: 'x appeared', description: 'watch x', every: '5m' }, callId: 'oc-trigger1_0001' } }
const needsLeader: FollowerGatewayResponse = { ok: false, error: { code: 'needs_leader', message: 'usage_watch needs your Mac', detail: { final: true } } }
const keptLocal: FollowerGatewayResponse = { ok: false, error: { code: 'needs_leader', message: 'this session\'s task is kept local on your Mac', detail: { why: 'task_kept_local', final: true } } }
const held: FollowerGatewayResponse = { ok: true, result: { queued: true, offline: true, held: true, seq: 3 } }

/** A call handed to the follower and refused by it with `refusal`. */
function refused(over: Record<string, unknown>, refusal: FollowerGatewayResponse, o: { companion?: boolean; held?: FollowerGatewayResponse | null } = {}) {
  const s = setup()
  s.state.companion = o.companion === true
  s.state.held = o.held ?? null
  const respond = vi.fn()
  const fallback = vi.fn()
  expect(s.g.handOff(call({ fallback, ...over }), respond)).toBe(true)
  s.g.settle(s.sock, 101, refusal)
  return { s, respond, fallback }
}

describe('follower gateway: a set-up call nobody can take now is held for the leader', () => {
  it('a kept-local final refusal is held when the daemon holds it, and stands when it does not; never asked of the companion', () => {
    for (const companion of [false, true]) {
      const kept = refused(ownTrigger, keptLocal, { companion, held })
      expect(kept.respond).toHaveBeenCalledWith(held)
      expect(kept.s.relayed).toEqual([])
      expect(kept.fallback).not.toHaveBeenCalled()
      expect(kept.s.holds.map((c) => c.payload.name)).toEqual(['trigger_create'])
      // The hold hears why: only a kept-local refusal lets the daemon hold a trigger_create.
      expect(kept.s.holdsWhy).toEqual(['kept_local'])
      const stands = refused(ownTrigger, keptLocal, { companion, held: null })
      expect(stands.respond).toHaveBeenCalledWith(keptLocal)
      expect(stands.s.relayed).toEqual([])
      expect(stands.fallback).not.toHaveBeenCalled()
    }
  })

  it('a final needs_leader with nobody leading elsewhere is offered to the hold: held, else it stands', () => {
    const a = refused(exempt, needsLeader, { held })
    expect(a.respond).toHaveBeenCalledWith(held)
    expect(a.s.holds.map((c) => c.payload)).toEqual([exempt.payload])
    // Named as nobody leading: the daemon then holds only a set-up call (holdOptionsOf), never a message or a memory write.
    expect(a.s.holdsWhy).toEqual(['nobody_leads'])
    expect(a.s.relayed).toEqual([])
    expect(a.fallback).not.toHaveBeenCalled()
    expect(a.s.g.ownAnswers().total).toBe(0)
    expect(a.s.logs.map((l) => l.msg)).toContain('gateway: a call nobody leading takes now is held for the Mac')
    const b = refused(exempt, needsLeader, { held: null })
    expect(b.respond).toHaveBeenCalledWith(needsLeader)
    expect(b.fallback).not.toHaveBeenCalled()
  })

  it('the companion leading and not taking it: held for the Mac', () => {
    const { s, respond } = refused(exempt, needsLeader, { companion: true, held })
    expect(s.relayed).toHaveLength(1)
    expect(respond).not.toHaveBeenCalled()
    s.relayed[0]!.answer({ ok: false, error: { code: 'hub_unreachable', message: '"usage_watch" needs the Walnut server, which is away' } })
    expect(respond).toHaveBeenCalledWith(held)
    expect(s.holds.map((c) => c.payload.name)).toEqual(['usage_watch'])
    // As before this change: the companion's hold names nothing, so a message or a memory write is held there as on main.
    expect(s.holdsWhy).toEqual([undefined])
  })

  it('a hold the daemon could not make (its journal full, a brake) is the caller\'s answer, never logged as held', () => {
    const full: FollowerGatewayResponse = { ok: false, error: { code: 'queue_full', message: 'this host keeps too many records for your Mac' } }
    for (const companion of [false, true]) {
      const r = refused(exempt, needsLeader, { companion, held: full })
      if (companion) r.s.relayed[0]!.answer({ ok: false, error: { code: 'hub_unreachable', message: 'needs the Walnut server' } })
      expect(r.respond).toHaveBeenCalledWith(full)
      const msgs = r.s.logs.map((l) => l.msg)
      expect(msgs).not.toContain('gateway: a call nobody leading takes now is held for the Mac')
      expect(r.s.logs.find((l) => l.msg === 'gateway: a call nobody leading takes now could not be held for the Mac')?.data).toMatchObject({ op: 'usage_watch', code: 'queue_full' })
    }
  })

  it('a plugin job\'s call, a refusal that is not final and a leader_answers refusal are never offered to the hold', () => {
    const job = setup()
    job.state.held = held
    const respondJob = vi.fn()
    job.g.handOff(call({ callerSid: 'external', caller: { kind: 'plugin-job', plugin: 'acme', job: 'sync' }, ...exempt }), respondJob)
    job.g.settle(job.sock, 101, needsLeader)
    expect(respondJob).toHaveBeenCalledWith(needsLeader)
    expect(job.holds).toEqual([])
    // Not final: the daemon's own path, as before.
    const nf = refused(exempt, { ok: false, error: { code: 'needs_leader', message: 'no host key', detail: { why: 'no_host_key' } } }, { held })
    expect(nf.fallback).toHaveBeenCalledOnce()
    expect(nf.s.holds).toEqual([])
    // The follower says the Mac answers (its view lags): that is no call for the hold, past its lag wait.
    const lag = refused({ ...exempt, deadline: 1_500 }, { ok: false, error: { code: 'needs_leader', message: 'the Mac answers again', detail: { why: 'leader_answers', final: true } } }, { held })
    expect(lag.s.holds).toEqual([])
  })
})
