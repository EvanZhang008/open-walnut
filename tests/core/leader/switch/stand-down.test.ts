/**
 * The automatic takeover turned off on a home that ran with it (src/core/leader/switch/stand-down.ts, runtime.ts
 * standDown, boot.ts, takeover.ts judgeTakeover) over real witness directories with short records: the leader stands
 * down through the witnesses (a record of it with no progress stamp at a majority), its doors as the permit has them
 * until then, and a standby reads that record as a stand-down and never takes over. The real servers are the
 * rehearsal's (scripts/leader-switch/stand-down-rehearsal.ts).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { setUpLocalWitnesses, forgetLocalWitnesses, localWitnessesIdle } from '../../../../src/core/leader/switch/local-witnesses.js'
import { startPermitRuntime, type PermitRuntime } from '../../../../src/core/leader/switch/runtime.js'
import { currentLeaderPermit, leaderPermitAtBoot, LeaderBootRefused } from '../../../../src/core/leader/switch/boot.js'
import { leaderPermitActive, outwardDoorsOpen, setOutwardDoorChecker } from '../../../../src/core/leader/switch/doors.js'
import { openPermitClient, proposeAndWait, readStanding } from '../../../../src/core/leader/switch/permit-ops.js'
import { readMarker } from '../../../../src/core/leader/switch/records.js'
import { progressFile, readProgress, readTakeoverRan, takeoverRanFile } from '../../../../src/core/leader/switch/progress.js'
import { judgeTakeover, readForTakeover } from '../../../../src/core/leader/switch/takeover.js'
import { ranTakeoverHere, resetStandDownForTest, standDownHere, standDownState, STAND_DOWN_HEALTH_KEY } from '../../../../src/core/leader/switch/stand-down.js'
import { raiseHealthItem, recoverHealthItems } from '../../../../src/core/notifications/health-items.js'
import type { LeaderSwitchSettings, LocalWitnessPlace } from '../../../../src/core/leader/switch/settings.js'
import { DEFAULT_PERMIT_PARAMS, type PermitRecord } from '../../../../src/core/leader/permit/types.js'
import { removeTreeUntilGone } from '../../../helpers/remove-tree-until-gone.js'
import { bus, EventNames } from '../../../../src/core/event-bus.js'
import { batchRefusal } from '../../../../src/core/leader/switch/boot.js'
import { expectStandbyRunner, startStandbyRunner } from '../../../../src/core/standby/runner.js'
import { standbyStatus } from '../../../../src/core/standby/index.js'
import { writeGateEnabled } from '../../../../src/utils/write-gate.js'

// Walnut Health is seen, never written: the stand-down's items are asserted on these.
vi.mock('../../../../src/core/notifications/health-items.js', async (orig) => ({
  ...(await orig<typeof import('../../../../src/core/notifications/health-items.js')>()),
  raiseHealthItem: vi.fn(async () => false as const),
  recoverHealthItems: vi.fn(async () => true),
}))
const raised = () => vi.mocked(raiseHealthItem).mock.calls.filter(([item]) => item.dedupKey === STAND_DOWN_HEALTH_KEY)
const recovered = () => vi.mocked(recoverHealthItems).mock.calls.filter(([keys]) => keys.includes(STAND_DOWN_HEALTH_KEY))

let root = ''
let settings: LeaderSwitchSettings & { witnesses: LocalWitnessPlace[] }
const runtimes: PermitRuntime[] = []
const home = (m: string) => path.join(root, m, 'home')
const params = { ...DEFAULT_PERMIT_PARAMS, validMs: 3_000, renewEveryMs: 750, holderMarginMs: 200, witnessMarginMs: 200, minSendRemainingMs: 500, backoffBaseMs: 100, backoffMaxMs: 200 }
const takeover = { afterMs: 2_000, maxBehindMs: 60_000 }
const VALID_ENV = 'WALNUT_LEADER_PERMIT_VALID_MS'

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'leader-stand-down-'))
  const witnesses = ['w1', 'w2', 'w3'].map((id) => ({ id, dir: path.join(root, 'witnesses', id) }))
  setUpLocalWitnesses(witnesses)
  settings = {
    witnesses,
    machines: ['machine-a', 'machine-b'].map((id, i) => ({ id, home: home(id), standbyDir: path.join(root, id, 'standby'), port: 4970 + i })),
    backWindowHours: 24, params, commitWindowMs: 300_000, stopWaitMs: 120_000, relayCommit: false, takeover,
  }
  for (const m of settings.machines) fs.mkdirSync(m.home, { recursive: true })
  process.env[VALID_ENV] = String(params.validMs)
  vi.mocked(raiseHealthItem).mockClear()
  vi.mocked(recoverHealthItems).mockClear()
})

afterEach(async () => {
  for (const r of runtimes.splice(0)) await r.stop()
  await currentLeaderPermit()?.runtime.stop()
  setOutwardDoorChecker(null)
  forgetLocalWitnesses()
  resetStandDownForTest()
  delete process.env[VALID_ENV]
  // A reader's request still served (a third witness after a majority answered) holds a lock in this tree.
  await localWitnessesIdle()
  await removeTreeUntilGone(root)
})

const start = async (id: string, more: Partial<Parameters<typeof startPermitRuntime>[0]> = {}) => {
  const r = await startPermitRuntime({ home: home(id), holderId: id, settings, trial: false, ...more })
  runtimes.push(r)
  return r
}

const until = async (what: string, fn: () => boolean | Promise<boolean>, ms = 15_000) => {
  const end = Date.now() + ms
  while (!(await fn())) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`)
    await new Promise((r) => setTimeout(r, 50))
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** The record a majority holds now, as a standby reads it. */
const standing = async (): Promise<PermitRecord | null | undefined> => {
  const h = openPermitClient('reader', settings.witnesses, params)
  try { return (await readStanding(h)).standing } finally { h.client.stop('read') }
}

