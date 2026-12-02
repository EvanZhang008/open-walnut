/**
 * A cancel by hand of the source job (`walnut leader switch --cancel`, the Settings window's Request cancellation),
 * by when it comes (source-job.ts):
 *
 * - before the old leader's switch stop (the job died in the handover, before or after its POST): the old leader's
 *   server still runs and takes back whatever handover it holds, so the cancel finishes as a rollback, cancelled by
 *   hand; with no handover to take back (the job died before its POST) the server leads on and that is the cancel's end.
 * - after the stop ended with its final mark: the new leader may be promoting on that mark, and on another machine its
 *   job never sees this cancel. A rollback here started the old home beside it while its commit stood (the window
 *   rehearsal of 2026-12-02, switch 20261202T112050-e29994: the source job said "rolled back: cancelled by hand",
 *   the new leader committed, the old leader's permit was lost). Too late: the job says so and follows the switch
 *   to its real end by the witnesses' record (forward once the commit stands; a rollback only when the new leader
 *   gave up, or its window and the take-back time ended with no commit), and the record says that end.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import YAML from 'yaml'
import { runSourceJob } from '../../../../src/core/leader/switch/source-job.js'
import { finalStopResultFile, readMarker, writeDurableJson, writeMarker } from '../../../../src/core/leader/switch/records.js'
import { lateCancelWords, readSwitchState, sourceCancelFile, switchStateFile, type SwitchState } from '../../../../src/core/leader/switch/flow.js'
import { sourceStatusOf } from '../../../../src/core/leader/switch/switch-command.js'
import type { ServerMode, StartResult, SwitchSide } from '../../../../src/core/leader/switch/side.js'
import type { MachinePlace } from '../../../../src/core/leader/switch/settings.js'
import type { WitnessReading } from '../../../../src/core/leader/switch/witness-reader.js'
import type { PermitRecord } from '../../../../src/core/leader/permit/types.js'
import { processStartMark } from '../../../../src/core/trial-start/process.js'

const SWITCH = '20261202T112050-e29994'
const STOPPED_AT = '2026-12-02T11:21:30.000Z'
const BATCH = 7
let root = ''
let home = ''
let env: NodeJS.ProcessEnv
const children: ChildProcess[] = []

const rec = (n: number, kind: PermitRecord['kind'], by: string, extra: Partial<PermitRecord> = {}): PermitRecord =>
  ({ kind, holder: by, by, number: n, nonce: `n-${by}`, validMs: 60_000, list: ['w1', 'w2', 'w3'], cfg: 'c', epoch: 0, ...extra }) as PermitRecord
const OWN = rec(8, 'renew', 'machine-a')
const HANDOVER = rec(9, 'handover', 'machine-a', { holder: 'machine-b', from: 'machine-a', to: 'machine-b' })
const COMMIT = rec(10, 'renew', 'machine-b')

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'source-late-cancel-'))
  const witnesses = ['w1', 'w2', 'w3'].map((id) => ({ id, dir: path.join(root, 'witnesses', id) }))
  const machines = ['machine-a', 'machine-b'].map((id, i) => ({ id, home: path.join(root, id, 'home'), standby_dir: path.join(root, id, 'standby'), port: 4990 + i }))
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

const cancelByHand = () => writeDurableJson(sourceCancelFile(home), { switchId: SWITCH, at: new Date().toISOString() })

/**
 * The old leader's server: a real process (its pid and start mark are what the job checks). `in-stop`: its switch
 * stop is under way (its lock gone) and ends with the final mark `stopMs` from now; `leads`: it never stopped,
 * holds the permission and no handover (its /api/leader/cancel answers as runtime.ts cancel() does then).
 */
