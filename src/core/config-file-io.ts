/**
 * How Walnut reads config.yaml as a file it shares with the user's editor.
 *
 * An editor that saves in place truncates the file and writes it again, one that
 * saves by rename removes it for a moment, and a slow one pauses between writes.
 * Each of those leaves a window where the file reads empty, missing or as a
 * prefix. Before this module, a reader that landed in the window wrote the
 * sidecar backup (Walnut's own last write, older than the edit) over the file,
 * and a read-modify-write merged into the backup, or into nothing, and renamed
 * that over the user's save.
 *
 * The rules here: a snapshot carries the file's identity (inode, size, mtime,
 * ctime) read on the same descriptor as the bytes; a bad state counts only after
 * the file has kept still for a quiet period; and every commit compares the
 * identity it read against the file right before it replaces it, so an edit that
 * landed in between is re-read, never overwritten. Everything is async: a wait is
 * a timer, never a block of the event loop.
 */
import fs from 'node:fs/promises'
import yaml from 'js-yaml'
import { noteDiskWrite } from './observability/disk-writes.js'
import { sameStamp, stampOf, stampSettled, STAMP_SETTLED_MS, type FileStamp } from './file-stamp.js'

export type ConfigFileState = 'ok' | 'missing' | 'empty' | 'unparseable' | 'unreadable'

export interface ConfigSnapshot {
  state: ConfigFileState
  content: string | null
  doc: Record<string, unknown> | null
  /** null when missing or unreadable. */
  id: FileStamp | null
  /** The file changed while it was being read (the bytes may mix two versions). */
  changing: boolean
  error?: string
}

/** The file's identity now (file-stamp.ts); null when it does not exist. A stat that fails otherwise throws. */
export async function statFileId(file: string): Promise<FileStamp | null> {
  try { return stampOf(await fs.stat(file)) } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw err
  }
}

/** A YAML mapping, or null for anything else (empty, a scalar, a list, a syntax error). */
/**
 * The last text parsed and its mapping. Every getConfig reads config.yaml, and on the live
 * server that was many YAML parses a second (2026-11-23: 1.9 s of a 30 s CPU profile during
 * the 22 GB climb); the file changes a few times a day. A copy of the kept mapping is handed
 * out, so a caller that edits what it got never changes the next caller's.
 *
 * The copy is cloneYamlData, not structuredClone: on a 24 KB config Bun's structuredClone
 * costs about 250 us, nine times a plain walk, and getConfig runs some 20 times a second on
 * the live server (2026-11-25 stall profiles: 8.9 s of 395 s of loop CPU was this one clone).
 */
let lastParsed: { content: string; doc: Record<string, unknown>; shares: boolean } | null = null

/**
 * A deep copy of what js-yaml loads: plain mappings, lists, scalars and Dates (a YAML
 * timestamp). Anything else (a `!!binary` buffer) goes through structuredClone, as before.
 * A `__proto__` key stays an own key, as in the loaded mapping, never the copy's prototype.
 * Like structuredClone, a value reached twice is copied once: an alias (`*x`) stays one shared
 * object in the copy, and an anchor that names itself (`a: &x {b: *x}`) stays a cycle, never a
 * stack overflow (which read a valid file as unparseable) nor an alias bomb expanded.
 *
 * `seen` null: the value reaches nothing twice (reachesTwice said so of the kept mapping), so nothing
 * is noted on the way. That note was more than half of each copy: 62 us against 26 on a 97 KB config
 * of 868 objects (2026-12-30), a config read again for nearly every request and host message.
 */