/** machine-b's judgement of the record machine-a left, once it ran out. */
const judgeFromB = async (o: { acceptBehind?: boolean; acceptNoStamp?: boolean } = {}) =>
  judgeTakeover({ reading: await readForTakeover(settings, 'machine-b'), me: 'machine-b', settings, maxBehindMs: 60_000, copy: null, ...o })

function idFile(id: string): string {
  const f = path.join(root, `${id}.id`)
  fs.writeFileSync(f, `${id}\n`)
  return f
}

/** machine-a's config: the leader_switch section with the takeover on, the experiment as given. */
function writeConfig(flag: boolean): void {
  const w = settings.witnesses.map((x) => `    - { id: ${x.id}, dir: ${x.dir} }`).join('\n')
  const m = settings.machines.map((x) => `    - { id: ${x.id}, home: ${x.home}, standby_dir: ${x.standbyDir}, port: ${x.port} }`).join('\n')
  fs.writeFileSync(path.join(home('machine-a'), 'config.yaml'), `experimental:\n  switchable_leader: ${flag}\nleader_switch:\n  witnesses:\n${w}\n  machines:\n${m}\n  takeover:\n    enabled: true\n    after_s: 10\n    max_behind_s: 600\n`)
}

/** machine-a led with the takeover (its stamps in the home and at the witnesses), then stopped as planned (a stamped release). */
async function ranWithTakeover(): Promise<PermitRecord> {
  const a = await start('machine-a')
  await until('a stamp in the home', () => readProgress(home('machine-a'))?.by === 'machine-a')
  runtimes.splice(runtimes.indexOf(a), 1)
  await a.stop()
  const s = await standing()
  expect(s).toMatchObject({ kind: 'release', by: 'machine-a', progress: { by: 'machine-a' } })
  return s!
}

describe('the judgement of a record with no stamp', () => {
  it('after stamps of its holder: stood down, never taken over and not counted gone; a person past both proofs still may', async () => {
    const h = openPermitClient('machine-a', settings.witnesses, params)
    expect((await proposeAndWait(h, (c) => c.requestGrant({ seq: 5, writtenAt: Date.now() })))?.outcome).toBe('chosen')
    h.client.stopStamping()
    const r = await proposeAndWait(h, (c) => c.renew())
    expect(r?.outcome).toBe('chosen')
    expect(r!.record.progress).toBeUndefined()
    h.client.stop('gone')
    await sleep(params.validMs + 1_500)
    const v = await judgeFromB()
    expect(v).toMatchObject({ ok: false, gone: false, stoodDown: true, from: 'machine-a' })
    expect(v.why).toMatch(/stood down from the automatic takeover/)
    expect(await judgeFromB({ acceptBehind: true, acceptNoStamp: true })).toMatchObject({ ok: true })
  }, 20_000)

  it('of a holder that never stamped: gone, waiting for a person, as before', async () => {
    const h = openPermitClient('machine-a', settings.witnesses, params)
    expect((await proposeAndWait(h, (c) => c.requestGrant()))?.outcome).toBe('chosen')
    h.client.stop('gone')
    await sleep(params.validMs + 1_500)
    const v = await judgeFromB()
    expect(v).toMatchObject({ ok: false, gone: true, from: 'machine-a' })
    expect('stoodDown' in v && v.stoodDown).toBeFalsy()
    expect(v.why).toMatch(/carries no progress stamp of its own/)
  }, 20_000)
})