class OldLeader implements SwitchSide {
  readonly machine: MachinePlace
  proc: ChildProcess
  lockHeld: boolean
  calls: string[] = []
  starts: ServerMode[] = []
  standbyStarts = 0
  constructor(readonly kind: 'in-stop' | 'gone' | 'leads', stopMs = 300) {
    this.machine = { id: 'machine-a', home, standbyDir: path.join(root, 'machine-a', 'standby'), port: 4990 } as MachinePlace
    this.proc = spawn('sleep', ['60'], { stdio: 'ignore' })
    children.push(this.proc)
    this.lockHeld = kind === 'leads'
    if (kind === 'gone') this.endStop()
    // In its stop already (asked before the cancel): it ends by itself, its final mark out.
    if (kind === 'in-stop') setTimeout(() => this.endStop(), stopMs)
  }
  endStop() {
    writeDurableJson(finalStopResultFile(home), { switchId: SWITCH, ok: true, batch: BATCH, stoppedAt: STOPPED_AT, at: new Date().toISOString() })
    this.proc.kill('SIGKILL')
  }
  runningServer() { return this.lockHeld && this.proc.exitCode === null && this.proc.signalCode === null ? { pid: this.proc.pid!, port: 4990 } : null }
  standbyServer() { return null }
  async stopServer() { return { wasRunning: false } }
  /** Started again as the leader (a rollback): a new process that leads. */
  async startServer(m: ServerMode): Promise<StartResult> {
    this.starts.push(m)
    this.proc = spawn('sleep', ['60'], { stdio: 'ignore' })
    children.push(this.proc)
    this.lockHeld = true
    return { ok: true }
  }
  /** The process's end, reaped (a killed process the job reads before its reap still looks alive). */
  exited(): Promise<void> { return this.proc.exitCode !== null || this.proc.signalCode !== null ? Promise.resolve() : new Promise((r) => this.proc.once('exit', () => r())) }
  async startStandby(): Promise<StartResult> { this.standbyStarts++; return { ok: true } }
  async api(method: string, urlPath: string) {
    this.calls.push(`${method} ${urlPath}`)
    if (method === 'POST' && urlPath === '/api/leader/switch/final-stop') {
      return { status: 409, json: { ok: false, why: 'this server is in its switch stop already' } }
    }
    if (method === 'POST' && urlPath === '/api/leader/cancel') return { status: 200, json: { ok: true } }
    if (method === 'GET' && urlPath === '/api/leader/status') return { status: 200, json: { permit: { mayAct: this.runningServer() !== null, state: 'leading' } } }
    return { status: 404, json: null }
  }
  async reachWitnesses(): Promise<never> { throw new Error('not used') }
}

async function stateAt(step: SwitchState['step'], side: OldLeader, more: Partial<SwitchState> = {}): Promise<void> {
  const start = side.kind === 'leads' ? null : await processStartMark(side.proc.pid!)
  if (side.kind === 'gone') await side.exited()
  const st: SwitchState = {
    id: SWITCH, from: 'machine-a', to: 'machine-b', sourceHome: home, targetHome: path.join(root, 'machine-b', 'home'), standbyDir: path.join(root, 'machine-b', 'standby'),
    reverseStandbyDir: path.join(root, 'machine-a', 'standby'), sourceVersion: '1', sourceWasRunning: true, step, log: [], startedAt: new Date().toISOString(),
    handover: 9, commitDeadline: new Date(Date.now() + 60_000).toISOString(), sourceDaemonShape: 'in-process',
    ...(side.kind === 'leads' ? {} : { stopServer: { pid: side.proc.pid!, start } }),
    ...more,
  }
  if (st.handover === undefined) delete st.handover
  writeMarker(home, { switchId: SWITCH, to: 'machine-b', state: 'switching', ...(st.handover ? { handover: st.handover } : {}), at: new Date().toISOString() })
  writeDurableJson(switchStateFile(home), st)
}

const run = (side: OldLeader, read: () => Promise<WitnessReading>) => runSourceJob({
  home, resume: true, side, env, notes: null, readWitnesses: read, setServiceRole: async () => ({ changed: true }),
})

const mentionsCancelledByHand = (st: SwitchState) => st.rollbackWhy === 'cancelled by hand' || st.log.some((l) => /cancelled by hand/.test(l.note ?? ''))