export function cloneYamlData<T>(value: T, seen: Map<object, unknown> | null = new Map()): T {
  if (value === null || typeof value !== 'object') return value
  const held = seen?.get(value)
  if (held !== undefined) return held as T
  if (value instanceof Date) {
    const copy = new Date(value.getTime())
    seen?.set(value, copy)
    return copy as T
  }
  if (Array.isArray(value)) {
    const out: unknown[] = new Array(value.length)
    seen?.set(value, out)
    for (let i = 0; i < value.length; i++) out[i] = cloneYamlData(value[i], seen)
    return out as T
  }
  const proto = Object.getPrototypeOf(value)
  if (proto !== Object.prototype && proto !== null) {
    const copy = structuredClone(value)
    seen?.set(value, copy)
    return copy
  }
  const out: Record<string, unknown> = {}
  seen?.set(value, out)
  for (const key of Object.keys(value)) {
    const v = cloneYamlData((value as Record<string, unknown>)[key], seen)
    if (key === '__proto__') Object.defineProperty(out, key, { value: v, enumerable: true, writable: true, configurable: true })
    else out[key] = v
  }
  return out as T
}

/** Whether an object is reached twice in what js-yaml loaded (an alias, or an anchor that names itself). */
export function reachesTwice(value: unknown, seen: Set<object> = new Set()): boolean {
  if (value === null || typeof value !== 'object') return false
  if (seen.has(value)) return true
  seen.add(value)
  for (const v of Array.isArray(value) ? value : Object.values(value)) if (reachesTwice(v, seen)) return true
  return false
}

/** A section of this many objects is copied when it is first read (copyConfigDoc). */
const COPY_WHEN_READ_OBJECTS = 24

/** How many objects a value reaches (one with no alias: reachesTwice). */
function objectsIn(value: unknown): number {
  if (value === null || typeof value !== 'object') return 0
  let n = 1
  for (const v of Array.isArray(value) ? value : Object.values(value)) n += objectsIn(v)
  return n
}

/** What copyConfigDoc needs to know of a mapping, asked once for one that is copied often. */
export interface CopyPlan { shares: boolean; late: ReadonlySet<string> }
export function copyPlanOf(doc: Record<string, unknown>): CopyPlan {
  const shares = reachesTwice(doc)
  return { shares, late: new Set(shares ? [] : Object.keys(doc).filter((k) => k !== '__proto__' && objectsIn(doc[k]) >= COPY_WHEN_READ_OBJECTS)) }
}

/**
 * A deep copy of a mapping nobody changes, its large sections copied when they are first read. The
 * reader sees an ordinary object: its own keys in order, each section its own to edit, replace or
 * delete. With 186 machines in the config the `hosts` and `net` sections were most of its 160 KB, and a
 * reader of one setting copied both (2026-12-30: 5% of the loop's time went to these copies).
 */
export function copyConfigDoc<T extends object>(doc: T, plan: CopyPlan): T {
  if (plan.shares) return cloneYamlData(doc)
  const out: Record<string, unknown> = {}
  for (const key of Object.keys(doc)) {
    const value = (doc as Record<string, unknown>)[key]
    const own = (v: unknown): void => { Object.defineProperty(out, key, { value: v, enumerable: true, writable: true, configurable: true }) }
    if (plan.late.has(key)) {
      let copy: unknown
      Object.defineProperty(out, key, {
        enumerable: true,
        configurable: true,
        // The copy is held here too: a frozen config keeps this accessor.
        get: () => { copy ??= cloneYamlData(value, null); if (!Object.isFrozen(out)) own(copy); return copy },
        set: own,
      })
    } else if (key === '__proto__') own(cloneYamlData(value, null))
    else out[key] = cloneYamlData(value, null)
  }
  return out as T
}

/**
 * `shared`: the kept mapping itself, no copy, for a reader that only reads it (the experiment
 * switches, config-manager.ts experimentalConfig): never change it, every later reader gets it.
 */
export function parseConfigMapping(content: string, opts: { shared?: boolean } = {}): { doc: Record<string, unknown> | null; error?: string } {
  if (lastParsed && lastParsed.content === content) return { doc: opts.shared ? lastParsed.doc : cloneYamlData(lastParsed.doc, lastParsed.shares ? undefined : null) }
  try {
    const parsed = yaml.load(content)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      lastParsed = { content, doc: cloneYamlData(parsed as Record<string, unknown>), shares: reachesTwice(parsed) }
      return { doc: opts.shared ? lastParsed.doc : parsed as Record<string, unknown> }
    }
    return { doc: null, error: 'not a YAML mapping' }
  } catch (err) {
    return { doc: null, error: err instanceof Error ? err.message.split('\n')[0] : String(err) }
  }
}

