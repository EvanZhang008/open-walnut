/**
 * `approval-state`: the journal kind that carries a led ask's state from the cloud companion to
 * the Mac (src/core/approvals/led-state.ts writes it, src/core/offline-merge/apply-approval-state.ts
 * applies it), on two real stores with the companion's journal door between them
 * (tests/helpers/led-handback-world.ts).
 *
 * Pinned:
 *   - the kind is written only for a Mac that names it in its drain; what changed while it was
 *     not named is written again the moment it is, in that same drain;
 *   - the Mac names it only while the experiment is on in its settings: off, no such record is
 *     handed out, none acts, and none is lost for the day it is on again;
 *   - one record per change, each with a higher count of the ask's changes; the Mac keeps the
 *     newest whatever the order, and a record met again changes nothing;
 *   - only the companion's journal carries it: one from a host's is refused;
 *   - a change asks the Mac to drain at once.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'
import { makeWorld, until, type World } from '../../helpers/led-handback-world.js'

const constantsBase = createMockConstants('walnut-drain-approval-state')
const ROOT = path.resolve(__dirname, '../../..')

let bridgeCfg: { enabled: boolean; url?: string; token?: string } = { enabled: false }
vi.mock('../../../src/integrations/cloud-bridge-config.js', async (orig) => ({
  ...(await orig<typeof import('../../../src/integrations/cloud-bridge-config.js')>()),
  getBridgeConfigForHost: async () => bridgeCfg,
}))
vi.mock('../../../src/core/session-message-queue.js', async (orig) => ({
  ...(await orig<typeof import('../../../src/core/session-message-queue.js')>()),
  sendMessageToSession: vi.fn(async () => ({ id: 'msg-1' })),
}))
vi.mock('../../../src/core/leader/led-asks-tell.js', () => ({ leadsHost: async () => false, deliverToLedSession: async () => 'not_delivered' }))
/** What the companion asked of the Mac over its bridge. */
const due = vi.hoisted(() => ({ asks: [] as string[] }))
vi.mock('../../../src/web/routes/v1-control-relay.js', async (orig) => ({
  ...(await orig<typeof import('../../../src/web/routes/v1-control-relay.js')>()),
  callPrimaryControl: async (name: string) => { due.asks.push(name); return { ok: false, failure: { kind: 'unreachable' } } },
}))
const env = vi.hoisted(() => {
  const before = process.env.WALNUT_CAPABILITIES
  process.env.WALNUT_CAPABILITIES = 'public-door,bridge-door,cloud-exec,backup-leader,lead-approvals'
  return { before }
})

let w: World
let apply: typeof import('../../../src/core/offline-merge/apply-approval-state.js')
let refusals: typeof import('../../../src/core/offline-merge/patch-check.js')

beforeAll(async () => {
  w = await makeWorld({
    constants: constantsBase,
    graph: (cloud) => { vi.resetModules(); vi.doMock('../../../src/constants.js', () => ({ ...constantsBase, CLOUD_MODE: cloud })) },
    setBridge: (cfg) => { bridgeCfg = cfg },
  })
  // The Mac's own modules (its graph was loaded last).
  apply = await import('../../../src/core/offline-merge/apply-approval-state.js')
  refusals = await import('../../../src/core/offline-merge/patch-check.js')
}, 120_000)

afterAll(async () => {
  if (env.before === undefined) delete process.env.WALNUT_CAPABILITIES
  else process.env.WALNUT_CAPABILITIES = env.before
  await w?.close()
})

const mirror = (id: string) => w.mac.mirrors.ledMirror(id)
const ctx = (hostKey = 'companion') => ({ hostKey, at: Date.now(), offset: 0, remap: new Map(), result: { rounds: 0, records: 0, imported: 0, settled: 0, replayed: 0, skipped: 0, failed: 0 } }) as never as Parameters<typeof apply.applyApprovalState>[0]

