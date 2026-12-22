/**
 * When the npm packages of an external .ts plugin's server bundle are evaluated
 * (the bundle: integration-loader.ts bundleExternalPlugin; its files:
 * plugin-bundle-files.ts; what its files import, and its gate file: plugin-bundle-gate.ts).
 *
 * Evaluating a package holds the loop for the package's whole module graph, and a file
 * that imports twenty of them evaluates them in one turn (the stall of 2026-11-29). So no
 * file of a bundle is imported before the packages its static imports reach were
 * evaluated, one per turn:
 *  - before the entry: the packages the entry's static graph imports;
 *  - before a file a dynamic import names: the packages that file's static graph imports
 *    and nothing evaluated yet (the import asks the bundle's gate first).
 *
 * Until 2026-12-17 every package any file imported was evaluated before the entry. A
 * plugin that imports Walnut's core carries most of src/ behind dynamic imports its start
 * never runs (the dev-host fixture, a plugin importing the config and the task manager:
 * 29 packages, 2 of them in the entry's static graph), so every start held the loop for
 * packages nothing had asked for: a web framework, cloud and model SDKs. In a compiled
 * build they are second copies besides: the server's own are inside its file, the
 * bundle's are read from the node_modules beside it.
 *
 * One package at a time in the whole process, each after a turn of the loop, and once:
 * two bundles in one directory (each in a folder of its own there) resolve a package to the
 * same module. "Once" is kept here (`attempts`, by that directory and package) and by the runtime's module cache, not by the
 * gate file: the gate only says which packages come before which file. A chunk's
 * `import("./<stem>-warm.mjs")` gets the module this process attached its warm-up to (one
 * file, so one module, also when the entry was imported under a query); a gate nothing
 * attached answers nothing and the chunk is imported as it was written.
 *
 * Once the entry is imported the rest follow in the background (warmBundleRest): file by
 * file, the packages an import of that file would wait for. Left to the first use, a
 * chunk's packages hold the loop while someone waits on that use (on the dev-host fixture
 * a model SDK: about 0.2 s before the first model call). The background evaluates one
 * package at a time, each after a pause in which no package was being evaluated and with
 * the app quiet: no request of it in flight, none started or ended for APP_IDLE_MS
 * (core/background-turns.ts). Its holds come in the seconds after a start, when the person
 * may well be clicking (the dev-host fixture: 27 packages, the longest 0.18 s), and a
 * request that arrives in one waits it out. It has no deadline: while the app is never
 * quiet that long it evaluates nothing, and a chunk imported first asks the gate and gets
 * its packages at once, as before the background existed. It stops for good when the
 * plugin is disposed, when a leader switch's stop began (also when the switch is then
 * undone: the rest are left to the imports until the next start) and when the server
 * stopped while it waited for its turn after a wake, and its pauses keep no process alive.
 *
 * A bundle in which some file imports a package only for its effect (`import"pkg";`: a
 * polyfill, a loader of the environment) has a background only if every such package was
 * asked for by the time the entry is imported (the entry's own are, before the entry).
 * Another package may need what that one does, and a package evaluated without it can
 * fail for good (an ES module's failed evaluation is kept): the background would take them
 * in an order no import of the plugin's takes. So that bundle's packages come only before
 * a file an import asks for, in the import's own order, and the one imported for its
 * effect never for a chunk nothing imports. Known limit: that is looked at once, when the
 * entry is in. A bundle whose polyfill is in a chunk has no background for that whole
 * load, also once that chunk was imported: each chunk's packages wait for its first import.
 *
 * A bundle that names its own files in a form the build did not read (BundleGraph.unread:
 * a Bun that writes its imports another way) has a graph that misses edges, and such a
 * graph gives no order. With a package imported only for its effect in it, no package is
 * evaluated ahead at all: no gate is attached, so the entry and every chunk import as they
 * were written, each package with the file that imports it (the one-turn hold of
 * 2026-11-29 is back for that bundle, and a warn line says so). With none, every package
 * is evaluated before the entry, as before 2026-12-17.
 *
 * What the code of a plugin can notice:
 *  - the packages before a file come in the order of its statements. Bun alone takes a
 *    CommonJS package ahead of an ES module package the file names before it
 *    (plugin-bundle-gate.ts): here a package that needs at load what an earlier-named
 *    one does finds it done;
 *  - the packages before a file are all evaluated before the code of any file of the
 *    bundle it imports, also of one its statements name before the package: a package
 *    that reads at load what such a file's code sets (a setup module Bun moved to a
 *    shared chunk) sees it unset;
 *  - a dynamic import of a file starts after the packages still to be evaluated before it,
 *    so of two imports nothing awaits (`void import(a); void import(b)`) the one with none
 *    left can run first;
 *  - a package the background evaluates is evaluated before the plugin's code imported the
 *    file that names it, after the entry's own. One that reads at load what the plugin's
 *    code sets later sees it unset (so did every package before 2026-12-17: all of them
 *    were evaluated before the entry);
 *  - an import that needs a package waits in the one line. Behind a package of the
 *    background whose top level is waiting (a read, a request: the loop is free), it waits
 *    until that one ends, at most to its budget (WARM_BUDGET_MS), then goes on.
 */

