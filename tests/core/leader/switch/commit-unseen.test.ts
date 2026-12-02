/**
 * A commit that stood while the target job could not read it (the mac-shaped remote rehearsal of 2026-11-29): the new
 * leader's first renew reached two of three witnesses, its doors opened and it acted for a minute, then its way to one
 * of them went down, its renews reached one witness only and its permission ran out. Its job's reads never showed the
 * record at a majority, so on the old rule it rolled back and moved the promoted home aside: what it wrote and sent
 * in that minute was only in the moved-aside folder, while the witnesses (the handover on one, its records on two)
 * kept the old leader from ever leading again.
 *
 *   1. over real witness directories and real permit runtimes: the job's commit step in that history goes forward
 *      on what its own server held (target-job.ts, flow.ts commitOutcome), the home stays where it is, and the old
 *      leader's --cancel then finishes as a hand-off. On the old rule the home is moved aside.
 *   2. the end state with nobody running (every witness on a record of the switch, none at a majority): the old
 *      leader's --cancel stays stopped and says the witnesses disagree; the new leader's --resume finishes it.
 *   3. the decision table of the job's cancel step, with the witnesses' read given.
 *   4. every history of the commit's records over three witnesses (the witnesses' real rules): neither the job's
 *      rule nor the old leader's cancel ever gives up a commit that stood, its server's log kept or lost; the old
 *      rule does (red control). Only the new leader writes in it (the old leader's server stopped at its final
 *      mark; what it may send once it runs again is split-records-model.test.ts's walk).
 *   5. the old leader's --cancel while no majority answers: stopped, "rerun with --cancel"; the rerun once they
 *      answer leads again (docs/reference/leader-switch.md, the failure table's row of that message).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import YAML from 'yaml'
import { forgetLocalWitnesses, serveLocalWitness, setUpLocalWitnesses } from '../../../../src/core/leader/switch/local-witnesses.js'
import { startPermitRuntime, type PermitRuntime } from '../../../../src/core/leader/switch/runtime.js'
import { setOutwardDoorChecker } from '../../../../src/core/leader/switch/doors.js'
import { appendMayAct, readMarker, readPromoted, writePromoted } from '../../../../src/core/leader/switch/records.js'
import { readHomeSwitchConfig, type LeaderSwitchSettings, type LocalWitnessPlace, type MachinePlace } from '../../../../src/core/leader/switch/settings.js'
import { runTargetJob } from '../../../../src/core/leader/switch/target-job.js'
import { runSourceJob } from '../../../../src/core/leader/switch/source-job.js'
import { readSwitchNotes, type NotesAccess } from '../../../../src/core/leader/switch/switch-notes.js'
import { writeSwitchFile, targetStateName } from '../../../../src/core/leader/switch/ticket.js'
import {
  StayPut, commitOutcome, committedRecord, readSwitchState, readTargetState, sourceCancelFile, switchStateFile,
  type SwitchState, type TargetState,
} from '../../../../src/core/leader/switch/flow.js'
import type { ServerMode, StartResult, SwitchSide } from '../../../../src/core/leader/switch/side.js'
import { makeWitnessReader, type WitnessReading } from '../../../../src/core/leader/switch/witness-reader.js'
import { holdsForHolder, judge, type WitnessState } from '../../../../src/core/leader/permit/rules.js'
import { DEFAULT_PERMIT_PARAMS, majorityOf, type PermitRecord } from '../../../../src/core/leader/permit/types.js'

const SWITCH = '20261129T134345-aaaaaa'
let root = ''
let settings: LeaderSwitchSettings & { witnesses: LocalWitnessPlace[] }
let env: NodeJS.ProcessEnv
const runtimes: PermitRuntime[] = []
const A = () => settings.machines[0]!
const B = () => settings.machines[1]!
const off = (i: number) => fs.renameSync(settings.witnesses[i]!.dir, `${settings.witnesses[i]!.dir}.off`)
const on = (i: number) => { if (fs.existsSync(`${settings.witnesses[i]!.dir}.off`)) fs.renameSync(`${settings.witnesses[i]!.dir}.off`, settings.witnesses[i]!.dir) }
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
/**
 * The job's own witness reader, read again until every witness answered one read (at most `ms`): a read counts only the
 * answers inside its own bound (readStanding, 1.5 s), so a machine stalled for longer than that on a loaded box reads
 * "2 of 3" with all three witnesses up. What a refusal says about the count is only asserted on a read that heard all.
 */
