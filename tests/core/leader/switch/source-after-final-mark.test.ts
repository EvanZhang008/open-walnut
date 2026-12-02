/**
 * The old leader's source job once its final mark is out, on every way a kill and a resume can take it
 * (source-job.ts afterFinalMark): each ends as the unkilled switch does, with the old leader's final batch and stop
 * time kept and its home run as the standby.
 *
 * The remote rehearsal of 2026-11-29 (in_process_daemon off, `kill during-final-batch`): the job was killed in the
 * final batch; on its resume the stopping server answered "does not hold the write permission" (its permit is gone
 * in the stop) instead of "in its switch stop already", so the job went to its cancel step, which found the final
 * mark and went straight to wait-target: no stop time, no final batch, and the old home never ran as the standby.
 * The route now says "in its switch stop already" first (web/routes/leader-switch.ts, final-stop.ts inSwitchStop);
 * the job keeps the same record whichever way it comes.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import YAML from 'yaml'
import { runSourceJob } from '../../../../src/core/leader/switch/source-job.js'
import { finalStopResultFile, readMarker, writeDurableJson, writeMarker } from '../../../../src/core/leader/switch/records.js'
import { readSwitchState, sourceCancelFile, switchStateFile, type SwitchState } from '../../../../src/core/leader/switch/flow.js'
import type { ServerMode, StartResult, SwitchSide } from '../../../../src/core/leader/switch/side.js'
import type { MachinePlace } from '../../../../src/core/leader/switch/settings.js'
import type { WitnessReading } from '../../../../src/core/leader/switch/witness-reader.js'
import type { PermitRecord } from '../../../../src/core/leader/permit/types.js'
import { processStartMark } from '../../../../src/core/trial-start/process.js'

const SWITCH = '20261129T150945-554e21'
const STOPPED_AT = '2026-11-29T15:09:50.000Z'
const BATCH = 14
let root = ''
let home = ''
let env: NodeJS.ProcessEnv
const children: ChildProcess[] = []

const rec = (n: number, kind: PermitRecord['kind'], by: string, extra: Partial<PermitRecord> = {}): PermitRecord =>
  ({ kind, holder: by, by, number: n, nonce: `n-${by}`, validMs: 60_000, list: ['w1', 'w2', 'w3'], cfg: 'c', epoch: 0, ...extra }) as PermitRecord
const HANDOVER = rec(9, 'handover', 'machine-a', { holder: 'machine-b', from: 'machine-a', to: 'machine-b' })
const COMMIT = rec(10, 'renew', 'machine-b')

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'source-after-mark-'))
  const witnesses = ['w1', 'w2', 'w3'].map((id) => ({ id, dir: path.join(root, 'witnesses', id) }))
  const machines = ['machine-a', 'machine-b'].map((id, i) => ({ id, home: path.join(root, id, 'home'), standby_dir: path.join(root, id, 'standby'), port: 4970 + i }))
  home = machines[0]!.home
  fs.mkdirSync(home, { recursive: true })
  fs.writeFileSync(path.join(home, 'config.yaml'), YAML.stringify({ experimental: { switchable_leader: true }, leader_switch: { witnesses, machines } }))
  const idFile = path.join(root, 'machine-a', 'machine-id')
  fs.writeFileSync(idFile, 'machine-a\n')
  env = { ...process.env, WALNUT_MACHINE_ID_FILE: idFile }
})

afterEach(() => {
  for (const c of children.splice(0)) { try { c.kill('SIGKILL') } catch { /* gone */ } }
  fs.rmSync(root, { recursive: true, force: true })
})

/** The old leader's server: a real process (its pid and start mark are what the job checks), and its switch stop. */
class OldLeader implements SwitchSide {
  readonly machine: MachinePlace
  proc: ChildProcess
  lockHeld = true
  standbyStarts = 0
  constructor(private answer: 'accepts' | 'in-stop' | 'no-permit' | 'gone') {
    this.machine = { id: 'machine-a', home, standbyDir: path.join(root, 'machine-a', 'standby'), port: 4970 } as MachinePlace
    this.proc = spawn('sleep', ['60'], { stdio: 'ignore' })
    children.push(this.proc)
    if (answer === 'gone') this.endStop(0)
  }
  /** The stop ends: its final batch's result (the mark is out), then the process exits. */
  endStop(ms: number) {
    const finish = () => {
      writeDurableJson(finalStopResultFile(home), { switchId: SWITCH, ok: true, batch: BATCH, stoppedAt: STOPPED_AT, at: new Date().toISOString() })
      this.proc.kill('SIGKILL')
    }
    if (ms === 0) finish(); else setTimeout(finish, ms)
  }
  runningServer() { return this.lockHeld && this.proc.exitCode === null && this.proc.signalCode === null ? { pid: this.proc.pid!, port: 4970 } : null }
  standbyServer() { return null }
  async stopServer() { return { wasRunning: false } }
  async startServer(_m: ServerMode): Promise<StartResult> { throw new Error('the old leader is never started again in these histories') }
  async startStandby(): Promise<StartResult> { this.standbyStarts++; return { ok: true } }
  async api(method: string, urlPath: string) {
    if (method === 'POST' && urlPath === '/api/leader/switch/final-stop') {
      if (this.answer === 'accepts') { this.lockHeld = false; this.endStop(300); return { status: 202, json: { ok: true } } }
      // Killed in the final batch: its lock is gone, the stop runs on and ends a moment later.
      this.endStop(300)
      return { status: 409, json: { ok: false, why: this.answer === 'in-stop' ? 'this server is in its switch stop already' : 'this server does not hold the write permission' } }
    }
    return { status: 404, json: null }
  }
  async reachWitnesses(): Promise<never> { throw new Error('not used') }
}

