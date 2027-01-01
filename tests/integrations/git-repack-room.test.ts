/**
 * A git command that writes a repo's packs anew starts only with room for both copies on the disk
 * (a gc of a large repo can otherwise fill a nearly full disk), it is not forgotten
 * while it waits, and what frees space without rewriting the packs never waits.
 *
 * Real git on made-up repos in a temp WALNUT_HOME; only the disk's numbers are made up.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import crypto from 'node:crypto'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { execSync } from 'node:child_process'
import { createMockConstants } from '../helpers/mock-constants.js'
import { callsOf } from '../helpers/source-calls.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-gitroom-test'))
/** The listener the scheduler hands git-sync, for a test to say "a rewrite was adopted". */
const hooks = vi.hoisted(() => ({ adopted: null as (() => void) | null }))
vi.mock('../../src/integrations/git-sync.js', async (original) => ({
  ...await original<typeof import('../../src/integrations/git-sync.js')>(),
  setRewriteAdoptedListener: (fn: (() => void) | null) => { hooks.adopted = fn },
}))

import {
  DEBRIS_MAX_AGE_MS, WAIT_PATIENCE_MS, maintainRepo, maintenanceDue, noteGcWaiting, packDirBytes,
  readLastRun, startGitMaintenance,
} from '../../src/integrations/git-maintenance.js'
import { LOOSE_SAMPLE_DIRS } from '../../src/integrations/git-loose-space.js'
import { HUB_GC_SETTINGS, autoGcHub, ensureHubGcHook } from '../../src/integrations/git-hub-gc.js'
import { gcPacks, reserveForRepack, packBytesToRewrite, liveGc, reachableBytes, repackFloor, type DiskReading } from '../../src/integrations/git-repack-room.js'
import { execGitArgsGroup, execGitGroup } from '../../src/integrations/git-sync.js'
import { __resetSleepLedgerForTest } from '../../src/lib/sleep-ledger.js'
import { nextLevel } from '../../src/core/disk-watermark.js'
import { WALNUT_HOME } from '../../src/constants.js'

const ROOT = path.resolve(import.meta.dirname, '../..')
const GiB = 1024 ** 3
const MB = 1e6
const HOUR = 3600_000

const run = (cmd: string, cwd: string): string =>
  execSync(cmd, { cwd, encoding: 'utf-8', timeout: 30_000, stdio: ['pipe', 'pipe', 'pipe'] }).trim()

const repo = path.join(WALNUT_HOME, 'data')
const gitDir = path.join(repo, '.git')
const disk = (freeBytes: number, totalBytes = 1000 * MB) => async (): Promise<DiskReading> => ({ freeBytes, totalBytes })
/** Room for nothing but a small write. */
const FULL = disk(1 * MB)
const ROOMY = disk(900 * MB)

/** Commits `mb` MB nothing can compress, on the branch the repo is on. */
async function commitBytes(name: string, mb: number): Promise<void> {
  await fsp.writeFile(path.join(repo, name), crypto.randomBytes(mb * MB))
  run(`git add -A && git commit -q -m ${name}`, repo)
}
const packs = (dir = gitDir): string[] => fs.readdirSync(path.join(dir, 'objects', 'pack')).filter((n) => n.endsWith('.pack')).sort()
const looseCount = (): number => Number(/^count: (\d+)/m.exec(run('git count-objects -v', repo))![1])
/** An unreachable loose object old enough to prune; its path. */
function oldGarbage(text: string): string {
  const id = run(`echo ${text} | git hash-object -w --stdin`, repo)
  const p = path.join(gitDir, 'objects', id.slice(0, 2), id.slice(2))
  const at = new Date(Date.now() - 2 * HOUR)
  fs.utimesSync(p, at, at)
  return p
}

/** Every reflog entry two days older: past what a gc keeps of a chain no ref reaches. */
function ageReflogs(): void {
  for (const n of fs.readdirSync(path.join(gitDir, 'logs'), { recursive: true }) as string[]) {
    const p = path.join(gitDir, 'logs', n)
    if (fs.statSync(p).isFile()) fs.writeFileSync(p, fs.readFileSync(p, 'utf-8').replace(/> (\d+) /g, (_, t) => `> ${Number(t) - 2 * 86_400} `))
  }
}

/** Every pack as written yesterday: past the hour a gc keeps dead objects. */
function agePacks(): void {
  const at = new Date(Date.now() - 24 * HOUR)
  for (const n of fs.readdirSync(path.join(gitDir, 'objects', 'pack'))) fs.utimesSync(path.join(gitDir, 'objects', 'pack', n), at, at)
}
/** 100 kB of random bytes whose object lands in a fan-out dir the loose estimate samples. */
function sampledBytes(): Buffer {
  for (;;) {
    const data = crypto.randomBytes(100_000)
    const id = crypto.createHash('sha1').update(`blob ${data.length}\0`).update(data).digest('hex')
    if (LOOSE_SAMPLE_DIRS.includes(id.slice(0, 2))) return data
  }
}

/** A re-look interval no other timer here uses, so the scheduler's looks can be counted by the timers it arms. */
const LOOK_MS = 23
/** Counts the scheduler's finished looks (each arms the next), and waits for `n` more of them. */
function countLooks(): { more: (n: number) => Promise<void>; restore: () => void } {
  const armed = vi.spyOn(globalThis, 'setTimeout')
  const looks = (): number => armed.mock.calls.filter((c) => c[1] === LOOK_MS).length
  return {
    more: async (n) => { const from = looks(); await vi.waitFor(() => expect(looks()).toBeGreaterThanOrEqual(from + n), { timeout: 20_000 }) },
    restore: () => armed.mockRestore(),
  }
}

beforeEach(async () => {
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(repo, { recursive: true })
  run('git init -q -b main && git config user.email t@t && git config user.name t && git config gc.auto 0', repo)
  await commitBytes('a.bin', 2)
  run('git repack -a -d -q', repo)
  await commitBytes('b.bin', 1)
  run('git repack -d -q', repo)
})
afterEach(async () => {
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
})

