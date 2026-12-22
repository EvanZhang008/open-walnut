/**
 * When the npm packages of a plugin's bundle are evaluated (src/core/plugins/plugin-bundle-warm.ts;
 * what its files import and its gate file: plugin-bundle-gate.test.ts).
 *
 * 2026-11-29: a server's stall after each start was one turn that evaluated every package
 * a plugin's private copy of the core imports, so each is evaluated in a turn of its own
 * before the file that imports it. 2026-12-17: that was every package ANY file imports,
 * before the entry, so every start held the loop for packages behind dynamic imports the
 * start never runs. Now the entry waits only for the packages its own static graph
 * reaches, and a file behind a dynamic import for its own. Left to the first use, those
 * held the loop while someone waited on that use (on the dev-host fixture a model SDK:
 * about 0.2 s before the first model call), so once the entry is in they follow in the
 * background, one after each pause, and an import that comes first still gets its own at
 * once.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { pathToFileURL } from 'node:url'

// What the warm-up logs is how a start or a first use is read afterwards (which packages held
// the loop, when, for which chunk), so its lines are captured.
const logged = vi.hoisted(() => ({ lines: [] as Array<{ level: string; message: string; meta?: { [field: string]: unknown } }> }))
vi.mock('../../src/logging/index.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/logging/index.js')>()
  return {
    ...actual,
    createSubsystemLogger: (subsystem: string) => ({
      ...actual.createSubsystemLogger(subsystem),
      info: (message: string, meta?: { [field: string]: unknown }) => { logged.lines.push({ level: 'info', message, meta }) },
      warn: (message: string, meta?: { [field: string]: unknown }) => { logged.lines.push({ level: 'warn', message, meta }) },
    }),
  }
})

// The background asks for its turn after a wake (core/background-turns.ts): a test can answer
// that ask itself. Left alone, the real one answers.
const wake = vi.hoisted(() => ({ ask: null as null | ((name: string) => unknown) }))
vi.mock('../../src/core/background-turns.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/core/background-turns.js')>()
  return { ...actual, backgroundTurn: (name: string) => (wake.ask ? wake.ask(name) : actual.backgroundTurn(name)) }
})

import {
  BACKGROUND_FILES_PER_TURN,
  BACKGROUND_GAP_MS,
  SLOW_PACKAGE_MS,
  WARM_BUDGET_MS,
  bundleWarmUpMs,
  openBundlesForTesting,
  resetBundleWarmForTesting,
  stopBundleWarm,
  warmBundlePackages,
  warmBundleRest,
} from '../../src/core/plugins/plugin-bundle-warm.js'
import { newBundleEntry } from '../../src/core/plugins/plugin-bundle-files.js'
import { bundleWarmUp, type BundleGraph } from '../../src/core/plugins/plugin-bundle-gate.js'
import { APP_IDLE_MS, __resetBackgroundTurnsForTest, disableWakeTurns, noteAppRequest, wakeWindowOpen } from '../../src/core/background-turns.js'
import { resumeLeaderClocks, stopLeaderClocks } from '../../src/lib/leader-clocks.js'
import { __resetSleepLedgerForTest } from '../../src/lib/sleep-ledger.js'
import { SLOW_ENTRY_MS, noteSlowEvaluation } from '../../src/core/plugins/plugin-module.js'

let dir: string

const loopTurn = () => new Promise<void>((resolve) => setImmediate(resolve))
/** Until `check` passes, looked at once a turn of the loop: no timer, so it waits the same when a test fakes them (vi.waitFor moves fake timers on). */
async function until(check: () => void): Promise<void> {
  const giveUpAt = performance.now() + 5_000
  for (;;) {
    try { check(); return } catch (err) { if (performance.now() > giveUpAt) throw err }
    await loopTurn()
  }
}
/** Some turns of the loop: what a promise that settled or a pause that ended leads to at once has happened. */
async function loopTurns(count = 20): Promise<void> {
  for (let n = 0; n < count; n++) await loopTurn()
}

/** What the fake packages and chunks of a test write down as they are evaluated. */
interface Record { turn: number; evaluated: Array<[string, number]> }
const record = (): Record => {
  const made: Record = { turn: 0, evaluated: [] }
  ;(globalThis as { __bundleWarm?: Record }).__bundleWarm = made
  return made
}
const NOTE = (name: string) => `{ const w = globalThis.__bundleWarm; w.evaluated.push([${JSON.stringify(name)}, w.turn]); }`

beforeEach(async () => {
  resetBundleWarmForTesting()
  logged.lines.length = 0
  dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'plugin-bundle-warm-'))
})

afterEach(async () => {
  resetBundleWarmForTesting()
  delete (globalThis as { __bundleWarm?: Record }).__bundleWarm
  delete (globalThis as { __bundleSpend?: unknown }).__bundleSpend
  delete (globalThis as { __bundleHeld?: unknown }).__bundleHeld
  delete (globalThis as { __bundlePolyfilled?: unknown }).__bundlePolyfilled
  wake.ask = null
  await fsp.rm(dir, { recursive: true, force: true })
})

/** A CommonJS package beside the bundle that notes its evaluation. */
async function fakePackage(name: string, body = `${NOTE(name)}\nmodule.exports = ${JSON.stringify(name)};`): Promise<void> {
  const pkg = path.join(dir, 'node_modules', name)
  await fsp.mkdir(pkg, { recursive: true })
  await fsp.writeFile(path.join(pkg, 'package.json'), JSON.stringify({ name, main: 'index.js' }))
  await fsp.writeFile(path.join(pkg, 'index.js'), body)
}

/** An ES module package whose evaluation waits at its top level until the test lets it go (`release`), and notes its start and its end. */
async function heldPackage(name: string): Promise<void> {
  const pkg = path.join(dir, 'node_modules', name)
  await fsp.mkdir(pkg, { recursive: true })
  await fsp.writeFile(path.join(pkg, 'package.json'), JSON.stringify({ name, type: 'module', main: 'index.js' }))
  await fsp.writeFile(path.join(pkg, 'index.js'), [
    'const w = globalThis.__bundleWarm;',
    `w.evaluated.push([${JSON.stringify(`${name}:start`)}, w.turn]);`,
    `await new Promise((resolve) => { (globalThis.__bundleHeld ??= {})[${JSON.stringify(name)}] = resolve; });`,
    `w.evaluated.push([${JSON.stringify(`${name}:end`)}, w.turn]);`,
    `export default ${JSON.stringify(name)};`,
  ].join('\n'))
}
const release = (name: string): void => { (globalThis as { __bundleHeld?: { [name: string]: () => void } }).__bundleHeld![name]!() }

/**
 * `pkg-polyfill`, imported for what evaluating it does, and `pkg-needs`, which needs that at its
 * own evaluation: an ES module, so one evaluated without the polyfill has failed for good.
 */
async function polyfillPackages(): Promise<void> {
  await fakePackage('pkg-polyfill', `${NOTE('pkg-polyfill')}\nglobalThis.__bundlePolyfilled = true;\n`)
  const pkg = path.join(dir, 'node_modules', 'pkg-needs')
  await fsp.mkdir(pkg, { recursive: true })
  await fsp.writeFile(path.join(pkg, 'package.json'), JSON.stringify({ name: 'pkg-needs', type: 'module', main: 'index.js' }))
  await fsp.writeFile(path.join(pkg, 'index.js'), `${NOTE('pkg-needs')}\nif (!globalThis.__bundlePolyfilled) throw new Error('pkg-needs: the polyfill is not loaded');\nexport default 'pkg-needs';\n`)
}

/**
 * A bundle as bundleExternalPlugin writes one: each file's text goes through the warm-up's
 * transform, then the gate. `files` is by key ('' the entry); `{stem}` in a text is the stem.
 */
async function writeBundle(files: { [key: string]: string }, name = 'probe'): Promise<{ entry: string; gate: string; stem: string; file(key: string): string }> {
  const stem = `${name}-p1-${randomUUID()}`
  const file = (key: string): string => path.join(dir, key ? `${stem}-${key}.mjs` : `${stem}.mjs`)
  const warmUp = bundleWarmUp(file(''))
  for (const [key, code] of Object.entries(files)) {
    await fsp.writeFile(file(key), warmUp.transform(code.replaceAll('{stem}', stem), file(key)))
  }
  return { entry: file(''), gate: (await warmUp.finish())!, stem, file }
}

/** The turns a warm-up takes, counted; on a clock that stands still, so that no result or log line depends on how long this host took over a package. */
const turns = (made: Record) => ({ yieldTurn: async () => { made.turn++ }, now: () => 0 })
const names = (made: Record) => made.evaluated.map(([name]) => name)
/** A pause the test ends by hand: the background waits in it until `end()`. */
function handPause() {
  const waiting: Array<() => void> = []
  const hand = {
    asked: 0,
    pause: () => new Promise<void>((resolve) => { hand.asked++; waiting.push(resolve) }),
    /** The background is in its pause number `n`. */
    reached: (n: number) => until(() => { expect(hand.asked).toBe(n); expect(waiting).toHaveLength(1) }),
    end: () => { waiting.shift()!() },
    /** The background ends (`rest`) with no further pause: one it took instead fails here, at once, not by hanging. */
    over: async (rest: Promise<void>): Promise<void> => {
      let ended = false
      void rest.then(() => { ended = true })
      await until(() => expect(ended || waiting.length > 0).toBe(true))
      expect(waiting, 'the background took another pause').toHaveLength(0)
      await rest
    },
  }
  return hand
}
const linesOf = (start: string) => logged.lines.filter((line) => line.message.startsWith(start))
const budgetLines = () => linesOf('plugin bundles: a package was still being evaluated at its budget')
const outOfTimeLines = () => linesOf('plugin bundles: warm-up ran out of time')

