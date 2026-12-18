/**
 * When the npm packages of an external .ts plugin's server bundle are evaluated
 * (the bundle: integration-loader.ts bundleExternalPlugin; its files: plugin-bundle-files.ts).
 *
 * Evaluating a package holds the loop for the package's whole module graph, and a file
 * that imports twenty of them evaluates them in one turn (the stall of 2026-11-29). So no
 * file of a bundle is imported before the packages its static imports reach were
 * evaluated, one per turn:
 *  - before the entry: the packages the entry's static graph imports;
 *  - before a file a dynamic import names: the packages that file's static graph imports
 *    and nothing evaluated yet. Every dynamic import of one of the bundle's own files is
 *    rewritten to ask the bundle's gate file first (`<stem>-warm.mjs`, written here).
 * Their order is each file's imported files first, then its own packages. That is the
 * order an import of the file takes them in what Bun writes: a file's imports of the
 * bundle's files come before its imports of packages, whatever order the source had
 * (pinned by tests/core/plugin-bundle-warm-random.test.ts, 'the import forms Bun writes').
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
 * two bundles in one directory resolve a package to the same module. "Once" is kept here
 * (`attempts`, by directory and package) and by the runtime's module cache, not by the
 * gate file: the gate only says which packages come before which file. A chunk's
 * `import("./<stem>-warm.mjs")` gets the module this process attached its warm-up to (one
 * file, so one module, also when the entry was imported under a query); a gate nothing
 * attached answers nothing and the chunk is imported as it was written.
 *
 * Once the entry is imported the rest follow in the background (warmBundleRest): file by
 * file, the packages an import of that file would wait for. Left to the first use, a
 * chunk's packages hold the loop while someone waits on that use (on the dev-host fixture
 * a model SDK: about 0.2 s before the first model call). The background evaluates one
 * package after a pause in which no package was being evaluated, so the loop is free
 * between two and an import's packages always go first: a chunk imported before the
 * background came to it asks the gate as before. It stops for good when the plugin is
 * disposed, when a leader switch's stop began and when the server stopped while it waited
 * for its turn after a wake (core/background-turns.ts), and its pauses keep no process
 * alive. A package no file imports a binding of (`import"pkg";`: imported for what
 * evaluating it does, a polyfill, a loader of the environment) is not the background's to
 * evaluate: it comes before a file that reaches it once an import asks for that file, and
 * never for a chunk nothing imports, as before the background existed.
 *
 * What the code of a plugin can notice: a dynamic import of a file starts after the
 * packages still to be evaluated before it, so of two imports nothing awaits
 * (`void import(a); void import(b)`) the one with none left can run first.
 *
 * The imports are read and rewritten in the text Bun writes, not in a syntax tree (parsing
 * 30 MB on the loop is the hold this exists to avoid). So every mention of one of the
 * bundle's own files is counted: one that is neither a static import this reads nor a
 * dynamic import it gates (a Bun that writes them another way) makes the whole bundle
 * fall back to evaluating every package before the entry, as before, and says so.
 */

import fsp from 'node:fs/promises'
import { isBuiltin } from 'node:module'
import path from 'node:path'
import { setAwakeTimeout, type AwakeTimer } from '../../lib/awake-deadline.js'
import { homeWritesStopped } from '../../lib/leader-clocks.js'
import { sleepLedgerMonoNow } from '../../lib/sleep-ledger.js'
import { createSubsystemLogger } from '../../logging/index.js'
import { backgroundTurn, type ReleaseTurn } from '../background-turns.js'

const log = createSubsystemLogger('plugin-loader')

/**
 * Bun writes a bundle's static imports as statements at the start of a line, anywhere in
 * the file: `import x from "pkg";`, `import { a,\n b } from "pkg";`, `import"pkg";`, and
 * for a file of the bundle `import"./<stem>-<hash>.mjs";` (it writes no `export ... from`:
 * a re-export becomes an import and an export list). Found by a search for the line start
 * and a match there, not Bun.Transpiler.scanImports, which took 0.5 s on the loop for a
 * 19 MB file (a dev host). A miss only means that package is evaluated with the file that
 * imports it. The first group is the statement's bindings: none, an import for its effect.
 */
