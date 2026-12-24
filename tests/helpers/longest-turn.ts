/**
 * The longest turn of the loop, in its thread's CPU, while `run` runs: a 1 ms probe reads the clock
 * between turns.
 *
 * The heap is collected first: a fixture of real size leaves 150 MB or more behind, and its full
 * collection, when it fell in a part measured here, was counted as the work's (2026-12-24, on a busy
 * host: the longest turn of 60 parts, 16.4 ms of an 8 ms slice, held one; collected first, 12.4 ms).
 * What `run` allocates is still collected in it.
 */
import { threadCpuMs } from './thread-cpu.js'

export async function longestTurn<T>(run: () => Promise<T>): Promise<{ value: T; turnMs: number; turns: number }> {
  (globalThis as { Bun?: { gc(force: boolean): void } }).Bun?.gc(true)
  let last = threadCpuMs()!
  let turnMs = 0
  let turns = 0
  const tick = () => { const now = threadCpuMs()!; turnMs = Math.max(turnMs, now - last); last = now; turns++ }
  const probe = setInterval(tick, 1)
  try {
    const value = await run()
    tick()
    return { value, turnMs, turns }
  } finally {
    clearInterval(probe)
  }
}