/**
 * The text of the last read that the file's identity alone can vouch for: read whole, unchanged
 * while it was read, and last changed at least STAMP_SETTLED_MS before the read (file-stamp.ts). A later read
 * whose descriptor shows the same identity takes this text instead of reading the bytes again:
 * getConfig runs some 20 times a second on the live server, and each read made a 25 KB buffer and
 * a 50 KB string (the file holds non-ASCII text) for the same bytes (2026-11-25, the memory bursts
 * after a start). Any write after that read moves the identity: its mtime and ctime are at least
 * the read's clock second, which a stamp that old cannot be even on a filesystem that keeps whole
 * seconds; a replace by rename is a new inode.
 */
let keptText: { file: string; id: FileStamp; content: string } | null = null
let keptTextSettledMs = STAMP_SETTLED_MS

/** Read the file and its identity on one descriptor, so the two describe the same bytes. */
/** `shared`: the parsed mapping is the kept one, read only (parseConfigMapping). */
export async function readConfigSnapshot(file: string, opts: { shared?: boolean } = {}): Promise<ConfigSnapshot> {
  return parsedSnapshot(await readConfigText(file), opts)
}

/** What readConfigSnapshot read from the file, before its parse. */
export type ConfigText = Omit<ConfigSnapshot, 'doc'>

/** The file's text and identity, read on one descriptor (an open, a stat or two and a close): readConfigSnapshot before its parse. */
export async function readConfigText(file: string): Promise<ConfigText> {
  let fh: fs.FileHandle
  try { fh = await fs.open(file, 'r') } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    if (code === 'ENOENT') return { state: 'missing', content: null, id: null, changing: false }
    return { state: 'unreadable', content: null, id: null, changing: false, error: err instanceof Error ? err.message : String(err) }
  }
  let content: string
  let before: FileStamp
  let after: FileStamp
  try {
    // Taken before the first stat: a write after it moves the file's stamp past this time, so a
    // stamp at least keptTextSettledMs older than it holds even on a 2 s timestamp filesystem.
    const readAt = Date.now()
    before = stampOf(await fh.stat())
    const kept = keptText
    if (kept && kept.file === file && sameStamp(kept.id, before)) {
      content = kept.content
      after = before
    } else {
      content = await fh.readFile('utf-8')
      after = stampOf(await fh.stat())
      keptText = sameStamp(before, after) && stampSettled(after, readAt, keptTextSettledMs)
        ? { file, id: after, content } : null
    }
  } catch (err) {
    return { state: 'unreadable', content: null, id: null, changing: false, error: err instanceof Error ? err.message : String(err) }
  } finally {
    await fh.close().catch(() => {})
  }
  const changing = !sameStamp(before, after)
  if (!content.trim()) return { state: 'empty', content, id: after, changing }
  return { state: 'ok', content, id: after, changing }
}

/** A text read as readConfigSnapshot answers it: parsed per call (each reader its own copy, or the shared parse). */
export function parsedSnapshot(text: ConfigText, opts: { shared?: boolean } = {}): ConfigSnapshot {
  if (text.state !== 'ok' || text.content === null) return { ...text, doc: null }
  const { doc, error } = parseConfigMapping(text.content, opts)
  if (!doc) return { ...text, state: 'unparseable', doc: null, error }
  return { ...text, doc }
}

/** For tests: forget the kept text, as a new process starts; `settledMs` shortens the window (null: the real one). */
export function _forgetKeptConfigTextForTesting(settledMs: number | null = null): void {
  keptText = null
  keptTextSettledMs = settledMs ?? STAMP_SETTLED_MS
}

// Not unref'd: a short-lived process (the CLI) waiting here must not exit mid-await.
const sleep = (ms: number) => new Promise<void>((r) => { setTimeout(r, ms) })

/**
 * Wait until the file has kept the same identity (or stayed missing) for
 * `quietMs`, and return that identity. Returns `{ changed: true }` as soon as it
 * changes (someone is writing it: read it again rather than wait out a fresh
 * quiet period), and undefined at the deadline.
 */