/** The job's state as it was written right before the kill point. */
async function stateAt(step: SwitchState['step'], side: OldLeader, more: Partial<SwitchState> = {}): Promise<void> {
  writeMarker(home, { switchId: SWITCH, to: 'machine-b', state: 'switching', handover: 9, at: new Date().toISOString() })
  const st: SwitchState = {
    id: SWITCH, from: 'machine-a', to: 'machine-b', sourceHome: home, targetHome: path.join(root, 'machine-b', 'home'), standbyDir: path.join(root, 'machine-b', 'standby'),
    reverseStandbyDir: path.join(root, 'machine-a', 'standby'), sourceVersion: '1', sourceWasRunning: true, step, log: [], startedAt: new Date().toISOString(),
    handover: 9, commitDeadline: new Date(Date.now() + 60_000).toISOString(), sourceDaemonShape: 'in-process',
    ...(step !== 'stop-source' || side.lockHeld === false ? { stopServer: { pid: side.proc.pid!, start: await processStartMark(side.proc.pid!) } } : {}),
    ...more,
  }
  writeDurableJson(switchStateFile(home), st)
}

/** The witnesses: the handover until the job waits for the new leader, then the new leader's commit. */
const witnesses = (commitFirst = false) => async (): Promise<WitnessReading> => {
  const step = readSwitchState(home)?.step
  return { standing: commitFirst || step === 'wait-target' || step === 'hand-off' ? COMMIT : HANDOVER, answered: 3 }
}

const run = (side: OldLeader, o: { resume?: boolean; commitFirst?: boolean } = {}) => runSourceJob({
  home, resume: o.resume ?? true, side, env, notes: null, readWitnesses: witnesses(o.commitFirst), setServiceRole: async () => ({ changed: true }),
})

/** What the unkilled switch leaves, and every resumed one must too. */
function expectLikeUnkilled(st: SwitchState, side: OldLeader) {
  expect(st.step).toBe('done')
  expect(st.stoppedAt).toBe(STOPPED_AT)
  expect(st.finalBatch).toBe(BATCH)
  expect(st.commit).toBe(10)
  expect(side.standbyStarts).toBeGreaterThanOrEqual(1)
  expect(readMarker(home)?.state).toBe('handed-over')
}

describe('the source job after its final mark: killed at each step and resumed, it ends as the unkilled one', () => {
  it('unkilled: the stop-source step keeps the stop and starts the old home as the standby', async () => {
    const side = new OldLeader('accepts')
    await stateAt('stop-source', side)
    expectLikeUnkilled(await run(side), side)
  })

  it('killed in the final batch, the server says it is in its stop: it waits for it', async () => {
    const side = new OldLeader('in-stop')
    side.lockHeld = false
    await stateAt('stop-source', side)
    const st = await run(side)
    expectLikeUnkilled(st, side)
    expect(st.log.some((l) => l.step === 'cancel')).toBe(false)
  })

  it('killed in the final batch, the server says it holds no permission (the rehearsal): through the cancel step, the same end', async () => {
    const side = new OldLeader('no-permit')
    side.lockHeld = false
    await stateAt('stop-source', side)
    const st = await run(side)
    expectLikeUnkilled(st, side)
    expect(st.log.find((l) => l.step === 'wait-target')?.note).toMatch(/the final mark is out: the new leader decides \(the old leader stopped after its final batch 14\); its home runs as the standby/)
  })

  it('killed after the stop ended (the server gone, its result written)', async () => {
    const side = new OldLeader('gone')
    side.lockHeld = false
    await stateAt('stop-source', side)
    expectLikeUnkilled(await run(side), side)
  })

  it('killed in wait-target that an older build reached without the stop\'s record', async () => {
    const side = new OldLeader('gone')
    side.lockHeld = false
    await stateAt('wait-target', side)
    expectLikeUnkilled(await run(side), side)
  })

  it('cancelled by hand after the mark, the commit standing first: hand-off keeps the stop too', async () => {
    const side = new OldLeader('gone')
    side.lockHeld = false
    await stateAt('stop-source', side)
    fs.writeFileSync(sourceCancelFile(home), JSON.stringify({ switchId: SWITCH }))
    const st = await run(side, { commitFirst: true })
    expectLikeUnkilled(st, side)
    // Past the final mark the cancel does not count (source-late-cancel.test.ts): no cancel step, the record says so.
    expect(st.log.some((l) => l.step === 'cancel')).toBe(false)
    expect(st.cancelTooLate).toBeTruthy()
  })
})
