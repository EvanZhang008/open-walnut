/**
 * A macOS process's start time with no child process. The daemon's identity check for a pid is its
 * start time, and `ps -p <pid> -o lstart=` was the only reader: a posix_spawn on the loop thread, which
 * under memory pressure (swap near full, a 1.5 to 3.5 GB parent) took 2 to 4 s and froze the server's
 * event loop while the daemon runs inside it (2026-12-01: two stalls, 96% spawnSync, from
 * stopSessionProcess < sameProcess < defaultReadStartTime).
 *
 * proc_pidinfo(pid, PROC_PIDTBSDINFO) from libproc returns the same kernel timestamp ps prints
 * (pbi_start_tvsec). It is formatted here the way ps prints it under LANG=C, in this process's own
 * time zone: "Thu May  6 18:59:15 2026" (strftime %c: day name, month name, day of month padded to
 * two with a space, HH:MM:SS, year). Registry entries recorded by older daemons hold exactly that
 * text and compare against it, so the format never changes.
 *
 * Read through bun:ffi like socket-peer-pid.ts (loaded synchronously, never throws). Where it cannot
 * be loaded (Linux, Node, a refusal) every function here answers `undefined`, and the caller asks ps
 * as before. Self-contained: it ships in the daemon bundle.
 */

/** The answer: the start time; null, the pid is gone; undefined, ask ps (this reader cannot say). */
export type LibprocStart = string | null | undefined

type RawRead = (pid: number) => { pid: number; sec: number } | null

/** The part of bun:ffi used here (the repository's TypeScript has no bun types). */
interface Ffi {
  dlopen(lib: string, defs: Record<string, { args: unknown[]; returns: unknown }>): { symbols: Record<string, (...a: unknown[]) => unknown> }
  FFIType: { i32: unknown; u64: unknown; ptr: unknown }
  ptr(view: ArrayBufferView): unknown
}
declare const require: (id: string) => unknown

/** PROC_PIDTBSDINFO in <sys/proc_info.h>, and sizeof(struct proc_bsdinfo). */
const PROC_PIDTBSDINFO = 3
const BSDINFO_SIZE = 136
/** Offsets in struct proc_bsdinfo: pbi_pid (uint32), pbi_start_tvsec (uint64). */
const PBI_PID = 12
const PBI_START_TVSEC = 120

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const two = (n: number): string => (n < 10 ? '0' : '') + n

/** Epoch seconds as `ps -o lstart=` prints them under LANG=C, in this process's time zone. Pure. */
export function formatLstart(epochSeconds: number): string {
  const d = new Date(epochSeconds * 1000)
  const day = d.getDate()
  return `${DAYS[d.getDay()]} ${MONTHS[d.getMonth()]} ${day < 10 ? ' ' : ''}${day} `
    + `${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())} ${d.getFullYear()}`
}

let raw: RawRead | null | undefined

function load(): RawRead | null {
  if (process.platform !== 'darwin' || typeof (globalThis as { Bun?: unknown }).Bun === 'undefined') return null
  let ffi: Ffi
  try { ffi = require('bun:ffi') as Ffi } catch { return null }
  for (const lib of ['/usr/lib/libproc.dylib', 'libSystem.B.dylib', '/usr/lib/libSystem.B.dylib']) {
    try {
      const { symbols } = ffi.dlopen(lib, {
        proc_pidinfo: { args: [ffi.FFIType.i32, ffi.FFIType.i32, ffi.FFIType.u64, ffi.FFIType.ptr, ffi.FFIType.i32], returns: ffi.FFIType.i32 },
      })
      const buf = new Uint8Array(BSDINFO_SIZE)
      const view = new DataView(buf.buffer)
      const at = ffi.ptr(buf)
      const read: RawRead = (pid) => {
        const n = symbols.proc_pidinfo!(pid, PROC_PIDTBSDINFO, 0, at, BSDINFO_SIZE) as number
        if (n !== BSDINFO_SIZE) return null
        return { pid: view.getUint32(PBI_PID, true), sec: Number(view.getBigUint64(PBI_START_TVSEC, true)) }
      }
      // It counts only once it reads this process back with a start time in the past.
      const self = read(process.pid)
      if (!self || self.pid !== process.pid || !(self.sec > 0) || self.sec > Date.now() / 1000 + 1) continue
      return read
    } catch { /* the next name */ }
  }
  return null
}

/** Whether this process can read a start time without a child process. */
export function libprocStartReady(): boolean {
  if (raw === undefined) raw = load()
  return !!raw
}

/** Whether `pid` is gone (kill 0: ESRCH). Alive-but-unreadable (EPERM) is not gone. */
function gone(pid: number): boolean {
  try { process.kill(pid, 0); return false } catch (err) { return (err as NodeJS.ErrnoException).code === 'ESRCH' }
}

/**
 * Whether this process's own formatting prints what ps would. ps runs under LANG=C, but LC_ALL and
 * LC_TIME outrank LANG and macOS ps formats with %c in that locale: an entry an older daemon
 * recorded under LC_TIME=de_DE reads "Do  6 Mai ...", so that case asks ps. And a TZ that is a
 * POSIX rule ("JST-9", "EST5EDT,M3.2.0,M11.1.0", "<+03>-3") is read by libc and by Bun's ICU
 * differently: only an unset TZ or a zone name (letters, "/", "_", "-", "+" after a name) is
 * trusted here.
 */
export function formatsLikePs(env: NodeJS.ProcessEnv): boolean {
  const loc = env.LC_ALL || env.LC_TIME
  if (loc && !/^(?:C|POSIX|en_US)(?:[.@].*)?$/.test(loc)) return false
  const tz = (env.TZ ?? '').replace(/^:/, '')
  return tz === '' || /^[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+)*$/.test(tz)
}

/**
 * The start time of `pid` as ps prints it. `env` is the environment ps would have run in: a time
 * zone other than this process's own would print another text, so that case answers undefined.
 */
export function libprocStartTime(pid: number, env?: NodeJS.ProcessEnv): LibprocStart {
  if (!Number.isSafeInteger(pid) || pid <= 0 || !libprocStartReady() || !raw) return undefined
  if (env && env.TZ !== process.env.TZ) return undefined
  if (!formatsLikePs(env ?? process.env)) return undefined
  try {
    const got = raw(pid)
    if (got) return got.pid === pid && got.sec > 0 ? formatLstart(got.sec) : undefined
    // 0 bytes: no such pid (ESRCH) or a process this one may not inspect (EPERM, never seen for BSD info).
    return gone(pid) ? null : undefined
  } catch {
    return undefined
  }
}

/** The start of `pid` in epoch seconds, with no time zone in it; null, gone; undefined, this reader cannot say. */
export function libprocStartEpochSec(pid: number): number | null | undefined {
  if (!Number.isSafeInteger(pid) || pid <= 0 || !libprocStartReady() || !raw) return undefined
  try {
    const got = raw(pid)
    if (got) return got.pid === pid && got.sec > 0 ? got.sec : undefined
    return gone(pid) ? null : undefined
  } catch {
    return undefined
  }
}

/** Tests only: read with this instead (null: none; undefined: load again). */
export function _setLibprocRawForTesting(fn: RawRead | null | undefined): void {
  raw = fn
}
