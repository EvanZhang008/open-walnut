/**
 * The host's side of "ask again" (2026-12-11: a command waited on an approval the Mac made, the Mac
 * went away mid-wait, and nobody could answer it):
 *
 *   1. the cloud companion's answer to a wait on an ask the Mac keeps (`needs_leader` with
 *      `detail.ask_again`, core/leader/led-asks-gateway.ts askAgainRefusal) reaches the caller as
 *      it is (follower-gateway-core.ts askElsewhere). Read as every other `needs_leader` of the
 *      companion's ("took nothing"), the caller would hear only this host's own refusal;
 *   2. only for a wait: the same detail on any other op is "took nothing", as before;
 *   3. the seam with the note a host keeps of an ask nobody can take (offline-host-core.ts
 *      holdAwayAsk): the ask a command makes again (`supersedes`) is never noted, whichever way the
 *      hold is asked, so one step is never both waited on as the Mac's ask and told to be taken
 *      again. The same ask without `supersedes` is noted, as before.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-ask-again-host'))

import { MAC_DRAINS } from '../../src/core/offline-merge/apply-v2.js'
import { ASK_AGAIN_CAPABILITY, holdOptionsOf, saysAskAgain, type FollowerGatewayResponse, type HoldAbout } from '../../src/providers/follower-gateway-core.js'
import { askAgainRefusal } from '../../src/core/leader/led-asks-gateway.js'
import { supersedesProofOf } from '../../src/core/approvals/cli-token.js'
import { call, setup } from '../helpers/follower-gateway-harness.js'
import { ASK_PROOF, ASK_SAMPLES } from '../helpers/held-samples.js'
import { JHOME, SID_A, cleanupJournalDirs, journalHost, journalTmpDir, jslice } from '../helpers/offline-journal-harness.js'
import { readTwinText } from '../helpers/standalone-twin-text.js'

afterEach(() => cleanupJournalDirs())

const refused: FollowerGatewayResponse = { ok: false, error: { code: 'needs_leader', message: 'approval_wait needs your Mac', detail: { final: true } } }
/** The companion's answer as the host's Walnut server reads it off the bridge (daemon-standalone.ts gateway-result). */
const askAgain = (): FollowerGatewayResponse => {
  const r = askAgainRefusal()
  return { ok: false, error: { code: r.code, message: r.message, detail: r.detail } }
}
const X_ID = 'apr-AAAAAAAAAAAA'
const wait = { payload: { name: 'approval_wait', args: { id: X_ID, token: 'tok', wait_ms: 12_000 } } }

function refusedWhileCompanionLeads(over: Record<string, unknown>) {
  const s = setup()
  s.state.companion = true
  const respond = vi.fn()
  const fallback = vi.fn()
  expect(s.g.handOff(call({ fallback, ...over }), respond)).toBe(true)
  s.g.settle(s.sock, 101, refused)
  expect(s.relayed).toHaveLength(1)
  return { s, respond, fallback }
}