describe('warmBundlePackages', () => {
  it('evaluates before the entry only the packages its static graph reaches, each in a turn of its own, once', async () => {
    const made = record()
    for (const name of ['pkg-a', 'pkg-b', 'pkg-c', 'pkg-d']) await fakePackage(name)
    const bundle = await writeBundle({
      '': `import"./{stem}-shared01.mjs";\nimport a from "pkg-a";\n${NOTE('entry')}\nexport const value = () => import("./{stem}-later001.mjs").then((m) => [a, m.c]);\n`,
      shared01: `import b from "pkg-b";\n${NOTE('shared')}\nexport { b };\n`,
      later001: `import { b } from "./{stem}-shared01.mjs";\nimport c from "pkg-c";\nimport a from "pkg-a";\n${NOTE('later')}\nexport { c };\n`,
      never001: 'import d from "pkg-d";\nexport { d };\n',
    })

    const result = await warmBundlePackages(bundle.gate, turns(made))

    // pkg-c and pkg-d are behind dynamic imports: the start does not evaluate them.
    expect(result).toEqual({ packages: 2, failed: 0, skipped: 0 })
    expect(made.evaluated.map(([name]) => name)).toEqual(['pkg-b', 'pkg-a'])
    expect(new Set(made.evaluated.map(([, turn]) => turn)).size).toBe(2)
    // The entry's own imports land on the same module records: nothing is evaluated again.
    const mod = await import(bundle.entry)
    expect(made.evaluated.map(([name]) => name)).toEqual(['pkg-b', 'pkg-a', 'shared', 'entry'])
    // The chunk's package comes when its import runs, in a turn of its own, before the chunk.
    expect(await mod.value()).toEqual(['pkg-a', 'pkg-c'])
    expect(made.evaluated.map(([name]) => name)).toEqual(['pkg-b', 'pkg-a', 'shared', 'entry', 'pkg-c', 'later'])
    const [, cTurn] = made.evaluated[4]!
    expect(cTurn).toBeGreaterThan(made.evaluated[3]![1])
    expect(made.evaluated[5]![1]).toBeGreaterThan(cTurn)
    // A second import of the chunk evaluates nothing and takes no turn.
    const turnsSoFar = made.turn
    expect(await mod.value()).toEqual(['pkg-a', 'pkg-c'])
    expect(made.turn).toBe(turnsSoFar)
    expect(made.evaluated).toHaveLength(6)
    // The gate stays beside the bundle: the chunks ask it.
    expect((await fsp.readdir(dir)).filter((name) => name.endsWith('-warm.mjs'))).toEqual([path.basename(bundle.gate)])
  })

  it('a chunk that reaches several packages gets them one per turn, its imported files\' first, before its own code', async () => {
    const made = record()
    for (const name of ['pkg-a', 'pkg-b', 'pkg-c', 'pkg-d']) await fakePackage(name)
    const bundle = await writeBundle({
      '': 'export const heavy = () => import("./{stem}-heavy001.mjs");\nexport const other = () => import("./{stem}-other001.mjs");\n',
      heavy001: `import"./{stem}-deep0001.mjs";\nimport a from "pkg-a";\nimport b from "pkg-b";\n${NOTE('heavy')}\nexport { a, b };\n`,
      deep0001: `import c from "pkg-c";\n${NOTE('deep')}\nexport { c };\n`,
      other001: `import"./{stem}-deep0001.mjs";\nimport d from "pkg-d";\nimport b from "pkg-b";\n${NOTE('other')}\nexport { d };\n`,
    })
    expect(await warmBundlePackages(bundle.gate, turns(made))).toEqual({ packages: 0, failed: 0, skipped: 0 })
    const mod = await import(bundle.entry)
    expect(made.evaluated).toEqual([])

    expect((await mod.heavy()).b).toBe('pkg-b')

    expect(made.evaluated.map(([name]) => name)).toEqual(['pkg-c', 'pkg-a', 'pkg-b', 'deep', 'heavy'])
    const packageTurns = made.evaluated.slice(0, 3).map(([, turn]) => turn)
    expect(new Set(packageTurns).size).toBe(3)
    expect(made.evaluated[3]![1]).toBeGreaterThan(Math.max(...packageTurns))
    // The next chunk waits only for what nothing evaluated yet.
    expect((await mod.other()).d).toBe('pkg-d')
    expect(made.evaluated.map(([name]) => name).slice(5)).toEqual(['pkg-d', 'other'])
  })

  // 2026-12-22 review: each bundle got a folder of its own, and "once" was kept by that folder: a
  // reload waited out the budget of a package whose top level never settles all over again.
  it('a package two bundles of one directory use is evaluated once, each bundle in a folder of its own', async () => {
    const parent = await fsp.mkdtemp(path.join(dir, 'bundles-'))
    let evaluated = 0
    const bundleOf = async (plugin: string): Promise<string> => {
      const entry = newBundleEntry(parent, plugin)
      await fsp.mkdir(path.dirname(entry))
      const warmUp = bundleWarmUp(entry)
      await fsp.writeFile(entry, warmUp.transform('import x from "pkg-shared-once";\nexport { x };\n', entry))
      const gate = (await warmUp.finish())!
      const module = await import(gate) as { packages: Array<() => Promise<unknown>> }
      module.packages[0] = async () => { evaluated++ }
      return gate
    }
    await warmBundlePackages(await bundleOf('first'))
    await warmBundlePackages(await bundleOf('first'))
    await warmBundlePackages(await bundleOf('second'))
    expect(evaluated).toBe(1)
  })

  it('evaluates one package at a time when two chunks, and two bundles, load at once', async () => {
    const made = record()
    for (const name of ['pkg-a', 'pkg-b', 'pkg-c', 'pkg-d', 'pkg-e']) {
      // An ES module package whose evaluation takes turns of the loop, and notes its start and its end.
      const pkg = path.join(dir, 'node_modules', name)
      await fsp.mkdir(pkg, { recursive: true })
      await fsp.writeFile(path.join(pkg, 'package.json'), JSON.stringify({ name, type: 'module', main: 'index.js' }))
      await fsp.writeFile(path.join(pkg, 'index.js'), [
        'const w = globalThis.__bundleWarm;',
        `w.evaluated.push([${JSON.stringify(`${name}:start`)}, w.turn]);`,
        'await new Promise((resolve) => setImmediate(() => setImmediate(resolve)));',
        `w.evaluated.push([${JSON.stringify(`${name}:end`)}, w.turn]);`,
        `export default ${JSON.stringify(name)};`,
      ].join('\n'))
    }
    const one = await writeBundle({
      '': 'export const x = () => import("./{stem}-chunkx01.mjs");\nexport const y = () => import("./{stem}-chunky01.mjs");\n',
      chunkx01: 'import a from "pkg-a";\nimport b from "pkg-b";\nexport const got = [a, b];\n',
      chunky01: 'import c from "pkg-c";\nimport b from "pkg-b";\nexport const got = [c, b];\n',
    }, 'one')
    const two = await writeBundle({ '': 'import d from "pkg-d";\nimport e from "pkg-e";\nimport a from "pkg-a";\nexport const got = [d, e, a];\n' }, 'two')
    await warmBundlePackages(one.gate, turns(made))
    const first = await import(one.entry)

    const [x, y, second] = await Promise.all([
      first.x(), first.y(),
      warmBundlePackages(two.gate, turns(made)).then(() => import(two.entry)),
    ])

    expect(x.got).toEqual(['pkg-a', 'pkg-b'])
    expect(y.got).toEqual(['pkg-c', 'pkg-b'])
    expect(second.got).toEqual(['pkg-d', 'pkg-e', 'pkg-a'])
    // Five packages, each evaluated once, each in a turn of its own, and none started before the
    // one before it had ended: whichever chunk or bundle asked.
    const names = made.evaluated.map(([name]) => name)
    expect(names).toHaveLength(10)
    for (let i = 0; i < names.length; i += 2) expect([names[i], names[i + 1]]).toEqual([names[i], names[i]!.replace(':start', ':end')])
    const starts = made.evaluated.filter(([name]) => name.endsWith(':start'))
    expect(starts.map(([name]) => name).sort()).toEqual(['pkg-a:start', 'pkg-b:start', 'pkg-c:start', 'pkg-d:start', 'pkg-e:start'])
    expect(new Set(starts.map(([, turn]) => turn)).size).toBe(5)
  })

  it('leaves a package that throws to the file that imports it, which reports it as before', async () => {
    const made = record()
    await fakePackage('pkg-ok')
    const bundle = await writeBundle({
      '': 'import ok from "pkg-ok";\nexport const later = () => import("./{stem}-later001.mjs");\nexport default ok;\n',
      later001: 'import gone from "pkg-not-installed";\nexport default gone;\n',
    })
    const broken = await writeBundle({ '': 'import ok from "pkg-ok";\nimport gone from "pkg-not-installed-either";\nexport default [ok, gone];\n' }, 'broken')

    expect(await warmBundlePackages(bundle.gate, turns(made))).toEqual({ packages: 1, failed: 0, skipped: 0 })
    const mod = await import(bundle.entry)
    await expect(mod.later()).rejects.toThrow(/pkg-not-installed/)
    await expect(mod.later()).rejects.toThrow(/pkg-not-installed/)
    // pkg-ok was evaluated for the first bundle: the second counts its own missing one only.
    expect(await warmBundlePackages(broken.gate, turns(made))).toEqual({ packages: 2, failed: 1, skipped: 0 })
    expect(made.evaluated.map(([name]) => name)).toEqual(['pkg-ok'])
    await expect(import(broken.entry)).rejects.toThrow(/pkg-not-installed-either/)
  })

  it('stops at its time budget and leaves the rest to the entry', async () => {
    const made = record()
    for (const name of ['pkg-a', 'pkg-b', 'pkg-c']) await fakePackage(name)
    const bundle = await writeBundle({ '': 'import a from "pkg-a";\nimport b from "pkg-b";\nimport c from "pkg-c";\nexport default [a, b, c];\n' })
    // Each turn the loop gives back takes 40 s of a 100 s budget, on the clock the warm-up reads. The
    // time left for a package is also a real timer (20 s for the second): with 400 ms of a 1 s budget
    // it was 200 ms, and on a loaded host the import itself took longer, so the package was counted
    // done before it was evaluated and the next line failed (2026-12-17).
    let clock = 0
    const result = await warmBundlePackages(bundle.gate, { yieldTurn: async () => { made.turn++; clock += 40_000 }, budgetMs: 100_000, now: () => clock })

    expect(result).toEqual({ packages: 3, failed: 0, skipped: 1 })
    expect(made.evaluated.map(([name]) => name)).toEqual(['pkg-a', 'pkg-b'])
    expect((await import(bundle.entry)).default).toEqual(['pkg-a', 'pkg-b', 'pkg-c'])
  })

  it('a package that never finishes evaluating holds the others no longer than the budget, and every other chunk still loads', async () => {
    record()
    await fakePackage('pkg-fine')
    const stuck = path.join(dir, 'node_modules', 'pkg-stuck')
    await fsp.mkdir(stuck, { recursive: true })
    await fsp.writeFile(path.join(stuck, 'package.json'), JSON.stringify({ name: 'pkg-stuck', type: 'module', main: 'index.js' }))
    await fsp.writeFile(path.join(stuck, 'index.js'), 'await new Promise(() => {});\nexport default 1;\n')
    const bundle = await writeBundle({
      '': 'export const stuck = () => import("./{stem}-stuck001.mjs");\nexport const fine = () => import("./{stem}-fine0001.mjs");\n',
      stuck001: 'import s from "pkg-stuck";\nexport default s;\n',
      fine0001: 'import f from "pkg-fine";\nexport default f;\n',
    })
    await warmBundlePackages(bundle.gate, { budgetMs: 150 })
    const mod = await import(bundle.entry)

    void mod.stuck().catch(() => undefined)
    expect((await mod.fine()).default).toBe('pkg-fine')
  })

  it('takes a turn of the loop before each package, and before the file, when it is given no turn of its own', async () => {
    const made = record()
    for (const name of ['pkg-a', 'pkg-b', 'pkg-c']) await fakePackage(name)
    const bundle = await writeBundle({ '': 'import a from "pkg-a";\nimport b from "pkg-b";\nimport c from "pkg-c";\nexport default [a, b, c];\n' })
    // A real import takes turns of its own for its files, so here a package's evaluation takes
    // none: it only notes the turn it is asked for in. Then two in one turn show a warm-up that
    // took no turn between them.
    const gate = await import(bundle.gate) as { graph: BundleGraph; packages: Array<() => Promise<unknown>> }
    gate.packages.forEach((_, n) => { gate.packages[n] = async () => { made.evaluated.push([gate.graph.names[n]!, made.turn]) } })
    // The loop's turns: one that counts itself and asks for the next.
    let counting = true
    const count = (): void => { made.turn++; if (counting) setImmediate(count) }
    setImmediate(count)
    try {
      expect(await warmBundlePackages(bundle.gate)).toEqual({ packages: 3, failed: 0, skipped: 0 })
      const turnOfTheFile = made.turn
      expect(names(made)).toEqual(['pkg-a', 'pkg-b', 'pkg-c'])
      const [a, b, c] = made.evaluated.map(([, turn]) => turn) as [number, number, number]
      expect(a).toBeGreaterThan(0)
      expect(b).toBeGreaterThan(a)
      expect(c).toBeGreaterThan(b)
      expect(turnOfTheFile).toBeGreaterThan(c)
    } finally {
      counting = false
    }
  })

  // Is the gate a chunk asks the one this process attached its warm-up to? A chunk names it
  // relative to itself, the loader by its path, and the entry may be imported under a query.
  it('a file of the bundle gets the gate the warm-up was attached to, also when it was imported under a query', async () => {
    const made = record()
    await fakePackage('pkg-a')
    const bundle = await writeBundle({
      '': 'export const later = () => import("./{stem}-later001.mjs");\n',
      later001: 'import a from "pkg-a";\nexport default a;\n',
    })
    // A file beside the bundle's that names the gate as a chunk does: relative to itself.
    const probe = pathToFileURL(bundle.file('probe001')).href
    await fsp.writeFile(bundle.file('probe001'), `export const gate = await import("./${bundle.stem}-warm.mjs");\n`)
    const gateOf = async (query: string) => (await import(probe + query) as { gate: { before(key: string): Promise<void> | undefined } }).gate
    // Before any warm-up was attached, the gate answers nothing.
    const before = await gateOf('')
    expect(before.before('later001')).toBeUndefined()

    await warmBundlePackages(bundle.gate, { yieldTurn: async () => {} })

    const after = await gateOf('?v=2')
    expect(after).toBe(before)
    const asked = after.before('later001')
    expect(asked).toBeInstanceOf(Promise)
    await asked
    expect(names(made)).toEqual(['pkg-a'])
    // Nothing left before that file: the gate answers at once from then on.
    expect(after.before('later001')).toBeUndefined()
  })

  it('a gate that cannot be written is no error: it is said, and the bundle loads with no warm-up', async () => {
    const made = record()
    await fakePackage('pkg-a')
    const stem = `no-gate-p1-${randomUUID()}`
    const file = (key: string): string => path.join(dir, key ? `${stem}-${key}.mjs` : `${stem}.mjs`)
    const warmUp = bundleWarmUp(file(''))
    const sources: { [key: string]: string } = {
      '': `export const later = () => import("./${stem}-later001.mjs");\n`,
      later001: `import a from "pkg-a";\n${NOTE('later')}\nexport default a;\n`,
    }
    for (const [key, code] of Object.entries(sources)) await fsp.writeFile(file(key), warmUp.transform(code, file(key)))
    const write = vi.spyOn(fsp, 'writeFile').mockRejectedValueOnce(Object.assign(new Error('EACCES: permission denied, open'), { code: 'EACCES' }))
    try {
      expect(await warmUp.finish()).toBeNull()
    } finally {
      write.mockRestore()
    }

    expect(logged.lines).toEqual([{
      level: 'warn',
      message: 'plugin bundles: the gate file could not be written, so each package of this bundle is evaluated with the file that imports it',
      meta: { entry: `${stem}.mjs`, error: 'EACCES: permission denied, open' },
    }])
    expect((await fsp.readdir(dir)).filter((name) => name.endsWith('-warm.mjs'))).toEqual([])
    // Its dynamic import asks a gate that is not there, and runs all the same.
    expect((await (await import(file(''))).later()).default).toBe('pkg-a')
    expect(names(made)).toEqual(['pkg-a', 'later'])
  })

  // The fallback of a bundle that names its own files in a form this does not read, with no
  // package imported only for its effect: every package before the entry, the ones the entry
  // is known to reach first.
  it('a bundle that falls back to every package before the entry takes first the ones its entry is known to reach, in its statements\' order', async () => {
    const made = record()
    for (const name of ['pkg-a', 'pkg-b', 'pkg-c']) await fakePackage(name)
    // The chunk is read first, so its packages are the first ones found.
    const bundle = await writeBundle({
      later001: `import c from "pkg-c";\nimport b from "pkg-b";\n${NOTE('later')}\nexport default [c, b];\n`,
      '': `import a from "pkg-a";\nimport b from "pkg-b";\n${NOTE('entry')}\nexport const later = () => import('./{stem}-later001.mjs');\nexport default [a, b];\n`,
    })

    expect(await warmBundlePackages(bundle.gate, turns(made))).toEqual({ packages: 3, failed: 0, skipped: 0 })

    expect(names(made)).toEqual(['pkg-a', 'pkg-b', 'pkg-c'])
    expect(new Set(made.evaluated.map(([, turn]) => turn)).size).toBe(3)
    const mod = await import(bundle.entry)
    expect(mod.default).toEqual(['pkg-a', 'pkg-b'])
    expect((await mod.later()).default).toEqual(['pkg-c', 'pkg-b'])
    expect(names(made).slice(3)).toEqual(['entry', 'later'])
  })

  // The imports are read in the text Bun writes. One in a form this does not know could
  // reach a chunk without its packages, so it is counted, said, and the gate is not trusted.
  it('a bundle that names its own files in a form it does not read evaluates every package before the entry, and says so', async () => {
    const made = record()
    for (const name of ['pkg-a', 'pkg-b', 'pkg-c']) await fakePackage(name)
    const bundle = await writeBundle({
      '': `import a from "pkg-a";\n${NOTE('entry')}\nexport const later = () => import('./{stem}-later001.mjs');\nexport const other = () => import("./{stem}-other001.mjs");\n`,
      later001: `import b from "pkg-b";\nimport c from "pkg-c";\n${NOTE('later')}\nexport default [b, c];\n`,
      other001: 'import c from "pkg-c";\nexport default c;\n',
    })

    expect(await warmBundlePackages(bundle.gate, turns(made))).toEqual({ packages: 3, failed: 0, skipped: 0 })

    expect(made.evaluated.map(([name]) => name).sort()).toEqual(['pkg-a', 'pkg-b', 'pkg-c'])
    expect(new Set(made.evaluated.map(([, turn]) => turn)).size).toBe(3)
    expect(logged.lines).toContainEqual({
      level: 'warn',
      message: 'plugin bundles: the bundle names its own files in a form the warm-up does not read, so every package is evaluated before the entry',
      meta: { entry: path.basename(bundle.entry), unread: 1, packages: 3 },
    })
    // The import nothing gated still finds its packages evaluated, each in its own turn.
    const mod = await import(bundle.entry)
    expect((await mod.later()).default).toEqual(['pkg-b', 'pkg-c'])
    expect((await mod.other()).default).toBe('pkg-c')
    expect(made.evaluated.map(([name]) => name).slice(3)).toEqual(['entry', 'later'])
  })

  it('a chunk loads all the same in a process that attached no warm-up, and when the gate is gone', async () => {
    const made = record()
    for (const name of ['pkg-a', 'pkg-b']) await fakePackage(name)
    const plain = await writeBundle({
      '': 'export const later = () => import("./{stem}-later001.mjs");\n',
      later001: `import a from "pkg-a";\n${NOTE('later')}\nexport default a;\n`,
    }, 'plain')
    expect((await (await import(plain.entry)).later()).default).toBe('pkg-a')
    expect(made.evaluated.map(([name]) => name)).toEqual(['pkg-a', 'later'])

    const gone = await writeBundle({
      '': 'export const later = () => import("./{stem}-later001.mjs");\n',
      later001: 'import b from "pkg-b";\nexport default b;\n',
    }, 'gone')
    await fsp.rm(gone.gate)
    expect(await warmBundlePackages(gone.gate)).toEqual({ packages: 0, failed: 0, skipped: 0 })
    expect((await (await import(gone.entry)).later()).default).toBe('pkg-b')
  })
})

