/**
 * The fake Mac run (`--real-dial-fake`, rehearsal (b) with B on this computer) hands the Mac only ports the plan allows, as the
 * real agent holds a run to: the first real run (082512, 2026-12-05) died at its first check because the driver gave A and B ports
 * from a base of 4800, below the plan's range, and the fake never refused them. The fake now refuses what the agent refuses
 * (mac-dial.ts), so this run fails with the agent's own words the day a new port outside the plan's range is handed over.
 *
 * It runs the driver's `--only mac-shaped` in a world of its own (about 3 minutes; no :3456, no ~/.open-walnut), then reads what
 * the run says it asked for: tunnels.txt (every forward and reverse), ports.txt (A's and B's server ports) and the plan the fake
 * Mac was given (run/plan.json). Every port must be inside the plan's range, not the production's and not the control port, A's and
 * B's in the plan's fixed part below this computer's ephemeral range; and
 * the run's own check "every port a process of the run listens on is inside the plan's range" must have passed.
 */
import { describe, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'

const REPO = path.resolve(import.meta.dirname, '../..')

describe('the fake Mac run: every port handed to the Mac is the plan\'s', () => {
  it('opens each tunnel, A\'s and B\'s servers and every listener inside the plan\'s range', async ({ expect, skip }) => {
    // A short folder (6 letters under /tmp): the run's unix sockets are capped at 103 bytes and its own folders sit under it.
    const base = fs.mkdtempSync('/tmp/')
    try {
      const out = await new Promise<string>((resolve) => {
        let text = ''
        const child = spawn(process.execPath, [path.join(REPO, 'scripts/leader-switch-rehearsal.ts'), path.join(base, 'w'), '--remote', '--real-dial-fake', path.join(base, 'f'), '--real-evidence', path.join(base, 'e'), '--only', 'mac-shaped'], { cwd: REPO, stdio: ['ignore', 'pipe', 'pipe'] })
        child.stdout.on('data', (d) => { text += String(d) })
        child.stderr.on('data', (d) => { text += String(d) })
        child.on('close', () => resolve(text))
      })
      if (/is not below its \d+ cores/.test(out)) skip('this computer is too loaded for the rehearsal\'s own preflight')
      // The agent's refusal, in the words of mac-dial.ts validateTunnelSpec, anywhere in the run.
      expect(out.slice(-3000)).not.toMatch(/tunnel refused|outside the plan's range/)
      expect(fs.existsSync(path.join(base, 'e')), `the run made no evidence folder; its output:\n${out.slice(-2500)}`).toBe(true)
      const evid = path.join(base, 'e', fs.readdirSync(path.join(base, 'e'))[0]!)
      // The plan the fake Mac was given, as ports.txt records it (the run removes the fake Mac's root, and its run/plan.json, at its end).
      const ports = fs.readFileSync(path.join(evid, 'ports.txt'), 'utf8')
      const range = /^plan range (\d+) to (\d+)/m.exec(ports)
      const control = /^control port (\d+)$/m.exec(ports)
      expect(range && control, `ports.txt names the plan's range and control port:\n${ports}`).toBeTruthy()
      const plan = { range: [Number(range![1]), Number(range![2])] as [number, number], never: [3456, 3457, 3491], control: Number(control![1]) }
      const inPlan = (n: number) => n >= plan.range[0] && n <= plan.range[1] && !plan.never.includes(n) && n !== plan.control
      const tunnelPorts = [...fs.readFileSync(path.join(evid, 'tunnels.txt'), 'utf8').matchAll(/(?:forward|reverse) (\d+):/g)].map((m) => Number(m[1]))
      expect(tunnelPorts.length).toBeGreaterThanOrEqual(6)
      expect(tunnelPorts.filter((n) => !inPlan(n))).toEqual([])
      const fixed = [...ports.matchAll(/^(?:A's server and its door for hosts|B's server) (\d+)$/gm)].map((m) => Number(m[1]))
      expect(fixed).toHaveLength(2)
      expect(fixed.filter((n) => !inPlan(n))).toEqual([])
      // A's and B's ports come from the plan's fixed part, below this computer's ephemeral range (review r1: a port picked inside it can be taken before its server binds).
      const part = /^fixed ports (\d+) to (\d+)/m.exec(ports)
      const here = /^plan range \d+ to \d+ \(this computer (\d+) to/m.exec(ports)
      expect(part && here, `ports.txt names the fixed part and this computer's ephemeral range:\n${ports}`).toBeTruthy()
      expect(Number(part![2])).toBeLessThan(Number(here![1]))
      expect(fixed.filter((n) => n < Number(part![1]) || n > Number(part![2]))).toEqual([])
      expect(out).toMatch(/^PASS {2}real: every port a process of the run listens on .* is inside the plan's range/m)
      expect(out).not.toMatch(/^FAIL {2}real: every (tunnel|port)/m)
    } finally {
      fs.rmSync(base, { recursive: true, force: true })
    }
  }, 900_000)
})
