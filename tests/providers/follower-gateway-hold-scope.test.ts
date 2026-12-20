/**
 * The new ways into the hold hold only the set-up calls and a session's own-task writes. The real follower gateway
 * (follower-gateway-core.ts) wired to the real offline host's holdWrite as daemon-standalone.ts wires
 * them (holdOptionsOf), on temp dirs.
 *
 * Round 1 review of the held set-up change: with nobody leading elsewhere, every final needs_leader
 * of a held op was held, so an `agent_memory_write {mode:'replace'}` this host refuses on purpose
 * (an append is saved here) was held and would have replaced MEMORY.md on the Mac hours later, and
 * a send refused for a passing reason (this host could not read its sessions) waited for the Mac.
 *
 *   nobody leads / kept local    a usage_watch write, a kept-local trigger_create and own-task
 *                                writes (offline-host-core.ts HELD_WHEN) are held; a message and a
 *                                memory write get the refusal, as before, but a kept-local memory
 *                                append or note (2026-12-08) and a message to a kept-local task
 *                                (2026-12-20: the companion must never take it); a MEMORY.md replace never
 *   the companion took nothing   as before this change: a message and a memory write are held
 */
import { afterEach, describe, expect, it } from 'vitest'
import { MAC_DRAINS } from '../../src/core/offline-merge/apply-v2.js'
import { createFollowerGateway, holdOptionsOf, type FollowerGatewayResponse } from '../../src/providers/follower-gateway-core.js'
import { JHOME, SID_A, cleanupJournalDirs, journalHost, journalTmpDir, jslice } from '../helpers/offline-journal-harness.js'

afterEach(() => cleanupJournalDirs())

function rig(companion: boolean) {
  const h = journalHost(journalTmpDir(), { now: Date.parse('2026-12-08T02:22:51Z') }, { drains: [...MAC_DRAINS] })
  h.host.configure(jslice())
  const sock = { name: 'follower' }
  let id = 100
  const relayed: Array<(r: FollowerGatewayResponse) => void> = []
  const g = createFollowerGateway<typeof sock>({
    follower: () => sock, mayWrite: () => true, leaderElsewhere: () => companion,
    relayElsewhere: (_c, answer) => { relayed.push(answer); return true },
    holdForLeader: (call, about) => h.host.holdWrite(call.home, call.callerSid, call.capability, call.payload, undefined, holdOptionsOf(about)) as FollowerGatewayResponse | null,
    now: () => 1_000, send: () => true, nextRelayId: () => ++id, instanceId: 'scope',
    attemptMs: (deadline) => deadline - 1_000, minRelayMs: 1_000, setTimer: () => 0, clearTimer: () => {}, log: () => {},
  })
  /** One call refused finally by the follower with `message` (and `why`); its answer to the caller. */
  const refused = (name: string, args: Record<string, unknown>, message: string, why?: string): FollowerGatewayResponse | 'fallback' => {
    let out: FollowerGatewayResponse | 'fallback' | undefined
    g.handOff({ home: JHOME, capability: 'tools.call', callerSid: SID_A, payload: { name, args, callId: `oc-scope${id}aa_0001` }, deadline: 31_000, fallback: () => { out = 'fallback' } }, (r) => { out = r })
    g.settle(sock, id, { ok: false, error: { code: 'needs_leader', message, detail: { final: true, ...(why ? { why } : {}) } } })
    // The companion took nothing: it needs the Mac too.
    if (companion && out === undefined) relayed.at(-1)!({ ok: false, error: { code: 'hub_unreachable', message: 'needs the Walnut server' } })
    return out!
  }
  const ops = () => h.journal.records(JHOME).filter((r) => r.kind === 'op').map((r) => (r as unknown as { op: string }).op)
  return { refused, ops }
}

const replace = ['agent_memory_write', { mode: 'replace', content: '# fresh' }, 'A replace of MEMORY.md can only be made while your Mac answers; nothing was saved. An append is saved here.'] as const
const unread = ['task_send', { to: 'mtaskbbb-0002', text: 'hello' }, 'This host could not read its sessions just now; nothing was sent.'] as const
const exempt = ['usage_watch', { action: 'exempt', kind: 'docs', reason: 'a docs-only change, nothing to watch' }, 'usage_watch needs your Mac'] as const

describe('follower gateway and holdWrite: what the new ways into the hold take', () => {
  it('nobody leading elsewhere: a memory replace and a send get the refusal as before; a usage_watch write is held', () => {
    const r = rig(false)
    for (const [name, args, message] of [replace, unread]) {
      const answer = r.refused(name, { ...args }, message)
      expect(answer, name).toMatchObject({ ok: false, error: { code: 'needs_leader', message } })
    }
    expect(r.refused(exempt[0], { ...exempt[1] }, exempt[2])).toMatchObject({ ok: true, result: { held: true, op: 'usage_watch' } })
    expect(r.ops()).toEqual(['usage_watch'])
  })

  it('a kept-local refusal holds a trigger_create, a memory append and a send naming the kept task; a MEMORY.md replace stands', () => {
    const r = rig(false)
    const kept = 'that task is kept local on your Mac. Nothing was done or saved; run it again once your Mac is back.'
    expect(r.refused('agent_memory_write', { content: 'x', task: 'mkeptaa-0001' }, kept, 'task_kept_local')).toMatchObject({ ok: true, result: { held: true, op: 'agent_memory_write' } })
    expect(r.refused('agent_memory_write', { content: '# all', mode: 'replace', task: 'mkeptaa-0001' }, kept, 'task_kept_local')).toMatchObject({ ok: false, error: { code: 'needs_leader' } })
    // The host's own server's hold refused while the companion leads (away-sends.ts): held here, never the companion's.
    expect(r.refused('task_send', { to: 'mkeptaa-0001', text: 'hi' }, kept, 'task_kept_local')).toMatchObject({ ok: true, result: { held: true, op: 'task_send' } })
    expect(r.refused('trigger_create', { run: 'true', prompt: 'p', description: 'd', every: '5m' }, kept, 'task_kept_local')).toMatchObject({ ok: true, result: { held: true, op: 'trigger_create' } })
    expect(r.refused('board_edit', { edits: [{ old: 'a', new: 'b' }], task: 'mkeptaa-0001' }, kept, 'task_kept_local')).toMatchObject({ ok: true, result: { held: true, op: 'board_edit' } })
    expect(r.ops()).toEqual(['agent_memory_write', 'task_send', 'trigger_create', 'board_edit'])
  })

  it('nobody leading elsewhere: an own-task write whose route has no away row is held, a kept-local-only one is not', () => {
    const r = rig(false)
    expect(r.refused('thread_update', { id: 'th-abcdef', state: 'working' }, 'A thread is the leader\'s to write')).toMatchObject({ ok: true, result: { held: true, op: 'thread_update' } })
    expect(r.refused('board_edit', { edits: [{ old: 'a', new: 'b' }] }, 'The Board of that task is not kept on this host')).toMatchObject({ ok: false, error: { code: 'needs_leader' } })
    expect(r.ops()).toEqual(['thread_update'])
  })

  it('the companion leading and taking nothing: a message and a memory write are held, as before this change', () => {
    const r = rig(true)
    for (const [name, args, message] of [replace, unread, exempt]) {
      expect(r.refused(name, { ...args }, message), name).toMatchObject({ ok: true, result: { held: true, op: name } })
    }
    expect(r.ops()).toEqual(['agent_memory_write', 'task_send', 'usage_watch'])
  })
})
