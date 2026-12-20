/**
 * A session's task_watch or brief_write on a host while the Mac is away and the cloud companion
 * leads (follower-gateway-core.ts askElsewhere), as the host's Walnut server process manager handles
 * it: the follower refuses it finally for want of a leader (its decision row is `held`), the call
 * goes to the companion, and
 *   - the companion's answer (it set the watch or the Brief on its copy) is the caller's, and the
 *     call is never held for the Mac as well: no second copy the Mac could replay;
 *   - what the companion did not take (an older Mac, a session whose task it cannot tell, a task kept
 *     off the hosts, no copy of the Mac's settings) is held for the Mac as before;
 *   - a call about a task the Mac keeps local is held here without ever reaching the companion.
 */
import { describe, expect, it, vi } from 'vitest'
import type { FollowerGatewayResponse } from '../../src/providers/follower-gateway-core.js'
import { AWAY_OP_DECISIONS } from '../../src/replica/away-op-decisions.js'
import { call, setup } from '../helpers/follower-gateway-harness.js'

const OPS: Array<[string, Record<string, unknown>]> = [
  ['task_watch', { id: 'mtaskbbb-0002', every: '3h' }],
  ['brief_write', { content: '## Needs you\nNone' }],
]
const refused: FollowerGatewayResponse = { ok: false, error: { code: 'needs_leader', message: 'needs your Mac', detail: { final: true } } }
const held: FollowerGatewayResponse = { ok: true, result: { held: true } }

function relayedWhileCompanionLeads(name: string, args: Record<string, unknown>, answer: FollowerGatewayResponse = refused) {
  const s = setup()
  s.state.companion = true
  s.state.held = held
  const respond = vi.fn()
  expect(s.g.handOff(call({ fallback: vi.fn(), payload: { name, args } }), respond)).toBe(true)
  s.g.settle(s.sock, 101, answer)
  return { s, respond }
}

describe('a watch or a Brief write on a host the companion leads', () => {
  it('both are held rows on the host, which the companion answers', () => {
    for (const [name] of OPS) expect(AWAY_OP_DECISIONS[name], name).toMatchObject({ answer: 'held', companion: { answer: 'answers' } })
  })

  it.each(OPS)('%s: the companion\'s answer is the caller\'s, and nothing is held for the Mac as well', (name, args) => {
    const { s, respond } = relayedWhileCompanionLeads(name, args)
    expect(s.relayed).toHaveLength(1)
    const ok: FollowerGatewayResponse = { ok: true, result: { task_id: 'mtaskbbb-0002', viaLeader: true } }
    s.relayed[0]!.answer(ok)
    expect(respond).toHaveBeenCalledWith(ok)
    expect(s.holds).toEqual([])
    expect(s.g.ownAnswers().total).toBe(0)
  })

  it.each(OPS)('%s: what the companion did not take is held for the Mac, as before', (name, args) => {
    for (const notTaken of [
      { ok: false, error: { code: 'hub_unreachable', message: `"${name}" needs the Walnut server, which is away` } },
      // Its route took nothing (no copy of the Mac's settings): its API's needs_leader.
      { ok: false, error: { code: 'internal', message: 'needs the Mac', api: { status: 503, code: 'needs_leader' } } },
    ] satisfies FollowerGatewayResponse[]) {
      const { s, respond } = relayedWhileCompanionLeads(name, args)
      s.relayed[0]!.answer(notTaken)
      expect(s.holds.map((c) => c.payload.name)).toEqual([name])
      expect(s.holdsWhy).toEqual([undefined])
      expect(respond).toHaveBeenCalledWith(held)
    }
  })

  it.each(OPS)('%s about a task the Mac keeps local is held here and never reaches the companion', (name, args) => {
    const kept: FollowerGatewayResponse = { ok: false, error: { code: 'needs_leader', message: 'kept on your Mac alone', detail: { why: 'task_kept_local', final: true } } }
    const { s, respond } = relayedWhileCompanionLeads(name, args, kept)
    expect(s.relayed).toHaveLength(0)
    expect(s.holdsWhy).toEqual(['kept_local'])
    expect(respond).toHaveBeenCalledWith(held)
  })
})
