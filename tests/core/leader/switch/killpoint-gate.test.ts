/**
 * The leader switch's test knobs (where a job dies, the ledger control, a pause in the final batch) take effect only
 * with WALNUT_LEADER_SWITCH_TEST_KNOBS=1 in the job's env (flow.ts gatedKnob). A real machine whose env carries a knob
 * by accident (a job started from a rehearsal's shell) must run its switch on: one warning line in the job's log, no
 * SIGKILL.
 *
 *   1. gatedKnob itself: open gate gives the value, closed gives nothing and one line naming the knob.
 *   2. the source job's env knob (WALNUT_LEADER_SWITCH_KILL_AT), over a real job on its stop-source step: with the
 *      gate it kills itself at the named point (single name and comma list), without it it ends the switch.
 *   3. the target job's ticket knob (test.killAt), over a real job on its wait-mark step: the same two ways.
 *
 * process.kill is replaced for the job's own pid only (a real SIGKILL would end the test run).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import YAML from 'yaml'
import { log } from '../../../../src/logging/index.js'
import { runSourceJob } from '../../../../src/core/leader/switch/source-job.js'
import { runTargetJob } from '../../../../src/core/leader/switch/target-job.js'
import { finalStopResultFile, readMarker, writeDurableJson, writeMarker } from '../../../../src/core/leader/switch/records.js'
import { SWITCH_JOB_KNOB_VARS, TEST_KNOBS_ENV, gatedKnob, gatedVersion, killPoint, resetGatedVersionWarnings, readSwitchState, switchStateFile, type SwitchState, type TargetState } from '../../../../src/core/leader/switch/flow.js'
import { ticketName, writeSwitchFile, type SwitchTicket } from '../../../../src/core/leader/switch/ticket.js'
import type { ServerMode, StartResult, SwitchSide } from '../../../../src/core/leader/switch/side.js'
import type { MachinePlace } from '../../../../src/core/leader/switch/settings.js'
import type { WitnessReading } from '../../../../src/core/leader/switch/witness-reader.js'
import type { WitnessReachReport } from '../../../../src/core/leader/switch/witness-reach.js'
import type { PermitRecord } from '../../../../src/core/leader/permit/types.js'
import { processStartMark } from '../../../../src/core/trial-start/process.js'

const SWITCH = '20261203T101010-b1c2d3'
const STOPPED_AT = '2026-12-03T10:10:15.000Z'
let root = ''
let home = ''
let env: NodeJS.ProcessEnv
const children: ChildProcess[] = []
let kills: string[] = []

const rec = (n: number, kind: PermitRecord['kind'], by: string, extra: Partial<PermitRecord> = {}): PermitRecord =>
  ({ kind, holder: by, by, number: n, nonce: `n-${by}`, validMs: 60_000, list: ['w1', 'w2', 'w3'], cfg: 'c', epoch: 0, ...extra }) as PermitRecord
const HANDOVER = rec(9, 'handover', 'machine-a', { holder: 'machine-b', from: 'machine-a', to: 'machine-b' })
const COMMIT = rec(10, 'renew', 'machine-b')
const A = () => path.join(root, 'machine-a')
const B = () => path.join(root, 'machine-b')

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'killpoint-gate-'))
  const witnesses = ['w1', 'w2', 'w3'].map((id) => ({ id, dir: path.join(root, 'witnesses', id) }))
  const machines = ['machine-a', 'machine-b'].map((id, i) => ({ id, home: path.join(root, id, 'home'), standby_dir: path.join(root, id, 'standby'), port: 4980 + i }))
  home = machines[0]!.home
  for (const m of machines) {
    fs.mkdirSync(m.home, { recursive: true })
    fs.mkdirSync(m.standby_dir, { recursive: true })
    fs.writeFileSync(path.join(m.home, 'config.yaml'), YAML.stringify({ experimental: { switchable_leader: true }, leader_switch: { witnesses, machines } }))
  }
  fs.writeFileSync(path.join(A(), 'machine-id'), 'machine-a\n')
  fs.writeFileSync(path.join(B(), 'machine-id'), 'machine-b\n')
  // The job's own pid is never killed: its SIGKILLs are recorded, and it runs on.
  kills = []
  const real = process.kill.bind(process)
  vi.spyOn(process, 'kill').mockImplementation(((pid: number, signal?: string | number) => {
    if (pid === process.pid && signal === 'SIGKILL') { kills.push('self'); return true }
    return real(pid, signal as NodeJS.Signals)
  }) as typeof process.kill)
})

afterEach(() => {
  vi.restoreAllMocks()
  for (const c of children.splice(0)) { try { c.kill('SIGKILL') } catch { /* gone */ } }
  fs.rmSync(root, { recursive: true, force: true })
})

