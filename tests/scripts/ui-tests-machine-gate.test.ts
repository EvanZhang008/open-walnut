/**
 * ios-native/tests/ui/machine-gate-wait.sh: run-ui-tests.sh waits for a calm machine before EVERY
 * xcodebuild and simulator boot on a test lane's simulator, as the simulator queue does before each round. On
 * 2026-11-07 the XCUITest runs of one held lane were 22.7% of the runnable threads in the Mac's
 * over-limit samples: the queue's gate judged only the lease's start, never the runs inside it.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { guardedPath } from '../setup/exec-guard-core.js'

const LIB = path.resolve(__dirname, '../../ios-native/tests/ui/machine-gate-wait.sh')
const RUNNER = path.resolve(__dirname, '../../ios-native/tests/ui/run-ui-tests.sh')
const LANE_UDID = '11111111-2222-3333-4444-555555555555'
let dir = ''

beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'uitest-gate-')) })
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }) })

/** A fake gate: answers WAIT for its first `waits` calls, then CALM; logs its arguments. */
function fakeGate(waits: number): string {
  const gate = path.join(dir, 'machine-gate.sh')
  fs.writeFileSync(gate, [
    '#!/bin/bash',
    `echo "$*" >> "${dir}/calls"`,
    `n=$(( $(cat "${dir}/n" 2>/dev/null || echo 0) + 1 )); echo $n > "${dir}/n"`,
    `if [ $n -le ${waits} ]; then echo "WAIT only 10% of the CPU is idle"; exit 1; fi`,
    'echo "CALM load 3 on 14 CPUs"',
  ].join('\n'))
  return gate
}

function run(udid: string, env: Record<string, string>) {
  const r = spawnSync('/bin/bash', ['-c', `. "${LIB}"; uitest_machine_gate "$1" "the build"; echo RETURNED`, '_', udid], {
    encoding: 'utf8',
    env: { PATH: guardedPath([], '/usr/bin:/bin'), HOME: dir, WALNUT_UITEST_GATE_POLL: '0', ...env },
  })
  const calls = fs.existsSync(path.join(dir, 'calls')) ? fs.readFileSync(path.join(dir, 'calls'), 'utf8').trim().split('\n') : []
  return { status: r.status, out: r.stdout + r.stderr, calls }
}

