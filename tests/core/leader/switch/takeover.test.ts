/**
 * The automatic takeover (src/core/leader/switch/takeover.ts, takeover-watch.ts, progress.ts, and its parts of
 * runtime.ts and boot.ts) over real witness directories with short records: the progress stamps, the judgement, the
 * takeover's grant, the old leader learning it was taken over, and the standby's watch. The whole takeover between
 * real servers is the rehearsal's (scripts/leader-switch/takeover-rehearsal.ts).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import { setUpLocalWitnesses, forgetLocalWitnesses, NOTES_FILE } from '../../../../src/core/leader/switch/local-witnesses.js'
import { TAKEOVER_OFF_WHY } from '../../../../src/core/leader/switch/watch-note.js'
import { WATCH_NOTE_ID } from '../../../../src/core/leader/switch/witness-wire.js'
import { startPermitRuntime, wantFor, type PermitRuntime } from '../../../../src/core/leader/switch/runtime.js'
import { currentLeaderPermit, leaderPermitAtBoot, LeaderBootRefused } from '../../../../src/core/leader/switch/boot.js'
import { setOutwardDoorChecker } from '../../../../src/core/leader/switch/doors.js'
import { openPermitClient, proposeAndWait } from '../../../../src/core/leader/switch/permit-ops.js'
import { readMarker, readMayAct, supersededMarker, writeMarker } from '../../../../src/core/leader/switch/records.js'
import { MAX_TAKEOVER_AFTER_S, MAX_TAKEOVER_MAX_BEHIND_S, parseSwitchSettings, type LeaderSwitchSettings, type LocalWitnessPlace } from '../../../../src/core/leader/switch/settings.js'
import { readProgress, progressFile } from '../../../../src/core/leader/switch/progress.js'
import { copyWalnutId, judgeTakeover, judgeTakeoverWaiting, readForTakeover } from '../../../../src/core/leader/switch/takeover.js'
import { startTakeoverWatch } from '../../../../src/core/leader/switch/takeover-watch.js'
import { checkTakeoverAgain, promoteFenced, readTakeoverBase, readTakeovers, recordTakeover, takeoverTooLate } from '../../../../src/core/leader/switch/takeover-job.js'
import { dropFence, readFence, writeFence } from '../../../../src/core/standby/fence.js'
import { switchFolder, ticketName, writeSwitchClaim } from '../../../../src/core/leader/switch/ticket.js'
import type { TargetState } from '../../../../src/core/leader/switch/flow.js'
import { snapshotTo } from '../../../../src/core/standby/index.js'
import { removeTree } from '../../../../src/core/standby/target-files.js'
import { DEFAULT_PERMIT_PARAMS, type PermitRecord } from '../../../../src/core/leader/permit/types.js'
import { holderLeaseMs, witnessHoldMs } from '../../../../src/core/leader/permit/rules.js'
import { eventually } from '../../../helpers/wall-clock-cures.js'

let root = ''
let settings: LeaderSwitchSettings & { witnesses: LocalWitnessPlace[] }
const runtimes: PermitRuntime[] = []
const home = (m: string) => path.join(root, m, 'home')
const standby = (m: string) => path.join(root, m, 'standby')
const params = { ...DEFAULT_PERMIT_PARAMS, validMs: 3_000, renewEveryMs: 750, holderMarginMs: 200, witnessMarginMs: 200, minSendRemainingMs: 500, backoffBaseMs: 100, backoffMaxMs: 200 }
const takeover = { afterMs: 2_000, maxBehindMs: 60_000 }

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'leader-takeover-'))
  const witnesses = ['w1', 'w2', 'w3'].map((id) => ({ id, dir: path.join(root, 'witnesses', id) }))
  setUpLocalWitnesses(witnesses)
  settings = {
    witnesses,
    machines: ['machine-a', 'machine-b'].map((id, i) => ({ id, home: home(id), standbyDir: standby(id), port: 4950 + i })),
    backWindowHours: 24, params, commitWindowMs: 300_000, stopWaitMs: 120_000, relayCommit: false, takeover,
  }
  for (const m of settings.machines) fs.mkdirSync(m.home, { recursive: true })
})

afterEach(async () => {
  for (const r of runtimes.splice(0)) await r.stop()
  await currentLeaderPermit()?.runtime.stop()
  vi.unstubAllEnvs()
  setOutwardDoorChecker(null)
  forgetLocalWitnesses()
  // A watch's stop() does not wait for the round it is in: that round can still write one file into the standby
  // (a switch file recreates its folder) while the tree goes, and the removal meets ENOTEMPTY (2026-12-02, a loaded
  // run). The round writes nothing after it ends: remove again until nothing comes back.
  for (;;) {
    try { await removeTree(root); break } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOTEMPTY') throw err
      await new Promise((r) => setTimeout(r, 50))
    }
  }
})

const start = async (id: string, more: Partial<Parameters<typeof startPermitRuntime>[0]> = {}) => {
  const r = await startPermitRuntime({ home: home(id), holderId: id, settings, trial: false, ...more })
  runtimes.push(r)
  return r
}

/**
 * Every wait here is for a step that must come (a lease running out, a grant, a round of a watch): the test's own
 * timeout bounds it, never a span of wall clock (a 20 s one ran out at random on a busy machine, 2026-12-02).
 */
const until = (what: string, fn: () => boolean | Promise<boolean>, show?: () => unknown) => eventually(what, fn, show)

/** A holder that leads and then stops renewing, as a killed server does (no release). */
async function crashedLeader(id: string, progress?: { seq: number; writtenAt: number }): Promise<PermitRecord> {
  const h = openPermitClient(id, settings.witnesses, params)
  // A long wait: it ends the moment a majority took the grant. The default bound (3 s of wall time) is passed by a
  // process stalled that long on a loaded box before it counted the answers already waiting, and then reads `open`.
  const r = await proposeAndWait(h, (c) => c.requestGrant(progress), 30_000)
  expect(r?.outcome).toBe('chosen')
  h.client.stop('crashed')
  return r!.record
}

describe('leader_switch.takeover', () => {
  const base = { witnesses: [1, 2, 3].map((i) => ({ id: `w${i}`, dir: `/w/${i}` })), machines: [{ id: 'a', home: '/a', standby_dir: '/sa', port: 1 }, { id: 'b', home: '/b', standby_dir: '/sb', port: 2 }] }
  it('is off unless enabled is true, with the design defaults when on', () => {
    expect(parseSwitchSettings(base).settings?.takeover).toBeUndefined()
    expect(parseSwitchSettings({ ...base, takeover: { after_s: 30 } }).settings?.takeover).toBeUndefined()
    expect(parseSwitchSettings({ ...base, takeover: { enabled: 'yes' } }).settings?.takeover).toBeUndefined()
    expect(parseSwitchSettings({ ...base, takeover: { enabled: true } }).settings?.takeover).toEqual({ afterMs: 600_000, maxBehindMs: 300_000 })
    expect(parseSwitchSettings({ ...base, takeover: { enabled: true, after_s: 20, max_behind_s: 90 } }).settings?.takeover).toEqual({ afterMs: 20_000, maxBehindMs: 90_000 })
  })

  it('caps after_s and max_behind_s inside the hour the witnesses keep a settled op (no slot runs twice)', () => {
    expect(parseSwitchSettings({ ...base, takeover: { enabled: true, after_s: 99_999, max_behind_s: 99_999 } }).settings?.takeover).toEqual({ afterMs: MAX_TAKEOVER_AFTER_S * 1000, maxBehindMs: MAX_TAKEOVER_MAX_BEHIND_S * 1000 })
    // A slot the old leader ran is reached by the new one at most max_behind + after + a lease + its job (minutes) later.
    // The re-check waits up to a witness hold, the job up to the commit window, and the clocks drift.
    const p = DEFAULT_PERMIT_PARAMS
    const worst = (MAX_TAKEOVER_AFTER_S + MAX_TAKEOVER_MAX_BEHIND_S) * 1000 + holderLeaseMs(p) + 70_000 + 300_000 + p.maxDriftRate * p.opRetainMs
    expect(worst).toBeLessThan(p.opRetainMs)
  })
})