import path from 'node:path'
import { setAwakeTimeout, type AwakeTimer } from '../../lib/awake-deadline.js'
import { homeWritesStopped } from '../../lib/leader-clocks.js'
import { sleepLedgerMonoNow } from '../../lib/sleep-ledger.js'
import { createSubsystemLogger } from '../../logging/index.js'
import { APP_IDLE_MS, appRequestQuietMs, backgroundTurn, type ReleaseTurn } from '../background-turns.js'
import { bundlesDirOf } from './plugin-bundle-files.js'
import { GATE_SUFFIX, packagesBehind, type BundleGraph, type GateModule } from './plugin-bundle-gate.js'

const log = createSubsystemLogger('plugin-loader')

/** A package whose evaluation took this long or longer is named in the warm-up's result and log line. */
export const SLOW_PACKAGE_MS = 100

export interface WarmResult {
  packages: number; failed: number; skipped: number
  /**
   * The packages that took SLOW_PACKAGE_MS or longer, slowest first (absent when none did): from
   * the import's start to its end, so its file reads count too. Evaluating a package holds the
   * loop for its whole module graph, and the stall record of such a hold names no file outside
   * the bundle, so the package is named here.
   */
  slow?: Array<{ package: string; ms: number }>
}

/**
 * How long one warm-up may take, and one package, in time this machine was awake (a sleep
 * is none of either's time: lib/awake-deadline.ts). The entry's runs before the plugin code
 * deadline starts (the entry's evaluation, integration-loader.ts), so a loop that is slow
 * to come back between packages cannot time the plugin out; past this the rest are left
 * to the file that imports them. A package still being evaluated past it (one that waits at
 * its top level: one that held the loop that long would keep the timer from firing) is said
 * once and never waited for again: every warm-up goes past it as past one that threw, the
 * next package may be evaluated while it still waits, and the file that imports it waits
 * for it itself, as any import does. A warm-up an import waits for has the same budget from
 * its own start, so the first import to meet such a package gives up a moment before the
 * package is given up on, and says so; the next one goes past it.
 */
export const WARM_BUDGET_MS = 30_000

/**
 * The pause before each package the background evaluates. The loop is free that long
 * between two of them (the dev-host fixture's 27 packages: through 7.5 to 8.5 s after the
 * entry).
 */
export const BACKGROUND_GAP_MS = 250

/**
 * The background takes a turn of the loop after this many files in a row with nothing left
 * to evaluate: looking at a file is a few microseconds, and a bundle has thousands (the
 * dev-host fixture's 3,389 in one go: 11 to 31 ms of CPU, one hold).
 */
export const BACKGROUND_FILES_PER_TURN = 256

const nextTurn = () => new Promise<void>((resolve) => setImmediate(resolve))
/** A wait that keeps no process alive. */
const backgroundGap = () => new Promise<void>((resolve) => { const timer = setTimeout(resolve, BACKGROUND_GAP_MS); timer.unref?.() })
let pauseOfNewBundles: () => Promise<void> = backgroundGap

/** What a wait given up on answers. */
const PAST_DEADLINE = Symbol('past its deadline')

/**
 * `work`, or PAST_DEADLINE once `ms` passed with this machine awake (the work goes on
 * unwatched). A timer armed before a sleep fires at the wake, however little of its time
 * passed awake: this one then waits for the rest of it.
 */
function within<T>(work: Promise<T>, ms: number): Promise<T | typeof PAST_DEADLINE> {
  let timer: AwakeTimer | undefined
  return Promise.race([
    work,
    new Promise<typeof PAST_DEADLINE>((resolve) => { timer = setAwakeTimeout(() => resolve(PAST_DEADLINE), Math.max(0, ms)).unref() }),
  ]).finally(() => timer?.clear())
}

