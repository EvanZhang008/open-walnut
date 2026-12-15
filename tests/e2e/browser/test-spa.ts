/**
 * The front end the browser specs run on: a build of this tree (`vite build` with the test hooks,
 * web/src/utils/test-hooks.ts), served by each slot's own fixture server as the product serves it.
 *
 * Until 2026-12-14 the specs ran on the Vite dev server, which hands the browser the console's
 * modules one by one: 3,052 module requests and 87 MB a page load. Chrome spends its time on each
 * module (parsing on its worker threads, its main thread, the browser process), so a page load
 * took 7 to 15 s on clouddev at a load of 75 and 26 to 70 s at 130 to 175, while the server sent
 * all of them in 2.5 to 4.6 s; a test that loads the page twice ran out of its 60 s, and a reload
 * took longer than the 30 s an Undo waits for its page (session-outline-rewind.spec.ts,
 * keyboard-triage.spec.ts). The build loads in 203 requests, 0.24 to 0.58 s at the same load.
 *
 * The runner builds it once, at config load (playwright.config.ts), before any fixture server
 * starts; a build of the same inputs is kept (node_modules/.cache/walnut-test-spa), so a run whose
 * web code did not change starts at once. What a build read is recorded beside it (every module
 * Rollup loaded and every file a module pulled in, and the config, page, lock and patch files),
 * with each file's hash: the build is reused only while every one of them is unchanged. A build
 * during which one of them changed is not kept. Each checkout keeps its own builds, so clones
 * that share one node_modules never serve each other's.
 *
 * PW_DEV_SPA=1 runs on the Vite dev server instead (fixture-front.ts, fixture-warm.ts), for a
 * person who wants hot reload while writing a spec. Specs that must run there are listed in
 * dev-spa-specs.ts (none today); tests/scripts/browser-spa-guard.test.ts keeps the rest off the
 * dev server's own URLs.
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { bunRuntime } from '../../helpers/bun-runtime.js'
import { TEST_HOOK_MARKERS, testHookFiles } from '../../../scripts/test-hook-markers.mjs'

export const REPO_ROOT = path.resolve(import.meta.dirname, '../../..')
const WEB = path.join(REPO_ROOT, 'web')
const CACHE = path.join(REPO_ROOT, 'node_modules', '.cache', 'walnut-test-spa',
  crypto.createHash('sha1').update(REPO_ROOT).digest('hex').slice(0, 12))
/** Written into each build: which tree it is of (fetched by a spec as /walnut-test-build.json). */
export const BUILD_STAMP = 'walnut-test-build.json'
/** Written beside each build's files by web/test-inputs.ts: every module the build read, and which chunk holds which. */
export const BUILD_INPUTS = '.walnut-test-inputs.json'
export const BUILD_CHUNKS = '.walnut-test-chunks.json'
const KEEP = 3
/** A build that reads fewer of web/src's modules than this did not record what it read. */
const MIN_MODULES = 200
const BUILD_TIMEOUT_MS = 15 * 60_000

/**
 * Files a build depends on besides the ones it read itself: the config, the page, the locks and
 * the patches of both package roots (what node_modules holds), web's env files and its public/.
 */
function configFiles(): string[] {
  const top = fs.readdirSync(WEB).filter((n) => /\.(ts|mts|js|mjs|json|html|lock|lockb)$/.test(n) || /^\.env/.test(n)).map((n) => path.join(WEB, n))
  const locks = ['package.json', 'bun.lock', 'bun.lockb'].map((n) => path.join(REPO_ROOT, n))
  return [...top, ...locks, ...walk(path.join(WEB, 'public')), ...walk(path.join(WEB, 'patches')), ...walk(path.join(REPO_ROOT, 'patches'))]
    .filter((f) => fs.existsSync(f))
}

function walk(dir: string): string[] {
  if (!fs.existsSync(dir)) return []
  const out: string[] = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...walk(p))
    else if (entry.isFile()) out.push(p)
  }
  return out
}

const hashOf = (file: string): string | null => {
  try { return crypto.createHash('sha1').update(fs.readFileSync(file)).digest('hex') } catch { return null }
}

/** A file's mtime, or null once another run removed it (they share the cache). */
const mtimeOf = (file: string): number | null => {
  try { return fs.statSync(file).mtimeMs } catch { return null }
}