describe('progress stamps', () => {
  it('ride every renew of a leader with the takeover on, and go into its home after they were sent', async () => {
    const a = await start('machine-a')
    expect(a.mayAct()).toBe(true)
    await until('two renewals', () => (readProgress(home('machine-a'))?.seq ?? 0) >= 3)
    const p = readProgress(home('machine-a'))!
    expect(p.by).toBe('machine-a')
    // The witnesses took the stamps: each keeps the highest it took.
    const reading = await readForTakeover(settings, 'machine-b')
    const seqs = reading.replies.map((r) => r.progress?.seq ?? 0)
    expect(Math.max(...seqs)).toBeGreaterThanOrEqual(p.seq)
  })

  it('are not written with the takeover off: the home stays as before', async () => {
    const { takeover: _off, ...rest } = settings
    settings = rest as typeof settings
    const a = await start('machine-a')
    // Renews that would have carried stamps: three of them, then the home has none.
    await until('three renews', () => readMayAct(home('machine-a')).filter((l) => l.event === 'lease').length >= 3)
    expect(a.mayAct()).toBe(true)
    expect(fs.existsSync(progressFile(home('machine-a')))).toBe(false)
  })

  it('continue above the last holder\'s: one sequence for the Walnut', async () => {
    const rec = await crashedLeader('machine-a', { seq: 500, writtenAt: Date.now() })
    const b = await start('machine-b', { commitHandover: rec.number, commitKind: 'takeover' })
    await until('the takeover to lead', () => b.mayAct())
    await until('a stamp in the new home', () => !!readProgress(home('machine-b')))
    expect(readProgress(home('machine-b'))!.seq).toBeGreaterThan(500)
  })
})

describe('judgeTakeover', () => {
  it('waits while the leader renews, and is "gone" only once its record ran out at a majority', async () => {
    const a = await start('machine-a')
    expect(a.mayAct()).toBe(true)
    const live = judgeTakeover({ reading: await readForTakeover(settings, 'machine-b'), me: 'machine-b', settings, maxBehindMs: 60_000, copy: null })
    expect(live).toMatchObject({ ok: false, gone: false })
    expect(live.why).toMatch(/still holds the write permission/)
  })

  it('a gone leader and a fresh copy: ok; an old copy or none: gone, but a person decides', async () => {
    const t0 = Date.now()
    await crashedLeader('machine-a', { seq: 40, writtenAt: t0 })
    await new Promise((r) => setTimeout(r, params.validMs + params.witnessMarginMs + 300))
    const reading = await readForTakeover(settings, 'machine-b')
    const fresh = judgeTakeover({ reading, me: 'machine-b', settings, maxBehindMs: 60_000, copy: { seq: 40, writtenAt: t0, by: 'machine-a' } })
    expect(fresh).toMatchObject({ ok: true, gone: true, from: 'machine-a' })
    expect(fresh.ok && fresh.behindAtMostMs).toBe(holderLeaseMs(params))
    const old = judgeTakeover({ reading, me: 'machine-b', settings, maxBehindMs: 60_000, copy: { seq: 30, writtenAt: t0 - 120_000, by: 'machine-a' } })
    expect(old).toMatchObject({ ok: false, gone: true })
    expect(old.why).toMatch(/behind, the limit is 60 s/)
    // Another machine's stamp on the copy: two clocks never subtract.
    expect(judgeTakeover({ reading, me: 'machine-b', settings, maxBehindMs: 60_000, copy: { seq: 30, writtenAt: t0, by: 'machine-c' } })).toMatchObject({ ok: false, gone: true })
    expect(judgeTakeover({ reading, me: 'machine-b', settings, maxBehindMs: 60_000, copy: null })).toMatchObject({ ok: false, gone: true })
    // A person takes over past the proof.
    expect(judgeTakeover({ reading, me: 'machine-b', settings, maxBehindMs: 60_000, copy: null, acceptBehind: true })).toMatchObject({ ok: true, gone: true })
  }, 20_000)

  it('a stamp the witnesses kept from an earlier run proves nothing: the gone record must carry its holder\'s own (else it stood down)', async () => {
    // Run 1 of the leader stamped seq 40 (the copy has it); run 2 started with the takeover off: no stamps, days of writes.
    const t0 = Date.now()
    await crashedLeader('machine-a', { seq: 40, writtenAt: t0 })
    await new Promise((r) => setTimeout(r, params.validMs + params.witnessMarginMs + 300))
    await crashedLeader('machine-a')
    await new Promise((r) => setTimeout(r, params.validMs + params.witnessMarginMs + 300))
    const reading = await readForTakeover(settings, 'machine-b')
    expect(reading.replies.some((r) => r.progress?.seq === 40)).toBe(true)
    const copy = { seq: 40, writtenAt: t0, by: 'machine-a' }
    const v = judgeTakeover({ reading, me: 'machine-b', settings, maxBehindMs: 60_000, copy })
    // Stamps of it before, none on its record: it stood down from the takeover (stand-down.ts), never taken over, and
    // not counted gone (it may run on with the experiment off and no permit).
    expect(v).toMatchObject({ ok: false, gone: false, stoodDown: true, from: 'machine-a' })
    expect(v.why).toMatch(/stood down from the automatic takeover/)
    // Nor by hand past the copy's proof alone: that leader would lead on when it comes back.
    expect(judgeTakeover({ reading, me: 'machine-b', settings, maxBehindMs: 60_000, copy, acceptBehind: true })).toMatchObject({ ok: false, stoodDown: true })
    // Said gone for good by a person too: taken over.
    expect(judgeTakeover({ reading, me: 'machine-b', settings, maxBehindMs: 60_000, copy, acceptBehind: true, acceptNoStamp: true })).toMatchObject({ ok: true })
  }, 30_000)

  it('a stand-down reads as one before its permission ran out, as where a witness answers only its holder (the Mac shape)', async () => {
    // Stamped before, then a live record of it with no stamp: the stand-down's renew (stand-down.ts).
    await crashedLeader('machine-a', { seq: 40, writtenAt: Date.now() })
    await new Promise((r) => setTimeout(r, params.validMs + params.witnessMarginMs + 300))
    await crashedLeader('machine-a')
    const reading = await readForTakeover(settings, 'machine-b')
    const copy = { seq: 40, writtenAt: Date.now(), by: 'machine-a' }
    // Live at every witness here; in the Mac shape one answers only machine-a (the experiment off there), so the count of
    // witnesses where it ran out stays short of a majority for good. Either way it reads as the stand-down it is.
    expect(judgeTakeover({ reading, me: 'machine-b', settings, maxBehindMs: 60_000, copy })).toMatchObject({ ok: false, gone: false, stoodDown: true, from: 'machine-a' })
    // A person's takeover of a machine gone for good still waits for its permission to run out.
    expect(judgeTakeover({ reading, me: 'machine-b', settings, maxBehindMs: 60_000, copy, acceptBehind: true, acceptNoStamp: true }).why).toMatch(/still holds the write permission/)
  }, 20_000)

  it('a reading where no record had a majority (a witness out of reach for a moment) is read again, not taken as an answer', async () => {
    const t0 = Date.now()
    await crashedLeader('machine-a', { seq: 40, writtenAt: t0 })
    await new Promise((r) => setTimeout(r, params.validMs + params.witnessMarginMs + 300))
    const real = await readForTakeover(settings, 'machine-b')
    const copy = { seq: 40, writtenAt: t0, by: 'machine-a' }
    let reads = 0
    const blip = async () => (++reads <= 2 ? { ...real, standing: undefined, answered: 1 } : real)
    const v = await judgeTakeoverWaiting({ me: 'machine-b', settings, maxBehindMs: 60_000, copy, read: blip, waitMs: 10_000 })
    expect(v).toMatchObject({ ok: true, from: 'machine-a' })
    expect(reads).toBe(3)
    const none = await judgeTakeoverWaiting({ me: 'machine-b', settings, maxBehindMs: 60_000, copy, read: async () => ({ ...real, standing: undefined }), waitMs: 0 })
    expect(none).toMatchObject({ ok: false, gone: false, unread: true })
  }, 20_000)

  it('never over a handover: the switch settles it', async () => {
    const a = await start('machine-a')
    await a.handover('machine-b')
    await new Promise((r) => setTimeout(r, params.validMs + params.witnessMarginMs + 300))
    const v = judgeTakeover({ reading: await readForTakeover(settings, 'machine-b'), me: 'machine-b', settings, maxBehindMs: 60_000, copy: null, acceptBehind: true })
    expect(v).toMatchObject({ ok: false, gone: false })
    expect(v.why).toMatch(/a switch is settling/)
  }, 20_000)
})

