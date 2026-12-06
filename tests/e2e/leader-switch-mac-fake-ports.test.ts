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
 *
 * It gives no work dir: the driver picks a short one itself (socket-room.ts; run 312589 was given one a byte too long and failed
 * only after the Mac had dialed in). While it runs, every unix socket under the work dir and the fake Mac's folder is listed; each
 * must be under a place socket-room.ts (and mac-dial.ts planSockets) judges, and no longer than the longest it lists there: a new
 * socket deeper than that list fails here, the day it is added, not on the Mac.
 * The fake Mac's agent runs under the stand-in of the Mac's sandbox (fake-mac-sandbox.ts), whose judgement must pass too.
 */
import { describe, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync, spawn } from 'node:child_process'
import { standInKnownMissing, standInSkipTitle, standInSupport } from '../helpers/fake-mac-stand-in.js'
import { longest, macRunSockets } from '../../scripts/leader-switch/socket-room.js'
import { planSockets } from '../../scripts/leader-switch/mac-dial.js'

const REPO = path.resolve(import.meta.dirname, '../..')

describe('the fake Mac run: every port handed to the Mac is the plan\'s', () => {
  it('opens each tunnel, A\'s and B\'s servers and every listener inside the plan\'s range', async ({ expect, skip }) => {
    // The fake Mac runs its agent under the sandbox stand-in (fake-mac-sandbox.ts): where it cannot, the run itself fails at its S5
    // with the reason; this says it first, and skips (named) only where that is known (tests/helpers/fake-mac-stand-in.ts).
    const support = standInSupport()
    if (!support.ok) {
      if (standInKnownMissing()) { console.warn(standInSkipTitle(support.why)); skip(standInSkipTitle(support.why)) }
      throw new Error(`the fake Mac needs its sandbox stand-in: ${support.why}`)
    }
    // A short folder (6 letters under /tmp) for the fake Mac and the evidence; the work dir is the driver's own pick.
    const base = fs.mkdtempSync('/tmp/')
    let work: string | null = null
    const sockets = new Set<string>()
    const census = () => {
      for (const dir of [base, ...(work ? [work] : [])]) {
        try { for (const p of execFileSync('find', [dir, '-type', 's'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).split('\n')) if (p) sockets.add(p) } catch { /* a folder going away mid-walk */ }
      }
    }
    try {
      const out = await new Promise<string>((resolve) => {
        let text = ''
        const child = spawn(process.execPath, [path.join(REPO, 'scripts/leader-switch-rehearsal.ts'), '--remote', '--real-dial-fake', path.join(base, 'f'), '--real-evidence', path.join(base, 'e'), '--only', 'mac-shaped'], { cwd: REPO, stdio: ['ignore', 'pipe', 'pipe'] })
        const timer = setInterval(census, 500)
        child.stdout.on('data', (d) => { text += String(d); work ??= /^WORK {2}(\S+) /m.exec(text)?.[1] ?? null })
        child.stderr.on('data', (d) => { text += String(d) })
        child.on('close', () => { clearInterval(timer); resolve(text) })
      })
      if (/is not below its \d+ cores/.test(out)) skip('this computer is too loaded for the rehearsal\'s own preflight')
      expect(work, `the driver names the work dir it picked:\n${out.slice(0, 2000)}`).toMatch(/^\/tmp\/[a-z0-9]{4}$/)
      expect(out).not.toMatch(/^FAIL {2}(mac-shaped: )?boot:/m)
      expect(out).toMatch(/^PASS {2}boot: A's standby batches reach B's standby folder/m)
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
      // Every socket the run made, against the places and the longest paths the up-front check judged (socket-room.ts, planSockets).
      const stamp = path.basename(evid)
      const room = macRunSockets(path.join(work!, stamp), path.join(base, 'f', 'b2b-real'))
      const sd = path.join(base, 'f', 'sd')
      const planned = planSockets({ run: 'fake', root: path.join(base, 'f', 'b2b-real'), sd, cd: 'fake', control: plan.control, range: plan.range, never: plan.never }, false)
      const places: Array<[string, number]> = [[path.join(work!, stamp) + '/', longest(room.here).bytes], [path.join(base, 'f', 'b2b-real') + '/', longest(room.there).bytes], [sd + '/', longest(planned.filter((p) => p.startsWith(sd + '/'))).bytes]]
      expect(sockets.size, 'the census saw the run\'s sockets').toBeGreaterThanOrEqual(3)
      const uncovered = [...sockets].filter((p) => { const at = places.find(([dir]) => p.startsWith(dir)); return !at || Buffer.byteLength(p) > at[1] })
      expect(uncovered, `sockets outside the places socket-room.ts judges, or longer than its longest there (${places.map(([d, n]) => `${d} ${n}`).join('; ')})`).toEqual([])
      expect(fs.existsSync(work!), 'a passing run removes the work dir it picked, a failed one keeps it as evidence').toBe(/^\d+ check\(s\) FAILED/m.test(out))
      // The fake Mac's sandbox stand-in (fake-mac-sandbox.ts): the Mac's C0 and C2 found none of the run's own processes refused
      // (Mac run 312589: five forbidden-exec-sugid denials of the agent and B's daemon, from /bin/ps).
      expect(out).toMatch(/^PASS {2}real-fake: the sandbox stand-in denied nothing to the run's own processes/m)
    } finally {
      fs.rmSync(base, { recursive: true, force: true })
      if (work) fs.rmSync(work, { recursive: true, force: true })
    }
  }, 900_000)
})