export interface WarmOptions {
  /** The plugin the bundle is of: what bundleWarmUpMs counts its waits under. */
  plugin?: string
  yieldTurn?: () => Promise<void>; budgetMs?: number
  /** The clock of the budgets and of every duration: time this machine was awake. */
  now?: () => number
  /** The pause before each package the background evaluates (BACKGROUND_GAP_MS on a timer). */
  pause?: () => Promise<void>
}

/**
 * A bundle whose gate this process attached: what its warm-ups know of it. The gate's `ask`
 * holds it for as long as the runtime keeps the gate module, which is the life of the
 * process (so one per load of a split bundle, as the module cache keeps the gate's own
 * graph and every chunk that was imported): a chunk of an old load still asks its gate.
 */
interface OpenBundle {
  stem: string
  plugin: string
  /** The directory its packages resolve from. */
  dir: string
  graph: BundleGraph
  packages: Array<() => Promise<unknown>>
  keyAt: Map<string, number>
  /** Per file: 1 once every package its static graph reaches was evaluated (or threw): an import of it has nothing to wait for. */
  cleared: Uint8Array
  /** The fallback of a bundle whose imports could not all be read and that imports no package only for its effect: every package before the entry. */
  everything: boolean
  yieldTurn: () => Promise<void>
  now: () => number
  budgetMs: number
  pause: () => Promise<void>
  /** The background of this bundle, once started; `stopped`: it evaluates no further package. */
  rest?: Promise<void>
  stopped: boolean
  /** How many of the background's pauses ended with the app in use (so with no package). */
  appBusy: number
}

/**
 * How one package's evaluation ended. `unfinished`: it was still being evaluated at its
 * budget. Null: its turn came after the time of every warm-up that asked for it.
 */
type Attempt = { evaluated: boolean; ms: number; unfinished?: true } | null

/** One package's evaluation, and until when (on `now`) a warm-up that asked for it still waits. */
interface Asked { result: Promise<Attempt>; now: () => number; until: number }

/** `<directory>\0<package>` -> its one evaluation in this process, running or over. */
const attempts = new Map<string, Asked>()
const attemptKey = (open: OpenBundle, index: number): string => `${open.dir}\0${open.graph.names[index]}`
/** The evaluation every next one waits for: one package at a time, whatever bundle asks. */
let last: Promise<unknown> = Promise.resolve()
/**
 * The evaluations asked for and not over, and a count that moves when one is asked for or
 * ends: what the background reads to know a pause was quiet. Counts, not times: two events
 * inside one tick of a clock would read as none.
 */
let pending = 0
let moves = 0
/** Tests reset the counts above: an evaluation from before a reset moves none of them. */
let epoch = 0

/**
 * The one evaluation of a package, asked for by a warm-up with `leftMs` of its time left
 * (the background: no end). One asked for again waits as long as its latest asker does.
 */
function evaluateOnce(open: OpenBundle, index: number, leftMs: number): { attempt: Promise<Attempt>; ours: boolean } {
  const key = attemptKey(open, index)
  const running = attempts.get(key)
  if (running) {
    running.until = Math.max(running.until, running.now() + leftMs)
    return { attempt: running.result, ours: false }
  }
  const born = epoch
  pending++
  moves++
  const asked: Asked = { now: open.now, until: open.now() + leftMs, result: Promise.resolve(null) }
  asked.result = last.then(async (): Promise<Attempt> => {
    await open.yieldTurn()
    const from = open.now()
    if (from >= asked.until) { attempts.delete(key); return null }
    // A package that throws is left for the file that imports it, which reports it as before.
    const ended = await within(open.packages[index]!().then(() => true, () => false), open.budgetMs)
    const ms = Math.round(open.now() - from)
    if (ended !== PAST_DEADLINE) return { evaluated: ended, ms }
    log.warn('plugin bundles: a package was still being evaluated at its budget, the warm-up goes on without it', {
      entry: `${open.stem}.mjs`, package: open.graph.names[index], budgetMs: open.budgetMs,
    })
    return { evaluated: false, ms, unfinished: true }
  }).catch((): Attempt => { attempts.delete(key); return null }).finally(() => { if (born === epoch) { pending--; moves++ } })
  attempts.set(key, asked)
  last = asked.result
  return { attempt: asked.result, ours: true }
}