describe('the takeover\'s grant (commit kind takeover)', () => {
  it('waits for the gone machine\'s record to run out at the witnesses, then leads: the two never act at once', async () => {
    const before = Date.now()
    const rec = await crashedLeader('machine-a', { seq: 7, writtenAt: Date.now() })
    const b = await start('machine-b', { commitHandover: rec.number, commitKind: 'takeover' })
    expect(b.decision.kind).toBe('waiting')
    expect(b.mayAct()).toBe(false)
    await until('the takeover to lead', () => b.mayAct())
    // Not before the old record's hold at the witnesses ended (it was taken after \`before\`).
    await until('its may-act line', () => readMayAct(home('machine-b')).some((l) => l.mayAct && l.event === 'lease'))
    const first = readMayAct(home('machine-b')).find((l) => l.mayAct && l.event === 'lease')!
    expect(first.t - before).toBeGreaterThanOrEqual(params.validMs)
    expect(first.record).toBeGreaterThan(rec.number)
  }, 20_000)

  it('a grant only some witnesses took is asked for again, with the old leader\'s own witness out of reach (never left waiting on the split)', async () => {
    const rec = await crashedLeader('machine-a', { seq: 7, writtenAt: Date.now() })
    const place = (id: string) => settings.witnesses.find((w) => w.id === id)
    // The old leader's record ran out at the witnesses (its lease and their hold), then a grant of machine-b stood at
    // w1 only (w2 and w3 out of its reach): w1 holds machine-b's grant, w2 still the gone record.
    await new Promise((r) => setTimeout(r, params.validMs + 2_000))
    const part = openPermitClient('machine-b', settings.witnesses, params, undefined, { placeOf: (id) => (id === 'w1' ? place(id) : undefined) })
    await proposeAndWait(part, (c) => c.requestGrant(), 2_000)
    part.client.stop('split')
    // From here w3 (the old leader's own witness) is out of reach: w1 and w2 answer, on two records.
    const b = await start('machine-b', { commitHandover: rec.number, commitKind: 'takeover', net: { placeOf: (id) => (id === 'w3' ? undefined : place(id)) } })
    await until('the takeover to lead on w1 and w2', () => b.mayAct(), () => b.status())
    expect(b.mayAct()).toBe(true)
  }, 30_000)

  // The negative controls of the case above: the grant asked again is the witnesses' to take, never the asker's.
  it('the same split while the gone record is still live at w2: the grant asked again is refused there, and the takeover leads only once w2\'s hold of it ended', async () => {
    const rec = await crashedLeader('machine-a', { seq: 7, writtenAt: Date.now() })
    const place = (id: string) => settings.witnesses.find((w) => w.id === id)
    await new Promise((r) => setTimeout(r, params.validMs + 2_000))
    const part = openPermitClient('machine-b', settings.witnesses, params, undefined, { placeOf: (id) => (id === 'w1' ? place(id) : undefined) })
    await proposeAndWait(part, (c) => c.requestGrant(), 2_000)
    part.client.stop('split')
    // w2 opened again (a restarted witness, or a new process opening it): it counts the gone record it loads as live
    // for one witness hold from now (local-witnesses.ts), whatever w1 holds.
    forgetLocalWitnesses([place('w2')!.dir])
    const reopened = Date.now()
    const b = await start('machine-b', { commitHandover: rec.number, commitKind: 'takeover', net: { placeOf: (id) => (id === 'w3' ? undefined : place(id)) } })
    await until('the takeover to lead on w1 and w2', () => b.mayAct(), () => b.status())
    await until('its may-act line', () => readMayAct(home('machine-b')).some((l) => l.mayAct && l.event === 'lease'))
    const first = readMayAct(home('machine-b')).find((l) => l.mayAct && l.event === 'lease')!
    expect(first.t - reopened).toBeGreaterThanOrEqual(witnessHoldMs(params))
  }, 40_000)

  it('the old leader only cut from B and w1, still renewing at w2 and w3: B\'s takeover never acts, and the old leader keeps leading', async () => {
    const place = (id: string) => settings.witnesses.find((w) => w.id === id)
    // machine-a reaches w2 and w3 only, and leads there (a majority).
    const a = await start('machine-a', { net: { placeOf: (id) => (id === 'w1' ? undefined : place(id)) } })
    expect(a.mayAct()).toBe(true)
    const taken = (await a.readWitnesses()).standing!.number
    // A grant of machine-b stood at w1, which holds nothing of machine-a: the same split as above, by answers.
    const part = openPermitClient('machine-b', settings.witnesses, params, undefined, { placeOf: (id) => (id === 'w1' ? place(id) : undefined) })
    await proposeAndWait(part, (c) => c.requestGrant(), 2_000)
    part.client.stop('split')
    const b = await start('machine-b', { commitHandover: taken, commitKind: 'takeover', net: { placeOf: (id) => (id === 'w3' ? undefined : place(id)) } })
    // Over several of machine-a's renews at w2 and w3 (each a record of its own), sampled all along: B never acts,
    // A never stops.
    let bActed = false
    let aStopped = false
    let held: PermitRecord | null = null
    await until('three renews of machine-a past the split', async () => {
      if (b.mayAct()) bActed = true
      if (!a.mayAct()) aStopped = true
      held = (await a.readWitnesses()).standing
      return !!held && held.holder === 'machine-a' && held.number >= taken + 3
    }, () => held)
    expect({ bActed, aStopped }).toEqual({ bActed: false, aStopped: false })
    expect(readMayAct(home('machine-b')).some((l) => l.mayAct)).toBe(false)
  }, 30_000)

  it('a record newer than the one it was told (the old leader came back): refused, never a grant over it', () => {
    const mk = (n: number, holder: string, kind: PermitRecord['kind'] = 'renew') => ({ number: n, kind, holder, by: holder, nonce: 'x', validMs: 3_000, list: ['w1', 'w2', 'w3'], cfg: 'c', epoch: 0 }) as PermitRecord
    expect(wantFor(mk(5, 'machine-a'), 'machine-b', 'n', 5, true)).toMatchObject({ want: 'grant' })
    expect(wantFor(mk(6, 'machine-a'), 'machine-b', 'n', 5, true)).toMatchObject({ want: 'none', refuse: true, leader: 'machine-a' })
    expect(wantFor({ ...mk(5, 'machine-a', 'handover'), to: 'machine-c', from: 'machine-a' }, 'machine-b', 'n', 5, true)).toMatchObject({ want: 'none', refuse: true })
    // A release by the gone machine is taken over too (it never came back).
    expect(wantFor({ ...mk(5, '', 'release'), by: 'machine-a' }, 'machine-b', 'n', 5, true)).toMatchObject({ want: 'grant' })
    // Without the takeover kind the same record refuses, as before.
    expect(wantFor(mk(5, 'machine-a'), 'machine-b', 'n', 5)).toMatchObject({ want: 'none', refuse: true })
  })
})

