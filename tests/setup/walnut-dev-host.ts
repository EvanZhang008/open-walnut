/**
 * A test run on a walnut-dev host runs in that host's container (`walnut-dev run -- ...`), never on
 * the host itself. The host is an older Linux (glibc 2.26) whose Bun, Node and native modules are
 * not the ones the tests are judged on: runs started there bare reported reds the same tests did
 * not have in the container (2026-12-15, the ops registry's server boot and the offline drain's
 * waits), and an agent chased them as real failures.
 *
 *   the host      walnut-dev installs itself as ~/walnut-dev/bin/walnut-dev (a second host it sends
 *                 runs to keeps it as ~/walnut-dev/offload/bin/walnut-dev)
 *   the container walnut-dev run starts it with WALNUT_DEV=1, and its HOME is its own
 *
 * Only the two together refuse: a run with WALNUT_DEV=1, or on a machine with neither file (CI's
 * runners, the Mac, which keeps only ~/walnut-dev/mac-queue, a new contributor's machine), goes on.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/** Why this test run must not start here, or null. */
export function walnutDevHostProblem(
  env: NodeJS.ProcessEnv = process.env,
  home: string = os.homedir(),
  exists: (p: string) => boolean = fs.existsSync,
): string | null {
  if (env.WALNUT_DEV === '1') return null
  const markers = [path.join(home, 'walnut-dev', 'bin', 'walnut-dev'), path.join(home, 'walnut-dev', 'offload', 'bin', 'walnut-dev')]
  const found = markers.find((p) => exists(p))
  if (!found) return null
  return `This machine is a walnut-dev host (${found}): its tests run in its container, not on the host, `
    + 'whose runtime gives reds the container does not. Run them as `walnut-dev run -- <command>` '
    + '(for example `walnut-dev run -- bun run test`).'
}

/** Refuse to start a test run on a walnut-dev host outside its container (global-setup.ts). */
export function assertNotOnWalnutDevHost(): void {
  const problem = walnutDevHostProblem()
  if (problem) throw new Error(problem)
}
