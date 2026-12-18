/**
 * The bundle warm-up on bundles Bun really writes (src/core/plugins/plugin-bundle-warm.ts),
 * from two directions the examples in plugin-bundle-warm.test.ts cannot reach:
 *
 *  1. Random import graphs. Modules import each other statically and dynamically and import
 *     npm packages; each graph is bundled three times, as the loader does it (through the
 *     warm-up) with and without the background, and plain (no warm-up at all), and the same
 *     random walk of dynamic imports runs on each. Without the background, after every step
 *     the warm-up must have evaluated exactly the packages the imports made so far reach
 *     statically (the entry's before the entry, nothing a dynamic import nobody ran leads
 *     to). With it, the walk's imports and the background's packages interleave at random
 *     turns: before the entry still only the entry's, each package once, a chunk's before
 *     its code, the background's own each after a pause in which none was evaluated, and
 *     all of them once it is through. Always: every package by the warm-up itself, one at
 *     a time with a turn of the loop before each, and every module holds the value the
 *     plain bundle gives it (packages in the same order, without the background).
 *     A fourth run, with the background, is given what the others are spared: one package
 *     throws when it is evaluated (so every import whose static graph reaches it fails),
 *     and before a random step the background is stopped, as a dispose of the plugin or as
 *     a leader switch's stop: half of the time before the first step, when most of its
 *     packages are still ahead of it. A fifth is the plain bundle with the same package
 *     throwing.
 *     Then: every import ends as it does with no warm-up (the first import of a module fails
 *     exactly when the graph says so; a later import of a module that failed fails the same
 *     way, but where the runtime itself does not: made together with the import that failed
 *     it may get a module with nothing set instead, see `ends`, and so may a later one in
 *     the run with no warm-up, see `asTheLanguageSays`), every package an import reached was
 *     evaluated by the warm-up first, one at a time, none twice (none asked of the gate
 *     twice either), and after the stop the background evaluates nothing it had not already
 *     asked for.
 *     A sixth and a seventh, with the background and plain, hold two packages that are not
 *     independent: one is imported only for its effect (a polyfill: it leaves a mark), the
 *     other is an ES module that throws when it is evaluated without the mark, and its
 *     failed evaluation is kept. A module the walk imports holds both, the polyfill first;
 *     another may hold the needing one alone, and the entry may hold the polyfill. Three
 *     times in four the background is given all the time it wants before the first import.
 *     Then: every import ends as it does with no warm-up. A warm-up that evaluates the
 *     needing package ahead of the polyfill breaks a module that loads without it.
 *  2. The forms Bun writes imports in. The warm-up reads the bundle's text, so an import
 *     form it does not know (a new Bun) would put packages back into the turn of the file
 *     that imports them, or leave an edge out of its graph: every mention of a file of the
 *     bundle must be one it understands, and every import statement Bun's own scan finds
 *     in an output must be one it read.
 *
 * Not reached from here, each shown by an example in plugin-bundle-warm.test.ts instead: a
 * package that never finishes or is past its budget, two bundles loading at once, a
 * package asked for while the background waits for its turn after a wake, the background's
 * own timer and the default turn of the loop (both are given here). Reached by no test: a
 * reload of the same plugin while its old bundle's chunks are still imported, and a package
 * that itself imports another package (one that needs another's effect is) or a file of
 * the bundle.
 *
 * Randomness is a hand-rolled mulberry32 (no new dependency); every failure message
 * carries `seed=<n>`. WARM_RANDOM_SEEDS=<count> runs that many (the default keeps this
 * file in the quick tier), WARM_RANDOM_SEEDS=<n>,<m> those, WARM_RANDOM_SEEDS=<from>-<to>
 * that range. 400 passed on 2026-12-18, as 1-200 and 201-400: at once they pass too, and
 * the file is then over the quick tier's CPU budget for one file (tests/setup/file-time-budget.ts).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { isBuiltin } from 'node:module'
import { bundleEsm } from '../../src/lib/transpile.js'
import { bundleFileImports, bundleWarmUp, type BundleGraph } from '../../src/core/plugins/plugin-bundle-gate.js'
import { resetBundleWarmForTesting, stopBundleWarm, warmBundlePackages, warmBundleRest } from '../../src/core/plugins/plugin-bundle-warm.js'
import { resumeLeaderClocks, stopLeaderClocks } from '../../src/lib/leader-clocks.js'

const ASKED = process.env.WARM_RANDOM_SEEDS ?? ''
const RANGE = /^(\d+)-(\d+)$/.exec(ASKED)
const SEEDS = ASKED.includes(',') ? ASKED.split(',').map(Number)
  : RANGE ? Array.from({ length: Number(RANGE[2]) - Number(RANGE[1]) + 1 }, (_, i) => Number(RANGE[1]) + i)
    : Array.from({ length: Number(ASKED) || 8 }, (_, i) => i + 1)
const BANNER = 'import { createRequire as __cr } from "node:module"; const require = __cr(import.meta.url);'
/** Package names are new each run: a module is evaluated once a process. */
const RUN = randomUUID().slice(0, 8)

let root: string

beforeAll(async () => {
  resetBundleWarmForTesting()
  root = await fsp.mkdtemp(path.join(os.tmpdir(), 'plugin-bundle-warm-random-'))
})

afterAll(async () => {
  resetBundleWarmForTesting()
  delete (globalThis as { __warmRandom?: unknown }).__warmRandom
  await fsp.rm(root, { recursive: true, force: true })
  // Said, so that a seed where the runtime does this at every run shows up.
  if (emptyWithNoWarmUp.length > 0) console.info(`[plugin-bundle-warm-random] with no warm-up, a later import of a failed module got a module with nothing set: ${emptyWithNoWarmUp.join('; ')}`)
})

