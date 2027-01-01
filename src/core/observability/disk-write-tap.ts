/**
 * The writes no helper told the ledger about: every write this process makes through node's fs, seen at fs itself.
 *
 * Why (2026-12-31): the live server's kernel count stood 30 to 40 percent above what the ledger could
 * name (disk-writes.ts `kernel` against `all`), some 7 GB a day. noteDiskWrite hears only the writers that call it; the
 * others, a plugin's own code among them, showed as a number with no file. The sample line's `diskRaw` names
 * the kinds of file that took more through fs than was noted for them.
 *
 * What it does not see, so what is still unnamed after it is one of these: a worker thread's writes, SQLite's
 * own (the checkpointer notes the main thread's databases), a copy the system makes (copyFile), Bun.write,
 * fs's callback calls, a stream made from a handle or never closed, and a function a module took by
 * name before the tap (`import { writeFile } from`).
 * A string counts its length, not its bytes.
 *
 * It never changes a call: the real function runs first with what it was given, and the caller gets its answer or its error.
 */
import fs from 'node:fs'
import { appendDiskCost, diskWriteKind, diskWritesTotals } from './disk-writes.js'
import { registerMemoryHolder, registerSampleNote } from './memory-ledger.js'

interface Tally { bytes: number; writes: number }
/** By path since the last sample line: a temp file's writes follow its rename to the file they are for. */
const byPath = new Map<string, Tally>()
/** The most paths kept between two sample lines; the rest count as one. */
const MAX_PATHS = 5_000
const MORE = '(more paths)'
/** The helpers' totals at the last sample line. */
let noted: ReadonlyMap<string, Tally> = new Map()

function note(file: unknown, bytes: number): void {
  if (typeof file !== 'string' || !(bytes > 0)) return
  const key = byPath.has(file) || byPath.size < MAX_PATHS ? file : MORE
  const t = byPath.get(key)
  if (t) { t.bytes += bytes; t.writes += 1 } else byPath.set(key, { bytes, writes: 1 })
}

function moved(from: unknown, to: unknown): void {
  if (typeof from !== 'string' || typeof to !== 'string') return
  const t = byPath.get(from)
  if (!t) return
  byPath.delete(from)
  const at = byPath.get(to)
  if (at) { at.bytes += t.bytes; at.writes += t.writes } else byPath.set(to, t)
}

/** The size of what a write was given; what cannot be told without reading it (a stream) counts nothing. */
function sizeOf(data: unknown): number {
  if (typeof data === 'string') return data.length
  return ArrayBuffer.isView(data) || data instanceof ArrayBuffer ? data.byteLength : 0
}

type Fn = (this: unknown, ...args: unknown[]) => unknown
type Undo = () => void

/** `owner[name]` with `after` told each call's arguments and answer (a promise's: once it held). */
function tap(owner: object, name: string, after: (self: unknown, args: unknown[], answer: unknown) => void): Undo {
  const o = owner as Record<string, unknown>
  const real = o[name] as Fn | undefined
  if (typeof real !== 'function') return () => {}
  const tell = (self: unknown, args: unknown[], answer: unknown): void => { try { after(self, args, answer) } catch { /* only a count */ } }
  const tapped: Fn = function (this: unknown, ...args) {
    const answer = real.apply(this, args)
    // The caller gets the promise after ours, so one that nobody awaits still says when it fails.
    if (answer instanceof Promise) return answer.then((v) => { tell(this, args, v); return v })
    tell(this, args, answer)
    return answer
  }
  Object.defineProperties(tapped, Object.getOwnPropertyDescriptors(real))
  try { o[name] = tapped } catch { return () => {} }
  return () => { if (o[name] === tapped) o[name] = real }
}

let undo: Undo[] | null = null