describe('the companion\'s "ask again" for a wait on an ask the Mac keeps', () => {
  it('reaches the caller as the companion said it: never this host\'s own refusal, never the hold', () => {
    const { s, respond, fallback } = refusedWhileCompanionLeads(wait)
    const said = askAgain()
    s.relayed[0]!.answer(said)
    expect(respond).toHaveBeenCalledTimes(1)
    expect(respond.mock.calls[0]![0]).toBe(said)
    expect(said.error).toMatchObject({ code: 'needs_leader', detail: { why: 'ask_on_mac', ask_again: true } })
    expect(saysAskAgain(said)).toBe(true)
    expect(s.holds).toEqual([])
    expect(fallback).not.toHaveBeenCalled()
    expect(s.g.ownAnswers().total).toBe(0)
  })

  it('a needs_leader of the companion\'s without it took nothing, as before: this host\'s refusal stands', () => {
    for (const notTaken of [
      { ok: false, error: { code: 'needs_leader', message: 'needs the Mac' } },
      { ok: false, error: { code: 'needs_leader', message: 'needs the Mac', detail: { why: 'ask_on_mac' } } },
      { ok: false, error: { code: 'hub_unreachable', message: '"approval_wait" needs the Walnut server, which is away', detail: { ask_again: true } } },
    ] satisfies FollowerGatewayResponse[]) {
      expect(saysAskAgain(notTaken)).toBe(false)
      const { s, respond } = refusedWhileCompanionLeads(wait)
      s.relayed[0]!.answer(notTaken)
      expect(respond).toHaveBeenCalledWith(refused)
    }
  })

  it('only a wait is told to ask again: the same words on any other op took nothing', () => {
    for (const name of ['approval_consume', 'approval_cancel', 'approval_request', 'task_get']) {
      const { s, respond } = refusedWhileCompanionLeads({ payload: { name, args: { id: X_ID, token: 'tok' } } })
      s.relayed[0]!.answer(askAgain())
      expect(respond, name).toHaveBeenCalledWith(refused)
    }
  })

  it('the bridge hello names ask-again-v1, which is what lets the companion say it', () => {
    const daemon = readTwinText('src/providers/daemon-standalone.ts')
    expect(daemon).toMatch(/const BRIDGE_CAPABILITIES = \[[^\]]*ASK_AGAIN_CAPABILITY[^\]]*\]/)
    expect(ASK_AGAIN_CAPABILITY).toBe('ask-again-v1')
  })
})

function host() {
  const h = journalHost(journalTmpDir(), { now: Date.parse('2026-12-11T03:25:10Z') }, { drains: [...MAC_DRAINS] })
  h.host.configure(jslice())
  return h
}
let n = 0
const SAMPLE = ASK_SAMPLES.approval_request!
const again = { supersedes: X_ID, supersedes_proof: supersedesProofOf('tok') }
const ABOUTS: Array<HoldAbout | undefined> = [undefined, 'nobody_leads', 'kept_local']
const holdAsk = (h: ReturnType<typeof host>, args: Record<string, unknown>, about?: HoldAbout) => h.host.holdWrite(JHOME, SID_A, 'tools.call', {
  name: 'approval_request', args: JSON.parse(JSON.stringify(args)), callId: `oc-askagain${String(++n).padStart(3, '0')}_0001`, callerProof: { ...ASK_PROOF },
}, undefined, holdOptionsOf(about))
const notes = (h: ReturnType<typeof host>) => h.journal.records(JHOME).filter((r) => r.kind === 'op')

describe('the seam: one step is never both the Mac\'s ask a command waits on and a note of the host\'s', () => {
  it('an ask made again for one the Mac holds is never noted, however the hold is asked; the same ask without it is', () => {
    for (const about of ABOUTS) {
      const h = host()
      expect(holdAsk(h, { ...SAMPLE, ...again }, about), String(about)).toBeNull()
      expect(notes(h), String(about)).toEqual([])
      // The control: the stopgap keeps its note of a first ask of the same step.
      expect(holdAsk(h, SAMPLE, about)).toMatchObject({ ok: true, result: { held: true, op: 'approval_request', asked: false } })
      expect(notes(h)).toHaveLength(1)
      // And the ask made again after it still adds none.
      expect(holdAsk(h, { ...SAMPLE, ...again }, about)).toBeNull()
      expect(notes(h)).toHaveLength(1)
      cleanupJournalDirs()
    }
  })

  it('through the gateway: the companion took nothing of the ask made again, the hold keeps nothing, and the caller hears this host\'s refusal', () => {
    const h = host()
    const payload = { name: 'approval_request', args: { ...SAMPLE, ...again }, callId: 'oc-askagainseam_0001', callerProof: { ...ASK_PROOF } }
    const { s, respond } = refusedWhileCompanionLeads({ payload, callerSid: SID_A })
    // The gateway's hold is the real one.
    s.state.held = h.host.holdWrite(JHOME, SID_A, 'tools.call', payload, undefined, holdOptionsOf()) as FollowerGatewayResponse | null
    s.relayed[0]!.answer({ ok: false, error: { code: 'hub_unreachable', message: '"approval_request" needs the Walnut server, which is away' } })
    expect(s.holds).toHaveLength(1)
    expect(respond).toHaveBeenCalledWith(refused)
    expect(notes(h)).toEqual([])
  })
})
