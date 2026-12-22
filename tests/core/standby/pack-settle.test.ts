/**
 * The pack dir's settle (src/core/standby/pack-settle.ts) on a filesystem whose ctime ticks once a
 * second (HFS+, some FUSE mounts): a repack in the tick of the clock reads as unsettled until the
 * clock passes it, and the round waits for that instead of spending its listings inside one tick.
 * The clock, the dir and the waits are this test's own (virtual time that moves only on a wait).
 */
import { describe, expect, it } from 'vitest'
import { PACK_LISTS, TICK_WAIT_MS, settlePackDir, type PackDirIo } from '../../../src/core/standby/pack-settle.js'

const TICK = 1_000

/** A pack dir on a one-second-ctime filesystem; `repackAfterList` names the listings a repack renames a pack in after. */
function coarseDir(o: { start: number; repackAfterList?: number[]; clockSetBack?: boolean }) {
  let now = o.start
  const tick = () => Math.floor(now / TICK) * TICK
  let ctime = tick()
  const names = new Set(['pack-a.pack', 'pack-a.idx'])
  let lists = 0
  let slept = 0
  const io: PackDirIo = {
    clock: async () => (o.clockSetBack ? tick() - 10 * TICK : tick()),
    stat: async () => ({ i: 7, c: ctime }),
    list: async () => {
      lists++
      const got = [...names]
      if (o.repackAfterList?.includes(lists)) {
        names.add(`pack-${lists}.pack`)
        names.add(`pack-${lists}.idx`)
        ctime = tick()
      }
      return got
    },
    sleep: async (ms) => { slept += ms; now += ms },
  }
  return { io, seen: () => ({ i: 7, c: ctime }), lists: () => lists, slept: () => slept, names }
}

describe('the pack dir settle on a coarse ctime', () => {
  it('a repack in the clock\'s tick waits for the tick to pass, then one listing takes its pack', async () => {
    // The second walk listed the dir in the same tick it last changed, and a repack follows that listing.
    const dir = coarseDir({ start: 5_000, repackAfterList: [1] })
    const taken = new Set<string>()
    const lists = await settlePackDir(dir.seen(), 5_000, dir.io, async (names) => { for (const n of names) taken.add(n) })
    // Without a wait every listing falls in the one tick, and PACK_LISTS of them fail the round.
    expect(lists).toBeLessThanOrEqual(3)
    expect(lists).toBeLessThan(PACK_LISTS)
    // A tick for the second walk's own, one for the repack's: each wait ends once its tick passed.
    expect(dir.slept()).toBeGreaterThan(TICK)
    expect(dir.slept()).toBeLessThanOrEqual(2 * TICK + 500)
    expect(taken).toEqual(dir.names)
  })

  it('a dir unchanged since a tick the clock already passed settles with no wait and no listing', async () => {
    const dir = coarseDir({ start: 5_000 })
    const seen = dir.seen()
    expect(await settlePackDir(seen, seen.c + TICK, dir.io, async () => {})).toBe(0)
    expect(dir.slept()).toBe(0)
  })

  it('a clock that does not pass the dir\'s ctime fails the round after a bounded wait', async () => {
    const dir = coarseDir({ start: 5_000, clockSetBack: true })
    await expect(settlePackDir(dir.seen(), 0, dir.io, async () => {})).rejects.toThrow(/clock did not pass/)
    expect(dir.slept()).toBeGreaterThanOrEqual(TICK_WAIT_MS)
    expect(dir.slept()).toBeLessThan(TICK_WAIT_MS + 250)
  })
})
