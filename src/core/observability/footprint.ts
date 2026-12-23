/**
 * This process's physical footprint on macOS: the number Activity Monitor's Memory column shows
 * and the one memory pressure counts. RSS is not it there: the engine's allocator hands freed
 * pages back as reusable (MADV_FREE_REUSABLE), which the kernel takes whenever it needs them, and
 * RSS keeps counting them until it does. 2026-11-24 on the maintainer's Mac: RSS 4,271 MB with a
 * footprint of 1,483 MB, 2,760 MB of it reclaimable (footprint -p), so the ledger's "bursts" to
 * 4 to 5 GB with a flat JS heap were mostly pages already freed.
 *
 * Read with proc_pid_rusage (libproc) through bun:ffi: about 20 microseconds, no child process.
 * Null where it cannot be read (Linux, Node, a failed load): callers fall back to RSS.
 */

const MB = 1024 * 1024;
/** rusage_info_v0: a 16-byte uuid, then u64s; ri_phys_footprint is the 8th u64 after it. */
const RUSAGE_INFO_V0 = 0;
const V0_U64S = 12;
const FOOTPRINT_INDEX = 9;

type Reader = () => number | null;
/** The part of bun:ffi used here (its types are not part of this build). */
interface BunFfi {
  FFIType: { i32: unknown; ptr: unknown };
  ptr(view: ArrayBufferView): unknown;
  dlopen(path: string, symbols: Record<string, { args: unknown[]; returns: unknown }>): {
    symbols: { proc_pid_rusage(pid: number, flavor: number, buffer: unknown): number };
  };
}
let reader: Reader | null | undefined;

/**
 * A reader of one u64 of this process's rusage_info (libproc proc_pid_rusage, through bun:ffi):
 * `flavor` is the struct's version, `u64s` its size in 8-byte words (the uuid is two), `index`
 * the word read. Null where it cannot be read (Linux, Node, a failed load).
 */
export function rusageWordReader(flavor: number, u64s: number, index: number): Reader | null {
  if (process.platform !== 'darwin' || !(globalThis as { Bun?: unknown }).Bun) return null;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const ffi = require('bun:ffi') as BunFfi;
    const lib = ffi.dlopen('/usr/lib/libproc.dylib', {
      proc_pid_rusage: { args: [ffi.FFIType.i32, ffi.FFIType.i32, ffi.FFIType.ptr], returns: ffi.FFIType.i32 },
    });
    const buf = new BigUint64Array(u64s);
    const at = ffi.ptr(buf);
    return () => (lib.symbols.proc_pid_rusage(process.pid, flavor, at) === 0 ? Number(buf[index]) : null);
  } catch {
    return null;
  }
}

function load(): Reader | null {
  return rusageWordReader(RUSAGE_INFO_V0, V0_U64S, FOOTPRINT_INDEX);
}

/** The physical footprint in bytes, or null where it cannot be read. */
function physFootprintBytes(): number | null {
  if (reader === undefined) reader = load();
  if (!reader) return null;
  try {
    const bytes = reader();
    return bytes && bytes > 0 ? bytes : null;
  } catch {
    return null;
  }
}

/** The physical footprint in whole MB, or null where it cannot be read. */
export function physFootprintMb(): number | null {
  const bytes = physFootprintBytes();
  return bytes === null ? null : Math.round(bytes / MB);
}

/** Tests only: read with this instead (null: none). */
export function _setFootprintReaderForTesting(fn: Reader | null | undefined): void {
  reader = fn;
}

function rssOnlyBytes(): number {
  const rss = (process.memoryUsage as unknown as { rss?: () => number }).rss;
  return typeof rss === 'function' ? rss() : process.memoryUsage().rss;
}

/** This process's RSS in whole MB (Bun's process.memoryUsage.rss() reads it alone, without the heap counts). */
export function rssOnlyMb(): number {
  return Math.round(rssOnlyBytes() / MB);
}

/**
 * The reading the collection asks and the burst lines go by: the footprint where it can be read,
 * else RSS. On macOS RSS also counts pages the allocator already freed: a nudge or a burst line on
 * those collects nothing and names nothing.
 */
export function memoryReadingMb(): number {
  return physFootprintMb() ?? rssOnlyMb();
}

/** The same reading in bytes, for growth too small to show in whole MB (work-memory.ts). */
export function memoryReadingBytes(): number {
  return physFootprintBytes() ?? rssOnlyBytes();
}