/**
 * A graph known to miss edges (a file of the bundle named in a form the build did not read)
 * gives no order, and a package imported only for its effect makes the order matter: one
 * evaluated ahead of it has failed for good. So the warm-up evaluates no package of such a
 * bundle, by any way (before the entry, before a chunk an import asks for, in the
 * background): each layout loads exactly as its twin that no warm-up was attached to.
 */
describe('a bundle whose graph misses edges and that imports a package only for its effect', () => {
  /** A static import the build does not read: not at the start of its line. Bun runs it like any other. */
  const UNREAD = '/* a form the build does not read */ '
  const POLYFILL_CHUNK = `import"pkg-polyfill";\n${NOTE('poly')}\n`
  interface Layout { name: string; files: { [key: string]: string }; walk: string[]; packages: number }
  const layouts: Layout[] = [
    {
      name: 'a chunk reaches the polyfill only through an import the build did not read',
      files: {
        '': `${NOTE('entry')}\nexport const later = () => import("./{stem}-later001.mjs");\n`,
        later001: `${UNREAD}import"./{stem}-poly0001.mjs";\nimport needs from "pkg-needs";\n${NOTE('later')}\nexport default needs;\n`,
        poly0001: POLYFILL_CHUNK,
      },
      walk: ['later'], packages: 2,
    },
    {
      name: 'the entry reaches the polyfill only through an import the build did not read',
      files: {
        '': `${UNREAD}import"./{stem}-poly0001.mjs";\nimport needs from "pkg-needs";\n${NOTE('entry')}\nexport default needs;\n`,
        poly0001: POLYFILL_CHUNK,
      },
      walk: [], packages: 2,
    },
    {
      name: 'the entry reaches the polyfill first through an import the build did not read, then through one it read',
      files: {
        '': `${UNREAD}import"./{stem}-poly0001.mjs";\nimport"./{stem}-uses0001.mjs";\nimport"./{stem}-also0001.mjs";\n${NOTE('entry')}\n`,
        poly0001: POLYFILL_CHUNK,
        uses0001: `import needs from "pkg-needs";\n${NOTE('uses')}\nexport default needs;\n`,
        also0001: `import"pkg-polyfill";\n${NOTE('also')}\n`,
      },
      walk: [], packages: 2,
    },
    {
      name: 'the polyfill and the package that needs it in a chunk the entry names in a form the build did not read',
      files: {
        '': `import"pkg-effect-entry";\nimport a from "pkg-a";\n${NOTE('entry')}\nexport const later = () => import('./{stem}-later001.mjs');\n`,
        later001: `import"pkg-polyfill";\nimport needs from "pkg-needs";\n${NOTE('later')}\nexport default needs;\n`,
      },
      walk: ['later'], packages: 4,
    },
    {
      name: 'the polyfill at the entry, a chunk named in a form the build did not read',
      files: {
        later001: `import needs from "pkg-needs";\nimport b from "pkg-b";\n${NOTE('later')}\nexport default [needs, b];\n`,
        '': `import"pkg-polyfill";\nimport needs from "pkg-needs";\n${NOTE('entry')}\nexport const later = () => import('./{stem}-later001.mjs');\nexport default needs;\n`,
      },
      walk: ['later'], packages: 3,
    },
  ]

  /** One load of a layout under a directory of its own, so that its packages are no module another load evaluated. */
  async function load(layout: Layout, warmed: boolean) {
    const root = dir
    dir = path.join(root, warmed ? 'warmed' : 'plain')
    try {
      const made = record()
      delete (globalThis as { __bundlePolyfilled?: unknown }).__bundlePolyfilled
      await polyfillPackages()
      for (const name of ['pkg-a', 'pkg-b', 'pkg-effect-entry']) await fakePackage(name)
      const bundle = await writeBundle(layout.files)
      const gate = await import(bundle.gate) as { graph: BundleGraph; packages: Array<() => Promise<unknown>>; before(key: string): unknown }
      // Every package the warm-up itself imports, by whatever way it came to it.
      const byWarmUp: string[] = []
      gate.packages.forEach((evaluate, n) => { gate.packages[n] = () => { byWarmUp.push(gate.graph.names[n]!); return evaluate() } })
      const hand = handPause()
      const result = warmed ? await warmBundlePackages(bundle.gate, { ...turns(made), pause: hand.pause }) : null
      const beforeEntry = names(made)
      const open = openBundlesForTesting()
      const failed: string[] = []
      const mod = await import(bundle.entry).catch((err: Error) => { failed.push(`entry: ${err.message}`); return null }) as { [name: string]: () => Promise<unknown> } | null
      // As the loader starts the background once the entry is in. Not awaited: one that ran would wait in its pause.
      if (warmed) void warmBundleRest(bundle.gate)
      for (const step of layout.walk) await mod?.[step]!().catch((err: Error) => { failed.push(`${step}: ${err.message}`) })
      await loopTurns()
      // A gate something is attached to answers a promise, also for a file it does not have (and evaluates nothing for it).
      const attached = gate.before('no-such-file') !== undefined
      return { entry: path.basename(bundle.entry), graph: gate.graph, result, beforeEntry, attached, open, failed, ran: names(made), byWarmUp, pauses: hand.asked, turns: made.turn }
    } finally {
      dir = root
    }
  }

  it.each(layouts)('$name: no package is evaluated ahead, and it loads as with no warm-up', async (layout) => {
    const plain = await load(layout, false)
    // A layout tells something only if it loads when left alone, the polyfill before the package that needs it.
    expect(plain.failed).toEqual([])
    expect(plain.ran.indexOf('pkg-polyfill')).toBeGreaterThanOrEqual(0)
    expect(plain.ran.indexOf('pkg-polyfill')).toBeLessThan(plain.ran.indexOf('pkg-needs'))
    expect(plain.graph.unread).toBe(1)
    expect(plain.graph.effectOnly.map((n) => plain.graph.names[n])).toContain('pkg-polyfill')
    logged.lines.length = 0

    const warmed = await load(layout, true)

    // Every import ends as it does when left alone, everything evaluated in the same order, no package by the warm-up.
    expect(warmed.failed).toEqual([])
    expect(warmed.ran).toEqual(plain.ran)
    expect(warmed.byWarmUp).toEqual([])
    expect(warmed.result).toEqual({ packages: 0, failed: 0, skipped: 0 })
    expect(warmed.beforeEntry).toEqual([])
    expect(warmed.turns).toBe(0)
    // Nothing is attached: a dynamic import of a chunk waits for nothing, and there is no background.
    expect(warmed.attached).toBe(false)
    expect(warmed.open).toEqual([])
    expect(warmed.pauses).toBe(0)
    expect(logged.lines).toEqual([{
      level: 'warn',
      message: 'plugin bundles: the bundle names its own files in a form the warm-up does not read and imports a package only for its effect, so every package of this bundle is evaluated with the file that imports it',
      meta: { entry: warmed.entry, unread: 1, packages: layout.packages },
    }])
  })
})