describe('runtime.standDown', () => {
  it('while it leads: the next record carries no stamp, a majority takes it, and no stamp is written again', async () => {
    const a = await start('machine-a')
    await until('a stamp', () => readProgress(home('machine-a'))?.by === 'machine-a')
    const r = await a.standDown()
    expect(r.ok).toBe(true)
    const s = await standing()
    expect(s?.holder).toBe('machine-a')
    expect(s?.progress).toBeUndefined()
    const seq = readProgress(home('machine-a'))!.seq
    await sleep(3 * params.renewEveryMs)
    expect(readProgress(home('machine-a'))!.seq).toBe(seq)
    expect((await standing())?.progress).toBeUndefined()
    expect(a.mayAct()).toBe(true)
    // Its planned stop gives the permission back with no stamp either: still a stand-down to a standby.
    runtimes.splice(runtimes.indexOf(a), 1)
    await a.stop()
    const after = await standing()
    expect(after).toMatchObject({ kind: 'release', by: 'machine-a' })
    expect(after?.progress).toBeUndefined()
    expect(await judgeFromB()).toMatchObject({ ok: false, gone: false, stoodDown: true })
  }, 20_000)

  it('cut off from a majority: its doors stay closed as the permit has them, and it stands down once they answer', async () => {
    const a = await start('machine-a')
    await until('a stamp', () => readProgress(home('machine-a'))?.by === 'machine-a')
    const off = settings.witnesses.slice(1)
    for (const w of off) fs.renameSync(w.dir, `${w.dir}.off`)
    await until('the permission to run out', () => a.status().state === 'waiting', 15_000)
    let settled: unknown = null
    void a.standDown().then((r) => { settled = r })
    await sleep(2_000)
    expect(settled).toBeNull()
    expect(a.mayAct()).toBe(false)
    expect(outwardDoorsOpen()).toBe(false)
    for (const w of off) fs.renameSync(`${w.dir}.off`, w.dir)
    await until('the stand-down', () => settled !== null, 20_000)
    expect(settled).toMatchObject({ ok: true })
    const s = await standing()
    expect(s?.holder).toBe('machine-a')
    expect(s?.progress).toBeUndefined()
  }, 40_000)

  it('another machine holds the lead: it ends superseded, never standing', async () => {
    await start('machine-b')
    const a = await start('machine-a')
    expect(a.decision).toMatchObject({ kind: 'refuse', leader: 'machine-b' })
    expect(await a.standDown()).toMatchObject({ ok: false, superseded: true })
    expect((await standing())?.holder).toBe('machine-b')
  }, 20_000)
})

