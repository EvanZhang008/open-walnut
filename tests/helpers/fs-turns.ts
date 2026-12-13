/**
 * Run a lookup with every async fs call it makes held until the whole batch waiting at that
 * moment is released: one release is one loop turn, so `turns` is how many times the lookup
 * waited on the loop for the file system, independent of the machine's speed. Sync fs calls,
 * which hold the loop instead, are counted in `syncCalls`. Used by the class guard of the
 * lookups that look in every project folder (tests/providers/project-folder-lookups-bounded.test.ts).
 *
 * Spies on the default objects of node:fs and node:fs/promises (the same object as fs.promises),
 * which every module that imports them by default sees. A module that imports a function by
 * name would not be seen: the guard's self-check (turns > 0) fails then.
 */
import fs from 'node:fs'
import { vi } from 'vitest'

const ASYNC = ['readdir', 'stat', 'lstat', 'access', 'opendir', 'readFile', 'open', 'realpath'] as const
const SYNC = ['readdirSync', 'statSync', 'lstatSync', 'existsSync', 'accessSync', 'opendirSync', 'readFileSync'] as const

export interface Turns<T> {
  value: T
  turns: number
  /** Async calls by name. */
  calls: Record<string, number>
  /** The most async calls waiting at once. */
  widest: number
  syncCalls: number
}

export async function inTurns<T>(fn: () => Promise<T>): Promise<Turns<T>> {
  let waiting: Array<{ result: Promise<unknown>; release: () => void }> = []
  const calls: Record<string, number> = {}
  let syncCalls = 0
  const spies: Array<{ mockRestore(): void }> = []
  for (const name of ASYNC) {
    const real = (fs.promises[name] as (...a: unknown[]) => Promise<unknown>).bind(fs.promises)
    spies.push(vi.spyOn(fs.promises, name).mockImplementation(((...a: unknown[]) => {
      calls[name] = (calls[name] ?? 0) + 1
      const result = real(...a)
      result.catch(() => { /* handed to the caller on release */ })
      return new Promise((resolve, reject) => { waiting.push({ result, release: () => { result.then(resolve, reject) } }) })
    }) as never))
  }
  for (const name of SYNC) {
    const real = (fs[name] as (...a: unknown[]) => unknown).bind(fs)
    spies.push(vi.spyOn(fs, name).mockImplementation(((...a: unknown[]) => { syncCalls++; return real(...a) }) as never))
  }
  let done = false
  const run = fn().finally(() => { done = true })
  run.catch(() => { /* awaited below */ })
  let turns = 0
  let widest = 0
  try {
    while (!done) {
      await new Promise((r) => setImmediate(r))
      if (waiting.length === 0) continue
      const batch = waiting
      waiting = []
      widest = Math.max(widest, batch.length)
      await Promise.allSettled(batch.map((b) => b.result))
      turns++
      for (const b of batch) b.release()
    }
  } finally {
    // Each call spies afresh on the real functions (a spy of a spy would hold its own reads).
    for (const spy of spies) spy.mockRestore()
  }
  return { value: await run, turns, calls, widest, syncCalls }
}