/** Per plugin: how long its code has waited on the warm-up, and the waits under way (on `now`, from `since`). */
interface Waited { ms: number; waiting: number; since: number; now: () => number }
const waited = new Map<string, Waited>()

function waitBegins(open: OpenBundle): Waited {
  let wait = waited.get(open.plugin)
  if (!wait) waited.set(open.plugin, wait = { ms: 0, waiting: 0, since: 0, now: open.now })
  if (wait.waiting++ === 0) { wait.now = open.now; wait.since = open.now() }
  return wait
}

function waitEnds(wait: Waited): void {
  if (--wait.waiting === 0) wait.ms += wait.now() - wait.since
}

/**
 * How long the bundles of `plugin` have waited on their packages, in ms this machine was
 * awake: each warm-up an import of one of its files waited for, from its start to its end
 * (its place in the line behind other bundles' packages and the turn before each package
 * included, two at once counted once), and each package its background evaluated. The
 * plugin code deadline (integration-loader.ts) does not count it: that is not the plugin's
 * code. Not in it: the background's pauses, a sleep, and what other plugins' bundles
 * waited (a package of theirs that holds the loop is, to this plugin, like any other work
 * of the server).
 */
export function bundleWarmUpMs(plugin: string): number {
  const wait = waited.get(plugin)
  return wait ? wait.ms + (wait.waiting > 0 ? wait.now() - wait.since : 0) : 0
}

/** True while bundleWarmUpMs(plugin) is growing: an import of the plugin's waits on its packages, or its background evaluates one. */
export function bundleWarmUpUnderWay(plugin: string): boolean {
  return (waited.get(plugin)?.waiting ?? 0) > 0
}

/** The app asked nothing of the server for APP_IDLE_MS: no request of it in flight, none started or ended. */
const appQuiet = (): boolean => appRequestQuietMs() >= APP_IDLE_MS

/**
 * Before a package the background evaluates: a pause in which no package was being
 * evaluated (an import's packages go first, and the loop is free between two) and at whose
 * end the app is quiet (a package holds the loop, and a request of the person's that meets
 * the hold waits it out), then its turn after a wake, taken only if both still hold once
 * it is granted. It waits for the quiet as long as it takes, a pause at a time: nobody
 * waits for the background, and a chunk imported meanwhile gets its packages from its own
 * import. Null: the background is over (the plugin was disposed, a leader switch's stop
 * began, the server stopped while it waited for its turn).
 */
async function backgroundGo(open: OpenBundle): Promise<ReleaseTurn | null> {
  for (;;) {
    const seen = moves
    await open.pause()
    if (open.stopped || homeWritesStopped()) return null
    if (pending === 0 && moves === seen) {
      if (!appQuiet()) { open.appBusy++; continue }
      const turn = backgroundTurn('plugin-packages')
      const release = typeof turn === 'function' ? turn : await turn
      if (!release || open.stopped || homeWritesStopped()) { release?.(); return null }
      if (pending === 0 && moves === seen && appQuiet()) return release
      // An import asked for a package, or the app a request, while this waited in a wake window: its turn goes back.
      release()
      if (pending === 0 && moves === seen) open.appBusy++
    }
    // A package was evaluated meanwhile, or still is: another pause, once none is.
    await last
  }
}

/**
 * Evaluate the packages the static graph of the file `key` reaches and nothing evaluated
 * yet, each in a turn of its own ('' is the entry: at the start; a chunk: when its import
 * runs, or `background`: ahead of it, each after a pause; it counts there the packages it
 * evaluated itself). Never throws.
 */