describe('runtime.standDown against what is already under way', () => {
  it('a renew round inside its read when the stand-down begins never puts a stamp back (review S1: it stood down never)', async () => {
    // Each witness answers 350 ms late, so a round spends its first second in its read; the stand-down begins inside it.
    for (const offset of [1_100, 1_200, 1_300, 1_400]) {
      const a = await start('machine-a', { net: { defer: (fn: () => void) => { setTimeout(fn, 350) } } })
      await until('a stamp', () => readProgress(home('machine-a'))?.by === 'machine-a')
      const seq0 = readProgress(home('machine-a'))!.seq
      await until('the next stamp', () => (readProgress(home('machine-a'))?.seq ?? 0) > seq0, 10_000)
      await sleep(offset)
      let settled: { ok: boolean } | null = null
      void a.standDown().then((r) => { settled = r })
      await until(`the stand-down (begun ${offset} ms after a stamp)`, () => settled !== null, 8_000)
      expect(settled).toMatchObject({ ok: true })
      expect((await standing())?.progress).toBeUndefined()
      runtimes.splice(runtimes.indexOf(a), 1)
      await a.stop()
      forgetLocalWitnesses()
      await localWitnessesIdle()
      for (const w of settings.witnesses) fs.rmSync(w.dir, { recursive: true, force: true })
      setUpLocalWitnesses(settings.witnesses)
      fs.rmSync(home('machine-a'), { recursive: true, force: true })
      fs.mkdirSync(home('machine-a'), { recursive: true })
    }
  }, 90_000)

  it('a takeover asking for the same record as the stand-down\'s grant: one of them holds, never both (review S6)', async () => {
    const a = await start('machine-a')
    await until('a stamp', () => readProgress(home('machine-a'))?.by === 'machine-a')
    const gone = (await standing())!
    const all = settings.witnesses
    for (const w of all) fs.renameSync(w.dir, `${w.dir}.off`)
    await until('a\'s permission to run out', () => a.status().state === 'waiting', 15_000)
    let settled: { ok: boolean; superseded?: true } | null = null
    void a.standDown().then((r) => { settled = r })
    // b's takeover begins while no witness answers: both wait, then both ask in the same moment the witnesses come back.
    const b = await start('machine-b', { commitHandover: gone.number, commitKind: 'takeover' })
    expect(b.decision.kind).toBe('waiting')
    await sleep(params.validMs + 1_000)
    let both = 0
    const watch = setInterval(() => { if (a.mayAct() && b.mayAct()) both++ }, 10)
    for (const w of all) fs.renameSync(`${w.dir}.off`, w.dir)
    await until('the stand-down to end', () => settled !== null, 20_000)
    await until('one of them to lead', () => a.mayAct() || b.mayAct(), 20_000)
    await sleep(2 * params.renewEveryMs)
    clearInterval(watch)
    expect(both).toBe(0)
    const holder = (await standing())?.holder
    if (settled!.ok) {
      expect(holder).toBe('machine-a')
      expect(b.mayAct()).toBe(false)
    } else {
      expect(settled).toMatchObject({ superseded: true })
      expect(holder).toBe('machine-b')
      expect(a.mayAct()).toBe(false)
    }
  }, 40_000)
})

