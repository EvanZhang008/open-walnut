/**
 * The walk of the daemon's `fs.find`: which files under the roots answer a name.
 *
 * Same answer as the serial walk it replaced: every directory read with one readdir, every entry
 * matched by the caller's rule, depth-first in readdir order, the first `limit` hits. What changed
 * is the waiting. The serial walk awaited one readdir per folder, so a transcripts root of 1,910
 * project folders cost 1,910 loop turns; while a Walnut server boots, its loop is busy and each
 * turn took about 8 ms, so finding one transcript took 15 s (2026-12-13). Here a directory's
 * subfolders are read through a sliding window of FIND_WINDOW reads ahead of the one being merged,
 * so the folders of one root cost about folders / FIND_WINDOW turns, and the results are still
 * merged in entry order (a later folder that answers first waits for the earlier ones). On that
 * root, with the loop burning 5 ms a turn: about 9.5 s before, 0.12 to 0.16 s with a window of
 * 64 (32: 0.23 s; 128 gained little more).
 *
 * `dirPrefix` narrows the first pass to the root folders whose name starts with it (a long cwd's
 * folder, whose name ends in a hash: sessionFolderPrefix in core/session-file-reader.ts); the
 * caller walks everything only when that pass finds nothing.
 *
 * firstInOrder and prefixFirst do the same for the lookups that stat or access one name in each
 * folder (history-ready-core.ts, session-changes-core.ts): bounded parallel probes, the first in
 * order wins, as in their serial loops.
 *
 * Imported by daemon-fs-read.ts, history-ready-core.ts and session-changes-core.ts. Pure: the fs
 * it reads is handed in.
 */

export interface FsFindDirent {
  name: string
  isFile(): boolean
  isDirectory(): boolean
}

export interface FsFindWalk {
  name: string
  /** The root counts as depth 0. */
  maxDepth: number
  /** Directory listing with file types; a failure skips the directory, as before. */
  readdir: (dir: string) => Promise<FsFindDirent[]>
  match: (entry: string, name: string) => boolean
  join: (dir: string, entry: string) => string
  /** Only root folders whose name starts with this are walked (none of the root's own files). */
  dirPrefix?: string
  limit?: number
  window?: number
}

/** The hits an fs.find answers at most (the serial walk's cap). */
export const FIND_LIMIT = 10
/** Folder reads one directory keeps in flight ahead of the merge, and all of a walk keeps. */
export const FIND_WINDOW = 64

/** The files under `roots` (in order) that answer `opts.name`, and how many directories were read. */
export async function findWalk(roots: readonly string[], opts: FsFindWalk): Promise<{ found: string[]; dirs: number }> {
  const limit = opts.limit ?? FIND_LIMIT
  const window = Math.max(1, opts.window ?? FIND_WINDOW)
  let dirs = 0
  // Set once the answer is final: walks still running (sibling subtrees started ahead of the
  // merge, at any depth) read nothing more, so the host stops reading when the reply goes out.
  let done = false
  // One bound for every read of this walk, so nested windows never multiply it.
  let reading = 0
  const waiting: Array<() => void> = []
  async function read(dir: string): Promise<FsFindDirent[] | null> {
    // A finished read hands its slot straight to the next waiting one.
    if (reading >= window) await new Promise<void>((resolve) => waiting.push(resolve))
    else reading++
    try {
      if (done) return null
      return await opts.readdir(dir)
    } catch {
      return null
    } finally {
      const next = waiting.shift()
      if (next) next()
      else reading--
    }
  }

  async function walk(dir: string, depth: number, isRoot: boolean): Promise<string[]> {
    if (depth > opts.maxDepth || done) return []
    const entries = await read(dir)
    if (!entries || done) return []
    dirs++
    type Kid = { file: string } | { dir: string }
    const kids: Kid[] = []
    for (const e of entries) {
      const full = opts.join(dir, e.name)
      if (isRoot && opts.dirPrefix !== undefined) {
        if (e.isDirectory() && e.name.startsWith(opts.dirPrefix)) kids.push({ dir: full })
        continue
      }
      if (e.isFile() && opts.match(e.name, opts.name)) kids.push({ file: full })
      else if (e.isDirectory()) kids.push({ dir: full })
    }
    const out: string[] = []
    const started = new Map<number, Promise<string[]>>()
    let ahead = 0
    for (let i = 0; i < kids.length; i++) {
      // Keep up to `window` subfolder walks started ahead of the merge.
      for (; !done && ahead < kids.length && started.size < window; ahead++) {
        const k = kids[ahead]
        if ('dir' in k) started.set(ahead, walk(k.dir, depth + 1, false).catch(() => []))
      }
      const k = kids[i]
      let got: string[]
      if ('file' in k) got = [k.file]
      else { got = await started.get(i)!; started.delete(i) }
      for (const f of got) {
        out.push(f)
        // The rest of this folder is not needed: no more of its subfolders start here, and the
        // walks already started stop reading once the whole answer is final (`done`).
        if (out.length >= limit) return out
      }
    }
    return out
  }

  const found: string[] = []
  for (const root of roots) {
    if (found.length >= limit) break
    for (const f of await walk(root, 0, true)) {
      if (found.length >= limit) break
      found.push(f)
    }
  }
  done = true
  return { found, dirs }
}

/**
 * The first item, in the given order, whose probe answers (not null): the answer of a loop that
 * awaits one probe per item in series, with up to `window` probes in flight. The same class as the
 * walk above: a transcript looked up by a stat or access in each of 1,910 project folders took one
 * loop turn per folder. An item is probed only while `stop` says no (checked before each start, as
 * the serial loop checked before each probe); the first item in order not probed for it answers
 * `stopped`. A probe that throws answers null. Nothing starts after the answer.
 */
export async function firstInOrder<T, R>(
  items: readonly T[],
  probe: (item: T) => Promise<R | null>,
  opts: { window?: number; stop?: () => boolean } = {},
): Promise<{ index: number; value: R } | { stopped: true } | null> {
  const window = Math.max(1, opts.window ?? FIND_WINDOW)
  const started = new Map<number, Promise<R | null>>()
  let ahead = 0
  let stopped = false
  for (let i = 0; i < items.length; i++) {
    for (; !stopped && ahead < items.length && started.size < window; ahead++) {
      if (opts.stop?.()) { stopped = true; break }
      started.set(ahead, probe(items[ahead]).catch(() => null))
    }
    const p = started.get(i)
    if (!p) return { stopped: true }
    started.delete(i)
    const value = await p
    if (value !== null) return { index: i, value }
  }
  return null
}

/**
 * The project folders in the order to look in them for one session: the ones a long cwd's
 * folder can be (named with its prefix, sessionFolderPrefixCore), then the rest, each part in
 * the order given. Without a prefix, the order given.
 */
export function prefixFirst(dirs: readonly string[], prefix: string | undefined): string[] {
  if (!prefix) return [...dirs]
  const named = dirs.filter((d) => d.startsWith(prefix))
  return named.length === 0 ? [...dirs] : [...named, ...dirs.filter((d) => !d.startsWith(prefix))]
}
