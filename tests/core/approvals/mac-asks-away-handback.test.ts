/**
 * The Mac back: the person's answer to one of its own asks, given on the cloud companion while it was
 * away, becomes his answer in the Mac's store (src/core/offline-merge/apply-approval-answer.ts), on two
 * real stores and the real drain between them (tests/helpers/led-handback-world.ts).
 *
 * How the companion takes the answer: tests/web/routes/mac-asks-away-cloud.test.ts.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'
import { supersedesProofOf } from '../../../src/core/approvals/cli-token.js'
import { DETAIL, HOST, SID, makeWorld, type World } from '../../helpers/led-handback-world.js'

const constantsBase = createMockConstants('walnut-mac-asks-away-handback')

let bridgeCfg: { enabled: boolean; url?: string; token?: string } = { enabled: false }
vi.mock('../../../src/integrations/cloud-bridge-config.js', async (orig) => ({
  ...(await orig<typeof import('../../../src/integrations/cloud-bridge-config.js')>()),
  getBridgeConfigForHost: async () => bridgeCfg,
}))
vi.mock('../../../src/core/leader/led-asks-tell.js', () => ({ leadsHost: async () => false, deliverToLedSession: async () => 'not_delivered' }))
vi.mock('../../../src/web/routes/v1-control-relay.js', async (orig) => ({
  ...(await orig<typeof import('../../../src/web/routes/v1-control-relay.js')>()),
  callPrimaryControl: async () => ({ ok: false, failure: { kind: 'unreachable' } }),
}))
const env = vi.hoisted(() => {
  const before = process.env.WALNUT_CAPABILITIES
  process.env.WALNUT_CAPABILITIES = 'public-door,bridge-door,cloud-exec,backup-leader,lead-approvals'
  return { before }
})

let w: World

beforeAll(async () => {
  w = await makeWorld({
    constants: constantsBase,
    graph: (cloud) => { vi.resetModules(); vi.doMock('../../../src/constants.js', () => ({ ...constantsBase, CLOUD_MODE: cloud })) },
    setBridge: (cfg) => { bridgeCfg = cfg },
  })
  await w.drain()
}, 120_000)

afterAll(async () => {
  if (env.before === undefined) delete process.env.WALNUT_CAPABILITIES
  else process.env.WALNUT_CAPABILITIES = env.before
  await w?.close()
})
beforeEach(async () => { await w.wipe() })
afterEach(() => { vi.useRealTimers() })

const HOUR = 60 * 60_000
const PHONE = { name: 'my-phone', kind: 'iphone' as const }

const macAsk = (over: Record<string, unknown> = {}) => w.mac.store.createApproval({
  what: 'Push the marina release', detail: DETAIL, detailRole: 'technical', outsideSwitch: true, untilBack: true, singleUse: true,
  requester: { host: HOST, taskId: w.taskId, sessionId: SID, identity: 'verified' }, ...over,
})
type Made = Awaited<ReturnType<typeof macAsk>>
/** The companion kept his answer (approvals/mac-asks-away.ts), `agoMs` before now. */
const kept = (a: Made['approval'], decision: string, over: Record<string, unknown> = {}, agoMs = 0) => {
  const r = w.companion.journal.appendForMac({ kind: 'approval-answer', askId: a.id, decision, digest: a.digest, device: PHONE, madeAt: Date.now() - agoMs, ...over }, { opId: `aa-${a.id}`, limit: true })
  expect(r).toMatchObject({ ok: true })
}
const spend = (m: Made) => w.mac.store.consumeApproval(m.approval.id, { token: m.waitToken, digest: m.approval.digest, detail: DETAIL, requester: w.asker })

