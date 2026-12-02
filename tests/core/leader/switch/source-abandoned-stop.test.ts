/**
 * The old leader's source job when its server took the switch stop (202) and then gave it up: a session in the data
 * home that did not stop, a copy link it could not hold, a stop this process could not start
 * (web/routes/leader-switch.ts, final-stop.ts abandonSwitchStop). The server leads on, so the job must hear it at
 * once and roll back with the server's reason, not wait out the commit window for a process that never ends and say
 * only that it "did not end its switch stop".
 *
 * Found by the borrow-browser e2e (2026-11-30): B's daemon refused B's stop of its Main as "started by another
 * Walnut" (the rehearsal's machines shared one spawn journal), the server gave its stop up, and the job waited
 * 361 s, the reason only in the server's log.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import YAML from 'yaml'
import { runSourceJob } from '../../../../src/core/leader/switch/source-job.js'
import { abandonSwitchStop, beginSwitchStop, forgetHandedOver, noteHandedOver } from '../../../../src/core/leader/switch/final-stop.js'
import { finalStopResultFile, readMarker, writeDurableJson, writeMarker } from '../../../../src/core/leader/switch/records.js'
import { readSwitchState, switchStateFile, type SwitchState } from '../../../../src/core/leader/switch/flow.js'
import type { ServerMode, StartResult, SwitchSide } from '../../../../src/core/leader/switch/side.js'
import type { MachinePlace } from '../../../../src/core/leader/switch/settings.js'
import type { SwitchPeer } from '../../../../src/core/leader/switch/peer.js'
import type { WitnessReading } from '../../../../src/core/leader/switch/witness-reader.js'
import type { PermitRecord } from '../../../../src/core/leader/permit/types.js'

const SWITCH = '20261130T013632-41629d'
const WHY = 'a session in the data home did not stop for the switch, so the old home could still change after the final batch: Main (c5abdcc7): Not stopped: the host\'s daemon records this session as started by another Walnut'
let root = ''
let home = ''
let env: NodeJS.ProcessEnv
const children: ChildProcess[] = []

const rec = (n: number, kind: PermitRecord['kind'], by: string, extra: Partial<PermitRecord> = {}): PermitRecord =>
  ({ kind, holder: by, by, number: n, nonce: `n-${by}`, validMs: 60_000, list: ['w1', 'w2', 'w3'], cfg: 'c', epoch: 0, ...extra }) as PermitRecord
const HANDOVER = rec(9, 'handover', 'machine-a', { holder: 'machine-b', from: 'machine-a', to: 'machine-b' })
const COMMIT = rec(10, 'renew', 'machine-b')

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'source-abandoned-'))
  const witnesses = ['w1', 'w2', 'w3'].map((id) => ({ id, dir: path.join(root, 'witnesses', id) }))
  const machines = ['machine-a', 'machine-b'].map((id, i) => ({ id, home: path.join(root, id, 'home'), standby_dir: path.join(root, id, 'standby'), port: 4980 + i }))
  home = machines[0]!.home
  fs.mkdirSync(home, { recursive: true })
  fs.writeFileSync(path.join(home, 'config.yaml'), YAML.stringify({ experimental: { switchable_leader: true }, leader_switch: { witnesses, machines } }))
  const idFile = path.join(root, 'machine-a', 'machine-id')
  fs.writeFileSync(idFile, 'machine-a\n')
  env = { ...process.env, WALNUT_MACHINE_ID_FILE: idFile }
})

afterEach(() => {
  forgetHandedOver()
  for (const c of children.splice(0)) { try { c.kill('SIGKILL') } catch { /* gone */ } }
  fs.rmSync(root, { recursive: true, force: true })
})

/**
 * The old leader's server: a real process (its pid is what the job waits on). Its switch stop runs the real
 * final-stop.ts state in this process: `gives-up` takes it, answers 202 and gives it up a moment later with WHY, as
 * the route does after its 202; `stops` ends it with its final batch and exits.
 */
