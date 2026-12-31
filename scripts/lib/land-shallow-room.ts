/**
 * A setup file of scripts/land-shallow.mjs. Guards run many to a process, and a process keeps every source text and
 * syntax tree they read: two of them held 5.9 and 5.5 GB after a minute and a half, and the test machine (14 GB) ended
 * with all it ran. Past its share of the room a process lets its modules go, and what they hold, before the file after:
 * four of them then held 6.6 GB at most over 300 s, and ran no fewer guards.
 */
import { afterAll, vi } from 'vitest'

const HELD_MAX = Number(process.env.WALNUT_SHALLOW_ROOM_MB ?? 1600) * 1e6

afterAll(() => {
  if (process.memoryUsage.rss() < HELD_MAX) return
  vi.resetModules()
  ;(globalThis as { Bun?: { gc(sync: boolean): void } }).Bun?.gc(true)
})