describe('repackFloor', () => {
  const big = (free: number): DiskReading => ({ freeBytes: free * GiB, totalBytes: 926 * GiB })

  it('the disk that showed it: 4.9 GiB of packs do not start with 12 GiB free, and do with 18', () => {
    expect(12 * GiB - 4.9 * GiB).toBeLessThan(repackFloor(4.9 * GiB, big(12)))
    expect(18 * GiB - 4.9 * GiB).toBeGreaterThan(repackFloor(4.9 * GiB, big(18)))
  })

  it('a small disk keeps a share of itself, not the 13 GiB of a big one', () => {
    const small: DiskReading = { freeBytes: 9 * GiB, totalBytes: 20 * GiB }
    expect(repackFloor(2 * GiB, small)).toBeCloseTo(4 * GiB, -3)
  })

  it('the last resort is lower and still keeps the disk out of the write block, on every size', () => {
    for (const total of [8, 20, 60, 100, 500, 926, 4000]) {
      const need = 1 * GiB
      const d = { freeBytes: 0, totalBytes: total * GiB }
      const floor = repackFloor(need, d, true)
      expect(floor).toBeLessThanOrEqual(repackFloor(need, d))
      const usedPct = Math.round(((d.totalBytes - floor) / d.totalBytes) * 100)
      expect(nextLevel(usedPct, floor, 'ok'), `${total} GiB disk`).not.toBe('critical')
    }
  })

  it('a repo tiny beside what is free needs no floor, however full the disk is', () => {
    expect(repackFloor(20 * 1024 ** 2, big(1))).toBe(0)
  })
})

describe('what a repack writes', () => {
  it('counts the packs it replaces, not the debris of a killed git, and can count only the young ones', async () => {
    const all = packBytesToRewrite(gitDir)
    expect(all).toBeGreaterThan(3 * MB)
    await fsp.writeFile(path.join(gitDir, 'objects', 'pack', 'tmp_pack_x'), Buffer.alloc(MB))
    expect(packBytesToRewrite(gitDir)).toBe(all)
    const bigPack = packs().find((n) => fs.statSync(path.join(gitDir, 'objects', 'pack', n)).size > 1.5 * MB)!
    agePacks()
    expect(packBytesToRewrite(gitDir, Date.now() - HOUR)).toBe(0)
    fs.utimesSync(path.join(gitDir, 'objects', 'pack', bigPack), new Date(), new Date())
    const touchedAt = fs.statSync(path.join(gitDir, 'objects', 'pack', bigPack)).mtimeMs
    const youngBytes = packBytesToRewrite(gitDir, touchedAt - HOUR)
    expect(youngBytes).toBeGreaterThan(1.9 * MB)
    expect(youngBytes).toBeLessThan(all)
  })

  it('reachableBytes leaves out the branches a gc drops first, and is null where git cannot say', async () => {
    run('git branch backup-20200101 && git checkout -q --orphan fresh && git rm -rfq . && git commit -q --allow-empty -m new && git branch -M fresh main', repo)
    expect(await reachableBytes(repo, gitDir, [])).toBeGreaterThan(3 * MB)
    // The chain was left a moment ago, so HEAD's reflog keeps it through a gc whatever the branches say.
    expect(await reachableBytes(repo, gitDir, ['backup-20200101'])).toBeGreaterThan(3 * MB)
    ageReflogs()
    expect(await reachableBytes(repo, gitDir, ['backup-20200101'])).toBeLessThan(10_000)
    expect(await reachableBytes(path.join(WALNUT_HOME, 'nowhere'), gitDir, [])).toBeNull()
  })
})

