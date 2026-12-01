/**
 * A leader that counted placed plugins' sends with no leader switch (local-sends.ts) and then sets the switch up, through the
 * boot path a server takes (boot.ts leaderPermitAtBoot, real local witnesses in temp folders): its runtime takes the ledger into
 * the witnesses' record (solo-adopt.ts), so a machine that leads after it reads every op back and sends none again; a ledger that
 * cannot be read back refuses every counted begin instead of starting the permit on an empty book.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { setUpLocalWitnesses, forgetLocalWitnesses } from '../../../../src/core/leader/switch/local-witnesses.js'
import { type PermitRuntime } from '../../../../src/core/leader/switch/runtime.js'
import { leaderPermitAtBoot } from '../../../../src/core/leader/switch/boot.js'
import { setOutwardDoorChecker, setOutwardSender, setSwitchCommitGate, knownOpState } from '../../../../src/core/leader/switch/doors.js'
import { readOpOutcomes, readUnresolvedOps } from '../../../../src/core/leader/switch/records.js'
import { SoloSendLedger, soloLedgerFile } from '../../../../src/core/leader/switch/local-sends.js'
import { DEFAULT_PERMIT_PARAMS } from '../../../../src/core/leader/permit/types.js'
import type { LeaderSwitchSettings, LocalWitnessPlace } from '../../../../src/core/leader/switch/settings.js'

let root = ''
let settings: LeaderSwitchSettings & { witnesses: LocalWitnessPlace[] }
const runtimes: PermitRuntime[] = []
const home = (m: string) => path.join(root, m, 'home')

const UNKNOWN = 'plugin-backend:acme:begun-no-outcome'
const SENT = 'plugin-backend:acme:sent'
const NOT_SENT = 'plugin-backend:acme:not-sent'
const FRESH = 'plugin-backend:acme:fresh'

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'solo-takeover-'))
  const witnesses = ['w1', 'w2', 'w3'].map((id) => ({ id, dir: path.join(root, 'witnesses', id) }))
  setUpLocalWitnesses(witnesses)
  settings = {
    witnesses,
    machines: ['machine-a', 'machine-b'].map((id, i) => ({ id, home: home(id), standbyDir: path.join(root, id, 'standby'), port: 4950 + i })),
    backWindowHours: 24,
    params: { ...DEFAULT_PERMIT_PARAMS, validMs: 3_000, renewEveryMs: 750, holderMarginMs: 200, witnessMarginMs: 200, minSendRemainingMs: 500, backoffBaseMs: 100, backoffMaxMs: 200 },
  }
  for (const m of settings.machines) fs.mkdirSync(m.home, { recursive: true })
  // The switch is set up on machine A's home: the experiment, the witnesses and the two machines.
  const w = witnesses.map((x) => `    - { id: ${x.id}, dir: ${x.dir} }`).join('\n')
  const m = settings.machines.map((x) => `    - { id: ${x.id}, home: ${x.home}, standby_dir: ${x.standbyDir}, port: ${x.port} }`).join('\n')
  for (const id of ['machine-a', 'machine-b']) fs.writeFileSync(path.join(home(id), 'config.yaml'), `experimental:\n  switchable_leader: true\nleader_switch:\n  witnesses:\n${w}\n  machines:\n${m}\n`)
})

afterEach(async () => {
  for (const r of runtimes.splice(0)) await r.stop()
  setOutwardDoorChecker(null)
  setOutwardSender(null)
  setSwitchCommitGate(null)
  forgetLocalWitnesses()
  fs.rmSync(root, { recursive: true, force: true })
})

// One folder per machine: the instance lock sits beside the id file, one leader process per machine id.
const idFile = (id: string) => { const f = path.join(root, id, `${id}.id`); fs.writeFileSync(f, `${id}\n`); return f }

/** The solo leader's ledger: one op begun and never ended (the process died before the send), one sent, one not sent. */
async function soloLeaderCounted(): Promise<void> {
  const solo = await SoloSendLedger.open(home('machine-a'), { onUnknown: () => {} })
  for (const id of [UNKNOWN, SENT, NOT_SENT]) await solo.beginSend('plugin-fetch', id, { pluginId: 'acme', host: 'home-pc' })
  solo.reportSend(SENT, 'sent')
  solo.reportSend(NOT_SENT, 'not-sent')
  await solo.settled()
}

/** The server's boot with the switch set up (what server.ts runs). */
async function bootA(): Promise<PermitRuntime> {
  return boot('machine-a')
}

async function boot(id: string, env: NodeJS.ProcessEnv = {}): Promise<PermitRuntime> {
  const rt = await leaderPermitAtBoot({ home: home(id), flagOn: true, isLeaderRole: true, ephemeral: false, env: { WALNUT_MACHINE_ID_FILE: idFile(id), ...env } })
  expect(rt).not.toBeNull()
  runtimes.push(rt!)
  return rt!
}

