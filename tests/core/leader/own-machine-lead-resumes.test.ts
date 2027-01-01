/**
 * A companion that led its own machine and restarted while the primary is still away
 * (src/core/leader/backup-leader.ts resume): it leads that machine again at once, at the epoch it held,
 * and only by the word of the machine's own book, the REAL one (providers/leader-core.ts), read back from
 * its files as after a restart of the process manager too.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { createLeaderBook } from '../../../src/providers/leader-core.js'
import { createBackupLeader } from '../../../src/core/leader/backup-leader.js'

const HOME = '/fixture/walnut-home'
const WALNUT = 'wprimary0001'
const T = 60_000
const OWN = 'cloudbox'

let dir = ''
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lead-resumes-')) })
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }) })

function world() {
  const w = { now: 5_000_000, own: true, linked: true, primaryOpen: false, sent: [] as Array<{ cmd: string; params: Record<string, unknown> }>, onAsked: () => {} }
  const openBook = () => createLeaderBook({
    fs, path, dir: path.join(dir, 'book'), now: () => w.now, keyOf: (h) => createHash('sha1').update(h).digest('hex').slice(0, 12),
    log: () => {}, takeoverMs: T, bootAt: w.now,
  })
  let book = openBook()
  book.configure({ home: HOME, walnutId: WALNUT, backup: true })
  const boot = () => createBackupLeader({
    now: () => w.now, takeoverMs: T, stateFile: path.join(dir, 'companion.json'),
    hosts: () => (w.linked ? [OWN, 'devbox'] : []), ownServerOf: async (h) => w.own && h === OWN,
    request: async (host, cmd, params) => {
      if (host !== OWN) return { ok: true, walnuts: [] }
      w.sent.push({ cmd, params })
      w.onAsked()
      if (cmd === 'leader.witness') return { ok: true, walnuts: book.witness(() => w.primaryOpen) }
      const r = book.backupClaim(params.walnutId, params.epoch, { ownServer: params.ownServer === true })
      return r.ok ? { ok: true, epoch: r.record.epoch } : { ok: false, error: r.message, errorKind: r.code }
    },
  })
  return {
    w, boot, book: () => book,
    /** The machine restarts: its process manager reads its book from the files again. */
    rebootMachine: () => { book = openBook() },
    async run(leader: ReturnType<typeof boot>, ms: number) { for (let t = 0; t < ms; t += 5_000) { w.now += 5_000; await leader.tick() } },
  }
}

async function led() {
  const c = world()
  const first = c.boot()
  first.noteHeartbeat({ walnutId: WALNUT })
  await c.run(first, T + 10_000)
  const lead = first.leadFor(OWN)
  expect(lead).not.toBeNull()
  c.w.sent.length = 0
  return { ...c, epoch: lead!.epoch }
}

describe('a companion that restarted while it led its own machine', () => {
  it('leads it again in its first round, at the same epoch, with no claim', async () => {
    const c = await led()
    c.rebootMachine()
    c.w.now += 30_000
    const next = c.boot()
    expect(await next.mayResume()).toBe(true)
    await next.tick()
    expect(next.leadFor(OWN)).toEqual({ walnutId: WALNUT, epoch: c.epoch })
    expect(c.book().fence(WALNUT, c.epoch).ok).toBe(true)
    expect(c.w.sent.filter((s) => s.cmd === 'leader.claim')).toEqual([])
    // The primary comes back later: it is given back as any lead is.
    c.book().primaryClaim(HOME)
    await next.tick()
    expect([next.leadFor(OWN), await next.mayResume()]).toEqual([null, false])
  })

  it('waits for the machine\'s link, and takes the lead with it', async () => {
    const c = await led()
    c.w.linked = false
    const next = c.boot()
    await next.tick()
    expect([next.leadFor(OWN), await next.mayResume()]).toEqual([null, true])
    c.w.linked = true
    await next.tick()
    expect(next.leadFor(OWN)?.epoch).toBe(c.epoch)
  })

  it('never when the primary was there meanwhile, is there now, or the switch went off', async () => {
    for (const change of [
      (c: Awaited<ReturnType<typeof led>>) => { c.book().primaryClaim(HOME) },
      (c: Awaited<ReturnType<typeof led>>) => { c.w.primaryOpen = true; c.book().noteHeard(HOME) },
      (c: Awaited<ReturnType<typeof led>>) => { c.w.own = false },
    ]) {
      fs.rmSync(dir, { recursive: true, force: true })
      const c = await led()
      change(c)
      const next = c.boot()
      await next.tick()
      expect([next.leadFor(OWN), await next.mayResume()]).toEqual([null, false])
    }
    // Given to a companion again meanwhile, after the primary had it: this one's epoch is an old one.
    fs.rmSync(dir, { recursive: true, force: true })
    const older = await led()
    older.book().primaryClaim(HOME)
    older.w.now += T + 5_000
    expect(older.book().backupClaim(WALNUT, older.epoch + 2, { ownServer: true })).toMatchObject({ ok: true, record: { holder: 'backup' } })
    const late = older.boot()
    // Not for a moment either: a lead taken up here would answer that machine's calls until its next round.
    const held: unknown[] = []
    older.w.onAsked = () => { held.push(late.leadFor(OWN)) }
    await late.tick()
    expect([late.leadFor(OWN), await late.mayResume()]).toEqual([null, false])
    expect(held.length).toBeGreaterThan(0)
    expect(held.filter((l) => l !== null)).toEqual([])
    // Heard by this box itself before its first round.
    fs.rmSync(dir, { recursive: true, force: true })
    const c = await led()
    const next = c.boot()
    next.noteHeartbeat({ walnutId: WALNUT })
    await next.tick()
    expect(next.leadFor(OWN)).toBeNull()
  })

  it('a lead held long ago is not taken up: the takeover window runs as at a first start', async () => {
    const c = await led()
    c.w.now += 6 * 60_000
    const next = c.boot()
    await next.tick()
    expect(next.leadFor(OWN)).toBeNull()
    await c.run(next, T + 5_000)
    expect(next.leadFor(OWN)?.epoch).toBe(c.epoch + 1)
  })
})

describe('the word that this box is that machine\'s own server', () => {
  it('goes out before any lead, again when the machine is linked anew, and is taken back with the switch', async () => {
    const c = world()
    const leader = c.boot()
    const said = () => c.w.sent.filter((s) => 'ownServer' in s.params).map((s) => s.params.ownServer)
    const alive = async () => { c.w.now += 5_000; leader.noteHeartbeat({ walnutId: WALNUT }); await leader.tick() }
    await alive()
    await alive()
    expect(said()).toEqual([true])
    c.w.linked = false
    await alive()
    c.w.linked = true
    await alive()
    expect(said()).toEqual([true, true])
    c.w.own = false
    for (let i = 0; i < 8; i++) await alive()
    expect(said()).toEqual([true, true, false])
    // Nothing of it leads anything.
    expect(leader.leadFor(OWN)).toBeNull()
  })
})