/** Starts the tap (once per process). The answer takes it off again. */
export function startDiskWriteTap(): () => void {
  if (undo) return stopDiskWriteTap
  const list: Undo[] = undo = []
  const handles = new WeakMap<object, string>()
  const fds = new Map<number, string>()
  let handleClassTapped = false
  const written = (v: unknown): number => Number((v as { bytesWritten?: number } | undefined)?.bytesWritten) || 0
  const target = (f: unknown): unknown => typeof f === 'string' ? f : typeof f === 'number' ? fds.get(f) : f instanceof URL ? f.pathname : f && typeof f === 'object' ? handles.get(f) : undefined

  const tapHandleClass = (handle: object): void => {
    if (handleClassTapped) return
    handleClassTapped = true
    const proto = Object.getPrototypeOf(handle) as object
    list.push(
      tap(proto, 'write', (h, _a, v) => note(handles.get(h as object), written(v))),
      tap(proto, 'writev', (h, _a, v) => note(handles.get(h as object), written(v))),
      tap(proto, 'writeFile', (h, a) => note(handles.get(h as object), sizeOf(a[0]))),
      tap(proto, 'appendFile', (h, a) => note(handles.get(h as object), sizeOf(a[0]))),
    )
  }
  list.push(
    tap(fs.promises, 'open', (_s, a, h) => {
      if (!h || typeof h !== 'object' || typeof target(a[0]) !== 'string') return
      handles.set(h, target(a[0]) as string)
      tapHandleClass(h)
    }),
    tap(fs.promises, 'writeFile', (_s, a) => note(target(a[0]), sizeOf(a[1]))),
    // Through a handle the file stays open: the bytes alone. By its path it is opened and closed: a page at least.
    tap(fs.promises, 'appendFile', (_s, a) => note(target(a[0]), handles.has(a[0] as object) ? sizeOf(a[1]) : appendDiskCost(sizeOf(a[1])))),
    tap(fs.promises, 'rename', (_s, a) => moved(target(a[0]), target(a[1]))),
    tap(fs, 'writeFileSync', (_s, a) => note(target(a[0]), sizeOf(a[1]))),
    tap(fs, 'appendFileSync', (_s, a) => note(target(a[0]), appendDiskCost(sizeOf(a[1])))),
    tap(fs, 'renameSync', (_s, a) => moved(target(a[0]), target(a[1]))),
    // Only what is open for writing: a descriptor closed another way is then rarely one of these when its number comes again.
    tap(fs, 'openSync', (_s, a, fd) => {
      if (typeof fd !== 'number') return
      fds.delete(fd)
      const writes = typeof a[1] === 'string' ? /[wa+]/.test(a[1]) : typeof a[1] === 'number' && (a[1] & (fs.constants.O_WRONLY | fs.constants.O_RDWR)) !== 0
      if (writes && typeof target(a[0]) === 'string') fds.set(fd, target(a[0]) as string)
    }),
    tap(fs, 'close', (_s, a) => { fds.delete(a[0] as number) }),
    tap(fs, 'closeSync', (_s, a) => { fds.delete(a[0] as number) }),
    tap(fs, 'writeSync', (_s, a, n) => note(fds.get(a[0] as number), Number(n) || 0)),
    tap(fs, 'createWriteStream', (_s, a, stream) => {
      const s = stream as fs.WriteStream
      s.once('close', () => note(target(a[0]), s.bytesWritten))
    }),
  )
  noted = diskWritesTotals()
  return stopDiskWriteTap
}

/** Takes the tap off; nothing when it is not on. */
export function stopDiskWriteTap(): void {
  for (const u of undo ?? []) u()
  undo = null
  byPath.clear()
}

const MB = 1024 * 1024
/** A kind this little over what was noted for it is rounding, not a writer. */
const LEAST_BYTES = MB / 4

/** What went through fs since the last call, and the kinds that took more than the helpers noted for them, most first. */
export function diskRawNote(limit = 12): string {
  if (!undo) return ''
  const kinds = new Map<string, Tally>()
  let all = 0
  for (const [file, t] of byPath) {
    all += t.bytes
    const kind = diskWriteKind(file)
    const k = kinds.get(kind)
    if (k) { k.bytes += t.bytes; k.writes += t.writes } else kinds.set(kind, { ...t })
  }
  byPath.clear()
  const now = diskWritesTotals()
  const extra = [...kinds].map(([kind, t]) => ({
    kind, writes: t.writes, bytes: t.bytes - ((now.get(kind)?.bytes ?? 0) - (noted.get(kind)?.bytes ?? 0)),
  })).filter((r) => r.bytes >= LEAST_BYTES).sort((a, b) => b.bytes - a.bytes)
  noted = now
  const mb = (n: number): number => Math.round((n / MB) * 10) / 10
  return [`fs=${mb(all)}MB`, ...extra.slice(0, limit).map((r) => `${r.kind}=${mb(r.bytes)}MB/${r.writes}`)].join(' ')
}

registerSampleNote('diskRaw', () => diskRawNote())
registerMemoryHolder({
  name: 'disk-write-tap.paths',
  budgetBytes: 2 * MB,
  read: () => ({ entries: byPath.size, bytes: byPath.size * 300 }),
})
