/**
 * How MockDaemon answers a host's readings, `host.vitals` (host-vitals-v1) and `host.facts`
 * (host-facts-v1): through the REAL cores the daemon embeds (src/providers/host-vitals-core.ts,
 * src/providers/host-facts-core.ts), reading the machine the test runs on, wired as
 * src/providers/daemon-host-transfer.ts wires them.
 *
 * Why (2026-12-15, GitHub main CI run 49458555368, and the 12-14 run's browser shard 16): MockDaemon
 * advertises every capability, these two among them, but answered both "unknown command". The browser
 * fixture's `__local__` has two daemons, this one (the sessions run on it) and the isolated real local
 * daemon, and the Hosts page reads the first one connected (listConnectedDaemonsByHost). When this one
 * connected first, `__local__` got no reading and no probed profile, so its name fell back to the
 * server's pinned platform ("This Mac") on a Linux runner, while the real daemon's reading names it
 * "This computer": host-exec-grants.spec.ts waited out its Revoke button. Answered from this machine,
 * the reading is the same whichever of the two is read.
 *
 * With no child process and no network: this mock runs inside the test's own process (the browser
 * fixture's server), where a spawn holds that server's loop (a first cut that let the cores spawn
 * their tool probes logged `python3 --version` and `gcc --version` blocking it 231 ms), and a test
 * never dials out. What needs a program (tool versions, a GPU) reads as unknown, as on a host without it.
 *
 * tests/providers/mock-daemon-host-reads.test.ts keeps every command the Hosts page reads a host with answered here.
 */
import fs from 'node:fs'
import os from 'node:os'
import http from 'node:http'
import https from 'node:https'
import path from 'node:path'
import { createHostVitals, type HostVitalsDeps } from '../../src/providers/host-vitals-core.js'
import { createHostFacts, type HostFactsDeps } from '../../src/providers/host-facts-core.js'

/** The host-reading commands answered here. */
export const MOCK_HOST_READ_COMMANDS = ['host.vitals', 'host.facts'] as const

export interface MockHostReads {
  /** The answer of `cmd` when it is one of MOCK_HOST_READ_COMMANDS, else null (not a reading). */
  answer(cmd: Record<string, unknown>): Promise<Record<string, unknown>> | null
}

/** child_process.execFile that runs nothing: every probe program reads as not there. */
function noProgram(_file: string, _args: string[], _opts: Record<string, unknown>, cb: (err: Error | null, stdout: string, stderr: string) => void) {
  setImmediate(() => cb(Object.assign(new Error('mock daemon: runs no probe program'), { code: 'ENOENT' }), '', ''))
  return { kill: () => true }
}

export function createMockHostReads(deps: { dir: string; linked: () => boolean; running: () => number }): MockHostReads {
  const home = os.homedir()
  const vitals = createHostVitals({
    fs, os, execFile: noProgram as unknown as HostVitalsDeps['execFile'], platform: process.platform,
    // Its own minute ledger, empty: this mock never ticks, so a reading covers no history yet.
    dir: path.join(deps.dir, 'host-vitals'), startedAt: Date.now(), diskPath: home,
    linked: deps.linked, running: deps.running,
  })
  const facts = createHostFacts({
    fs, os, execFile: noProgram as unknown as HostFactsDeps['execFile'], http, https,
    env: process.env, home, platform: process.platform, arch: process.arch,
  })
  return {
    answer(cmd) {
      if (cmd.cmd === 'host.vitals') return vitals.vitals(cmd) as unknown as Promise<Record<string, unknown>>
      if (cmd.cmd === 'host.facts') return facts.facts({ ...cmd, network: false }) as unknown as Promise<Record<string, unknown>>
      return null
    },
  }
}
