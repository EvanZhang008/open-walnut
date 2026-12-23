/**
 * What a bundle was made from, as one digest: the same for two builds of the same source, whatever
 * bytes Bun gave them.
 *
 * Why (2026-12-22): with its packages inlined, one source gives more than one text. Bun 1.4.4
 * leaves out or keeps an `init_x();` call and numbers a renamed import by how its threads ran:
 * five builds of one job bundle in five processes gave three texts, and eight of nineteen bundles
 * the live server had kept were two texts of one source, in turns. So a bundle that must be the
 * same while its source is (plugin-jobs/bundle.ts) is found by this, not by its text.
 *
 * It takes in every file Bun read for the bundle (its metafile), by its name in the bundle and its
 * content, what each import of it was resolved to, the package.json and tsconfig.json over it
 * (`sideEffects`, `paths`), and, in the caller's seed, Bun's version and the folders Bun wrote into
 * the code (placesWritten).
 */
import { createHash } from 'node:crypto'
import fsp from 'node:fs/promises'
import path from 'node:path'

/** The made-up module a bundle of one export starts at (transpile.ts `only`): its name and its namespace. */
export const ONE_EXPORT_ENTRY = 'walnut-one-export'

export interface BundleMetafile {
  inputs: Record<string, { imports?: Array<{ path: string; kind?: string; original?: string }> }>
}

const PLACE = /^[ \t]*var __(?:dirname|filename) = "/
/**
 * The lines of `code` that hold a folder as it was at the build: Bun writes a CommonJS module's
 * `__dirname` as its text, and a package that reads a file of its own from there (a .wasm) finds it
 * on this computer while the folder stands. The same source in another folder is another bundle.
 */
export function placesWritten(code: string): string[] {
  const out: string[] = []
  for (let at = code.indexOf('var __'); at >= 0; at = code.indexOf('var __', at + 6)) {
    const start = code.lastIndexOf('\n', at) + 1
    const end = code.indexOf('\n', at)
    const line = code.slice(start, end < 0 ? undefined : end)
    if (PLACE.test(line)) out.push(line)
  }
  return out
}

const READ_BATCH = 64
/** File times are whole seconds or two on some file systems. */
const TIME_GRAIN_MS = 2_000

/**
 * The digest, or undefined when it cannot be known: a file is gone, or changed after the build
 * began (`since`, ms), so what is on disk may not be what was bundled. `name` gives a path as the
 * bundle's text would name it (bundle-names.ts pathLabeler).
 */
export async function bundleSources(meta: BundleMetafile, o: { since: number; name(file: string): string; seed: string; cwd?: string }): Promise<string | undefined> {
  const cwd = o.cwd ?? process.cwd()
  // The module a bundle of one export starts at (transpile.ts `only`) is no file; the seed says it.
  const inputs = Object.keys(meta.inputs).filter((i) => !i.startsWith(`${ONE_EXPORT_ENTRY}:`))
  if (inputs.length === 0) return undefined
  const settings = new Map<string, Promise<string[]>>()
  const exists = (file: string): Promise<string[]> => fsp.access(file).then(() => [file], () => [])
  /** The tsconfig.json files from `dir` up to its package, and that package.json. */
  const settingsOver = (dir: string): Promise<string[]> => {
    let found = settings.get(dir)
    if (!found) {
      found = (async () => {
        const [pkg, ts] = await Promise.all([exists(path.join(dir, 'package.json')), exists(path.join(dir, 'tsconfig.json'))])
        const parent = path.dirname(dir)
        return [...pkg, ...ts, ...(pkg.length > 0 || parent === dir ? [] : await settingsOver(parent))]
      })()
      settings.set(dir, found)
    }
    return found
  }
  const files = new Map(inputs.map((i) => [path.resolve(cwd, i), i]))
  for (const list of await Promise.all([...new Set([...files.keys()].map((f) => path.dirname(f)))].map(settingsOver))) {
    for (const f of list) if (!files.has(f)) files.set(f, f)
  }
  const lines: string[] = []
  const all = [...files]
  try {
    for (let i = 0; i < all.length; i += READ_BATCH) {
      lines.push(...await Promise.all(all.slice(i, i + READ_BATCH).map(async ([file, input]) => {
        const data = await fsp.readFile(file)
        if ((await fsp.stat(file)).mtimeMs >= o.since - TIME_GRAIN_MS) throw new Error('changed while it was bundled')
        const imports = (meta.inputs[input]?.imports ?? []).map((m) => `${m.kind ?? ''} ${m.original ?? ''} ${o.name(m.path)}`)
        return JSON.stringify([o.name(input), createHash('sha256').update(data).digest('hex'), imports])
      })))
    }
  } catch { return undefined }
  return createHash('sha256').update(JSON.stringify([o.seed, lines.sort()])).digest('hex')
}