describe('a calm machine before every xcodebuild of a test lane', () => {
  it('waits while the gate says WAIT, then goes on, leaving its own simulator out', () => {
    const r = run(LANE_UDID, { WALNUT_MACHINE_GATE: fakeGate(2), SIM_LANE: 'b' })
    expect(r.status).toBe(0)
    expect(r.out).toContain('waiting for a calm machine before the build: only 10% of the CPU is idle')
    expect(r.out).toContain('RETURNED')
    expect(r.calls).toEqual(Array(3).fill(`--exclude ${LANE_UDID}`))
  })

  it('exits 6 when the machine stays busy past the wait', () => {
    const r = run(LANE_UDID, { WALNUT_MACHINE_GATE: fakeGate(1000), SIM_LANE: 'b', WALNUT_UITEST_GATE_WAIT: '0' })
    expect(r.status).toBe(6)
    expect(r.out).toContain('the machine stayed busy for 0s before the build')
    expect(r.out).not.toContain('RETURNED')
  })

  it('exits 6 at once when the gate says the day is spent (exit 5)', () => {
    const gate = path.join(dir, 'machine-gate.sh')
    fs.writeFileSync(gate, `#!/bin/bash\necho "$*" >> "${dir}/calls"\necho "WAIT lane b's simulator was booted 4h 00m today"; exit 5\n`)
    const r = run(LANE_UDID, { WALNUT_MACHINE_GATE: gate, SIM_LANE: 'b', WALNUT_UITEST_GATE_WAIT: '600' })
    expect(r.status).toBe(6)
    expect(r.out).toContain("the lane's daily budget on this machine is spent: the build does not run today (lane b")
    expect(r.calls).toHaveLength(1)
    expect(r.out).not.toContain('RETURNED')
  })

  it('finds the gate and the lane simulator through ~/.config/walnut/machine-gate.env, and the queue script', () => {
    const gate = fakeGate(0)
    fs.mkdirSync(path.join(dir, '.config/walnut'), { recursive: true })
    fs.writeFileSync(path.join(dir, '.config/walnut/machine-gate.env'), `WALNUT_SIM_QUEUE_SCRIPT=${path.join(dir, 'sim-queue.sh')}\nWALNUT_MACHINE_GATE_UDID=${LANE_UDID}\n`)
    const r = run(LANE_UDID.toLowerCase(), {})
    expect(r.status).toBe(0)
    expect(r.calls).toEqual([`--exclude ${LANE_UDID.toLowerCase()}`])
    expect(fs.existsSync(gate)).toBe(true)
  })

  it('leaves any other simulator, and a machine with no gate, alone', () => {
    const gate = fakeGate(1000)
    expect(run('99999999-2222-3333-4444-555555555555', { WALNUT_MACHINE_GATE: gate, WALNUT_MACHINE_GATE_UDID: LANE_UDID }).calls).toEqual([])
    expect(run(LANE_UDID, { WALNUT_MACHINE_GATE: path.join(dir, 'none.sh'), SIM_LANE: 'b' })).toMatchObject({ status: 0, calls: [] })
    expect(run(LANE_UDID, { SIM_LANE: 'b' })).toMatchObject({ status: 0, calls: [] })
  })

  it('RATCHET: every xcodebuild and simulator boot run-ui-tests.sh starts is right after the gate', () => {
    const lines = fs.readFileSync(RUNNER, 'utf8').split('\n')
    // xcodebuild runs bare or through the bounded wrapper ($XCBB, ios-native/tests/xcodebuild-bounded.sh);
    // the boot goes through scripts/lib/sim-device.sh's walnut_sim_boot (sim-boot-shutdown.test.ts).
    expect(lines.some((l) => /^XCBB="\$IOS\/tests\/xcodebuild-bounded\.sh"$/.test(l))).toBe(true)
    const runs = lines.map((l, i) => ({ l, i })).filter(({ l }) =>
      /^\s*(run_heavy\s+)?(xcodebuild\b|bash\s+"\$XCBB"\s)/.test(l) || /^\s*(xcrun\s+simctl\s+(boot\b|bootstatus\b.*\s-b\b)|walnut_sim_boot\b)/.test(l))
    expect(runs.length).toBeGreaterThanOrEqual(3)
    for (const { i } of runs) expect(lines[i - 1], `line ${i + 1}`).toMatch(/^\s*uitest_machine_gate "\$UDID" /)
    expect(lines.some((l) => /^\. .*machine-gate-wait\.sh"$/.test(l))).toBe(true)
  })
})

describe('a GitHub runner waits for a fresh simulator to settle', () => {
  /** A fake `top`: each call prints two samples, the second with the next idle value of `idles` (the last one repeats). */
  function settle(idles: string[], env: Record<string, string> = {}, spawnExit = 0) {
    const bin = path.join(dir, 'bin')
    fs.mkdirSync(bin, { recursive: true })
    fs.writeFileSync(path.join(dir, 'idles'), idles.join('\n') + '\n')
    fs.writeFileSync(path.join(bin, 'top'), [
      '#!/bin/bash',
      `n=$(( $(cat "${dir}/tops" 2>/dev/null || echo 0) + 1 )); echo $n > "${dir}/tops"`,
      `v=$(sed -n "\${n}p" "${dir}/idles"); [ -n "$v" ] || v=$(tail -1 "${dir}/idles")`,
      'for i in 99.99 "$v"; do printf "Processes: 500 total\\nCPU usage: 1.0%% user, 1.0%% sys, %s%% idle \\n\\n%%CPU  COMMAND\\n88.1  fontd\\n12.0  launchd_sim\\n" "$i"; done',
    ].join('\n'), { mode: 0o755 })
    fs.writeFileSync(path.join(bin, 'xcrun'), `#!/bin/bash\necho "$*" >> "${dir}/xcrun"\nexit ${spawnExit}\n`, { mode: 0o755 })
    const r = spawnSync('/bin/bash', ['-c', `. "${LIB}"; uitest_fresh_sim_settle ${LANE_UDID}; echo RETURNED`], {
      encoding: 'utf8',
      env: { PATH: guardedPath([bin], '/usr/bin:/bin'), HOME: dir, GITHUB_ACTIONS: 'true', WALNUT_UITEST_SETTLE_POLL: '0', ...env },
    })
    const tops = fs.existsSync(path.join(dir, 'tops')) ? Number(fs.readFileSync(path.join(dir, 'tops'), 'utf8')) : 0
    const xcrun = fs.existsSync(path.join(dir, 'xcrun')) ? fs.readFileSync(path.join(dir, 'xcrun'), 'utf8').trim() : ''
    return { status: r.status, out: r.stdout + r.stderr, tops, xcrun }
  }

  it("stops the simulator's push service first, and goes on where it cannot", () => {
    const r = settle(['80.00'])
    expect(r.xcrun).toBe(`simctl spawn ${LANE_UDID} launchctl bootout system/com.apple.apsd`)
    expect(r.out).toContain("the simulator's push service is stopped")
    const kept = settle(['80.00'], {}, 5)
    expect(kept.status).toBe(0)
    expect(kept.out).toContain("the simulator's push service could not be stopped")
    expect(kept.out).toContain('the simulator settled after')
  })

  it('starts the tests after two calm reads in a row, and says what was busy', () => {
    const r = settle(['3.20', '61.00', '20.00', '55.10', '70.00'])
    expect(r.status).toBe(0)
    expect(r.tops).toBe(5)
    expect(r.out).toMatch(/simulator settling, \d+s: 3% idle; fontd 88\.1%, launchd_sim 12\.0%/)
    expect(r.out).toContain('the simulator settled after')
    expect(r.out).toContain('RETURNED')
  })

  it('starts them when the wait runs out, and at once where the CPU cannot be read', () => {
    const busy = settle(['4.00'], { WALNUT_UITEST_SETTLE_WAIT: '0' })
    expect(busy).toMatchObject({ status: 0, tops: 1 })
    expect(busy.out).toContain('still busy after')
    expect(settle(['']).out).toContain('the CPU could not be read: the tests start now')
  })

  it('waits on no other machine, and runs right before the tests', () => {
    expect(settle(['4.00'], { GITHUB_ACTIONS: '' })).toMatchObject({ status: 0, tops: 0, xcrun: '' })
    const lines = fs.readFileSync(RUNNER, 'utf8').split('\n')
    const at = lines.findIndex((l) => /^run_heavy bash "\$XCBB" test-without-building\b/.test(l))
    expect(lines[at - 2]).toBe('uitest_fresh_sim_settle "$UDID"')
  })
})
