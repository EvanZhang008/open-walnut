/**
 * Which runtime dir (WALNUT_DAEMON_DIR) a test worker runs in. Pure, so the
 * rule is testable without loading the harness (runtime-dir-isolation.ts
 * applies it inside every worker; global-setup.ts sweeps what it leaves).
 *
 * Every worker gets a dir named for its own pid, whatever it inherited:
 *   - nothing, or the production default  → `<tmpdir>/<prefix><pid>`
 *   - the runner's (or another worker's) harness dir → `<tmpdir>/<prefix><pid>`
 *   - a dir the caller chose (CI sets one per job) → `<chosen>/<prefix><pid>`
 *
 * Never a shared one: a local daemon is found through the port file in this
 * dir, so two workers sharing it let one test file's server adopt the daemon
 * another file's server spawned, with that file's env (2026-10-02).
 */
import path from 'node:path'
import { accountInfo } from '../../src/lib/account.js'

/** The production runtime dir in /tmp: the server's log dir, and the daemon's dir on an older install. */
export const PROD_RUNTIME_DIR = '/tmp/open-walnut' // safe: comparison only

/**
 * The production daemon dirs: the one above and `<home>/.cache/open-walnut` (src/lib/daemon-dir.ts),
 * by $HOME and by the account's own home. A daemon hands its dir to every session it starts, so a
 * test run inside a Walnut session inherits one of them as WALNUT_DAEMON_DIR.
 */
export function productionRuntimeDirs(homes: Array<string | undefined> = [process.env.HOME, accountHome()]): string[] {
  return [PROD_RUNTIME_DIR, ...absoluteHomes(homes).map((h) => path.join(h, '.cache', 'open-walnut'))]
}

/** The account homes given, absolute and each once. */
function absoluteHomes(homes: Array<string | undefined>): string[] {
  return [...new Set(homes.filter((h): h is string => !!h && path.isAbsolute(h)))]
}

function accountHome(): string | undefined {
  // accountInfo(): bun's os.userInfo().homedir answers $HOME, the faked one (src/lib/account.ts).
  try { return accountInfo().homedir } catch { return undefined }
}

/** Marks a dir this harness created; the rest of the name is the owner's pid. */
export const RUNTIME_DIR_PREFIX = 'open-walnut-test-runtime-'

export function pointsAtProductionRuntime(dir: string | undefined, prodDirs: string[] = productionRuntimeDirs()): boolean {
  if (!dir) return true
  const resolved = path.resolve(dir)
  return prodDirs.some((prod) => resolved === prod || resolved.startsWith(prod + path.sep))
}

/** A dir the caller chose for the run: not the production default, not one this harness made. */
export function isCallerChosenRuntime(dir: string | undefined): dir is string {
  return !pointsAtProductionRuntime(dir) && !path.basename(dir!).startsWith(RUNTIME_DIR_PREFIX)
}

/** The dir a worker with `pid` must switch to, or null when `current` is already its own. */
export function workerRuntimeDir(current: string | undefined, pid: number, tmpdir: string): string | null {
  const ours = `${RUNTIME_DIR_PREFIX}${pid}`
  if (current && !pointsAtProductionRuntime(current) && path.basename(current) === ours) return null
  return path.join(isCallerChosenRuntime(current) ? current : tmpdir, ours)
}

/**
 * Which data home (OPEN_WALNUT_HOME) a test process runs in: always one named for its own
 * pid (`<prefix><pid>-home`), whatever it inherited:
 *   - nothing, the production home (`~/.open-walnut` or under it), or the fixed home every run
 *     on a machine shared before (LEGACY_SHARED_TEST_HOME) → `<tmpdir>/<prefix><pid>-home`
 *   - a home this harness made for the runner or another worker → one beside it
 *   - a home the caller chose → `<chosen>/<prefix><pid>-home`, never the chosen dir itself
 *
 * Never a shared one: the data home keeps state across server restarts on purpose (the update
 * hold clocks in cache/acp-upgrade-hold.json, model windows, update records), so a home shared
 * by every run let one run's clocks steer the next run's updates (2026-12-11:
 * tests/providers/daemon-net-update.test.ts passed, then failed 19 tests on an immediate second
 * run, reading the busy refusal clock the first run left). A caller's dir may be a live
 * server's data dir (src/core/host-server/replica-run.ts sets one for its processes): a test
 * writes only in a subdir of its own there.
 */
export const DATA_HOME_SUFFIX = '-home'

/** The fixed home global-setup.ts gave every run on a machine until 2026-12-11. */
export const LEGACY_SHARED_TEST_HOME = 'open-walnut-test-global'

const HARNESS_HOME = new RegExp(`^${escapeRegExp(RUNTIME_DIR_PREFIX)}\\d+${escapeRegExp(DATA_HOME_SUFFIX)}$`)

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** The data home this harness makes for the process with `pid`, in `root`. */
export function harnessDataHome(pid: number, root: string): string {
  return path.join(root, `${RUNTIME_DIR_PREFIX}${pid}${DATA_HOME_SUFFIX}`)
}

/** A home this harness made (for any pid), or the legacy shared one: never a caller's own choice. */
export function isHarnessDataHome(dir: string): boolean {
  const base = path.basename(path.resolve(dir))
  return base === LEGACY_SHARED_TEST_HOME || HARNESS_HOME.test(base)
}

/** The production data homes: `<home>/.open-walnut`, by $HOME and by the account's own home. */
export function productionDataHomes(homes: Array<string | undefined> = [process.env.HOME, accountHome()]): string[] {
  return absoluteHomes(homes).map((h) => path.join(h, '.open-walnut')) // safe: production-path (comparison only)
}

/** The data home a test process with `pid` must switch to, or null when `current` is already its own. */
export function processDataHome(current: string | undefined, pid: number, tmpdir: string, prodHomes: string[] = productionDataHomes()): string | null {
  // Same test as for the runtime dir: the dir itself or anything under one of the production dirs.
  if (!current || pointsAtProductionRuntime(current, prodHomes)) return harnessDataHome(pid, tmpdir)
  const resolved = path.resolve(current)
  const own = path.basename(resolved) === `${RUNTIME_DIR_PREFIX}${pid}${DATA_HOME_SUFFIX}`
  if (own) return null
  if (path.basename(resolved) === LEGACY_SHARED_TEST_HOME) return harnessDataHome(pid, tmpdir)
  return harnessDataHome(pid, isHarnessDataHome(resolved) ? path.dirname(resolved) : resolved)
}
