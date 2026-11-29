/**
 * The person's browser on the old leader's machine, borrowed by the new leader after a switch, with
 * real servers (scripts/leader-switch/console-borrow.ts inside the console rehearsal,
 * scripts/leader-switch/console-rehearsal.ts): the extension paired while A led keeps polling A's
 * address, now A's console replica of B; B and a caller at A's console both drive it through that
 * replica, and so does an agent session on A (under the shared agent tabs: the console is a device
 * to B), whose id named on B gets none of its task's tabs; with B cut off a call answers that the
 * leader is away; B back drives it again; and the extension never hears its pairing is gone. Runs the built app (`bun run build`). No :3456, no
 * ~/.open-walnut.
 */
import { afterAll, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { rehearseConsole } from '../../scripts/leader-switch/console-rehearsal.js'
import { borrowedBrowser } from '../../scripts/leader-switch/console-borrow.js'
import type { Check } from '../../scripts/leader-switch/rehearsal.js'
import { builtAppMissing } from '../helpers/replica-cluster.js'

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'leader-borrow-e2e-'))
afterAll(() => {
  const open = (p: string) => {
    try { fs.chmodSync(p, 0o700); if (fs.lstatSync(p).isDirectory()) for (const e of fs.readdirSync(p)) open(path.join(p, e)) } catch { /* gone */ }
  }
  open(root)
  fs.rmSync(root, { recursive: true, force: true })
})

const port = 5130 + (process.pid % 20) * 2
const missing = builtAppMissing()

describe.skipIf(!!missing)('the old leader\'s machine lends its browser to the new leader, real servers', () => {
  it('the paired extension works through the console replica before, during and after B is cut off, never asked to pair again', async () => {
    const b = borrowedBrowser(root)
    const lines: string[] = []
    const c = await rehearseConsole(path.join(root, 'borrow'), (x: Check) => lines.push(`${x.ok ? 'ok  ' : 'FAIL'} ${x.name}: ${x.detail}`), {
      portA: port, portB: port + 1, awaySeconds: 30,
      seedHome: b.seedHome, beforeSwitch: b.beforeSwitch, online: b.online, away: b.away, back: b.back,
    })
    await b.end(c)
    const out = process.env.WALNUT_BORROW_REPORT
    if (out) fs.writeFileSync(out, `${c.all.map((x) => `${x.ok ? 'ok  ' : 'FAIL'} ${x.name}: ${x.detail}`).join('\n')}\n`)
    const borrow = c.all.filter((x) => x.name.startsWith('borrow:'))
    // The words check runs only where B is no Mac (console-borrow.ts away).
    expect(borrow.length).toBe(process.platform === 'darwin' ? 10 : 11)
    expect(c.all.filter((x) => !x.ok).map((x) => `${x.name}: ${x.detail}`)).toEqual([])
  }, 1_200_000)
})
