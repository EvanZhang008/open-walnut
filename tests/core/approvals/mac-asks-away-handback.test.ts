/**
 * The Mac back: the person's answer to one of its own asks, given on the cloud companion while it was
 * away, becomes his answer in the Mac's store (src/core/offline-merge/apply-approval-answer.ts), on two
 * real stores and the real drain between them (tests/helpers/led-handback-world.ts).
 *
 * How the companion takes the answer: tests/web/routes/mac-asks-away-cloud.test.ts.
 */
import fs from 'node:fs'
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

const PHONE = { name: 'my-phone', kind: 'iphone' as const }

const macAsk = (over: Record<string, unknown> = {}) => w.mac.store.createApproval({
  what: 'Push the marina release', detail: DETAIL, detailRole: 'technical', outsideSwitch: true, untilBack: true, singleUse: true,
  requester: { host: HOST, taskId: w.taskId, sessionId: SID, identity: 'verified' }, ...over,
})
type Made = Awaited<ReturnType<typeof macAsk>>
/** The companion kept his answer (approvals/mac-asks-away.ts). */
const kept = (a: Made['approval'], decision: string, over: Record<string, unknown> = {}) => {
  const r = w.companion.journal.appendForMac({ kind: 'approval-answer', approvalId: a.id, decision, digest: a.digest, device: PHONE, madeAt: Date.now(), ...over }, { opId: `aa-${a.id}-${Date.now()}`, coalesce: false, limit: true })
  expect(r).toMatchObject({ ok: true })
}
const spend = (m: Made) => w.mac.store.consumeApproval(m.approval.id, { token: m.waitToken, digest: m.approval.digest, detail: DETAIL, requester: w.asker })

/** What the letters of the drains `run` makes say of approvals, one line each. */
const toldBy = async (run: () => Promise<unknown>): Promise<string[]> => {
  const { conflictDir, readConflictLog } = await import('../../../src/core/offline-merge/conflict-log.js')
  const { buildConflictLetter } = await import('../../../src/core/offline-merge/letter.js')
  const ids = () => { try { return fs.readdirSync(conflictDir()).filter((n) => n.endsWith('.json')).map((n) => n.slice(0, -5)) } catch { return [] } }
  const before = new Set(ids())
  await run()
  return ids().filter((id) => !before.has(id)).flatMap((id) => (buildConflictLetter(readConflictLog(id)!)?.markdown ?? '').split('\n').filter((l) => l.startsWith('- ')))
}