describe('a due gc on a disk without room', () => {
  it('waits: packs and backup branches stay, while debris and dead loose objects go', async () => {
    run('git branch backup-20200101', repo)
    const debris = path.join(gitDir, 'objects', 'pack', 'tmp_pack_dead')
    await fsp.writeFile(debris, 'x')
    const old = new Date(Date.now() - DEBRIS_MAX_AGE_MS - HOUR)
    fs.utimesSync(debris, old, old)
    const garbage = oldGarbage('dead')
    const before = packs()

    const r = await maintainRepo(repo, { pauseSync: true, readDisk: FULL })
    expect(r.error).toBeUndefined()
    expect(r.ran).toBe(false)
    expect(r.waiting).toMatch(/did not start/)
    expect(packs()).toEqual(before)
    expect(run('git branch --list backup-*', repo)).toContain('backup-20200101')
    expect(fs.existsSync(debris)).toBe(false)
    expect(fs.existsSync(garbage)).toBe(false)
    expect(readLastRun(gitDir)).toMatchObject({ at: 0, waiting: { reason: 'backup' } })
  })

  it('is not forgotten: it runs once there is room, inside the week, and the wait is over', async () => {
    await maintainRepo(repo, { readDisk: ROOMY })
    expect(maintenanceDue(gitDir)).toBeNull()
    await commitBytes('c.bin', 1)
    run('git repack -d -q', repo)
    // An adopted rewrite: a reason that is seen once.
    expect((await maintainRepo(repo, { afterRewrite: true, readDisk: FULL })).waiting).toBeTruthy()
    expect(maintenanceDue(gitDir)).toBe('rewrite')
    const r = await maintainRepo(repo, { pauseSync: true, readDisk: ROOMY })
    expect(r).toMatchObject({ ran: true, reason: 'rewrite' })
    expect(r.waiting).toBeUndefined()
    expect(packs()).toHaveLength(1)
    expect(readLastRun(gitDir).waiting).toBeUndefined()
    expect(maintenanceDue(gitDir)).toBeNull()
    expect(run('git fsck --no-progress', repo)).not.toMatch(/missing|error/i)
  })

  it('cleans the loose objects once a day while it waits, not at every hourly look', async () => {
    await maintainRepo(repo, { readDisk: FULL })
    const later = oldGarbage('later')
    await maintainRepo(repo, { readDisk: FULL })
    expect(fs.existsSync(later)).toBe(true)
    const marker = path.join(gitDir, 'walnut-last-maintenance')
    const m = JSON.parse(fs.readFileSync(marker, 'utf-8'))
    m.waiting.freedAt -= 25 * HOUR
    fs.writeFileSync(marker, JSON.stringify(m))
    await maintainRepo(repo, { readDisk: FULL })
    expect(fs.existsSync(later)).toBe(false)
  })

  it('after a week of waiting it takes the lower floor, and a forced one takes it at once', async () => {
    // 3 MB to write, 19 MB free of 100: above 12% once written, under the usual 20%.
    const tight = disk(19 * MB, 100 * MB)
    expect((await maintainRepo(repo, { readDisk: tight })).ran).toBe(false)
    const marker = path.join(gitDir, 'walnut-last-maintenance')
    const m = JSON.parse(fs.readFileSync(marker, 'utf-8'))
    m.waiting.since -= WAIT_PATIENCE_MS
    fs.writeFileSync(marker, JSON.stringify(m))
    expect((await maintainRepo(repo, { readDisk: tight })).ran).toBe(true)
    expect((await maintainRepo(repo, { force: true, readDisk: tight })).ran).toBe(true)
  })

  it('a repo that is mostly dead history needs room only for what lives, so it is not stuck behind its own garbage', async () => {
    run('git branch backup-20200101 && git checkout -q --orphan fresh && git rm -rfq . && git commit -q --allow-empty -m new && git branch -M fresh main', repo)
    ageReflogs()
    // Packs touched within the hour: git would write their dead objects again, so it must not start.
    expect((await maintainRepo(repo, { readDisk: disk(2 * MB) })).waiting).toBeTruthy()
    expect(packDirBytes(gitDir)).toBeGreaterThan(3 * MB)
    agePacks()
    // The loop that must not be: 3 MB of packs, 2 MB free, and only this gc can free more.
    const r = await maintainRepo(repo, { readDisk: disk(2 * MB) })
    expect(r).toMatchObject({ ran: true, reason: 'backup' })
    expect(run('git branch --list backup-*', repo)).toBe('')
    expect(packDirBytes(gitDir)).toBeLessThan(100_000)
  })

  it('a gc under way is stopped when the disk falls all the same: old packs whole, a day off, its place kept', async () => {
    // Large enough for git to be still writing when the disk is read again.
    await commitBytes('big.bin', 60)
    run('git repack -d -q', repo)
    const before = packs()
    let asked = 0
    const falling = async (): Promise<DiskReading> => ({ freeBytes: ++asked > 3 ? 10 * MB : 900 * MB, totalBytes: 1000 * MB })
    const r = await maintainRepo(repo, { pauseSync: true, readDisk: falling, brakePollMs: 1 })
    expect(r.error).toMatch(/stopped: the disk fell/)
    expect(r).toMatchObject({ ran: false })
    expect(packs()).toEqual(expect.arrayContaining(before))
    expect(fs.readdirSync(path.join(gitDir, 'objects', 'pack')).filter((n) => n.startsWith('tmp_'))).toEqual([])
    expect(run('git fsck --no-progress', repo)).not.toMatch(/missing|error/i)
    const { waiting, failedAt } = readLastRun(gitDir)
    expect(waiting?.reason).toBe('interval')
    // Cleaned again in two hours, not in a day.
    expect(waiting!.freedAt! + 24 * HOUR - Date.now()).toBeLessThanOrEqual(2 * HOUR)
    // Room again, an hour later: not at once, it was stopped a moment ago.
    expect((await maintainRepo(repo, { readDisk: ROOMY })).waiting).toMatch(/less than a day ago/)
    const marker = path.join(gitDir, 'walnut-last-maintenance')
    fs.writeFileSync(marker, JSON.stringify({ ...JSON.parse(fs.readFileSync(marker, 'utf-8')), failedAt: failedAt! - 25 * HOUR }))
    expect((await maintainRepo(repo, { readDisk: ROOMY })).ran).toBe(true)
  }, 60_000)

  it('the tmp pack a stopped gc leaves where pushes may be writing goes with the next cleaning, a young one stays', async () => {
    const at = (n: string): string => path.join(gitDir, 'objects', 'pack', n)
    for (const n of ['tmp_pack_old', 'tmp_pack_new']) fs.writeFileSync(at(n), 'x')
    const old = new Date(Date.now() - 2 * HOUR)
    fs.utimesSync(at('tmp_pack_old'), old, old)
    const young = new Date(Date.now() - 10 * 60_000)
    fs.utimesSync(at('tmp_pack_new'), young, young)
    await maintainRepo(repo, { readDisk: FULL })
    expect(['tmp_pack_old', 'tmp_pack_new'].map((n) => fs.existsSync(at(n)))).toEqual([false, true])
  })

  it('a free space that cannot be read refuses nothing', async () => {
    expect((await maintainRepo(repo, { readDisk: async () => null })).ran).toBe(true)
  })

  it("compaction's skipped gc is handed over: an older wait keeps its start, what was measured before is not trusted", () => {
    noteGcWaiting(gitDir, 'rewrite', 5)
    const marker = path.join(gitDir, 'walnut-last-maintenance')
    const m = JSON.parse(fs.readFileSync(marker, 'utf-8'))
    fs.writeFileSync(marker, JSON.stringify({ ...m, waiting: { ...m.waiting, measuredAt: 7, reachableBytes: 1 } }))
    noteGcWaiting(gitDir, 'interval', 9)
    expect(readLastRun(gitDir).waiting).toMatchObject({ since: 5, reason: 'rewrite' })
    expect(readLastRun(gitDir).waiting?.measuredAt).toBeUndefined()
  })

  it('a gc that keeps failing after an adopted rewrite is not tried again at every hourly look', async () => {
    run('git init -q -b main && git config user.email t@t && git config user.name t && git config gc.auto 0', WALNUT_HOME)
    await fsp.writeFile(path.join(WALNUT_HOME, 'x.bin'), crypto.randomBytes(MB))
    run('git add x.bin && git commit -q -m x && git repack -a -d -q', WALNUT_HOME)
    // A ref to a commit that is not there: every gc fails on it.
    fs.writeFileSync(path.join(WALNUT_HOME, '.git', 'refs', 'heads', 'broken'), `${'a'.repeat(40)}\n`)
    let asked = 0
    const looks = countLooks()
    const handle = startGitMaintenance({ startDelayMs: 50, rewriteDelayMs: 1, recheckMs: LOOK_MS, readDisk: async () => { asked++; return { freeBytes: 900 * MB, totalBytes: 1000 * MB } } })
    try {
      hooks.adopted!()
      // The adoption's own pass and the day's are over once the first look armed the next.
      await looks.more(2)
      expect(readLastRun(path.join(WALNUT_HOME, '.git')).failedAt).toBeGreaterThan(0)
      const settled = asked
      await looks.more(10)
      expect(asked).toBe(settled)
    } finally {
      looks.restore()
      handle.stop()
      await handle.runOnce()
    }
  })

  it('a marker that cannot be written keeps what it said', async () => {
    await maintainRepo(repo, { readDisk: FULL })
    const before = readLastRun(gitDir)
    const write = vi.spyOn(fs, 'writeFileSync').mockImplementation((p) => {
      fs.closeSync(fs.openSync(p as string, 'w')) // a full disk: the file is made, its bytes are not
      throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' })
    })
    try { noteGcWaiting(gitDir, 'rewrite') } finally { write.mockRestore() }
    expect(readLastRun(gitDir)).toEqual(before)
    expect(fs.readdirSync(gitDir).filter((n) => n.endsWith('.tmp'))).toEqual([])
  })

  it('the hourly look runs a pass for a wait that began anywhere, and none when nothing waits', async () => {
    run('git init -q -b main && git config user.email t@t && git config user.name t && git config gc.auto 0', WALNUT_HOME)
    await fsp.writeFile(path.join(WALNUT_HOME, 'x.bin'), crypto.randomBytes(MB))
    run('git add x.bin && git commit -q -m x && git repack -a -d -q', WALNUT_HOME)
    const home = path.join(WALNUT_HOME, '.git')
    let asked = 0
    let free = 900 * MB
    const looks = countLooks()
    const handle = startGitMaintenance({ startDelayMs: 1, recheckMs: LOOK_MS, readDisk: async () => { asked++; return { freeBytes: free, totalBytes: 1000 * MB } } })
    try {
      await vi.waitFor(() => expect(readLastRun(home).at).toBeGreaterThan(0), { timeout: 20_000 })
      await looks.more(1)
      // Only now: the gc's own done file says it ran a moment before the marker does.
      const firstRun = readLastRun(home).at
      const settled = asked
      await looks.more(10)
      expect(asked).toBe(settled)
      free = MB
      noteGcWaiting(home, 'rewrite')
      await vi.waitFor(() => expect(asked).toBeGreaterThan(settled + 4), { timeout: 20_000 })
      expect(readLastRun(home)).toMatchObject({ at: firstRun, waiting: { reason: 'rewrite' } })
      free = 900 * MB
      await vi.waitFor(() => expect(readLastRun(home).at).toBeGreaterThan(firstRun), { timeout: 20_000 })
      expect(readLastRun(home).waiting).toBeUndefined()
    } finally {
      looks.restore()
      handle.stop()
      await handle.runOnce()
    }
  })
})

