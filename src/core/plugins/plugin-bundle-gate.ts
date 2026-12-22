/**
 * What the files of an external .ts plugin's server bundle import, and the bundle's gate
 * file: read and written as the bundle is built (integration-loader.ts
 * bundleExternalPlugin). When its npm packages are evaluated, once the bundle is loaded,
 * is plugin-bundle-warm.ts.
 *
 * No file of a bundle is imported before the packages its static imports reach were
 * evaluated, one per turn of the loop. For that the build
 *  - reads what each output imports statically (bundleFileImports): its packages, and the
 *    bundle's files it imports. Together they are the bundle's graph (BundleGraph);
 *  - rewrites every dynamic import of one of the bundle's own files to ask the bundle's
 *    gate first (gateDynamicImports);
 *  - writes the gate, `<stem>-warm.mjs` (gateSource): the graph, each package imported
 *    from beside the bundle, and `before(key)`, which a rewritten import waits for.
 * The packages behind a file (packagesBehind) come in the order of each file's imported
 * files first, then its own packages: the order of the statements in what Bun writes,
 * where a file's imports of the bundle's files come before its imports of packages,
 * whatever order the source had (pinned by tests/core/plugin-bundle-warm-random.test.ts,
 * 'the import forms Bun writes'). Left to itself Bun evaluates in that order too, except
 * that it takes a CommonJS package ahead of an ES module package the statements name
 * first (Bun 1.4.4, measured).
 *
 * The imports are read and rewritten in the text Bun writes, not in a syntax tree (parsing
 * 30 MB on the loop is the hold this exists to avoid). So every mention of one of the
 * bundle's own files is counted: one that is neither a static import this reads nor a
 * dynamic import it gates (a Bun that writes them another way) makes the whole bundle
 * fall back, and say so: every package before the entry, as before, or, with a package
 * imported only for its effect, none ahead of the file that imports it
 * (plugin-bundle-warm.ts). An import of a package in a form this does not read is not
 * counted (a package has no name to look for, as the bundle's files have). The forms Bun
 * writes are pinned against Bun's own scan of each output
 * (tests/core/plugin-bundle-warm-random.test.ts, 'the import forms Bun writes'), so a Bun
 * that writes another one fails that test before it ships.
 */

import fsp from 'node:fs/promises'
import { isBuiltin } from 'node:module'
import path from 'node:path'
import { createSubsystemLogger } from '../../logging/index.js'

const log = createSubsystemLogger('plugin-loader')

/**
 * Bun writes a bundle's static imports as statements at the start of a line, anywhere in
 * the file: `import x from "pkg";`, `import { a,\n b } from "pkg";`, `import"pkg";`, and
 * for a file of the bundle `import"./<stem>-<hash>.mjs";` (it writes no `export ... from`:
 * a re-export becomes an import and an export list). Found by a search for the line start
 * and a match there, not Bun.Transpiler.scanImports, which took 0.5 s on the loop for a
 * 19 MB file (a dev host). A missed package is evaluated with the file that imports it; if
 * it is one imported for its effect, a package that needs it may be evaluated ahead of it.
 * The first group is the statement's bindings: none, an import for its effect.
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

/** The gate of the bundle whose entry is `<stem>.mjs` is `<stem>-warm.mjs`. */
export const GATE_SUFFIX = '-warm.mjs'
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
   * `imports` nor a dynamic import that asks the gate. Not 0: the graph misses edges and
   * gives no order, so every package is evaluated before the entry, or none ahead of its
   * file when `effectOnly` holds one.
   */
  unread: number
  /**
   * The packages some file imports only for its effect (a statement with no binding of it;
   * indices into names). Another package may need what evaluating one of them does, so
   * while one was not asked for, no package of the bundle is evaluated ahead of an import.
   */
  effectOnly: number[]
}

/**
 * The packages the static graph of file `from` reaches (indices into names), in the order
 * of the statements: each file's imported files first, then its own packages (the order
 * importing the file evaluates them in, but for what the header says of a CommonJS
 * package). A dynamic import leads nowhere until it runs. `cleared` marks the files whose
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
    '// Written by Walnut (src/core/plugins/plugin-bundle-gate.ts): when this bundle\'s npm packages are evaluated.',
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
export function bundleWarmUp(outfile: string, write: (file: string, code: string) => Promise<void> = (file, code) => fsp.writeFile(file, code)): { transform(code: string, file: string): string; finish(): Promise<string | null> } {
  const stem = path.basename(outfile).replace(/\.m?js$/, '')
  const graph: BundleGraph = { names: [], keys: [], uses: [], imports: [], unread: 0, effectOnly: [] }
  const nameAt = new Map<string, number>()
  const keyAt = new Map<string, number>()
  /** The packages some file imports only for its effect. */
  const effects = new Set<number>()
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
      graph.uses[at] = found.packages.map(packageAt)
      for (const name of found.effectOnly) effects.add(packageAt(name))
      graph.imports[at] = [...new Set(chunks.map(fileAt))]
      graph.unread += gated.mentions - chunks.length - gated.sites
      return gated.code
    },
    async finish() {
      graph.effectOnly = [...effects].sort((a, b) => a - b)
      const gate = outfile.replace(/\.m?js$/, '') + GATE_SUFFIX
      try {
        await write(gate, gateSource(graph))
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

/** The gate file, imported: what plugin-bundle-warm.ts attaches its warm-up to. */
export interface GateModule {
  graph: BundleGraph
  packages: Array<() => Promise<unknown>>
  /** `ask(key)` answers whether nothing is left to evaluate before that file, ever. */
  attach(ask: (key: string) => Promise<boolean>): void
}
