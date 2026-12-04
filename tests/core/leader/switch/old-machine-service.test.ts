/**
 * The switch's preflight refuses a switch that would leave this machine with no Walnut running there under the
 * new leader (old-machine-service.ts, through handover-host-steps.ts beforeHandoverRefusal): the row the new leader
 * will hold for this machine (this config as the switch copies it) turns its server off, so the new leader would stop
 * the host service the handover leaves here seconds after the commit (host-server/manager.ts offNow), its relay socket
 * with it. The row is the person's: the switch leaves it, says so in one sentence, and changes nothing.
 * The begin route's answer (409, its code) is tested in handover-route.test.ts.
 *
 * 2026-11-30: a rehearsal's world held A's row with `server: { enabled: false }`, and every A -> B switch left A with
 * no host service 11 s after its commit (no relay switch could start from A again).
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import YAML from 'yaml'
import { createMockConstants } from '../../../helpers/mock-constants.js'

vi.mock('../../../../src/constants.js', () => createMockConstants('walnut-old-machine-service'))
// This machine's host-network id (old-machine-reach.ts ownNetEndpoint reads it): off unless a test turns it on.
const net = vi.hoisted(() => ({ state: { enabled: false, macId: null as string | null } }))
vi.mock('../../../../src/core/net/net-mac.js', () => ({ netState: () => net.state }))

import { CONFIG_FILE } from '../../../../src/constants.js'
import { oldMachineServiceLine } from '../../../../src/core/leader/switch/old-machine-service.js'
import { beforeHandoverRefusal, setHandoverHostSteps, type HandoverHostSteps, type HostStepsContext } from '../../../../src/core/leader/switch/handover-host-steps.js'
import { runSourceJob } from '../../../../src/core/leader/switch/source-job.js'
import { switchStateFile } from '../../../../src/core/leader/switch/flow.js'
import { readMarker } from '../../../../src/core/leader/switch/records.js'
import type { SwitchSide } from '../../../../src/core/leader/switch/side.js'

// In the words of Settings > Remote Hosts (its switch is "Run Walnut on <label>"): never "Walnut service" (the daemon's
// own row there) nor a config path (review of 2026-12-01; the log keeps the path).
const ROW_OFF = 'machine-a would be left with no Walnut running there for machine-b: in Settings > Remote Hosts Run Walnut on machine-a is off, '
  + 'and machine-b would stop the Walnut this switch leaves running on machine-a seconds after the commit. '
  + 'So machine-a could not switch back from there or reach its sessions, and the switch leaves that setting as it is: '
  + 'turn on Run Walnut on machine-a in Settings > Remote Hosts before you switch'

const machine = (id: string, home: string) => ({ id, home, standbyDir: `${home}-standby`, port: 1, doors: ['wss://x.example/host-door'], hostKey: id })
const ctx = (over: Partial<HostStepsContext> = {}): HostStepsContext => ({
  home: '/a/home', walnutId: 'w1', machineId: 'machine-a', self: machine('machine-a', '/a/home'), target: machine('machine-b', '/b/home'),
  commitWindowMs: 300_000, log: () => {}, ...over,
})

/** The host steps as a leader's permit sets them, every step a stand-in that records its call. */
function steps(asked: string[], daemon: string | null = null): HandoverHostSteps {
  const ok = async () => ({ ok: true as const })
  return {
    prepareOldMachineAsHost: ok, pushNewLeaderDoors: ok, configureOldMachineHostService: ok, retellNetMembers: ok, dropOwnDaemonDuties: ok, undoHandoverHostSteps: ok,
    announceSwitchStop: async () => null,
    oldMachineDaemonRefusal: async () => { asked.push('daemon'); return daemon },
  }
}

function writeConfig(cfg: Record<string, unknown>): void {
  fs.mkdirSync(path.dirname(CONFIG_FILE), { recursive: true })
  fs.writeFileSync(CONFIG_FILE, YAML.stringify(cfg))
}

afterEach(() => {
  setHandoverHostSteps(null)
  net.state = { enabled: false, macId: null }
})

