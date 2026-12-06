/**
 * Can this computer run the fake Mac's sandbox stand-in (scripts/leader-switch/real/fake-mac/sandbox.sh: unprivileged user and
 * mount namespaces, /usr/bin/python3, /bin/ps)? The tests that need it say so either way, never by a silent skip:
 *  - where it cannot run and that is known (a walnut-dev run container, WALNUT_DEV=1: docker's seccomp refuses unshare), the test is
 *    skipped under a title that names the reason, and the reason is printed;
 *  - anywhere else (the clouddev host, CI), a computer that cannot run it fails the test with the reason: the stand-in is the only
 *    check here of the Mac's refusal of setuid programs (Mac run 312589), and losing it must be seen.
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'

export function standInSupport(): { ok: true } | { ok: false; why: string } {
  if (process.platform !== 'linux') return { ok: false, why: `the stand-in is Linux's (this is ${process.platform})` }
  for (const p of ['/usr/bin/python3', '/bin/ps']) if (!fs.existsSync(p)) return { ok: false, why: `no ${p}` }
  try { execFileSync('unshare', ['-r', '-m', '/bin/true'], { stdio: ['ignore', 'ignore', 'pipe'], timeout: 10_000 }) } catch (err) {
    const said = String((err as { stderr?: Buffer }).stderr ?? '').trim() || (err as Error).message
    return { ok: false, why: `this environment has no unprivileged user and mount namespaces (unshare -r -m: ${said})` }
  }
  return { ok: true }
}

/** Where the stand-in is known not to run (a walnut-dev run container). */
export const standInKnownMissing = (): boolean => process.env.WALNUT_DEV === '1'

/** The title of the skipped test, and the printed line, in such a place. */
export const standInSkipTitle = (why: string): string => `SKIPPED, the sandbox stand-in cannot run in this walnut-dev run container (${why}): run it on the clouddev host`