describe('the kind is written only for a Mac that drains it', () => {
  it('before the Mac ever named the kind nothing is written; its first drain that names it gets every led ask\'s state, in that drain', async () => {
    expect(w.companion.journal.macDrains('approval-state')).toBe(false)
    const y = (await w.ask('Push the release')).approval
    await w.answer(y)
    expect(w.stateRecords()).toEqual([])
    expect(due.asks).toEqual([])
    expect(await w.drain()).toMatchObject({ failed: 0, replayed: 1 })
    expect(w.companion.journal.macDrains('approval-state')).toBe(true)
    expect((await mirror(y.id))?.view).toEqual(w.companion.store.viewOf((await w.companion.store.getApproval(y.id))!))
    expect(w.stateRecords()).toEqual([])
  })

  it('the Mac names the kind only while the experiment is on in its settings', async () => {
    const all = [...w.mac.kinds.APPLIED_V2_KINDS]
    expect(all).toContain('approval-state')
    expect(await w.mac.kinds.drainedV2Kinds()).toEqual(all)
    await w.setExperiment(false)
    expect(await w.mac.kinds.drainedV2Kinds()).toEqual(all.filter((k) => k !== 'approval-state'))
    await w.setExperiment(true)
    // A host is told the same list with the experiment on or off: no host writes this kind.
    expect(w.mac.kinds.MAC_DRAINS).not.toContain('approval-state')
    // The drain names what that function says, and judges a record by the same list.
    const text = fs.readFileSync(path.join(ROOT, 'src/core/offline-handover.ts'), 'utf8')
    expect(text).toContain('kinds: await drainedV2Kinds(conn.hostKey),')
    expect(text).toContain("conn.send('offline.drain', { home: WALNUT_HOME, ...(v2 ? { kinds: [...batch.kinds] } : {}), ...(past > 0 ? { after: past } : {}) }, RPC_TIMEOUT_MS)")
    expect(text).toContain('const known = V1_KINDS.has(record.kind) || batch.kinds.includes(record.kind);')
    // Never the whole list again: a kind whose experiment is off would be named.
    const code = text.split('\n').filter((l) => !/^\s*(\/\/|\/?\*)/.test(l)).join('\n')
    expect(code).not.toContain('APPLIED_V2_KINDS')
  })
})

describe('the experiment turned off on the Mac', () => {
  beforeEach(async () => { await w.wipe() })

  it('with no ask left unfinished, the states already written are still handed out, once; then the kind is named no more, changes meanwhile write none, and turning it on again brings the newest state', async () => {
    const { approval: y, waitToken } = await w.ask('Push the release')
    // He said no: nothing waits for him, and there is no yes for its command to take.
    await w.answer(y, 'deny')
    expect(w.stateRecords()).toHaveLength(2)
    await w.setExperiment(false)
    // The companion's answer says states of the kind still wait in its journal: the same drain takes them, then stops naming it.
    expect(await w.drain()).toMatchObject({ failed: 0, replayed: 2 })
    expect((await mirror(y.id))?.view.status).toBe('denied')
    expect(w.stateRecords(), 'none left behind in the journal').toEqual([])
    expect(w.companion.journal.macDrains('approval-state')).toBe(false)
    // Its command reads his no meanwhile: the companion writes nothing for a Mac that does not take it.
    expect((await w.companion.store.waitApproval(y.id, waitToken, 0)).approval.status).toBe('denied')
    expect(w.stateRecords()).toEqual([])
    expect(await w.drain()).toMatchObject({ failed: 0, replayed: 0 })
    expect((await mirror(y.id))?.view.readAt).toBeUndefined()
    await w.setExperiment(true)
    expect(await w.drain()).toMatchObject({ failed: 0 })
    expect((await mirror(y.id))?.view).toMatchObject({ status: 'denied', readAt: expect.any(String) })
    expect(w.stateRecords()).toEqual([])
  })

  it('with an ask that still waits for him, the Mac hears of it all the same and of its end, and the companion takes no new one for it', async () => {
    const y = (await w.ask('Push the release')).approval
    expect(w.stateRecords()).toHaveLength(1)
    // Turned off before the Mac ever drained: the companion's answer says it holds an ask, and the same drain brings it.
    await w.setExperiment(false)
    expect(await w.drain()).toMatchObject({ failed: 0, replayed: 1 })
    expect((await mirror(y.id))?.view.status).toBe('pending')
    expect(w.companion.journal.macDrains('approval-state')).toBe(true)
    expect(w.companion.ledState.macTakesLedAsksBack()).toBe(false)
    await w.answer(y, 'deny')
    expect(await w.drain()).toMatchObject({ failed: 0 })
    expect((await mirror(y.id))?.view.status).toBe('denied')
    // Over: the next drain names the kind no more.
    expect(await w.drain()).toMatchObject({ failed: 0, replayed: 0 })
    expect(w.companion.journal.macDrains('approval-state')).toBe(false)
  })
})