describe('a boot with the experiment off', () => {
  it('on a home that ran with the takeover: leads with the permit, stands down, then runs with no permit and asks nothing next time', async () => {
    await ranWithTakeover()
    writeConfig(false)
    const env = { WALNUT_MACHINE_ID_FILE: idFile('machine-a') }
    expect(ranTakeoverHere(home('machine-a'), env)).toBe(true)
    const rt = await leaderPermitAtBoot({ home: home('machine-a'), flagOn: false, isLeaderRole: true, ephemeral: false, env })
    expect(rt).not.toBeNull()
    await until('the stand-down', () => standDownState()?.state === 'stood-down', 20_000)
    expect(currentLeaderPermit()).toBeNull()
    expect(leaderPermitActive()).toBe(false)
    expect(outwardDoorsOpen()).toBe(true)
    expect(fs.existsSync(progressFile(home('machine-a')))).toBe(false)
    expect(fs.existsSync(takeoverRanFile(home('machine-a')))).toBe(false)
    const s = await standing()
    expect(s).toMatchObject({ kind: 'release', by: 'machine-a' })
    expect(s?.progress).toBeUndefined()
    expect(await judgeFromB()).toMatchObject({ ok: false, gone: false, stoodDown: true })
    // The next boot with the experiment off: no stamp of its own in the home, nothing of the permit.
    resetStandDownForTest()
    expect(await leaderPermitAtBoot({ home: home('machine-a'), flagOn: false, isLeaderRole: true, ephemeral: false, env })).toBeNull()
  }, 30_000)

  it('once it stood, one last standby batch carries the experiment off and the home as it runs from then, from the runner the boot starts after it', async () => {
    await ranWithTakeover()
    writeConfig(false)
    const dir = path.join(root, 'machine-a', 'standby-target')
    expectStandbyRunner()
    await leaderPermitAtBoot({ home: home('machine-a'), flagOn: false, isLeaderRole: true, ephemeral: false, env: { WALNUT_MACHINE_ID_FILE: idFile('machine-a') } })
    // The server starts its batches' runner further down its boot (server.ts): the stand-down's end waits for it.
    await sleep(300)
    const runner = startStandbyRunner({
      settings: async () => ({ on: false, offByExperiment: true, home: home('machine-a'), dir, intervalSeconds: 3600 }),
      notify: async () => true,
      mayBatch: batchRefusal,
    })
    try {
      await until('the stand-down', () => standDownState()?.state === 'stood-down', 20_000)
      await until('the last batch', async () => (await standbyStatus(dir).catch(() => null))?.batch === 1, 15_000)
      expect(fs.readFileSync(path.join(dir, 'copy', 'config.yaml'), 'utf8')).toContain('switchable_leader: false')
      // Taken after the note and the stamp went: the copy never says this home still runs the takeover.
      expect(fs.existsSync(path.join(dir, 'copy', 'local', 'leader-switch', 'takeover-ran.json'))).toBe(false)
      expect(fs.existsSync(path.join(dir, 'copy', 'cache', 'leader-progress.json'))).toBe(false)
      await until('the one batch to end', () => !writeGateEnabled())
      expect(runner.running()).toBe(false)
    } finally {
      runner.stop()
    }
  }, 30_000)

  it('with cache/ cleared: the note in local/leader-switch still makes it stand down (review S4)', async () => {
    await ranWithTakeover()
    expect(readTakeoverRan(home('machine-a'))).toBe('machine-a')
    fs.rmSync(path.join(home('machine-a'), 'cache'), { recursive: true, force: true })
    writeConfig(false)
    await leaderPermitAtBoot({ home: home('machine-a'), flagOn: false, isLeaderRole: true, ephemeral: false, env: { WALNUT_MACHINE_ID_FILE: idFile('machine-a') } })
    await until('the stand-down', () => standDownState()?.state === 'stood-down', 20_000)
    expect(await judgeFromB()).toMatchObject({ ok: false, gone: false, stoodDown: true })
    expect(fs.existsSync(takeoverRanFile(home('machine-a')))).toBe(false)
  }, 30_000)

  it('no usable leader_switch section: the doors stay closed, never open on a guess (review S3)', async () => {
    await ranWithTakeover()
    fs.writeFileSync(path.join(home('machine-a'), 'config.yaml'), 'experimental:\n  switchable_leader: false\n')
    const rt = await leaderPermitAtBoot({ home: home('machine-a'), flagOn: false, isLeaderRole: true, ephemeral: false, env: { WALNUT_MACHINE_ID_FILE: idFile('machine-a') } })
    expect(rt).toBeNull()
    expect(standDownState()).toMatchObject({ state: 'blocked' })
    expect(outwardDoorsOpen()).toBe(false)
    expect(fs.existsSync(takeoverRanFile(home('machine-a')))).toBe(true)
    await until('the Health item', () => raised().length > 0, 5_000)
    expect(raised()[0][0]).toMatchObject({ category: 'Leader switch', severity: 'warning' })
    expect(raised()[0][0].detail).toMatch(/no usable leader_switch section/)
  }, 30_000)

  it('cannot reach a majority: the doors stay closed and Walnut Health says why past its wait', async () => {
    const a = await start('machine-a')
    await until('a stamp', () => readProgress(home('machine-a'))?.by === 'machine-a')
    for (const w of settings.witnesses.slice(1)) fs.renameSync(w.dir, `${w.dir}.off`)
    await until('a\'s permission to run out', () => a.status().state === 'waiting', 15_000)
    const done = standDownHere({ runtime: a, home: home('machine-a'), me: 'machine-a', sayAfterMs: 300 })
    await until('the Health item', () => raised().length > 0, 5_000)
    expect(standDownState()).toMatchObject({ state: 'standing-down' })
    expect(outwardDoorsOpen()).toBe(false)
    expect(raised()).toHaveLength(1)
    expect(raised()[0][0]).toMatchObject({ category: 'Leader switch', title: expect.stringMatching(/doors stay closed/) })
    expect(recovered()).toHaveLength(0)
    for (const w of settings.witnesses.slice(1)) fs.renameSync(`${w.dir}.off`, w.dir)
    runtimes.splice(runtimes.indexOf(a), 1)
    await done
    expect(standDownState()).toMatchObject({ state: 'stood-down' })
    expect(outwardDoorsOpen()).toBe(true)
    await until('the Health item to clear', () => recovered().length > 0, 5_000)
  }, 40_000)

  it('the experiment on again before it stood: it keeps the permit, and the next off ends the stand-down at once (review R2-S1)', async () => {
    await ranWithTakeover()
    writeConfig(false)
    const off = settings.witnesses.slice(1)
    for (const w of off) fs.renameSync(w.dir, `${w.dir}.off`)
    const rt = await leaderPermitAtBoot({ home: home('machine-a'), flagOn: false, isLeaderRole: true, ephemeral: false, env: { WALNUT_MACHINE_ID_FILE: idFile('machine-a') } })
    expect(rt?.decision.kind).toBe('waiting')
    await until('the stand-down to begin', () => standDownState()?.state === 'standing-down', 5_000)
    expect(outwardDoorsOpen()).toBe(false)
    // Turned on again (Settings), then the witnesses answer: it stands, but keeps leading with the permit.
    writeConfig(true)
    bus.emit(EventNames.CONFIG_CHANGED, { config: {} }, ['web-ui'])
    for (const w of off) fs.renameSync(`${w.dir}.off`, w.dir)
    await until('the stand-down', () => standDownState()?.state === 'stood-down', 20_000)
    expect(standDownState()).toMatchObject({ keptPermit: true })
    expect(currentLeaderPermit()?.runtime.mayAct()).toBe(true)
    expect(leaderPermitActive()).toBe(true)
    expect((await standing())?.progress).toBeUndefined()
    // Off again in Settings: it ends there, with no restart.
    writeConfig(false)
    bus.emit(EventNames.CONFIG_CHANGED, { config: {} }, ['web-ui'])
    await until('the end of the stand-down', () => standDownState()?.state === 'stood-down' && !standDownState()?.keptPermit, 20_000)
    expect(currentLeaderPermit()).toBeNull()
    expect(leaderPermitActive()).toBe(false)
    expect(outwardDoorsOpen()).toBe(true)
    expect(fs.existsSync(takeoverRanFile(home('machine-a')))).toBe(false)
    expect(fs.existsSync(progressFile(home('machine-a')))).toBe(false)
    const s = await standing()
    expect(s).toMatchObject({ kind: 'release', by: 'machine-a' })
    expect(s?.progress).toBeUndefined()
    expect(await judgeFromB()).toMatchObject({ ok: false, gone: false, stoodDown: true })
  }, 40_000)

  it('on a home whose stamp is another machine\'s, or with none: nothing of the permit, as before', async () => {
    writeConfig(false)
    const env = { WALNUT_MACHINE_ID_FILE: idFile('machine-a') }
    expect(await leaderPermitAtBoot({ home: home('machine-a'), flagOn: false, isLeaderRole: true, ephemeral: false, env })).toBeNull()
    fs.mkdirSync(path.dirname(progressFile(home('machine-a'))), { recursive: true })
    fs.writeFileSync(progressFile(home('machine-a')), JSON.stringify({ seq: 3, writtenAt: Date.now(), by: 'machine-b' }))
    expect(await leaderPermitAtBoot({ home: home('machine-a'), flagOn: false, isLeaderRole: true, ephemeral: false, env })).toBeNull()
    expect(leaderPermitActive()).toBe(false)
  })

  it('another machine took over meanwhile: the home is marked and runs as its standby', async () => {
    const released = await ranWithTakeover()
    writeConfig(false)
    // machine-b took over from that release (its takeover's grant over it).
    const b = await start('machine-b', { commitHandover: released.number, commitKind: 'takeover' })
    expect(b.decision.kind).toBe('lead')
    const err = await leaderPermitAtBoot({ home: home('machine-a'), flagOn: false, isLeaderRole: true, ephemeral: false, env: { WALNUT_MACHINE_ID_FILE: idFile('machine-a') } }).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(LeaderBootRefused)
    expect((err as LeaderBootRefused).standby).toMatchObject({ leader: 'machine-b' })
    expect(readMarker(home('machine-a'))).toMatchObject({ to: 'machine-b', takeover: true })
  }, 30_000)
})

describe('the experiment switched off while the server runs', () => {
  it('stands down at the config change, then runs with no permit', async () => {
    writeConfig(true)
    const env = { WALNUT_MACHINE_ID_FILE: idFile('machine-a') }
    const rt = await leaderPermitAtBoot({ home: home('machine-a'), flagOn: true, isLeaderRole: true, ephemeral: false, env })
    expect(rt?.decision.kind).toBe('lead')
    await until('a stamp', () => readProgress(home('machine-a'))?.by === 'machine-a')
    // Another field changes: nothing happens.
    bus.emit(EventNames.CONFIG_CHANGED, { config: {} }, ['web-ui'])
    await sleep(500)
    expect(standDownState()).toBeNull()
    writeConfig(false)
    bus.emit(EventNames.CONFIG_CHANGED, { config: {} }, ['web-ui'])
    await until('the stand-down', () => standDownState()?.state === 'stood-down', 20_000)
    expect(currentLeaderPermit()).toBeNull()
    expect(outwardDoorsOpen()).toBe(true)
    expect(leaderPermitActive()).toBe(false)
    expect(await judgeFromB()).toMatchObject({ ok: false, gone: false, stoodDown: true })
  }, 30_000)
})
