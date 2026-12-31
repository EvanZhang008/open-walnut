/**
 * What became of a note the cloud companion handed to a session on a host it leads
 * (src/core/leader/led-asks-tell.ts deliverToLedSession): the answer to an ask the companion keeps.
 *
 * The rule under test: the session hears one answer at most once. The companion gives its telling
 * back to the Mac only when nothing was written for certain (`not_delivered`); a send whose fate
 * it does not know (`unknown`: no answer in time, a link that broke under it, a failure the host
 * did not name) may be in the session already, and the Mac's own note of the same answer could
 * not be told apart from it by the host.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const lead = vi.hoisted(() => ({
  leads: true,
  hostJudges: false,
  lost: [] as string[],
  sent: [] as Array<{ host: string; cmd: string; params: Record<string, unknown>; timeoutMs: number }>,
  answer: (async () => ({ ok: true })) as () => Promise<Record<string, unknown>>,
}))
vi.mock('../../../src/core/leader/backup-leader.js', () => ({
  getBackupLeader: async () => ({
    leadFor: (host: string) => (lead.leads && host === 'build-box' ? { walnutId: 'w-acme', epoch: 3 } : undefined),
    lostHost: (host: string, why: string) => { lead.lost.push(`${host}:${why}`) },
  }),
}))
vi.mock('../../../src/core/session-channel/host-judged-direct.js', () => ({ directToDaemonAllowed: async () => !lead.hostJudges }))
vi.mock('../../../src/web/ws/bridge-registry.js', () => {
  class BridgeOfflineError extends Error {}
  class BridgeTimeoutError extends Error {}
  class BridgeLostError extends Error {}
  return {
    BridgeOfflineError, BridgeTimeoutError, BridgeLostError,
    bridgeRequest: async (host: string, cmd: string, params: Record<string, unknown>, timeoutMs: number) => { lead.sent.push({ host, cmd, params, timeoutMs }); return lead.answer() },
  }
})

import { deliverToLedSession, leadsHost } from '../../../src/core/leader/led-asks-tell.js'
import { BridgeLostError, BridgeOfflineError, BridgeTimeoutError } from '../../../src/web/ws/bridge-registry.js'

const ROOT = path.resolve(__dirname, '../../..')
const SID = '11111111-2222-4333-8444-555555555521'
const tell = () => deliverToLedSession('build-box', SID, 'Approved: "Push the release".', 'qm-apr-told-0123')
const refusal = (errorKind?: string) => async () => ({ ok: false, error: 'refused', ...(errorKind ? { errorKind } : {}) })

beforeEach(() => {
  Object.assign(lead, { leads: true, hostJudges: false, answer: async () => ({ ok: true }) })
  lead.lost.length = 0
  lead.sent.length = 0
})

describe('a note handed to a led session', () => {
  it('the host said it delivered it: delivered, at the lead\'s epoch, under the note\'s own id', async () => {
    expect(await leadsHost('build-box')).toBe(true)
    expect(await tell()).toBe('delivered')
    expect(lead.sent).toEqual([{
      host: 'build-box', cmd: 'leader.deliver', timeoutMs: 15_000,
      params: { walnutId: 'w-acme', epoch: 3, delivery: { kind: 'text', toSid: SID, text: 'Approved: "Push the release".', messageId: 'qm-apr-told-0123' } },
    }])
  })

  it('nothing was written for certain: not_delivered, so the telling goes back to the Mac', async () => {
    // Not leading the host any more: nothing is sent.
    lead.leads = false
    expect(await leadsHost('build-box')).toBe(false)
    expect(await tell()).toBe('not_delivered')
    // The host judges the session itself: never leader.deliver behind it.
    Object.assign(lead, { leads: true, hostJudges: true })
    expect(await tell()).toBe('not_delivered')
    expect(lead.sent).toEqual([])
    // No link to the host at all: the frame never left.
    Object.assign(lead, { hostJudges: false, answer: async () => { throw new BridgeOfflineError('build-box') } })
    expect(await tell()).toBe('not_delivered')
    // The host refused before it wrote: the lead is not honoured, it has no such running session, or its journal is full.
    for (const kind of ['stale_epoch', 'not_leader', 'not_found', 'not_running', 'refused', 'bad_request', 'queue_full']) {
      lead.answer = refusal(kind)
      expect(await tell(), kind).toBe('not_delivered')
    }
    // A host that no longer honours the lead: the lead is dropped here too, as the gateway drops it.
    expect(lead.lost).toEqual(['build-box:stale_epoch', 'build-box:not_leader'])
  })

  it('its fate is not known: unknown, so the telling is kept and nobody tells the session a second time', async () => {
    for (const answer of [
      async () => { throw new BridgeTimeoutError('no answer in time') },
      async () => { throw new BridgeLostError('the bridge closed') },
      async () => { throw new Error('socket hang up') },
      // The host tried the write and it failed, or failed in a way it did not name.
      refusal('internal'),
      refusal('journal_full'),
      refusal(),
      async () => ({}),
    ]) {
      lead.answer = answer as never
      expect(await tell()).toBe('unknown')
    }
    expect(lead.lost).toEqual([])
  })

  it('the host\'s refusals read as "nothing written" are the ones it makes before its write, and its failed write is not one', () => {
    const host = fs.readFileSync(path.join(ROOT, 'src/providers/offline-host-core.ts'), 'utf8')
    const from = host.indexOf('async function deliverFromLeader')
    const text = host.slice(from, host.indexOf("if (d.kind !== 'peer')", from))
    // One write for every text, the note's among them, which asks for no start (writeOrStart's other half).
    expect(text.match(/await writeOrStart\(/g)).toHaveLength(1)
    expect(fs.readFileSync(path.join(ROOT, 'src/core/leader/led-asks-tell.ts'), 'utf8')).not.toMatch(/start: true/)
    // Every refusal of its own names one of the kinds this box reads as not delivered (the room's own refusal aside: unknown, the safe side).
    const refusals = [...text.matchAll(/return fail\('([a-z_]+)'/g)].map((m) => m[1])
    expect([...new Set(refusals)].sort()).toEqual(['bad_request', 'not_found', 'not_running'])
    // Asked for no start: `not_running` whenever nothing went in for certain, else what notDelivered says (`internal`, `hub_timeout`: unknown).
    expect(text).toContain("return !start && delivered.notWritten ? fail('not_running', delivered.reason) : notDelivered(delivered, 'answer', start)")
    const own = fs.readFileSync(path.join(ROOT, 'src/core/leader/led-asks-tell.ts'), 'utf8')
    expect(own).toContain("const NOTHING_WRITTEN = new Set(['stale_epoch', 'not_leader', 'not_found', 'not_running', 'refused', 'bad_request', 'queue_full'])")
  })
})
