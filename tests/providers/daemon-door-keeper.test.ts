/**
 * When the daemon makes the files its sessions go through again (daemon-door-keeper.ts). The real daemon
 * with its dir emptied: tests/providers/daemon-runtime-keep-twins-e2e.test.ts.
 */
import { describe, it, expect } from 'vitest'
import { MAX_SKIPPED_LOOKS, createDoorKeeper } from '../../src/providers/daemon-door-keeper.js'

const DOOR = ['/d/agent-gateway.sock', '/d/bin/walnut', '/d/daemon-linux-x64']

/** A dir that holds `have`; `repair` is what a try puts there. */
function keeper(have: Set<string>, repair: () => void, ours = () => true) {
  const tries: Array<{ missing: string[]; first: boolean }> = []
  const look = createDoorKeeper({
    door: () => DOOR,
    access: async (f) => { if (!have.has(f)) throw Object.assign(new Error('gone'), { code: 'ENOENT' }) },
    ours,
    restore: (missing, first) => { tries.push({ missing, first }); repair() },
  })
  return { look, tries }
}

describe('the door keeper', () => {
  it('does nothing while all is there, and makes what is missing again at the next look', async () => {
    const have = new Set(DOOR)
    const { look, tries } = keeper(have, () => DOOR.forEach((f) => have.add(f)))
    expect(await look()).toEqual([])
    have.delete(DOOR[2])
    expect(await look()).toEqual([DOOR[2]])
    have.clear()
    expect(await look()).toEqual(DOOR)
    expect(tries.map((t) => t.first)).toEqual([true, true])
  })

  it('a repair that keeps failing is said once and tried less and less often, and one that worked starts over', async () => {
    const have = new Set<string>()
    let disk = 'full'
    const { look, tries } = keeper(have, () => { if (disk !== 'full') DOOR.forEach((f) => have.add(f)) })
    const at: number[] = []
    for (let n = 0; n < 80; n++) if ((await look()).length > 0) at.push(n)
    expect(at).toEqual([0, 2, 6, 14, 30, 50, 70])
    expect(at[6] - at[5]).toBe(MAX_SKIPPED_LOOKS + 1)
    expect(tries.map((t) => t.first)).toEqual([true, false, false, false, false, false, false])
    disk = 'free'
    for (let n = 0; n < 20; n++) await look()
    expect(have.size).toBe(DOOR.length)
    have.clear()
    expect(await look()).toEqual(DOOR)
    expect(tries.at(-1)!.first).toBe(true)
  })

  it('writes nothing into a dir that is not its own, also when that changed during the look', async () => {
    const theirs = keeper(new Set(), () => {}, () => false)
    expect(await theirs.look()).toEqual([])
    let asked = 0
    const taken = keeper(new Set(), () => {}, () => ++asked === 1)
    expect(await taken.look()).toEqual([])
    expect([...theirs.tries, ...taken.tries]).toEqual([])
  })
})