describe('warmBundleRest: the packages no import asked for yet, in the background', () => {
  it('evaluates them after the entry, file by file as an import of each would take them, one after each pause, each once', async () => {
    const made = record()
    for (const name of ['pkg-a', 'pkg-b', 'pkg-c', 'pkg-d']) await fakePackage(name)
    const bundle = await writeBundle({
      '': `import a from "pkg-a";\n${NOTE('entry')}\nexport const heavy = () => import("./{stem}-heavy001.mjs");\nexport const other = () => import("./{stem}-other001.mjs");\n`,
      heavy001: `import"./{stem}-deep0001.mjs";\nimport b from "pkg-b";\n${NOTE('heavy')}\nexport { b };\n`,
      deep0001: `import c from "pkg-c";\n${NOTE('deep')}\nexport { c };\n`,
      other001: `import d from "pkg-d";\nimport b from "pkg-b";\n${NOTE('other')}\nexport { d };\n`,
    })
    const hand = handPause()
    await warmBundlePackages(bundle.gate, { ...turns(made), pause: hand.pause })
    const mod = await import(bundle.entry)

    const rest = warmBundleRest(bundle.gate)

    // Nothing before its first pause ended, then one package a pause: the chunk's imported file's first.
    await hand.reached(1)
    expect(names(made)).toEqual(['pkg-a', 'entry'])
    hand.end()
    await hand.reached(2)
    expect(names(made)).toEqual(['pkg-a', 'entry', 'pkg-c'])
    hand.end()
    await hand.reached(3)
    expect(names(made)).toEqual(['pkg-a', 'entry', 'pkg-c', 'pkg-b'])
    hand.end()
    await hand.over(rest)
    // pkg-b was evaluated for the first chunk: the second takes no pause for it.
    expect(names(made)).toEqual(['pkg-a', 'entry', 'pkg-c', 'pkg-b', 'pkg-d'])
    expect(hand.asked).toBe(3)
    expect(new Set(made.evaluated.map(([, turn]) => turn)).size).toBe(5)
    // Asked for again, it is the same background: nothing more.
    await warmBundleRest(bundle.gate)
    expect(hand.asked).toBe(3)
    // The chunks find their packages evaluated: their first import takes no turn and evaluates none.
    const turnsSoFar = made.turn
    expect((await mod.heavy()).b).toBe('pkg-b')
    expect((await mod.other()).d).toBe('pkg-d')
    expect(made.turn).toBe(turnsSoFar)
    expect(names(made).slice(5)).toEqual(['deep', 'heavy', 'other'])
    expect(logged.lines.filter((line) => line.message.startsWith('plugin bundles: the packages no import had asked for yet')).map((line) => line.meta)).toEqual([
      expect.objectContaining({ entry: path.basename(bundle.entry), packages: 3, of: 4 }),
    ])
    expect(BACKGROUND_GAP_MS).toBe(250)
  })

  it('a chunk imported before the background came to it gets its packages at once, and the background waits another pause after them', async () => {
    const made = record()
    for (const name of ['pkg-a', 'pkg-b', 'pkg-c']) await fakePackage(name)
    const bundle = await writeBundle({
      '': 'export const x = () => import("./{stem}-chunkx01.mjs");\nexport const y = () => import("./{stem}-chunky01.mjs");\n',
      chunkx01: `import a from "pkg-a";\n${NOTE('x')}\nexport const got = [a];\n`,
      chunky01: `import b from "pkg-b";\nimport c from "pkg-c";\n${NOTE('y')}\nexport const got = [b, c];\n`,
    })
    const hand = handPause()
    await warmBundlePackages(bundle.gate, { ...turns(made), pause: hand.pause })
    const mod = await import(bundle.entry)
    const rest = warmBundleRest(bundle.gate)
    await hand.reached(1)

    // The background has not evaluated one package yet: the import does not wait for it.
    expect((await mod.y()).got).toEqual(['pkg-b', 'pkg-c'])
    expect(names(made)).toEqual(['pkg-b', 'pkg-c', 'y'])

    // Packages were evaluated in the background's pause: it takes another, a quiet one, before its own.
    hand.end()
    await hand.reached(2)
    expect(names(made)).toEqual(['pkg-b', 'pkg-c', 'y'])
    hand.end()
    await hand.over(rest)
    // Each package once: the background evaluated only what no import had.
    expect(names(made)).toEqual(['pkg-b', 'pkg-c', 'y', 'pkg-a'])
    expect(hand.asked).toBe(2)
    expect((await mod.x()).got).toEqual(['pkg-a'])
  })

  it('stops when its plugin is disposed and when a leader switch\'s stop began; a chunk still gets its packages when imported', async () => {
    const made = record()
    for (const name of ['pkg-a', 'pkg-b', 'pkg-c', 'pkg-d']) await fakePackage(name)
    const files = (first: string, second: string) => ({
      '': 'export const x = () => import("./{stem}-chunkx01.mjs");\nexport const y = () => import("./{stem}-chunky01.mjs");\n',
      chunkx01: `import p from ${JSON.stringify(first)};\nexport default p;\n`,
      chunky01: `import p from ${JSON.stringify(second)};\nexport default p;\n`,
    })
    const disposed = await writeBundle(files('pkg-a', 'pkg-b'), 'disposed')
    const hand = handPause()
    await warmBundlePackages(disposed.gate, { ...turns(made), pause: hand.pause })
    const mod = await import(disposed.entry)
    const rest = warmBundleRest(disposed.gate)
    await hand.reached(1)
    hand.end()
    await hand.reached(2)
    expect(names(made)).toEqual(['pkg-a'])

    expect(openBundlesForTesting()).toEqual([disposed.gate])
    stopBundleWarm(disposed.gate)
    expect(openBundlesForTesting()).toEqual([])
    hand.end()
    await hand.over(rest)

    expect(names(made)).toEqual(['pkg-a'])
    expect(hand.asked).toBe(2)
    expect((await mod.y()).default).toBe('pkg-b')

    const handedOver = await writeBundle(files('pkg-c', 'pkg-d'), 'handed-over')
    const second = handPause()
    await warmBundlePackages(handedOver.gate, { ...turns(made), pause: second.pause })
    const other = await import(handedOver.entry)
    const stopped = warmBundleRest(handedOver.gate)
    await second.reached(1)
    try {
      stopLeaderClocks()
      second.end()
      await second.over(stopped)
      expect(names(made)).toEqual(['pkg-a', 'pkg-b'])
      expect(second.asked).toBe(1)
    } finally {
      resumeLeaderClocks()
    }
    // The switch undone: stopped is stopped. What is left is the imports' until the next start.
    await warmBundleRest(handedOver.gate)
    await loopTurns()
    expect(second.asked).toBe(1)
    expect(names(made)).toEqual(['pkg-a', 'pkg-b'])
    expect((await other.x()).default).toBe('pkg-c')
    // The stop said nothing of time running out: nobody waited for these.
    expect(logged.lines.filter((line) => line.message.includes('ran out of time'))).toEqual([])
  })

  it('a package an import asked for before its pause began, still being evaluated when the pause ends, is waited for: then another pause', async () => {
    const made = record()
    await heldPackage('pkg-held')
    await fakePackage('pkg-b')
    const bundle = await writeBundle({
      '': 'export const x = () => import("./{stem}-chunkx01.mjs");\nexport const y = () => import("./{stem}-chunky01.mjs");\n',
      chunky01: 'import b from "pkg-b";\nexport default b;\n',
      chunkx01: 'import held from "pkg-held";\nexport default held;\n',
    })
    const hand = handPause()
    await warmBundlePackages(bundle.gate, { ...turns(made), pause: hand.pause })
    const mod = await import(bundle.entry)
    const x = mod.x()
    await until(() => expect(names(made)).toEqual(['pkg-held:start']))

    const rest = warmBundleRest(bundle.gate)
    await hand.reached(1)
    // Nothing was asked for in this pause, but a package is being evaluated: it was not a quiet one.
    hand.end()
    release('pkg-held')
    await hand.reached(2)
    expect(names(made)).toEqual(['pkg-held:start', 'pkg-held:end'])
    hand.end()
    await hand.over(rest)
    expect(names(made)).toEqual(['pkg-held:start', 'pkg-held:end', 'pkg-b'])
    expect(hand.asked).toBe(2)
    expect((await x).default).toBe('pkg-held')
  })

  // The background takes the files in the bundle's order, which is no import's: a package that
  // needs what another one does at its evaluation (a polyfill, a loader of the environment)
  // would be evaluated without it, and an ES module that failed stays failed. A package a file
  // imports only for its effect is the sign of that, so such a bundle has no background.
  it('a bundle in which a file imports a package only for its effect has no background: its packages come before the file an import asks for, in that import\'s order', async () => {
    const made = record()
    await polyfillPackages()
    for (const name of ['pkg-a', 'pkg-b', 'pkg-effect-entry', 'pkg-never']) await fakePackage(name)
    const bundle = await writeBundle({
      '': `import"pkg-effect-entry";\n${NOTE('entry')}\nexport const x = () => import("./{stem}-chunkx01.mjs");\nexport const y = () => import("./{stem}-chunky01.mjs");\nexport const never = () => import("./{stem}-never001.mjs");\n`,
      // The other chunk comes first in the bundle, and takes the package without the polyfill.
      chunky01: `import needs from "pkg-needs";\nimport b from "pkg-b";\n${NOTE('y')}\nexport default [needs, b];\n`,
      chunkx01: `import"pkg-polyfill";\nimport needs from "pkg-needs";\nimport a from "pkg-a";\n${NOTE('x')}\nexport default [needs, a];\n`,
      never001: 'import"pkg-never";\nexport default 1;\n',
    })
    const hand = handPause()
    // The entry's own is its import's to evaluate, in a turn of its own, as before.
    expect(await warmBundlePackages(bundle.gate, { ...turns(made), pause: hand.pause })).toEqual({ packages: 1, failed: 0, skipped: 0 })
    const mod = await import(bundle.entry)
    expect(names(made)).toEqual(['pkg-effect-entry', 'entry'])

    await hand.over(warmBundleRest(bundle.gate))

    expect(hand.asked).toBe(0)
    expect(names(made)).toEqual(['pkg-effect-entry', 'entry'])
    expect(linesOf('plugin bundles: a file imports a package only for its effect').map((line) => line.meta)).toEqual([
      { entry: path.basename(bundle.entry), effectOnly: ['pkg-polyfill', 'pkg-never'], of: 6 },
    ])
    // The plugin imports the chunk with the polyfill first: the package that needs it finds it, each in a turn of its own.
    expect((await mod.x()).default).toEqual(['pkg-needs', 'pkg-a'])
    expect(names(made).slice(2)).toEqual(['pkg-polyfill', 'pkg-needs', 'pkg-a', 'x'])
    expect(new Set(made.evaluated.slice(2).map(([, turn]) => turn)).size).toBe(4)
    expect((await mod.y()).default).toEqual(['pkg-needs', 'pkg-b'])
    expect(names(made).slice(6)).toEqual(['pkg-b', 'y'])
    // The chunk nothing imported: its package was never evaluated.
    expect(names(made)).not.toContain('pkg-never')
  })

  it('a bundle whose only packages imported for their effect were the entry\'s own has its background', async () => {
    const made = record()
    await polyfillPackages()
    await fakePackage('pkg-a')
    const bundle = await writeBundle({
      '': `import"pkg-polyfill";\n${NOTE('entry')}\nexport const x = () => import("./{stem}-chunkx01.mjs");\n`,
      chunkx01: `import needs from "pkg-needs";\nimport a from "pkg-a";\n${NOTE('x')}\nexport default [needs, a];\n`,
    })
    const hand = handPause()
    await warmBundlePackages(bundle.gate, { ...turns(made), pause: hand.pause })
    const mod = await import(bundle.entry)

    const rest = warmBundleRest(bundle.gate)
    for (const n of [1, 2]) { await hand.reached(n); hand.end() }
    await hand.over(rest)

    expect(names(made)).toEqual(['pkg-polyfill', 'entry', 'pkg-needs', 'pkg-a'])
    expect(linesOf('plugin bundles: a file imports a package only for its effect')).toEqual([])
    expect((await mod.x()).default).toEqual(['pkg-needs', 'pkg-a'])
  })

  it('names a slow package with `background` and its chunk, and counts the evaluation, not the pauses, as warm-up time', async () => {
    const spent: { [name: string]: number } = { 'pkg-quick': 20, 'pkg-slow': 180 }
    let clock = 0
    ;(globalThis as { __bundleSpend?: unknown }).__bundleSpend = (name: string) => { clock += spent[name] ?? 0 }
    for (const name of Object.keys(spent)) await fakePackage(name, `globalThis.__bundleSpend(${JSON.stringify(name)});\nmodule.exports = ${JSON.stringify(name)};\n`)
    const bundle = await writeBundle({
      '': 'export const later = () => import("./{stem}-later001.mjs");\n',
      later001: 'import s from "pkg-slow";\nimport q from "pkg-quick";\nexport default [s, q];\n',
    })
    await warmBundlePackages(bundle.gate, { plugin: 'orchard', now: () => clock, yieldTurn: async () => { clock += 1 }, pause: async () => { clock += 5_000 } })
    await import(bundle.entry)
    expect(bundleWarmUpMs('orchard')).toBe(0)

    await warmBundleRest(bundle.gate)

    expect(logged.lines.filter((line) => line.message === 'plugin bundles: packages slow to evaluate').map((line) => line.meta)).toEqual([{
      entry: path.basename(bundle.entry), when: 'background', chunk: path.basename(bundle.file('later001')),
      slow: [{ package: 'pkg-slow', ms: 180 }],
    }])
    // Two packages and the turn before each; the two pauses (10 s on this clock) are in the background's own line only.
    expect(bundleWarmUpMs('orchard')).toBe(180 + 20 + 2)
    expect(bundleWarmUpMs('harbour')).toBe(0)
    expect(logged.lines.filter((line) => line.message.startsWith('plugin bundles: the packages no import had asked for yet')).map((line) => line.meta)).toEqual([
      { entry: path.basename(bundle.entry), packages: 2, of: 2, ms: 10_202 },
    ])
  })

  it('takes a turn of the loop now and then through a long run of files with nothing left to evaluate', async () => {
    const made = record()
    await fakePackage('pkg-a')
    // 600 chunks that import nothing, then one with a package: a bundle of a plugin that carries the core has thousands.
    const files: { [key: string]: string } = { '': 'export const last = () => import("./{stem}-last0001.mjs");\n' }
    for (let n = 0; n < 600; n++) files[`empty${String(n).padStart(3, '0')}`] = 'export default 0;\n'
    files.last0001 = 'import a from "pkg-a";\nexport default a;\n'
    const bundle = await writeBundle(files)
    const hand = handPause()
    await warmBundlePackages(bundle.gate, { ...turns(made), pause: hand.pause })
    await import(bundle.entry)
    expect(made.turn).toBe(0)

    const rest = warmBundleRest(bundle.gate)
    await hand.reached(1)

    // It came to the package through the 600: not in one go.
    expect(made.turn).toBe(Math.floor(600 / BACKGROUND_FILES_PER_TURN))
    expect(BACKGROUND_FILES_PER_TURN).toBe(256)
    hand.end()
    await hand.over(rest)
    expect(names(made)).toEqual(['pkg-a'])
  })

  it('a bundle that evaluated every package before its entry leaves the background nothing, and one whose gate was never attached has none', async () => {
    const made = record()
    for (const name of ['pkg-a', 'pkg-b']) await fakePackage(name)
    const bundle = await writeBundle({
      '': `import a from "pkg-a";\nexport const later = () => import('./{stem}-later001.mjs');\n`,
      later001: 'import b from "pkg-b";\nexport default b;\n',
    })
    const hand = handPause()
    await warmBundlePackages(bundle.gate, { ...turns(made), pause: hand.pause })
    expect(names(made).sort()).toEqual(['pkg-a', 'pkg-b'])

    await warmBundleRest(bundle.gate)
    await warmBundleRest(path.join(dir, 'never-attached-warm.mjs'))

    expect(hand.asked).toBe(0)
    expect(names(made)).toHaveLength(2)
  })
})

