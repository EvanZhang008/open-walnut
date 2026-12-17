/**
 * What the detached wrapper's gate does under this machine's own shells, printed as one line (run
 * with bun by detached-gate-mac.spec.ts): tests/helpers/detached-gate-probe.ts for each sh here,
 * and what /bin/sh is (a Mac's is bash 3.2).
 *
 * Every file is in a temp folder of its own, removed at the end; the commands are sh builtins.
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { gateShells, probeGate, type GateProbe } from '../../helpers/detached-gate-probe.js'

const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-detached-gate-')))
try {
  let bash = ''
  try { bash = execFileSync('/bin/sh', ['-c', 'echo "${BASH_VERSION:-}"'], { encoding: 'utf8' }).trim() } catch { /* no answer */ }
  const probes: GateProbe[] = []
  for (const [wrapperShell, loginShell] of gateShells()) probes.push(await probeGate({ wrapperShell, loginShell, dir: path.join(dir, String(probes.length)) }))
  console.log(`DETACHED_GATE ${JSON.stringify({ platform: process.platform, shIsBash: bash, probes })}`)
} finally {
  if (dir.includes('walnut-detached-gate-')) fs.rmSync(dir, { recursive: true, force: true })
}