/** mulberry32: a 32-bit seeded PRNG, deterministic across platforms. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** One module's imports, in source order: a package, or another module taken statically. */
type Import = { package: number } | { module: number }
interface Model {
  /** Module 0 is the entry. Static imports only lead to higher numbers, so none is a circle. */
  modules: Array<{ imports: Import[]; dynamics: number[] }>
  packages: number
  /** The walk: groups of dynamic imports [from, to] run together, one group after another. */
  steps: Array<Array<[number, number]>>
}

function generate(seed: number): Model {
  const rng = mulberry32(seed)
  const int = (n: number) => Math.floor(rng() * n)
  // Many packages, few static imports, many dynamic ones: most packages sit behind a dynamic
  // import, as in a plugin that carries Walnut's core. Of seeds 1 to 400, 144 make two imports
  // at once that each bring a package nothing evaluated yet (2, 4 and 5 of the default 8),
  // and a walk evaluates 4.4 packages after the start on average. With the background, in 49
  // of seeds 1 to 60 both the background and an import evaluated packages first.
  const count = 6 + int(7)
  const packages = 8 + int(8)
  const modules: Model['modules'] = []
  for (let i = 0; i < count; i++) {
    const imports: Import[] = []
    for (let k = 0; k < packages; k++) if (rng() < 0.15) imports.push({ package: k })
    for (let j = i + 1; j < count; j++) if (rng() < 0.1) imports.push({ module: j })
    for (let n = imports.length - 1; n > 0; n--) { const m = int(n + 1); [imports[n], imports[m]] = [imports[m]!, imports[n]!] }
    const dynamics: number[] = []
    for (let j = 0; j < count; j++) if (j !== i && rng() < 0.4) dynamics.push(j)
    // The entry always holds a dynamic import, so every walk has a step.
    if (i === 0 && dynamics.length === 0) dynamics.push(1 + int(count - 1))
    modules.push({ imports, dynamics })
  }
  // The walk only uses a module it holds: the entry, then whatever a dynamic import returned.
  const held = [0]
  const steps: Model['steps'] = []
  for (let s = 0, length = 3 + int(8); s < length; s++) {
    const group: Array<[number, number]> = []
    for (let g = 0, together = rng() < 0.6 ? 2 + int(2) : 1; g < together; g++) {
      const from = held.filter((m) => modules[m]!.dynamics.length > 0)
      if (from.length === 0) break
      const one = from[int(from.length)]!
      group.push([one, modules[one]!.dynamics[int(modules[one]!.dynamics.length)]!])
    }
    if (group.length === 0) break
    for (const [, to] of group) if (!held.includes(to)) held.push(to)
    steps.push(group)
  }
  return { modules, packages, steps }
}

/** The packages importing module `from` evaluates: what its static imports reach. */
function staticPackages(model: Model, from: number, into = new Set<number>(), seen = new Set<number>()): Set<number> {
  if (seen.has(from)) return into
  seen.add(from)
  for (const one of model.modules[from]!.imports) {
    if ('package' in one) into.add(one.package)
    else staticPackages(model, one.module, into, seen)
  }
  return into
}

/**
 * What the eventful run adds to a model's walk: the package that throws when it is evaluated
 * (-1: none; never one the entry reaches, which would fail the whole bundle), and the step
 * before which the background is stopped (-1: never), by a dispose or by a leader switch's
 * stop. Half of the stops come before the first step: one that comes after the background's
 * last package shows nothing. Drawn from a stream of its own, so the models stay what they were.
 */
interface Eventful {
  throwing: number; stopBefore: number; stop: 'dispose' | 'handover'
  /** Two packages of the model: `polyfill` is imported only for its effect, `needing` throws when evaluated before it. */
  needs?: { polyfill: number; needing: number }
  /** The walk's imports one after another: which of two made together is evaluated first is the runtime's. */
  oneByOne?: boolean
  /** The background has all the time it wants before the first import. */
  ahead?: boolean
}

function eventsOf(model: Model, seed: number): Eventful {
  const rng = mulberry32(seed ^ 0x2545f491)
  const atEntry = staticPackages(model, 0)
  const used = new Set(model.modules.flatMap((module) => module.imports.flatMap((one) => ('package' in one ? [one.package] : []))))
  const behind = [...used].filter((k) => !atEntry.has(k)).sort((a, b) => a - b)
  const throwing = behind.length > 0 && rng() < 0.7 ? behind[Math.floor(rng() * behind.length)]! : -1
  const stopBefore = rng() < 0.8 ? (rng() < 0.5 ? 0 : Math.floor(rng() * model.steps.length)) : -1
  return { throwing, stopBefore, stop: rng() < 0.5 ? 'dispose' : 'handover' }
}

/** The modules importing module `from` evaluates: itself and what its static imports reach. */
function staticModules(model: Model, from: number, into = new Set<number>()): Set<number> {
  if (into.has(from)) return into
  into.add(from)
  for (const one of model.modules[from]!.imports) if ('module' in one) staticModules(model, one.module, into)
  return into
}

/**
 * A model with a package that needs another one's effect, and what its runs are given. Two
 * packages are added: a module the walk imports (`home`) holds the polyfill, then the
 * needing one; another the walk imports may hold the needing one alone (`alone`, -1: none),
 * and the entry may hold the polyfill (`atEntry`: then every later package has it). Null: the
 * walk imports no module to put them in.
 */
interface Needing { model: Model; happens: Eventful; home: number; alone: number; atEntry: boolean }

