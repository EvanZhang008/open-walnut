/**
 * A copy kind of many MB on a slow link (core/replication/wire-turns.ts): its puts are small, each waits
 * while another kind's round runs on that host, and its round ends after a while with the rest left to
 * the next one, which asks only for that.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

vi.mock('../../../src/constants.js', async () => (await import('../../helpers/mock-constants.js')).createMockConstants('walnut-wire-turns'))

import { buildKindManifest, runKindRound, type LeaderKind } from '../../../src/core/replication/kind-leader.js'
import { runCopyRound, type CopyKind, type CopyTarget } from '../../../src/core/replication/kinds/copy-kind.js'
import { copyKinds } from '../../../src/core/replication/kinds/index.js'
import { _resetReplicaStatusForTesting } from '../../../src/core/replication/replica-status.js'
import { WIRE_WAIT_MS, onWire } from '../../../src/core/replication/wire-turns.js'

interface Row { id: string; words: string }
const rows = (n: number): Row[] => Array.from({ length: n }, (_, i) => ({ id: `r-${i}`, words: 'x'.repeat(1_000) }))
const kind = (roundMs: number): LeaderKind<Row> => ({ kind: 'long', schemaVersion: 1, key: (r) => r.id, hash: (r) => r.id, goesLast: { putBytes: 1_500, roundMs } })

/** A host that holds what it was put, and says what it lacks. */
function host() {
  const has = new Set<string>()
  const puts: Array<{ rows: string[]; last: boolean }> = []
  const target = { id: 'host:devbox', kind: 'host', label: 'devbox', post: async (p: Record<string, unknown>) => {
    if (p.op === 'sync') return { ok: true, reply: { ok: true, need: (p.entries as Array<{ k: string }>).map((e) => e.k).filter((k) => !has.has(k)), held: 0, removed: 0 } }
    const ids = (p.rows as Row[]).map((r) => r.id)
    for (const id of ids) has.add(id)
    puts.push({ rows: ids, last: p.last === true })
    return { ok: true, reply: { ok: true, stored: ids.length, held: 0 } }
  } }
  return { target: target as unknown as CopyTarget, puts }
}

beforeEach(() => { _resetReplicaStatusForTesting() })
afterEach(() => { vi.useRealTimers() })

it('the threads are such a kind, and the last; no other kind is', () => {
  expect(copyKinds().filter((k) => k.goesLast).map((k) => k.kind)).toEqual(['threads'])
  expect(copyKinds().at(-1)!.kind).toBe('threads')
})

it('its puts are its own small ones, and each waits for the round of another kind on that host', async () => {
  const { target, puts } = host()
  const manifest = await buildKindManifest(kind(60_000), rows(3))
  let done!: () => void
  const other = onWire('host:devbox', () => new Promise<void>((r) => { done = r }))
  // Another host's round is none of its own.
  const elsewhere = onWire('host:otherbox', () => new Promise<void>(() => {}))
  void elsewhere
  const round = runKindRound(kind(60_000), manifest, target)
  await new Promise((r) => setImmediate(r))
  expect(puts).toEqual([])
  done()
  await other
  expect(await round).toMatchObject({ action: 'synced', sent: 3 })
  expect(puts).toEqual([{ rows: ['r-0'], last: false }, { rows: ['r-1'], last: false }, { rows: ['r-2'], last: true }])
})

it('it is not held back for good', async () => {
  vi.useFakeTimers()
  const { target, puts } = host()
  const manifest = await buildKindManifest(kind(60 * 60_000), rows(1), async () => {})
  void onWire('host:stuckbox', () => new Promise<void>(() => {}))
  const round = runKindRound(kind(60 * 60_000), manifest, { ...target, id: 'host:stuckbox' })
  await vi.advanceTimersByTimeAsync(WIRE_WAIT_MS - 1)
  expect(puts).toEqual([])
  await vi.advanceTimersByTimeAsync(1)
  expect(await round).toMatchObject({ action: 'synced', sent: 1 })
})

it('its round ends when its time is over; the next one asks for what is left, and no put of the first said it was the last', async () => {
  const { target, puts } = host()
  const k = { ...kind(0), ordered: false, digest: false } as unknown as CopyKind<Row>
  const manifest = await buildKindManifest(k, rows(3))
  expect(await runCopyRound(k, manifest, target, { asOf: 1 })).toMatchObject({ action: 'synced', sent: 1, more: true })
  expect(await runCopyRound(k, manifest, target, { asOf: 2 })).toMatchObject({ action: 'synced', sent: 1, more: true })
  const end = await runCopyRound(k, manifest, target, { asOf: 3 })
  expect(end).toMatchObject({ action: 'synced', sent: 1 })
  expect(end.more).toBeUndefined()
  expect(puts).toEqual([{ rows: ['r-0'], last: false }, { rows: ['r-1'], last: false }, { rows: ['r-2'], last: true }])
})