describe('oldMachineServiceLine', () => {
  const row = { key: 'machine-a', label: 'machine-a', row: { hostname: 'a.example', server: { enabled: false } }, serverOn: false }
  const base = { machine: 'machine-a', to: 'machine-b', rows: [row] }
  it('names the machine, what would break and the fix, in the words of the screen, for each way a row is off', () => {
    expect(oldMachineServiceLine(base)).toBe(ROW_OFF)
    const label = { ...row, label: 'Laptop A' }
    expect(oldMachineServiceLine({ ...base, rows: [label] })).toContain('Run Walnut on Laptop A is off')
    expect(oldMachineServiceLine({ ...base, rows: [{ ...label, row: { hostname: 'a.example', enabled: false } }] }))
      .toMatch(/: in Settings > Remote Hosts the host Laptop A is turned off, .*: press Turn on for Laptop A in Settings > Remote Hosts before you switch$/)
    expect(oldMachineServiceLine({ ...base, rows: [{ ...label, row: { hostname: 'a.example', discovered: true } }] }))
      .toMatch(/: in Settings > Remote Hosts Walnut found Laptop A in ~\/\.ssh\/config and does not connect to it yet, .*: press Connect now for Laptop A in Settings > Remote Hosts before you switch$/)
    for (const words of [base, { ...base, rows: [{ ...label, row: { enabled: false } }] }].map(oldMachineServiceLine)) {
      expect(words).not.toMatch(/Walnut service|server\.enabled|hosts\./)
    }
  })
  it('nothing to say: no row (the switch writes one, on by default), or rows the new leader reads as on', () => {
    expect(oldMachineServiceLine({ ...base, rows: [] })).toBeNull()
    expect(oldMachineServiceLine({ ...base, rows: [{ ...row, serverOn: true }] })).toBeNull()
  })
})