describe('the leader switch is set up after a solo leader counted sends', () => {
  it('on the machine it is set up on: an op begun with no outcome reads unknown and its begin is refused; sent and not-sent stay final; the person still sees the unknown one', async () => {
    await soloLeaderCounted()
    const rt = await bootA()
    expect(rt.decision.kind).toBe('lead')
    expect(rt.sendStatus(UNKNOWN)).toBe('unknown')
    expect(rt.sendStatus(SENT)).toBe('sent')
    expect(rt.sendStatus(NOT_SENT)).toBe('not-sent')
    expect(knownOpState(await rt.beginSend('plugin-fetch', UNKNOWN).catch((e: unknown) => e))).toBe('unknown')
    expect(knownOpState(await rt.beginSend('plugin-fetch', SENT).catch((e: unknown) => e))).toBe('sent')
    expect(knownOpState(await rt.beginSend('plugin-fetch', NOT_SENT).catch((e: unknown) => e))).toBe('not-sent')
    expect(readUnresolvedOps(home('machine-a')).map((o) => o.id)).toEqual([UNKNOWN])
    expect(readOpOutcomes(home('machine-a')).get(SENT)?.state).toBe('sent')
    expect(readOpOutcomes(home('machine-a')).get(NOT_SENT)?.state).toBe('not-sent')
    // An op nobody counted is free, and counts under the permit as any other.
    await rt.beginSend('plugin-fetch', FRESH)
  })

  it('after the switch to machine B: the same op id on B is refused and reads unknown, sent and not-sent read as they were (the witnesses hold them, not this process)', async () => {
    await soloLeaderCounted()
    const a = await bootA()
    // The first counted begin takes the ledger into the record before it answers.
    await a.beginSend('plugin-fetch', FRESH)
    a.reportSend(FRESH, 'sent')
    const r = await a.handover('machine-b')
    expect(r.ok).toBe(true)
    // B never saw the ledger file (its home has none): everything it knows comes from the witnesses.
    expect(fs.existsSync(soloLedgerFile(home('machine-b')))).toBe(false)
    // The new leader's boot after the switch's trial: told the handover it commits on (server.ts, the switch's commit start).
    const b = await boot('machine-b', { WALNUT_LEADER_SWITCH_COMMIT: String(r.record!.number) })
    expect(b.decision.kind === 'lead' ? 'lead' : JSON.stringify(b.decision)).toBe('lead')
    expect(b.sendStatus(UNKNOWN)).toBe('unknown')
    expect(knownOpState(await b.beginSend('plugin-fetch', UNKNOWN).catch((e: unknown) => e))).toBe('unknown')
    expect(b.sendStatus(SENT)).toBe('sent')
    expect(knownOpState(await b.beginSend('plugin-fetch', SENT).catch((e: unknown) => e))).toBe('sent')
    expect(b.sendStatus(NOT_SENT)).toBe('not-sent')
    expect(knownOpState(await b.beginSend('plugin-fetch', NOT_SENT).catch((e: unknown) => e))).toBe('not-sent')
    expect(knownOpState(await b.beginSend('plugin-fetch', FRESH).catch((e: unknown) => e))).toBe('sent')
    await b.beginSend('plugin-fetch', 'plugin-backend:acme:brand-new')
  }, 30_000)

  it('the ledger file stays as it was for a switch that is turned off again, and the same holds after the server restarts', async () => {
    await soloLeaderCounted()
    const first = await bootA()
    await first.beginSend('plugin-fetch', FRESH)
    await first.stop()
    forgetLocalWitnesses()
    setUpLocalWitnesses(settings.witnesses)
    const again = await bootA()
    expect(again.sendStatus(UNKNOWN)).toBe('unknown')
    expect(knownOpState(await again.beginSend('plugin-fetch', UNKNOWN).catch((e: unknown) => e))).toBe('unknown')
    const file = JSON.parse(fs.readFileSync(soloLedgerFile(home('machine-a')), 'utf8')) as { ops: Array<{ id: string; state: string }> }
    // FRESH was begun under the permit and the stop left it with no outcome: the ledger takes it in too (the switch turned off again must not free it).
    expect(file.ops.map((o) => `${o.id}=${o.state}`).sort()).toEqual([`${FRESH}=unknown`, `${NOT_SENT}=not-sent`, `${SENT}=sent`, `${UNKNOWN}=unknown`].sort())
  })
})

describe('a ledger that cannot be read back at the takeover never starts the permit on an empty book', () => {
  it('a file torn so that it names no id (and has no copy): every counted begin is refused until the person says they checked, then they pass', async () => {
    fs.mkdirSync(path.dirname(soloLedgerFile(home('machine-a'))), { recursive: true })
    fs.writeFileSync(soloLedgerFile(home('machine-a')), Buffer.from([0xff, 0xfe, 0x00, 0x13]))
    const rt = await bootA()
    expect(rt.decision.kind).toBe('lead')
    const err = await rt.beginSend('plugin-fetch', FRESH).catch((e: unknown) => e)
    expect((err as Error).message).toMatch(/could not be read back/)
    expect(knownOpState(err)).toBeNull()
    expect(await rt.resetSoloLedger('human')).toBe(true)
    await rt.beginSend('plugin-fetch', FRESH)
    expect(await rt.resetSoloLedger('human')).toBe(false)
  })

  it('a file that cannot be read at all (not damage: its place is a folder) blocks the same way, and is not moved', async () => {
    fs.mkdirSync(soloLedgerFile(home('machine-a')), { recursive: true })
    const rt = await bootA()
    const err = await rt.beginSend('plugin-fetch', FRESH).catch((e: unknown) => e)
    expect((err as Error).message).toMatch(/could not be read back/)
    expect(fs.statSync(soloLedgerFile(home('machine-a'))).isDirectory()).toBe(true)
  })

  it('a torn file that still names ids: they are known (unknown), nothing else is blocked', async () => {
    fs.mkdirSync(path.dirname(soloLedgerFile(home('machine-a'))), { recursive: true })
    fs.writeFileSync(soloLedgerFile(home('machine-a')), `{"ops":[{"id":"${UNKNOWN}","state":"sent"},{"id":"${SENT}","sta`)
    const rt = await bootA()
    expect(knownOpState(await rt.beginSend('plugin-fetch', UNKNOWN).catch((e: unknown) => e))).toBe('unknown')
    await rt.beginSend('plugin-fetch', FRESH)
  })
})