describe('warmBundlePackages: the packages slow to evaluate', () => {
  it('names each package that took 100 ms or longer, slowest first, and none when all were quick', async () => {
    // Each fake package spends what the test says on the clock the warm-up reads.
    const spent: { [name: string]: number } = { 'pkg-quick': 20, 'pkg-slow': 250, 'pkg-slower': 400, 'pkg-edge': 100, 'pkg-under': 99 }
    let clock = 0
    ;(globalThis as { __bundleSpend?: unknown }).__bundleSpend = (name: string) => { clock += spent[name] ?? 0 }
    for (const name of Object.keys(spent)) await fakePackage(name, `globalThis.__bundleSpend(${JSON.stringify(name)});\nmodule.exports = ${JSON.stringify(name)};\n`)
    spent['pkg-later'] = 180
    await fakePackage('pkg-later', `globalThis.__bundleSpend('pkg-later');\nmodule.exports = 'pkg-later';\n`)
    const imports = Object.keys(spent).filter((name) => name !== 'pkg-later').map((name, i) => `import p${i} from ${JSON.stringify(name)};`).join('\n')
    const bundle = await writeBundle({
      '': `${imports}\nexport const later = () => import("./{stem}-later001.mjs");\nexport default 1;\n`,
      later001: 'import l from "pkg-later";\nimport q from "pkg-quick";\nexport default l;\n',
    })

    const result = await warmBundlePackages(bundle.gate, { now: () => clock, budgetMs: 60_000 })
    const slow = [{ package: 'pkg-slower', ms: 400 }, { package: 'pkg-slow', ms: 250 }, { package: 'pkg-edge', ms: 100 }]
    expect(result).toEqual({ packages: 5, failed: 0, skipped: 0, slow })
    expect(SLOW_PACKAGE_MS).toBe(100)
    // The line says when the loop was held: at the start, or at the moment a chunk was first imported, and for which.
    const lines = () => logged.lines.filter((line) => line.message === 'plugin bundles: packages slow to evaluate').map((line) => line.meta)
    expect(lines()).toEqual([{ entry: path.basename(bundle.entry), when: 'start', slow }])
    expect((await (await import(bundle.entry)).later()).default).toBe('pkg-later')
    expect(lines().slice(1)).toEqual([{
      entry: path.basename(bundle.entry), when: 'chunk import', chunk: path.basename(bundle.file('later001')),
      slow: [{ package: 'pkg-later', ms: 180 }],
    }])

    // Evaluated once already: a second bundle that imports the same packages spends nothing and names none.
    const again = await writeBundle({ '': `${imports}\nexport default 2;\n` }, 'again')
    expect(await warmBundlePackages(again.gate, { now: () => clock, budgetMs: 60_000 })).toEqual({ packages: 5, failed: 0, skipped: 0 })
  })

  it('a plugin entry is named in the log from 100 ms on', () => {
    const lines: Array<{ plugin: string; ms: number }> = []
    expect(noteSlowEvaluation('orchard', 99.9, (f) => lines.push(f))).toBe(false)
    expect(noteSlowEvaluation('orchard', SLOW_ENTRY_MS, (f) => lines.push(f))).toBe(true)
    expect(noteSlowEvaluation('harbour', 417.6, (f) => lines.push(f))).toBe(true)
    expect(lines).toEqual([{ plugin: 'orchard', ms: 100 }, { plugin: 'harbour', ms: 418 }])
  })
})