function withNeeds(model: Model, seed: number): Needing | null {
  const rng = mulberry32(seed ^ 0x9e3779b9)
  const int = (n: number) => Math.floor(rng() * n)
  const imported = [...new Set(model.steps.flat().map(([, to]) => to))].filter((m) => m !== 0)
  // Not one the entry reaches statically, when there is another: those two would be the entry's own.
  const fromEntry = staticModules(model, 0)
  const behind = imported.filter((m) => !fromEntry.has(m))
  const homes = behind.length > 0 ? behind : imported
  if (homes.length === 0) return null
  const home = homes[int(homes.length)]!
  const polyfill = model.packages
  const needing = model.packages + 1
  const modules = model.modules.map((module) => ({ imports: [...module.imports], dynamics: [...module.dynamics] }))
  modules[home]!.imports.push({ package: polyfill }, { package: needing })
  // A module that relies on the polyfill another one imported: on its own it fails, with and without the warm-up.
  const others = imported.filter((m) => m !== home && !fromEntry.has(m) && !staticModules(model, m).has(home))
  const alone = others.length > 0 && rng() < 0.6 ? others[int(others.length)]! : -1
  if (alone >= 0) modules[alone]!.imports.push({ package: needing })
  const atEntry = rng() < 0.25
  if (atEntry) modules[0]!.imports.push({ package: polyfill })
  return {
    model: { modules, packages: model.packages + 2, steps: model.steps },
    happens: { throwing: -1, stopBefore: -1, stop: 'dispose', needs: { polyfill, needing }, oneByOne: true, ahead: rng() < 0.75 },
    home, alone, atEntry,
  }
}

/** One import of the eventful walk: the module it named, how it ended (its value, `failed: ...` or `nothing set`), and its step. */
type Outcome = [to: number, outcome: string, step: number]

interface Trace {
  /** Packages and module bodies, as they were evaluated. */
  ran: string[]
  /** How many of `ran` were there when the entry was about to be imported, once it was, and after each step. */
  marks: number[]
  values: string[]
  /** Per package evaluated: whether the warm-up itself was importing it then. */
  byWarmUp: boolean[]
  violations: string[]
  /** Every package of the bundle (pk<n>), read from its gate. */
  bundled: string[]
  /** The background's: how many pauses it took, the packages no import made so far reached when they began, and whether the pause before one was quiet. */
  pauses: number
  byBackground: string[]
  quietBefore(name: string): boolean
  /** The pauses' two ends, each package's start and end and the stop, in order; and where in it the background's own packages started. */
  events: string[]
  backgroundStarts: number[]
  /** The eventful walk: each import it made. */
  outcomes: Outcome[]
}

interface Live { ran: string[]; turn: number; warming: string | null; byWarmUp: boolean[]; polyfilled?: boolean }

const loopTurn = () => new Promise<void>((resolve) => setImmediate(resolve))

/**
 * Write one model's source and packages under `dir`, bundle it, and run the walk: `plain`
 * with no warm-up, `gated` through the warm-up, `background` with the background started
 * once the entry is in and the walk's steps a random few turns of the loop apart. With
 * `eventful`: one package throws, an import may fail, and the background is stopped.
 */
