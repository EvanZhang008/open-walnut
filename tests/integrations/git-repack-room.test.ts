/**
 * A git command that writes a repo's packs anew starts only with room for both copies on the disk
 * (2026-12-23: the weekly gc of a 4.9 GiB data repo started with 12 GiB free), it is not forgotten
 * while it waits, and what frees space without rewriting the packs never waits.
 *
 * Real git on made-up repos in a temp WALNUT_HOME; only the disk's numbers are made up.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import crypto from 'node:crypto'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { execSync } from 'node:child_process'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-gitroom-test'))

import {
  DEBRIS_MAX_AGE_MS, WAITING_RECHECK_MS, WAIT_PATIENCE_MS, maintainRepo, maintenanceDue, noteGcWaiting, packDirBytes,
  readLastRun, startGitMaintenance,
} from '../../src/integrations/git-maintenance.js'
import { autoGcHub } from '../../src/integrations/git-hub-gc.js'
import { packBytesToRewrite, reachableBytes, repackFloor, type DiskReading } from '../../src/integrations/git-repack-room.js'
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
  it('counts the packs it replaces: not a kept one, not the debris of a killed git', async () => {
    const all = packBytesToRewrite(gitDir)
    expect(all).toBeGreaterThan(3 * MB)
    await fsp.writeFile(path.join(gitDir, 'objects', 'pack', 'tmp_pack_x'), Buffer.alloc(MB))
    expect(packBytesToRewrite(gitDir)).toBe(all)
    const bigPack = packs().find((n) => fs.statSync(path.join(gitDir, 'objects', 'pack', n)).size > 1.5 * MB)!
    await fsp.writeFile(path.join(gitDir, 'objects', 'pack', bigPack.replace('.pack', '.keep')), '')
    expect(packBytesToRewrite(gitDir)).toBeLessThan(all - 1.9 * MB)
  })

  it('reachableBytes leaves out the branches a gc drops first, and is null where git cannot say', async () => {
    run('git branch backup-20200101 && git checkout -q --orphan fresh && git rm -rfq . && git commit -q --allow-empty -m new && git branch -M fresh main', repo)
    expect(await reachableBytes(repo, [])).toBeGreaterThan(3 * MB)
    expect(await reachableBytes(repo, ['backup-20200101'])).toBeLessThan(10_000)
    expect(await reachableBytes(path.join(WALNUT_HOME, 'nowhere'), [])).toBeNull()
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
    // The loop that must not be: 3 MB of packs, 2 MB free, and only this gc can free more.
    const r = await maintainRepo(repo, { readDisk: disk(2 * MB) })
    expect(r).toMatchObject({ ran: true, reason: 'backup' })
    expect(run('git branch --list backup-*', repo)).toBe('')
  })

  it('a free space that cannot be read refuses nothing', async () => {
    expect((await maintainRepo(repo, { readDisk: async () => null })).ran).toBe(true)
  })

  it("compaction's skipped gc is handed over, and an older wait keeps its start", () => {
    noteGcWaiting(gitDir, 'rewrite', 5)
    noteGcWaiting(gitDir, 'interval', 9)
    expect(readLastRun(gitDir).waiting).toMatchObject({ since: 5, reason: 'rewrite' })
  })

  it('the scheduler looks again in an hour, not in a day', async () => {
    run('git init -q -b main && git config user.email t@t && git config user.name t && git config gc.auto 0', WALNUT_HOME)
    await fsp.writeFile(path.join(WALNUT_HOME, 'x.bin'), crypto.randomBytes(MB))
    run('git add x.bin && git commit -q -m x && git repack -a -d -q', WALNUT_HOME)
    const armed = vi.spyOn(globalThis, 'setTimeout')
    const handle = startGitMaintenance({ startDelayMs: 1, readDisk: FULL })
    try {
      await vi.waitFor(() => expect(armed.mock.calls.map((c) => c[1])).toContain(WAITING_RECHECK_MS), { timeout: 20_000 })
    } finally {
      handle.stop()
      armed.mockRestore()
    }
  })
})

describe('loose objects on a full disk', () => {
  it('are packed in pieces when the pile might not fit twice, and nothing is lost', async () => {
    await maintainRepo(repo, { readDisk: ROOMY })
    for (let i = 0; i < 40; i++) await fsp.writeFile(path.join(repo, `l${i}.bin`), crypto.randomBytes(50_000))
    run('git add -A && git commit -q -m loose', repo)
    expect(looseCount()).toBeGreaterThan(40)
    const clock = readLastRun(gitDir).at
    const before = packs()
    // 2 MB loose, 1 MB free: a plain repack would not fit at its worst.
    const r = await maintainRepo(repo, { pauseSync: true, looseTriggerBytes: 1, readDisk: FULL })
    expect(r.error).toBeUndefined()
    expect(r).toMatchObject({ ran: true, reason: 'loose' })
    expect(looseCount()).toBe(0)
    const added = packs().filter((p) => !before.includes(p))
    expect(added.length).toBeGreaterThan(1)
    // No piece was larger than the free space a piece may take, plus one dir's worth.
    for (const p of added) expect(fs.statSync(path.join(gitDir, 'objects', 'pack', p)).size).toBeLessThan(MB)
    expect(packs()).toEqual(expect.arrayContaining(before))
    expect(run('git fsck --no-progress', repo)).not.toMatch(/missing|error/i)
    expect(readLastRun(gitDir).at).toBe(clock)
  })

  it('stop with what they have when there is no room even for a piece', async () => {
    await maintainRepo(repo, { readDisk: ROOMY })
    await commitBytes('c.bin', 1)
    const loose = looseCount()
    const r = await maintainRepo(repo, { looseTriggerBytes: 1, readDisk: disk(100) })
    expect(r.error).toBeUndefined()
    expect(looseCount()).toBe(loose)
    expect(run('git fsck --no-progress', repo)).not.toMatch(/missing|error/i)
  })
})

describe('the hub after a push', () => {
  it('consolidates with room, and leaves the packs alone without', async () => {
    const hub = path.join(WALNUT_HOME, 'hub.git')
    run(`git clone -q --bare --no-local "${repo}" "${hub}"`, WALNUT_HOME)
    for (let i = 0; i < 9; i++) {
      run(`head -c 200000 /dev/urandom | git hash-object -w --stdin | git pack-objects -q objects/pack/pack && git prune-packed -q`, hub)
    }
    const before = packs(hub)
    expect(before.length).toBeGreaterThan(8)
    expect(await autoGcHub(hub, disk(2 * MB))).toBe('no-room')
    expect(packs(hub)).toEqual(before)
    expect(await autoGcHub(hub, ROOMY)).toBe('started')
    await vi.waitFor(() => expect(packs(hub).length).toBeLessThan(before.length), { timeout: 20_000, interval: 100 })
    // It detaches: let it end before its folder goes.
    await vi.waitFor(() => expect(fs.existsSync(path.join(hub, 'gc.pid'))).toBe(false), { timeout: 20_000, interval: 100 })
    expect(packDirBytes(hub)).toBeGreaterThan(0)
  })
})

describe('guard: every git command that packs a repo asks for room', () => {
  /** Where each one is, how many, and what asks (or why it need not). A new one fails until it is here with its answer. */
  const PACKERS: Record<string, { calls: number; asks: RegExp }> = {
    'src/integrations/git-maintenance.ts': { calls: 1, asks: /reserveForRepack\(/ },
    // The loose repack, and its pieces (each sized by the free space read before it).
    'src/integrations/git-loose-space.ts': { calls: 2, asks: /reserveForRepack\(/ },
    'src/integrations/git-compaction.ts': { calls: 1, asks: /reserveForRepack\(/ },
    'src/integrations/git-hub-gc.ts': { calls: 1, asks: /repackFloor\(/ },
  }
  /** `git ... gc ...` in a command string, or a quoted argv word. */
  const COMMAND = /(['"`])(?:gc|repack|pack-objects)\1\s*[,\]]|['"`](?:nice -n \d+ )?(?:git )?(?:-[cC] \S+ )*(?:gc|repack|pack-objects)(?= -|['"`])|\bmulti-pack-index repack\b|\bmaintenance run\b/g
  const count = (text: string): number => [...text.split('\n').filter((l) => !/^\s*(\*|\/\/|\/\*)/.test(l)).join('\n').matchAll(COMMAND)].length

  it('the matcher sees a command string and an argv, not prose', () => {
    expect(count("git('gc --prune=now', opts)")).toBe(1)
    expect(count("'nice -n 10 git -c a=b repack -d -q'")).toBe(1)
    expect(count("spawn('git', ['gc', '--auto'])")).toBe(1)
    expect(count(' * then `git gc --prune` runs')).toBe(0)
    expect(count("log.warn('hub gc --auto waits')")).toBe(0)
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
    for (const [f, p] of Object.entries(PACKERS)) expect(fs.readFileSync(path.join(ROOT, f), 'utf-8'), f).toMatch(p.asks)
  })

  it("the hub's own systemd timer asks too", () => {
    const unit = /walnut-hub-gc\.service <<UNIT\n([\s\S]*?)\nUNIT/.exec(fs.readFileSync(path.join(ROOT, 'scripts/cloud/setup.sh'), 'utf-8'))![1]!
    const line = /^ExecCondition=\/bin\/sh -c '(.*)'$/m.exec(unit)![1]!.replace(/\\\$\\\$/g, '$').replaceAll('$HUB_REPO', gitDir)
    expect(unit.indexOf('ExecCondition=')).toBeLessThan(unit.indexOf('ExecStart='))
    // The real command on a real folder: this disk holds a 3 MB repo twice.
    execSync(line, { shell: '/bin/sh' })
    // And it says no when the objects are larger than what is free.
    expect(() => execSync(line.replace(/df -Pk "[^"]*"/, 'printf "h\\nd 1 1 1 1 x\\n"'), { shell: '/bin/sh', stdio: 'pipe' })).toThrow()
  })
})
