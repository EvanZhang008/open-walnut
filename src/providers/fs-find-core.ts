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
 * firstInOrder, firstHeldOrRestored, forEachBounded and prefixFirst do the same for the lookups
 * that stat or access one name in each folder: bounded parallel probes, the first in order wins,
 * as in their serial loops. Every lookup of the class uses these (the source ratchet
 * tests/providers/project-folder-lookups-ratchet.test.ts finds a new serial one; the guard
 * tests/providers/project-folder-lookups-bounded.test.ts counts their loop turns).
 *
 * Pure: imports nothing, the fs it reads is handed in.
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
  /** Subfolder walks started and not finished, at most, beyond the one each folder is merging. */
  walkCap?: number
}

/** The hits an fs.find answers at most (the serial walk's cap). */
export const FIND_LIMIT = 10
/** Folder reads one directory keeps in flight ahead of the merge, and all of a walk keeps. */
export const FIND_WINDOW = 64
/**
 * Walks started ahead of the merge, all folders together. Reads are bounded by the window, but a
 * walk waiting for its read slot is a pending promise too: with each folder starting up to the
 * window of subfolder walks, a tree 16 folders wide at maxDepth 4 had 69,904 of them pending at
 * once, and one 32 wide 1,082,400, about 1 GB of heap; with this cap 739 and 779
 * (tests/providers/daemon-fs-find-bounded.test.ts measures the first). A folder always
 * starts the subfolder it is merging (so the walk never stalls) and starts more ahead only under
 * this cap. Every other pending walk is the merge child of a pending walk, so the pending ones
 * form chains of at most maxDepth below an ahead-started walk or below a root: at most about
 * WALK_CAP x (maxDepth + 1) + roots x maxDepth.
 */
export const WALK_CAP = 4 * FIND_WINDOW

/** The files under `roots` (in order) that answer `opts.name`, and how many directories were read. */
export async function findWalk(roots: readonly string[], opts: FsFindWalk): Promise<{ found: string[]; dirs: number; peakWalks: number }> {
  const limit = opts.limit ?? FIND_LIMIT
  const window = Math.max(1, opts.window ?? FIND_WINDOW)
  const walkCap = opts.walkCap ?? WALK_CAP
  let dirs = 0
  // Subfolder walks started and not finished (the roots not counted), and their most at once.
  let walks = 0
  let peakWalks = 0
  const startWalk = (dir: string, depth: number): Promise<string[]> => {
    walks++
    if (walks > peakWalks) peakWalks = walks
    return walk(dir, depth, false).catch(() => [] as string[]).finally(() => { walks-- })
  }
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
      // Keep up to `window` subfolder walks started ahead of the merge: the one merged now always,
      // the ones after it only while the whole walk holds fewer than walkCap.
      for (; !done && ahead < kids.length && started.size < window; ahead++) {
        const k = kids[ahead]
        if (!('dir' in k)) continue
        if (ahead > i && walks >= walkCap) break
        started.set(ahead, startWalk(k.dir, depth + 1))
      }
      const k = kids[i]
      let got: string[]
      if ('file' in k) got = [k.file]
      else {
        const next = started.get(i)
        // Not started: the answer is final (`done`) and nothing more is read.
        if (next === undefined) return out
        got = await next
        started.delete(i)
      }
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
  return { found, dirs, peakWalks }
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

/**
 * `fn` over every item, up to `window` at once (each call gets the item's index, so a caller
 * keeps results in item order). The first error to settle rejects it, once the calls in flight
 * settle. A lane starts no call once it has seen the error: the failing lane at once, every other
 * lane when its own call settles, so up to window - 1 more calls can start after the throw (one
 * per other lane), none after those. Which error wins is the order they settle in, not item
 * order: a caller that needs the first in order catches in `fn` and decides afterwards
 * (daemon-cron-host.ts findCronTranscript).
 */
export async function forEachBounded<T>(
  items: readonly T[],
  fn: (item: T, index: number) => Promise<void>,
  window: number = FIND_WINDOW,
): Promise<void> {
  let next = 0
  let failure: { error: unknown } | null = null
  const lane = async (): Promise<void> => {
    while (failure === null && next < items.length) {
      const i = next++
      try { await fn(items[i], i) } catch (error) { failure ??= { error } }
    }
  }
  await Promise.all(Array.from({ length: Math.min(Math.max(1, window), items.length) }, lane))
  if (failure !== null) throw (failure as { error: unknown }).error
}

/**
 * The first folder, in the given order, that holds a session's plain transcript (`held`); else
 * the first that keeps an archive of it (`kept`) which `restore` brings back plain. The probes
 * run up to FIND_WINDOW at once; the restores one at a time, in order, as the serial loops that
 * this replaces (session-file-reader.ts findLocalJsonlPath, session-changes-core.ts
 * resolveJsonlPathHostLocal) did. A probe that throws is a no.
 */
export async function firstHeldOrRestored(
  dirs: readonly string[],
  io: { held(dir: string): Promise<boolean>; kept(dir: string): Promise<boolean>; restore(dir: string): Promise<boolean> },
): Promise<string | null> {
  const plain = await firstInOrder(dirs, async (d) => ((await io.held(d)) ? d : null))
  if (plain && 'value' in plain) return plain.value
  const keeps: boolean[] = new Array(dirs.length).fill(false)
  await forEachBounded(dirs, async (d, i) => { keeps[i] = await io.kept(d).catch(() => false) })
  for (let i = 0; i < dirs.length; i++) {
    if (keeps[i] && (await io.restore(dirs[i]))) return dirs[i]
  }
  return null
}