const byNewest = (dirs: string[]): string[] => dirs
  .map((dir) => ({ dir, at: mtimeOf(dir) }))
  .filter((d): d is { dir: string; at: number } => d.at !== null)
  .sort((a, b) => b.at - a.at)
  .map((d) => d.dir)

export type BuildInputs = Record<string, string | null>

/** Whether every file a build read still has the content it had. */
export function inputsCurrent(inputs: BuildInputs): boolean {
  return Object.entries(inputs).every(([file, sha]) => hashOf(path.resolve(REPO_ROOT, file)) === sha)
}

function readInputs(dir: string): BuildInputs | null {
  try { return JSON.parse(fs.readFileSync(path.join(dir, BUILD_INPUTS), 'utf8')) as BuildInputs } catch { return null }
}

/** The newest kept build whose inputs are all unchanged, if any. */
export function currentBuild(): string | null {
  if (!fs.existsSync(CACHE)) return null
  const dirs = byNewest(fs.readdirSync(CACHE).filter((n) => /^b-\d+-\d+$/.test(n)).map((n) => path.join(CACHE, n))
    .filter((d) => fs.existsSync(path.join(d, 'index.html'))))
  for (const dir of dirs) {
    const inputs = readInputs(dir)
    if (inputs && inputsCurrent(inputs)) return dir
  }
  return null
}

/**
 * The environment a build runs in: the product's mode, whatever the caller's shell says (an
 * exported NODE_ENV or VITE_* would change what is built without changing any file it read).
 */
function buildEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {}
  for (const [k, v] of Object.entries(env)) if (!k.startsWith('VITE_')) out[k] = v
  return { ...out, NODE_ENV: 'production', WALNUT_TEST_HOOKS: '1', WALNUT_TEST_INPUTS_ROOT: REPO_ROOT }
}

/** Builds the front end of this tree with the test hooks into a new kept build; its directory. */
function build(attempt = 1): string {
  fs.mkdirSync(CACHE, { recursive: true })
  const name = `b-${Date.now()}-${process.pid}`
  const tmp = path.join(CACHE, `.${name}`)
  const started = Date.now()
  console.log('[test-spa] building the front end of this tree for the browser specs (web/, about 1 to 2 minutes)')
  const vite = [bunRuntime(), 'x', 'vite', 'build', '--outDir', tmp, '--emptyOutDir', '--logLevel', 'warn']
  // Vite may rerun itself in a child with a bigger heap (web/build-heap.ts): on Linux coreutils'
  // timeout ends the whole process group it starts, so a hung build leaves nothing running.
  const [cmd, ...args] = process.platform === 'linux'
    ? ['timeout', '--kill-after=15s', `${Math.round(BUILD_TIMEOUT_MS / 1000)}s`, ...vite]
    : vite
  const run = spawnSync(cmd!, args, {
    cwd: WEB,
    env: buildEnv(process.env),
    stdio: ['ignore', 'inherit', 'inherit'],
    timeout: BUILD_TIMEOUT_MS + 30_000,
    killSignal: 'SIGKILL',
  })
  if (run.status !== 0 || !fs.existsSync(path.join(tmp, 'index.html'))) {
    fs.rmSync(tmp, { recursive: true, force: true })
    throw new Error(`[test-spa] the front end build failed (exit ${run.status ?? run.signal}${run.error ? `, ${run.error.message}` : ''}): cd web && WALNUT_TEST_HOOKS=1 WALNUT_TEST_INPUTS_ROOT=$PWD/.. bun x vite build`)
  }
  const modules = readInputs(tmp)
  const fail = (why: string): never => {
    fs.rmSync(tmp, { recursive: true, force: true })
    throw new Error(`[test-spa] ${why}`)
  }
  if (!modules) fail(`the build wrote no ${BUILD_INPUTS}: web/vite.config.ts records it when WALNUT_TEST_HOOKS=1`)
  const read = Object.keys(modules!).filter((f) => f.startsWith(`web${path.sep}src${path.sep}`)).length
  if (read < MIN_MODULES) fail(`the build recorded ${read} of web/src's files as read (at least ${MIN_MODULES} expected): web/test-inputs.ts did not see its modules`)
  // The hooks the specs use are in it: a hook renamed without scripts/test-hook-markers.mjs would
  // let a release with hooks pass check-publish.mjs.
  const named = new Set(testHookFiles(tmp).flatMap((f: { hooks: string[] }) => f.hooks))
  const unnamed = TEST_HOOK_MARKERS.filter((m: string) => !named.has(m))
  if (unnamed.length) fail(`the build with the test hooks does not name ${unnamed.join(', ')}: update scripts/test-hook-markers.mjs`)
  const inputs: BuildInputs = { ...modules! }
  for (const file of configFiles()) inputs[path.relative(REPO_ROOT, file)] = hashOf(file)
  // A file saved while the build ran is recorded as it is now, but the build may hold what it was:
  // such a build is never kept (another run would take it for current). Built again once.
  // Only a time within the build counts: a file dated ahead of this clock (copied with its times
  // from another machine) was not saved during it.
  const ended = Date.now()
  const changed = Object.keys(inputs).filter((f) => {
    const at = mtimeOf(path.resolve(REPO_ROOT, f))
    return at !== null && at >= started && at <= ended
  })
  if (changed.length) {
    fs.rmSync(tmp, { recursive: true, force: true })
    if (attempt >= 2) throw new Error(`[test-spa] ${changed.length} of the front end's files changed while it was built, twice (${changed.slice(0, 3).join(', ')}): run again once the edits stop`)
    console.log(`[test-spa] ${changed.slice(0, 3).join(', ')} changed while the front end was built: building it again`)
    return build(attempt + 1)
  }
  fs.writeFileSync(path.join(tmp, BUILD_INPUTS), JSON.stringify(inputs))
  fs.writeFileSync(path.join(tmp, BUILD_STAMP), JSON.stringify({ root: REPO_ROOT, build: name }))
  linkDownloads(tmp)
  const dir = path.join(CACHE, name)
  fs.renameSync(tmp, dir)
  prune(dir)
  console.log(`[test-spa] built in ${Math.round((Date.now() - started) / 1000)} s: ${path.relative(REPO_ROOT, dir)}`)
  return dir
}