const readUntilAllAnswer = (ms = 30_000): (() => Promise<WitnessReading>) => {
  const read = makeWitnessReader('machine-a-source-job', settings, () => [])
  return async () => {
    const end = Date.now() + ms
    for (;;) {
      const r = await read()
      if (r.answered >= settings.witnesses.length || Date.now() > end) return r
    }
  }
}
const until = async (what: string, fn: () => boolean, ms = 20_000) => {
  const end = Date.now() + ms
  while (!fn()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`)
    await sleep(50)
  }
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'commit-unseen-'))
  // Short records (a 3 s permission), read the same way by the jobs (their settings come from config.yaml).
  vi.stubEnv('WALNUT_LEADER_PERMIT_VALID_MS', '3000')
  const witnesses = ['w1', 'w2', 'w3'].map((id) => ({ id, dir: path.join(root, 'witnesses', id) }))
  setUpLocalWitnesses(witnesses)
  const machines = ['machine-a', 'machine-b'].map((id, i) => ({ id, home: path.join(root, id, 'home'), standby_dir: path.join(root, id, 'standby'), port: 4950 + i }))
  const cfg = YAML.stringify({ experimental: { switchable_leader: true }, leader_switch: { witnesses, machines, commit_window_s: 30 } })
  for (const m of machines) {
    fs.mkdirSync(m.home, { recursive: true })
    fs.mkdirSync(m.standby_dir, { recursive: true })
    fs.writeFileSync(path.join(m.home, 'config.yaml'), cfg)
  }
  settings = readHomeSwitchConfig(machines[1]!.home).settings as typeof settings
  expect(settings.params.validMs).toBe(3000)
  const idFile = path.join(root, 'machine-b', 'machine-id')
  fs.writeFileSync(idFile, 'machine-b\n')
  env = { ...process.env, WALNUT_MACHINE_ID_FILE: idFile }
})

afterEach(async () => {
  for (const r of runtimes.splice(0)) await r.stop().catch(() => {})
  setOutwardDoorChecker(null)
  forgetLocalWitnesses()
  vi.unstubAllEnvs()
  fs.rmSync(root, { recursive: true, force: true })
})

const start = async (m: MachinePlace, o: { commitHandover?: number; commitUntil?: number; commitKind?: 'takeover' | 'forward' } = {}) => {
  const r = await startPermitRuntime({ home: m.home, holderId: m.id, settings, trial: false, ...o })
  runtimes.push(r)
  return r
}

/** A machine as the jobs see it: its server is a real permit runtime on its home; `hooks` run at its starts. */
class RuntimeSide implements SwitchSide {
  rt: PermitRuntime | null = null
  starts: Array<{ mode: ServerMode; commitHandover?: number; commitKind?: string }> = []
  constructor(readonly machine: MachinePlace, private hooks: { onStart?: (mode: ServerMode, commitHandover?: number) => void | Promise<void>; afterStart?: (rt: PermitRuntime, commitHandover?: number) => void } = {}) {}
  runningServer() { return this.rt ? { pid: process.pid, port: null } : null }
  standbyServer() { return null }
  async stopServer() {
    const was = !!this.rt
    if (this.rt) { await this.rt.stop(); this.rt = null }
    return { wasRunning: was }
  }
  async startServer(mode: ServerMode, _t?: number, commitHandover?: number, _id?: string, commitUntil?: number, commitKind?: 'takeover' | 'forward'): Promise<StartResult> {
    this.starts.push({ mode, ...(commitHandover !== undefined ? { commitHandover } : {}), ...(commitKind ? { commitKind } : {}) })
    await this.hooks.onStart?.(mode, commitHandover)
    if (mode === 'trial') return { ok: true }
    this.rt = await start(this.machine, { ...(commitHandover !== undefined ? { commitHandover } : {}), ...(commitUntil !== undefined ? { commitUntil } : {}), ...(commitKind ? { commitKind } : {}) })
    this.hooks.afterStart?.(this.rt, commitHandover)
    return { ok: true }
  }
  async startStandby(): Promise<StartResult> { return { ok: true } }
  async api(_method: string, urlPath: string) {
    if (urlPath === '/api/leader/status') return { status: 200, json: { permit: { mayAct: !!this.rt?.mayAct() } } }
    return { status: 404, json: null }
  }
  async reachWitnesses(): Promise<never> { throw new Error('not used: every witness is a local directory') }
}

const notes = (): NotesAccess => ({ places: settings.witnesses, here: { machineId: 'machine-b', root, walnutId: () => 'walnut-1' }, walnutId: 'walnut-1' })
const noRole = async () => ({ changed: true })

/** A's server led, then handed the permission to B at every witness and stopped: the record number of the handover. */
async function handedOver(): Promise<number> {
  const a = await start(A())
  expect(a.mayAct()).toBe(true)
  const h = await a.handover('machine-b')
  expect(h.ok).toBe(true)
  await a.stop()
  runtimes.splice(runtimes.indexOf(a), 1)
  return h.record!.number
}

/** B's target state as its job left it at `step` (its home promoted from the copy, its trial passed). */
function targetAt(step: TargetState['step'], handover: number, more: Partial<TargetState> = {}): TargetState {
  writePromoted(B().home, { switchId: SWITCH, state: 'promoted', from: A().home, to: 'machine-b', handover, at: new Date().toISOString() })
  const st: TargetState = {
    id: SWITCH, from: 'machine-a', to: 'machine-b', standbyDir: B().standbyDir, sourceHome: A().home, targetHome: B().home,
    reverseStandbyDir: A().standbyDir, sourceVersion: '1', handover, commitDeadline: new Date(Date.now() + 8_000).toISOString(), step,
    log: [{ step, at: new Date().toISOString() }], handoverSeen: true, finalBatch: 3, offlineChecked: true, ...more,
  }
  writeSwitchFile(B().standbyDir, targetStateName(SWITCH), st)
  return st
}

/** A's source job state as the rehearsal left it: stopped after its final batch, its cancel refused once. */
function sourceAt(handover: number): void {
  const st: SwitchState = {
    id: SWITCH, from: 'machine-a', to: 'machine-b', sourceHome: A().home, targetHome: B().home, standbyDir: B().standbyDir,
    reverseStandbyDir: A().standbyDir, sourceVersion: '1', sourceWasRunning: true, step: 'cancel', log: [], startedAt: new Date().toISOString(),
    handover, commitDeadline: new Date(Date.now() - 1_000).toISOString(), stoppedAt: new Date().toISOString(), rollbackWhy: 'machine-b gave up',
  }
  fs.mkdirSync(path.dirname(switchStateFile(A().home)), { recursive: true })
  fs.writeFileSync(switchStateFile(A().home), JSON.stringify(st))
}

const movedAside = () => fs.readdirSync(path.dirname(B().home)).filter((n) => n.includes('.trial-failed-'))

describe('the commit stood while the new leader\'s job could not read it (real witnesses, real runtimes)', () => {
  it('the job goes forward on what its server held: the home stays, B leads, and A\'s --cancel ends as a hand-off', async () => {
    const handover = await handedOver()
    // B never reaches w1 (the old machine's witness, behind its link); w2 goes once B's first renew stood there.
    off(0)
    let cut = false
    const side = new RuntimeSide(B(), {
      afterStart: (rt, commitHandover) => {
        if (commitHandover === undefined) return
        // Before the job reads again: the cut comes the moment B holds the permission.
        if (rt.mayAct()) { off(1); cut = true; return }
        void until('B to take the permission', () => rt.mayAct()).then(() => { off(1); cut = true })
      },
      // The new leader's real start after the commit: its ways back (a relay restored).
      onStart: (mode, commitHandover) => { if (mode === 'leader' && commitHandover === undefined) { on(0); on(1) } },
    })
    targetAt('commit', handover)
    const lines: string[] = []
    const st = await runTargetJob({ standbyDir: B().standbyDir, switchId: SWITCH, side, env, out: (l) => lines.push(l), notes: notes(), setServiceRole: noRole, serviceLeadRefusal: async () => null }) as TargetState
    expect(cut).toBe(true)
    // What the rehearsal saw: the job's reads never showed B's record, and the server lost its permission.
    expect(lines.join('\n')).toMatch(/did not reach a majority of the witnesses inside the commit window/)
    expect(st.step).toBe('done')
    expect(st.commitSeen!.record).toBeGreaterThan(handover)
    expect(st.log.some((l) => l.step === 'commit' && /held record \d+ at a majority/.test(l.note ?? ''))).toBe(true)
    expect(movedAside()).toEqual([])
    expect(readPromoted(B().home)?.state).toBe('led')
    expect(side.rt?.mayAct()).toBe(true)
    // The old leader's cancel reads the new leader's commit and hands off: it never leads over B's writes.
    sourceAt(handover)
    fs.writeFileSync(sourceCancelFile(A().home), JSON.stringify({ switchId: SWITCH }))
    const aSide = new RuntimeSide(A())
    const src = await runSourceJob({ home: A().home, resume: true, side: aSide, env, notes: null, setServiceRole: noRole })
    expect(src.step).toBe('done')
    expect(aSide.starts).toEqual([])
    expect(readMarker(A().home)?.state).toBe('handed-over')
  }, 90_000)

  it('with nobody running and every witness on a record of the switch, A\'s --cancel stays stopped; B\'s --resume finishes it', async () => {
    const handover = await handedOver()
    off(0)
    const commitStartedAt = new Date(Date.now() - 1).toISOString()
    const b = await start(B(), { commitHandover: handover })
    await until('B to take the permission', () => b.mayAct())
    off(1)
    await until('B to lose it', () => !b.mayAct() && b.status().state === 'waiting')
    await b.stop()
    runtimes.splice(runtimes.indexOf(b), 1)
    on(0); on(1)
    // The rehearsal's end: w1 the handover, w2 and w3 records of B's (its first renew, or a grant when the handover ran
    // out before B's server asked, on a loaded machine), w3's later; none at a majority.
    const held = settings.witnesses.map((w) => JSON.parse(fs.readFileSync(path.join(w.dir, 'permit-record.json'), 'utf8')).held as PermitRecord)
    expect([held[0]!.kind, held[0]!.number]).toEqual(['handover', handover])
    expect(held.slice(1).map((r) => r.holder)).toEqual(['machine-b', 'machine-b'])
    expect(held[2]!.number).toBeGreaterThan(held[1]!.number)

    sourceAt(handover)
    fs.writeFileSync(sourceCancelFile(A().home), JSON.stringify({ switchId: SWITCH }))
    const aSide = new RuntimeSide(A())
    const refused = await runSourceJob({ home: A().home, resume: true, side: aSide, env, notes: null, setServiceRole: noRole, readWitnesses: readUntilAllAnswer() }).catch((e: Error) => e)
    expect(refused).toBeInstanceOf(Error)
    expect((refused as Error).message).toMatch(/the witnesses answer \(3 of 3\) but no record stands at a majority/)
    expect((refused as Error).message).toMatch(/no witness majority, no leader/)
    expect(aSide.starts).toEqual([])
    expect(readSwitchState(A().home)?.step).toBe('cancel')
    expect(readMarker(A().home)).toBeNull()

    // B's job had stopped at its cancel step with the home in place (as the fixed job leaves it): --resume.
    targetAt('cancel', handover, { commitStartedAt, held: { at: new Date().toISOString(), why: 'not known' }, rollbackWhy: 'the new leader\'s commit did not reach a majority of the witnesses inside the commit window' })
    const side = new RuntimeSide(B())
    const st = await runTargetJob({ standbyDir: B().standbyDir, switchId: SWITCH, side, env, notes: notes(), setServiceRole: noRole, serviceLeadRefusal: async () => null }) as TargetState
    expect(st.step).toBe('done')
    expect(st.held).toBeUndefined()
    expect(movedAside()).toEqual([])
    const again = await runSourceJob({ home: A().home, resume: true, side: aSide, env, notes: null, setServiceRole: noRole })
    expect(again.step).toBe('done')
    expect(aSide.starts).toEqual([])
  }, 90_000)
})

describe('the old leader\'s --cancel while no majority of the witnesses answers (the documented "rerun with --cancel")', () => {
  it('it stays stopped and says to rerun; the rerun once they answer leads again on the old leader, at a majority', async () => {
    const handover = await handedOver()
    sourceAt(handover)
    fs.writeFileSync(sourceCancelFile(A().home), JSON.stringify({ switchId: SWITCH }))
    // Two of three witnesses out of reach: nobody can say whether the new leader committed.
    off(0); off(1)
    const aSide = new RuntimeSide(A())
    const refused = await runSourceJob({ home: A().home, resume: true, side: aSide, env, notes: null, setServiceRole: noRole }).catch((e: Error) => e)
    expect(refused).toBeInstanceOf(Error)
    expect((refused as Error).message).toMatch(/no majority of the witnesses answers.*rerun with --cancel \(no witness majority, no leader\)/)
    expect(aSide.starts).toEqual([])
    expect(readSwitchState(A().home)?.step).toBe('cancel')
    // A rerun while they are still out changes nothing.
    await expect(runSourceJob({ home: A().home, resume: true, side: aSide, env, notes: null, setServiceRole: noRole })).rejects.toThrow(/rerun with --cancel/)
    expect(aSide.starts).toEqual([])
    on(0); on(1)
    // The rerun: the handover stands and nobody committed above it, so the old leader takes the permission back once it
    // ran out at the witnesses, and leads.
    const st = await runSourceJob({ home: A().home, resume: true, side: aSide, env, notes: null, setServiceRole: noRole })
    expect(st.step).toBe('rolled-back')
    expect(aSide.starts.map((s) => s.mode)).toEqual(['leader'])
    await until('A to lead again', () => !!aSide.rt?.mayAct())
    expect(readMarker(A().home)).toBeNull()
    expect(fs.existsSync(sourceCancelFile(A().home))).toBe(false)
    const held = settings.witnesses.map((w) => JSON.parse(fs.readFileSync(path.join(w.dir, 'permit-record.json'), 'utf8')).held as PermitRecord)
    expect(held.filter((r) => r.holder === 'machine-a' && r.number > handover).length).toBeGreaterThanOrEqual(majorityOf(settings.witnesses.map((w) => w.id)))
  }, 90_000)
})

describe('a split nobody can read, the new leader never having held (the review\'s state)', () => {
  it('held; --resume goes forward over it once the records ran out: B leads, A\'s --cancel hands off', async () => {
    // A led on grant 1 at every witness; its handover (2) reached w1 and w2 only; B's commit renew (3) reached w2 only.
    const a = await start(A())
    off(2)
    const h = await a.handover('machine-b')
    expect(h.ok).toBe(true)
    const handover = h.record!.number
    await a.stop()
    runtimes.splice(runtimes.indexOf(a), 1)
    on(2)
    // B's commit start sent its renew on the handover, and only w2 took it (its process then stopped).
    const commitStartedAt = new Date(Date.now() - 1).toISOString()
    const onW2 = JSON.parse(fs.readFileSync(path.join(settings.witnesses[1]!.dir, 'permit-record.json'), 'utf8')).held as PermitRecord & { from?: string; to?: string }
    const { from: _f, to: _t, ...base } = onW2
    const renew = { ...base, kind: 'renew', by: 'machine-b', holder: 'machine-b', number: handover + 1, nonce: 'b-commit-1' } as PermitRecord
    const reply = await serveLocalWitness(settings.witnesses[1]!, { type: 'propose', record: renew }, settings.params)
    expect(reply?.ok).toBe(true)
    const held = settings.witnesses.map((w) => JSON.parse(fs.readFileSync(path.join(w.dir, 'permit-record.json'), 'utf8')).held as PermitRecord)
    expect(held.map((r) => [r.kind, r.by])).toEqual([['handover', 'machine-a'], ['renew', 'machine-b'], [held[2]!.kind, 'machine-a']])
    expect(held[2]!.number).toBeLessThan(handover)
    // The job gave up on its commit: held (nobody can say it never stood, nobody can say it did).
    targetAt('cancel', handover, { commitStartedAt, recordsCommitStart: true, rollbackWhy: 'the new leader\'s commit did not reach a majority of the witnesses inside the commit window' })
    const first = await runTargetJob({ standbyDir: B().standbyDir, switchId: SWITCH, side: new RuntimeSide(B()), env, notes: notes(), setServiceRole: noRole, serviceLeadRefusal: async () => null }).catch((e: Error) => e)
    expect(first).toBeInstanceOf(StayPut)
    expect(readTargetState(B().standbyDir, SWITCH)?.held?.why).toMatch(/goes forward over it/)
    sourceAt(handover)
    fs.writeFileSync(sourceCancelFile(A().home), JSON.stringify({ switchId: SWITCH }))
    const aSide = new RuntimeSide(A())
    await expect(runSourceJob({ home: A().home, resume: true, side: aSide, env, notes: null, setServiceRole: noRole })).rejects.toThrow(/no record stands at a majority/)
    // A person's --resume: forward.
    const side = new RuntimeSide(B())
    const st = await runTargetJob({ standbyDir: B().standbyDir, switchId: SWITCH, side, env, notes: notes(), setServiceRole: noRole, serviceLeadRefusal: async () => null }) as TargetState
    expect(st.step).toBe('done')
    expect(st.forward).toBeDefined()
    expect(side.starts[0]).toEqual({ mode: 'leader', commitHandover: handover, commitKind: 'forward' })
    expect(side.rt?.mayAct()).toBe(true)
    expect(movedAside()).toEqual([])
    const src = await runSourceJob({ home: A().home, resume: true, side: aSide, env, notes: null, setServiceRole: noRole })
    expect(src.step).toBe('done')
    expect(aSide.starts).toEqual([])
  }, 120_000)
})

describe('the target job\'s cancel step once the commit\'s server ran (the witnesses\' read given)', () => {
  const rec = (n: number, kind: PermitRecord['kind'], by: string, extra: Partial<PermitRecord> = {}): PermitRecord =>
    ({ kind, holder: by, by, number: n, nonce: `n-${by}`, validMs: 3000, list: ['w1', 'w2', 'w3'], cfg: 'c', epoch: 0, ...extra }) as PermitRecord
  const HANDOVER = rec(9, 'handover', 'machine-a', { holder: 'machine-b', from: 'machine-a', to: 'machine-b' })
  /** A side whose server answers that it may act as soon as it runs. */
  const plainSide = (): SwitchSide & { running: ServerMode | null; starts: ServerMode[]; stops: number } => {
    const s = {
      machine: B(), running: null as ServerMode | null, starts: [] as ServerMode[], stops: 0,
      runningServer: () => (s.running ? { pid: process.pid, port: null } : null),
      standbyServer: () => null,
      stopServer: async () => { const was = !!s.running; if (was) s.stops++; s.running = null; return { wasRunning: was } },
      startServer: async (mode: ServerMode) => { s.starts.push(mode); s.running = mode; return { ok: true } },
      startStandby: async () => ({ ok: true }),
      api: async () => ({ status: 200, json: { permit: { mayAct: s.running === 'leader' } } }),
      reachWitnesses: async () => { throw new Error('not used') },
    }
    return s
  }
  const run = (side: SwitchSide, standing: () => PermitRecord | null | undefined) => runTargetJob({
    standbyDir: B().standbyDir, switchId: SWITCH, side, env, notes: notes(), setServiceRole: noRole, serviceLeadRefusal: async () => null,
    readWitnesses: async (): Promise<WitnessReading> => ({ standing: standing(), answered: 3 }),
  }) as Promise<TargetState>
  const startedAt = () => new Date(Date.now() - 60_000).toISOString()
  const leased = (record: number) => appendMayAct(B().home, { machine: 'machine-b', event: 'lease', mayAct: true, record })
  const why = 'the new leader\'s commit did not reach a majority of the witnesses inside the commit window'

  it('it acted and no record stands at a majority: forward on its own record', async () => {
    targetAt('cancel', 9, { commitStartedAt: startedAt(), rollbackWhy: why })
    leased(10)
    const side = plainSide()
    const st = await run(side, () => undefined)
    expect(st.step).toBe('done')
    expect(st.commit).toBe(10)
    expect(movedAside()).toEqual([])
  })

  it('it acted and another machine\'s record now stands: held, the home in place, a held note', async () => {
    targetAt('cancel', 9, { commitStartedAt: startedAt(), rollbackWhy: why })
    leased(10)
    const err = await run(plainSide(), () => rec(16, 'grant', 'machine-c')).catch((e: Error) => e)
    expect(err).toBeInstanceOf(StayPut)
    expect((err as Error).message).toMatch(/stopped with its new home in place/)
    const st = readTargetState(B().standbyDir, SWITCH)!
    expect(st.step).toBe('cancel')
    expect(st.held?.why).toMatch(/outward doors opened, but the witnesses now show record 16 \(grant by machine-c\)/)
    expect(movedAside()).toEqual([])
    expect(readPromoted(B().home)?.switchId).toBe(SWITCH)
    expect((await readSwitchNotes(notes(), SWITCH)).get('machine-b')?.step).toBe('held')
  })

  it('it never acted and the witnesses do not say: held; once they show the handover, --resume rolls back', async () => {
    targetAt('cancel', 9, { commitStartedAt: startedAt(), rollbackWhy: why })
    let standing: PermitRecord | undefined
    const err = await run(plainSide(), () => standing).catch((e: Error) => e)
    expect(err).toBeInstanceOf(StayPut)
    expect(readTargetState(B().standbyDir, SWITCH)?.held?.why).toMatch(/not known whether machine-b committed/)
    expect(movedAside()).toEqual([])
    standing = HANDOVER
    const st = await run(plainSide(), () => standing)
    expect(st.step).toBe('rolled-back')
    expect(movedAside()).toEqual([`home.trial-failed-${SWITCH}`])
  })

  it('no commit server ran (a failure before the commit): rolls back as before, the read not known', async () => {
    targetAt('cancel', 9, { rollbackWhy: 'self-check of the new home: a file differs' })
    const st = await run(plainSide(), () => undefined)
    expect(st.step).toBe('rolled-back')
    expect(movedAside()).toHaveLength(1)
  })

  it('a lease from before the commit\'s server started counts for nothing (past a few seconds\' slack)', async () => {
    leased(10)
    targetAt('cancel', 9, { commitStartedAt: new Date(Date.now() + 10_000).toISOString(), rollbackWhy: why })
    const st = await run(plainSide(), () => HANDOVER)
    expect(st.step).toBe('rolled-back')
  })

  it('held, this machine keeps a witness of the list: its door stays up on a trial server, stopped first by --resume', async () => {
    // B keeps w3 (a witness on machine-b, served by its Walnut server's door); the others on A and on a box.
    const cfg = YAML.parse(fs.readFileSync(path.join(B().home, 'config.yaml'), 'utf8'))
    cfg.leader_switch.witnesses = [{ id: 'w1', machine: 'machine-a' }, { id: 'w2', host: 'box-1' }, { id: 'w3', machine: 'machine-b' }]
    fs.writeFileSync(path.join(B().home, 'config.yaml'), YAML.stringify(cfg))
    targetAt('cancel', 9, { commitStartedAt: startedAt(), rollbackWhy: why })
    const side = plainSide()
    const err = await run(side, () => undefined).catch((e: Error) => e)
    expect(err).toBeInstanceOf(StayPut)
    expect(side.starts).toEqual(['trial'])
    expect(side.running).toBe('trial')
    expect(readTargetState(B().standbyDir, SWITCH)?.held?.why).toMatch(/this machine's witness door stays up \(a trial server, which never leads\)/)
    // --resume: the trial server goes before anything else (the witnesses now show the handover: rolled back).
    const st = await run(side, () => HANDOVER)
    expect(side.stops).toBeGreaterThanOrEqual(1)
    expect(st.step).toBe('rolled-back')
  })

  it('held, no witness of the list on this machine: no server started', async () => {
    targetAt('cancel', 9, { commitStartedAt: startedAt(), rollbackWhy: why })
    const side = plainSide()
    await expect(run(side, () => undefined)).rejects.toBeInstanceOf(StayPut)
    expect(side.starts).toEqual([])
  })

  it('a state an older build wrote (no commitStartedAt, its commit step logged): held, not rolled back, when nobody reads it', async () => {
    targetAt('cancel', 9, { rollbackWhy: why, log: [{ step: 'commit', at: startedAt() }, { step: 'cancel', at: new Date().toISOString() }] })
    await expect(run(plainSide(), () => undefined)).rejects.toBeInstanceOf(StayPut)
    expect(movedAside()).toEqual([])
  })

  it('a commit seen before, but another record at a majority now: decided again in the cancel step (held), not led on', async () => {
    targetAt('commit', 9, { commitStartedAt: startedAt(), commitSeen: { record: 10, at: new Date().toISOString() }, recordsCommitStart: true })
    leased(10)
    const err = await run(plainSide(), () => rec(16, 'grant', 'machine-c')).catch((e: Error) => e)
    expect(err).toBeInstanceOf(StayPut)
    const st = readTargetState(B().standbyDir, SWITCH)!
    expect(st.commit).toBeUndefined()
    expect(readPromoted(B().home)?.state).toBe('promoted')
  })

  it('the restore step never moves the home aside once this machine acted (a state decided before)', async () => {
    targetAt('restore', 9, { commitStartedAt: startedAt(), rollbackWhy: why })
    appendMayAct(B().home, { machine: 'machine-b', event: 'door', mayAct: true, kind: 'git-push', opId: 'master' })
    const err = await run(plainSide(), () => HANDOVER).catch((e: Error) => e)
    expect(err).toBeInstanceOf(StayPut)
    expect(movedAside()).toEqual([])
  })
})

describe('every history of the commit\'s records over three witnesses', () => {
  const P = DEFAULT_PERMIT_PARAMS
  const LIST = ['w1', 'w2', 'w3']
  const SUBSETS = [1, 2, 3, 4, 5, 6, 7].map((k) => [0, 1, 2].filter((i) => (k >> i) & 1))
  const READS = [[0, 1, 2], [0, 1], [0, 2], [1, 2]]
  const ST = { handover: 2, from: 'A', to: 'B' }
  interface S { t: number; w: WitnessState[]; inc: number; lease: { until: number; record: number } | null; acted: number | null; sends: number; ticks: number; restarts: number }
  const rec = (s: S, kind: PermitRecord['kind'], number: number, extra: Partial<PermitRecord> = {}): PermitRecord =>
    ({ kind, holder: 'B', by: 'B', number, nonce: `B-${s.inc}`, validMs: P.validMs, list: LIST, cfg: 'c', epoch: 0, ...extra }) as PermitRecord
  const standingOf = (s: S, read: number[]): PermitRecord | null | undefined => {
    const counts = new Map<string, { r: PermitRecord | null; n: number }>()
    for (const i of read) {
      const h = s.w[i]!.held
      const k = h ? `${h.number}:${h.nonce}` : 'none'
      const c = counts.get(k) ?? { r: h, n: 0 }
      c.n++
      counts.set(k, c)
    }
    for (const c of counts.values()) if (c.n >= majorityOf(LIST)) return c.r
    return undefined
  }
  const deliver = (s: S, r: PermitRecord, to: number[]): S => {
    const w = s.w.map((x, i) => { if (!to.includes(i)) return x; const j = judge(x, LIST[i]!, r, s.t, P); return j.ok ? j.next : x })
    const took = w.filter((x) => x.held === r).length
    const stood = took >= majorityOf(LIST)
    return { ...s, w, sends: s.sends + 1, ...(stood ? { lease: { until: s.t + P.validMs - P.holderMarginMs, record: r.number }, acted: s.acted ?? r.number } : {}) }
  }
  /** What B's commit server may send next: a renew while it holds a lease (the first on the handover), else a grant. */
  const moves = (s: S): S[] => {
    const out: S[] = []
    const leasing = !!s.lease && s.t < s.lease.until
    const top = Math.max(...s.w.map((x) => x.held?.number ?? 0))
    if (s.sends < 4) {
      for (const to of SUBSETS) {
        if (leasing || s.sends === 0) out.push(deliver(s, rec(s, 'renew', top + 1), to))
        if (!leasing && s.sends > 0) out.push(deliver(s, rec(s, 'grant', top + 1), to))
      }
    }
    if (s.ticks < 3) {
      out.push({ ...s, t: s.t + P.renewEveryMs, ticks: s.ticks + 1 })
      out.push({ ...s, t: s.t + P.validMs + P.witnessMarginMs + 1, ticks: s.ticks + 1 })
    }
    // A restart of B's server: another process (its next records carry a new nonce), its lease gone.
    if (s.restarts < 1 && s.sends > 0) out.push({ ...s, inc: s.inc + 1, lease: null, restarts: s.restarts + 1 })
    return out
  }
  const key = (s: S) => JSON.stringify([s.w.map((x) => [x.held?.kind, x.held?.number, x.held?.nonce, holdsForHolder(x, s.t, P)]), s.inc, !!s.lease && s.t < s.lease.until, s.acted, s.sends, s.ticks, s.restarts])
  /** The old rule: anything but a read of its commit rolls back. */
  const oldRule = (standing: PermitRecord | null | undefined) => (committedRecord(standing, ST) ? 'forward' : 'roll-back')
  /** The old leader's cancel once its server stopped (source-job.ts): a read it can decide on that is not the commit restores it. */
  const sourceRestores = (standing: PermitRecord | null | undefined) => standing !== undefined && !committedRecord(standing, ST)

  function walk() {
    // A led (grant 1) and handed over (2) at a majority: w3 may have missed the handover.
    const fresh = (): WitnessState => ({ held: null, acceptedAt: 0, list: LIST, joint: null, cfg: 'c', epoch: 0, progress: null, ops: [] })
    const grant: PermitRecord = { kind: 'grant', holder: 'A', by: 'A', number: 1, nonce: 'A-0', validMs: P.validMs, list: LIST, cfg: 'c', epoch: 0 } as PermitRecord
    const handover: PermitRecord = { kind: 'handover', holder: 'B', by: 'A', from: 'A', to: 'B', number: 2, nonce: 'A-0', validMs: P.validMs, list: LIST, cfg: 'c', epoch: 0 } as PermitRecord
    const starts: S[] = [[0, 1, 2], [0, 1], [0, 2], [1, 2]].map((to) => {
      const take = (x: WitnessState, i: number, r: PermitRecord, t: number): WitnessState => {
        const j = judge(x, LIST[i]!, r, t, P)
        if (!j.ok) throw new Error(`${LIST[i]} refused ${r.kind} ${r.number}: ${j.reason}`)
        return j.next
      }
      const w = [0, 1, 2].map((i) => { const g = take(fresh(), i, grant, 0); return to.includes(i) ? take(g, i, handover, 1) : g })
      return { t: 2, w, inc: 0, lease: null, acted: null, sends: 0, ticks: 0, restarts: 0 }
    })
    const seen = new Set<string>()
    const stack = [...starts]
    let states = 0
    const bad: string[] = []
    const oldBad: string[] = []
    let actedStates = 0
    while (stack.length) {
      const s = stack.pop()!
      const k = key(s)
      if (seen.has(k)) continue
      seen.add(k)
      states++
      if (s.acted !== null) actedStates++
      for (const read of READS) {
        const standing = standingOf(s, read)
        const show = () => `${s.w.map((x) => `${x.held?.kind}#${x.held?.number}`).join(' ')} read ${read.join('')}`
        if (s.acted !== null) {
          // Its log kept (its lease line), or lost: neither rolls back, and the old leader never restores over it.
          for (const acted of [{ record: s.acted, at: 't' }, null]) {
            const d = commitOutcome({ standing, st: ST, acted, commitStarted: true })
            if (d.decision === 'roll-back') bad.push(`${acted ? 'log kept' : 'log lost'}: ${show()}`)
          }
          if (sourceRestores(standing)) bad.push(`the old leader restores: ${show()}`)
          if (oldRule(standing) === 'roll-back') oldBad.push(show())
        }
      }
      for (const n of moves(s)) stack.push(n)
    }
    return { states, actedStates, bad, oldBad }
  }

  it('neither the job\'s rule nor the old leader\'s cancel gives up a commit that stood; the old rule does (red control)', () => {
    const r = walk()
    expect(r.states).toBeGreaterThan(1_000)
    expect(r.actedStates).toBeGreaterThan(100)
    expect(r.bad).toEqual([])
    // The rehearsal's state is among them: the handover on w1, B's records on w2 and w3.
    expect(r.oldBad.length).toBeGreaterThan(0)
    expect(r.oldBad.some((x) => /^handover#2 renew#3 renew#\d/.test(x))).toBe(true)
  })
})