async function run(model: Model, id: string, mode: 'plain' | 'gated' | 'background', seed = 0, eventful?: Eventful): Promise<Trace> {
  const gated = mode !== 'plain'
  const withBackground = mode === 'background'
  const rng = mulberry32(seed ^ 0x5bd1e995)
  const turns = (most: number) => Math.floor(rng() * (most + 1))
  const dir = path.join(root, id)
  const out = path.join(dir, 'out')
  await fsp.mkdir(path.join(dir, 'src'), { recursive: true })
  await fsp.mkdir(out, { recursive: true })
  const pkg = (k: number) => `rw-${RUN}-${id}-pk${k}`
  for (let k = 0; k < model.packages; k++) {
    const at = path.join(out, 'node_modules', pkg(k))
    // The one that throws is an ES module: its failed evaluation is kept, as the language says, and
    // an import of it fails again without running it again. So is the one that needs the polyfill.
    const throws = eventful?.throwing === k
    const needsMark = eventful?.needs?.needing === k
    await fsp.mkdir(at, { recursive: true })
    await fsp.writeFile(path.join(at, 'package.json'), JSON.stringify({ name: pkg(k), main: 'index.js', ...(throws || needsMark ? { type: 'module' } : {}) }))
    await fsp.writeFile(path.join(at, 'index.js'), [
      `const live = globalThis.__warmRandom[${JSON.stringify(id)}];`,
      `live.ran.push('pk${k}');`,
      `live.byWarmUp.push(live.warming === ${JSON.stringify(pkg(k))});`,
      throws ? `throw new Error('pk${k} threw');\nexport default 'pk${k}';`
        : needsMark ? `if (!live.polyfilled) throw new Error('pk${k} needs the polyfill');\nexport default 'pk${k}';`
          : eventful?.needs?.polyfill === k ? 'live.polyfilled = true;'
            : `module.exports = 'pk${k}';`,
    ].join('\n'))
  }
  // The polyfill is imported for its effect alone: no binding, and no part of a module's value.
  const bound = (one: Import): boolean => !('package' in one) || one.package !== eventful?.needs?.polyfill
  for (const [i, module] of model.modules.entries()) {
    const parts = module.imports.filter(bound).map((one) => ('package' in one ? `pk${one.package}` : `m${one.module}`))
    await fsp.writeFile(path.join(dir, 'src', `m${i}.ts`), [
      ...module.imports.map((one) => (!bound(one) ? `import '${pkg((one as { package: number }).package)}'`
        : 'package' in one ? `import pk${one.package} from '${pkg(one.package)}'` : `import { value as m${one.module} } from './m${one.module}.ts'`)),
      `;(globalThis as any).__warmRandom[${JSON.stringify(id)}].ran.push('m${i}')`,
      `export const value: string = 'm${i}(' + [${parts.join(', ')}].join(',') + ')'`,
      `export const dynamic: Record<string, () => Promise<unknown>> = { ${module.dynamics.map((j) => `m${j}: () => import('./m${j}.ts')`).join(', ')} }`,
      '',
    ].join('\n'))
  }
  const live: Live = { ran: [], turn: 0, warming: null, byWarmUp: [] }
  ;((globalThis as { __warmRandom?: { [id: string]: Live } }).__warmRandom ??= {})[id] = live
  const violations: string[] = []
  // What the background's pauses and the packages did, in order: a pause must be a quiet one.
  const events: string[] = []
  let bundled: string[] = []
  let pauses = 0
  let gate: string | null = null
  // The packages the imports made so far reach: one that begins outside them is the background's.
  const asked = staticPackages(model, 0)
  const byBackground: string[] = []
  const backgroundStarts: number[] = []
  let handedOver = false
  const outfile = path.join(out, `walk-p1-${randomUUID()}.mjs`)
  const warmUp = gated ? bundleWarmUp(outfile) : null
  await bundleEsm({
    entry: path.join(dir, 'src', 'm0.ts'), outfile, banner: BANNER, resolveParent: () => undefined, split: true,
    ...(warmUp ? { transform: warmUp.transform } : {}),
  })
  if (warmUp) {
    gate = (await warmUp.finish())!
    // Watch the warm-up's own imports: one at a time, a turn of the loop before each.
    const module = await import(gate) as { graph: BundleGraph; packages: Array<() => Promise<unknown>> }
    let turnOfLast = -1
    module.packages.forEach((load, n) => {
      module.packages[n] = async () => {
        if (live.warming !== null) violations.push(`${module.graph.names[n]} started while ${live.warming} was being evaluated`)
        if (live.turn === turnOfLast) violations.push(`${module.graph.names[n]} started in the turn of the package before it`)
        turnOfLast = live.turn
        live.warming = module.graph.names[n]!
        const short = `pk${module.graph.names[n]!.split('-pk')[1]}`
        events.push(`start ${short}`)
        if (!asked.has(Number(short.slice(2)))) { byBackground.push(short); backgroundStarts.push(events.length - 1) }
        try { return await load() } finally { live.warming = null; events.push(`end ${short}`) }
      }
    })
    bundled = module.graph.names.map((name) => `pk${name.split('-pk')[1]}`)
    await warmBundlePackages(gate, {
      yieldTurn: async () => { await loopTurn(); live.turn++ },
      pause: async () => {
        pauses++
        events.push('pause')
        for (let n = 1 + turns(2); n > 0; n--) await loopTurn()
        events.push('resume')
      },
    })
  }
  const marks = [live.ran.length]
  const held = new Map<number, { value: string; dynamic: { [name: string]: () => Promise<unknown> } }>()
  held.set(0, await import(outfile))
  marks.push(live.ran.length)
  // Once the entry is in, as the loader starts it.
  const rest = withBackground && gate ? warmBundleRest(gate) : Promise.resolve()
  const values = [held.get(0)!.value]
  const outcomes: Outcome[] = []
  const steps = eventful?.oneByOne ? model.steps.flat().map((one) => [one]) : model.steps
  try {
    if (eventful?.ahead) await rest
    for (const [step, group] of steps.entries()) {
      // The background gets a random few turns ahead of each step: sometimes it came to the chunk first.
      if (withBackground) for (let n = turns(6); n > 0; n--) await loopTurn()
      if (!eventful) {
        for (const [, to] of group) staticPackages(model, to, asked)
        const got = await Promise.all(group.map(([from, to]) => held.get(from)!.dynamic[`m${to}`]!())) as Array<{ value: string; dynamic: { [name: string]: () => Promise<unknown> } }>
        for (const [n, [, to]] of group.entries()) { held.set(to, got[n]!); values.push(got[n]!.value) }
        marks.push(live.ran.length)
        continue
      }
      if (withBackground && eventful.stopBefore === step) {
        if (eventful.stop === 'dispose') stopBundleWarm(gate!)
        else { stopLeaderClocks(); handedOver = true }
        events.push('stop')
        // Before the first step nothing else is going on, so the background's end is waited for:
        // whatever it starts after the stop is then counted, all of it. At a later step the walk
        // goes on at once, and the package it had come out of its pause for meets the imports.
        if (step === 0) await rest
      }
      // Only from a module the walk holds: one whose import failed leads nowhere.
      const taken = group.filter(([from]) => held.has(from))
      for (const [, to] of taken) staticPackages(model, to, asked)
      const got = await Promise.allSettled(taken.map(([from, to]) => held.get(from)!.dynamic[`m${to}`]!()))
      for (const [n, [, to]] of taken.entries()) {
        const one = got[n]!
        if (one.status === 'rejected') { outcomes.push([to, `failed: ${one.reason instanceof Error ? one.reason.message : String(one.reason)}`, step]); continue }
        const module = one.value as { value?: string; dynamic: { [name: string]: () => Promise<unknown> } }
        // A module whose evaluation failed once can be handed out again with nothing set in it.
        if (typeof module.value !== 'string') { outcomes.push([to, 'nothing set', step]); continue }
        held.set(to, module as { value: string; dynamic: { [name: string]: () => Promise<unknown> } })
        outcomes.push([to, module.value, step])
      }
      marks.push(live.ran.length)
    }
    await rest
  } finally {
    if (handedOver) resumeLeaderClocks()
  }
  // A package the background evaluated came after a pause in which none was evaluated: back from
  // its start, the pause's two ends with no package between or after them. (The stop of an
  // eventful walk may fall after them: the background had come out of its pause for that package.)
  const startsOf = new Map<string, number>()
  events.forEach((event, at) => { if (event.startsWith('start ')) startsOf.set(event.slice(6), at) })
  const quietBefore = (name: string): boolean => {
    const at = startsOf.get(name)!
    const resumed = events.lastIndexOf('resume', at)
    const paused = events.lastIndexOf('pause', resumed)
    return resumed >= 0 && paused >= 0 && events.slice(paused + 1, at).every((event) => event === 'resume' || event === 'stop')
  }
  return { ran: [...live.ran], marks, values, byWarmUp: [...live.byWarmUp], violations, bundled, pauses, byBackground, quietBefore, events, backgroundStarts, outcomes }
}