describe('a package still being evaluated at its budget', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }) })
  afterEach(() => { vi.useRealTimers() })

  it('is said once and passed: the background evaluates the packages after it, and an import of its chunk then waits for nothing', async () => {
    const made = record()
    for (const name of ['pkg-a', 'pkg-c', 'pkg-d']) await fakePackage(name)
    await heldPackage('pkg-held')
    const bundle = await writeBundle({
      '': 'export const later = () => import("./{stem}-later001.mjs");\nexport const other = () => import("./{stem}-other001.mjs");\n',
      later001: `import a from "pkg-a";\nimport held from "pkg-held";\nimport c from "pkg-c";\n${NOTE('later')}\nexport default [a, held, c];\n`,
      other001: `import held from "pkg-held";\nimport d from "pkg-d";\n${NOTE('other')}\nexport default [held, d];\n`,
    })
    const hand = handPause()
    await warmBundlePackages(bundle.gate, { ...turns(made), pause: hand.pause })
    const mod = await import(bundle.entry)
    const rest = warmBundleRest(bundle.gate)
    await hand.reached(1)
    hand.end()
    await hand.reached(2)
    hand.end()
    await until(() => expect(names(made)).toEqual(['pkg-a', 'pkg-held:start']))

    // One ms short of its budget nothing is said; at it, once, and the background goes on.
    await vi.advanceTimersByTimeAsync(WARM_BUDGET_MS - 1)
    expect(budgetLines()).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    await hand.reached(3)
    expect(budgetLines()).toEqual([{
      level: 'warn',
      message: 'plugin bundles: a package was still being evaluated at its budget, the warm-up goes on without it',
      meta: { entry: path.basename(bundle.entry), package: 'pkg-held', budgetMs: WARM_BUDGET_MS },
    }])
    hand.end()
    // The other chunk reaches it too: it is not waited for a second time, and takes no pause.
    await hand.reached(4)
    expect(names(made)).toEqual(['pkg-a', 'pkg-held:start', 'pkg-c'])
    hand.end()
    await hand.over(rest)
    expect(names(made)).toEqual(['pkg-a', 'pkg-held:start', 'pkg-c', 'pkg-d'])
    expect(hand.asked).toBe(4)

    // It ends in its own time. The chunks then load and wait for no warm-up: no turn, and the gate has nothing to ask.
    release('pkg-held')
    const turnsSoFar = made.turn
    expect((await mod.later()).default).toEqual(['pkg-a', 'pkg-held', 'pkg-c'])
    expect((await mod.other()).default).toEqual(['pkg-held', 'pkg-d'])
    expect(made.turn).toBe(turnsSoFar)
    const gate = await import(bundle.gate) as { before(key: string): unknown }
    expect(gate.before('later001')).toBeUndefined()
    expect(gate.before('other001')).toBeUndefined()
    // One line in all, about that package: no warm-up ran out of time, and it is not among the slow ones.
    expect(budgetLines()).toHaveLength(1)
    expect(outOfTimeLines()).toEqual([])
    expect(linesOf('plugin bundles: packages slow to evaluate')).toEqual([])
  })

  it('met first by an import, it holds that import no longer than the import\'s budget; the next import goes past it and nothing is said again', async () => {
    const made = record()
    for (const name of ['pkg-a', 'pkg-c']) await fakePackage(name)
    await heldPackage('pkg-held')
    const bundle = await writeBundle({
      '': 'export const later = () => import("./{stem}-later001.mjs");\n',
      later001: `import a from "pkg-a";\nimport held from "pkg-held";\nimport c from "pkg-c";\n${NOTE('later')}\nexport default [a, held, c];\n`,
    })
    await warmBundlePackages(bundle.gate, turns(made))
    const mod = await import(bundle.entry)

    const first = mod.later()
    await until(() => expect(names(made)).toEqual(['pkg-a', 'pkg-held:start']))
    await vi.advanceTimersByTimeAsync(WARM_BUDGET_MS)
    // That warm-up's time is up, which it says, and the package's own, said once.
    await until(() => expect(budgetLines()).toHaveLength(1))
    expect(outOfTimeLines().map((line) => line.meta)).toEqual([
      { entry: path.basename(bundle.entry), when: 'chunk import', chunk: path.basename(bundle.file('later001')), skipped: 2, of: 3 },
    ])
    release('pkg-held')
    expect((await first).default).toEqual(['pkg-a', 'pkg-held', 'pkg-c'])

    // The next import goes past it, evaluates what is left to, and from then on waits for nothing.
    logged.lines.length = 0
    expect((await mod.later()).default).toEqual(['pkg-a', 'pkg-held', 'pkg-c'])
    const gate = await import(bundle.gate) as { before(key: string): unknown }
    expect(gate.before('later001')).toBeUndefined()
    const turnsSoFar = made.turn
    await mod.later()
    expect(made.turn).toBe(turnsSoFar)
    expect(logged.lines).toEqual([])
  })

  // What a request can meet, as it is (pinned so that a change of it shows): one package at a
  // time means an import's package waits its turn. Behind a package that holds the loop that
  // is one hold, as before any import. Behind one of the background's whose top level is
  // waiting (a read, a network call: the loop is free) it is as long as that wait, at most to
  // that package's budget. The request that imports the chunk hangs until then, with the
  // server answering everything else; then it is answered, and one line names the package.
  it('an import waits behind a package of the background whose top level is still waiting, at most to that package\'s budget', async () => {
    const made = record()
    await heldPackage('pkg-held')
    await fakePackage('pkg-b')
    const bundle = await writeBundle({
      '': 'export const x = () => import("./{stem}-chunkx01.mjs");\nexport const y = () => import("./{stem}-chunky01.mjs");\n',
      chunkx01: 'import held from "pkg-held";\nexport default held;\n',
      chunky01: `import b from "pkg-b";\n${NOTE('y')}\nexport default b;\n`,
    })
    const hand = handPause()
    await warmBundlePackages(bundle.gate, { ...turns(made), pause: hand.pause })
    const mod = await import(bundle.entry)
    const rest = warmBundleRest(bundle.gate)
    await hand.reached(1)
    hand.end()
    await until(() => expect(names(made)).toEqual(['pkg-held:start']))

    // Ten seconds on, a request imports the other chunk: its package is next in the line.
    await vi.advanceTimersByTimeAsync(10_000)
    let got: unknown
    const asked = (mod.y() as Promise<{ default: string }>).then((chunk) => { got = chunk.default })
    await vi.advanceTimersByTimeAsync(WARM_BUDGET_MS - 10_000 - 1)
    await loopTurns()
    expect(got).toBeUndefined()
    expect(names(made)).toEqual(['pkg-held:start'])

    // At the waiting package's budget the line moves on: the import gets its package, then its chunk.
    await vi.advanceTimersByTimeAsync(1)
    await asked
    expect(got).toBe('pkg-b')
    expect(names(made)).toEqual(['pkg-held:start', 'pkg-b', 'y'])
    expect(budgetLines().map((line) => line.meta)).toEqual([{ entry: path.basename(bundle.entry), package: 'pkg-held', budgetMs: WARM_BUDGET_MS }])
    expect(outOfTimeLines()).toEqual([])
    await hand.over(rest)
  })

  it('a package asked for again waits as long as its latest asker: a warm-up that gave up before its turn does not end it', async () => {
    const made = record()
    await heldPackage('pkg-held')
    await fakePackage('pkg-shared')
    let clock = 0
    const options = (budgetMs: number) => ({ ...turns(made), now: () => clock, budgetMs })
    const blocker = await writeBundle({ '': 'import held from "pkg-held";\nexport default held;\n' }, 'blocker')
    const early = await writeBundle({ '': 'import shared from "pkg-shared";\nexport default shared;\n' }, 'early')
    const late = await writeBundle({ '': 'import shared from "pkg-shared";\nexport default shared;\n' }, 'late')
    // The line is held by a package that is long to evaluate, well inside its own budget.
    const blocked = warmBundlePackages(blocker.gate, options(1_000_000))
    await until(() => expect(names(made)).toEqual(['pkg-held:start']))

    // This warm-up gives up at its budget with its package still in the line.
    let timers = vi.getTimerCount()
    const gaveUp = warmBundlePackages(early.gate, options(100))
    await until(() => expect(vi.getTimerCount()).toBe(timers + 1))
    await vi.advanceTimersByTimeAsync(100)
    expect(await gaveUp).toEqual({ packages: 1, failed: 0, skipped: 1 })
    // Later another one asks for the same package, with its own budget ahead of it.
    clock = 500
    timers = vi.getTimerCount()
    const asked = warmBundlePackages(late.gate, options(100))
    await until(() => expect(vi.getTimerCount()).toBe(timers + 1))
    release('pkg-held')

    expect(await asked).toEqual({ packages: 1, failed: 0, skipped: 0 })
    expect(names(made)).toEqual(['pkg-held:start', 'pkg-held:end', 'pkg-shared'])
    expect(await blocked).toEqual({ packages: 1, failed: 0, skipped: 0, slow: [{ package: 'pkg-held', ms: 500 }] })
  })

  it('its budget is time this machine was awake: a sleep while it is evaluated does not end it', async () => {
    const made = record()
    await heldPackage('pkg-held')
    await fakePackage('pkg-after')
    const bundle = await writeBundle({
      '': 'export const later = () => import("./{stem}-later001.mjs");\n',
      later001: 'import held from "pkg-held";\nimport after from "pkg-after";\nexport default [held, after];\n',
    })
    // The machine's clocks: a sleep moves the wall clock and not the monotonic one.
    let wall = 1_800_000_000_000
    let mono = 5_000
    __resetSleepLedgerForTest({ now: () => wall, monoNow: () => mono })
    try {
      const hand = handPause()
      await warmBundlePackages(bundle.gate, { ...turns(made), pause: hand.pause })
      await import(bundle.entry)
      const rest = warmBundleRest(bundle.gate)
      await hand.reached(1)
      hand.end()
      await until(() => expect(names(made)).toEqual(['pkg-held:start']))

      // The lid closes for two hours: a timer armed before a sleep fires at the wake.
      wall += 2 * 60 * 60_000
      await vi.advanceTimersByTimeAsync(WARM_BUDGET_MS)
      await loopTurns()
      expect(budgetLines()).toEqual([])
      expect(outOfTimeLines()).toEqual([])
      expect(hand.asked).toBe(1)
      // Awake for its whole budget from there on: now it is past it.
      mono += WARM_BUDGET_MS
      wall += WARM_BUDGET_MS
      await vi.advanceTimersByTimeAsync(WARM_BUDGET_MS)
      await hand.reached(2)
      expect(budgetLines()).toHaveLength(1)
      hand.end()
      await hand.over(rest)
      expect(names(made)).toEqual(['pkg-held:start', 'pkg-after'])
    } finally {
      __resetSleepLedgerForTest(null)
    }
  })
})