describe('one record per change, the newest wins on the Mac', () => {
  beforeEach(async () => { await w.wipe(); due.asks.length = 0 })

  it('every change writes one record with a higher count, and asks the Mac to drain at once', async () => {
    const { approval: y, waitToken } = await w.ask('Push the release')
    await until(() => due.asks.includes('server.journal.due'), 'the Mac is asked to drain')
    await w.answer(y)
    await w.companion.store.waitApproval(y.id, waitToken, 0)
    await w.companionConsume(y, waitToken)
    const recs = w.stateRecords()
    expect(recs.map((r) => [r.view.status, !!r.view.readAt, !!r.view.consumedAt])).toEqual([
      ['pending', false, false], ['approved', false, false], ['approved', true, false], ['approved', true, true],
    ])
    const revs = recs.map((r) => r.stateRev)
    expect(revs).toEqual([...revs].sort((a, b) => a - b))
    expect(new Set(revs).size).toBe(revs.length)
    expect(recs.map((r) => (r as unknown as { opId: string }).opId)).toEqual(revs.map((rev) => `as-${y.id}-${rev}`))
    expect(recs.map((r) => r.ended)).toEqual([false, true, true, true])
    // Nothing of a wait token or of the run that used the answer is in a record.
    expect(JSON.stringify(recs)).not.toMatch(/waitTokenHash|moreWaitTokenHashes|consumedBy/)
    expect(JSON.stringify(recs)).not.toContain(waitToken)

    // Applied newest first: the first is the mirror, every older one is skipped.
    const c = ctx()
    for (const r of [...recs].reverse()) await apply.applyApprovalState(c, r as never)
    expect((c as unknown as { result: { replayed: number; skipped: number } }).result).toMatchObject({ replayed: 1, skipped: 3 })
    expect(await mirror(y.id)).toMatchObject({ rev: revs.at(-1), view: { status: 'approved', consumedAt: expect.any(String) } })
    // The real drain hands them all again: nothing changes, and they leave the journal.
    const before = await mirror(y.id)
    expect(await w.drain()).toMatchObject({ failed: 0, replayed: 0, skipped: 4 })
    expect(await mirror(y.id)).toEqual(before)
    expect(w.stateRecords()).toEqual([])
  })

  it('a record from a host\'s journal, or one that is no led ask\'s state, is refused and writes no mirror', async () => {
    const y = (await w.ask('Push the release')).approval
    const [rec] = w.stateRecords()
    await expect(apply.applyApprovalState(ctx('build-box'), rec as never)).rejects.toBeInstanceOf(refusals.RefusedWrite)
    await expect(apply.applyApprovalState(ctx(), { ...rec, askId: 'apr-Ab3_xYz09-Qw' } as never)).rejects.toBeInstanceOf(refusals.RefusedWrite)
    await expect(apply.applyApprovalState(ctx(), { ...rec, stateRev: 'now' } as never)).rejects.toBeInstanceOf(refusals.RefusedWrite)
    expect(await mirror(y.id)).toBeUndefined()
  })
})