const isPackage = (name: string) => name.startsWith('pk')
const noValue = (outcome: string) => outcome === 'nothing set' || outcome.startsWith('failed: ')
/**
 * How each import ended, as two runs are compared: as it ended, but for an import of a module
 * that had failed, made in the same group of imports as that failure. Imports of one module
 * started together meet its failing evaluation under way, and the warm-up moves that timing.
 * Whether the runtime's module with nothing set (asTheLanguageSays) comes of that is not
 * known, so there the two answers read as one thing, 'no value', and only when they failed
 * as the first one did or had nothing set: another failure stays what it is, and so does
 * every import made in a later group.
 */
function ends(outcomes: Outcome[]): Array<[number, string]> {
  const failures = new Map<number, { outcome: string; step: number }>()
  return outcomes.map(([to, outcome, step]) => {
    const failed = failures.get(to)
    if (!failed) {
      if (noValue(outcome)) failures.set(to, { outcome, step })
      return [to, outcome]
    }
    return [to, failed.step === step && (outcome === 'nothing set' || outcome === failed.outcome) ? 'no value' : outcome]
  })
}
/** Where the run with no warm-up got a module with nothing set from a later import of a failed module (seed and module). */
const emptyWithNoWarmUp: string[] = []
/**
 * The outcomes of the run with no warm-up, put right in one place before the two runs are
 * compared: a later import of a module that had failed must fail again the same way (a failed
 * evaluation is kept), and this runtime sometimes hands out a module with nothing set
 * instead, in a process that holds no warm-up at all and not at every run (seed 312: the
 * plain run did, the warmed run failed as the language says). Where the plain run did that
 * and the warmed run failed as the first time, the plain run's answer is read as that
 * failure, and noted. The other way round is not: a warm-up that turns a failure into a
 * module with nothing set stays a difference.
 */
function asTheLanguageSays(plain: Outcome[], warmed: Outcome[], at: string): Outcome[] {
  const first = new Map<number, string>()
  return plain.map(([to, outcome, step], position): Outcome => {
    const failed = first.get(to)
    if (failed === undefined) {
      if (noValue(outcome)) first.set(to, outcome)
      return [to, outcome, step]
    }
    const there = warmed[position]
    if (outcome !== 'nothing set' || !failed.startsWith('failed: ') || there?.[0] !== to || there[1] !== failed) return [to, outcome, step]
    emptyWithNoWarmUp.push(`${at} m${to}`)
    return [to, failed, step]
  })
}
/** The imports of a module that had failed which failed again another way than the first time: none should. */
function failedAnotherWay(outcomes: Outcome[]): string[] {
  const first = new Map<number, string>()
  const other: string[] = []
  for (const [to, outcome] of outcomes) {
    const failed = first.get(to)
    if (failed === undefined) { if (noValue(outcome)) first.set(to, outcome) } else if (outcome.startsWith('failed: ') && failed.startsWith('failed: ') && outcome !== failed) other.push(`m${to}: ${outcome} after ${failed}`)
  }
  return other
}
/** The packages the gate was asked to import more than once (the module cache would hide a second evaluation). */
const startedTwice = (trace: Trace): string[] => {
  const starts = trace.events.filter((event) => event.startsWith('start '))
  return starts.filter((event, at) => starts.indexOf(event) !== at)
}
/**
 * What the seeds run must hold to show anything. The stops that would show a background
 * ignoring them: before the first step, with two or more packages nobody had evaluated. And
 * `needs`: a module that holds the polyfill, then the package that needs it, loaded with no
 * warm-up, in a bundle whose entry does not hold the polyfill, with the background given its
 * time first (a warm-up that takes the needing package ahead breaks exactly that one).
 */
const telling = { dispose: 0, handover: 0, needs: 0 }
const sorted = (names: Iterable<string>) => [...names].sort()

