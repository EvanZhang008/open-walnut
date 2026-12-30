/**
 * One busy daemon reached under two host names updates within a bound (box-one, a host
 * network link, and box-two, an SSH link to the same machine and daemon). A machine that always runs ACP
 * workers has a daemon that refuses every plain swap ("service.handover: active ACP workers or relay
 * requests must finish first"). box-two tries every two minutes and is refused; if its claim stayed for
 * the settle window after each refusal and box-two took it again at its next try, box-one would read
 * "box-two reaches the same daemon and is updating it, or just did" at every try and never go, even
 * once its own update was overdue (daemon-update-behind.ts), when it may go over the work.
 *
 * What's real: the update claim (daemon-update-claim.ts) and the overdue clock (daemon-update-behind.ts,
 * kept in a temp file). What's faked: the daemon, which refuses every swap that is not forced, and the
 * two update paths, reduced to their order of steps: the overdue verdict, the peer check, the claim, the
 * swap, the release. box-two is the worst case: its forced tries are spent, so it never forces.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { claimDaemonUpdate, daemonUpdateHeldBy, resetDaemonUpdateClaims, UPDATE_CLAIM_MAX_MS, UPDATE_CLAIM_TURN_MS } from '../../src/providers/daemon-update-claim.js'
import { DAEMON_UPDATE_BEHIND_MAX_MS, daemonUpdateOverdue } from '../../src/providers/daemon-update-behind.js'
import { acpUpgradeHoldFlushedForTest, setAcpUpgradeHoldFileForTest } from '../../src/providers/acp-upgrade-hold.js'
import type { NothingChanged } from '../../src/providers/daemon-update-claim.js'

const NAMES = async () => ['box-one', 'box-two']

describe('a busy daemon with two host names', () => {
  let dir = ''
  let holds = ''
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'two-names-'))
    holds = path.join(dir, 'holds.json')
    setAcpUpgradeHoldFileForTest(holds)
    vi.useFakeTimers()
  })
  afterEach(async () => {
    vi.useRealTimers()
    await acpUpgradeHoldFlushedForTest()
    resetDaemonUpdateClaims()
    setAcpUpgradeHoldFileForTest(null)
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('one path always refused and never forcing: the other goes over the work once overdue, within the bound', async () => {
    const start = new Date(2026, 0, 5, 1, 0).getTime()
    let running = 'build-old'
    const daemon = { swap: (forced: boolean) => { if (forced) running = 'build-new'; return forced } }
    const log: string[] = []
    /** One try of one name, in the order both paths take: verdict, peer check, claim, swap, release. */
    const attempt = async (name: string, now: number, canForce: boolean): Promise<void> => {
      vi.setSystemTime(now)
      const behind = daemonUpdateOverdue(name, running, running !== 'build-new', now)
      if (running === 'build-new') return
      const ask = { overdue: behind.overdue }
      if (await daemonUpdateHeldBy(name, NAMES, now, ask)) { log.push(`${name} defers`); return }
      const claim = await claimDaemonUpdate(name, NAMES, now, ask)
      if ('heldBy' in claim) { log.push(`${name} defers`); return }
      const ok = daemon.swap(canForce && behind.overdue)
      claim.release(ok ? true : 'held')
      log.push(`${name} ${ok ? 'updated' : 'refused'}`)
    }
    let updatedAt: number | null = null
    for (let minute = 0; minute < 8 * 60 && updatedAt === null; minute++) {
      const now = start + minute * 60_000
      // box-two (SSH) asks every two minutes and is always refused; box-one (host network) every minute.
      if (minute % 2 === 0) await attempt('box-two', now, false)
      await attempt('box-one', now + 20_000, true)
      if (running === 'build-new') updatedAt = now + 20_000
    }
    expect(updatedAt, log.slice(-6).join('\n')).not.toBeNull()
    // Overdue at the bound, then at most one turn and one try under way.
    expect(updatedAt! - start).toBeLessThanOrEqual(DAEMON_UPDATE_BEHIND_MAX_MS + UPDATE_CLAIM_TURN_MS + UPDATE_CLAIM_MAX_MS) // wall-clock-ok: vi.useFakeTimers: the loop moves the system time a minute at a time
    // Both names tried while it was not overdue: turns, not one name holding the other for hours.
    expect(log, [...new Set(log)].join(',')).toContain('box-one refused')
  })

  /** A leader restart (a deploy): the claims in memory are gone, the hold clocks are read back from disk. */
  const restart = async () => {
    await acpUpgradeHoldFlushedForTest()
    resetDaemonUpdateClaims({ restart: true })
    setAcpUpgradeHoldFileForTest(holds)
  }

  /** One try of one name, as both paths take it; `end` is how its own try ends when it gets the claim. */
  const tryOnce = async (name: string, now: number, end: () => true | NothingChanged, log: string[]): Promise<boolean> => {
    vi.setSystemTime(now)
    if (await daemonUpdateHeldBy(name, NAMES, now)) { log.push(`${name} defers`); return false }
    const claim = await claimDaemonUpdate(name, NAMES, now)
    if ('heldBy' in claim) { log.push(`${name} defers`); return false }
    const how = end()
    claim.release(how)
    log.push(`${name} ${how === true ? 'updated' : how}`)
    return how === true
  }

  it.each([
    ['no restart', 0],
    ['a leader restart before every try of box-two', 1],
  ])("box-two's every try fails on its own link (SSH login refused): box-one goes at its next try (%s)", async (_what, restartEvery) => {
    // box-two's uploads wait on an SSH login that is refused (auth) at every try.
    // If each try kept the claim 'held', box-one would read "its update there was just refused" every minute.
    const start = new Date(2026, 0, 5, 12, 0).getTime()
    const log: string[] = []
    let updatedAt: number | null = null
    for (let minute = 0; minute < 30 && updatedAt === null; minute++) {
      const now = start + minute * 60_000
      if (minute % 2 === 0) {
        if (restartEvery) await restart()
        await tryOnce('box-two', now, () => 'own-path', log)
      }
      if (await tryOnce('box-one', now + 20_000, () => true, log)) updatedAt = now + 20_000
    }
    expect(updatedAt, log.join('\n')).toBe(start + 20_000)
    expect(log).not.toContain('box-one defers')
  })

  it('box-two refused by the host at every try, the leader restarting every few minutes: box-one still takes its turn within UPDATE_CLAIM_TURN_MS', async () => {
    // The turn count must outlive a restart: in memory only, a deploy every few minutes would reset it and only
    // the 3 h overdue clock would bound box-one's wait. The worst order: each restart right before box-two's try.
    const start = new Date(2026, 0, 5, 12, 0).getTime()
    const log: string[] = []
    let updatedAt: number | null = null
    for (let minute = 0; minute < 3 * 60 && updatedAt === null; minute++) {
      const now = start + minute * 60_000
      if (minute % 2 === 0) {
        if (minute % 6 === 0) await restart()
        await tryOnce('box-two', now, () => 'held', log)
      }
      if (await tryOnce('box-one', now + 20_000, () => true, log)) updatedAt = now + 20_000
    }
    expect(updatedAt, log.slice(-6).join('\n')).not.toBeNull()
    expect(updatedAt! - start).toBeLessThanOrEqual(UPDATE_CLAIM_TURN_MS + 2 * 60_000) // wall-clock-ok: vi.useFakeTimers: the loop moves the system time a minute at a time
    // It did defer first: a host refusal still holds the other name within its turn.
    expect(log[1]).toBe('box-one defers')
  })
})