describe('his answer, given while the Mac was away, on the Mac', () => {
  it('a yes given longer ago than a yes is taken for: recorded at his tap, and its command spends it once from when the Mac heard it', async () => {
    const m = await macAsk()
    // The ask is older than the tap; both are older than the hour a yes is taken for (ANSWER_TAKE_MS).
    const file = `${w.HOME}/approvals/approvals.json`
    const { default: fsp } = await import('node:fs/promises')
    const tapped = Date.now() - 2 * HOUR
    kept(m.approval, 'approve', {}, 2 * HOUR)
    const store = JSON.parse(await fsp.readFile(file, 'utf8')) as { approvals: Array<Record<string, unknown>> }
    expect(store.approvals).toHaveLength(1)

    expect(await w.drain()).toMatchObject({ failed: 0 })
    const rec = (await w.mac.store.getApproval(m.approval.id))!
    expect(rec).toMatchObject({ status: 'approved', answer: { decision: 'approve', mode: 'tap', device: PHONE } })
    // Never a tap from before the ask itself, whatever the other box's clock said.
    expect(Date.parse(rec.answer!.at)).toBe(Math.max(tapped, Date.parse(rec.createdAt)))
    expect(Date.now() - Date.parse(rec.answer!.heardAt!)).toBeLessThan(30_000)

    expect((await w.mac.store.waitApproval(m.approval.id, m.waitToken, 0)).approval.status).toBe('approved')
    expect(await spend(m)).toMatchObject({ used: true })
    await expect(spend(m)).rejects.toMatchObject({ code: 'approval_used' })
    expect(w.companion.journal.companionJournalRecords().filter((r) => r.kind === 'approval-answer'), 'taken off the journal').toEqual([])
  })

  it('the time to take a yes counts from when the Mac heard it, and still ends', async () => {
    const { answerHeardAt, ANSWER_TAKE_MS } = await import('../../../src/core/approvals/types.js')
    const at = '2026-12-01T10:00:00.000Z', heardAt = '2026-12-01T12:00:00.000Z'
    const answer = { decision: 'approve' as const, at, mode: 'tap' as const, device: PHONE }
    expect(answerHeardAt({ answer: { ...answer, heardAt } })).toBe(Date.parse(heardAt))
    expect(answerHeardAt({ answer })).toBe(Date.parse(at))
    const m = await macAsk()
    kept(m.approval, 'approve')
    await w.drain()
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + ANSWER_TAKE_MS + 60_000 })
    await expect(spend(m)).rejects.toMatchObject({ code: 'approval_expired' })
  })

  it('a no is his no: its command reads denied and spends nothing', async () => {
    const m = await macAsk()
    kept(m.approval, 'deny')
    await w.drain()
    expect((await w.mac.store.waitApproval(m.approval.id, m.waitToken, 0)).approval).toMatchObject({ status: 'denied', answer: { decision: 'deny', device: PHONE } })
    await expect(spend(m)).rejects.toMatchObject({ code: 'not_approved' })
  })

  it('the first answer stands: one given on the Mac before the drain is not changed, and an ask withdrawn meanwhile stays withdrawn', async () => {
    const m = await macAsk()
    await w.mac.store.answerApproval(m.approval.id, { decision: 'deny', device: { name: 'Web console', kind: 'web' } })
    kept(m.approval, 'approve')
    expect(await w.drain()).toMatchObject({ failed: 0 })
    expect(await w.mac.store.getApproval(m.approval.id)).toMatchObject({ status: 'denied', answer: { device: { kind: 'web' } } })

    const gone = await macAsk({ what: 'Rotate the marina key', requester: { ...w.asker, taskId: 't-acme-keys', sessionId: 's-acme-keys' } })
    await w.mac.store.cancelApproval(gone.approval.id, gone.waitToken, 'the script was stopped')
    kept(gone.approval, 'approve')
    expect(await w.drain()).toMatchObject({ failed: 0 })
    expect((await w.mac.store.getApproval(gone.approval.id))?.status).toBe('canceled')
  })

  it.each([
    ['another request than the ask', { digest: 'ab'.repeat(32) }],
    ['a decision that is neither', { decision: 'maybe' }],
    ['a device kind no person answers with', { device: { name: 'cron', kind: 'cli' } }],
    ['no device', { device: null }],
  ])('a record that is not his answer to this ask decides nothing (%s)', async (_name, over) => {
    const m = await macAsk()
    kept(m.approval, 'approve', over)
    await w.drain()
    expect((await w.mac.store.getApproval(m.approval.id))?.status).toBe('pending')
  })

  it('a yes that needs the master password is never taken from the companion', async () => {
    const m = await macAsk({ singleUse: undefined, needsPasswords: true })
    kept(m.approval, 'approve')
    await w.drain()
    expect((await w.mac.store.getApproval(m.approval.id))?.status).toBe('pending')
  })

  it('a host\'s journal never carries one: only the companion the person used', async () => {
    const m = await macAsk()
    const { applyV2, RefusedWrite, MAC_DRAINS, LEGACY_HOST_DRAINS_CAP } = w.mac.kinds
    const ctx = { hostKey: HOST, at: Date.now(), offset: 0, conflicts: {} as never, remap: new Map<string, string>(), result: { replayed: 0, skipped: 0 } }
    const record = { seq: 1, at: Date.now(), kind: 'approval-answer', askId: m.approval.id, decision: 'approve', digest: m.approval.digest, device: PHONE, madeAt: Date.now() }
    await expect(applyV2(ctx, record)).rejects.toBeInstanceOf(RefusedWrite)
    expect((await w.mac.store.getApproval(m.approval.id))?.status).toBe('pending')
    // Told to hosts after every kind a host writes, so an older host drops nothing it needs.
    expect(MAC_DRAINS.indexOf('approval-answer')).toBeGreaterThanOrEqual(LEGACY_HOST_DRAINS_CAP)
  })

  describe('the same step asked again on the companion, with his answer to the Mac\'s ask', () => {
    /** The companion made it with the answer he had given there (store.ts CreateInput answered); its command waits on it. */
    const carried = async (m: Made, decision: 'approve' | 'deny', waited = true) => {
      kept(m.approval, decision)
      const y = await w.companion.store.createApproval({
        what: 'Push the marina release', detail: DETAIL, detailRole: 'technical', outsideSwitch: true, untilBack: true, singleUse: true,
        requester: { ...w.asker }, led: { host: HOST, epoch: 2 }, supersedes: { id: m.approval.id, proof: supersedesProofOf(m.waitToken) }, answered: { decision, device: PHONE },
      })
      if (waited) await w.companion.store.waitApproval(y.approval.id, y.waitToken, 0)
      await w.journaled(y.approval.id, (v) => !waited || !!v.askerWaitedAt)
      return y
    }

    it('one yes is used once: the Mac\'s ask, not used, is withdrawn for the one its command waits on', async () => {
      const m = await macAsk()
      const y = await carried(m, 'approve')
      expect(y.approval.status).toBe('approved')
      await w.drain()
      await vi.waitFor(async () => expect(await w.mac.store.getApproval(m.approval.id)).toMatchObject({ status: 'canceled', supersededBy: y.approval.id }), { timeout: 10_000 })
      await expect(spend(m)).rejects.toMatchObject({ code: 'not_approved' })
    })

    it('its command never heard of the new one and waits on the Mac\'s: that yes stands and is used', async () => {
      const m = await macAsk()
      await carried(m, 'approve', false)
      await w.drain()
      await vi.waitFor(async () => expect((await w.mac.store.getApproval(m.approval.id))?.status).toBe('approved'), { timeout: 10_000 })
      expect(await spend(m)).toMatchObject({ used: true })
    })

    it('a no stays his no on the Mac, marked read: its session is not told a second time', async () => {
      const m = await macAsk()
      await carried(m, 'deny')
      await w.drain()
      await vi.waitFor(async () => expect(await w.mac.store.getApproval(m.approval.id)).toMatchObject({ status: 'denied', readAt: expect.any(String) }), { timeout: 10_000 })
    })
  })

  it('the switch off on the Mac: an answer he gave before is still taken', async () => {
    const m = await macAsk()
    kept(m.approval, 'approve')
    await w.setExperiment(false)
    await w.drain()
    expect((await w.mac.store.getApproval(m.approval.id))?.status).toBe('approved')
  })
})
