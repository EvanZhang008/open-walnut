/**
 * The transcript archive's session lock (src/providers/transcript-archive.ts tryLock, lockWait,
 * withBeat), now that every look at it is off the event loop (2026-12-14: a stall flight record of
 * the server's loop had openSync under tryLock < lockWait < restoreSessionNow as its top stack).
 * What the change could break: two takers that race (the exclusive create still lets one win, the
 * other waits and then gets it), a stale lock (still broken by the same rule), a lock held through
 * an error (still released), and a wait (still gives up at its deadline, leaving the holder's lock).
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { archiveInternals as A, MANIFEST_SUFFIX, restoreSession } from '../../src/providers/transcript-archive.js'

let proj: string
beforeEach(() => { proj = fs.mkdtempSync(path.join(os.tmpdir(), 'transcript-archive-lock-')) })
afterEach(() => { fs.rmSync(proj, { recursive: true, force: true }) })

const lockFile = (sid: string) => path.join(proj, `.${sid}.walnut-archive.lock`)
const tokenIn = (sid: string) => (JSON.parse(fs.readFileSync(lockFile(sid), 'utf8')) as { token?: string }).token
/** A pid no process has here (above any pid_max). */
const GONE_PID = 2 ** 22 + 12345

describe('the archive lock', () => {
  it('of two takers racing, exactly one gets it; the other waits and gets it once it is released', async () => {
    const [a, b] = await Promise.all([A.tryLock(proj, 's-race'), A.tryLock(proj, 's-race')])
    expect([a, b].filter(Boolean)).toHaveLength(1)
    const winner = (a ?? b)!
    expect(tokenIn('s-race')).toBe(winner.token)

    const order: string[] = []
    const holding = A.withBeat(winner, async () => {
      await new Promise((r) => setTimeout(r, 300))
      order.push('winner released')
    })
    const waited = A.lockWait(proj, 's-race', 10_000).then((h) => { order.push('loser took it'); return h })
    await holding
    const loser = await waited
    expect(loser).not.toBeNull()
    expect(loser!.token).not.toBe(winner.token)
    expect(order).toEqual(['winner released', 'loser took it'])
    expect(tokenIn('s-race')).toBe(loser!.token)
    await A.withBeat(loser!, async () => {})
    expect(fs.existsSync(lockFile('s-race'))).toBe(false)
  })

  it('many takers at once: one holds it at a time, and each gets it in turn', async () => {
    let inside = 0
    let most = 0
    const got = await Promise.all(Array.from({ length: 6 }, async () => {
      const h = await A.lockWait(proj, 's-many', 20_000)
      if (!h) return false
      await A.withBeat(h, async () => {
        inside++
        most = Math.max(most, inside)
        await new Promise((r) => setTimeout(r, 20))
        inside--
      })
      return true
    }))
    expect(got).toEqual([true, true, true, true, true, true])
    expect(most).toBe(1)
  })

  it('a stale lock is broken by the same rule: a gone pid at once, a live one untouched for 10 minutes, a fresh one never', async () => {
    fs.writeFileSync(lockFile('s-dead'), JSON.stringify({ pid: GONE_PID, at: Date.now(), token: 'dead' }))
    const h = await A.tryLock(proj, 's-dead')
    expect(h).not.toBeNull()
    expect(tokenIn('s-dead')).toBe(h!.token)

    fs.writeFileSync(lockFile('s-aged'), JSON.stringify({ pid: process.pid, at: Date.now(), token: 'aged' }))
    const past = new Date(Date.now() - 11 * 60_000)
    fs.utimesSync(lockFile('s-aged'), past, past)
    expect(await A.tryLock(proj, 's-aged')).not.toBeNull()

    fs.writeFileSync(lockFile('s-live'), JSON.stringify({ pid: process.pid, at: Date.now(), token: 'live' }))
    expect(await A.tryLock(proj, 's-live')).toBeNull()
    expect(tokenIn('s-live')).toBe('live')

    // One still being written (no pid in it yet) gets a few seconds before it counts as torn.
    fs.writeFileSync(lockFile('s-young'), '')
    expect(await A.tryLock(proj, 's-young')).toBeNull()
    expect(fs.readFileSync(lockFile('s-young'), 'utf8')).toBe('')
  })

  it('two takers that both find a stale lock: one breaks it and takes it, the other never breaks the fresh one', async () => {
    for (let round = 0; round < 5; round++) {
      fs.writeFileSync(lockFile('s-both'), JSON.stringify({ pid: GONE_PID, at: Date.now(), token: 'dead' }))
      const [a, b] = await Promise.all([A.tryLock(proj, 's-both'), A.tryLock(proj, 's-both')])
      expect([a, b].filter(Boolean)).toHaveLength(1)
      expect(tokenIn('s-both')).toBe((a ?? b)!.token)
      fs.unlinkSync(lockFile('s-both'))
    }
  })

  it('a restore breaks a stale lock and brings the session back', async () => {
    fs.writeFileSync(path.join(proj, 's-stale.jsonl'), '{"a":1}\n')
    fs.writeFileSync(path.join(proj, 's-stale' + MANIFEST_SUFFIX), JSON.stringify({ version: 1, sessionId: 's-stale', archivedAt: new Date().toISOString(), files: [] }))
    fs.writeFileSync(lockFile('s-stale'), JSON.stringify({ pid: GONE_PID, at: Date.now(), token: 'dead' }))
    expect(await restoreSession(proj, 's-stale')).toBe(true)
    expect(fs.existsSync(lockFile('s-stale'))).toBe(false)
    expect(fs.existsSync(path.join(proj, 's-stale' + MANIFEST_SUFFIX))).toBe(false)
  })

  it('is released when the work under it throws, and the error comes through', async () => {
    const h = (await A.tryLock(proj, 's-err'))!
    await expect(A.withBeat(h, async () => { throw new Error('boom') })).rejects.toThrow('boom')
    expect(fs.existsSync(lockFile('s-err'))).toBe(false)

    // The same through a restore that fails: a manifest that cannot be read.
    fs.writeFileSync(path.join(proj, 's-bad' + MANIFEST_SUFFIX), '{not json')
    await expect(restoreSession(proj, 's-bad')).rejects.toThrow('archive manifest of s-bad cannot be read')
    expect(fs.existsSync(lockFile('s-bad'))).toBe(false)
  })

  it('a holder removes only its own lock', async () => {
    const h = (await A.tryLock(proj, 's-own'))!
    await A.withBeat(h, async () => {
      // Someone broke it and took it meanwhile.
      fs.writeFileSync(lockFile('s-own'), JSON.stringify({ pid: process.pid, at: Date.now(), token: 'other' }))
    })
    expect(tokenIn('s-own')).toBe('other')
  })

  it('a wait gives up at its deadline and leaves the live holder\'s lock', async () => {
    fs.writeFileSync(lockFile('s-wait'), JSON.stringify({ pid: process.pid, at: Date.now(), token: 'holder' }))
    const t0 = Date.now()
    expect(await A.lockWait(proj, 's-wait', 400)).toBeNull()
    expect(Date.now() - t0).toBeGreaterThanOrEqual(400) // wall-clock-ok: the wait's own deadline is what is checked
    expect(tokenIn('s-wait')).toBe('holder')
  })
})