async function warm(open: OpenBundle, key: string, background?: { evaluated: number }): Promise<WarmResult> {
  const file = open.keyAt.get(key)
  // A bundle with imports this could not read: every package before the entry, as before the
  // gate. The ones the entry is known to reach come first, the others as they were found.
  const everything = key === '' && open.everything
  const behind: { packages: number[]; files: number[] } = file === undefined ? { packages: [], files: [] } : packagesBehind(open.graph, file, open.cleared)
  if (everything) {
    const own = new Set(behind.packages)
    behind.packages.push(...open.graph.names.map((_, n) => n).filter((n) => !own.has(n)))
    behind.files = open.graph.keys.map((_, at) => at)
  }
  const indices = behind.packages
  const mark = (): void => { for (const walked of behind.files) open.cleared[walked] = 1 }
  if (indices.length === 0) {
    mark()
    return { packages: 0, failed: 0, skipped: 0 }
  }
  // Nobody waits for the background: each package has its own budget, the walk has none.
  const until = background ? Infinity : open.now() + open.budgetMs
  const slow: Array<{ package: string; ms: number }> = []
  let failed = 0
  let done = 0
  let evaluatedHere = 0
  let halted = false
  // An import (the entry's included) waits from here to the end; the background, while a package is evaluated.
  const waiting = background ? undefined : waitBegins(open)
  try {
    for (const index of indices) {
      const left = until - open.now()
      if (left <= 0) break
      // One an import asked for meanwhile is only waited for.
      const release = background && !attempts.has(attemptKey(open, index)) ? await backgroundGo(open) : undefined
      // Stopped is stopped: no later file of this bundle gets a package from the background.
      if (release === null) { open.stopped = true; halted = true; break }
      let ended: Attempt | typeof PAST_DEADLINE
      let ours: boolean
      const evaluating = background ? waitBegins(open) : undefined
      try {
        const asked = evaluateOnce(open, index, left)
        ours = asked.ours
        ended = background ? await asked.attempt : await within(asked.attempt, left)
      } finally {
        if (evaluating) waitEnds(evaluating)
        release?.()
      }
      // This warm-up's own time ran out (waiting in the line, or at the package's turn).
      if (ended === null || ended === PAST_DEADLINE) break
      done++
      if (!ended.evaluated) failed++
      // One still being evaluated at its budget has its own line, and is no package this evaluated.
      if (!ours || ended.unfinished) continue
      evaluatedHere++
      if (background) background.evaluated++
      if (ended.ms >= SLOW_PACKAGE_MS) slow.push({ package: open.graph.names[index]!, ms: ended.ms })
    }
    // The file that asked is imported in a turn after its last package.
    if (evaluatedHere > 0 && !background) await open.yieldTurn()
  } catch (err) {
    log.debug('plugin bundles: packages not warmed', { entry: `${open.stem}.mjs`, error: err instanceof Error ? err.message : String(err) })
  } finally {
    if (waiting) waitEnds(waiting)
  }
  const skipped = indices.length - done
  if (skipped === 0) mark()
  // `when` the loop was held: at the start (before the entry), at the moment a chunk was first
  // imported, or in the background, ahead of that chunk's first import.
  const chunk = `${open.stem}-${key}.mjs`
  const where = { entry: `${open.stem}.mjs`, ...(background ? { when: 'background', chunk } : key ? { when: 'chunk import', chunk } : { when: 'start' }) }
  if (skipped > 0 && !halted) log.info('plugin bundles: warm-up ran out of time, the file that imports the rest evaluates them', { ...where, skipped, of: indices.length })
  slow.sort((a, b) => b.ms - a.ms)
  if (slow.length > 0) log.info('plugin bundles: packages slow to evaluate', { ...where, slow })
  return { packages: indices.length, failed, skipped, ...(slow.length > 0 ? { slow } : {}) }
}

/**
 * `<gate path>` -> the bundle whose background may still run: from the moment its gate is
 * attached until its load ends without a background or its plugin is disposed. (Not what
 * keeps a bundle alive: its gate does, see OpenBundle.)
 */
const opened = new Map<string, OpenBundle>()

/** The packages some file of the bundle imports only for its effect and no warm-up asked for yet. */
const effectsNotAskedFor = (open: OpenBundle): number[] => (open.graph.effectOnly ?? []).filter((n) => !attempts.has(attemptKey(open, n)))

/**
 * Before a bundle's entry is imported: evaluate the packages the entry's static graph
 * imports, one per turn, so no turn evaluates them all; and from then on the packages
 * behind each dynamic import of one of the bundle's files, the same way, before that file
 * (`gate` is bundleWarmUp's file, plugin-bundle-gate.ts). Never throws: a bundle whose
 * gate cannot be loaded evaluates its packages with the files that import them, and so
 * does one whose graph gives no order where an order matters (the header).
 */