export async function waitForQuietFile(
  file: string,
  opts: { quietMs: number; deadline: number; from: FileStamp | null },
): Promise<{ id: FileStamp | null } | { changed: true } | undefined> {
  const step = Math.max(10, Math.min(50, Math.floor(opts.quietMs / 8)))
  const since = Date.now()
  for (;;) {
    // Measured against the state the caller read, so a change that landed just
    // after that read counts as a change, not as the start of the quiet period.
    if (!sameStamp(await statFileId(file), opts.from, { ctime: false })) return { changed: true }
    if (Date.now() - since >= opts.quietMs) return { id: opts.from }
    if (Date.now() >= opts.deadline) return undefined
    await sleep(step)
  }
}

/**
 * Whether a file read as `id` has finished being written: its last change is
 * `settleMs` old, or it has not changed across `settleMs` of waiting. A writer
 * that pauses longer than that between two writes can still be read in the
 * middle; the commit's identity check is what keeps such a read from replacing
 * what the writer does next.
 */
export async function isSettled(file: string, id: FileStamp, settleMs: number): Promise<boolean> {
  const age = Date.now() - Math.max(id.mtimeMs, id.ctimeMs)
  if (age >= settleMs) return true
  await sleep(Math.min(settleMs, Math.max(10, settleMs - age)))
  return sameStamp(await statFileId(file), id)
}

export type CommitOutcome = 'written' | 'conflict'

/**
 * Replace the file with `content` only if it is still the file that was read:
 * `expected` null means "it must still be missing" (an exclusive create), an id
 * means "it must still be that file". A temp in the same directory is renamed
 * (or hard-linked, for the create) into place, so a reader sees the old file or
 * the new one, never a prefix.
 *
 * With `holdReplaced`, a rename also hands back a descriptor of the file it
 * replaced (see watchReplacedFile): an editor that was still writing the old file
 * in place keeps writing into it after the rename, and only that descriptor can
 * still read what it wrote. The caller closes it.
 */
export async function commitConfigFile(
  file: string,
  content: string,
  expected: FileStamp | null,
  opts: { holdReplaced?: boolean } = {},
): Promise<{ outcome: CommitOutcome; replaced?: fs.FileHandle }> {
  const tmp = atomicTempName(file)
  let held: fs.FileHandle | undefined
  try {
    // Owner only: config.yaml holds keys (a bucket's secret, provider keys).
    await fs.writeFile(tmp, content, { encoding: 'utf-8', mode: 0o600 })
    if (expected === null) {
      try {
        await fs.link(tmp, file)
        return { outcome: 'written' }
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code
        if (code === 'EEXIST') return { outcome: 'conflict' }
        // A filesystem without hard links: an exclusive create still never
        // replaces a file someone else made.
        if (code !== 'EPERM' && code !== 'ENOTSUP' && code !== 'EOPNOTSUPP' && code !== 'ENOSYS') throw err
        try { await fs.writeFile(file, content, { encoding: 'utf-8', flag: 'wx', mode: 0o600 }) } catch (e) {
          if ((e as NodeJS.ErrnoException).code === 'EEXIST') return { outcome: 'conflict' }
          throw e
        }
        return { outcome: 'written' }
      }
    }
    // Not on Windows: there a rename over a file someone holds open is refused.
    if (opts.holdReplaced && process.platform !== 'win32') {
      held = await fs.open(file, 'r').catch(() => undefined)
      if (held && !sameStamp(stampOf(await held.stat()), expected, { ctime: false })) return { outcome: 'conflict' }
    }
    if (!sameStamp(await statFileId(file), expected, { ctime: false })) return { outcome: 'conflict' }
    await fs.rename(tmp, file)
    const replaced = held
    held = undefined
    return { outcome: 'written', replaced }
  } finally {
    await held?.close().catch(() => {})
    await fs.rm(tmp, { force: true }).catch(() => {})
  }
}