describe('the big pack is written anew only when that frees something', () => {
  const pack = (n: string): string => path.join(gitDir, 'objects', 'pack', n)
  /** 3 MB in two packs, the larger first; treated as a big repo. */
  const BIG = { smallPacksBytes: 1 }
  const due = (reason: string): void => {
    const last = readLastRun(gitDir)
    fs.writeFileSync(path.join(gitDir, 'walnut-last-maintenance'), JSON.stringify({ ...last, at: Date.now(), waiting: { since: Date.now(), reason } }))
  }

  it('the weekly gc of a repo that is alive joins the packs beside the big one, on a disk that could not hold it twice', async () => {
    // 2026-12-30: 5.5 GB written on a Mac at 29 GiB free, of which all but 1% was alive.
    await commitBytes('c.bin', 1)
    run('git repack -d -q', repo)
    const [big] = gcPacks(gitDir)
    expect(packs()).toHaveLength(3)
    const ino = fs.statSync(pack(`${big!.name}.pack`)).ino
    // 5 MB of packs. The two small ones are 2 MB: 24 of 100 MB free leaves 20 for them, not for all.
    const r = await maintainRepo(repo, { pauseSync: true, readDisk: disk(23 * MB, 100 * MB), ...BIG })
    expect(r).toMatchObject({ ran: true, reason: 'interval' })
    expect(packs()).toHaveLength(2)
    expect(fs.statSync(pack(`${big!.name}.pack`)).ino).toBe(ino)
    expect(readLastRun(gitDir).waiting).toBeUndefined()
    expect(maintenanceDue(gitDir)).toBeNull()
    expect(run('git fsck --no-progress', repo)).not.toMatch(/missing|error/i)
  })

  it('what died in the big pack is seen after it, and goes in a pass of its own', async () => {
    run('git repack -a -d -q && git checkout -q --orphan fresh && git rm -rfq . && git commit -q --allow-empty -m new && git branch -M fresh main', repo)
    await commitBytes('small.bin', 0.2)
    ageReflogs()
    agePacks()
    expect((await maintainRepo(repo, { pauseSync: true, readDisk: ROOMY, ...BIG })).ran).toBe(true)
    expect(packDirBytes(gitDir)).toBeGreaterThan(3 * MB)
    expect(maintenanceDue(gitDir)).toBe('dead')
    agePacks()
    expect(await maintainRepo(repo, { pauseSync: true, readDisk: ROOMY, ...BIG })).toMatchObject({ ran: true, reason: 'dead' })
    expect(packDirBytes(gitDir)).toBeLessThan(0.3 * MB)
    expect(maintenanceDue(gitDir)).toBeNull()
    expect(run('git fsck --no-progress', repo)).not.toMatch(/missing|error/i)
  })

  it('a repo of many packs that is mostly dead gets its gc on a tight disk: what lives is what it needs', async () => {
    run('git checkout -q --orphan fresh && git rm -rfq . && git commit -q --allow-empty -m new && git branch -M fresh main', repo)
    ageReflogs()
    agePacks()
    // 1 MB beside the big pack, 0.9 MB free.
    expect(await maintainRepo(repo, { readDisk: disk(0.9 * MB), ...BIG })).toMatchObject({ ran: true })
    expect(maintenanceDue(gitDir)).toBe('dead')
  })

  it('while that pass waits for room the weekly gc goes on, and it keeps its place in line', async () => {
    run('git repack -a -d -q && git checkout -q --orphan fresh && git rm -rfq . && git commit -q --allow-empty -m new && git branch -M fresh main', repo)
    ageReflogs()
    agePacks()
    await maintainRepo(repo, { readDisk: ROOMY, ...BIG })
    const { at, waiting } = readLastRun(gitDir)
    expect(waiting?.reason).toBe('dead')
    const eightDays = 8 * 24 * HOUR
    fs.writeFileSync(path.join(gitDir, 'walnut-last-maintenance'), JSON.stringify({ at: at - eightDays, waiting: { ...waiting, since: waiting!.since - eightDays } }))
    fs.rmSync(path.join(gitDir, 'walnut-gc-done'))
    expect(await maintainRepo(repo, { readDisk: ROOMY, ...BIG })).toMatchObject({ ran: true, reason: 'interval' })
    expect(readLastRun(gitDir).waiting).toMatchObject({ reason: 'dead', since: waiting!.since - eightDays })
  })

  it('what a gc that outlived its server left dead is measured by the next one', async () => {
    run('git repack -a -d -q && git checkout -q --orphan fresh && git rm -rfq . && git commit -q --allow-empty -m new && git branch -M fresh main', repo)
    ageReflogs()
    agePacks()
    await maintainRepo(repo, { readDisk: ROOMY, ...BIG })
    fs.writeFileSync(path.join(gitDir, 'walnut-last-maintenance'), JSON.stringify({ at: 0 }))
    expect(maintenanceDue(gitDir)).toBeNull()
    agePacks()
    expect(await maintainRepo(repo, { readDisk: ROOMY, ...BIG })).toMatchObject({ ran: true, reason: 'dead' })
    expect(packDirBytes(gitDir)).toBeLessThan(0.1 * MB)
  })

  it('counts only packs a gc can work on, and rewrites all while the largest holds dead objects', async () => {
    await fsp.writeFile(pack('pack-orphan.pack'), 'x'.repeat(4 * MB))
    expect(gcPacks(gitDir).map((p) => p.name)).not.toContain('pack-orphan')
    fs.rmSync(pack('pack-orphan.pack'))
    const [big, small] = gcPacks(gitDir)
    fs.writeFileSync(pack(`${small!.name}.mtimes`), '')
    expect(gcPacks(gitDir)).toMatchObject([{ name: big!.name, cruft: false }, { name: small!.name, cruft: true }])
  })

  it('that pass keeps to the line the machine sets for its tests and builds, for a week; the others do not', async () => {
    // 60 GiB of 900 free would do for the default floor; the setting below asks for 100.
    fs.writeFileSync(process.env.WALNUT_DISK_FLOOR_ENV!, 'DISK_FLOOR_START_GB=100\n')
    try {
      const need = 5 * GiB
      const ask = (yields: boolean, lastResort = false) => reserveForRepack({ gitDir, needBytes: need, label: 'x', yields, lastResort, readDisk: disk(60 * GiB, 900 * GiB) })
      expect(await ask(true)).toMatchObject({ ok: false })
      for (const got of [await ask(false), await ask(true, true)]) {
        expect(got.ok).toBe(true)
        if (got.ok) await got.reservation.release()
      }
    } finally { fs.rmSync(process.env.WALNUT_DISK_FLOOR_ENV!, { force: true }) }
  })

  it('one that fails is not tried again every day', async () => {
    due('dead')
    fs.writeFileSync(path.join(gitDir, 'refs', 'heads', 'broken'), `${'a'.repeat(40)}\n`)
    expect((await maintainRepo(repo, { readDisk: ROOMY })).error).toBeTruthy()
    expect(readLastRun(gitDir).waiting).toBeUndefined()
  })

  it('the room of a gc is held for the gc itself, which goes on when the server stops', async () => {
    await commitBytes('big.bin', 60)
    let line = ''
    const ledger = process.env.WALNUT_DISK_RESERVE_DIR!
    const watch = setInterval(() => {
      for (const n of fs.existsSync(ledger) ? fs.readdirSync(ledger) : []) {
        try { const t = fs.readFileSync(path.join(ledger, n), 'utf-8'); if (Number(t.split('\t')[0]) !== process.pid && t.includes('repack')) line ||= t } catch { /* renamed */ }
      }
    }, 5)
    try { expect((await maintainRepo(repo, { readDisk: ROOMY })).ran).toBe(true) } finally { clearInterval(watch) }
    expect(Number(line.split('\t')[0])).toBeGreaterThan(1)
    expect(fs.readdirSync(ledger).filter((n) => n.endsWith('.res'))).toEqual([])
  })
})