describe('the bundle warm-up on random import graphs', () => {
  it.each(SEEDS)('seed=%i: only the packages the imports made so far reach, each by the warm-up, one per turn; same values as no warm-up', async (seed) => {
    const model = generate(seed)
    const at = `seed=${seed}`
    const value = (i: number): string => `m${i}(${model.modules[i]!.imports.map((one) => ('package' in one ? `pk${one.package}` : value(one.module))).join(',')})`

    const gated = await run(model, `s${seed}g`, 'gated')
    const plain = await run(model, `s${seed}p`, 'plain')
    const background = await run(model, `s${seed}b`, 'background', seed)

    // Every chunk loaded, and holds what the graph says and what no warm-up gives.
    const expected = [value(0), ...model.steps.flat().map(([, to]) => value(to))]
    expect(gated.values, at).toEqual(expected)
    expect(plain.values, at).toEqual(expected)

    // Before the entry: exactly the packages its static graph reaches, and none of its code.
    const reached = staticPackages(model, 0)
    const names = () => sorted([...reached].map((k) => `pk${k}`))
    expect(sorted(gated.ran.slice(0, gated.marks[0])), at).toEqual(names())
    expect(plain.marks[0], at).toBe(0)

    // Once the entry is imported and after each step: exactly what the imports made so far
    // reach, nothing a dynamic import nobody ran leads to. The same as with no warm-up.
    for (let n = 1; n < gated.marks.length; n++) {
      if (n > 1) for (const [, to] of model.steps[n - 2]!) staticPackages(model, to, reached)
      expect(sorted(gated.ran.slice(0, gated.marks[n]).filter(isPackage)), `${at} step=${n - 1}`).toEqual(names())
      expect(sorted(plain.ran.slice(0, plain.marks[n]).filter(isPackage)), `${at} step=${n - 1} (no warm-up)`).toEqual(names())
    }

    // Every package was evaluated by the warm-up itself, never with the file that imports it,
    // one at a time and each after a turn of the loop.
    expect(gated.byWarmUp.every(Boolean), at).toBe(true)
    expect(gated.byWarmUp.length, at).toBe(gated.ran.filter(isPackage).length)
    expect(gated.violations, at).toEqual([])
    expect(startedTwice(gated), at).toEqual([])
    expect(plain.byWarmUp.some(Boolean), at).toBe(false)

    // The packages come in the order the imports themselves take them, when no two imports ran at once.
    if (model.steps.every((group) => group.length === 1)) expect(gated.ran.filter(isPackage), at).toEqual(plain.ran.filter(isPackage))

    // With the background, its packages and the walk's imports interleaved: the same values,
    // before the entry still only the entry's packages.
    expect(background.values, at).toEqual(expected)
    expect(sorted(background.ran.slice(0, background.marks[0])), at).toEqual(sorted([...staticPackages(model, 0)].map((k) => `pk${k}`)))
    // Once it is through: every package of the bundle, each once, whoever asked first.
    expect(sorted(background.ran.filter(isPackage)), at).toEqual(sorted(background.bundled))
    // The packages a module's static graph reaches came before its code.
    for (const [position, name] of background.ran.entries()) {
      if (isPackage(name)) continue
      for (const k of staticPackages(model, Number(name.slice(1)))) {
        const evaluatedAt = background.ran.indexOf(`pk${k}`)
        expect(evaluatedAt >= 0 && evaluatedAt < position, `${at}: pk${k} before ${name}`).toBe(true)
      }
    }
    // Each by the warm-up itself, one at a time and after a turn of the loop.
    expect(background.byWarmUp.every(Boolean), at).toBe(true)
    expect(background.byWarmUp.length, at).toBe(background.bundled.length)
    expect(background.violations, at).toEqual([])
    expect(startedTwice(background), at).toEqual([])
    // The ones no import had reached are the background's: each after a pause in which no package was evaluated.
    for (const name of background.byBackground) expect(background.quietBefore(name), `${at}: a quiet pause before ${name}`).toBe(true)
    expect(background.pauses, at).toBeGreaterThanOrEqual(background.byBackground.length)

    // With a package that throws and a stop of the background: every import ends as it does
    // with no warm-up, and the first import of a module fails exactly when its static graph
    // reaches that package. A later import of a module that failed fails the same way; made
    // together with the one that failed, it may get a module with nothing set instead (`ends`).
    const happens = eventsOf(model, seed)
    const eventful = await run(model, `s${seed}e`, 'background', seed, happens)
    const untouched = await run(model, `s${seed}t`, 'plain', seed, happens)
    const what = `${at} throwing=pk${happens.throwing} ${happens.stop} before step ${happens.stopBefore}`
    // Counted before any check of this run: the last test reads what the seeds did, not how they ended.
    const stopAt = eventful.events.indexOf('stop')
    const left = eventful.bundled.length - eventful.events.slice(0, Math.max(stopAt, 0)).filter((event) => event.startsWith('start ')).length
    if (stopAt >= 0 && happens.stopBefore === 0 && left >= 2) telling[happens.stop]++
    expect(ends(eventful.outcomes), what).toEqual(ends(asTheLanguageSays(untouched.outcomes, eventful.outcomes, at)))
    expect(failedAnotherWay(eventful.outcomes), what).toEqual([])
    const reachedThere = staticPackages(model, 0)
    const met = new Set<number>()
    for (const [to, outcome] of eventful.outcomes) {
      staticPackages(model, to, reachedThere)
      if (met.has(to)) continue
      met.add(to)
      expect(outcome, `${what}: m${to}`).toBe(staticPackages(model, to).has(happens.throwing) ? `failed: pk${happens.throwing} threw` : value(to))
    }
    // Every package an import reached was evaluated (the ones behind a file that then failed too),
    // none twice, each by the warm-up, one at a time and after a turn of the loop.
    const evaluated = eventful.ran.filter(isPackage)
    expect(new Set(evaluated).size, what).toBe(evaluated.length)
    for (const k of reachedThere) expect(evaluated, `${what}: pk${k}`).toContain(`pk${k}`)
    expect(eventful.byWarmUp.every(Boolean), what).toBe(true)
    expect(eventful.byWarmUp.length, what).toBe(evaluated.length)
    expect(eventful.violations, what).toEqual([])
    expect(startedTwice(eventful), what).toEqual([])
    // The packages a module's static graph reaches came before its code.
    for (const [position, name] of eventful.ran.entries()) {
      if (isPackage(name)) continue
      for (const k of staticPackages(model, Number(name.slice(1)))) {
        const evaluatedAt = eventful.ran.indexOf(`pk${k}`)
        expect(evaluatedAt >= 0 && evaluatedAt < position, `${what}: pk${k} before ${name}`).toBe(true)
      }
    }
    for (const name of eventful.byBackground) expect(eventful.quietBefore(name), `${what}: a quiet pause before ${name} in ${eventful.events.join(' ')}`).toBe(true)
    // After the stop the background evaluates nothing it had not already asked for: at most the
    // one package it had come out of its pause for, and none once a pause ended after the stop.
    if (stopAt >= 0) {
      const resumedAt = eventful.events.indexOf('resume', stopAt)
      const after = eventful.backgroundStarts.filter((position) => position > stopAt)
      expect(after.length, `${what}: ${eventful.events.slice(stopAt).join(' ')}`).toBeLessThanOrEqual(1)
      for (const position of after) expect(resumedAt < 0 || position < resumedAt, `${what}: ${eventful.events.slice(stopAt).join(' ')}`).toBe(true)
    } else {
      // Never stopped: it went through every package of the bundle.
      expect(sorted(evaluated), what).toEqual(sorted(eventful.bundled))
    }

    // With a package that needs another one's effect: every import ends as it does with no
    // warm-up, whatever time the background had. The polyfill's order is the plugin's own.
    const needing = withNeeds(model, seed)
    if (!needing) return
    const { needs } = needing.happens
    const warmed = await run(needing.model, `s${seed}n`, 'background', seed, needing.happens)
    const unwarmed = await run(needing.model, `s${seed}u`, 'plain', seed, needing.happens)
    const which = `${at} polyfill=pk${needs!.polyfill} needing=pk${needs!.needing} in m${needing.home}${needing.alone >= 0 ? `, alone in m${needing.alone}` : ''}${needing.atEntry ? ', polyfill at the entry' : ''}${needing.happens.ahead ? ', background first' : ''}`
    const loaded = unwarmed.outcomes.find(([to]) => to === needing.home)
    if (loaded && !noValue(loaded[1]) && !needing.atEntry && needing.happens.ahead) telling.needs++
    expect(warmed.outcomes, which).toEqual(asTheLanguageSays(unwarmed.outcomes, warmed.outcomes, at))
    // The packages a module's static graph reaches came before its code, the polyfill before the one that needs it there.
    for (const [position, name] of warmed.ran.entries()) {
      if (isPackage(name)) continue
      for (const k of staticPackages(needing.model, Number(name.slice(1)))) {
        const evaluatedAt = warmed.ran.indexOf(`pk${k}`)
        expect(evaluatedAt >= 0 && evaluatedAt < position, `${which}: pk${k} before ${name}`).toBe(true)
      }
    }
    const evaluatedThere = warmed.ran.filter(isPackage)
    expect(new Set(evaluatedThere).size, which).toBe(evaluatedThere.length)
    expect(warmed.byWarmUp.every(Boolean), which).toBe(true)
    expect(warmed.violations, which).toEqual([])
    expect(startedTwice(warmed), which).toEqual([])
    for (const name of warmed.byBackground) expect(warmed.quietBefore(name), `${which}: a quiet pause before ${name}`).toBe(true)
  })

  // A stop shows a background that ignores it only while packages are left for it to evaluate:
  // the seeds run must hold such a stop of each kind (seeds 4 and 5 of the default 8), and the
  // dependent packages' case with the background first (seeds 4, 5 and 7).
  it.skipIf(ASKED.includes(',') || SEEDS.length < 8)('the seeds run hold the cases that tell: a stop of each kind while the background still has packages to evaluate, and the dependent packages with the background first', () => {
    expect(telling.dispose, 'a dispose before the first step with two or more packages left').toBeGreaterThan(0)
    expect(telling.handover, 'a switch stop before the first step with two or more packages left').toBeGreaterThan(0)
    expect(telling.needs, 'a module with the polyfill and the package that needs it, loaded with no warm-up, the background first').toBeGreaterThan(0)
  })
})