/**
 * Watch a file a commit replaced (its descriptor, `id` as it was read) for
 * `watchMs`. When something keeps writing into it (an in-place save that paused
 * past the settle window and went on after the rename), wait until those writes
 * settle and return what the file holds then; null when nothing wrote to it.
 */
export async function watchReplacedFile(
  fh: fs.FileHandle,
  id: FileStamp,
  opts: { watchMs: number; settleMs: number; isCancelled?: () => boolean },
): Promise<string | null> {
  const end = Date.now() + opts.watchMs
  let last = id
  let changedAt = 0
  for (;;) {
    if (opts.isCancelled?.()) return null
    if (changedAt && Date.now() - changedAt >= opts.settleMs) {
      const content = await readWhole(fh, last.size)
      // Written to again while it was read: watch on.
      const after = stampOf(await fh.stat())
      if (sameStamp(after, last, { ctime: false })) return content
      last = after
      changedAt = Date.now()
    }
    // A writer that keeps going past the window still gets settleMs to finish.
    if (!changedAt && Date.now() >= end) return null
    if (Date.now() >= end + opts.watchMs * 4) return readWhole(fh, last.size) // a writer that never stops
    await sleep(25)
    const cur = stampOf(await fh.stat())
    if (!sameStamp(cur, last, { ctime: false })) { last = cur; changedAt = Date.now() }
  }
}

async function readWhole(fh: fs.FileHandle, size: number): Promise<string> {
  const buf = Buffer.alloc(size)
  let off = 0
  while (off < buf.length) {
    const { bytesRead } = await fh.read(buf, off, buf.length - off, off)
    if (bytesRead === 0) break
    off += bytesRead
  }
  return buf.subarray(0, off).toString('utf-8')
}

/** config.yaml and its copies hold keys (a bucket's secret, provider keys): owner only. */
export const CONFIG_FILE_MODE = 0o600

let atomicWriteSeq = 0

/**
 * The temp a write of `filePath` goes through (writeFileAtomic, commitConfigFile):
 * `<file>.tmp-<pid>-<base36 ms>-<base36 seq>`, unique even for two writes in one millisecond.
 * ATOMIC_TEMP_RE recognizes it (and the older `<file>.tmp-<pid>-<base36 ms>`), so a sweep that
 * removes the temps a crash left behind finds every one.
 */
export function atomicTempName(filePath: string): string {
  return `${filePath}.tmp-${process.pid}-${Date.now().toString(36)}-${(atomicWriteSeq++).toString(36)}`
}

/** A name atomicTempName made (older builds' too); group 1 is the file it was for. */
export const ATOMIC_TEMP_RE = /^(.+)\.tmp-\d+-[0-9a-z]+(?:-[0-9a-z]+)?$/

/**
 * Replace a file's whole content atomically: write a sibling temp, then rename.
 *
 * `fs.writeFile` truncates first and writes after, so a concurrent reader can
 * observe a HALF file, and half a config.yaml is worse than none, because it
 * still parses. The `agent:` section sits near the top of a ~280-line file, so a
 * reader landing in that window got valid YAML with the whole section missing and
 * silently ran on defaults, with no unreadable-config error logged because nothing
 * ever threw (observed 2026-08-28 06:03, where the missing section sent one turn
 * to a provider whose credentials this box does not keep).
 *
 * Temp lives in the SAME directory so the rename is a same-filesystem atomic
 * swap (an EXDEV across /tmp would fall back to copy, reopening the window).
 */
export async function writeFileAtomic(filePath: string, content: string | Uint8Array, mode?: number): Promise<void> {
  const tmp = atomicTempName(filePath)
  try {
    await fs.writeFile(tmp, content, { ...(typeof content === 'string' ? { encoding: 'utf-8' as const } : {}), ...(mode !== undefined ? { mode } : {}) })
    await fs.rename(tmp, filePath)
    // About twenty stores write through here: counted once, for all of them (none counts its own).
    noteDiskWrite(filePath, typeof content === 'string' ? Buffer.byteLength(content) : content.byteLength)
  } catch (err) {
    await fs.rm(tmp, { force: true }).catch(() => {})
    throw err
  }
}