describe('a git child and a machine asleep', () => {
  afterEach(() => { __resetSleepLedgerForTest(null) })

  it('is not killed for the time the machine slept', async () => {
    // 2026-12-30: "timed out after 1800000ms", of which the Mac had been awake 31 seconds.
    let slept = 0
    __resetSleepLedgerForTest({ now: () => Date.now() + slept, monoNow: () => performance.now() })
    const running = [execGitGroup('sleep 1; echo done', { cwd: repo, timeout: 200, background: true }), execGitArgsGroup(['-c', 'alias.nap=!sleep 1; echo done', 'nap'], { cwd: repo, timeout: 200 })]
    slept = 30 * 60_000
    expect((await Promise.all(running)).map((o) => o.trim())).toEqual(['done', 'done'])
  })

  it('is killed at its limit all the same while the machine is awake', async () => {
    await expect(execGitGroup('sleep 20', { cwd: repo, timeout: 200, background: true })).rejects.toThrow(/timed out/)
  })
})

describe('one repack at a time, and none twice', () => {
  const pack = (n: string): string => path.join(gitDir, 'objects', 'pack', n)

  it("another git's half-written pack is no growth of the repo, and no gc starts beside it", async () => {
    // 2026-12-23: a `git repack -a -d` left alone by a killed gc wrote its 4.9 GiB; the weekly gc,
    // done that morning, read the temp file as growth and started a second one.
    await maintainRepo(repo, { readDisk: ROOMY })
    const fd = fs.openSync(pack('tmp_pack_orphan'), 'w')
    fs.ftruncateSync(fd, 3 * GiB)
    fs.closeSync(fd)
    expect(maintenanceDue(gitDir)).toBeNull()
    noteGcWaiting(gitDir, 'rewrite')
    const before = packs()
    const writing = setInterval(() => fs.appendFileSync(pack('tmp_pack_orphan'), 'x'), 50)
    try {
      const r = await maintainRepo(repo, { pauseSync: true, readDisk: ROOMY })
      expect(r).toMatchObject({ ran: false, waiting: expect.stringMatching(/another git is writing a pack/) })
    } finally { clearInterval(writing) }
    expect(packs()).toEqual(before)
    expect(maintenanceDue(gitDir)).toBe('rewrite')
    // Its writer gone, the same young file holds nothing up: it is watched until it is two minutes
    // quiet. (A loop of killed fetches leaves a new one every half minute.)
    const almost = new Date(Date.now() - 2 * 60_000 + 3_000)
    fs.utimesSync(pack('tmp_pack_orphan'), almost, almost)
    expect((await maintainRepo(repo, { pauseSync: true, readDisk: ROOMY })).ran).toBe(true)
  })

  it('a gc whose process lives is waited for, as git itself reads gc.pid', async () => {
    const pidFile = path.join(gitDir, 'gc.pid')
    fs.writeFileSync(pidFile, `${process.pid} ${os.hostname()}`)
    expect(await liveGc(gitDir)).toMatch(/another gc is running/)
    const before = packs()
    expect(await maintainRepo(repo, { readDisk: ROOMY })).toMatchObject({ ran: false, waiting: expect.stringMatching(/another gc is running/) })
    expect(packs()).toEqual(before)
    // No failed gc, which would hold it off for a day.
    expect(readLastRun(gitDir)).toMatchObject({ failedAt: undefined, waiting: { reason: 'interval' } })
    const stale = new Date(Date.now() - 13 * HOUR)
    fs.utimesSync(pidFile, stale, stale)
    expect(await liveGc(gitDir)).toBeNull()
    fs.writeFileSync(pidFile, `999999999 some-other-machine`)
    expect(await liveGc(gitDir)).toMatch(/some-other-machine/)
    fs.writeFileSync(pidFile, `999999999 ${os.hostname()}`)
    expect(await liveGc(gitDir)).toBeNull()
  })

  it('a gc that outlived its server counts as run: the next server does not start it over', async () => {
    noteGcWaiting(gitDir, 'rewrite')
    const marker = path.join(gitDir, 'walnut-last-maintenance')
    const asLeft = fs.readFileSync(marker, 'utf-8')
    expect((await maintainRepo(repo, { readDisk: ROOMY })).ran).toBe(true)
    // The server that started it never wrote the end.
    fs.writeFileSync(marker, asLeft)
    expect(readLastRun(gitDir).at).toBeGreaterThan(0)
    expect(readLastRun(gitDir).waiting).toBeUndefined()
    expect(maintenanceDue(gitDir)).toBeNull()
    // A wait that began while it ran is not answered by it: it had counted what is dead before.
    const [startedAt] = fs.readFileSync(path.join(gitDir, 'walnut-gc-done'), 'utf-8').split(' ').map(Number)
    fs.writeFileSync(marker, JSON.stringify({ at: 0, waiting: { since: startedAt! + 1, reason: 'rewrite' } }))
    expect(maintenanceDue(gitDir)).toBe('rewrite')
  })

  it('the size an outlived gc left is written down, so growth after it is still seen', async () => {
    expect((await maintainRepo(repo, { readDisk: ROOMY })).ran).toBe(true)
    fs.writeFileSync(path.join(gitDir, 'walnut-last-maintenance'), JSON.stringify({ at: 0 }))
    expect((await maintainRepo(repo, { readDisk: ROOMY })).ran).toBe(false)
    const fd = fs.openSync(pack('pack-grown.pack'), 'w')
    fs.ftruncateSync(fd, 3 * GiB)
    fs.closeSync(fd)
    expect(maintenanceDue(gitDir)).toBe('size')
  })

  it('a gc that failed leaves no word that it ran', async () => {
    fs.writeFileSync(path.join(gitDir, 'refs', 'heads', 'broken'), `${'a'.repeat(40)}\n`)
    expect((await maintainRepo(repo, { readDisk: ROOMY })).error).toBeTruthy()
    expect(readLastRun(gitDir).at).toBe(0)
  })
})

