/**
 * A turn that runs without the Walnut tools gets them back while it runs (walnut-mount-recovery.ts),
 * and someone is told only when they do not come.
 *
 * 2026-12-31: two first turns ran 36 min without the tools after Claude Code gave up on the server at
 * its start (60 s on an overloaded machine); nothing tried again until the next turn.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { WalnutMountRecovery, type MountState } from '../../src/providers/walnut-mount-recovery.js'

const C = WalnutMountRecovery
const kept = { LOOK_MS: C.LOOK_MS, WAITS_MS: C.WAITS_MS, AGAIN_MS: C.AGAIN_MS, MAX_ASKS: C.MAX_ASKS }
beforeEach(() => { C.LOOK_MS = 30; C.WAITS_MS = [5, 5, 5]; C.AGAIN_MS = 5 })
afterEach(() => { Object.assign(C, kept) })

const FAILED: MountState = { status: 'failed' }
const UP: MountState = { status: 'connected', tools: 96 }

/** A process whose server is `now`, and what a restart makes of it. */
function rig(now: MountState | null, onRestart: (tries: number) => MountState | null = () => UP) {
  const log: string[] = []
  const at = { pid: 7, now, callers: false }
  const r = new WalnutMountRecovery({
    same: (pid) => pid === at.pid,
    state: async () => { log.push('ask'); return at.now },
    restart: async (_pid, tries) => { log.push(`restart ${tries}`); at.now = onRestart(tries) },
    callersRunning: () => at.callers,
    failed: (_pid, s) => { log.push(`failed ${s.status}`) },
    back: (_pid, i) => { log.push(`back ${i.tries}`) },
    refused: (_pid, s) => { log.push(`refused ${s}`) },
    gaveUp: (_pid, i) => { log.push(`told ${i.status} ${i.tries}${i.ended ? ' ended' : ''}`) },
  })
  const over = async () => { for (let i = 0; i < 400 && r.active; i++) await new Promise((res) => setTimeout(res, 5)); expect(r.active).toBe(false) }
  return { r, log, at, over, restarts: () => log.filter((l) => l.startsWith('restart')).length, told: () => log.filter((l) => l.startsWith('told')) }
}

describe('a turn without the Walnut tools', () => {
  it('a server that failed at the start is started again at once, and nobody is told', async () => {
    const x = rig(FAILED)
    x.r.begin(7, FAILED)
    await x.over()
    expect(x.log).toEqual(['failed failed', 'restart 1', 'ask', 'back 1'])
  })

  it('a server still starting at the turn\'s start that fails after it is started again too', async () => {
    const x = rig(FAILED)
    x.r.begin(7, { status: 'pending' })
    expect(x.restarts()).toBe(0)
    await x.over()
    expect(x.restarts()).toBe(1)
    expect(x.log.at(-1)).toBe('back 1')
    expect(x.told()).toEqual([])
  })

  it('a server that was only slow is left alone', async () => {
    const x = rig(UP)
    x.r.begin(7, { status: 'pending' })
    await x.over()
    expect(x.log).toEqual(['ask', 'back 0'])
  })

  it('tools that come back at the fifth try: told once after the third, and back', async () => {
    const x = rig(FAILED, (n) => (n < 5 ? FAILED : UP))
    x.r.begin(7, FAILED)
    await x.over()
    expect(x.restarts()).toBe(5)
    expect(x.told()).toEqual(['told failed 3'])
    expect(x.log.at(-1)).toBe('back 5')
  })

  it('the third try that fails is told at once, not at the next one', async () => {
    const x = rig(FAILED, () => FAILED)
    C.WAITS_MS = [5, 5, 60_000]
    x.r.begin(7, FAILED)
    for (let i = 0; i < 100 && !x.told().length; i++) await new Promise((res) => setTimeout(res, 5))
    expect(x.restarts()).toBe(3)
    expect(x.told()).toEqual(['told failed 3'])
    x.r.ended()
    expect(x.told()).toHaveLength(1)
  })

  it('a server found refused or absent after it was starting is said so, with no restart', async () => {
    const x = rig({ status: 'absent' })
    x.r.begin(7, { status: 'pending' })
    await x.over()
    expect(x.log).toEqual(['ask', 'refused absent'])
  })

  it('tools that never come: told once, and the tries end; the next turn without them begins again', async () => {
    const x = rig(FAILED, () => FAILED)
    x.r.begin(7, FAILED)
    await x.over()
    expect(x.restarts()).toBe(C.MAX_TRIES)
    expect(x.told()).toEqual(['told failed 3'])
    x.r.begin(7, FAILED)
    await x.over()
    expect(x.restarts()).toBe(2 * C.MAX_TRIES)
  })

  it('a process that ends before they came says so once; one that was only starting says nothing', async () => {
    const x = rig(FAILED, () => FAILED)
    C.WAITS_MS = [60_000]
    x.r.begin(7, FAILED)
    for (let i = 0; i < 100 && x.log.length < 3; i++) await new Promise((res) => setTimeout(res, 5))
    x.r.ended(); x.r.ended()
    expect(x.told()).toEqual(['told failed 1 ended'])
    // Stopped while its first try is out: nothing was found out yet.
    const z = rig(FAILED, () => { z.r.ended(); return FAILED })
    z.r.begin(7, FAILED)
    await z.over()
    expect(z.told()).toEqual([])
    const y = rig({ status: 'pending' })
    y.r.begin(7, { status: 'pending' })
    y.r.ended()
    expect(y.told()).toEqual([])
  })

  it('a connected server with an empty list waits for a background agent that may be calling it', async () => {
    const x = rig({ status: 'connected', tools: 0 })
    x.at.callers = true
    x.r.begin(7, { status: 'connected', tools: 0 })
    for (let i = 0; i < 100 && x.log.length < 2; i++) await new Promise((res) => setTimeout(res, 5))
    expect(x.restarts()).toBe(0)
    x.at.callers = false
    await x.over()
    expect(x.restarts()).toBe(1)
  })

  it('a CLI that does not answer, or a server always starting, ends in no restart and no alarm', async () => {
    C.MAX_ASKS = 4
    for (const now of [null, { status: 'pending' }]) {
      const x = rig(now)
      x.r.begin(7, { status: 'pending' })
      await x.over()
      expect(x.restarts() + x.told().length).toBe(0)
    }
  })

  it('a server refused or turned off on purpose, or one with its tools, is not followed', () => {
    for (const s of [{ status: 'blocked' }, { status: 'disabled' }, { status: 'absent' }, UP]) {
      const x = rig(FAILED)
      x.r.begin(7, s)
      expect(x.r.active, s.status).toBe(false)
    }
  })

  it('a turn that starts with the tools ends the wait; another process takes over the run', async () => {
    const x = rig(FAILED)
    C.LOOK_MS = 60_000
    x.r.begin(7, { status: 'pending' })
    x.r.arrived(7)
    expect(x.log).toEqual(['back 0'])
    x.r.begin(7, { status: 'pending' })
    x.at.pid = 8
    x.r.begin(8, FAILED)
    await x.over()
    expect(x.log.at(-1)).toBe('back 1')
  })
})