describe('bundleWarmUpMs: what a plugin\'s code waited on its packages', () => {
  it('counts for a plugin what its own bundle waited, its place in the line included, and nothing of another plugin\'s', async () => {
    const made = record()
    await heldPackage('pkg-held-a')
    await heldPackage('pkg-held-b')
    let clock = 0
    const reads: { [plugin: string]: number } = {}
    const options = (plugin: string) => ({ plugin, yieldTurn: async () => {}, now: () => { reads[plugin] = (reads[plugin] ?? 0) + 1; return clock } })
    const chunkOf = (name: string) => ({
      '': 'export const later = () => import("./{stem}-later001.mjs");\n',
      later001: `import p from ${JSON.stringify(name)};\nexport default p;\n`,
    })
    const orchard = await writeBundle(chunkOf('pkg-held-a'), 'orchard')
    const harbour = await writeBundle(chunkOf('pkg-held-b'), 'harbour')
    await warmBundlePackages(orchard.gate, options('orchard'))
    await warmBundlePackages(harbour.gate, options('harbour'))
    const a = (await import(orchard.entry)).later()
    await until(() => expect(names(made)).toEqual(['pkg-held-a:start']))

    // The second plugin's import waits in the line behind the first one's package.
    clock = 300
    const before = reads.harbour ?? 0
    const b = (await import(harbour.entry)).later()
    await until(() => expect(reads.harbour ?? 0).toBeGreaterThan(before))
    clock = 350
    expect(bundleWarmUpMs('orchard')).toBe(350)
    expect(bundleWarmUpMs('harbour')).toBe(50)
    expect(bundleWarmUpMs('neither')).toBe(0)

    release('pkg-held-a')
    expect((await a).default).toBe('pkg-held-a')
    await until(() => expect(names(made)).toEqual(['pkg-held-a:start', 'pkg-held-a:end', 'pkg-held-b:start']))
    // The first plugin waits no more: the time the second one's package takes is none of its own.
    clock = 380
    expect(bundleWarmUpMs('orchard')).toBe(350)
    expect(bundleWarmUpMs('harbour')).toBe(80)
    release('pkg-held-b')
    expect((await b).default).toBe('pkg-held-b')
    expect(bundleWarmUpMs('orchard')).toBe(350)
    expect(bundleWarmUpMs('harbour')).toBe(80)
  })

  it('counts time this machine was awake: a sleep while a package is evaluated is none of it', async () => {
    const made = record()
    await heldPackage('pkg-held')
    const bundle = await writeBundle({
      '': 'export const later = () => import("./{stem}-later001.mjs");\n',
      later001: 'import held from "pkg-held";\nexport default held;\n',
    }, 'orchard')
    // The machine's clocks: a sleep moves the wall clock (Date too) and not the monotonic one.
    let wall = Date.now()
    let mono = 5_000
    const date = vi.spyOn(Date, 'now').mockImplementation(() => wall)
    __resetSleepLedgerForTest({ now: () => wall, monoNow: () => mono })
    try {
      await warmBundlePackages(bundle.gate, { plugin: 'orchard', yieldTurn: async () => {} })
      const later = (await import(bundle.entry)).later()
      await until(() => expect(names(made)).toEqual(['pkg-held:start']))
      mono += 40
      wall += 40
      // The lid closes for eight hours while the package is being evaluated.
      wall += 8 * 60 * 60_000
      expect(bundleWarmUpMs('orchard')).toBe(40)
      release('pkg-held')
      expect((await later).default).toBe('pkg-held')
      expect(bundleWarmUpMs('orchard')).toBe(40)
    } finally {
      date.mockRestore()
      __resetSleepLedgerForTest(null)
    }
  })
})

describe('warmBundleRest: its own pause, when it is given none', () => {
  it('waits BACKGROUND_GAP_MS before a package, on a timer that keeps no process alive', async () => {
    const made = record()
    await fakePackage('pkg-a')
    const bundle = await writeBundle({
      '': 'export const later = () => import("./{stem}-later001.mjs");\n',
      later001: 'import a from "pkg-a";\nexport default a;\n',
    })
    await warmBundlePackages(bundle.gate, turns(made))
    await import(bundle.entry)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const armed = vi.spyOn(globalThis, 'setTimeout')
    try {
      const rest = warmBundleRest(bundle.gate)

      // Its pause is a timer of the gap, one, and nothing a process waits for.
      const pauses = armed.mock.calls.flatMap(([, ms], call) => (ms === BACKGROUND_GAP_MS ? [armed.mock.results[call]!.value as unknown as { hasRef(): boolean }] : []))
      expect(pauses).toHaveLength(1)
      expect(pauses[0]!.hasRef()).toBe(false)
      await vi.advanceTimersByTimeAsync(BACKGROUND_GAP_MS - 1)
      await loopTurns()
      expect(names(made)).toEqual([])
      await vi.advanceTimersByTimeAsync(1)
      await rest
      expect(names(made)).toEqual(['pkg-a'])
    } finally {
      armed.mockRestore()
      vi.useRealTimers()
    }
  })
})

