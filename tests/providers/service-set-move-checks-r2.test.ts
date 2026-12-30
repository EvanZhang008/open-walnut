/**
 * What a service set move asks the shared daemon before it touches anything, review round 2
 * (src/providers/service-set-move-checks.ts), with a fake link:
 *   M5  a daemon older than the per-Walnut split keeps one trigger and job set for every Walnut, so
 *       the move must not send it an empty set (that clears the other Walnut's triggers too);
 *   M3  a trigger the offline journal holds stays armed even after an empty set, and a fire not
 *       acked stays there: both are no drop;
 *   M2  each disarmed trigger's exact memory (seen items, cursor) is taken from the shared daemon
 *       and handed to the set's daemon, so its first check there does not report every item again.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { dropWalnutScope, moveBlocker, seedTriggerMemory, SeedRefusedForGood, SNAPSHOT_NOTHING, SNAPSHOT_SOON, takeTriggerMemory, type MoveCheckLink } from '../../src/providers/service-set-move-checks.js'

const HOME = '/home/u/.open-walnut'

function link(caps: string[], reply: (cmd: string, params: Record<string, unknown>) => Record<string, unknown> = () => ({ ok: true })) {
  const sent: Array<{ cmd: string; params: Record<string, unknown> }> = []
  const l: MoveCheckLink = {
    hostKey: 'h', home: HOME,
    send: async (cmd, params) => { sent.push({ cmd, params }); return reply(cmd, params) },
    hasCapability: (c) => caps.includes(c),
    workUnderWay: () => 0,
    walnutId: async () => '0123456789abcdef0123',
  }
  return { l, sent }
}

describe('moveBlocker and dropWalnutScope (M5, M3)', () => {
  it('M5: a daemon with no walnut-scope-v1 blocks the move, and is never sent an empty set', async () => {
    expect(await moveBlocker(link([]).l, [])).toMatch(/older than the per-Walnut split \(no walnut-scope-v1\).*clear the other Walnut's too/)
    const { l, sent } = link(['plugin-jobs-v1'])
    await expect(dropWalnutScope(l)).rejects.toThrow(/walnut-scope-v1/)
    expect(sent).toEqual([])
  })

  it('M2: triggers there and no way to take their memory block the move; none, or a daemon that can, do not', async () => {
    expect(await moveBlocker(link(['walnut-scope-v1']).l, ['t1'])).toMatch(/no trigger-state-snapshot-v1/)
    expect(await moveBlocker(link(['walnut-scope-v1']).l, [])).toBe(null)
    expect(await moveBlocker(link(['walnut-scope-v1', 'trigger-state-snapshot-v1']).l, ['t1'])).toBe(null)
  })

  it('M3: a trigger left armed by a journal hold, or one with fires still to deliver, is no drop', async () => {
    const caps = ['walnut-scope-v1']
    await expect(dropWalnutScope(link(caps, () => ({ ok: true, armed: 1, draining: 0 })).l)).rejects.toThrow(/1 of this Walnut's triggers there stay armed/)
    await expect(dropWalnutScope(link(caps, () => ({ ok: true, armed: 0, draining: 2 })).l)).rejects.toThrow(/2 of this Walnut's triggers there still have fires/)
    await expect(dropWalnutScope(link(caps, () => ({ ok: true, armed: 0, draining: 0 })).l)).resolves.toBeUndefined()
  })
})

describe('takeTriggerMemory and seedTriggerMemory (M2)', () => {
  const state = { epoch: 'e', seq: 3, seen: { a: 1 } }
  const ok = (tid: string) => ({ ok: true, supported: true, complete: true, frozen: true, triggerId: tid, state, digest: `d-${tid}`, seenReliableUntil: Date.now() + 86_400_000 })

  it('takes each trigger\'s exact state after the drop, waits out a check still running, skips one with nothing kept', async () => {
    let tries = 0
    const { l, sent } = link(['trigger-state-snapshot-v1'], (_cmd, p) => {
      if (p.triggerId === 'busy' && tries++ < 2) return { ok: true, supported: false, reason: 'check_running' }
      if (p.triggerId === 'none') return { ok: true, supported: false, reason: 'state_missing' }
      return ok(String(p.triggerId))
    })
    const waits: number[] = []
    const got = await takeTriggerMemory(l, ['t1', 'busy', 'none'], async (ms) => { waits.push(ms) })
    expect(got).toEqual([{ triggerId: 't1', state, digest: 'd-t1' }, { triggerId: 'busy', state, digest: 'd-busy' }])
    expect(sent.every((s) => s.cmd === 'triggers.state.snapshot' && s.params.home === HOME)).toBe(true)
    expect(waits).toEqual([2_000, 2_000])
  })

  it('L2: a fire not acked yet is waited out (about 30 s), past that the move gives up', async () => {
    let tries = 0
    const { l } = link(['trigger-state-snapshot-v1'], (_cmd, p) => (tries++ < 8 ? { ok: true, supported: false, reason: 'pending_fires' } : ok(String(p.triggerId))))
    const waits: number[] = []
    expect(await takeTriggerMemory(l, ['t1'], async (ms) => { waits.push(ms) })).toEqual([{ triggerId: 't1', state, digest: 'd-t1' }])
    expect(waits).toHaveLength(8)
    const never = link(['trigger-state-snapshot-v1'], () => ({ ok: true, supported: false, reason: 'pending_fires' }))
    const waited: number[] = []
    await expect(takeTriggerMemory(never.l, ['t1'], async (ms) => { waited.push(ms) })).rejects.toThrow(/\(pending_fires\)/)
    expect(waited.reduce((a, b) => a + b, 0)).toBe(28_000)
  })

  it('every refusal triggers.state.snapshot can give is classified: waited out, nothing to carry, or a give-up on purpose', () => {
    const src = fs.readFileSync(path.join(__dirname, '../../src/providers/trigger-state-snapshot-core.ts'), 'utf8')
    const union = src.slice(src.indexOf('export type TriggerStateSnapshotReason'), src.indexOf(';', src.indexOf('export type TriggerStateSnapshotReason')))
    const reasons = [...union.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]!)
    expect(reasons.length).toBeGreaterThan(15)
    // A refusal no short wait changes: the move gives up (nothing was stopped) and tries again later.
    const GIVE_UP = new Set(['sidecar_missing', 'home_required', 'trigger_id_invalid', 'socket_not_owner', 'scope_unknown', 'still_configured', 'held_in_unnamed_scope',
      'state_not_regular_file', 'state_too_large', 'state_unreadable', 'state_changed_during_read', 'state_corrupt', 'state_unknown_field',
      'shared_copy_newer', 'mtime_in_future'])
    const unclassified = reasons.filter((r) => !SNAPSHOT_SOON.has(r) && !SNAPSHOT_NOTHING.has(r) && !GIVE_UP.has(r))
    expect(unclassified, 'a new snapshot refusal: add it to SNAPSHOT_SOON or SNAPSHOT_NOTHING (service-set-move-checks.ts), or to GIVE_UP here').toEqual([])
  })

  it('a memory that cannot be taken gives the move up', async () => {
    const { l } = link(['trigger-state-snapshot-v1'], () => ({ ok: true, supported: false, reason: 'state_corrupt' }))
    await expect(takeTriggerMemory(l, ['t1'], async () => {})).rejects.toThrow(/trigger t1: its memory could not be taken \(state_corrupt\)/)
  })

  it('S1: a memory holding an entry older than 30 days is still carried, whole', async () => {
    // A watcher that has not fired since an old item aged out keeps that entry (pruned only on a fire).
    const old = Date.now() - 40 * 86_400_000
    const aged = { epoch: 'e', seq: 9, seen: { gone: old, fresh: Date.now() - 1_000 } }
    const { l } = link(['trigger-state-snapshot-v1'], () => ({ ...ok('t1'), state: aged, seenReliableUntil: old + 30 * 86_400_000 }))
    expect(await takeTriggerMemory(l, ['t1'], async () => {})).toEqual([{ triggerId: 't1', state: aged, digest: 'd-t1' }])
  })

  it('hands each to the set\'s daemon; one it already keeps stays; a daemon that can never take it is a refusal for good', async () => {
    const memory = [{ triggerId: 't1', state, digest: 'd-t1' }, { triggerId: 't2', state, digest: 'd-t2' }]
    const { l, sent } = link(['trigger-state-seed-v1'], (_c, p) => (p.triggerId === 't2' ? { ok: true, seeded: false, reason: 'state_exists' } : { ok: true, seeded: true }))
    expect(await seedTriggerMemory(l, memory)).toEqual({ left: [], refused: [], kept: ['t2'] })
    expect(sent).toEqual(memory.map((m) => ({ cmd: 'triggers.state.seed', params: { home: HOME, ...m } })))
    await expect(seedTriggerMemory(link([]).l, memory)).rejects.toThrow(SeedRefusedForGood)
    // A trigger the set's daemon holds already is refused for good, and the rest still go.
    expect(await seedTriggerMemory(link(['trigger-state-seed-v1'], (_c, p) => (p.triggerId === 't1' ? { ok: true, seeded: false, reason: 'armed' } : { ok: true, seeded: true })).l, memory))
      .toEqual({ left: [], refused: ['trigger t1: armed'] })
    expect(await seedTriggerMemory(link([]).l, [])).toEqual({ left: [], refused: [] })
  })

  it('what a cut, a timeout or a failed write ended stays owed: that one and, after a lost answer, every one after it', async () => {
    const memory = [{ triggerId: 't1', state, digest: 'd-t1' }, { triggerId: 't2', state, digest: 'd-t2' }, { triggerId: 't3', state, digest: 'd-t3' }]
    // The set's daemon failed its write of t1: t1 is owed, t2 and t3 went.
    const wrote = link(['trigger-state-seed-v1'], (_c, p) => (p.triggerId === 't1' ? { ok: true, seeded: false, reason: 'write_failed' } : { ok: true, seeded: true }))
    expect(await seedTriggerMemory(wrote.l, memory)).toEqual({ left: [memory[0]], refused: [] })
    // The link cut (or the 15 s timeout) at t2: t2 and t3 are owed.
    const cut = link(['trigger-state-seed-v1'])
    cut.l.send = async (_cmd, p) => { if (p.triggerId === 't2') throw new Error('the link dropped'); return { ok: true, seeded: true } }
    expect(await seedTriggerMemory(cut.l, memory)).toEqual({ left: memory.slice(1), refused: [] })
    // No answer (ok: false): owed too.
    expect((await seedTriggerMemory(link(['trigger-state-seed-v1'], () => ({ ok: false, error: 'not connected' })).l, memory)).left).toEqual(memory)
  })

  it('an answer no resend changes (another Walnut\'s socket, an unknown command) is a refusal for good of that trigger, the rest still go', async () => {
    const memory = [{ triggerId: 't1', state, digest: 'd-t1' }, { triggerId: 't2', state, digest: 'd-t2' }]
    const foreign = link(['trigger-state-seed-v1'], (_c, p) => (p.triggerId === 't1' ? { ok: false, error: 'triggers.state.seed: this socket speaks for another Walnut', errorKind: 'not_owner' } : { ok: true, seeded: true }))
    expect(await seedTriggerMemory(foreign.l, memory)).toEqual({ left: [], refused: ['trigger t1: not_owner'] })
    const lost = link(['trigger-state-seed-v1'], () => ({ ok: false, error: 'unknown command: triggers.state.seed' }))
    expect((await seedTriggerMemory(lost.l, memory)).left).toEqual([])
  })
})