/**
 * The rest of what the product's static folder holds besides the front end: the browser
 * extension's zips (`downloads/`, scripts/build-extension.mjs), which `web:build` writes into
 * dist/web/static and a spec may build there itself (extension-setup.spec.ts). The build links to
 * that folder, as the dev server's static folder is it, so the server finds them in both modes.
 */
function linkDownloads(dir: string): void {
  // Another run reusing the same build may make it at the same moment: one made is all it needs.
  try { fs.symlinkSync(path.join(REPO_ROOT, 'dist', 'web', 'static', 'downloads'), path.join(dir, 'downloads')) } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err
  }
}

/** Keeps the newest KEEP builds; a half-written one older than an hour goes too. */
function prune(keep: string): void {
  const all = fs.readdirSync(CACHE).map((n) => path.join(CACHE, n))
  const done = byNewest(all.filter((d) => /\/b-\d+-\d+$/.test(d)))
  for (const old of done.slice(KEEP)) if (old !== keep) fs.rmSync(old, { recursive: true, force: true })
  for (const half of all.filter((d) => /\/\.b-\d+-\d+$/.test(d))) {
    const at = mtimeOf(half)
    if (at !== null && Date.now() - at > 3_600_000) fs.rmSync(half, { recursive: true, force: true })
  }
}

/** Which front end this run's specs meet. */
export type SpaMode = 'built' | 'dev'
export const spaMode = (env: NodeJS.ProcessEnv = process.env): SpaMode => (env.PW_DEV_SPA === '1' ? 'dev' : 'built')

/**
 * The runner's side, at config load: make sure the build is there and point the fixture servers
 * and the workers at it (PW_BUILT_SPA, WALNUT_WEB_STATIC_DIR). A worker, a `--list` and a dev
 * server run build nothing; a caller that names its own build (PW_BUILT_SPA=1 with
 * WALNUT_WEB_STATIC_DIR before the config loads: the nightly bundle checks, agent-text.config.ts)
 * keeps it.
 */