class OldLeader implements SwitchSide {
  readonly machine: MachinePlace
  proc: ChildProcess
  leads = false
  asked: string[] = []
  constructor(private answer: 'gives-up' | 'stops') {
    this.machine = { id: 'machine-a', home, standbyDir: path.join(root, 'machine-a', 'standby'), port: 4980 } as MachinePlace
    this.proc = spawn('sleep', ['120'], { stdio: 'ignore' })
    children.push(this.proc)
    noteHandedOver({ switchId: SWITCH, to: 'machine-b', peer: { close: () => {} } as unknown as SwitchPeer, commitDeadline: Date.now() + 300_000, stopWaitMs: 180_000, onStopWaitOver: () => {} })
  }
  runningServer() { return this.proc.exitCode === null && this.proc.signalCode === null ? { pid: this.proc.pid!, port: 4980 } : null }
  standbyServer() { return null }
  async stopServer() { return { wasRunning: false } }
  async startServer(_m: ServerMode): Promise<StartResult> { throw new Error('the old leader runs the whole time') }
  async startStandby(): Promise<StartResult> { return { ok: true } }
  async api(method: string, urlPath: string) {
    this.asked.push(`${method} ${urlPath}`)
    if (method === 'POST' && urlPath === '/api/leader/switch/final-stop') {
      const begun = beginSwitchStop(SWITCH, home)
      if (!begun.ok) return { status: 409, json: { ok: false, why: begun.why } }
      if (this.answer === 'gives-up') setTimeout(() => abandonSwitchStop(begun.sw, { home, why: WHY }), 300)
      else setTimeout(() => { writeDurableJson(finalStopResultFile(home), { switchId: SWITCH, ok: true, batch: 14, stoppedAt: new Date().toISOString(), at: new Date().toISOString() }); this.proc.kill('SIGKILL') }, 300)
      return { status: 202, json: { ok: true } }
    }
    // The cancel the job sends next: this server takes its handover back and leads again.
    if (method === 'POST' && urlPath === '/api/leader/cancel') { this.leads = true; forgetHandedOver(); return { status: 200, json: { ok: true } } }
    if (method === 'GET' && urlPath === '/api/leader/status') return { status: 200, json: { permit: { mayAct: this.leads } } }
    return { status: 404, json: null }
  }
  async reachWitnesses(): Promise<never> { throw new Error('not used') }
}

async function atStopSource(): Promise<void> {
  writeMarker(home, { switchId: SWITCH, to: 'machine-b', state: 'switching', handover: 9, at: new Date().toISOString() })
  const st: SwitchState = {
    id: SWITCH, from: 'machine-a', to: 'machine-b', sourceHome: home, targetHome: path.join(root, 'machine-b', 'home'), standbyDir: path.join(root, 'machine-b', 'standby'),
    reverseStandbyDir: path.join(root, 'machine-a', 'standby'), sourceVersion: '1', sourceWasRunning: true, step: 'stop-source', log: [], startedAt: new Date().toISOString(),
    handover: 9, commitDeadline: new Date(Date.now() + 300_000).toISOString(), sourceDaemonShape: 'in-process',
  }
  writeDurableJson(switchStateFile(home), st)
}

const witnesses = async (): Promise<WitnessReading> => {
  const step = readSwitchState(home)?.step
  return { standing: step === 'wait-target' || step === 'hand-off' ? COMMIT : HANDOVER, answered: 3 }
}
const run = (side: OldLeader) => runSourceJob({ home, resume: true, side, env, notes: null, readWitnesses: witnesses, setServiceRole: async () => ({ changed: true }) })

describe('a switch stop the old leader took and then gave up', () => {
  it('the job rolls back at once with the server\'s reason, never waiting out the commit window', async () => {
    const side = new OldLeader('gives-up')
    await atStopSource()
    // The commit window is five minutes, longer than this test may run: waiting it out would never return.
    const st = await run(side)
    expect(st.step).toBe('rolled-back')
    expect(st.rollbackWhy).toBe(`the old leader's server gave up its switch stop and leads on: ${WHY}`)
    // Taken back by the server that still runs; the marker is gone, so the home leads on.
    expect(side.asked).toContain('POST /api/leader/cancel')
    expect(readMarker(home)).toBeNull()
  }, 30_000)

  it('a stop an earlier ask gave up is asked again, and the stop that follows ends the switch as usual', async () => {
    const side = new OldLeader('stops')
    await atStopSource()
    // An earlier ask of this switch was given up (a resume of the job after it): asked again, the new stop clears it.
    writeDurableJson(finalStopResultFile(home), { switchId: SWITCH, ok: false, abandoned: true, why: 'no link within 10 s', at: new Date(Date.now() - 60_000).toISOString() })
    const st = await run(side)
    expect(side.asked.filter((a) => a === 'POST /api/leader/switch/final-stop')).toHaveLength(1)
    expect(st.step).toBe('done')
    expect(st.finalBatch).toBe(14)
  }, 30_000)
})
