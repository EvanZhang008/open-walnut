/**
 * A bundle's text and its chunks' names made to depend on the source alone (src/lib/transpile.ts).
 *
 * Bun writes `// <path>` before each module, from the working directory. For a plugin bundled onto
 * Walnut's source that path names the deploy's own folder (`open-walnut-stage.<time>.<pid>/`), so
 * the same source gave other bytes at every deploy (2026-12-22: two 33.9 MB job bundles of two
 * deploys differed in 3,754 such lines and nothing else, and five of nineteen kept bundles were one
 * bundle). And a split bundle's chunks are named by a hash that takes in the entry's own name and
 * those paths, and every importer names its chunks, so one changed module renamed all of them.
 *
 * Here a path in one of the given folders reads `// <label>/<path in it>` (one line for one line:
 * a stack trace's line numbers stay, and the line above a function still says which source file it
 * is from), and a chunk is named by what it is: its first module's path, or, for one with no module
 * of its own (it hands on another chunk's exports to a dynamic import), the names it exports. A
 * chunk whose code changed keeps its name, so its importers keep their bytes.
 */
import { createHash } from 'node:crypto'
import { realpathSync } from 'node:fs'
import path from 'node:path'

export interface BundleLabel {
  /** A folder whose path is not the same from build to build. */
  dir: string
  /** What the bundle's text calls it. */
  label: string
}

/**
 * Rewrites the `// <path>` lines Bun writes for files in one of `labels` (the longest folder first).
 * Bun names a file by its path from the working directory, by its real path or, for one a resolver
 * answered, by that. A folder the working directory lies in has no path of its own there (`src/a.ts`):
 * its lines stay.
 */
export function pathLabeler(labels: readonly BundleLabel[], cwd = process.cwd()): (code: string) => string {
  const real = (p: string): string => { try { return realpathSync(p) } catch { return p } }
  const prefixes = new Map<string, string>()
  for (const { dir, label } of labels) {
    for (const d of new Set([path.resolve(dir), real(dir)])) {
      prefixes.set(`${COMMENT}${d}/`, `${COMMENT}${label}/`)
      for (const from of new Set([cwd, real(cwd)])) {
        const rel = path.relative(from, d)
        if (rel && !/^\.\.(?:\/\.\.)*$/.test(rel)) prefixes.set(`${COMMENT}${rel}/`, `${COMMENT}${label}/`)
      }
    }
  }
  const ordered = [...prefixes].sort((a, b) => b[0].length - a[0].length)
  return (code) => ordered.reduce((text, [prefix, label]) => relabel(text, prefix, label), code)
}

const COMMENT = '// '

/** `code` with `prefix` at the start of a line written `label`: anywhere else it is code or a string. */
function relabel(code: string, prefix: string, label: string): string {
  const out: string[] = []
  let from = 0
  for (let at = code.indexOf(prefix); at >= 0; at = code.indexOf(prefix, at + prefix.length)) {
    if (at > 0 && code.charCodeAt(at - 1) !== 10) continue
    out.push(code.slice(from, at), label)
    from = at + prefix.length
  }
  return out.length === 0 ? code : out.join('') + code.slice(from)
}

/** The line Bun writes before a module, as pathLabeler left it. */
const MODULE_LINE = /^\/\/ (\S.*\.(?:[cm]?[jt]sx?|json))$/m
/** The export list Bun writes at a chunk's end. */
const EXPORT_LIST = /^export \{\n([^}]*)\n\};?\s*$/m

/**
 * Names the chunks of one split build whose files start with `<stem>-`: `add` each chunk (Bun's
 * hash, its labelled text), then `keys()` answers hash -> key. A key is 12 hex digits (letters and
 * digits only: plugins/plugin-bundle-gate.ts) of what the chunk is, and `x<n>` after them for the
 * second and later chunks that are the same by that; which of those comes first follows from their
 * text, never from the order Bun gives them in (its hashes').
 */
export function chunkNamer(stem: string): { add(hash: string, code: string): void; keys(): Map<string, string> } {
  const modules: Array<{ hash: string; is: string; tie: string }> = []
  /** Chunks that only hand on exports: small, and told apart by the chunks they name. */
  const exportsOnly: Array<{ hash: string; is: string; code: string }> = []
  const keys = new Map<string, string>()
  const assign = (chunks: Array<{ hash: string; is: string; tie: string }>): void => {
    chunks.sort((a, b) => (a.is === b.is ? (a.tie < b.tie ? -1 : a.tie > b.tie ? 1 : 0) : a.is < b.is ? -1 : 1))
    let same = 1
    for (const [i, { hash, is }] of chunks.entries()) {
      same = i > 0 && chunks[i - 1]!.is === is ? same + 1 : 1
      keys.set(hash, `${createHash('sha256').update(is).digest('hex').slice(0, 12)}${same > 1 ? `x${same}` : ''}`)
    }
  }
  return {
    add(hash, code) {
      const module = MODULE_LINE.exec(code)?.[1]
      if (module !== undefined) { modules.push({ hash, is: `module ${module}`, tie: String(code.length).padStart(12, '0') }); return }
      const names = (EXPORT_LIST.exec(code)?.[1] ?? '').split(',').map((n) => n.trim().split(' as ').pop()!).sort()
      exportsOnly.push({ hash, is: `exports ${names.join(',')}`, code })
    },
    keys() {
      assign(modules)
      const refs = new Map([...exportsOnly.map(({ hash }): [string, string] => [hash, '']), ...keys])
      assign(exportsOnly.map(({ hash, is, code }) => ({ hash, is, tie: renameChunks(code, stem, refs) })))
      return keys
    },
  }
}

/** `code` with every file of the bundle `stem` it names (`<stem>-<Bun's hash>.mjs`) named by `keys` (hash -> key). */
export function renameChunks(code: string, stem: string, keys: ReadonlyMap<string, string>): string {
  const name = `${stem}-`
  const out: string[] = []
  let from = 0
  for (let at = code.indexOf(name); at >= 0; at = code.indexOf(name, at + name.length)) {
    const start = at + name.length
    const end = code.indexOf('.mjs', start)
    const key = end < 0 || end - start > 64 ? undefined : keys.get(code.slice(start, end))
    if (key === undefined) continue
    out.push(code.slice(from, start), key)
    from = end
  }
  return from === 0 ? code : out.join('') + code.slice(from)
}