const IMPORT_FROM = /import\s*([^;"'`]*?\bfrom\s*)?["']([^"'\n]+)["'];?[ \t]*\r?$/my

export interface BundleFileImports {
  /** The npm packages (bare specifiers, no builtins), in order, each once. */
  packages: string[]
  /** Those of them no statement of this file imports a binding of (`import"pkg";`). */
  effectOnly: string[]
  /** The files beside it (`./name`), by name: one per import statement. */
  files: string[]
}

/** What `code` imports statically. */
export function bundleFileImports(code: string): BundleFileImports {
  /** Package -> a statement of this file imports a binding of it. */
  const packages = new Map<string, boolean>()
  const files: string[] = []
  let at = code.startsWith('import') ? 0 : code.indexOf('\nimport') + 1
  while (at > 0 || code.startsWith('import', at)) {
    let spec: string | undefined
    let bound = false
    if (code.charCodeAt(at + 6) === 34) {
      // `import"x";`: most of a split bundle's statements, read without a regex.
      const end = code.indexOf('"', at + 7)
      if (end > 0) spec = code.slice(at + 7, end)
    } else {
      IMPORT_FROM.lastIndex = at
      const found = IMPORT_FROM.exec(code)
      spec = found?.[2]
      bound = found?.[1] !== undefined
    }
    if (spec?.startsWith('./')) files.push(spec.slice(2))
    else if (spec && !spec.startsWith('.') && !spec.startsWith('/') && !spec.includes(':') && !spec.includes('\n') && !isBuiltin(spec)) packages.set(spec, bound || packages.get(spec) === true)
    at = code.indexOf('\nimport', at) + 1
    if (at === 0) break
  }
  return { packages: [...packages.keys()], effectOnly: [...packages].filter(([, bound]) => !bound).map(([name]) => name), files }
}

const GATE_SUFFIX = '-warm.mjs'
const DYNAMIC_IMPORT = 'import("./'
const CHUNK_END = '.mjs")'
const IDENTIFIER_PART = /[\w$.]/
/** A character of a chunk's key: a letter, a digit or `_`. */
const isKeyCode = (c: number): boolean => (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || c === 95 || (c >= 97 && c <= 122)

/**
 * `code` with every dynamic import of a file of the bundle `stem` asking the bundle's gate
 * first: Bun writes one as `import("./<stem>-<hash>.mjs")`. The import itself stays where
 * it was and runs whatever the gate does (a gate that cannot be loaded, a warm-up that
 * fails), so a chunk can always be loaded. `sites`: how many it gated. `mentions`: how
 * many times the code names a file of the bundle other than its entry (`<stem>-...`), in
 * any form. One pass over those names: each is looked at where it stands.
 */
export function gateDynamicImports(code: string, stem: string): { code: string; sites: number; mentions: number } {
  const name = `${stem}-`
  const out: string[] = []
  let from = 0
  let sites = 0
  let mentions = 0
  for (let at = code.indexOf(name); at >= 0; at = code.indexOf(name, at + name.length)) {
    mentions++
    const start = at - DYNAMIC_IMPORT.length
    if (start < 0 || !code.startsWith(DYNAMIC_IMPORT, start)) continue
    let end = at + name.length
    while (isKeyCode(code.charCodeAt(end))) end++
    const key = code.slice(at + name.length, end)
    // A chunk's name only (the gate's own key is `warm`), and not `x.import(...)`.
    if (key === '' || key === 'warm' || !code.startsWith(CHUNK_END, end) || (start > 0 && IDENTIFIER_PART.test(code[start - 1]!))) continue
    out.push(
      code.slice(from, start),
      `import("./${stem}${GATE_SUFFIX}").then((g) => g.before("${key}")).catch(() => {}).then(() => import("./${stem}-${key}.mjs"))`,
    )
    from = end + CHUNK_END.length
    sites++
  }
  if (sites === 0) return { code, sites, mentions }
  out.push(code.slice(from))
  return { code: out.join(''), sites, mentions }
}

/** What the files of one bundle import statically. */
export interface BundleGraph {
  /** Every package a file of the bundle imports statically. */
  names: string[]
  /** The files: '' is the entry, a chunk `<stem>-<key>.mjs` is its `<key>`. */
  keys: string[]
  /** Per file, the packages it imports (indices into names), in order. */
  uses: number[][]
  /** Per file, the files it imports (indices into keys), in order. */
  imports: number[][]
  /**
   * How many mentions of the bundle's own files are neither a static import read into
   * `imports` nor a dynamic import that asks the gate. Not 0: an import may reach a file
   * without its packages, so every package is evaluated before the entry.
   */
  unread: number
  /**
   * The packages no file imports a binding of (indices into names): evaluated only before
   * a file an import asked for, never ahead of one.
   */
  effectOnly: number[]
}

/**
 * The packages the static graph of file `from` reaches (indices into names), in the order
 * importing the file evaluates them: each file's imported files first, then its own
 * packages. A dynamic import leads nowhere until it runs. `cleared` marks the files whose
 * packages were all evaluated already: they are not entered. Also the files walked.
 */
export function packagesBehind(graph: BundleGraph, from: number, cleared?: Uint8Array): { packages: number[]; files: number[] } {
  const packages: number[] = []
  const files: number[] = []
  if (from < 0 || from >= graph.keys.length || cleared?.[from]) return { packages, files }
  const taken = new Uint8Array(graph.names.length)
  // Per file: 0 not met, else one more than how many of its imports were entered.
  const next = new Uint32Array(graph.keys.length)
  const stack = [from]
  next[from] = 1
  while (stack.length > 0) {
    const file = stack[stack.length - 1]!
    const to = graph.imports[file]![next[file]!++ - 1]
    if (to === undefined) {
      stack.pop()
      files.push(file)
      for (const n of graph.uses[file]!) if (!taken[n]) { taken[n] = 1; packages.push(n) }
    } else if (next[to] === 0 && !cleared?.[to]) {
      next[to] = 1
      stack.push(to)
    }
  }
  return { packages, files }
}

/** The gate file's text: the bundle's graph, and its packages imported from beside the bundle, so each resolves as the bundle's own import of it does. */
export function gateSource(graph: BundleGraph): string {
  return [
    '// Written by Walnut (src/core/plugins/plugin-bundle-warm.ts): when this bundle\'s npm packages are evaluated.',
    `export const graph = JSON.parse(${JSON.stringify(JSON.stringify(graph))})`,
    `export const packages = [\n${graph.names.map((name) => `  () => import(${JSON.stringify(name)}),`).join('\n')}\n]`,
    'let ask',
    'const done = new Set()',
    'export function attach(fn) { ask = fn }',
    '// What a dynamic import of the file `<stem>-<key>.mjs` waits for: nothing in a process that attached',
    '// no warm-up, and nothing once the packages behind that file were evaluated.',
    'export function before(key) {',
    '  if (!ask || done.has(key)) return undefined',
    '  return ask(key).then((noneLeft) => { if (noneLeft) done.add(key) })',
    '}',
    '',
  ].join('\n')
}

/**
 * The warm-up of one bundle as it is built: `transform` is bundleEsm's (it reads each
 * output's static imports and gates its dynamic ones), `finish` writes the gate file once
 * every output went through it, and answers its path. Null: the gate could not be written.
 * The bundle then loads with no warm-up, each package evaluated with the file that imports
 * it (every gated import falls to the import it was, the gate's own failing first).
 */
export function bundleWarmUp(outfile: string): { transform(code: string, file: string): string; finish(): Promise<string | null> } {
  const stem = path.basename(outfile).replace(/\.m?js$/, '')
  const graph: BundleGraph = { names: [], keys: [], uses: [], imports: [], unread: 0, effectOnly: [] }
  const nameAt = new Map<string, number>()
  const keyAt = new Map<string, number>()
  /** The packages some file imports a binding of. */
  const bound = new Set<number>()
  const keyOf = (name: string): string | null => {
    if (name === `${stem}.mjs`) return ''
    return name.startsWith(`${stem}-`) && name.endsWith('.mjs') ? name.slice(stem.length + 1, -'.mjs'.length) : null
  }
  const fileAt = (key: string): number => {
    let at = keyAt.get(key)
    if (at === undefined) {
      at = graph.keys.push(key) - 1
      keyAt.set(key, at)
      graph.uses.push([])
      graph.imports.push([])
    }
    return at
  }
  const packageAt = (name: string): number => {
    let at = nameAt.get(name)
    if (at === undefined) { at = graph.names.push(name) - 1; nameAt.set(name, at) }
    return at
  }
  fileAt('')
  return {
    transform(code, file) {
      const key = keyOf(path.basename(file))
      if (key === null) return code
      const found = bundleFileImports(code)
      const gated = gateDynamicImports(code, stem)
      const at = fileAt(key)
      const chunks = found.files.map(keyOf).filter((to): to is string => to !== null && to !== '')
      const effectOnly = new Set(found.effectOnly)
      graph.uses[at] = found.packages.map(packageAt)
      for (const name of found.packages) if (!effectOnly.has(name)) bound.add(packageAt(name))
      graph.imports[at] = [...new Set(chunks.map(fileAt))]
      graph.unread += gated.mentions - chunks.length - gated.sites
      return gated.code
    },
    async finish() {
      graph.effectOnly = graph.names.map((_, n) => n).filter((n) => !bound.has(n))
      const gate = outfile.replace(/\.m?js$/, '') + GATE_SUFFIX
      try {
        await fsp.writeFile(gate, gateSource(graph))
        return gate
      } catch (err) {
        log.warn('plugin bundles: the gate file could not be written, so each package of this bundle is evaluated with the file that imports it', {
          entry: path.basename(outfile), error: err instanceof Error ? err.message : String(err),
        })
        // What was written of it, if anything, is no gate.
        await fsp.rm(gate, { force: true }).catch(() => undefined)
        return null
      }
    },
  }
}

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

/** A bundle whose gate this process attached. */
interface OpenBundle {
  stem: string
  plugin: string
  /** The directory its packages resolve from. */
  dir: string
  graph: BundleGraph
  packages: Array<() => Promise<unknown>>
  keyAt: Map<string, number>
  /** Per package: 1 when no file imports a binding of it (graph.effectOnly). */
  effectOnly: Uint8Array
  /** Per file: 1 once every package its static graph reaches was evaluated (or threw): an import of it has nothing to wait for. */
  cleared: Uint8Array
  /**
   * Per file: 1 once a warm-up ahead of any import went through it (the background, or
   * every package before the entry). The same as `cleared` until one of them left a
   * package to the imports (`leftToImports`); from then on they mark only this.
   */
  passed: Uint8Array
  leftToImports: boolean
  yieldTurn: () => Promise<void>
  now: () => number
  budgetMs: number
  pause: () => Promise<void>
  /** The background of this bundle, once started; `stopped`: it evaluates no further package. */
  rest?: Promise<void>
  stopped: boolean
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

/**
 * Before a package the background evaluates: a pause in which no package was being
 * evaluated (an import's packages go first, and the loop is free between two), then its
 * turn after a wake, taken only if nothing was asked for while it waited for that either.
 * Null: the background is over (the plugin was disposed, a leader switch's stop began, the
 * server stopped while it waited for its turn).
 */
async function backgroundGo(open: OpenBundle): Promise<ReleaseTurn | null> {
  for (;;) {
    const seen = moves
    await open.pause()
    if (open.stopped || homeWritesStopped()) return null
    if (pending === 0 && moves === seen) {
      const turn = backgroundTurn('plugin-packages')
      const release = typeof turn === 'function' ? turn : await turn
      if (!release || open.stopped || homeWritesStopped()) { release?.(); return null }
      if (pending === 0 && moves === seen) return release
      // An import asked for a package while this waited in a wake window: its turn goes back.
      release()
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
  // A bundle with imports this could not read: every package before the entry, as before the gate.
  const everything = key === '' && open.graph.unread > 0
  const behind = file === undefined ? { packages: [], files: [] }
    : everything ? { packages: open.graph.names.map((_, n) => n), files: open.graph.keys.map((_, at) => at) }
      : packagesBehind(open.graph, file, background ? open.passed : open.cleared)
  // Ahead of any import, a package imported only for its effect is evaluated only when an import
  // already asked for it (the entry's own, in the fallback): the rest stay for a file's import.
  const ahead = background !== undefined || everything
  const entrys = everything && file !== undefined ? new Set(packagesBehind(open.graph, file).packages) : undefined
  const indices = !ahead ? behind.packages
    : behind.packages.filter((n) => !open.effectOnly[n] || entrys?.has(n) || attempts.has(attemptKey(open, n)))
  if (indices.length < behind.packages.length) open.leftToImports = true
  const mark = (): void => {
    const clear = !ahead || !open.leftToImports
    for (const walked of behind.files) { open.passed[walked] = 1; if (clear) open.cleared[walked] = 1 }
  }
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

/** `<gate path>` -> the bundle whose gate this process attached, until its load ends without a background or its plugin is disposed. */
const opened = new Map<string, OpenBundle>()

interface GateModule {
  graph: BundleGraph
  packages: Array<() => Promise<unknown>>
  /** `ask(key)` answers whether nothing is left to evaluate before that file, ever. */
  attach(ask: (key: string) => Promise<boolean>): void
}

/**
 * Before a bundle's entry is imported: evaluate the packages the entry's static graph
 * imports, one per turn, so no turn evaluates them all; and from then on the packages
 * behind each dynamic import of one of the bundle's files, the same way, before that file
 * (`gate` is bundleWarmUp's file). Never throws: a bundle whose gate cannot be loaded
 * evaluates its packages with the files that import them.
 */
export async function warmBundlePackages(gate: string, options: WarmOptions = {}): Promise<WarmResult> {
  const stem = path.basename(gate).slice(0, -GATE_SUFFIX.length)
  let open: OpenBundle
  try {
    const module = await import(gate) as GateModule
    const effectOnly = new Uint8Array(module.graph.names.length)
    for (const n of module.graph.effectOnly ?? []) effectOnly[n] = 1
    open = {
      stem, plugin: options.plugin ?? '', dir: path.dirname(path.resolve(gate)), graph: module.graph, packages: module.packages,
      keyAt: new Map(module.graph.keys.map((key, at) => [key, at])), effectOnly,
      cleared: new Uint8Array(module.graph.keys.length), passed: new Uint8Array(module.graph.keys.length), leftToImports: false,
      yieldTurn: options.yieldTurn ?? nextTurn, now: options.now ?? sleepLedgerMonoNow, budgetMs: options.budgetMs ?? WARM_BUDGET_MS,
      pause: options.pause ?? pauseOfNewBundles, stopped: false,
    }
    module.attach((key) => warm(open, key).then((result) => result.skipped === 0, () => false))
    opened.set(path.resolve(gate), open)
  } catch (err) {
    log.debug('plugin bundles: packages not warmed', { entry: `${stem}.mjs`, error: err instanceof Error ? err.message : String(err) })
    return { packages: 0, failed: 0, skipped: 0 }
  }
  if (open.graph.unread > 0) {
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
      entry: `${open.stem}.mjs`, packages: tally.evaluated, of: open.graph.names.length, ms: Math.round(open.now() - from), ...(over() ? { stopped: true } : {}),
    })
  })().catch(() => undefined)
  return open.rest
}

/**
 * The bundle's load is over with nothing more to warm ahead (it failed, or it is one file),
 * or its plugin is disposed: its background evaluates no further package, and this module
 * keeps nothing of it (a chunk still imported asks the gate as before).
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

/** Tests: the gates of the bundles this module still keeps. */
export function openBundlesForTesting(): string[] {
  return [...opened.keys()]
}