describe('gatedKnob', () => {
  it('gives the value with the gate open, nothing and one line naming the knob with it closed', () => {
    const lines: string[] = []
    expect(gatedKnob({ [TEST_KNOBS_ENV]: '1' }, 'K', 'x', (l) => lines.push(l))).toBe('x')
    expect(lines).toEqual([])
    for (const closed of [{}, { [TEST_KNOBS_ENV]: '0' }, { [TEST_KNOBS_ENV]: 'true' }]) {
      expect(gatedKnob(closed, 'WALNUT_LEADER_SWITCH_KILL_AT', 'x', (l) => lines.push(l))).toBeUndefined()
    }
    expect(lines).toHaveLength(3)
    expect(lines[0]).toContain('WALNUT_LEADER_SWITCH_KILL_AT')
    expect(lines[0]).toContain(`${TEST_KNOBS_ENV}=1`)
  })

  it('a knob that is not set says nothing, gate or not', () => {
    const lines: string[] = []
    expect(gatedKnob({}, 'K', undefined, (l) => lines.push(l))).toBeUndefined()
    expect(lines).toEqual([])
  })

  it('killPoint keeps its single-name and comma-list behaviour', () => {
    killPoint('after-handover', 'after-promote')
    killPoint(undefined, 'after-promote')
    expect(kills).toEqual([])
    killPoint('after-handover', 'after-handover')
    killPoint('after-promote,in-wait-target', 'in-wait-target')
    expect(kills).toHaveLength(2)
  })
})

/** The old leader's server for a job on its stop-source step: its stop already ended, its result written. */
class OldLeader implements SwitchSide {
  readonly machine: MachinePlace
  proc: ChildProcess
  constructor() {
    this.machine = { id: 'machine-a', home, standbyDir: path.join(A(), 'standby'), port: 4980 } as MachinePlace
    this.proc = spawn('sleep', ['60'], { stdio: 'ignore' })
    children.push(this.proc)
    writeDurableJson(finalStopResultFile(home), { switchId: SWITCH, ok: true, batch: 14, stoppedAt: STOPPED_AT, at: new Date().toISOString() })
    this.proc.kill('SIGKILL')
  }
  runningServer() { return null }
  standbyServer() { return null }
  async stopServer() { return { wasRunning: false } }
  async startServer(_m: ServerMode): Promise<StartResult> { throw new Error('never started again in this history') }
  async startStandby(): Promise<StartResult> { return { ok: true } }
  async api() { return { status: 404, json: null } }
  async reachWitnesses(): Promise<never> { throw new Error('not used') }
}

async function sourceAtStopSource(side: OldLeader): Promise<void> {
  writeMarker(home, { switchId: SWITCH, to: 'machine-b', state: 'switching', handover: 9, at: new Date().toISOString() })
  const st: SwitchState = {
    id: SWITCH, from: 'machine-a', to: 'machine-b', sourceHome: home, targetHome: path.join(B(), 'home'), standbyDir: path.join(B(), 'standby'),
    reverseStandbyDir: path.join(A(), 'standby'), sourceVersion: '1', sourceWasRunning: true, step: 'stop-source', log: [], startedAt: new Date().toISOString(),
    handover: 9, commitDeadline: new Date(Date.now() + 60_000).toISOString(), sourceDaemonShape: 'in-process',
    stopServer: { pid: side.proc.pid!, start: await processStartMark(side.proc.pid!) },
  }
  writeDurableJson(switchStateFile(home), st)
}