// A package holds the loop while it is evaluated, and the background's come in the seconds
// after a start: a request of the person's that meets one waits it out. So the background
// evaluates a package only with the app quiet (core/background-turns.ts appRequestQuietMs:
// no request of it in flight, none started or ended for APP_IDLE_MS), and waits for that as
// long as it takes: it has no deadline, and a chunk imported meanwhile asks its own gate.
describe('warmBundleRest: while the app is in use', () => {
  let at = 0
  beforeEach(() => {
    at = 0
    __resetSleepLedgerForTest({ now: () => 1_800_000_000_000 + at, monoNow: () => 5_000 + at })
    __resetBackgroundTurnsForTest()
  })
  afterEach(() => {
    __resetBackgroundTurnsForTest()
    __resetSleepLedgerForTest(null)
  })

  /** A bundle with two chunks, a package each, its entry imported and its background in its first pause. */
  async function inFirstPause() {
    const made = record()
    for (const name of ['pkg-a', 'pkg-b']) await fakePackage(name)
    const bundle = await writeBundle({
      '': 'export const x = () => import("./{stem}-chunkx01.mjs");\nexport const y = () => import("./{stem}-chunky01.mjs");\n',
      chunkx01: 'import a from "pkg-a";\nexport default a;\n',
      chunky01: 'import b from "pkg-b";\nexport default b;\n',
    })
    const hand = handPause()
    await warmBundlePackages(bundle.gate, { ...turns(made), pause: hand.pause })
    const mod = await import(bundle.entry)
    const rest = warmBundleRest(bundle.gate)
    await hand.reached(1)
    return { made, hand, mod, rest, bundle }
  }

  it('evaluates no package while a request of the app is in flight or one started or ended less than APP_IDLE_MS ago, and one once it was quiet that long', async () => {
    const { made, hand, rest } = await inFirstPause()
    // It asks for its turn after a wake only with the app quiet: a turn is not taken to be given back.
    let turnsAsked = 0
    wake.ask = () => { turnsAsked++; return () => {} }
    // A request in flight, however long: the app is in use.
    const ended = noteAppRequest()
    hand.end()
    await hand.reached(2)
    at += 5_000
    hand.end()
    await hand.reached(3)
    expect(names(made)).toEqual([])
    // It ended: quiet from here, and not yet for long enough.
    ended()
    at += APP_IDLE_MS - 1
    hand.end()
    await hand.reached(4)
    expect(names(made)).toEqual([])
    // One ms more and it would have been: another request starts and ends.
    at += 1
    noteAppRequest()()
    at += APP_IDLE_MS - 1
    hand.end()
    await hand.reached(5)
    expect(names(made)).toEqual([])
    expect(turnsAsked).toBe(0)

    // Quiet for the whole of it: one package.
    at += 1
    hand.end()
    await hand.reached(6)
    expect(names(made)).toEqual(['pkg-a'])
    // The person is back: it stops before the next one.
    noteAppRequest()()
    hand.end()
    await hand.reached(7)
    expect(names(made)).toEqual(['pkg-a'])
    at += APP_IDLE_MS
    hand.end()
    await hand.over(rest)
    expect(names(made)).toEqual(['pkg-a', 'pkg-b'])
    expect(turnsAsked).toBe(2)
    expect(APP_IDLE_MS).toBe(1_000)
    // Its line says how many of its pauses the app was in use.
    expect(linesOf('plugin bundles: the packages no import had asked for yet').map((line) => line.meta)).toEqual([
      expect.objectContaining({ packages: 2, of: 2, pausesWithTheAppInUse: 5 }),
    ])
  })

  it('has no deadline: an app never quiet for a second leaves every package to the imports, which get theirs at once', async () => {
    const { made, hand, mod, rest, bundle } = await inFirstPause()
    // An hour in which a request ended half a second before each of its looks: it takes no package.
    for (let pause = 1; pause <= 40; pause++) {
      at += 90_000
      noteAppRequest()()
      at += 500
      hand.end()
      await hand.reached(pause + 1)
    }
    expect(names(made)).toEqual([])
    expect(outOfTimeLines()).toEqual([])

    // A chunk imported meanwhile does not wait for the app, nor for the background's pause.
    const inFlight = noteAppRequest()
    expect((await mod.y()).default).toBe('pkg-b')
    expect(names(made)).toEqual(['pkg-b'])
    expect(hand.asked).toBe(41)
    inFlight()

    stopBundleWarm(bundle.gate)
    hand.end()
    await hand.over(rest)
    expect(names(made)).toEqual(['pkg-b'])
    expect((await mod.x()).default).toBe('pkg-a')
  })

  it('a request that came while it waited for its turn after a wake: the turn goes back, and it pauses again', async () => {
    const grants: Array<(release: (() => void) | null) => void> = []
    wake.ask = () => new Promise((grant) => { grants.push(grant) })
    const { made, hand, rest } = await inFirstPause()
    hand.end()
    await until(() => expect(grants).toHaveLength(1))
    noteAppRequest()()
    const giveBack = vi.fn()
    grants[0]!(giveBack)
    await hand.reached(2)
    expect(giveBack).toHaveBeenCalledTimes(1)
    expect(names(made)).toEqual([])

    at += APP_IDLE_MS
    hand.end()
    await until(() => expect(grants).toHaveLength(2))
    grants[1]!(giveBack)
    await hand.reached(3)
    expect(names(made)).toEqual(['pkg-a'])
    hand.end()
    await until(() => expect(grants).toHaveLength(3))
    grants[2]!(giveBack)
    await hand.over(rest)
    expect(names(made)).toEqual(['pkg-a', 'pkg-b'])
    expect(giveBack).toHaveBeenCalledTimes(3)
  })
})

describe('warmBundleRest: its turn after a wake', () => {
  /** The asks for a turn, each answered by the test: `grants[n](release)`, or `(null)` as a server that stopped answers. */
  function askedTurns() {
    const asks: string[] = []
    const grants: Array<(release: (() => void) | null) => void> = []
    wake.ask = (name) => { asks.push(name); return new Promise((grant) => { grants.push(grant) }) }
    return { asks, grants }
  }
  const chunks = (packages: { [key: string]: string }) => ({
    '': Object.keys(packages).map((key) => `export const ${key.slice(0, -2)} = () => import("./{stem}-${key}.mjs");`).join('\n') + '\n',
    ...Object.fromEntries(Object.entries(packages).map(([key, name]) => [key, `import p from ${JSON.stringify(name)};\nexport default p;\n`])),
  })
  /** A bundle with a chunk a package, its entry imported and its background in its first pause. */
  async function inFirstPause(packages: { [key: string]: string }) {
    const made = record()
    for (const name of Object.values(packages)) await fakePackage(name)
    const bundle = await writeBundle(chunks(packages))
    const hand = handPause()
    await warmBundlePackages(bundle.gate, { ...turns(made), pause: hand.pause })
    const mod = await import(bundle.entry)
    const rest = warmBundleRest(bundle.gate)
    await hand.reached(1)
    return { made, hand, mod, rest }
  }

  it('asks for the turn `plugin-packages` before each package, evaluates nothing until it has it, and gives it back once the package is evaluated', async () => {
    const { asks, grants } = askedTurns()
    const { made, hand, rest } = await inFirstPause({ chunkx01: 'pkg-a', chunky01: 'pkg-b' })
    const note = (what: string) => () => { made.evaluated.push([what, made.turn]) }
    hand.end()
    await until(() => expect(grants).toHaveLength(1))
    expect(asks).toEqual(['plugin-packages'])
    await loopTurns(50)
    note('turn granted')()
    grants[0]!(note('turn given back'))
    await hand.reached(2)
    expect(names(made)).toEqual(['turn granted', 'pkg-a', 'turn given back'])

    hand.end()
    await until(() => expect(grants).toHaveLength(2))
    note('turn granted')()
    grants[1]!(note('turn given back'))
    await hand.over(rest)
    expect(names(made)).toEqual(['turn granted', 'pkg-a', 'turn given back', 'turn granted', 'pkg-b', 'turn given back'])
    expect(asks).toEqual(['plugin-packages', 'plugin-packages'])
  })

  it('a turn that is refused (the server stopped while it waited) ends the background: no pause and no package after it', async () => {
    const { grants } = askedTurns()
    const { made, hand, mod, rest } = await inFirstPause({ chunkx01: 'pkg-a', chunky01: 'pkg-b', chunkz01: 'pkg-c' })
    hand.end()
    await until(() => expect(grants).toHaveLength(1))
    grants[0]!(() => {})
    await hand.reached(2)
    hand.end()
    await until(() => expect(grants).toHaveLength(2))

    grants[1]!(null)
    await loopTurns()

    // Not the next file's either: stopped is stopped.
    expect(hand.asked).toBe(2)
    await hand.over(rest)
    expect(names(made)).toEqual(['pkg-a'])
    expect(grants).toHaveLength(2)
    expect(outOfTimeLines()).toEqual([])
    // A chunk still gets its packages when it is imported.
    wake.ask = null
    expect((await mod.chunkz()).default).toBe('pkg-c')
  })

  it('a leader switch\'s stop that began while it waited for its turn: the turn goes back and nothing is evaluated', async () => {
    const { grants } = askedTurns()
    const { made, hand, rest } = await inFirstPause({ chunkx01: 'pkg-a', chunky01: 'pkg-b' })
    hand.end()
    await until(() => expect(grants).toHaveLength(1))
    const giveBack = vi.fn()
    try {
      stopLeaderClocks()
      grants[0]!(giveBack)
      await hand.over(rest)
    } finally {
      resumeLeaderClocks()
    }
    expect(names(made)).toEqual([])
    expect(giveBack).toHaveBeenCalledTimes(1)
    expect(hand.asked).toBe(1)
  })

  it('a package an import asked for while it waited for its turn goes first: the turn goes back and it pauses again', async () => {
    const { grants } = askedTurns()
    const { made, hand, mod, rest } = await inFirstPause({ chunkx01: 'pkg-a', chunky01: 'pkg-b' })
    hand.end()
    await until(() => expect(grants).toHaveLength(1))
    // The import does not wait for the background's turn.
    expect((await mod.chunky()).default).toBe('pkg-b')
    expect(names(made)).toEqual(['pkg-b'])

    const giveBack = vi.fn()
    grants[0]!(giveBack)
    await hand.reached(2)
    expect(giveBack).toHaveBeenCalledTimes(1)
    expect(names(made)).toEqual(['pkg-b'])
    hand.end()
    await until(() => expect(grants).toHaveLength(2))
    grants[1]!(giveBack)
    await hand.over(rest)
    expect(names(made)).toEqual(['pkg-b', 'pkg-a'])
    expect(giveBack).toHaveBeenCalledTimes(2)
  })

  // The real turns: a wake opens a window in which the background jobs wait for theirs.
  it('a server that stops while it waits for its turn in a wake\'s window ends the background', async () => {
    // The machine's clocks: a sleep moves the wall clock and not the monotonic one.
    let wall = 1_800_000_000_000
    __resetSleepLedgerForTest({ now: () => wall, monoNow: () => 5_000 })
    __resetBackgroundTurnsForTest(true)
    try {
      const { made, hand, mod, rest } = await inFirstPause({ chunkx01: 'pkg-a', chunky01: 'pkg-b' })
      wall += 2 * 60 * 60_000
      hand.end()
      // Its ask is the first look after the wake: the window opens, and no turn starts in its first quiet seconds.
      await until(() => expect(wakeWindowOpen()).toBe(true))

      disableWakeTurns()
      await loopTurns()

      expect(hand.asked).toBe(1)
      await hand.over(rest)
      expect(names(made)).toEqual([])
      expect((await mod.chunkx()).default).toBe('pkg-a')
    } finally {
      __resetBackgroundTurnsForTest()
      __resetSleepLedgerForTest(null)
    }
  })
})
