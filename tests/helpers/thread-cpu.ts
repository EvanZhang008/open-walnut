/**
 * This thread's CPU time in ms, to the microsecond, or undefined where there is no such clock.
 *
 * process.threadCpuUsage is not that clock on Linux: it reads the kernel's tick-sampled account,
 * which moves in steps of 10 ms while the thread runs (2026-12-03, clouddev, bun 1.4.4: 28 changes
 * in 200 ms of busy loop, median step 9.998 ms), so a 3 ms piece of work reads 0 or 10.
 * /proc/thread-self/schedstat moves in the same steps. clock_gettime(CLOCK_THREAD_CPUTIME_ID) asks
 * the scheduler for the running total and reads to the nanosecond (50.05 ms for a 50 ms busy loop,
 * 0.7 us a read): under bun it is called through bun:ffi. On macOS, and where bun:ffi is missing,
 * process.threadCpuUsage is used (macOS reads the thread's own precise count).
 */
const CLOCK_THREAD_CPUTIME_ID = 3

type ClockGettime = (clock: number, ts: unknown) => number

function preciseLinuxClock(): (() => number) | null {
  if (process.platform !== 'linux' || !(globalThis as { Bun?: unknown }).Bun) return null
  try {
    // bun:ffi only exists under bun; `require` keeps this module loadable where it does not.
    const ffi = require('bun:ffi') as {
      dlopen: (lib: string, syms: Record<string, { args: unknown[]; returns: unknown }>) => { symbols: { clock_gettime: ClockGettime } }
      FFIType: { i32: unknown; ptr: unknown }
      ptr: (view: ArrayBufferView) => unknown
    }
    const libc = ffi.dlopen('libc.so.6', { clock_gettime: { args: [ffi.FFIType.i32, ffi.FFIType.ptr], returns: ffi.FFIType.i32 } })
    const ts = new BigInt64Array(2)
    const at = ffi.ptr(ts)
    const read = () => {
      if (libc.symbols.clock_gettime(CLOCK_THREAD_CPUTIME_ID, at) !== 0) return NaN
      return Number(ts[0]) * 1e3 + Number(ts[1]) / 1e6
    }
    return Number.isFinite(read()) ? read : null
  } catch {
    return null
  }
}

const precise = preciseLinuxClock()

export function threadCpuMs(): number | undefined {
  if (precise) return precise()
  const threadCpu = (process as unknown as { threadCpuUsage?: () => NodeJS.CpuUsage }).threadCpuUsage
  if (typeof threadCpu !== 'function') return undefined
  const u = threadCpu.call(process)
  return (u.user + u.system) / 1000
}

/** Whether threadCpuMs reads to the microsecond here (bun:ffi on Linux, or macOS). */
export const threadCpuIsPrecise = precise !== null || process.platform === 'darwin'