export async function warmBundlePackages(gate: string, options: WarmOptions = {}): Promise<WarmResult> {
  const stem = path.basename(gate).slice(0, -GATE_SUFFIX.length)
  let open: OpenBundle
  try {
    const module = await import(gate) as GateModule
    const { graph } = module
    // A graph that misses edges gives no order, and here an order matters (a package imported
    // for its effect): nothing is attached, so nothing of this bundle is ever evaluated ahead.
    if (graph.unread > 0 && (graph.effectOnly ?? []).length > 0) {
      log.warn('plugin bundles: the bundle names its own files in a form the warm-up does not read and imports a package only for its effect, so every package of this bundle is evaluated with the file that imports it', {
        entry: `${stem}.mjs`, unread: graph.unread, packages: graph.names.length,
      })
      return { packages: 0, failed: 0, skipped: 0 }
    }
    open = {
      stem, plugin: options.plugin ?? '', dir: bundlesDirOf(gate), graph, packages: module.packages,
      keyAt: new Map(graph.keys.map((key, at) => [key, at])), cleared: new Uint8Array(graph.keys.length), everything: graph.unread > 0,
      yieldTurn: options.yieldTurn ?? nextTurn, now: options.now ?? sleepLedgerMonoNow, budgetMs: options.budgetMs ?? WARM_BUDGET_MS,
      pause: options.pause ?? pauseOfNewBundles, stopped: false, appBusy: 0,
    }
    module.attach((key) => warm(open, key).then((result) => result.skipped === 0, () => false))
    opened.set(path.resolve(gate), open)
  } catch (err) {
    log.debug('plugin bundles: packages not warmed', { entry: `${stem}.mjs`, error: err instanceof Error ? err.message : String(err) })
    return { packages: 0, failed: 0, skipped: 0 }
  }
  if (open.everything) {
    log.warn('plugin bundles: the bundle names its own files in a form the warm-up does not read, so every package is evaluated before the entry', {
      entry: `${stem}.mjs`, unread: open.graph.unread, packages: open.graph.names.length,
    })
  }
  return warm(open, '')
}

/**
 * Once a bundle's entry is imported: evaluate in the background the packages no import
 * asked for yet, file by file as an import of each would take them, so the first use of a
 * chunk does not hold the loop for them (`gate` is the one warmBundlePackages attached).
 * Answers once none is left, or the background was stopped. Never throws.
 */
export function warmBundleRest(gate: string): Promise<void> {
  const open = opened.get(path.resolve(gate))
  if (!open) return Promise.resolve()
  open.rest ??= (async () => {
    // The background's order is no import's: with a package imported for what evaluating it
    // does still to come, one that needs it would be evaluated without it.
    const effects = effectsNotAskedFor(open)
    if (effects.length > 0) {
      log.info('plugin bundles: a file imports a package only for its effect, so this bundle\'s packages are evaluated only before a file an import asks for', {
        entry: `${open.stem}.mjs`, effectOnly: effects.slice(0, 5).map((n) => open.graph.names[n]), of: open.graph.names.length,
      })
      return
    }
    const tally = { evaluated: 0 }
    const from = open.now()
    const over = (): boolean => open.stopped || homeWritesStopped()
    let inARow = 0
    for (const key of open.graph.keys) {
      if (over()) break
      if (key === '') continue
      const evaluated = tally.evaluated
      await warm(open, key, tally)
      if (tally.evaluated !== evaluated) inARow = 0
      else if (++inARow % BACKGROUND_FILES_PER_TURN === 0) await open.yieldTurn()
    }
    if (tally.evaluated === 0) return
    log.info('plugin bundles: the packages no import had asked for yet were evaluated in the background', {
      entry: `${open.stem}.mjs`, packages: tally.evaluated, of: open.graph.names.length, ms: Math.round(open.now() - from),
      ...(open.appBusy > 0 ? { pausesWithTheAppInUse: open.appBusy } : {}), ...(over() ? { stopped: true } : {}),
    })
  })().catch(() => undefined)
  return open.rest
}

/**
 * The bundle's load is over with nothing more to warm ahead (it failed, or it is one file),
 * or its plugin is disposed: its background evaluates no further package. A chunk still
 * imported asks the gate as before, so the gate keeps what a warm-up needs (OpenBundle).
 */
export function stopBundleWarm(gate: string): void {
  const open = opened.get(path.resolve(gate))
  if (!open) return
  open.stopped = true
  opened.delete(path.resolve(gate))
}

/** Tests: forget which packages this process evaluated, stop every background, and set the pause of the bundles opened from now on (none: the timer). */
export function resetBundleWarmForTesting(options: { pause?: () => Promise<void> } = {}): void {
  for (const open of opened.values()) open.stopped = true
  opened.clear()
  attempts.clear()
  waited.clear()
  last = Promise.resolve()
  epoch++
  pending = 0
  moves = 0
  pauseOfNewBundles = options.pause ?? backgroundGap
}

/** Tests: the gates of the bundles whose background may still run. */
export function openBundlesForTesting(): string[] {
  return [...opened.keys()]
}
