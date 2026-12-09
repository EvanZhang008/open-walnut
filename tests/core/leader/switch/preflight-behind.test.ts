/**
 * The source job's preflight and a witness behind the old leader (source-job.ts preflight, waitForWitnessesBehind):
 * it waits for that witness before it asks the old leader to begin, writes how the wait ended into the switch state,
 * refuses a marked home before any wait, and refuses when the old leader stopped leading meanwhile. The old leader's
 * server is a fake that answers the routes the preflight asks; past the preflight it refuses the handover, and the job
 * takes its switch back (a refused preflight writes no switch state at all).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import YAML from 'yaml'
import { PREFLIGHT_READ_WAIT_MS, runSourceJob } from '../../../../src/core/leader/switch/source-job.js'
import { READ_WAIT_MS } from '../../../../src/core/leader/switch/permit-ops.js'
import { readSwitchState } from '../../../../src/core/leader/switch/flow.js'
import { writeMarker } from '../../../../src/core/leader/switch/records.js'
import type { ServerMode, StartResult, SwitchSide } from '../../../../src/core/leader/switch/side.js'
import type { MachinePlace } from '../../../../src/core/leader/switch/settings.js'
import type { WitnessReading } from '../../../../src/core/leader/switch/witness-reader.js'
import type { PermitRecord } from '../../../../src/core/leader/permit/types.js'

let root = ''
let home = ''
let env: NodeJS.ProcessEnv

const LEASE = { kind: 'renew', holder: 'machine-a', by: 'machine-a', number: 7, nonce: 'n-a', validMs: 3_000, list: ['w1', 'w2', 'w3'], cfg: 'c', epoch: 0 } as PermitRecord

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'preflight-behind-'))
  const witnesses = ['w1', 'w2', 'w3'].map((id) => ({ id, dir: path.join(root, 'witnesses', id) }))
  const machines = ['machine-a', 'machine-b'].map((id, i) => ({ id, home: path.join(root, id, 'home'), standby_dir: path.join(root, id, 'standby'), port: 4990 + i }))
  home = machines[0]!.home
  fs.mkdirSync(home, { recursive: true })
  fs.writeFileSync(path.join(home, 'config.yaml'), YAML.stringify({ experimental: { switchable_leader: true }, leader_switch: { witnesses, machines } }))
  const idFile = path.join(root, 'machine-a', 'machine-id')
  fs.writeFileSync(idFile, 'machine-a\n')
  // Short records: the wait's bound (a whole hold, a renewal and a margin) stays a few seconds.
  env = { ...process.env, WALNUT_MACHINE_ID_FILE: idFile, WALNUT_LEADER_PERMIT_VALID_MS: '3000' }
})

afterEach(() => { fs.rmSync(root, { recursive: true, force: true }) })

/** The old leader's server: it leads, passes the preflight's routes, and refuses the handover (the test ends there). */
class OldLeader implements SwitchSide {
  readonly machine: MachinePlace
  asked: Array<{ route: string; at: number }> = []
  /** The switch state the job had written when it asked for the handover. */
  atHandover: unknown = null
  constructor() { this.machine = { id: 'machine-a', home, standbyDir: path.join(root, 'machine-a', 'standby'), port: 4990 } as MachinePlace }
  runningServer() { return { pid: process.pid, port: 4990 } }
  standbyServer() { return null }
  async stopServer() { return { wasRunning: false } }
  async startServer(_m: ServerMode): Promise<StartResult> { throw new Error('not used') }
  async startStandby(): Promise<StartResult> { throw new Error('not used') }
  async api(method: string, urlPath: string) {
    this.asked.push({ route: `${method} ${urlPath}`, at: Date.now() })
    if (method === 'GET' && urlPath === '/api/leader/status') return { status: 200, json: { version: '1', permit: { mayAct: true, state: 'leading' }, homeOnHosts: { home, formerHomes: [] }, daemonShape: 'program' } }
    if (method === 'POST' && urlPath === '/api/leader/switch/begin') return { status: 200, json: { ok: true } }
    if (method === 'POST' && urlPath === '/api/leader/switch/check') {
      const reach = ['w1', 'w2', 'w3'].map((witness) => ({ witness, answered: true, held: LEASE }))
      return { status: 200, json: { report: { ok: true, problems: [], reach, version: '1' } } }
    }
    if (method === 'POST' && urlPath === '/api/leader/switch/catch-up') return { status: 200, json: { ok: true } }
    if (method === 'POST' && urlPath === '/api/leader/handover') { this.atHandover = readSwitchState(home); return { status: 409, json: { ok: false, why: 'the test ends here' } } }
    if (method === 'POST' && urlPath === '/api/leader/cancel') return { status: 200, json: { ok: true } }
    return { status: 404, json: null }
  }
  async reachWitnesses(): Promise<never> { throw new Error('not used') }
}