describe('loose objects on a full disk', () => {
  it('are packed in pieces when the pile might not fit twice, and nothing is lost', async () => {
    await maintainRepo(repo, { readDisk: ROOMY })
    for (let i = 0; i < 40; i++) await fsp.writeFile(path.join(repo, `l${i}.bin`), i ? crypto.randomBytes(50_000) : sampledBytes())
    // Too large for a piece: it stays loose, and does not stop the rest.
    await fsp.writeFile(path.join(repo, 'huge.bin'), crypto.randomBytes(400_000))
    run('git add -A && git commit -q -m loose', repo)
    expect(looseCount()).toBeGreaterThan(40)
    const clock = readLastRun(gitDir).at
    const before = packs()
    // 2 MB loose, 1 MB free: a plain repack would not fit at its worst.
    const r = await maintainRepo(repo, { pauseSync: true, looseTriggerBytes: 1, readDisk: FULL })
    expect(r.error).toBeUndefined()
    expect(r).toMatchObject({ ran: true, reason: 'loose' })
    expect(looseCount()).toBe(1)
    const added = packs().filter((p) => !before.includes(p))
    expect(added.length).toBeGreaterThan(1)
    // Never more than the quarter of the free space a piece may take.
    for (const p of added) expect(fs.statSync(path.join(gitDir, 'objects', 'pack', p)).size).toBeLessThanOrEqual(MB / 4)
    expect(packs()).toEqual(expect.arrayContaining(before))
    expect(run('git fsck --no-progress', repo)).not.toMatch(/missing|error/i)
    expect(readLastRun(gitDir).at).toBe(clock)
  })

  it('stop with what they have when there is no room even for a piece', async () => {
    await maintainRepo(repo, { readDisk: ROOMY })
    await fsp.writeFile(path.join(repo, 'c.bin'), sampledBytes())
    run('git add -A && git commit -q -m c', repo)
    const loose = looseCount()
    const r = await maintainRepo(repo, { looseTriggerBytes: 1, readDisk: disk(100) })
    expect(r.reason).toBe('loose')
    expect(r.error).toBeUndefined()
    expect(looseCount()).toBe(loose)
    expect(run('git fsck --no-progress', repo)).not.toMatch(/missing|error/i)
  })
})

