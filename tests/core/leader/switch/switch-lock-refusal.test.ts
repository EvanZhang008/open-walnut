/**
 * `walnut leader switch --to B` while another switch job of this home holds its lock (records.ts takeSwitchLock) and
 * has written no record yet (a new switch writes nothing until its preflight passed): this command's job is refused
 * by the lock and starts nothing. The command used to follow that other switch to its end and exit 0 ("machine-b
 * leads") as if it were its own (the window rehearsal of 2026-12-02, rehearsal-d1 line 51). It must exit non-zero,
 * naming the switch that runs (its id, who started it) and how to follow it (`--status`).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import YAML from 'yaml'
import { runSourceJob } from '../../../../src/core/leader/switch/source-job.js'
import { runLeaderSwitch } from '../../../../src/core/leader/switch/switch-command.js'
import { JobLockHeld, readJobLock, switchLockFile, takeSwitchLock, writeDurableJson } from '../../../../src/core/leader/switch/records.js'
import { switchStateFile, type SwitchState } from '../../../../src/core/leader/switch/flow.js'

const OTHER = '20261202T110507-c24bbe'
let root = ''
let home = ''
let env: NodeJS.ProcessEnv
const children: ChildProcess[] = []

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'switch-lock-'))
  const witnesses = ['w1', 'w2', 'w3'].map((id) => ({ id, dir: path.join(root, 'witnesses', id) }))
  const machines = ['machine-a', 'machine-b'].map((id, i) => ({ id, home: path.join(root, id, 'home'), standby_dir: path.join(root, id, 'standby'), port: 4995 + i }))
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

/** Another switch job: a live process holding the home's switch lock, as a job in its preflight holds it. */
function otherJob(lock: Record<string, unknown>): ChildProcess {
  const p = spawn('sleep', ['60'], { stdio: 'ignore' })
  children.push(p)
  fs.mkdirSync(path.dirname(switchLockFile(home)), { recursive: true })
  fs.writeFileSync(switchLockFile(home), JSON.stringify({ pid: p.pid, at: new Date().toISOString(), ...lock }))
  return p
}

function otherState(step: SwitchState['step']): void {
  const st: SwitchState = {
    id: OTHER, from: 'machine-a', to: 'machine-b', sourceHome: home, targetHome: path.join(root, 'machine-b', 'home'), standbyDir: path.join(root, 'machine-b', 'standby'),
    reverseStandbyDir: path.join(root, 'machine-a', 'standby'), sourceVersion: '1', sourceWasRunning: true, step, log: [{ step, at: new Date().toISOString() }], startedAt: new Date().toISOString(),
    startedBy: { machine: 'machine-a', via: 'cli' },
  }
  writeDurableJson(switchStateFile(home), st)
}

describe('the source job refused by another switch job\'s lock', () => {
  it('names that switch (its id, its target, who started it) and --status', async () => {
    otherJob({ switchId: OTHER, to: 'machine-b', startedBy: { machine: 'machine-a', via: 'cli' } })
    const err = await runSourceJob({ home, to: 'machine-b', env, notes: null }).then(() => null, (e: Error) => e)
    expect(err?.message).toMatch(new RegExp(`switch ${OTHER} to machine-b`))
    expect(err?.message).toMatch(/started by the switch command on machine-a/)
    expect(err?.message).toMatch(/walnut leader switch --status/)
    expect(err?.message).toMatch(/this one started no switch/)
  })

  it('a lock that does not say who started it yet (its preflight runs): says so', async () => {
    otherJob({ switchId: OTHER, to: 'machine-b' })
    const err = await runSourceJob({ home, to: 'machine-b', env, notes: null }).then(() => null, (e: Error) => e)
    expect(err?.message).toMatch(new RegExp(`switch ${OTHER} to machine-b, started by someone not known yet \\(its checks run\\)`))
  })

  it('the refusal carries the lock as it was read then, so a lock released a moment later still names its switch', () => {
    const p = otherJob({ switchId: OTHER, to: 'machine-b' })
    let err: unknown = null
    try { takeSwitchLock(home) } catch (e) { err = e }
    expect(err).toBeInstanceOf(JobLockHeld)
    expect((err as JobLockHeld).holder).toMatchObject({ pid: p.pid, switchId: OTHER, to: 'machine-b' })
    p.kill('SIGKILL')
  })

  it('its own lock says which switch it is: id and target from the start, who started it once the begin answered', () => {
    const p = otherJob({ switchId: OTHER, to: 'machine-b' })
    expect(readJobLock(switchLockFile(home))).toMatchObject({ pid: p.pid, switchId: OTHER, to: 'machine-b' })
    p.kill('SIGKILL')
  })
})

describe('the command whose own job was refused', () => {
  it('exits 1 naming the switch that runs, never that switch\'s end as its own', async () => {
    const other = otherJob({ switchId: OTHER, to: 'machine-b', startedBy: { machine: 'machine-a', via: 'cli' } })
    // The other job writes its record (its preflight passed), then ends done, while this command follows.
    const t1 = setTimeout(() => otherState('handover'), 400)
    const t2 = setTimeout(() => { otherState('done'); other.kill('SIGKILL') }, 2_500)
    const lines: string[] = []
    try {
      const r = await runLeaderSwitch({ home, to: 'machine-b', env, out: (l) => lines.push(l) })
      expect(r.code).toBe(1)
      expect(r.message).toMatch(new RegExp(`switch ${OTHER} to machine-b`))
      expect(r.message).toMatch(/walnut leader switch --status/)
      expect(r.source?.id ?? null).not.toBe(OTHER)
    } finally {
      clearTimeout(t1); clearTimeout(t2)
    }
  }, 30_000)
})
