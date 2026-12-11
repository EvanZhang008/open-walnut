/**
 * One fixture server per worker slot, so a spec never reads or writes what a spec on another
 * worker is changing at the same time.
 *
 * Every spec used to run against ONE fixture server, from every worker at once. What that server
 * holds once (its task list, the Needs you counts, the Org page's threads and requests, ui prefs,
 * experimental flags, the panel count) was changed by another worker's spec in the middle of a
 * test: on CI about 50 tests failed both their tries in each full run and passed when run again
 * alone, a different 50 each run (2026-12-11, runs 48724643992 and 48765042525). The specs had
 * grown a lock per shared thing (fixture-lease.ts, server-holds.ts, panel-count-lock.ts), and each
 * new shared thing was the next failure. With a server per slot, a spec meets only the specs that
 * ran before it on its own slot, as in a run with one worker.
 *
 * The runner starts `fixtureServerPorts()`: PW_TEST_PORT and the ports after it, one per worker
 * (playwright.config.ts webServer). The slots share one Vite (fixture-front.ts): it serves the SPA
 * on every slot's port and sends that port's /api and /ws to the slot's own backend, a
 * test-server.ts on `apiPort()`. A Vite per slot compiled the SPA once per slot, 14 to 23 s of a
 * 4 core runner each (2026-12-11, run 48765042525), and four at once ran past the boot budget.
 * Playwright gives each worker process its slot
 * (TEST_PARALLEL_INDEX, set before the config loads there), and this module, the config's first
 * import, points that process's PW_TEST_PORT at its slot's server before any spec or helper reads
 * it. A worker started again after a failure takes the same slot, so the same server.
 *
 * PW_FIXTURE_SERVERS=1 keeps the one shared server. tests/scripts/fixture-port-guard.test.ts fails
 * for a browser test file that names the fixture's port as a number of its own.
 */

/** The first fixture server's port: PW_TEST_PORT as the person or CI set it, before a slot moved it. */
function basePort(): number {
  const base = process.env.PW_FIXTURE_BASE_PORT ?? process.env.PW_TEST_PORT ?? '3457'
  process.env.PW_FIXTURE_BASE_PORT = base
  return Number(base)
}

/** The workers a `--workers N`, `--workers=N`, `-j N` or `-jN` on the command line asks for. */
export function workersFromArgv(argv: string[]): number | undefined {
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!
    const m = /^(?:--workers=|-j)(\d+)$/.exec(a)
    const n = m ? m[1] : (a === '--workers' || a === '-j') ? argv[i + 1] : undefined
    if (n !== undefined && /^\d+$/.test(n)) return Number(n)
  }
  return undefined
}

/** How many fixture servers a run of `workers` workers (the config's) starts. */
export function fixtureServerCount(workers: number, argv: string[] = process.argv.slice(2), env: NodeJS.ProcessEnv = process.env): number {
  const set = Number(env.PW_FIXTURE_SERVERS)
  if (Number.isFinite(set) && set >= 1) return Math.floor(set)
  return Math.max(1, workersFromArgv(argv) ?? workers)
}

/**
 * The runner's side: the ports of the fixture servers to start. Their count goes in the
 * environment, which every worker process inherits.
 */
export function fixtureServerPorts(workers: number): number[] {
  const n = fixtureServerCount(workers)
  process.env.PW_FIXTURE_SERVERS = String(n)
  const base = basePort()
  return Array.from({ length: n }, (_, i) => base + i)
}

/** The port of worker slot `slot`'s fixture server, in a run of `servers` servers from `base`. */
export const slotPort = (base: number, servers: number, slot: number): number => base + (slot % Math.max(1, servers))

/** Where slot `slot`'s backend listens behind the shared front: the ports after the slots'. */
export const apiPort = (base: number, servers: number, slot: number): number => base + servers + slot

/** The front's routes, PW_FRONT_ROUTES: `<slot port>=<backend port>` for each slot, comma separated. */
export interface FrontRoute { port: number; backend: number }
export const frontRoutesSpec = (routes: FrontRoute[]): string => routes.map((r) => `${r.port}=${r.backend}`).join(',')
export function frontRoutes(spec: string): FrontRoute[] {
  return spec.split(',').filter(Boolean).map((pair) => {
    const m = /^(\d+)=(\d+)$/.exec(pair.trim())
    if (!m) throw new Error(`PW_FRONT_ROUTES: "${pair}" is not <slot port>=<backend port>`)
    return { port: Number(m[1]), backend: Number(m[2]) }
  })
}

/**
 * What the front sends to the slot's backend instead of to Vite: what the dev proxy sent
 * (web/vite.config.ts, and the fixture's Vite before it), every path starting /api or /ws,
 * matched as Vite matches a proxy key (a plain prefix).
 */
export const toBackend = (url: string | undefined): boolean => !!url && (url.startsWith('/api') || url.startsWith('/ws'))

/**
 * The headers a request to the backend carries, as the dev proxy restated them: Host is the
 * backend's (changeOrigin), and a page's own Origin becomes the backend's, the one origin the
 * server trusts without a credential (web/dev-proxy-origin.ts). Any other Origin passes unchanged.
 */
export function backendHeaders(headers: Record<string, string | string[] | undefined>, backend: number): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {}
  for (const [k, v] of Object.entries(headers)) if (v !== undefined) out[k] = v
  const host = headers.host
  const origin = headers.origin
  const target = `127.0.0.1:${backend}`
  if (typeof origin === 'string' && typeof host === 'string' && (origin === `http://${host}` || origin === `https://${host}`)) {
    out.origin = `http://${target}`
  }
  out.host = target
  return out
}

// A worker: its slot's server, before anything reads PW_TEST_PORT.
if (process.env.TEST_PARALLEL_INDEX !== undefined) {
  const servers = Number(process.env.PW_FIXTURE_SERVERS ?? '1')
  if (servers > 1) process.env.PW_TEST_PORT = String(slotPort(basePort(), servers, Number(process.env.TEST_PARALLEL_INDEX)))
}
