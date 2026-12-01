/**
 * A leader that counted placed plugins' sends with no leader switch (local-sends.ts) and then sets the switch up: the permit
 * runtime's first start takes the ledger over (runtime.ts), so nothing the ledger counted is sent again, and the ops with no
 * outcome are still listed for the person. Real witnesses in temp folders, as runtime.test.ts.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { setUpLocalWitnesses, forgetLocalWitnesses } from '../../../../src/core/leader/switch/local-witnesses.js'
import { startPermitRuntime, type PermitRuntime } from '../../../../src/core/leader/switch/runtime.js'
import { setOutwardDoorChecker, setOutwardSender, knownOpState } from '../../../../src/core/leader/switch/doors.js'
import { readOpOutcomes, readUnresolvedOps } from '../../../../src/core/leader/switch/records.js'
import { SoloSendLedger, soloLedgerFile } from '../../../../src/core/leader/switch/local-sends.js'
import { DEFAULT_PERMIT_PARAMS } from '../../../../src/core/leader/permit/types.js'
import type { LeaderSwitchSettings, LocalWitnessPlace } from '../../../../src/core/leader/switch/settings.js'

let root = ''
let home = ''
let settings: LeaderSwitchSettings & { witnesses: LocalWitnessPlace[] }
const runtimes: PermitRuntime[] = []

const UNKNOWN = 'plugin-backend:acme:begun-no-outcome'
const SENT = 'plugin-backend:acme:sent'
const NOT_SENT = 'plugin-backend:acme:not-sent'

beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'solo-takeover-'))
  home = path.join(root, 'machine-a', 'home')
  fs.mkdirSync(home, { recursive: true })
  const witnesses = ['w1', 'w2', 'w3'].map((id) => ({ id, dir: path.join(root, 'witnesses', id) }))
  setUpLocalWitnesses(witnesses)
  settings = {
    witnesses,
    machines: [{ id: 'machine-a', home, standbyDir: path.join(root, 'machine-a', 'standby'), port: 4950 }],
    backWindowHours: 24,
    params: { ...DEFAULT_PERMIT_PARAMS, validMs: 3_000, renewEveryMs: 750, holderMarginMs: 200, witnessMarginMs: 200, minSendRemainingMs: 500, backoffBaseMs: 100, backoffMaxMs: 200 },
  }
  // The solo leader: one op begun and never ended (the process died before the send), one sent, one not sent.
  const solo = await SoloSendLedger.open(home, { onUnknown: () => {} })
  for (const id of [UNKNOWN, SENT, NOT_SENT]) await solo.beginSend('plugin-fetch', id)
  solo.reportSend(SENT, 'sent')
  solo.reportSend(NOT_SENT, 'not-sent')
  await solo.settled()
})

afterEach(async () => {
  for (const r of runtimes.splice(0)) await r.stop()
  setOutwardDoorChecker(null)
  setOutwardSender(null)
  forgetLocalWitnesses()
  fs.rmSync(root, { recursive: true, force: true })
})

const start = async () => {
  const r = await startPermitRuntime({ home, holderId: 'machine-a', settings })
  runtimes.push(r)
  return r
}

describe('the leader switch is set up after a solo leader counted sends', () => {
  it('an op begun with no outcome reads unknown and its begin is refused; sent and not-sent stay final; the person still sees the unknown one', async () => {
    const rt = await start()
    expect(rt.decision.kind).toBe('lead')
    expect(rt.sendStatus(UNKNOWN)).toBe('unknown')
    expect(rt.sendStatus(SENT)).toBe('sent')
    expect(rt.sendStatus(NOT_SENT)).toBe('not-sent')
    const refused = await rt.beginSend('plugin-fetch', UNKNOWN).catch((e: unknown) => e)
    expect(knownOpState(refused)).toBe('unknown')
    expect(knownOpState(await rt.beginSend('plugin-fetch', SENT).catch((e: unknown) => e))).toBe('sent')
    expect(knownOpState(await rt.beginSend('plugin-fetch', NOT_SENT).catch((e: unknown) => e))).toBe('not-sent')
    // Listed where the permit lists its unknown ops (walnut leader status), and the outcomes are in the data the permit reads first.
    expect(readUnresolvedOps(home).map((o) => o.id)).toEqual([UNKNOWN])
    expect(readOpOutcomes(home).get(SENT)?.state).toBe('sent')
    expect(readOpOutcomes(home).get(NOT_SENT)?.state).toBe('not-sent')
    // An op nobody counted is free, and counts under the permit as any other.
    await rt.beginSend('plugin-fetch', 'plugin-backend:acme:fresh')
  })

  it('the same holds after the server restarts, and the ledger file is left as it was for a switch that is turned off again', async () => {
    const first = await start()
    await first.stop()
    forgetLocalWitnesses()
    setUpLocalWitnesses(settings.witnesses)
    const again = await start()
    await new Promise((r) => setTimeout(r, 50))
    expect(again.sendStatus(UNKNOWN)).toBe('unknown')
    expect(knownOpState(await again.beginSend('plugin-fetch', UNKNOWN).catch((e: unknown) => e))).toBe('unknown')
    const file = JSON.parse(fs.readFileSync(soloLedgerFile(home), 'utf8')) as { ops: Array<{ id: string; state: string }> }
    expect(file.ops.map((o) => `${o.id}=${o.state}`).sort()).toEqual([`${NOT_SENT}=not-sent`, `${SENT}=sent`, `${UNKNOWN}=sending`].sort())
  })
})
