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
 * Rollup loaded, and the config, page and lock files), with each file's hash: the build is reused
 * only while every one of them is unchanged.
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

export const REPO_ROOT = path.resolve(import.meta.dirname, '../../..')
const WEB = path.join(REPO_ROOT, 'web')
const CACHE = path.join(REPO_ROOT, 'node_modules', '.cache', 'walnut-test-spa')
/** Written into each build: which tree it is of (fetched by a spec as /walnut-test-build.json). */
export const BUILD_STAMP = 'walnut-test-build.json'
/** Written beside each build's files by web/test-inputs.ts: every module the build read, and which chunk holds which. */
export const BUILD_INPUTS = '.walnut-test-inputs.json'
export const BUILD_CHUNKS = '.walnut-test-chunks.json'
const KEEP = 3

/** Files a build depends on besides the modules it loaded: the config, the page, the locks. */
function configFiles(): string[] {
  const top = fs.readdirSync(WEB).filter((n) => /\.(ts|mts|js|mjs|json|html)$/.test(n)).map((n) => path.join(WEB, n))
  const locks = ['package.json', 'bun.lock', 'bun.lockb'].map((n) => path.join(REPO_ROOT, n))
  return [...top, ...locks, ...walk(path.join(WEB, 'public'))].filter((f) => fs.existsSync(f))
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
  const dirs = fs.readdirSync(CACHE).filter((n) => /^b-\d+-\d+$/.test(n)).map((n) => path.join(CACHE, n))
    .filter((d) => fs.existsSync(path.join(d, 'index.html')))
    .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)
  for (const dir of dirs) {
    const inputs = readInputs(dir)
    if (inputs && inputsCurrent(inputs)) return dir
  }
  return null
}

/** Builds the front end of this tree with the test hooks into a new kept build; its directory. */
function build(): string {
  fs.mkdirSync(CACHE, { recursive: true })
  const name = `b-${Date.now()}-${process.pid}`
  const tmp = path.join(CACHE, `.${name}`)
  const started = Date.now()
  console.log('[test-spa] building the front end of this tree for the browser specs (web/, about 1 to 2 minutes)')
  const run = spawnSync(bunRuntime(), ['x', 'vite', 'build', '--outDir', tmp, '--emptyOutDir', '--logLevel', 'warn'], {
    cwd: WEB,
    env: { ...process.env, WALNUT_TEST_HOOKS: '1', WALNUT_TEST_INPUTS_ROOT: REPO_ROOT },
    stdio: ['ignore', 'inherit', 'inherit'],
  })
  if (run.status !== 0 || !fs.existsSync(path.join(tmp, 'index.html'))) {
    fs.rmSync(tmp, { recursive: true, force: true })
    throw new Error(`[test-spa] the front end build failed (exit ${run.status ?? run.signal}): cd web && WALNUT_TEST_HOOKS=1 bun x vite build`)
  }
  const modules = readInputs(tmp)
  if (!modules) throw new Error(`[test-spa] the build wrote no ${BUILD_INPUTS}: web/vite.config.ts records it when WALNUT_TEST_HOOKS=1`)
  const inputs: BuildInputs = { ...modules }
  for (const file of configFiles()) inputs[path.relative(REPO_ROOT, file)] = hashOf(file)
  fs.writeFileSync(path.join(tmp, BUILD_INPUTS), JSON.stringify(inputs))
  fs.writeFileSync(path.join(tmp, BUILD_STAMP), JSON.stringify({ root: REPO_ROOT, build: name }))
  const dir = path.join(CACHE, name)
  fs.renameSync(tmp, dir)
  prune(dir)
  console.log(`[test-spa] built in ${Math.round((Date.now() - started) / 1000)} s: ${path.relative(REPO_ROOT, dir)}`)
  return dir
}

/** Keeps the newest KEEP builds; a half-written one older than an hour goes too. */
function prune(keep: string): void {
  const all = fs.readdirSync(CACHE).map((n) => path.join(CACHE, n))
  const done = all.filter((d) => /\/b-\d+-\d+$/.test(d)).sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)
  for (const old of done.slice(KEEP)) if (old !== keep) fs.rmSync(old, { recursive: true, force: true })
  for (const half of all.filter((d) => /\/\.b-\d+-\d+$/.test(d))) {
    if (Date.now() - fs.statSync(half).mtimeMs > 3_600_000) fs.rmSync(half, { recursive: true, force: true })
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
  if (spaMode(env) === 'dev') { delete env.PW_BUILT_SPA; return }
  if (env.PW_BUILT_SPA === '1' && env.WALNUT_WEB_STATIC_DIR) return
  // Only the runner of a `playwright test` builds: not its workers, a `--list`, or a vitest file
  // that reads the config (browser-spec-ratchets).
  if (env.TEST_WORKER_INDEX !== undefined || env.VITEST || !argv.includes('test') || argv.includes('--list')) return
  const kept = currentBuild()
  // A reused build is the newest again, so pruning keeps it.
  if (kept) fs.utimesSync(kept, new Date(), new Date())
  const dir = kept ?? build()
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
  const stamp = res.ok() ? JSON.parse(await res.text()) as { root?: string; build?: string } : {}
  const dir = servedBuildDir()
  if (stamp.root !== REPO_ROOT || !dir || stamp.build !== path.basename(dir)) {
    return { ok: false, why: `the fixture server at ${base} serves a build of ${stamp.root ?? 'another tree'} (${stamp.build ?? 'no stamp'}), not this run's (scripts/pw-cleanup.sh status)` }
  }
  const inputs = readInputs(dir)
  if (!inputs || !inputsCurrent(inputs)) return { ok: false, why: `the build at ${dir} is older than this tree's code` }
  return { ok: true, why: '' }
}