describe('the preflight reads the row the new leader will hold for this machine', () => {
  it('its server switch off: refused with its own code, before this machine\'s daemon is asked anything', async () => {
    writeConfig({ hosts: { 'machine-a': { hostname: 'a.example', server: { enabled: false } }, 'machine-b': { hostname: 'b.example' } } })
    const asked: string[] = []
    setHandoverHostSteps(steps(asked))
    expect(await beforeHandoverRefusal(ctx())).toEqual({ why: ROW_OFF, code: 'old_machine_service_off' })
    expect(asked).toEqual([])
  })

  it('on, absent, or an older config whose row has no server field: no refusal, and the daemon is asked as before', async () => {
    for (const hosts of [
      { 'machine-a': { hostname: 'a.example', server: { enabled: true } } },
      { 'machine-b': { hostname: 'b.example' } },
      { 'machine-a': { hostname: 'a.example', label: 'A' } },
      { 'machine-a': { hostname: 'a.example', server: { copies: { inbox: false } } } },
    ]) {
      writeConfig({ hosts })
      const asked: string[] = []
      setHandoverHostSteps(steps(asked))
      expect(await beforeHandoverRefusal(ctx()), JSON.stringify(hosts)).toBeNull()
      expect(asked, JSON.stringify(hosts)).toEqual(['daemon'])
    }
    // The daemon's own refusal keeps its code.
    setHandoverHostSteps(steps([], 'this machine\'s daemon is older (test)'))
    expect(await beforeHandoverRefusal(ctx())).toEqual({ why: 'this machine\'s daemon is older (test)', code: 'host_daemon_update' })
  })

  it('on the host network: the network row for this machine, under any name, is the one read (machine-facts.ts)', async () => {
    net.state = { enabled: true, macId: 'NET-A' }
    writeConfig({ hosts: { 'machine-a': { hostname: 'a.example' }, 'a-net': { hostname: 'a-net.walnut-net.invalid', transport: 'net', endpoint: 'net-a', server: { enabled: false } } } })
    setHandoverHostSteps(steps([]))
    expect((await beforeHandoverRefusal(ctx()))?.why).toMatch(/^machine-a would be left .*: in Settings > Remote Hosts Run Walnut on a-net is off, /)
    // Off the network, the row under its host key is the one, and it is on by default.
    net.state = { enabled: false, macId: null }
    expect(await beforeHandoverRefusal(ctx())).toBeNull()
  })

  it('no host step runs for this handover (none set, no host key here): nothing to refuse', async () => {
    writeConfig({ hosts: { 'machine-a': { hostname: 'a.example', server: { enabled: false } } } })
    expect(await beforeHandoverRefusal(ctx())).toBeNull()
    setHandoverHostSteps(steps([]))
    expect(await beforeHandoverRefusal(ctx({ self: { ...machine('machine-a', '/a/home'), hostKey: undefined } }))).toBeNull()
  })

  it('a new leader with no doors (a Mac) leaves the same service here, so the same two questions are asked: the row, then the daemon', async () => {
    const noDoors = { ...machine('machine-b', '/b/home'), doors: [] as string[] }
    writeConfig({ hosts: { 'machine-a': { hostname: 'a.example', server: { enabled: false } } } })
    const asked: string[] = []
    setHandoverHostSteps(steps(asked))
    expect(await beforeHandoverRefusal(ctx({ target: noDoors }))).toEqual({ why: ROW_OFF, code: 'old_machine_service_off' })
    writeConfig({ hosts: { 'machine-a': { hostname: 'a.example' } } })
    setHandoverHostSteps(steps(asked, 'this machine\'s daemon is older (test)'))
    expect(await beforeHandoverRefusal(ctx({ target: noDoors }))).toEqual({ why: 'this machine\'s daemon is older (test)', code: 'host_daemon_update' })
    expect(asked).toEqual(['daemon'])
  })

  it('the switch command hears it through the old leader\'s begin and changes nothing', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'old-machine-service-'))
    try {
      const home = path.join(dir, 'a-home')
      fs.mkdirSync(home, { recursive: true })
      const switchCfg = {
        experimental: { switchable_leader: true },
        hosts: { 'machine-a': { hostname: 'a.example', server: { enabled: false } } },
        leader_switch: {
          witnesses: [{ id: 'w1', machine: 'machine-a' }, { id: 'w2', machine: 'machine-b' }, { id: 'w3', url: 'https://k.example/leader-witness', key: 'ab'.repeat(32) }],
          machines: [
            { id: 'machine-a', home, standby_dir: path.join(dir, 'a-standby'), port: 4991, doors: ['wss://a.example/host-door'], host_key: 'machine-a' },
            { id: 'machine-b', home: path.join(dir, 'b-home'), standby_dir: path.join(dir, 'b-standby'), port: 4992, doors: ['wss://b.example/host-door'], host_key: 'machine-b' },
          ],
        },
      }
      fs.writeFileSync(path.join(home, 'config.yaml'), YAML.stringify(switchCfg))
      // The running server's config (the begin route reads it): the same file a real leader reads.
      writeConfig(switchCfg)
      const asked: string[] = []
      setHandoverHostSteps(steps(asked))
      const calls: string[] = []
      const side = {
        machine: { ...machine('machine-a', home), standbyDir: path.join(dir, 'a-standby') },
        runningServer: () => ({ pid: process.pid, port: 4991 }),
        standbyServer: () => null,
        async api(method: string, url: string, body?: { switchId?: string }) {
          calls.push(`${method} ${url}`)
          if (method === 'GET' && url === '/api/leader/status') return { status: 200, json: { version: '1', permit: { mayAct: true, state: 'leading' }, homeOnHosts: { home, formerHomes: [] }, daemonShape: 'program' } }
          // The begin route's own step (web/routes/leader-switch.ts): the host steps' look ahead, as the route answers it.
          if (method === 'POST' && url === '/api/leader/switch/begin') {
            const r = await beforeHandoverRefusal(ctx({ home, self: machine('machine-a', home), switchId: body?.switchId }))
            return r ? { status: 409, json: { ok: false, why: r.why, code: r.code, machine: 'machine-a' } } : { status: 200, json: { ok: true } }
          }
          return { status: 404, json: null }
        },
      } as unknown as SwitchSide
      const held = { kind: 'renew', holder: 'machine-a', by: 'machine-a', number: 10, nonce: 'n', validMs: 60_000, list: ['w1', 'w2', 'w3'], cfg: 'c', epoch: 0 }
      await expect(runSourceJob({ home, to: 'machine-b', side, notes: null, readWitnesses: async () => ({ standing: held, answered: 3 }) as never, setServiceRole: async () => ({ changed: false }) as never }))
        .rejects.toThrow(`the old leader refused the switch: ${ROW_OFF}`)
      expect(calls).toEqual(['GET /api/leader/status', 'POST /api/leader/switch/begin'])
      expect(asked).toEqual([])
      expect(fs.existsSync(switchStateFile(home))).toBe(false)
      expect(readMarker(home)).toBeNull()
      // The row as the person set it.
      expect(YAML.parse(fs.readFileSync(CONFIG_FILE, 'utf8')).hosts['machine-a']).toEqual({ hostname: 'a.example', server: { enabled: false } })
    } finally { fs.rmSync(dir, { recursive: true, force: true }) }
  })
})