describe('his answer, given while the Mac was away, on the Mac', () => {
  it('a yes given longer ago than a yes may be used for: it counts from when the Mac recorded it, for its command and for every reader of the record', async () => {
    const { ANSWER_TAKE_MS } = await import('../../../src/core/approvals/types.js')
    // Asked and answered longer ago than a yes may be used for; the Mac slept through it.
    const back = Date.now()
    const tapped = back - ANSWER_TAKE_MS - 14 * 60_000
    vi.useFakeTimers({ toFake: ['Date'], now: tapped })
    const m = await macAsk()
    kept(m.approval, 'approve')
    vi.useRealTimers()
    expect(await w.drain()).toMatchObject({ failed: 0 })
    const rec = (await w.mac.store.getApproval(m.approval.id))!
    expect(rec).toMatchObject({ status: 'approved', answer: { decision: 'approve', mode: 'tap', device: PHONE } })
    expect(Date.parse(rec.answer!.at)).toBeGreaterThanOrEqual(back)
    // When he tapped is kept beside it.
    expect(Math.abs(Date.parse(rec.answer!.tappedAt!) - tapped)).toBeLessThan(60_000)

    expect((await w.mac.store.waitApproval(m.approval.id, m.waitToken, 0)).approval.status).toBe('approved')
    const used = await spend(m)
    expect(used).toMatchObject({ used: true })
    // The rule a script outside Walnut checks on the record (docs/reference/approvals.md): used within the time of `answer.at`.
    expect(Date.parse(used.approval.consumedAt!) - Date.parse(used.approval.answer!.at)).toBeLessThanOrEqual(ANSWER_TAKE_MS)
    await expect(spend(m)).rejects.toMatchObject({ code: 'approval_used' })
    expect(w.companion.journal.companionJournalRecords().filter((r) => r.kind === 'approval-answer'), 'taken off the journal').toEqual([])
  })

  it('and that time still ends', async () => {
    const { ANSWER_TAKE_MS } = await import('../../../src/core/approvals/types.js')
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

  it('the first answer stands: a no given on the Mac before the drain is not changed, and he is told his yes let nothing run', async () => {
    const m = await macAsk()
    await w.mac.store.answerApproval(m.approval.id, { decision: 'deny', device: { name: 'Web console', kind: 'web' } })
    kept(m.approval, 'approve')
    const told = await toldBy(() => w.drain())
    expect(await w.mac.store.getApproval(m.approval.id)).toMatchObject({ status: 'denied', answer: { device: { kind: 'web' } } })
    expect(told).toEqual([expect.stringContaining('you approved "Push the marina release", but you had denied it on your Mac before, so that approval let nothing run.')])
  })

  it('the same yes brought twice, or given on the Mac as well, is one yes: used once, and nothing is told', async () => {
    const m = await macAsk()
    kept(m.approval, 'approve')
    kept(m.approval, 'approve', { madeAt: Date.now() + 1 })
    expect(await toldBy(() => w.drain())).toEqual([])
    expect(await spend(m)).toMatchObject({ used: true })
    // Once more after its command used it: no second use.
    kept(m.approval, 'approve', { madeAt: Date.now() + 2 })
    expect(await toldBy(() => w.drain())).toEqual([])
    await expect(spend(m)).rejects.toMatchObject({ code: 'approval_used' })
  })

  describe('his yes, and the ask did not wait for it: nothing runs, and he is told', () => {
    it('its time ran out before the Mac was back', async () => {
      const m = await macAsk({ untilBack: false, timeoutMs: 5 * 60_000 })
      kept(m.approval, 'approve')
      // The Mac wakes after the ask's time, and hears of his answer then.
      vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 6 * 60_000 })
      const told = await toldBy(() => w.drain())
      expect((await w.mac.store.getApproval(m.approval.id))?.status).toBe('expired')
      const read = await w.mac.store.waitApproval(m.approval.id, m.waitToken, 0)
      expect(read.approval.status, 'what its command reads').toBe('expired')
      await expect(spend(m)).rejects.toMatchObject({ code: 'approval_expired' })
      expect(told).toEqual([expect.stringContaining('you approved "Push the marina release", but its time ran out before your Mac was back, so that approval let nothing run.')])
    })

    it('it was withdrawn meanwhile', async () => {
      const m = await macAsk({ what: 'Rotate the marina key and write the new one where the three gardens read it' })
      await w.mac.store.cancelApproval(m.approval.id, m.waitToken, 'the script was stopped')
      kept(m.approval, 'approve')
      const told = await toldBy(() => w.drain())
      expect((await w.mac.store.getApproval(m.approval.id))?.status).toBe('canceled')
      await expect(spend(m)).rejects.toMatchObject({ code: 'not_approved' })
      // A long name is cut, never the reason after it.
      expect(told).toEqual([expect.stringMatching(/you approved "Rotate the marina key and write the new one wh.*\u2026", but it was withdrawn before your Mac was back, so that approval let nothing run\./)])
    })

    it('the request is not the one he saw: it goes on waiting for him', async () => {
      const m = await macAsk()
      kept(m.approval, 'approve', { digest: 'ab'.repeat(32) })
      const told = await toldBy(() => w.drain())
      expect((await w.mac.store.getApproval(m.approval.id))?.status).toBe('pending')
      await expect(spend(m)).rejects.toMatchObject({ code: 'not_approved' })
      expect(told).toEqual([expect.stringContaining('you approved "Push the marina release", but it is not the request you saw, so nothing ran; it still waits for you.')])
    })

    it('its command comes back for another step than the one he approved: refused, and his yes stays for the step he saw', async () => {
      const m = await macAsk()
      kept(m.approval, 'approve')
      await w.drain()
      await expect(w.mac.store.consumeApproval(m.approval.id, { token: m.waitToken, digest: m.approval.digest, detail: 'git push --force origin main', requester: w.asker })).rejects.toMatchObject({ status: 409 })
      expect(await spend(m)).toMatchObject({ used: true })
    })

    it('a no for an ask that ended is told to nobody', async () => {
      const m = await macAsk()
      await w.mac.store.cancelApproval(m.approval.id, m.waitToken, 'the script was stopped')
      kept(m.approval, 'deny')
      expect(await toldBy(() => w.drain())).toEqual([])
    })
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
    const record = { seq: 1, at: Date.now(), kind: 'approval-answer', approvalId: m.approval.id, decision: 'approve', digest: m.approval.digest, device: PHONE, madeAt: Date.now() }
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
      expect(await toldBy(() => w.drain())).toEqual([])
      await vi.waitFor(async () => expect(await w.mac.store.getApproval(m.approval.id)).toMatchObject({ status: 'canceled', supersededBy: y.approval.id }), { timeout: 10_000 })
      await expect(spend(m)).rejects.toMatchObject({ code: 'not_approved' })
    })

    it('its command never heard of the new one and waits on the Mac\'s: that yes stands and is used', async () => {
      const m = await macAsk()
      const y = await carried(m, 'approve', false)
      await w.drain()
      await vi.waitFor(async () => expect((await w.mac.store.getApproval(m.approval.id))?.status).toBe('approved'), { timeout: 10_000 })
      expect(await spend(m)).toMatchObject({ used: true })
      // The yes the new one was made with goes too: one tap leaves no second yes standing.
      await w.mac.effects.askedAgainSeenHere(m.approval.id)
      await vi.waitFor(async () => expect(await w.companion.store.getApproval(y.approval.id)).toMatchObject({ status: 'canceled', earlierStands: true }), { timeout: 10_000 })
    })

    it('the Mac\'s ask ended meanwhile, and the new one has his yes: he is not told that it let nothing run', async () => {
      const m = await macAsk()
      await carried(m, 'approve')
      // The Mac heard of the new ask before this drain (its state also comes on its own, led-state.ts).
      await w.mac.mirrors.importLedAskState(w.mac.mirrors.readLedAskState(w.stateRecords().at(-1) as never)!)
      await w.mac.store.cancelInternal(m.approval.id, 'the script was stopped')
      expect(await toldBy(() => w.drain())).toEqual([])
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
