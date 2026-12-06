/**
 * Can this computer run the fake Mac's sandbox stand-in (scripts/leader-switch/real/fake-mac/sandbox.sh)? It needs /usr/bin/python3,
 * /bin/ps and a mount namespace in which an unprivileged account can bind-mount: `unshare -r -m` alone is not proof (a GitHub
 * ubuntu-24.04 runner, kernel.apparmor_restrict_unprivileged_userns=1, lets it start but gives the new namespace no capability, so
 * the stand-in's `mount --bind` fails). So the probe does one: a temporary file bound over another, inside `unshare -r -m`.
 *
 * The tests that need it say so either way, never by a silent skip:
 *  - where it is known not to run, a walnut-dev run container (WALNUT_DEV=1: docker's seccomp refuses unshare) or CI (CI set: the
 *    hosted runners cannot lift the AppArmor rule), the test is skipped under a title that names the reason, and the reason is
 *    printed. That loses no check a real Mac run depends on: the Mac rehearsal's hard gate is its S0, run on the clouddev host,
 *    where the fake Mac's S5 (real/fake-mac/prepare.sh) fails the whole run when the stand-in does not hold;
 *  - anywhere else, a computer that cannot run it fails the test with the reason: the stand-in is the only check of the Mac's
 *    refusal of setuid programs (Mac run 312589), and losing it there must be seen.
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/** Runs a program; throws with its stderr when it fails (execFileSync's shape). Tests hand their own. */
export type ProbeRun = (file: string, args: string[]) => void

const realRun: ProbeRun = (file, args) => { execFileSync(file, args, { stdio: ['ignore', 'ignore', 'pipe'], timeout: 10_000 }) }
const saidBy = (err: unknown) => String((err as { stderr?: Buffer | string }).stderr ?? '').trim() || (err as Error).message

export function standInSupport(o: { run?: ProbeRun; platform?: NodeJS.Platform; exists?: (p: string) => boolean } = {}): { ok: true } | { ok: false; why: string } {
  const run = o.run ?? realRun
  const platform = o.platform ?? process.platform
  const exists = o.exists ?? fs.existsSync
  if (platform !== 'linux') return { ok: false, why: `the stand-in is Linux's (this is ${platform})` }
  for (const p of ['/usr/bin/python3', '/bin/ps']) if (!exists(p)) return { ok: false, why: `no ${p}` }
  try { run('unshare', ['-r', '-m', '/bin/true']) } catch (err) {
    return { ok: false, why: `this environment has no unprivileged user and mount namespaces (unshare -r -m: ${saidBy(err)})` }
  }
  // The stand-in's own step: a bind mount inside the namespace, of a temporary file over another (nothing outside it changes).
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'standin-probe-'))
  try {
    const [from, over] = [path.join(dir, 'stub'), path.join(dir, 'target')]
    fs.writeFileSync(from, 'stand-in\n')
    fs.writeFileSync(over, 'real\n')
    try { run('unshare', ['-r', '-m', '/bin/sh', '-c', 'mount --bind "$1" "$2" && grep -qx stand-in "$2"', 'sh', from, over]) } catch (err) {
      return { ok: false, why: `unshare -r -m starts, but a bind mount inside it fails (a user namespace without capabilities, as AppArmor's restrict_unprivileged_userns makes it): ${saidBy(err)}` }
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
  return { ok: true }
}

/** Where the stand-in is known not to run: a walnut-dev run container, or CI. */
export const standInKnownMissing = (env: NodeJS.ProcessEnv = process.env): boolean => env.WALNUT_DEV === '1' || (!!env.CI && env.CI !== '0' && env.CI !== 'false')

/** The title of the skipped test, and the printed line, in such a place. */
export const standInSkipTitle = (why: string): string => `SKIPPED, the sandbox stand-in cannot run here (a walnut-dev run container or CI: ${why}): it runs only on the clouddev host, where the Mac rehearsal's S0 and the fake Mac's S5 run it`
