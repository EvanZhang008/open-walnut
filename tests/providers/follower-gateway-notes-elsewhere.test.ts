/**
 * The notes on a host that keeps no copy of them, while the cloud companion leads
 * (follower-gateway-core.ts): a read or a write this host's Walnut server refuses goes to the
 * companion, and a `search` whose copy leaves notes out is filled from the companion's.
 */
import { describe, expect, it, vi } from 'vitest'
import { withElsewhere, type FollowerGatewayResponse } from '../../src/providers/follower-gateway-core.js'
import { gatewayTakes } from '../../src/core/leader/backup-gateway.js'
import { PARTIAL_RESULTS } from '../../src/replica/search-kept.js'
import { call, setup } from '../helpers/follower-gateway-harness.js'

const refused: FollowerGatewayResponse = { ok: false, error: { code: 'needs_leader', message: 'Your notes are kept only on your Mac.', detail: { final: true } } }
const partial = { ...PARTIAL_RESULTS }
const here = (results: Array<Record<string, unknown>>, more: Record<string, unknown> = { partial }): FollowerGatewayResponse => ({ ok: true, result: { results, offline: true, ...more } })

function answered(payload: Record<string, unknown>, answer: FollowerGatewayResponse, state: { companion?: boolean; companionLinked?: boolean } = {}) {
  const s = setup()
  Object.assign(s.state, { companion: true, ...state })
  const respond = vi.fn()
  expect(s.g.handOff(call({ fallback: vi.fn(), payload }), respond)).toBe(true)
  s.g.settle(s.sock, 101, answer)
  return { s, respond }
}

describe('notes a host keeps no copy of', () => {
  it.each([
    ['note_read', { path: 'Garden/Plan.md' }], ['note_search', { q: 'beds' }],
    ['note_write', { path: 'Garden/New.md', content: 'x' }], ['note_edit', { path: 'Garden/Plan.md', old_str: 'a', new_str: 'b' }],
  ])('%s goes to the companion, which takes it, and its answer is the caller\'s', (name, args) => {
    expect(gatewayTakes(name)).toBe(true)
    const { s, respond } = answered({ name, args }, refused)
    expect(s.relayed.map((r) => r.call.payload)).toEqual([{ name, args }])
    const ok: FollowerGatewayResponse = { ok: true, result: { viaLeader: true } }
    s.relayed[0]!.answer(ok)
    expect(respond.mock.calls).toEqual([[ok]])
  })

  it('nobody leading (the leader restarting): the call goes to the daemon\'s own path, which waits, never refused at once', () => {
    const s = setup()
    const respond = vi.fn()
    const fallback = vi.fn()
    s.g.handOff(call({ fallback, payload: { name: 'note_read', args: { path: 'a.md' } } }), respond)
    s.g.settle(s.sock, 101, refused)
    expect(fallback).toHaveBeenCalledTimes(1)
    expect(respond).not.toHaveBeenCalled()
  })

  it('a note the companion does not hold either: this host\'s refusal stands', () => {
    const { s, respond } = answered({ name: 'note_write', args: { path: 'a.md', content: 'x' } }, refused)
    s.relayed[0]!.answer({ ok: false, error: { code: 'internal', message: 'needs the Mac', api: { status: 503, code: 'needs_leader' } } })
    expect(respond.mock.calls).toEqual([[refused]])
  })
})

describe('a search on a host whose copy leaves notes out', () => {
  const search = (args: Record<string, unknown> = { q: 'beds', types: 'task,memory' }) => ({ name: 'search', args, callId: 'c-1' })

  it('asks the companion\'s memory lane under no call id, and answers one list that is whole', () => {
    const { s, respond } = answered(search(), here([{ type: 'task', taskId: 't1' }, { type: 'memory', path: '/home/sam/walnuts/data/memory/MEMORY.md' }]))
    expect(respond).not.toHaveBeenCalled()
    expect(s.relayed[0]!.call.payload).toEqual({ name: 'search', args: { q: 'beds', types: 'memory' } })
    s.relayed[0]!.answer({ ok: true, result: { results: [{ type: 'memory', path: '/srv/box/.open-walnut/notes/Plan.md' }, { type: 'memory', path: '/srv/box/.open-walnut/memory/MEMORY.md' }], viaLeader: true } })
    expect(respond.mock.calls).toEqual([[{ ok: true, result: { offline: true, results: [{ type: 'task', taskId: 't1' }, { type: 'memory', path: '/srv/box/.open-walnut/notes/Plan.md' }, { type: 'memory', path: '/home/sam/walnuts/data/memory/MEMORY.md' }] } }]])
  })

  it.each<[string, FollowerGatewayResponse]>([
    ['refuses', { ok: false, error: { code: 'hub_unreachable', message: 'away' } }],
    ['does not answer in time', { ok: false, error: { code: 'hub_timeout', message: 'late' } }],
  ])('the companion %s: this host\'s own answer, which says what it leaves out', (_what, bad) => {
    const mine = here([{ type: 'task', taskId: 't1' }])
    const { s, respond } = answered(search(), mine)
    s.relayed[0]!.answer(bad)
    expect(respond.mock.calls).toEqual([[mine]])
  })

  it.each<[string, Record<string, unknown>, FollowerGatewayResponse, { companion?: boolean; companionLinked?: boolean }]>([
    ['a whole answer', search(), here([], {}), {}],
    ['a partial answer for another reason', search(), here([], { partial: { why: 'threads_not_here' } }), {}],
    ['nobody leading elsewhere', search(), here([]), { companion: false }],
    ['no link to the companion', search(), here([]), { companionLinked: false }],
    ['another op', { name: 'note_search', args: { q: 'x' } }, here([]), {}],
  ])('%s is answered at once, as it is', (_what, payload, mine, state) => {
    const { s, respond } = answered(payload, mine, state)
    expect(s.relayed).toEqual([])
    expect(respond.mock.calls).toEqual([[mine]])
  })

  it('stays within the caller\'s limit, one of each in turn', () => {
    const many = (type: string, n: number) => Array.from({ length: n }, (_, i) => ({ type, path: `${type}/${i}` }))
    const r = withElsewhere(here(many('task', 5)), { ok: true, result: { results: many('memory', 5) } }, 4) as { ok: true; result: { results: unknown[] } }
    expect(r.result.results).toEqual([{ type: 'task', path: 'task/0' }, { type: 'memory', path: 'memory/0' }, { type: 'task', path: 'task/1' }, { type: 'memory', path: 'memory/1' }])
  })
})