describe('the version words (WALNUT_LEADER_SWITCH_FAKE_VERSION, WALNUT_LEADER_SWITCH_SOURCE_VERSION)', () => {
  for (const name of ['WALNUT_LEADER_SWITCH_FAKE_VERSION', 'WALNUT_LEADER_SWITCH_SOURCE_VERSION'] as const) {
    it(`${name}: with the gate open the claimed version stands`, () => {
      const lines: string[] = []
      expect(gatedVersion({ [name]: '0.0.1', [TEST_KNOBS_ENV]: '1' }, name, (l) => lines.push(l))).toBe('0.0.1')
      expect(lines).toEqual([])
    })

    it(`${name}: without the gate nothing is claimed (the program's own version stands) and one line names the word`, () => {
      const lines: string[] = []
      expect(gatedVersion({ [name]: '0.0.1' }, name, (l) => lines.push(l))).toBeUndefined()
      expect(lines).toHaveLength(1)
      expect(lines[0]).toContain(name)
    })

    it(`${name}: unset or empty says nothing, gate open or not`, () => {
      const lines: string[] = []
      for (const gate of [{}, { [TEST_KNOBS_ENV]: '1' }]) {
        expect(gatedVersion({ ...gate }, name, (l) => lines.push(l))).toBeUndefined()
        expect(gatedVersion({ ...gate, [name]: '' }, name, (l) => lines.push(l))).toBeUndefined()
      }
      expect(lines).toEqual([])
    })

    it(`${name}: a gate value other than 1 is closed`, () => {
      expect(gatedVersion({ [name]: '0.0.1', [TEST_KNOBS_ENV]: 'true' }, name, () => {})).toBeUndefined()
    })
  }

  it('the log line goes out once per word and process when the caller gives no logger (a per-request read)', () => {
    resetGatedVersionWarnings()
    const warn = vi.spyOn(log.web, 'warn').mockImplementation(() => {})
    for (let i = 0; i < 3; i++) gatedVersion({ WALNUT_LEADER_SWITCH_FAKE_VERSION: '0.0.1' }, 'WALNUT_LEADER_SWITCH_FAKE_VERSION')
    expect(warn).toHaveBeenCalledTimes(1)
    expect(String(warn.mock.calls[0]![0])).toContain('WALNUT_LEADER_SWITCH_FAKE_VERSION')
    gatedVersion({ WALNUT_LEADER_SWITCH_SOURCE_VERSION: '0.0.1' }, 'WALNUT_LEADER_SWITCH_SOURCE_VERSION')
    expect(warn).toHaveBeenCalledTimes(2)
    expect(String(warn.mock.calls[1]![0])).toContain('WALNUT_LEADER_SWITCH_SOURCE_VERSION')
  })
})

