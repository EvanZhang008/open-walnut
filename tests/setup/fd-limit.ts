/**
 * The open-file limit of a test run's processes: at most SPAWN_FD_LIMIT, soft and hard.
 *
 * Bun raises its soft open-file limit to the hard one as it starts, and on Linux every child it
 * spawns pays for that limit, about 0.6 us per descriptor the child could hold. At a hard limit of
 * 65,536 (a dev container, a CI runner) one spawnSync of /bin/true took 33 to 48 ms where node took
 * 2.7 ms; at 8,192 it took 7 ms and at 4,096 4 ms (2026-12-11, a 48-core dev host at load 60 to 80).
 * The hook tests, which run a real hook script through every shell hundreds of times, spent most of
 * their 80 to 125 s starting processes, and a file held in spawnSync that long fails as vitest's
 * "Timeout calling onTaskUpdate" with every test green.
 *
 * The vitest main process lowers its own limit once, as its config loads and before it starts a
 * worker, so the workers and every process a test starts inherit it. Linux only, through prlimit(1)
 * on this process; elsewhere, with the hard limit at most this already, or without prlimit, nothing
 * changes. 4,096 is four times the 1,024 a Linux login shell often starts with.
 * WALNUT_TEST_FD_LIMIT=<n> picks another limit; 0 leaves the limit as it is.
 */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'

export const SPAWN_FD_LIMIT = 4096

/** The hard open-file limit a /proc/<pid>/limits text names; undefined for none or "unlimited". */
export function hardFdLimit(limits: string): number | undefined {
  const line = limits.split('\n').find((l) => l.startsWith('Max open files'))
  const n = Number(line?.trim().split(/\s+/)[4])
  return Number.isInteger(n) && n > 0 ? n : undefined
}

/** The limit a run asks for: WALNUT_TEST_FD_LIMIT when it is a whole number (0: none), else SPAWN_FD_LIMIT. */
export function wantedFdLimit(env: Record<string, string | undefined> = process.env): number {
  const v = env.WALNUT_TEST_FD_LIMIT
  const n = v === undefined || v === '' ? NaN : Number(v)
  return Number.isInteger(n) && n >= 0 ? n : SPAWN_FD_LIMIT
}

/** Lowers this process's open-file limit (soft and hard) to the wanted one; true when it did. */
export function capFdLimit(): boolean {
  const want = wantedFdLimit()
  if (process.platform !== 'linux' || want === 0) return false
  let limits: string
  try { limits = fs.readFileSync('/proc/self/limits', 'utf8') } catch { return false }
  const hard = hardFdLimit(limits)
  if (hard !== undefined && hard <= want) return false
  const r = spawnSync('prlimit', ['--pid', String(process.pid), `--nofile=${want}:${want}`], { stdio: 'ignore', timeout: 10_000 })
  return r.status === 0
}