export function prepareTestSpa(argv: string[] = process.argv, env: NodeJS.ProcessEnv = process.env): void {
  if (env.PW_BUILT_SPA === '1' && env.WALNUT_WEB_STATIC_DIR) return
  if (spaMode(env) === 'dev') { delete env.PW_BUILT_SPA; return }
  // Only the runner of a `playwright test` builds: not its workers, a `--list` or `--help`, or a
  // vitest file that reads the config (browser-spec-ratchets).
  const asks = (flag: string) => argv.some((a) => a === flag || a.startsWith(`${flag}=`))
  if (env.TEST_WORKER_INDEX !== undefined || env.VITEST || !argv.includes('test') || asks('--list') || asks('--help') || argv.includes('-h')) return
  const kept = currentBuild()
  // A reused build is the newest again, so pruning keeps it.
  if (kept) fs.utimesSync(kept, new Date(), new Date())
  const dir = kept ?? build()
  // A build kept from before the link was made gets it too.
  linkDownloads(dir)
  if (kept) console.log(`[test-spa] this tree's front end is built already: ${path.relative(REPO_ROOT, kept)}`)
  env.PW_BUILT_SPA = '1'
  env.WALNUT_WEB_STATIC_DIR = dir
}

/** The build this run serves, when it is one of ours (null on the dev server or a caller's own build). */
export function servedBuildDir(env: NodeJS.ProcessEnv = process.env): string | null {
  const dir = env.PW_BUILT_SPA === '1' ? env.WALNUT_WEB_STATIC_DIR : undefined
  return dir && fs.existsSync(path.join(dir, BUILD_STAMP)) ? dir : null
}

/**
 * The address the page fetches a source module's code from: the module itself on the dev server,
 * the chunk holding it in a build (web/test-inputs.ts). A spec reads which screens a window fetched by it.
 */
export function moduleUrl(source: string, env: NodeJS.ProcessEnv = process.env): string {
  if (env.PW_BUILT_SPA !== '1') return source
  const dir = env.WALNUT_WEB_STATIC_DIR
  if (!dir) throw new Error('moduleUrl: PW_BUILT_SPA=1 without WALNUT_WEB_STATIC_DIR')
  const chunks = JSON.parse(fs.readFileSync(path.join(dir, BUILD_CHUNKS), 'utf8')) as Record<string, string>
  const file = chunks[source]
  if (!file) throw new Error(`moduleUrl: no chunk of the build at ${dir} holds ${source}`)
  return `/${file}`
}

/**
 * Whether the fixture server at `base` serves this tree's front end as it is now: on a build, the
 * build it serves is this run's and none of what it read changed since; on the dev server, the
 * source module `devModule` answers with text holding `devMarker` (a fixture server another
 * checkout left running is reused as it is, playwright.config.ts reuseExistingServer).
 */
export async function servesThisTree(
  request: { get(url: string): Promise<{ ok(): boolean; status(): number; text(): Promise<string> }> },
  base: string,
  dev: { module: string; marker?: string },
): Promise<{ ok: boolean; why: string }> {
  if (spaMode() === 'dev') {
    const res = await request.get(`${base}${dev.module}`)
    const text = res.ok() ? await res.text() : ''
    const ok = res.status() === 200 && (dev.marker === undefined || text.includes(dev.marker))
    return { ok, why: ok ? '' : `the dev server at ${base} does not serve this tree's ${dev.module}` }
  }
  const res = await request.get(`${base}/${BUILD_STAMP}`)
  let stamp: { root?: string; build?: string } = {}
  // A server that is not on a build of ours answers its page (200, HTML) for that address.
  try { if (res.ok()) stamp = JSON.parse(await res.text()) } catch { stamp = {} }
  const dir = servedBuildDir()
  if (stamp.root !== REPO_ROOT || !dir || stamp.build !== path.basename(dir)) {
    return { ok: false, why: `the fixture server at ${base} serves a build of ${stamp.root ?? 'another tree'} (${stamp.build ?? 'no stamp'}), not this run's (scripts/pw-cleanup.sh status)` }
  }
  const inputs = readInputs(dir)
  // The module the spec is about is in it, as the dev check asks for it by name.
  const own = path.join('web', ...dev.module.split('/').filter(Boolean))
  if (!inputs || !(own in inputs)) return { ok: false, why: `the build at ${dir} holds no ${own}` }
  if (!inputsCurrent(inputs)) return { ok: false, why: `the build at ${dir} is older than this tree's code: a file it read changed after the run started` }
  return { ok: true, why: '' }
}