describe('the import forms Bun writes', () => {
  it('every mention of a file of the bundle is a static import the warm-up read or a dynamic import it gated', async () => {
    const dir = path.join(root, 'forms')
    await fsp.mkdir(path.join(dir, 'src'), { recursive: true })
    const source: { [name: string]: string } = {
      'a.ts': [
        "import 'side-effect-pkg'",
        "import def from 'default-pkg'",
        "import * as ns from 'ns-pkg'",
        "import { named as renamed, other } from 'named-pkg'",
        "import sub from '@scope/pkg/sub/path.js'",
        "export * from './shared.ts'",
        "export { deep as deeper } from './shared2.ts'",
        "import { shared } from './shared.ts'",
        'export async function activate() {',
        "  const b = await import('./b.ts')",
        '  const [c, d] = await Promise.all([import(\'./c.ts\'), import("./d.ts")])',
        '  const e = await import(`./e.ts`)',
        '  return [def, ns, renamed, other, sub, shared, b, c, d, e]',
        '}',
        "export const lazy = () => import('./b.ts').then((m) => m.b)",
        '',
      ].join('\n'),
      'shared.ts': "import y from 'shared-pkg'\nexport const shared = 'shared:' + y\nexport const more = 1\n",
      'shared2.ts': 'export const deep = 2\nexport let counter = 0\nexport function bump() { counter++ }\n',
      'b.ts': [
        "import 'b-side-effect'",
        "import x from 'b-pkg'",
        "import { shared } from './shared.ts'",
        "import { deep, bump } from './shared2.ts'",
        "export * from './shared2.ts'",
        'export const b = () => [x, shared, deep, bump()]',
        "export const again = () => import('./a.ts')",
        '',
      ].join('\n'),
      'c.ts': [
        'declare const require: (id: string) => unknown',
        "const lib = require('c-required-pkg')",
        "export const c = [lib, await import('c-dynamic-pkg')]",
        "export { shared as reshared } from './shared.ts'",
        '',
      ].join('\n'),
      'd.ts': "import { d2 } from './d2.ts'\nexport const d = d2 + 1\nexport const back = () => import('./c.ts')\n",
      'd2.ts': "import z from 'd2-pkg'\nimport { shared } from './shared.ts'\nexport const d2 = z.length + shared.length\n",
      'e.ts': 'export const e = 5\n',
    }
    for (const [name, text] of Object.entries(source)) await fsp.writeFile(path.join(dir, 'src', name), text)
    const stem = `forms-p1-${randomUUID()}`
    const outfile = path.join(dir, 'out', `${stem}.mjs`)
    const warmUp = bundleWarmUp(outfile)

    const files = await bundleEsm({ entry: path.join(dir, 'src', 'a.ts'), outfile, banner: BANNER, resolveParent: () => undefined, split: true, transform: warmUp.transform })
    const gate = (await warmUp.finish())!
    const { graph } = await import(gate) as { graph: BundleGraph }
    const texts = await Promise.all(files.map((file) => fsp.readFile(file, 'utf8')))
    const count = (text: string, what: string) => text.split(what).length - 1

    // Every package a file imports with a statement, in whatever form; not one taken by require() or import().
    expect(sorted(graph.names)).toEqual(sorted(['side-effect-pkg', 'default-pkg', 'ns-pkg', 'named-pkg', '@scope/pkg/sub/path.js', 'shared-pkg', 'b-side-effect', 'b-pkg', 'd2-pkg']))
    // The entry reaches its own and the shared file's; the rest wait for their chunk.
    const entryAt = graph.keys.indexOf('')
    expect(graph.keys).toHaveLength(files.length)
    expect(sorted(graph.uses[entryAt]!.map((n) => graph.names[n]!))).toEqual(sorted(['side-effect-pkg', 'default-pkg', 'ns-pkg', 'named-pkg', '@scope/pkg/sub/path.js']))
    // A file of the bundle is named only by a static import the graph holds or by a gated
    // dynamic import (which names the gate, then the file).
    const gatedSite = `import("./${stem}-warm.mjs").then((g) => g.before("`
    const mentions = texts.reduce((sum, text) => sum + count(text, `${stem}-`), 0)
    const gatedSites = texts.reduce((sum, text) => sum + count(text, gatedSite), 0)
    const staticImports = graph.imports.reduce((sum, to) => sum + to.length, 0)
    // What the bundler itself counted, and what makes a bundle fall back to every package at the start.
    expect(graph.unread).toBe(0)
    expect(gatedSites).toBeGreaterThanOrEqual(5)
    expect(staticImports).toBeGreaterThanOrEqual(4)
    expect(mentions).toBe(staticImports + 2 * gatedSites)
    for (const text of texts) expect(count(text, `import("./${stem}-`)).toBe(2 * count(text, gatedSite))
    // The same read a second way, by Bun's own scan of each output: every import statement it
    // finds is one the warm-up read, of a package or of a file of the bundle. A statement in a
    // form the warm-up does not read is an edge its graph misses, and one of a package is
    // counted nowhere else.
    const { Transpiler } = (globalThis as unknown as { Bun: { Transpiler: new (options: { loader: 'js' }) => { scanImports(code: string): Array<{ path: string; kind: string }> } } }).Bun
    const scanner = new Transpiler({ loader: 'js' })
    let scanned = 0
    for (const [n, text] of texts.entries()) {
      const statements = scanner.scanImports(text).filter((one) => one.kind === 'import-statement').map((one) => one.path)
      const read = bundleFileImports(text)
      const ofPackages = statements.filter((spec) => !spec.startsWith('.') && !spec.startsWith('/') && !spec.includes(':') && !isBuiltin(spec))
      expect(sorted(new Set(ofPackages)), files[n]).toEqual(sorted(read.packages))
      expect(sorted(new Set(statements.filter((spec) => spec.startsWith('./')))), files[n]).toEqual(sorted(new Set(read.files.map((name) => `./${name}`))))
      scanned += statements.length
    }
    // The scan found the statements at all: the nine packages', and the files' four or more.
    expect(scanned).toBeGreaterThanOrEqual(9 + 4)
    // A side-effect import of a package keeps no binding in what Bun writes: those two are the
    // packages some file imports only for its effect.
    expect(sorted(graph.effectOnly.map((n) => graph.names[n]!))).toEqual(['b-side-effect', 'side-effect-pkg'])
    // The order the warm-up evaluates in (a file's imported files first, then its own packages)
    // is the order an import takes them only because Bun writes a file's imports of the bundle's
    // files before its imports of packages, whatever the source had (a.ts and b.ts have packages first).
    for (const text of texts) {
      const kinds = [...text.matchAll(/^import\s*(?:[^;"']*?\bfrom\s*)?"([^"]+)";?/gm)]
        .map(([, spec]) => (spec!.startsWith(`./${stem}`) ? 'file' : spec!.startsWith('node:') ? '' : 'package'))
        .filter(Boolean)
      expect(kinds, kinds.join(' ')).toEqual([...kinds.filter((kind) => kind === 'file'), ...kinds.filter((kind) => kind === 'package')])
    }
    const orders = texts.map((text) => [...text.matchAll(/^import\s*(?:[^;"']*?\bfrom\s*)?"([^"]+)";?/gm)].map(([, spec]) => spec!))
    expect(orders.some((specs) => specs.some((spec) => spec.startsWith(`./${stem}`)) && specs.some((spec) => !spec.startsWith('.') && !spec.startsWith('node:')))).toBe(true)
  })
})
