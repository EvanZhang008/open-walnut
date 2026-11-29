/**
 * The automatic takeover (src/core/leader/switch/takeover.ts, takeover-watch.ts, progress.ts, and its parts of
 * runtime.ts and boot.ts) over real witness directories with short records: the progress stamps, the judgement, the
 * takeover's grant, the old leader learning it was taken over, and the standby's watch. The whole takeover between
 * real servers is the rehearsal's (scripts/leader-switch/takeover-rehearsal.ts).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import { setUpLocalWitnesses, forgetLocalWitnesses } from '../../../../src/core/leader/switch/local-witnesses.js'
import { startPermitRuntime, wantFor, type PermitRuntime } from '../../../../src/core/leader/switch/runtime.js'
import { leaderPermitAtBoot, LeaderBootRefused } from '../../../../src/core/leader/switch/boot.js'
import { setOutwardDoorChecker } from '../../../../src/core/leader/switch/doors.js'
import { openPermitClient, proposeAndWait } from '../../../../src/core/leader/switch/permit-ops.js'
import { readMarker, readMayAct } from '../../../../src/core/leader/switch/records.js'
import { parseSwitchSettings, type LeaderSwitchSettings, type LocalWitnessPlace } from '../../../../src/core/leader/switch/settings.js'
import { readProgress, progressFile } from '../../../../src/core/leader/switch/progress.js'
import { judgeTakeover, readForTakeover } from '../../../../src/core/leader/switch/takeover.js'
import { startTakeoverWatch } from '../../../../src/core/leader/switch/takeover-watch.js'
import { checkTakeoverAgain, readTakeoverBase, readTakeovers, recordTakeover } from '../../../../src/core/leader/switch/takeover-job.js'
import { switchFolder, ticketName } from '../../../../src/core/leader/switch/ticket.js'
import type { TargetState } from '../../../../src/core/leader/switch/flow.js'
import { snapshotTo } from '../../../../src/core/standby/index.js'
import { removeTree } from '../../../../src/core/standby/target-files.js'
import { DEFAULT_PERMIT_PARAMS, type PermitRecord } from '../../../../src/core/leader/permit/types.js'
import { holderLeaseMs } from '../../../../src/core/leader/permit/rules.js'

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
  setOutwardDoorChecker(null)
  forgetLocalWitnesses()
  await removeTree(root)
})

const start = async (id: string, more: Partial<Parameters<typeof startPermitRuntime>[0]> = {}) => {
  const r = await startPermitRuntime({ home: home(id), holderId: id, settings, trial: false, ...more })
  runtimes.push(r)
  return r
}

const until = async (what: string, fn: () => boolean | Promise<boolean>, ms = 15_000, show?: () => unknown) => {
  const end = Date.now() + ms
  while (!(await fn())) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}${show ? `: ${JSON.stringify(show())}` : ''}`)
    await new Promise((r) => setTimeout(r, 50))
  }
}

/** A holder that leads and then stops renewing, as a killed server does (no release). */
async function crashedLeader(id: string, progress?: { seq: number; writtenAt: number }): Promise<PermitRecord> {
  const h = openPermitClient(id, settings.witnesses, params)
  const r = await proposeAndWait(h, (c) => c.requestGrant(progress))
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
    await new Promise((r) => setTimeout(r, 1_800))
    expect(a.mayAct()).toBe(true)
    expect(fs.existsSync(progressFile(home('machine-a')))).toBe(false)
  })

  it('continue above the last holder\'s: one sequence for the Walnut', async () => {
    const rec = await crashedLeader('machine-a', { seq: 500, writtenAt: Date.now() })
    const b = await start('machine-b', { commitHandover: rec.number, commitKind: 'takeover' })
    await until('the takeover to lead', () => b.mayAct(), 15_000)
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
    await until('the takeover to lead', () => b.mayAct(), 15_000)
    // Not before the old record's hold at the witnesses ended (it was taken after \`before\`).
    await until('its may-act line', () => readMayAct(home('machine-b')).some((l) => l.mayAct && l.event === 'lease'))
    const first = readMayAct(home('machine-b')).find((l) => l.mayAct && l.event === 'lease')!
    expect(first.t - before).toBeGreaterThanOrEqual(params.validMs)
    expect(first.record).toBeGreaterThan(rec.number)
  }, 20_000)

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
    await until('the lease to run out', () => !a.mayAct(), 10_000)
    // machine-b takes over once a's record ran out at the witnesses.
    const h = openPermitClient('machine-b', settings.witnesses, params)
    await until('the takeover grant', async () => (await proposeAndWait(h, (c) => c.requestGrant()))?.outcome === 'chosen', 20_000)
    expect(calls).toEqual([])
    for (const l of links) fs.renameSync(`${l.dir}.off`, l.dir)
    await until('the old leader to hear it', () => calls.length > 0, 15_000)
    expect(calls).toEqual(['machine-b'])
    expect(a.mayAct()).toBe(false)
    expect(a.status().state).toBe('lost')
    h.client.stop('done')
  }, 40_000)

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

  it('counts the leader gone for after_s on its own clock, then begins exactly one takeover with a ticket for this machine', async () => {
    const t0 = Date.now()
    await leaderCopied(true, { seq: 9, writtenAt: t0 })
    await crashedLeader('machine-b', { seq: 9, writtenAt: t0 })
    const started: string[] = []
    const seen: string[] = []
    const watch = startTakeoverWatch({
      home: home('machine-a'), env: idEnv(), everyMs: 250, now: fast,
      start: async ({ switchId }) => { started.push(switchId); return { ok: true, pid: 1 } },
    })!
    // Gone first (counting), then started.
    await until('the takeover to begin', () => { seen.push(watch.status().state); return watch.status().state === 'started' }, 20_000, () => watch.status())
    expect(seen).toContain('gone')
    await new Promise((r) => setTimeout(r, 1_000))
    watch.stop()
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
    const watch = startTakeoverWatch({ home: home('machine-a'), env: idEnv(), everyMs: 250, now: fast, start: async ({ switchId }) => { started.push(switchId); return { ok: true } } })!
    await until('a round', () => watch.status().state === 'off', 15_000, () => watch.status())
    await leaderCopied(true)
    await until('the watch to watch', () => watch.status().state === 'watching', 15_000, () => watch.status())
    expect(watch.status().why).toMatch(/machine-b still holds the write permission/)
    await new Promise((r) => setTimeout(r, 1_500))
    expect(watch.status().state).toBe('watching')
    expect(started).toEqual([])
    watch.stop()
  }, 30_000)

  it('a leader gone with a copy too far behind waits for a person; a rolled-back takeover of the record is not tried again', async () => {
    await leaderCopied(true, { seq: 3, writtenAt: Date.now() - 3_600_000 })
    await crashedLeader('machine-b', { seq: 9, writtenAt: Date.now() })
    const started: string[] = []
    const watch = startTakeoverWatch({ home: home('machine-a'), env: idEnv(), everyMs: 250, now: fast, start: async ({ switchId }) => { started.push(switchId); return { ok: true } } })!
    await until('the watch to wait for a person', () => watch.status().state === 'waiting-for-person', 20_000, () => watch.status())
    expect(watch.status().why).toMatch(/up to \d+ s behind, the limit is 600 s.*walnut leader takeover --accept-behind/)
    // A takeover of record 1 that rolled back (a person's, say): the watch gives up on that record.
    fs.mkdirSync(switchFolder(standby('machine-a')), { recursive: true })
    fs.writeFileSync(path.join(switchFolder(standby('machine-a')), 'takeover-x.state.json'), JSON.stringify({ id: 'takeover-x', from: 'machine-b', to: 'machine-a', handover: 1, step: 'rolled-back', rollbackWhy: 'trial failed', takeover: { record: 1 } }))
    await until('the watch to give up', () => watch.status().state === 'given-up', 20_000, () => watch.status())
    expect(started).toEqual([])
    watch.stop()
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
    const asked = Date.now()
    const ok = await checkTakeoverAgain({ st, settings, standbyDir: standby('machine-a') })
    expect(ok.batch).toBe(1)
    expect(Date.now() - asked).toBeLessThan(15_000)
    // The old leader came back meanwhile (a newer record): refused.
    const back = openPermitClient('machine-b', settings.witnesses, params)
    expect((await proposeAndWait(back, (c) => c.requestGrant()))?.outcome).toBe('chosen')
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
})