describe('the old leader learns it was taken over', () => {
  it('a running leader whose witnesses then name another machine: onSuperseded once, never for a switch\'s start', async () => {
    // machine-a reaches the witnesses through its own links to their folders, so it alone can be cut off.
    const links = settings.witnesses.map((w) => ({ id: w.id, dir: path.join(root, 'links', w.id) }))
    fs.mkdirSync(path.join(root, 'links'))
    for (const [i, l] of links.entries()) fs.symlinkSync(settings.witnesses[i]!.dir, l.dir)
    const calls: string[] = []
    const a = await start('machine-a', { settings: { ...settings, witnesses: links }, onSuperseded: ({ leader }) => calls.push(leader) })
    expect(a.mayAct()).toBe(true)
    for (const l of links) fs.renameSync(l.dir, `${l.dir}.off`)
    await until('the lease to run out', () => !a.mayAct())
    // machine-b takes over once a's record ran out at the witnesses.
    const h = openPermitClient('machine-b', settings.witnesses, params)
    // Each ask waits until a majority answered (as crashedLeader's): a refusal while the old record holds ends it at
    // once, and a process stalled past the default 3 s does not read a grant the witnesses took as still open.
    await until('the takeover grant', async () => (await proposeAndWait(h, (c) => c.requestGrant(), 30_000))?.outcome === 'chosen')
    expect(calls).toEqual([])
    for (const l of links) fs.renameSync(`${l.dir}.off`, l.dir)
    await until('the old leader to hear it', () => calls.length > 0)
    expect(calls).toEqual(['machine-b'])
    expect(a.mayAct()).toBe(false)
    expect(a.status().state).toBe('lost')
    h.client.stop('done')
  }, 40_000)

  /**
   * machine-a booted as the leader (its config's witnesses are links, so it alone can be cut off), then cut off while
   * machine-b takes over, then back: what its taken-over stop was asked, and when it restarted. `during` runs while it
   * still leads.
   */
  async function bootThenTakenOver(o: { list: () => Promise<unknown[]>; capMs?: number; during?: () => void }): Promise<{ events: string[]; stopped: string[] }> {
    vi.stubEnv('WALNUT_LEADER_PERMIT_VALID_MS', String(params.validMs))
    const links = settings.witnesses.map((w) => ({ id: w.id, dir: path.join(root, 'links', w.id) }))
    fs.mkdirSync(path.join(root, 'links'))
    for (const [i, l] of links.entries()) fs.symlinkSync(settings.witnesses[i]!.dir, l.dir)
    const w = links.map((x) => `    - { id: ${x.id}, dir: ${x.dir} }`).join('\n')
    const m = settings.machines.map((x) => `    - { id: ${x.id}, home: ${x.home}, standby_dir: ${x.standbyDir}, port: ${x.port} }`).join('\n')
    fs.writeFileSync(path.join(home('machine-a'), 'config.yaml'), `experimental:\n  switchable_leader: true\nleader_switch:\n  witnesses:\n${w}\n  machines:\n${m}\n  takeover:\n    enabled: true\n`)
    const idf = path.join(root, 'a.id')
    fs.writeFileSync(idf, 'machine-a\n')
    const events: string[] = []
    const stopped: string[] = []
    const rt = await leaderPermitAtBoot({
      home: home('machine-a'), flagOn: true, isLeaderRole: true, ephemeral: false, env: { WALNUT_MACHINE_ID_FILE: idf },
      onSuperseded: ({ leader }) => events.push(`restart for ${leader}`),
      ...(o.capMs !== undefined ? { takenOverStopCapMs: o.capMs } : {}),
      takenOverStopDeps: async () => ({
        list: o.list as never,
        stop: async (r) => {
          events.push(`stop ${r.claudeSessionId} marked ${readMarker(home('machine-a'))?.takeover === true}`)
          stopped.push(r.claudeSessionId)
          return { ok: true }
        },
        now: Date.now,
      }),
    })
    expect(rt?.decision.kind).toBe('lead')
    o.during?.()
    for (const l of links) fs.renameSync(l.dir, `${l.dir}.off`)
    await until('the lease to run out', () => !rt!.mayAct())
    const h = openPermitClient('machine-b', settings.witnesses, params)
    // Each ask waits until a majority answered (as crashedLeader's): a refusal while the old record holds ends it at
    // once, and a process stalled past the default 3 s does not read a grant the witnesses took as still open.
    // What the last ask came back with, and each witness's files then, said if the grant never comes.
    let last: unknown = null
    await until('the takeover grant', async () => {
      const r = await proposeAndWait(h, (c) => c.requestGrant(), 30_000)
      // Read while the case runs: by the time a failure is reported the tree is already removed.
      // A lock made or removed under the walk throws ENOENT: that reading is skipped, never the test's failure.
      const files = settings.witnesses.map((x) => {
        try { return { id: x.id, files: fs.readdirSync(x.dir, { recursive: true }) } } catch { return { id: x.id, files: null } }
      })
      last = r ? { outcome: r.outcome, record: r.record, files } : { files }
      return r?.outcome === 'chosen'
    }, () => last)
    h.client.stop('done')
    for (const l of links) fs.renameSync(`${l.dir}.off`, l.dir)
    await until('the restart', () => events.some((e) => e.startsWith('restart')), () => events)
    return { events, stopped }
  }
  const sid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
  const row = (n: number, cwd: string, more: Record<string, unknown> = {}) => ({ claudeSessionId: sid(n), cwd, process_status: 'running', title: `s${n}`, ...more })

  it('a booted leader taken over while it runs: its home is marked, then the CLIs of its data home stop through its runtime, then it restarts', async () => {
    const { events, stopped } = await bootThenTakenOver({
      list: async () => [row(1, home('machine-a')), row(2, path.join(home('machine-a'), 'notes')), row(3, home('machine-a'), { archived: true }), row(4, '/elsewhere'), row(5, home('machine-a'), { host: 'machine-h' })],
    })
    // Only the class (the home and folders under it, this machine's own daemon, not archived), each after the marker, all before the restart.
    expect(stopped.sort()).toEqual([sid(1), sid(2)])
    expect(events.at(-1)).toBe('restart for machine-b')
    expect(events.slice(0, -1).sort()).toEqual([`stop ${sid(1)} marked true`, `stop ${sid(2)} marked true`])
    expect(readMarker(home('machine-a'))).toMatchObject({ to: 'machine-b', takeover: true })
  }, 60_000)

  it('a store read that hangs does not hold the restart: the whole stop is capped', async () => {
    // The read never answers: only the cap lets the restart come.
    const { events, stopped } = await bootThenTakenOver({ list: () => new Promise(() => {}), capMs: 300 })
    expect(stopped).toEqual([])
    expect(events).toEqual(['restart for machine-b'])
  }, 60_000)

  it('a home not marked for the machine that leads (a marker of another one there) stops nothing and restarts', async () => {
    const { events, stopped } = await bootThenTakenOver({
      list: async () => [row(1, home('machine-a'))],
      during: () => writeMarker(home('machine-a'), supersededMarker({ to: 'machine-c' })),
    })
    expect(stopped).toEqual([])
    expect(events).toEqual(['restart for machine-b'])
  }, 60_000)

  it('at boot, with the takeover on: the home is marked (takeover) and runs as that marker\'s standby; off: no marker, as before', async () => {
    const write = (on: boolean) => {
      const w = settings.witnesses.map((x) => `    - { id: ${x.id}, dir: ${x.dir} }`).join('\n')
      const m = settings.machines.map((x) => `    - { id: ${x.id}, home: ${x.home}, standby_dir: ${x.standbyDir}, port: ${x.port} }`).join('\n')
      fs.writeFileSync(path.join(home('machine-a'), 'config.yaml'), `experimental:\n  switchable_leader: true\nleader_switch:\n  witnesses:\n${w}\n  machines:\n${m}\n${on ? '  takeover:\n    enabled: true\n' : ''}`)
    }
    const idf = path.join(root, 'a.id')
    fs.writeFileSync(idf, 'machine-a\n')
    await start('machine-b')
    write(false)
    const off = await leaderPermitAtBoot({ home: home('machine-a'), flagOn: true, isLeaderRole: true, ephemeral: false, env: { WALNUT_MACHINE_ID_FILE: idf } }).catch((e: unknown) => e)
    expect(off).toBeInstanceOf(LeaderBootRefused)
    expect(readMarker(home('machine-a'))).toBeNull()
    write(true)
    const on = await leaderPermitAtBoot({ home: home('machine-a'), flagOn: true, isLeaderRole: true, ephemeral: false, env: { WALNUT_MACHINE_ID_FILE: idf } }).catch((e: unknown) => e)
    expect(on).toBeInstanceOf(LeaderBootRefused)
    const marker = readMarker(home('machine-a'))
    expect(marker).toMatchObject({ to: 'machine-b', state: 'handed-over', takeover: true })
    expect((on as LeaderBootRefused).standby).toMatchObject({ leader: 'machine-b', switchId: marker!.switchId })
    expect((on as Error).message).toMatch(/took over the lead of this Walnut/)
    // The marker holds at the next boot whatever the witnesses say (none reachable here).
    for (const w of settings.witnesses) fs.renameSync(w.dir, `${w.dir}.off`)
    await expect(leaderPermitAtBoot({ home: home('machine-a'), flagOn: true, isLeaderRole: true, ephemeral: false, env: { WALNUT_MACHINE_ID_FILE: idf } })).rejects.toThrow(/took over the lead/)
  }, 30_000)
})

