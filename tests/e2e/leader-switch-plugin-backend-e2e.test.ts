/**
 * A plugin backend on the machine that led before (the experiment plugin_backend_on_host), with real
 * servers (scripts/leader-switch/plugin-backend-rehearsal.ts in the console's world): B places the
 * built-in tracker and an installed relay plugin on A, whose handed-over home holds their settings
 * and credentials; B forwards the relay's route and agent tool to A, the plugins' writes land on B,
 * one send reaches the stand-in once (asked again, and after B restarts), A cut off gets a 503
 * naming A and sends nothing, moving back is refused after a credential write on A, the flag off
 * brings both back to B, and A's home stays byte for byte as handed over. Runs the built app
 * (`bun run build`). No :3456, no ~/.open-walnut; the outside services are stand-ins here. Under
 * /tmp the tracker's pull is not judged (Walnut never syncs from a data dir there): set TMPDIR to a
 * folder outside it to run that check too.
 */
import { afterAll, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { rehearsePluginBackend } from '../../scripts/leader-switch/plugin-backend-rehearsal.js'
import type { Check } from '../../scripts/leader-switch/rehearsal.js'
import { builtAppMissing } from '../helpers/replica-cluster.js'

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'leader-plugin-backend-e2e-'))
let keep = false
afterAll(() => {
  // A failed run keeps its machines' folders (their logs) for a look; a passed one leaves nothing.
  if (keep) {
    console.log(`plugin backend e2e: evidence kept in ${root}`)
    // A run in a container loses its temp dir: WALNUT_PLUGIN_BACKEND_EVIDENCE names a folder to copy the logs to.
    const to = process.env.WALNUT_PLUGIN_BACKEND_EVIDENCE
    if (to) {
      try {
        fs.cpSync(root, to, { recursive: true, filter: (src) => { try { const st = fs.lstatSync(src); return st.isDirectory() || (st.isFile() && st.size < 2_000_000 && /\.(log|json|jsonl|txt|yaml|md)$/.test(src)) } catch { return false } } })
      } catch (err) { console.log(`plugin backend e2e: evidence not copied: ${String(err)}`) }
    }
    return
  }
  const open = (p: string) => {
    try { fs.chmodSync(p, 0o700); if (fs.lstatSync(p).isDirectory()) for (const e of fs.readdirSync(p)) open(path.join(p, e)) } catch { /* gone */ }
  }
  open(root)
  fs.rmSync(root, { recursive: true, force: true })
})

const port = 5170 + (process.pid % 20) * 2
const missing = builtAppMissing()

describe.skipIf(!!missing)('a plugin backend on the machine that led before, real servers', () => {
  it('runs there for the leader: routes, tool, writes and sends through B, once; A cut off; moving back refused; flag off; a third machine that never led runs a plugin with its own sign-in', async () => {
    const lines: string[] = []
    const c = await rehearsePluginBackend(path.join(root, 'plugin-backend'), (x: Check) => lines.push(`${x.ok ? 'ok  ' : 'FAIL'} ${x.name}: ${x.detail}`), { portA: port, portB: port + 1 })
    const out = process.env.WALNUT_PLUGIN_BACKEND_REPORT
    if (out) fs.writeFileSync(out, `${lines.join('\n')}\n`)
    keep = c.all.some((x) => !x.ok)
    expect(c.all.length).toBeGreaterThanOrEqual(24)
    expect(c.all.filter((x) => !x.ok).map((x) => `${x.name}: ${x.detail}`)).toEqual([])
  }, 1_800_000)
})