describe('the hub after a push', () => {
  const hub = path.join(WALNUT_HOME, 'hub.git')
  const bin = path.join(WALNUT_HOME, 'bin')
  const PATH = process.env.PATH
  /** What `df` says in the hook: KiB of the whole disk, and free. */
  const df = (totalKb: number | string, freeKb: number | string): void => {
    fs.mkdirSync(bin, { recursive: true })
    fs.writeFileSync(path.join(bin, 'df'), `#!/bin/sh\necho "Filesystem 1024-blocks Used Available Capacity Mounted"\necho "/dev/x ${totalKb} 1 ${freeKb} 1% /"\n`, { mode: 0o755 })
  }
  beforeEach(() => {
    run(`git clone -q --bare --no-local "${repo}" "${hub}"`, WALNUT_HOME)
    for (let i = 0; i < 9; i++) run('head -c 200000 /dev/urandom | git hash-object -w --stdin | git pack-objects -q objects/pack/pack && git prune-packed -q', hub)
    process.env.PATH = `${bin}:${PATH}`
  })
  afterEach(() => { process.env.PATH = PATH })
  /** A gc --auto as the box's own timer runs it, kept in the foreground. */
  const timerGc = (): string => run(`git -c gc.autoDetach=false ${HUB_GC_SETTINGS.map((s) => `-c ${s}`).join(' ')} gc --auto --quiet`, hub)

  it("holds every gc --auto while the disk has no room, the box's own timer's too, and lets it go with room", async () => {
    await ensureHubGcHook(hub)
    const before = packs(hub)
    expect(before.length).toBeGreaterThan(8)
    df(1_000_000, 60_000) // 4.8 MB to write, 60 MB free of 1 GB: under 12% once written
    timerGc()
    expect(packs(hub)).toEqual(before)
    df(1_000_000, 900_000)
    timerGc()
    expect(packs(hub).length).toBeLessThan(before.length)
  })

  it('goes on doing so while a big pack stays, and the timer of the box runs with the same settings', async () => {
    // A warning in gc.log stops every gc --auto for a day: the packs then pile up, one a push.
    df(1_000_000, 900_000)
    await ensureHubGcHook(hub)
    run('git repack -a -d -q', hub)
    const [big] = gcPacks(hub)
    const settings = HUB_GC_SETTINGS.map((s) => `-c ${s.replace('512m', '2m')}`).join(' ')
    for (let round = 0; round < 2; round++) {
      for (let i = 0; i < 9; i++) run('head -c 20000 /dev/urandom | git hash-object -w --stdin | git pack-objects -q objects/pack/pack && git prune-packed -q', hub)
      const before = packs(hub).length
      run(`git ${settings} gc --auto --quiet`, hub) // detached, as in life
      await vi.waitFor(() => expect(packs(hub).length).toBeLessThan(before), { timeout: 20_000, interval: 100 })
      await vi.waitFor(() => expect(fs.existsSync(path.join(hub, 'gc.pid'))).toBe(false), { timeout: 20_000, interval: 100 })
      expect(packs(hub)).toContain(`${big!.name}.pack`)
      expect(fs.existsSync(path.join(hub, 'gc.log')) ? fs.readFileSync(path.join(hub, 'gc.log'), 'utf-8') : '').toBe('')
    }
    const setup = fs.readFileSync(path.join(ROOT, 'scripts/cloud/setup.sh'), 'utf-8')
    expect(setup).toContain(`$HUB_REPO ${HUB_GC_SETTINGS.map((s) => `-c ${s}`).join(' ')} gc --auto --quiet`)
  })

  it('says the same as repackFloor, on disks of every size', async () => {
    await ensureHubGcHook(hub)
    const says = (needKb: number, totalKb: number, freeKb: number): boolean => {
      df(totalKb, freeKb)
      fs.writeFileSync(path.join(bin, 'du'), `#!/bin/sh\nprintf '${needKb}\\tobjects\\n'\n`, { mode: 0o755 })
      try { run('./hooks/pre-auto-gc', hub); return true } catch { return false }
    }
    const G = 1024 * 1024
    let held = 0
    for (const total of [8, 30, 256, 926]) {
      for (const free of [0.05, 0.3, 0.6]) {
        for (const need of [0.05, 2, 10]) {
          const d = { totalBytes: total * GiB, freeBytes: Math.round(total * G * free) * 1024 }
          const want = d.freeBytes - need * GiB >= repackFloor(need * GiB, d, true)
          expect(says(Math.round(need * G), total * G, Math.round(total * G * free)), `${need} GiB on ${total} GiB, ${free} free`).toBe(want)
          if (!want) held++
        }
      }
    }
    expect(held).toBeGreaterThan(5)
    // A size it cannot read refuses nothing.
    df('-', '-')
    expect(() => run('./hooks/pre-auto-gc', hub)).not.toThrow()
  })

  it('a push puts the hook in place first, and leaves a hook someone else wrote', async () => {
    df(1_000_000, 900_000)
    const before = packs(hub).length
    await autoGcHub(hub)
    expect(await ensureHubGcHook(hub)).toBe('ready')
    await vi.waitFor(() => expect(packs(hub).length).toBeLessThan(before), { timeout: 20_000, interval: 100 })
    // It detaches: let it end before its folder goes.
    await vi.waitFor(() => expect(fs.existsSync(path.join(hub, 'gc.pid'))).toBe(false), { timeout: 20_000, interval: 100 })
    fs.writeFileSync(path.join(hub, 'hooks', 'pre-auto-gc'), '#!/bin/sh\nexit 0\n')
    expect(await ensureHubGcHook(hub)).toBe('custom')
    expect(fs.readFileSync(path.join(hub, 'hooks', 'pre-auto-gc'), 'utf-8')).toBe('#!/bin/sh\nexit 0\n')
  })
})