describe('the standby\'s watch', () => {
  /** The switch's config, as machine-a's home and the leader's data (its standby copy) hold it. */
  const configText = (on: boolean, afterS = 10) => {
    const w = settings.witnesses.map((x) => `    - { id: ${x.id}, dir: ${x.dir} }`).join('\n')
    const m = settings.machines.map((x) => `    - { id: ${x.id}, home: ${x.home}, standby_dir: ${x.standbyDir}, port: ${x.port} }`).join('\n')
    return `experimental:\n  switchable_leader: true\nleader_switch:\n  witnesses:\n${w}\n  machines:\n${m}\n${on ? `  takeover:\n    enabled: true\n    after_s: ${afterS}\n    max_behind_s: 600\n` : ''}`
  }
  /** machine-b led, wrote its progress stamp, and one batch of its home reached machine-a's standby copy. */
  async function leaderCopied(on: boolean, stamp?: { seq: number; writtenAt: number }): Promise<void> {
    fs.writeFileSync(path.join(home('machine-a'), 'config.yaml'), configText(on))
    fs.writeFileSync(path.join(home('machine-b'), 'config.yaml'), configText(on))
    fs.mkdirSync(path.join(home('machine-b'), 'notes'), { recursive: true })
    fs.writeFileSync(path.join(home('machine-b'), 'notes', 'a.md'), 'a\n')
    if (stamp) { fs.mkdirSync(path.join(home('machine-b'), 'cache'), { recursive: true }); fs.writeFileSync(progressFile(home('machine-b')), JSON.stringify({ ...stamp, by: 'machine-b' })) }
    const out = await snapshotTo(home('machine-b'), standby('machine-a'))
    expect(out.ok, out.ok ? '' : out.reason).toBe(true)
  }
  const idEnv = () => { const f = path.join(root, 'a.id'); fs.writeFileSync(f, 'machine-a\n'); return { WALNUT_MACHINE_ID_FILE: f } }
  /** Twenty times the monotonic clock: after_s 10 counts in half a second. */
  const fast = () => performance.now() * 20
  /** The watch's reads of the witnesses, counted: "nothing more happens" is checked over rounds, not over a clock. */
  let reads = 0
  const read = async (s: LeaderSwitchSettings, me: string) => { reads++; return readForTakeover(s, me) }
  const moreRounds = async (n = 3) => { const at = reads; await until(`${n} more rounds of the watch`, () => reads >= at + n) }

  it('counts the leader gone for after_s on its own clock, then begins exactly one takeover with a ticket for this machine', async () => {
    const t0 = Date.now()
    await leaderCopied(true, { seq: 9, writtenAt: t0 })
    await crashedLeader('machine-b', { seq: 9, writtenAt: t0 })
    const started: string[] = []
    const seen: string[] = []
    const watch = startTakeoverWatch({
      home: home('machine-a'), env: idEnv(), everyMs: 250, now: fast, read,
      start: async ({ switchId }) => { started.push(switchId); return { ok: true, pid: 1 } },
    })!
    // Gone first (counting), then started.
    await until('the takeover to begin', () => { seen.push(watch.status().state); return watch.status().state === 'started' }, () => watch.status())
    expect(seen).toContain('gone')
    await moreRounds()
    await watch.stop()
    expect(started).toHaveLength(1)
    const ticket = JSON.parse(fs.readFileSync(path.join(switchFolder(standby('machine-a')), ticketName(started[0]!)), 'utf8'))
    expect(ticket).toMatchObject({ from: 'machine-b', to: 'machine-a', handover: 1, sourceHome: home('machine-b'), targetHome: home('machine-a'), reverseStandbyDir: standby('machine-b'), takeover: { record: 1, from: 'machine-b', by: 'watch', batch: 1 } })
    // The bound comes from the leader's own params, as its data holds them (the defaults here).
    expect(ticket.takeover.behindAtMostMs).toBe(holderLeaseMs(DEFAULT_PERMIT_PARAMS))
    expect(ticket.takeover.goneForMs).toBeGreaterThanOrEqual(10_000)
    // Nothing in the home: the watch writes only the standby folder.
    expect(fs.existsSync(switchFolder(home('machine-a')))).toBe(false)
  }, 30_000)

  it('does nothing while the leader renews, and nothing with the takeover off in the leader\'s data', async () => {
    await leaderCopied(false)
    const b = await start('machine-b')
    expect(b.mayAct()).toBe(true)
    const started: string[] = []
    const watch = startTakeoverWatch({ home: home('machine-a'), env: idEnv(), everyMs: 250, now: fast, read, start: async ({ switchId }) => { started.push(switchId); return { ok: true } } })!
    await until('a round', () => watch.status().state === 'off', () => watch.status())
    await leaderCopied(true)
    await until('the watch to watch', () => watch.status().state === 'watching', () => watch.status())
    expect(watch.status().why).toMatch(/machine-b still holds the write permission/)
    await moreRounds()
    expect(watch.status().state).toBe('watching')
    expect(started).toEqual([])
    await watch.stop()
  }, 30_000)

  /** A reader's lock on a record (`permit-record.json.lock/pid`): there for the length of a read, then gone. */
  const isLock = (f: string) => /\.lock(\/|\.|$)/.test(f)
  /**
   * Every file in the witness dirs and its bytes, the switch notes aside (the one file a watch's note may change).
   * Locks only with `withLocks`: a read that a stopped watch left in flight takes its lock whenever its thread runs
   * (found under load, 2026-12-03: three of them showed up after the files were judged settled), which is no change
   * to a record. The compare of the records leaves them out; a lock left for good is a separate wait.
   */
  const witnessFilesOnce = (withLocks: boolean) => Object.fromEntries(settings.witnesses.flatMap((w) => (fs.readdirSync(w.dir, { recursive: true }) as string[])
    .filter((f) => !f.startsWith(NOTES_FILE) && (withLocks || !isLock(f)) && fs.statSync(path.join(w.dir, f)).isFile()).map((f) => [`${w.id}/${f}`, fs.readFileSync(path.join(w.dir, f), 'utf8')])))
  /** A walk that meets a lock removed under it (ENOENT) is made again: the lock is gone, which is what it waits for. */
  const witnessFiles = (withLocks = false) => {
    for (let n = 0; ; n++) {
      try { return witnessFilesOnce(withLocks) } catch (err) { if ((err as NodeJS.ErrnoException).code !== 'ENOENT' || n >= 50) throw err }
    }
  }
  const watchNote = (w: string) => {
    const f = path.join(settings.witnesses.find((x) => x.id === w)!.dir, NOTES_FILE)
    return fs.existsSync(f) ? (JSON.parse(fs.readFileSync(f, 'utf8')).notes as Array<Record<string, unknown>>).find((n) => n.switchId === WATCH_NOTE_ID) ?? null : null
  }
  /** Rounds of the watch, counted by its status's time (a round sets it once). */
  const rounds = async (watch: { status(): { at: string } }, n: number) => {
    const seenAt = new Set<string>()
    await until(`${n} rounds of the watch`, () => { seenAt.add(watch.status().at); return seenAt.size > n })
  }

  it('with the takeover off it reads only, for its note: nothing counted or begun, the state stays off, the witnesses change only in their notes', async () => {
    // The Walnut id rides the copy (auth.json): the note goes to that Walnut's witnesses.
    fs.writeFileSync(path.join(home('machine-b'), 'auth.json'), JSON.stringify({ devices: [], instanceId: '0123456789abcdef0123456789abcdef' }))
    await leaderCopied(false)
    await crashedLeader('machine-b')
    const before = witnessFiles()
    const started: string[] = []
    const states = new Set<string>()
    reads = 0
    const watch = startTakeoverWatch({ home: home('machine-a'), env: idEnv(), everyMs: 250, now: fast, read, start: async ({ switchId }) => { started.push(switchId); return { ok: true } } })!
    // The record runs out (its hold, a few seconds): the note says so, and the takeover is off.
    await until('every witness\'s note to say the leader is gone', () => { states.add(watch.status().state); return ['w1', 'w2', 'w3'].every((w) => watchNote(w)?.gone === true) }, () => ({ status: watch.status(), note: watchNote('w1') }))
    await moreRounds(4)
    states.add(watch.status().state)
    // The round in flight ends with the stop (found under load: the files were compared while its read still held
    // each record's lock, so three `permit-record.json.lock/pid` files of this process read as left behind).
    await watch.stop()
    // A note write in flight at the stop lands (it is never awaited by the round): wait for the files to settle.
    let last = ''
    await until('the notes to settle', () => { const now = JSON.stringify(['w1', 'w2', 'w3'].map(watchNote)); const same = now === last; last = now; return same })
    expect([...states]).toEqual(['off'])
    expect(watch.status().why).toMatch(/takeover is off/)
    expect(reads).toBeGreaterThanOrEqual(4)
    expect(started).toEqual([])
    // Only reads reached the witnesses: every record and file there byte for byte as before, the notes aside. A read a
    // slow witness answers after its round gave up on it takes and releases its lock in its own time, so a lock is no
    // change to a record: the records are compared without them, and a lock left for good still fails here on the
    // test's timeout (the wait for every lock to be gone).
    const lockFiles = () => Object.keys(witnessFiles(true)).filter(isLock)
    await until('every witness lock of a read in flight to be released', () => lockFiles().length === 0, lockFiles)
    expect(witnessFiles()).toEqual(before)
    for (const w of ['w1', 'w2', 'w3']) {
      expect(watchNote(w)).toMatchObject({ machine: 'machine-a', step: 'off', why: TAKEOVER_OFF_WHY, leader: 'machine-b', gone: true, answered: 3, of: 3, needed: 2 })
      expect(watchNote(w)).not.toHaveProperty('goneForMs')
    }
    // No takeover state anywhere: no ticket or job state in the standby folder, nothing in the home.
    const folder = switchFolder(standby('machine-a'))
    expect(fs.existsSync(folder) ? fs.readdirSync(folder).filter((f) => f.startsWith('takeover-')) : []).toEqual([])
    expect(readTakeovers(home('machine-a'))).toEqual([])
    expect(fs.existsSync(switchFolder(home('machine-a')))).toBe(false)
  }, 30_000)

  it('a watch the leader\'s config does not name (another machine id) neither reads nor leaves a note', async () => {
    fs.writeFileSync(path.join(home('machine-b'), 'auth.json'), JSON.stringify({ devices: [], instanceId: '0123456789abcdef0123456789abcdef' }))
    await leaderCopied(false)
    await crashedLeader('machine-b')
    const f = path.join(root, 'z.id'); fs.writeFileSync(f, 'machine-z\n')
    reads = 0
    const watch = startTakeoverWatch({ standbyDir: standby('machine-a'), env: { WALNUT_MACHINE_ID_FILE: f }, everyMs: 250, now: fast, read, start: async () => ({ ok: true }) })!
    await rounds(watch, 4)
    await watch.stop()
    expect(watch.status().state).toBe('off')
    expect(reads).toBe(0)
    for (const w of settings.witnesses) expect(fs.existsSync(path.join(w.dir, NOTES_FILE))).toBe(false)
  }, 30_000)

  it('with the experiment off in the leader\'s data it neither reads nor leaves a note', async () => {
    fs.writeFileSync(path.join(home('machine-b'), 'auth.json'), JSON.stringify({ devices: [], instanceId: '0123456789abcdef0123456789abcdef' }))
    await leaderCopied(false)
    const off = configText(false).replace('switchable_leader: true', 'switchable_leader: false')
    fs.writeFileSync(path.join(home('machine-b'), 'config.yaml'), off)
    expect((await snapshotTo(home('machine-b'), standby('machine-a'))).ok).toBe(true)
    await crashedLeader('machine-b')
    reads = 0
    const watch = startTakeoverWatch({ home: home('machine-a'), env: idEnv(), everyMs: 250, now: fast, read, start: async () => ({ ok: true }) })!
    await rounds(watch, 4)
    await watch.stop()
    expect(watch.status().state).toBe('off')
    expect(reads).toBe(0)
    for (const w of settings.witnesses) expect(fs.existsSync(path.join(w.dir, NOTES_FILE))).toBe(false)
  }, 30_000)

  it('a watch stopped while its round runs writes no ticket and starts no job after the stop', async () => {
    // Found as a flake: a stopped watch's round in flight started the job again, and the watch after it found that try
    // "a moment ago" and gave up.
    const t0 = Date.now()
    await leaderCopied(true, { seq: 9, writtenAt: t0 })
    await crashedLeader('machine-b', { seq: 9, writtenAt: t0 })
    const started: string[] = []
    let entered = false
    let release = () => {}
    const held = new Promise<void>((r) => { release = r })
    const watch = startTakeoverWatch({
      home: home('machine-a'), env: idEnv(), everyMs: 250, now: fast, read,
      verify: async () => { entered = true; await held; return { drift: 0 } },
      start: async ({ switchId }) => { started.push(switchId); return { ok: true } },
    })!
    await until('the round to verify the copy', () => entered, () => watch.status())
    const stopping = watch.stop()
    release()
    await stopping
    expect(watch.status().why).toBe('the watch stopped')
    expect(started).toEqual([])
    const folder = switchFolder(standby('machine-a'))
    expect(fs.existsSync(folder) ? fs.readdirSync(folder).filter((f) => f.startsWith('takeover-')) : []).toEqual([])
  }, 30_000)

  it('a watch stopped while its round reads begins nothing after the stop (no begin claim, no verify of the copy), and its stop() waits for that round', async () => {
    // Found as an EACCES in a test's cleanup: a round in flight at stop() read on, found the home's claim gone (the
    // cleanup removed it), began a takeover and verified the copy, which puts the copy's dirs read-only again while the
    // cleanup removes them. The class: a stopped watch's round does nothing more, and stop() says when it ended.
    const t0 = Date.now()
    await leaderCopied(true, { seq: 9, writtenAt: t0 })
    await crashedLeader('machine-b', { seq: 9, writtenAt: t0 })
    let clock = 0
    let armed = false
    let inRead = false
    let release = () => {}
    const held = new Promise<void>((r) => { release = r })
    const gated = async (s: LeaderSwitchSettings, me: string, walnutId?: string | null) => {
      if (armed) { armed = false; inRead = true; await held }
      return readForTakeover(s, me, walnutId)
    }
    let verified = 0
    const started: string[] = []
    const watch = startTakeoverWatch({
      home: home('machine-a'), env: idEnv(), everyMs: 250, now: () => clock, read: gated,
      verify: async () => { verified++; return { drift: 0 } },
      start: async ({ switchId }) => { started.push(switchId); return { ok: true } },
    })!
    // The leader's record ran out: the watch counts (the clock stands at 0, so after_s is never reached yet).
    await until('the watch to count the gone leader', () => watch.status().state === 'gone', () => watch.status())
    armed = true
    await until('a round to be in its read', () => inRead, () => watch.status())
    const stopping = watch.stop()
    let stopped = false
    void stopping.then(() => { stopped = true })
    // after_s has passed by the time the round goes on, and no claim of the home holds it back.
    clock = 1e9
    // The round is held in its read: stop() cannot have settled before it ends.
    await Promise.resolve()
    expect(stopped).toBe(false)
    release()
    await stopping
    expect(stopped).toBe(true)
    // stop() settled with the round: nothing of it can come after.
    expect(verified).toBe(0)
    expect(started).toEqual([])
    const folder = switchFolder(standby('machine-a'))
    expect(fs.existsSync(folder) ? fs.readdirSync(folder).filter((f) => f.startsWith('takeover-')) : []).toEqual([])
  }, 30_000)

  it('reads the witnesses as the Walnut of its copy, not as its own process\'s home (a machine with no home of this Walnut)', async () => {
    // The leader's Walnut id rides its copy (auth.json); the watch's own OPEN_WALNUT_HOME is no home of this Walnut.
    const COPY_ID = '0123456789abcdef0123456789abcdef'
    fs.writeFileSync(path.join(home('machine-b'), 'auth.json'), JSON.stringify({ devices: [], instanceId: COPY_ID }))
    await leaderCopied(true, { seq: 1, writtenAt: Date.now() })
    expect(await copyWalnutId(standby('machine-a'))).toBe(COPY_ID)
    const asked: Array<string | null | undefined> = []
    const asWho = async (s: LeaderSwitchSettings, me: string, walnutId?: string | null) => { asked.push(walnutId); return readForTakeover(s, me, walnutId) }
    const watch = startTakeoverWatch({ standbyDir: standby('machine-a'), env: idEnv(), everyMs: 250, now: fast, read: asWho, start: async () => ({ ok: true }) })!
    await until('a read of the witnesses', () => asked.length > 0, () => watch.status())
    await watch.stop()
    expect(new Set(asked)).toEqual(new Set([COPY_ID]))
    // The takeover job's own re-check asks as the same Walnut.
    const st = { id: 'takeover-w1', from: 'machine-b', to: 'machine-a', handover: 1, step: 'wait-mark', takeover: { record: 1, from: 'machine-b', batch: 1, takenAt: null, goneForMs: 12_000, by: 'watch' } } as unknown as TargetState
    asked.length = 0
    await checkTakeoverAgain({ st, settings, standbyDir: standby('machine-a'), read: asWho, waitMs: 0 }).catch(() => null)
    expect(asked).toEqual([COPY_ID])
  }, 30_000)

  it('every takeover read in src names the Walnut it reads for (the class: a reader without it asks as a home that is not this Walnut\'s)', () => {
    const src = path.resolve(__dirname, '../../../../src')
    const files = (fs.readdirSync(src, { recursive: true }) as string[]).filter((f) => f.endsWith('.ts')).map((f) => path.join(src, f))
    const calls: string[] = []
    for (const f of files) {
      fs.readFileSync(f, 'utf8').split('\n').forEach((line, i) => {
        if (/^\s*(\*|\/\/)/.test(line) || /\bexport (async )?function (readForTakeover|judgeTakeoverWaiting)\b/.test(line)) return
        if (/\bjudgeTakeoverWaiting\(|readForTakeover\)\(|\breadForTakeover\(/.test(line)) calls.push(`${path.relative(src, f)}:${i + 1}: ${line.trim()}`)
      })
    }
    // The watch's round, the takeover job's re-check, the person's `walnut leader takeover`, and the waiting judge itself.
    expect(calls.length).toBeGreaterThanOrEqual(4)
    expect(calls.filter((c) => !/walnutId/i.test(c))).toEqual([])
  })

  it('a leader gone with a copy too far behind waits for a person; a rolled-back takeover of the record is not tried again', async () => {
    await leaderCopied(true, { seq: 3, writtenAt: Date.now() - 3_600_000 })
    await crashedLeader('machine-b', { seq: 9, writtenAt: Date.now() })
    const started: string[] = []
    const watch = startTakeoverWatch({ home: home('machine-a'), env: idEnv(), everyMs: 250, now: fast, start: async ({ switchId }) => { started.push(switchId); return { ok: true } } })!
    await until('the watch to wait for a person', () => watch.status().state === 'waiting-for-person', () => watch.status())
    expect(watch.status().why).toMatch(/up to \d+ s behind, the limit is 600 s.*walnut leader takeover --accept-behind/)
    // A takeover of record 1 that rolled back (a person's, say): the watch gives up on that record.
    fs.mkdirSync(switchFolder(standby('machine-a')), { recursive: true })
    fs.writeFileSync(path.join(switchFolder(standby('machine-a')), 'takeover-x.state.json'), JSON.stringify({ id: 'takeover-x', from: 'machine-b', to: 'machine-a', handover: 1, step: 'rolled-back', rollbackWhy: 'trial failed', takeover: { record: 1 } }))
    await until('the watch to give up', () => watch.status().state === 'given-up', () => watch.status())
    expect(started).toEqual([])
    await watch.stop()
  }, 30_000)

  it('a takeover whose re-check said "not now" is tried again (three times at most); one whose job ended part way goes on', async () => {
    const t0 = Date.now()
    await leaderCopied(true, { seq: 9, writtenAt: t0 })
    await crashedLeader('machine-b', { seq: 9, writtenAt: t0 })
    const folder = switchFolder(standby('machine-a'))
    fs.mkdirSync(folder, { recursive: true })
    const state = (id: string, step: string, rollbackWhy?: string) => fs.writeFileSync(path.join(folder, `${id}.state.json`), JSON.stringify({ id, from: 'machine-b', to: 'machine-a', handover: 1, step, targetHome: home('machine-a'), ...(rollbackWhy ? { rollbackWhy, rollbackKind: 'not-now' } : {}), takeover: { record: 1 } }))
    const watchFor = (started: string[]) => startTakeoverWatch({ home: home('machine-a'), env: idEnv(), everyMs: 250, now: fast, read, start: async ({ switchId }) => { started.push(switchId); return { ok: true } } })!
    // One "not now": a new takeover begins.
    state('takeover-n1', 'rolled-back', 'no takeover: no record has a majority among the witnesses that answered (1 of 3)')
    const first: string[] = []
    let watch = watchFor(first)
    await until('a new takeover', () => first.length > 0, () => watch.status())
    await moreRounds()
    await watch.stop()
    expect(first).toHaveLength(1)
    expect(first[0]).not.toBe('takeover-n1')
    // Its job ended part way (no process holds its lock): the watch starts it again on its state, no second takeover.
    state(first[0]!, 'promote')
    const resumed: string[] = []
    watch = watchFor(resumed)
    await until('the job started again', () => resumed.length > 0, () => watch.status())
    await watch.stop()
    expect(resumed[0]).toBe(first[0])
    // Three "not now" on the record: the watch gives up, a person decides.
    state(first[0]!, 'rolled-back', 'no takeover: machine-b still holds the write permission')
    state('takeover-n3', 'rolled-back', 'no takeover: the witnesses hold record 2 now')
    const after: string[] = []
    watch = watchFor(after)
    await until('the watch to give up', () => watch.status().state === 'given-up', () => watch.status())
    await watch.stop()
    expect(after).toEqual([])
    expect(watch.status().why).toMatch(/3 takeovers of record 1 rolled back on their re-check/)
    // A rollback of another kind (the trial failed) is final at once.
    fs.rmSync(path.join(folder, 'takeover-n3.state.json'))
    fs.writeFileSync(path.join(folder, `${first[0]}.state.json`), JSON.stringify({ id: first[0], from: 'machine-b', to: 'machine-a', handover: 1, step: 'rolled-back', rollbackWhy: 'the trial server\'s self-check: no', takeover: { record: 1 } }))
    const final: string[] = []
    watch = watchFor(final)
    await until('the watch to give up on the trial', () => /trial server/.test(watch.status().why ?? ''), () => watch.status())
    await watch.stop()
    expect(final).toEqual([])
  }, 40_000)

  it('a held takeover (its commit not known, its home in place) is never started again: the watch leaves it to a person, saying so', async () => {
    await leaderCopied(true)
    const folder = switchFolder(standby('machine-a'))
    fs.mkdirSync(folder, { recursive: true })
    const held = { at: new Date().toISOString(), why: 'the witnesses show no record at a majority' }
    fs.writeFileSync(path.join(folder, 'takeover-h1.state.json'), JSON.stringify({ id: 'takeover-h1', from: 'machine-b', to: 'machine-a', handover: 1, step: 'commit', targetHome: home('machine-a'), held, takeover: { record: 1 } }))
    const started: string[] = []
    const start = async ({ switchId }: { switchId: string }) => { started.push(switchId); return { ok: true } }
    const { takeoverUnderWay } = await import('../../../../src/core/leader/switch/takeover-watch.js')
    for (let i = 0; i < 4; i++) {
      expect(await takeoverUnderWay({ standbyDir: standby('machine-a'), me: 'machine-a', env: idEnv(), start })).toMatchObject({ id: 'takeover-h1', alive: false, why: expect.stringMatching(/not rolled back: the witnesses show no record at a majority.*walnut leader switch --resume/) })
    }
    expect(started).toEqual([])
    const st = JSON.parse(fs.readFileSync(path.join(folder, 'takeover-h1.state.json'), 'utf8')) as { resumes?: unknown }
    expect(st.resumes).toBeUndefined()
    const watch = startTakeoverWatch({ home: home('machine-a'), env: idEnv(), everyMs: 250, now: fast, read, start })!
    await until('the watch to leave it to a person', () => watch.status().state === 'given-up', () => watch.status())
    await watch.stop()
    expect(watch.status()).toMatchObject({ switchId: 'takeover-h1', why: expect.stringMatching(/stopped with its new home in place/) })
    expect(started).toEqual([])
  }, 30_000)

  it('a takeover whose job ended after the promotion (the copy is the home now) is started again from the home\'s config, a few times at most', async () => {
    await leaderCopied(true)
    // The copy became machine-a's home: no copy, the switch's config in the home.
    fs.writeFileSync(path.join(home('machine-a'), 'config.yaml'), configText(true))
    await removeTree(path.join(standby('machine-a'), 'copy'))
    const folder = switchFolder(standby('machine-a'))
    fs.mkdirSync(folder, { recursive: true })
    fs.writeFileSync(path.join(folder, 'takeover-p1.state.json'), JSON.stringify({ id: 'takeover-p1', from: 'machine-b', to: 'machine-a', handover: 1, step: 'trial', targetHome: home('machine-a'), takeover: { record: 1 } }))
    const started: Array<{ id: string; home: string }> = []
    const start = async ({ switchId, me }: { switchId: string; me: { home: string } }) => { started.push({ id: switchId, home: me.home }); return { ok: true } }
    const { takeoverUnderWay, resumeTakeoverOfHome } = await import('../../../../src/core/leader/switch/takeover-watch.js')
    const env = idEnv()
    const first = await takeoverUnderWay({ standbyDir: standby('machine-a'), me: 'machine-a', env, start })
    expect(first).toMatchObject({ id: 'takeover-p1', alive: true, resumed: true })
    expect(started).toEqual([{ id: 'takeover-p1', home: home('machine-a') }])
    // Not again at once (one start a minute), and the waiting server of the home finds it too.
    expect(await takeoverUnderWay({ standbyDir: standby('machine-a'), me: 'machine-a', env, start })).toMatchObject({ id: 'takeover-p1', alive: false, why: expect.stringMatching(/a moment ago/) })
    expect(await resumeTakeoverOfHome(home('machine-a'), env)).toMatchObject({ id: 'takeover-p1', alive: false })
    expect(started).toHaveLength(1)
  }, 30_000)

  it('a takeover\'s claim on the home for another record holds the watch: one takeover at a time on a home', async () => {
    const t0 = Date.now()
    await leaderCopied(true, { seq: 9, writtenAt: t0 })
    await crashedLeader('machine-b', { seq: 9, writtenAt: t0 })
    fs.mkdirSync(switchFolder(standby('machine-a')), { recursive: true })
    fs.writeFileSync(path.join(switchFolder(standby('machine-a')), 'takeover-old.json'), JSON.stringify({ takeover: { record: 99 } }))
    const env = idEnv()
    writeSwitchClaim(home('machine-a'), 'takeover-old', env)
    const started: string[] = []
    const watch = startTakeoverWatch({ home: home('machine-a'), env, everyMs: 250, now: fast, read, start: async ({ switchId }) => { started.push(switchId); return { ok: true } } })!
    await until('the watch to see the claim', () => watch.status().switchId === 'takeover-old', () => watch.status())
    await moreRounds()
    await watch.stop()
    expect(started).toEqual([])
  }, 30_000)
})

describe('the takeover job\'s own steps', () => {
  it('checks it all again before anything changes, and records the takeover with the batch list it started from', async () => {
    const w = settings.witnesses.map((x) => `    - { id: ${x.id}, dir: ${x.dir} }`).join('\n')
    fs.writeFileSync(path.join(home('machine-b'), 'config.yaml'), `leader_switch:\n  witnesses:\n${w}\n`)
    fs.mkdirSync(path.join(home('machine-b'), 'notes'), { recursive: true })
    fs.writeFileSync(path.join(home('machine-b'), 'notes', 'a.md'), 'a\n')
    const t0 = Date.now()
    fs.mkdirSync(path.join(home('machine-b'), 'cache'), { recursive: true })
    fs.writeFileSync(progressFile(home('machine-b')), JSON.stringify({ seq: 9, writtenAt: t0, by: 'machine-b' }))
    expect((await snapshotTo(home('machine-b'), standby('machine-a'))).ok).toBe(true)
    const rec = await crashedLeader('machine-b', { seq: 9, writtenAt: t0 })
    const st = { id: 'takeover-t1', from: 'machine-b', to: 'machine-a', handover: rec.number, step: 'wait-mark', takeover: { record: rec.number, from: 'machine-b', batch: 1, takenAt: null, goneForMs: 12_000, by: 'watch' } } as unknown as TargetState
    // The record still stands: no takeover yet (asked not to wait).
    await expect(checkTakeoverAgain({ st, settings, standbyDir: standby('machine-a'), waitMs: 0 })).rejects.toThrow(/still holds the write permission/)
    // A fresh reader may see it live for one hold: the check waits that out, then goes on.
    // A wait that ran out without the record gone would throw "no takeover": it returned, so it went on.
    const ok = await checkTakeoverAgain({ st, settings, standbyDir: standby('machine-a') })
    expect(ok.batch).toBe(1)
    // The old leader came back meanwhile (a newer record, stamped as its server stamps it): refused.
    const back = openPermitClient('machine-b', settings.witnesses, params)
    expect((await proposeAndWait(back, (c) => c.requestGrant({ seq: 10, writtenAt: Date.now() }), 30_000))?.outcome).toBe('chosen')
    back.client.stop('done')
    await expect(checkTakeoverAgain({ st, settings, standbyDir: standby('machine-a') })).rejects.toThrow(/still holds|not record/)
    // The record, written once the copy is the home, then again with the grant once it leads.
    await recordTakeover({ home: home('machine-a'), st: { ...st, finalBatch: 1 } as TargetState, standbyDir: standby('machine-a') })
    await recordTakeover({ home: home('machine-a'), st: { ...st, finalBatch: 1 } as TargetState, standbyDir: standby('machine-a'), led: { commit: rec.number + 1 } })
    const [r] = readTakeovers(home('machine-a'))
    expect(r).toMatchObject({ id: 'takeover-t1', from: 'machine-b', to: 'machine-a', record: rec.number, batch: 1, commit: rec.number + 1, by: 'watch' })
    const base = readTakeoverBase(home('machine-a'), 'takeover-t1')!
    expect(base.batch).toBe(1)
    expect(base.files.map((f) => f.p)).toContain('notes/a.md')
  }, 30_000)

  it('leads only while the witnesses still hold the old leader\'s slots: retries and resumes that run past the hour wait for a person', () => {
    const at = (minAgo: number) => new Date(Date.now() - minAgo * 60_000).toISOString()
    const st = (t: Record<string, unknown>) => ({ id: 'takeover-h', takeover: { record: 1, from: 'machine-b', batch: 1, takenAt: null, by: 'watch', goneForMs: 600_000, behindAtMostMs: 300_000, ...t } }) as unknown as TargetState
    // Gone 10 min and 5 min behind when it began; begun just now: well inside the hour.
    expect(takeoverTooLate(st({ begunAt: at(0) }), settings)).toBeNull()
    // Retried and resumed for 45 min since: past it.
    expect(takeoverTooLate(st({ begunAt: at(45) }), settings)).toMatch(/a slot could run twice; a person decides/)
    // A person's takeover past the proof keeps no bound; a ticket without the moment it began, none either.
    expect(takeoverTooLate(st({ begunAt: at(45), acceptedBehind: true }), settings)).toBeNull()
    expect(takeoverTooLate(st({}), settings)).toBeNull()
  })

  it('the promotion runs behind the receiving side\'s fence: no batch of the old leader commits into the copy meanwhile', async () => {
    fs.mkdirSync(path.join(home('machine-b'), 'notes'), { recursive: true })
    fs.writeFileSync(path.join(home('machine-b'), 'notes', 'a.md'), 'a\n')
    expect((await snapshotTo(home('machine-b'), standby('machine-a'))).ok).toBe(true)
    writeFence(standby('machine-a'), { id: 'takeover-f', from: 'machine-b', why: 'test' })
    fs.writeFileSync(path.join(home('machine-b'), 'notes', 'b.md'), 'b\n')
    const late = await snapshotTo(home('machine-b'), standby('machine-a')).catch((e: Error) => ({ ok: false as const, reason: e.message }))
    expect(late.ok).toBe(false)
    expect(JSON.stringify(late)).toMatch(/being promoted by takeover takeover-f/)
    dropFence(standby('machine-a'), 'takeover-other')
    expect(readFence(standby('machine-a'))?.id).toBe('takeover-f')
    dropFence(standby('machine-a'), 'takeover-f')
    expect((await snapshotTo(home('machine-b'), standby('machine-a'))).ok).toBe(true)
    // The batch promoted is the one at the lock: a batch that committed since the check (only fresher) is named.
    const st = { id: 'takeover-g', from: 'machine-b', finalBatch: 1, takeover: { record: 1, batch: 1, takenAt: null } } as unknown as TargetState
    let saved = 0
    expect(await promoteFenced({ st, standbyDir: standby('machine-a'), save: () => { saved++ } }, async () => 'promoted')).toBe('promoted')
    expect(st.finalBatch).toBe(2)
    expect(st.takeover).toMatchObject({ batch: 2 })
    expect(saved).toBe(1)
    expect(readFence(standby('machine-a'))).toMatchObject({ id: 'takeover-g', from: 'machine-b' })
  }, 30_000)
})
