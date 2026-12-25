/**
 * Ratchet: the rehearsal's driver reads a machine's files only through that machine's io (machine-io.ts ioAt).
 *
 * In rehearsal (b) machine-b's homes are on the other computer: a product helper the driver imports and calls with
 * one of their paths reads this computer's disk and finds nothing. 2026-12-01 olddev run 4: standby-behind read the
 * Walnut id with device-store.ts instanceIdAt(B's home) here, got null, and read every witness record as null
 * (a false red; the same check had passed while A led). Each product module the driver files import for its values
 * is listed below as known to read no machine's file by path (constants, path builders, parsers, pure rules, or a
 * read of this repo). A new one fails here: when it reads a machine's file by a path, add an op to machine-ops.ts
 * and call it through ioAt (as `instanceIdAt` and `readSwitchState` are); otherwise add it to the list.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const DIR = path.join(__dirname, '..', '..', 'scripts', 'leader-switch')

/** The files that run in the driver's process and name a machine's homes by path. */
const DRIVER_FILES = [
  'remote-rehearsal.ts', 'remote-takeover.ts', 'mac-stand-down.ts', 'old-machine-service-rehearsal.ts', 'door-host-rehearsal.ts',
  'org-follow-rehearsal.ts', 'forwarded-prep.ts', 'own-commit.ts', 'one-leader.ts', 'clocks.ts', 'remote-world.ts', 'real-world.ts',
  'plugin-backend-remote.ts', 'plugin-backend-remote-kit.ts', 'plugin-backend-remote-cut.ts', 'plugin-backend-remote-timing.ts',
]

/** Product modules whose values the driver uses, none of which reads a machine's file by a path it is given. */
const NO_MACHINE_READS = new Set([
  'src/lib/account.js', // accountInfo: this account's passwd entry
  'src/core/home-manifest/home-kept.js', // compares snapshots the machine's io made
  'src/core/leader/switch/witness-route.js', // witnessDir: a path builder
  'src/core/leader/switch/witness-wire.js', // constants
  'src/core/leader/switch/settings.js', // parseSwitchSettings: a parser
  'src/core/leader/switch/candidate-command.js', // handOffLine: a line's text
  'src/core/machine-id.js', // machineIdFile: a path builder (read through `text`)
  'src/core/leader/switch/leader-relay.js', // constants, a socket path builder
  'src/lib/leader-relay-names.js', // constants
  'src/core/leader/switch/ticket.js', // names and ids
  'src/core/leader/switch/runtime.js', // retakeAfterRestartMs: a rule
  'src/core/leader/permit/types.js', // constants
  'src/core/leader/permit/rules.js', // pure rules
  'src/providers/daemon-version-check.js', // this repo's daemon source hash
  'src/core/standby/target-files.js', // carryTargetDir: a path builder
  'src/providers/standby-watch-files.js', // path builders and a parser
  'src/lib/plugin-backend-names.js', // constants (the lease, its slack, its tick)
])

/** The product modules a file imports for values (a type-only import reads nothing). */
function valueImports(src: string): string[] {
  const out: string[] = []
  for (const m of src.matchAll(/^import\s+(?!type\s)[^;'"]*?from\s+'(\.\.\/\.\.\/src\/[^']+)'/gm)) out.push(m[1]!)
  for (const m of src.matchAll(/import\(\s*'(\.\.\/\.\.\/src\/[^']+)'\s*\)/g)) out.push(m[1]!)
  return out.map((p) => p.replace(/^\.\.\/\.\.\//, ''))
}

describe('the rehearsal driver reads a machine\'s files only through its io (ratchet)', () => {
  it('imports for values only product modules that read no machine\'s file by path', () => {
    const unknown: string[] = []
    for (const f of DRIVER_FILES) {
      const src = fs.readFileSync(path.join(DIR, f), 'utf8')
      for (const m of valueImports(src)) if (!NO_MACHINE_READS.has(m)) unknown.push(`${f}: ${m}`)
    }
    expect(unknown, 'a product module that may read a machine\'s file by path: read it through ioAt (machine-ops.ts op), or list it here if it reads none').toEqual([])
  })

  it('finds a value import, static or dynamic, and skips a type-only one (the scan itself)', () => {
    const src = [
      "import { instanceIdAt } from '../../src/core/device-store.js'",
      "import fs from 'node:fs'",
      "import type { SwitchState } from '../../src/core/leader/switch/flow.js'",
      "import {\n  a,\n  b,\n} from '../../src/core/leader/permit/rules.js'",
      "const x = await import('../../src/core/leader/switch/records.js')",
    ].join('\n')
    expect(valueImports(src)).toEqual(['src/core/device-store.js', 'src/core/leader/permit/rules.js', 'src/core/leader/switch/records.js'])
  })

  it('lists every driver file that exists, so a rename does not drop it from the scan', () => {
    for (const f of DRIVER_FILES) expect(fs.existsSync(path.join(DIR, f)), f).toBe(true)
  })
})