/**
 * The host service a switch leaves on this machine keeps this machine's witness door: after the switch the old
 * leader's console takes this server's port from the standby (leader-switch-console.md), and with it the witness door
 * that port served. 2026-11-30: the remote rehearsal's w-a, whose door is A's server port, held B's record of the
 * commit (#9) while the others held #26 once the console stood on A: its service had no witness-door.
 */
describe('the old machine\'s witness door in the host service the switch leaves there', () => {
  const saved = { caps: process.env.WALNUT_CAPABILITIES, id: process.env.WALNUT_MACHINE_ID_FILE }
  afterEach(() => {
    for (const [k, v] of [['WALNUT_CAPABILITIES', saved.caps], ['WALNUT_MACHINE_ID_FILE', saved.id]] as const) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
  })

  it('this server with the witness door: its service opens it too, over the same witness root; without it, the env as it is', async () => {
    const { withMachineWitnessDoor } = await import('../../../../src/core/host-server/replica-run.js')
    const env = { WALNUT_CAPABILITIES: 'host-local-calls', WALNUT_ROLE: 'replica' }
    expect(withMachineWitnessDoor(env, { door: false, idFile: '/m/machine-id' })).toBe(env)
    expect(withMachineWitnessDoor(env, { door: true, idFile: '/m/machine-id' })).toEqual({ WALNUT_CAPABILITIES: 'host-local-calls,witness-door', WALNUT_ROLE: 'replica', WALNUT_MACHINE_ID_FILE: '/m/machine-id' })
    expect(withMachineWitnessDoor({}, { door: true })).toEqual({ WALNUT_CAPABILITIES: 'witness-door' })
  })

  it('the spec the switch sends this machine\'s daemon carries it in the replica\'s env, not in the plain host server\'s', async () => {
    const { oldMachineHostServiceSpec } = await import('../../../../src/core/leader/switch/host-follow.js')
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'old-machine-witness-'))
    try {
      const dirs = { dataDir: path.join(dir, 'data'), logFile: path.join(dir, 'server.log'), runDir: path.join(dir, 'run') }
      const input = { home: path.join(dir, 'home'), walnutId: 'feedbeef'.repeat(4), hostKey: 'machine-a', port: 41_002, dirs, program: { command: '/bin/true', prefix: [] } }
      process.env.WALNUT_CAPABILITIES = 'witness-door'
      process.env.WALNUT_MACHINE_ID_FILE = path.join(dir, 'machine-id')
      const on = await oldMachineHostServiceSpec(input) as { env: Record<string, string>; fallback: { env: Record<string, string> } }
      expect(on.env).toMatchObject({ WALNUT_CAPABILITIES: 'witness-door', WALNUT_MACHINE_ID_FILE: path.join(dir, 'machine-id'), WALNUT_ROLE: 'replica' })
      expect(on.fallback.env.WALNUT_CAPABILITIES).toBeUndefined()
      delete process.env.WALNUT_CAPABILITIES
      const off = await oldMachineHostServiceSpec(input) as { env: Record<string, string> }
      expect(off.env.WALNUT_CAPABILITIES).toBeUndefined()
    } finally { fs.rmSync(dir, { recursive: true, force: true }) }
  })
})