describe('the source job: WALNUT_LEADER_SWITCH_KILL_AT', () => {
  const runSource = async (knobs: Record<string, string>) => {
    const side = new OldLeader()
    await sourceAtStopSource(side)
    const lines: string[] = []
    const witnesses = async (): Promise<WitnessReading> => ({ standing: readSwitchState(home)?.step === 'wait-target' || readSwitchState(home)?.step === 'hand-off' ? COMMIT : HANDOVER, answered: 3 })
    const st = await runSourceJob({
      home, resume: true, side, notes: null, readWitnesses: witnesses, setServiceRole: async () => ({ changed: true }), out: (l) => lines.push(l),
      env: { ...process.env, WALNUT_MACHINE_ID_FILE: path.join(A(), 'machine-id'), ...knobs },
    })
    return { st, text: lines.join('\n') }
  }

  for (const killAt of ['after-commit-seen', 'in-wait-target,after-commit-seen']) {
    it(`with the gate open, "${killAt}" kills the job at the point`, async () => {
      const { st, text } = await runSource({ WALNUT_LEADER_SWITCH_KILL_AT: killAt, [TEST_KNOBS_ENV]: '1' })
      // Killed once, at the one point of the list this history reaches (after-commit-seen; in-wait-target is not on its path).
      expect(kills).toHaveLength(1)
      expect(text).not.toContain('ignoring the test knob')
      expect(st.step).toBe('done')
      expect(readMarker(home)?.state).toBe('handed-over')
    })

    it(`without the gate, "${killAt}" is ignored: the switch runs to the end and the log names the knob`, async () => {
      const { st, text } = await runSource({ WALNUT_LEADER_SWITCH_KILL_AT: killAt })
      expect(kills).toEqual([])
      expect(st.step).toBe('done')
      expect(text).toContain('ignoring the test knob WALNUT_LEADER_SWITCH_KILL_AT')
    })
  }

  it('without the gate the other knobs of the source job are ignored too, each named', async () => {
    const { st, text } = await runSource({ WALNUT_LEADER_SWITCH_SKIP_LEDGER_REWRITE: '1', WALNUT_LEADER_SWITCH_PAUSE_AFTER_FIRST_BATCH_MS: '5000' })
    expect(st.step).toBe('done')
    expect(text).toContain('ignoring the test knob WALNUT_LEADER_SWITCH_SKIP_LEDGER_REWRITE')
    expect(text).toContain('ignoring the test knob WALNUT_LEADER_SWITCH_PAUSE_AFTER_FIRST_BATCH_MS')
  })

  it('with the gate open the other knobs raise no warning', async () => {
    const { text } = await runSource({ WALNUT_LEADER_SWITCH_SKIP_LEDGER_REWRITE: '1', WALNUT_LEADER_SWITCH_PAUSE_AFTER_FIRST_BATCH_MS: '5000', [TEST_KNOBS_ENV]: '1' })
    expect(text).not.toContain('ignoring the test knob')
  })

  it('the rehearsal\'s list of knobs is the set the switch code gates, and no file of src/ names a version word outside a gate call', () => {
    const root = path.join(import.meta.dirname, '../../../../')
    const files = execFileSync('git', ['grep', '-l', '-I', '--untracked', '-E', 'WALNUT_LEADER_SWITCH_(FAKE|SOURCE)_VERSION|gatedKnob\\(|gatedVersion\\(', '--', 'src'], { cwd: root, encoding: 'utf8' }).split('\n').filter(Boolean)
    const gated = new Set<string>()
    const loose: string[] = []
    for (const f of files) {
      for (const l of fs.readFileSync(path.join(root, f), 'utf8').split('\n')) {
        if (/^\s*(\*|\/\/|\/\*)/.test(l)) continue
        for (const m of l.matchAll(/(?:gatedKnob|gatedVersion)\([\w.]+, '(WALNUT_[A-Z_]+)'/g)) gated.add(m[1]!)
        // A version word named anywhere but in a gate call (flow.ts holds the list and the type) is a read that skips the gate.
        if (f !== 'src/core/leader/switch/flow.ts' && /WALNUT_LEADER_SWITCH_(FAKE|SOURCE)_VERSION/.test(l) && !/gatedVersion\(/.test(l)) loose.push(`${f}: ${l.trim().slice(0, 100)}`)
      }
    }
    expect([...gated].sort()).toEqual([...SWITCH_JOB_KNOB_VARS].sort())
    expect(loose).toEqual([])
  })

  it('no knob set: no warning at all', async () => {
    const { text } = await runSource({})
    expect(text).not.toContain('ignoring the test knob')
  })
})

describe('the target job: the ticket\'s test.killAt', () => {
  /** The ticket of B's job on its wait-mark step with no final mark and its window over: the job passes the kill point, then fails its wait. */
  const runTarget = async (test: SwitchTicket['test'], knobs: Record<string, string>) => {
    const standbyDir = path.join(B(), 'standby')
    const ticket: SwitchTicket = {
      v: 1, switchId: SWITCH, from: 'machine-a', to: 'machine-b', handover: 9, sourceHome: home, targetHome: path.join(B(), 'home'), reverseStandbyDir: path.join(A(), 'standby'),
      sourceVersion: '1', commitDeadline: new Date(Date.now() + 1500).toISOString(), issuedAt: new Date().toISOString(), ...(test ? { test } : {}),
    } as SwitchTicket
    writeSwitchFile(standbyDir, ticketName(SWITCH), ticket)
    const holding = { id: 'w', answered: true, way: 'direct', held: HANDOVER }
    const side = {
      machine: { id: 'machine-b', home: ticket.targetHome, standbyDir, port: 4981 } as MachinePlace,
      runningServer: () => null, standbyServer: () => null, stopServer: async () => ({ wasRunning: false }),
      startServer: async (): Promise<StartResult> => ({ ok: true }), startStandby: async (): Promise<StartResult> => ({ ok: true }),
      api: async () => ({ status: 404, json: null }),
      reachWitnesses: async (): Promise<WitnessReachReport> => ({ machine: 'machine-b', witnesses: ['w1', 'w2', 'w3'].map((id) => ({ ...holding, id })) as WitnessReachReport['witnesses'], answered: 3, majority: true, standing: HANDOVER }),
    } as unknown as SwitchSide
    const lines: string[] = []
    const st = await runTargetJob({
      standbyDir, switchId: SWITCH, side, notes: null, setServiceRole: async () => ({ changed: true }), serviceLeadRefusal: async () => null,
      readWitnesses: async () => ({ standing: HANDOVER, answered: 3 }), out: (l) => lines.push(l),
      env: { ...process.env, WALNUT_MACHINE_ID_FILE: path.join(B(), 'machine-id'), ...knobs },
    }).catch((e: Error) => e)
    return { st, text: lines.join('\n') + (st instanceof Error ? `\n${st.message}` : '') }
  }

  it('with the gate open, the ticket\'s kill point kills the job at the point', async () => {
    const { text } = await runTarget({ killAt: 'during-wait-mark' }, { [TEST_KNOBS_ENV]: '1' })
    expect(kills).toEqual(['self'])
    expect(text).not.toContain('ignoring the test knob')
  })

  it('with a comma list in the ticket and the gate open, the target\'s name counts', async () => {
    await runTarget({ killAt: 'after-handover,during-wait-mark' }, { [TEST_KNOBS_ENV]: '1' })
    expect(kills).toEqual(['self'])
  })

  it('without the gate, the same ticket is ignored: the job runs past the point and the log names the knob', async () => {
    const { st, text } = await runTarget({ killAt: 'during-wait-mark' }, {})
    expect(kills).toEqual([])
    expect(text).toContain('ignoring the test knob the ticket test.killAt')
    // It went on past the point: into the wait for the final mark, which its window ended.
    expect(st instanceof Error ? st.message : (st as TargetState).log.map((l) => l.note ?? '').join('\n')).toMatch(/no final mark from machine-a before the deadline/)
  })

  it('with the gate open the ticket\'s ledger control raises no warning', async () => {
    const { text } = await runTarget({ skipLedgerRewrite: true }, { [TEST_KNOBS_ENV]: '1' })
    expect(text).not.toContain('ignoring the test knob')
  })

  it('without the gate the ticket\'s ledger control is ignored too, named', async () => {
    const { text } = await runTarget({ skipLedgerRewrite: true }, {})
    expect(text).toContain('ignoring the test knob the ticket test.skipLedgerRewrite')
  })
})