describe('a cancel asked after the old leader\'s final mark is too late: the witnesses\' record decides', () => {
  it('the rehearsal\'s story: cancelled while the stop runs, the new leader commits a moment after the stop: the switch goes forward, never "cancelled by hand"', async () => {
    const side = new OldLeader('in-stop', 800)
    await stateAt('stop-source', side)
    cancelByHand()
    // The handover stands for 1.5 s after the mark (the new leader's promote and trial), then its commit.
    let markSeenAt = 0
    const read = async (): Promise<WitnessReading> => {
      if (!fs.existsSync(finalStopResultFile(home))) return { standing: HANDOVER, answered: 3 }
      markSeenAt ||= Date.now()
      return { standing: Date.now() - markSeenAt < 1_500 ? HANDOVER : COMMIT, answered: 3 }
    }
    const lines: string[] = []
    const st = await runSourceJob({ home, resume: true, side, env, notes: null, readWitnesses: read, setServiceRole: async () => ({ changed: true }), out: (l) => lines.push(l) })
    expect(st.step).toBe('done')
    expect(st.commit).toBe(10)
    expect(side.starts).toEqual([])
    expect(readMarker(home)?.state).toBe('handed-over')
    expect(mentionsCancelledByHand(st)).toBe(false)
    expect(st.rollbackWhy).toBeUndefined()
    expect(st.cancelTooLate).toBeTruthy()
    expect(lines.some((l) => /too late/.test(l))).toBe(true)
    expect(st.log.at(-1)?.note).toMatch(/machine-b leads.*too late/)
    expect(fs.existsSync(sourceCancelFile(home))).toBe(false)
    expect(sourceStatusOf(st).cancelTooLate).toBe(st.cancelTooLate)
  })

  it('cancelled after the stop ended (the job resumed in wait-target): forward too', async () => {
    const side = new OldLeader('gone')
    await stateAt('wait-target', side, { stoppedAt: STOPPED_AT, finalBatch: BATCH })
    cancelByHand()
    let reads = 0
    const st = await run(side, async () => ({ standing: ++reads < 4 ? HANDOVER : COMMIT, answered: 3 }))
    expect(st.step).toBe('done')
    expect(mentionsCancelledByHand(st)).toBe(false)
    expect(st.cancelTooLate).toBeTruthy()
    expect(side.starts).toEqual([])
  })

  it('the new leader never commits and its window and the take-back time ended: a rollback, by that reason, not by the cancel', async () => {
    const side = new OldLeader('gone')
    await stateAt('stop-source', side, { commitDeadline: new Date(Date.now() - 24 * 3_600_000).toISOString() })
    cancelByHand()
    const st = await run(side, async () => ({ standing: HANDOVER, answered: 3 }))
    expect(st.step).toBe('rolled-back')
    expect(st.rollbackWhy).toMatch(/did not commit before its deadline/)
    expect(mentionsCancelledByHand(st)).toBe(false)
    expect(st.cancelTooLate).toBeTruthy()
    expect(side.starts).toEqual(['leader'])
  })

  it('lateCancelWords: what the record and the command say of it, nothing without one', () => {
    expect(lateCancelWords({ from: 'machine-a', to: 'machine-b' })).toBe('')
    expect(lateCancelWords({ from: 'machine-a', to: 'machine-b', cancelTooLate: '2026-12-02T11:21:31.000Z' })).toMatch(/cancel asked at 2026-12-02T11:21:31.000Z came too late: machine-a's final mark was out/)
  })
})

describe('a cancel before the old leader\'s stop still rolls back', () => {
  it('the job died in the handover before its POST (no handover recorded, the server leads with its own record): the cancel finishes, rolled back by hand, nothing started', async () => {
    const side = new OldLeader('leads')
    await stateAt('handover', side, { handover: undefined, commitDeadline: undefined })
    cancelByHand()
    const st = await run(side, async () => ({ standing: OWN, answered: 3 }))
    expect(st.step).toBe('rolled-back')
    expect(st.rollbackWhy).toBe('cancelled by hand')
    expect(st.cancelTooLate).toBeUndefined()
    expect(side.calls).toContain('POST /api/leader/cancel')
    expect(side.starts).toEqual([])
    expect(readMarker(home)).toBeNull()
  })

  it('the server answers that it holds nothing to cancel while it still leads (no handover recorded): a finished cancel, not a stuck one', async () => {
    const side = new OldLeader('leads')
    const api = side.api.bind(side)
    side.api = async (method: string, urlPath: string) => {
      if (method === 'POST' && urlPath === '/api/leader/cancel') { side.calls.push('POST /api/leader/cancel'); return { status: 409, json: { ok: false, why: 'the cancel record did not reach a majority of the witnesses' } } }
      return api(method, urlPath)
    }
    await stateAt('handover', side, { handover: undefined, commitDeadline: undefined })
    cancelByHand()
    const st = await run(side, async () => ({ standing: OWN, answered: 3 }))
    expect(st.step).toBe('rolled-back')
    expect(st.rollbackWhy).toBe('cancelled by hand')
    expect(side.starts).toEqual([])
    expect(readMarker(home)).toBeNull()
  })
})

describe('readSwitchState keeps cancelTooLate', () => {
  it('round-trips', async () => {
    const side = new OldLeader('gone')
    await stateAt('wait-target', side, { cancelTooLate: '2026-12-02T11:21:31.000Z' })
    expect(readSwitchState(home)?.cancelTooLate).toBe('2026-12-02T11:21:31.000Z')
  })
})