/** Readings in turn (the last one repeats), each with the time it was read and the wait it was asked with. */
function readings(list: WitnessReading[]) {
  const at: number[] = []
  const waits: Array<number | undefined> = []
  return { at, waits, read: async (waitMs?: number): Promise<WitnessReading> => { at.push(Date.now()); waits.push(waitMs); return list[Math.min(at.length - 1, list.length - 1)]! } }
}
// A server that says which witnesses answered: all three, unless a reading says otherwise.
const reading = (o: Partial<WitnessReading>): WitnessReading => ({ standing: LEASE, answered: 3, leading: true, heard: ['w1', 'w2', 'w3'], ...o })

async function run(side: OldLeader, read: (waitMs?: number) => Promise<WitnessReading>): Promise<{ lines: string[]; error: string }> {
  const lines: string[] = []
  const error = await runSourceJob({ home, to: 'machine-b', side, env, out: (l) => lines.push(l), notes: null, readWitnesses: read, setServiceRole: async () => ({ changed: true }) })
    .then(() => '', (err: Error) => err.message)
  return { lines, error }
}

describe('the preflight and a witness behind the old leader', () => {
  it('waits for it before the begin, says how the wait ended, and writes that into the switch state', async () => {
    const side = new OldLeader()
    const r = readings([reading({ behind: ['w2'] }), reading({ behind: ['w2'] }), reading({ behind: [] })])
    const { lines, error } = await run(side, r.read)
    const all = `${lines.join('\n')}\n${error}`
    expect(all).toMatch(/waiting for w2 to take machine-a's records/)
    expect(all).toMatch(/w2 took machine-a's records after \d+ s/)
    // The begin came only after the read that found w2 caught up.
    const begin = side.asked.find((a) => a.route === 'POST /api/leader/switch/begin')
    expect(begin, JSON.stringify(side.asked)).toBeDefined()
    expect(begin!.at).toBeGreaterThanOrEqual(r.at[2]!)
    // Saved with the preflight's pass, so --status and the job's log on resume say it.
    expect(side.atHandover, JSON.stringify(side.asked.map((a) => a.route))).toMatchObject({ witnessesBehind: { outcome: 'caught-up', first: ['w2'], witnesses: [] } })
  }, 30_000)

  it('reads the witnesses with a wait that asks each one again on its next way', async () => {
    // One ask would miss a witness the old leader reaches only on its next way (its door just down, its link up), and
    // refuse the switch for a reach the old leader has: witness-reader.test.ts proves the longer read hears it.
    const side = new OldLeader()
    const r = readings([reading({})])
    await run(side, r.read)
    // At least three asks (at 0, READ_WAIT_MS and twice that), each on a witness's next way.
    expect(PREFLIGHT_READ_WAIT_MS).toBeGreaterThan(2 * READ_WAIT_MS)
    expect(r.waits[0]).toBe(PREFLIGHT_READ_WAIT_MS)
  }, 30_000)

  it('refuses a home that carries a marker at once, before any wait', async () => {
    writeMarker(home, { switchId: '20261130T000000-aaaaaa', to: 'machine-b', state: 'switching', handover: 9, at: new Date().toISOString() })
    const side = new OldLeader()
    // Every reading says w2 is behind: a wait would never end; the refusal came on the one read.
    const r = readings([reading({ behind: ['w2'] })])
    const { lines, error } = await run(side, r.read)
    const all = `${lines.join('\n')}\n${error}`
    expect(all).toMatch(/this home carries a leader-switch marker already/)
    expect(all).not.toMatch(/waiting for w2/)
    expect(r.at).toHaveLength(1)
    expect(side.asked.some((a) => a.route === 'POST /api/leader/switch/begin')).toBe(false)
  }, 30_000)

  it('refuses when the old leader stopped leading while it waited, and never says the witness caught up', async () => {
    const side = new OldLeader()
    const r = readings([reading({ behind: ['w2'] }), { standing: LEASE, answered: 3, leading: false }])
    const { lines, error } = await run(side, r.read)
    const all = `${lines.join('\n')}\n${error}`
    expect(all).toMatch(/machine-a no longer leads after \d+ s of waiting for w2/)
    expect(all).toMatch(/the old leader stopped leading while the preflight waited for w2 to take its records/)
    expect(all).not.toMatch(/took machine-a's records/)
    expect(side.asked.some((a) => a.route === 'POST /api/leader/switch/begin')).toBe(false)
  }, 30_000)
})
