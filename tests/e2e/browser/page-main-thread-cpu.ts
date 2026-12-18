/**
 * The page's main-thread CPU, read from the kernel, in either engine.
 *
 * WebKit has no CDP and no long-task or long-animation-frame observer, and a chain of tasks in
 * the page is no measure there (Linux WebKit spaces them out: a blank page read 54% "busy"). What
 * runs a page's style, layout, compositing and script is one thread of its web process: the
 * process's own first thread (tid = pid) in WebKit's web process (WPEWebProcess on Linux) and in Chromium's renderer.
 * Its user plus system time, from /proc/<pid>/task/<pid>/stat, is the main thread's CPU, measured
 * the same way in both engines (the Mac's `sample` of the app's WebContent process reads the same
 * thread). Linux only: Playwright runs on the Linux dev hosts and CI, never on the Mac.
 */
import { readdirSync, readFileSync } from 'node:fs'
import type { Page } from '@playwright/test'

/** Kernel clock ticks per second (USER_HZ): 100 on every Linux the tests run on. */
const TICKS_PER_S = 100

const WEB_PROCESS = /^(WPEWebProcess|WebKitWebProces|chrome|headless_shell)/

/** The fields after `comm` in a /proc stat line (comm may hold spaces and parentheses). */
function statFields(line: string): { comm: string; rest: string[] } {
  const open = line.indexOf('(')
  const close = line.lastIndexOf(')')
  return { comm: line.slice(open + 1, close), rest: line.slice(close + 2).split(' ') }
}

function read(file: string): string | null {
  try { return readFileSync(file, 'utf8') } catch { return null }
}

/** Main-thread CPU ticks so far of one process: utime plus stime of its first thread. */
function mainTicks(pid: number): number | null {
  const line = read(`/proc/${pid}/task/${pid}/stat`)
  if (!line) return null
  // utime and stime are fields 14 and 15 of the line, 12 and 13 after comm.
  const { rest } = statFields(line)
  return Number(rest[11]) + Number(rest[12])
}

/** Main-thread CPU ticks so far of every web process under this test process. */
export function webProcessMainTicks(root = process.pid): Map<number, number> {
  const parent = new Map<number, number>()
  const comm = new Map<number, string>()
  for (const name of readdirSync('/proc')) {
    if (!/^\d+$/.test(name)) continue
    const line = read(`/proc/${name}/stat`)
    if (!line) continue
    const f = statFields(line)
    parent.set(Number(name), Number(f.rest[1]))
    comm.set(Number(name), f.comm)
  }
  const under = (pid: number): boolean => {
    for (let p = pid, hops = 0; p > 1 && hops < 64; p = parent.get(p) ?? 0, hops++) if (p === root) return true
    return false
  }
  const out = new Map<number, number>()
  for (const [pid, name] of comm) {
    if (!WEB_PROCESS.test(name) || !under(pid)) continue
    // Chromium: only renderers draw a page (its browser, GPU and utility processes do not).
    if (!/^(WPE|WebKit)/.test(name) && !(read(`/proc/${pid}/cmdline`) ?? '').includes('--type=renderer')) continue
    const ticks = mainTicks(pid)
    if (ticks !== null) out.set(pid, ticks)
  }
  return out
}

/**
 * Which web process draws `page`: the one whose main thread works while the page spins for a second
 * (a second, not less: on a host at load 120 a 300 ms spin got under 100 ms of CPU, 2026-12-11).
 */
export async function pagePid(page: Page): Promise<number> {
  const before = webProcessMainTicks()
  await page.evaluate(() => { const end = performance.now() + 1_000; while (performance.now() < end) { /* spin */ } })
  const after = webProcessMainTicks()
  let best: [number, number] = [0, -1]
  for (const [pid, ticks] of after) {
    const grew = ticks - (before.get(pid) ?? ticks)
    if (grew > best[1]) best = [pid, grew]
  }
  if (!best[0] || best[1] < 10) throw new Error('no web process of this test worked while its page spun: is this Linux?')
  return best[0]
}

/** That process's main-thread CPU so far, in ms (10 ms steps): a clock for cpu-reference.ts. */
export function mainThreadClock(pid: number): () => Promise<number> {
  return async () => {
    // One file a read: a scan of all of /proc between two reads is noise on a loaded host.
    const ticks = mainTicks(pid)
    if (ticks === null) throw new Error(`web process ${pid} is gone`)
    return ticks * 1000 / TICKS_PER_S
  }
}

/** One window of a main thread: how long it was, and the thread's CPU in it (10 ms steps). */
export interface CpuWindow {
  ms: number
  cpuMs: number
}

/** `pid`'s main thread over `ms` of `wait`. */
export async function mainThreadWindow(pid: number, ms: number, wait: (ms: number) => Promise<void>): Promise<CpuWindow> {
  const clock = mainThreadClock(pid)
  const before = await clock()
  const t0 = Date.now()
  await wait(ms)
  const cpuMs = await clock() - before
  return { ms: Date.now() - t0, cpuMs }
}

/** The share of one core a window's main thread used, to three places (0.25 = a quarter). */
export const coreShare = (w: CpuWindow): number => Math.round(w.cpuMs / w.ms * 1000) / 1000