describe('guard: every git command that packs a repo asks for room', () => {
  /** Where each one is, how many, and what asks (or why it need not). A new one fails until it is here with its answer. */
  const PACKERS: Record<string, { calls: number; asks: string; script?: true }> = {
    'src/integrations/git-maintenance.ts': { calls: 1, asks: 'reserveForRepack' },
    // The loose repack, and its pieces (each sized by the free space read before it).
    'src/integrations/git-loose-space.ts': { calls: 2, asks: 'reserveForRepack' },
    'src/integrations/git-hub-gc.ts': { calls: 1, asks: 'ensureHubGcHook' },
    // What a parked clone borrows, in a pack of its own. The server hands in reserveForRepack (in-process-daemon.ts).
    'src/providers/task-dir-park.ts': { calls: 1, asks: 'roomToPack' },
    // A shell script run on another host, where reserveForRepack cannot: it reads that disk itself before it
    // writes a whole history (tests/core/pods/scripts.test.ts), and its run ends as one group (host-script-core.ts).
    'src/core/pods/scripts.ts': { calls: 1, asks: 'df -Pk "$HOME"', script: true },
    // A pod's stashes, for its copy (tests/core/pods/bucket-scripts.test.ts).
    'src/core/pods/bucket-scripts.ts': { calls: 1, asks: 'df -Pk "$HOME"', script: true },
  }
  /** `git ... gc ...` in a command string, or a quoted argv word. */
  const VERB = '(?:gc|repack|pack-objects|multi-pack-index repack|maintenance run)'
  const COMMAND = new RegExp([
    `(?<!entryTypes: \\[)(['"\`])(?:gc|repack|pack-objects)\\1\\s*[,\\]]`, // an argv word
    `(['"\`])maintenance\\2,\\s*['"\`]run`,
    `\\bgit (?:[^\\n]*\\s)?${VERB}(?=[\\s'"\`]|$)`, // in a command string
    `\\bgit\\w*\\(\\s*['"\`]${VERB}\\b`, // git('gc ...')
    `['"\`]${VERB} -`, // the rest of a command string split over lines
  ].join('|'), 'g')
  const code = (text: string): string => text.split('\n').filter((l) => !/^\s*(\*|\/\/|\/\*)/.test(l)).join('\n')
  const count = (text: string): number => [...code(text).matchAll(COMMAND)].length
  /** A script asks before the first command that packs, whatever options git is given on the way. */
  const asksFirst = (text: string, asks: string): boolean => {
    const at = code(text).indexOf(asks)
    return at > -1 && at < code(text).search(COMMAND)
  }

  it('the matcher sees a command string and an argv, not prose', () => {
    expect(count("git('gc --prune=now', opts)")).toBe(1)
    expect(count("'nice -n 10 git -c a=b repack -d -q'")).toBe(1)
    for (const c of ["execSync('git gc')", "git('gc')", 'git -C "${dir}" gc', "'git fsck && git gc --auto'", "'git --git-dir=x gc'", "gitAsync('repack -a')", "['maintenance', 'run']"]) {
      expect(count(c), c).toBe(1)
    }
    expect(count("spawn('git', ['gc', '--auto'])")).toBe(1)
    expect(count(' * then `git gc --prune` runs')).toBe(0)
    expect(count("log.warn('hub gc --auto waits')")).toBe(0)
  })

  it('a script that packs before it asks, or never asks, is seen', () => {
    const pack = 'git -C "$r" -c pack.threads=1 pack-objects --revs > "$o"'
    expect(asksFirst(`if df -Pk "$HOME"; then ${pack}; fi`, 'df -Pk')).toBe(true)
    expect(asksFirst(`${pack}\ndf -Pk "$HOME"`, 'df -Pk')).toBe(false)
    expect(asksFirst(` * df -Pk first\n${pack}`, 'df -Pk')).toBe(false)
    expect(asksFirst(pack, 'df -Pk')).toBe(false)
  })

  it('each runs in a process group that ends as one, so none is left alone when its parent is stopped', () => {
    // git() and gitSafe() kill their direct child only: that left the orphan repack of 2026-12-23.
    for (const [f, p] of Object.entries(PACKERS)) {
      if (p.script) continue
      const text = fs.readFileSync(path.join(ROOT, f), 'utf-8')
      const grouped = [...callsOf(text, 'execGitGroup'), ...callsOf(text, 'execGitArgsGroup'), ...callsOf(text, 'execRepack')]
      // The hub's gc --auto detaches itself; nothing here has a limit that would stop its parent alone.
      // pack-objects starts no git of its own (`repack` and `gc` do): the one child the runner ends is the writer.
      const own = f.endsWith('git-hub-gc.ts') ? callsOf(text, 'spawn') : f.endsWith('task-dir-park.ts') ? callsOf(text, 'git').filter((c) => c.includes("'pack-objects'")) : []
      expect(count([...grouped, ...own].join('\n')), f).toBe(p.calls)
    }
  })

  it('no command outside the list, and each listed file asks', () => {
    const found: Record<string, number> = {}
    const files = execSync("git ls-files -co --exclude-standard src", { cwd: ROOT, encoding: 'utf-8' }).split('\n').filter((f) => /\.(ts|tsx|mts|mjs|js)$/.test(f))
    for (const f of files) {
      if (!fs.existsSync(path.join(ROOT, f))) continue
      const n = count(fs.readFileSync(path.join(ROOT, f), 'utf-8'))
      if (n) found[f] = n
    }
    expect(found).toEqual(Object.fromEntries(Object.entries(PACKERS).map(([f, p]) => [f, p.calls])))
    for (const [f, p] of Object.entries(PACKERS)) {
      const text = fs.readFileSync(path.join(ROOT, f), 'utf-8')
      if (p.script) expect(asksFirst(text, p.asks), `${f} asks before it packs`).toBe(true)
      else expect(callsOf(text, p.asks), f).not.toEqual([])
    }
    expect(callsOf(fs.readFileSync(path.join(ROOT, 'src/providers/in-process-daemon.ts'), 'utf-8'), 'reserveForRepack')).toHaveLength(1)
  })
})
