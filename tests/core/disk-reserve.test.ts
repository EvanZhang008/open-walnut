/**
 * The disk floor for heavy temporary writers (src/core/disk-reserve.ts), on a fake small disk:
 * a writer starts only with the start floor plus its need on top of what the other running writers
 * have yet to write; a writer's line goes with it, a dead writer's line is skipped; the server a
 * launcher hands its line to keeps it; the shell wrapper (scripts/lib/disk-floor.sh) and the
 * TypeScript side read one ledger; a running writer is told to stop under the stop floor.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { diskStopReason, outstandingBytes, readReservations, reserveDisk, startFloorBytes, stopFloorBytes, testRunFloors } from '../../src/core/disk-reserve.js'
import { ephemeralNeedBytes, EPHEMERAL_RUN_BYTES, reserveEphemeralDisk } from '../../src/commands/ephemeral-disk.js'

const GiB = 1024 ** 3
const FLOOR_SH = path.resolve(import.meta.dirname, '../../scripts/lib/disk-floor.sh')

let root: string
let ledger: string
let free: number
const disk = async (): Promise<number> => free
const saved = { start: process.env.DISK_FLOOR_START_GB, stop: process.env.DISK_FLOOR_STOP_GB, gha: process.env.GITHUB_ACTIONS, line: process.env.WALNUT_DISK_FLOOR_ENV }
const kids: ChildProcess[] = []

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-disk-reserve-'))
  ledger = path.join(root, 'ledger')
  // A small fake floor: start with 4 GiB plus the need, stop under 2 GiB.
  process.env.DISK_FLOOR_START_GB = '4'
  process.env.DISK_FLOOR_STOP_GB = '2'
  delete process.env.GITHUB_ACTIONS
})
afterEach(() => {
  for (const k of kids.splice(0)) k.kill('SIGKILL')
  for (const [k, v] of [['DISK_FLOOR_START_GB', saved.start], ['DISK_FLOOR_STOP_GB', saved.stop], ['GITHUB_ACTIONS', saved.gha], ['WALNUT_DISK_FLOOR_ENV', saved.line]] as const) {
    if (v === undefined) delete process.env[k]; else process.env[k] = v
  }
  fs.rmSync(root, { recursive: true, force: true })
})

/** A process that stays alive until the test ends: another writer's pid. */
function otherWriter(): number {
  const k = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
  kids.push(k)
  return k.pid!
}

/** Ends the other writers and waits until each is gone. */
async function endWriters(): Promise<void> {
  await Promise.all(kids.splice(0).map((k) => new Promise((done) => {
    if (k.exitCode !== null || k.signalCode !== null) return done(null)
    k.once('exit', done)
    k.kill('SIGKILL')
  })))
}

const reserve = (needGb: number, label: string, extra: { pid?: number } = {}) =>
  reserveDisk({ path: root, needBytes: needGb * GiB, label, freeBytes: disk, dir: ledger, ...extra })

describe("a machine's own disk line for its test runs (disk-floor.env)", () => {
  const setLine = (text: string): void => {
    process.env.WALNUT_DISK_FLOOR_ENV = path.join(root, 'disk-floor.env')
    fs.writeFileSync(process.env.WALNUT_DISK_FLOOR_ENV, text)
    delete process.env.DISK_FLOOR_START_GB
    delete process.env.DISK_FLOOR_STOP_GB
  }
  const sh = (args: string[], freeGb: number) => {
    fs.writeFileSync(path.join(root, 'free'), String(freeGb * 1024))
    return spawnSync('bash', [FLOOR_SH, ...args, '--path', root], { encoding: 'utf8', env: { ...process.env, DISK_FLOOR_FREE_MIB_FILE: path.join(root, 'free'), WALNUT_DISK_RESERVE_DIR: ledger } })
  }

  it('moves the scripts and the test servers to it, and no writer the product needs', () => {
    setLine('# this machine\nDISK_FLOOR_START_GB=28\nDISK_FLOOR_STOP_GB=27\n')
    expect(testRunFloors()).toEqual({ startBytes: 28 * GiB, stopBytes: 27 * GiB })
    expect([startFloorBytes(), stopFloorBytes()]).toEqual([13 * GiB, 11 * GiB])
    expect([sh(['--check', '--need-gb', '2'], 29).status, sh(['--check', '--need-gb', '2'], 30).status]).toEqual([75, 0])
    expect([sh(['--stop-check'], 26).status, sh(['--stop-check'], 27).status]).toEqual([75, 0])
  })

  it('gives way to the environment, and changes nothing when it is missing or no number', () => {
    setLine('DISK_FLOOR_START_GB=$(touch ran)\nDISK_FLOOR_STOP_GB=x\n')
    expect(testRunFloors()).toEqual({ startBytes: 13 * GiB, stopBytes: 11 * GiB })
    expect([sh(['--check'], 12).status, sh(['--check'], 13).status, sh(['--stop-check'], 11).status]).toEqual([75, 0, 0])
    setLine('DISK_FLOOR_START_GB=28\nDISK_FLOOR_STOP_GB=28\n')
    process.env.DISK_FLOOR_START_GB = '5'
    process.env.DISK_FLOOR_STOP_GB = '3'
    expect(testRunFloors()).toEqual({ startBytes: 5 * GiB, stopBytes: 3 * GiB })
    expect([sh(['--check'], 5).status, sh(['--stop-check'], 3).status]).toEqual([0, 0])
  })

  it('refuses a test server on a copy of the data under it', async () => {
    setLine('DISK_FLOOR_START_GB=1000000\nDISK_FLOOR_STOP_GB=28\n')
    expect(await reserveEphemeralDisk(root, root)).toMatchObject({ ok: false, reason: expect.stringContaining('a run needs 1000000.0 GiB plus') })
  })
})

describe('a heavy temporary writer reserves its room under the disk floor', () => {
  it('starts with the floor plus its need, and is refused one byte short, with the reason', async () => {
    free = 7 * GiB
    const ok = await reserve(3, 'writer A')
    expect(ok.ok).toBe(true)
    if (ok.ok) await ok.reservation.release()
    free = 7 * GiB - 1
    const no = await reserve(3, 'writer A')
    expect(no).toMatchObject({ ok: false, reason: expect.stringMatching(/^writer A did not start: this disk has 7\.0 GiB free, and a run needs 4\.0 GiB plus the 3\.0 GiB it writes/) })
    expect(fs.readdirSync(ledger).filter((n) => n.endsWith('.res'))).toEqual([])
  })

  it('counts what another running writer has yet to write, less what the disk already lost to it', async () => {
    free = 12 * GiB
    const a = await reserve(5, 'writer A', { pid: otherWriter() })
    expect(a.ok).toBe(true)
    // 12 free, A still holds 5: 7 left, under the 4 + 4 writer B needs.
    expect(await reserve(4, 'writer B')).toMatchObject({ ok: false, reason: expect.stringMatching(/writer A holds 5\.0 GiB of it/) })
    // A wrote 3 of its 5: the disk shows it, and A holds only the 2 it has left.
    free = 9 * GiB
    const [line] = await readReservations(ledger)
    expect(outstandingBytes(line, free)).toBe(2 * GiB)
    const b = await reserve(3, 'writer B')
    expect(b.ok).toBe(true)
  })

  it('a writer that ended, or died without a word, holds nothing, and its line goes', async () => {
    free = 8 * GiB
    const a = await reserve(4, 'writer A')
    expect(a.ok).toBe(true)
    if (a.ok) await a.reservation.release()
    expect(await readReservations(ledger)).toEqual([])
    // A killed writer: its pid is gone, its line stays on disk until a reader sees that.
    const k = spawn(process.execPath, ['-e', ''], { stdio: 'ignore' })
    await new Promise((r) => k.on('exit', r))
    expect((await reserve(4, 'killed writer', { pid: k.pid! })).ok).toBe(true)
    expect(fs.readdirSync(ledger).filter((n) => n.endsWith('.res'))).toHaveLength(1)
    expect(await readReservations(ledger)).toEqual([])
    expect(fs.readdirSync(ledger).filter((n) => n.endsWith('.res'))).toEqual([])
    expect((await reserve(4, 'writer B')).ok).toBe(true)
  })

  it('a line whose pid now names a process that started after it (a pid reused) holds nothing', async () => {
    free = 8 * GiB
    const later = otherWriter()
    fs.mkdirSync(ledger, { recursive: true })
    // Written ten minutes ago by a writer that is gone; its pid is the live process started just now.
    fs.writeFileSync(path.join(ledger, `${later}.x.res`), [later, 4 * GiB, 8 * GiB, 0, Date.now() - 10 * 60_000, 'a drill killed long ago'].join('\t') + '\n')
    expect(await readReservations(ledger)).toEqual([])
    expect((await reserve(4, 'writer B')).ok).toBe(true)
  })

  it('writers that start together take turns: of four that each fit alone, only the one that fits with the others goes', async () => {
    free = 9 * GiB
    const kidsPids = [otherWriter(), otherWriter(), otherWriter(), otherWriter()]
    const got = await Promise.all(kidsPids.map((pid, i) => reserve(4, `writer ${i}`, { pid })))
    expect(got.filter((g) => g.ok)).toHaveLength(1)
    expect(await readReservations(ledger)).toHaveLength(1)
  })

  it('a launcher hands its line to the server it started: it outlives the launcher, and goes with the server', async () => {
    free = 10 * GiB
    const a = await reserve(5, 'a test server')
    expect(a.ok).toBe(true)
    if (!a.ok) return
    const server = otherWriter()
    await a.reservation.handTo(server)
    const lines = await readReservations(ledger)
    expect(lines.map((l) => [l.pid, l.needBytes, l.label])).toEqual([[server, 5 * GiB, 'a test server']])
    await endWriters()
    expect(await readReservations(ledger)).toEqual([])
  })

  it('tells a running writer to stop once the disk falls under the stop floor', async () => {
    free = 3 * GiB
    expect(await diskStopReason(root, 'writer A', disk)).toBeNull()
    free = 2 * GiB - 1
    expect(await diskStopReason(root, 'writer A', disk)).toMatch(/^writer A was stopped: the disk fell to 2\.0 GiB free while it ran, under the 2\.0 GiB floor/)
    // A disk that cannot be read stops nothing.
    expect(await diskStopReason(root, 'writer A', async () => null)).toBeNull()
  })

  it("a CI runner nobody works on has no floor on its own disk, and a disk handed in is judged there too", async () => {
    process.env.GITHUB_ACTIONS = 'true'
    // Its own disk (no reading handed in): never refused, no line, no stop.
    const own = await reserveDisk({ path: root, needBytes: 1024 * 1024 * GiB, label: 'writer A', dir: ledger })
    expect(own.ok).toBe(true)
    expect(fs.existsSync(ledger)).toBe(false)
    expect(await diskStopReason(root, 'writer A')).toBeNull()
    // A stand-in disk: the floor holds as anywhere.
    free = 1
    expect(await reserve(50, 'writer A')).toMatchObject({ ok: false, reason: expect.stringMatching(/^writer A did not start/) })
    expect(await diskStopReason(root, 'writer A', disk)).toMatch(/^writer A was stopped/)
  })
})

describe('the shell wrapper and Walnut read one ledger', () => {
  const sh = (args: string[], env: Record<string, string>) =>
    spawnSync('bash', [FLOOR_SH, ...args], { encoding: 'utf8', env: { ...process.env, WALNUT_DISK_RESERVE_DIR: ledger, DISK_FLOOR_START_GB: '4', DISK_FLOOR_STOP_GB: '2', DISK_FLOOR_MEM_GB: '0', ...env } })

  it("a run under disk-floor.sh holds its need against Walnut's writers while it runs, and lets go when it ends", async () => {
    const freeFile = path.join(root, 'free-mib')
    fs.writeFileSync(freeFile, String(12 * 1024))
    free = 12 * GiB
    const run = spawn('bash', [FLOOR_SH, '--need-gb', '5', '--label', 'a recording', '--path', root, '--', 'sleep', '30'], {
      stdio: 'ignore', env: { ...process.env, WALNUT_DISK_RESERVE_DIR: ledger, DISK_FLOOR_FREE_MIB_FILE: freeFile, DISK_FLOOR_START_GB: '4', DISK_FLOOR_STOP_GB: '2', DISK_FLOOR_MEM_GB: '0' },
    })
    kids.push(run)
    await vi.waitFor(async () => expect(await readReservations(ledger)).toHaveLength(1), { timeout: 10_000, interval: 50 })
    const [line] = await readReservations(ledger)
    expect(line).toMatchObject({ pid: run.pid, needBytes: 5 * GiB, startFreeBytes: 12 * GiB, label: 'a recording' })
    expect(await reserve(4, 'the restore drill')).toMatchObject({ ok: false, reason: expect.stringMatching(/a recording holds 5\.0 GiB/) })
    run.kill('SIGTERM')
    await new Promise((r) => run.on('exit', r))
    expect(fs.readdirSync(ledger).filter((n) => n.endsWith('.res'))).toEqual([])
    expect((await reserve(4, 'the restore drill')).ok).toBe(true)
  })

  it('disk-floor.sh skips a line whose pid now names a later process, and a dead one', () => {
    const freeFile = path.join(root, 'free-mib')
    fs.writeFileSync(freeFile, String(10 * 1024))
    fs.mkdirSync(ledger, { recursive: true })
    const later = otherWriter()
    fs.writeFileSync(path.join(ledger, `${later}.x.res`), [later, 5 * GiB, 10 * GiB, 0, Date.now() - 10 * 60_000, 'a drill killed long ago'].join('\t') + '\n')
    fs.writeFileSync(path.join(ledger, '999999.y.res'), [999999, 5 * GiB, 10 * GiB, 0, Date.now(), 'a dead writer'].join('\t') + '\n')
    const r = sh(['--check', '--need-gb', '5', '--label', 'a recording', '--path', root], { DISK_FLOOR_FREE_MIB_FILE: freeFile })
    expect(r.status, r.stderr).toBe(0)
    expect(fs.readdirSync(ledger).filter((n) => n.endsWith('.res'))).toEqual([])
  })

  it("disk-floor.sh refuses a start that Walnut's running writer leaves no room for, and names it", async () => {
    free = 12 * GiB
    const a = await reserve(5, 'the restore drill')
    expect(a.ok).toBe(true)
    const freeFile = path.join(root, 'free-mib')
    fs.writeFileSync(freeFile, String(12 * 1024))
    const r = sh(['--check', '--need-gb', '4', '--label', 'a recording', '--path', root], { DISK_FLOOR_FREE_MIB_FILE: freeFile })
    expect(r.status).toBe(75)
    expect(r.stderr).toMatch(/a recording did not start: this disk has 12\.0 GiB free, and the runs still writing \(the restore drill\) hold 5\.0 GiB of it for what they have yet to write, which leaves 7\.0 GiB, under the 8 GiB/)
    if (a.ok) await a.reservation.release()
    expect(sh(['--check', '--need-gb', '4', '--label', 'a recording', '--path', root], { DISK_FLOOR_FREE_MIB_FILE: freeFile }).status).toBe(0)
  })
})

describe('a deploy holds its room and is never held back', () => {
  it('disk-floor.sh --hold writes a line for the deploy that others count, refuses nothing, and the line goes with the deploy', async () => {
    free = 9 * GiB
    const deploy = otherWriter()
    const r = spawnSync('bash', [FLOOR_SH, '--hold', '--need-gb', '3', '--pid', String(deploy), '--label', 'a deploy of abc', '--path', root], {
      encoding: 'utf8', env: { ...process.env, WALNUT_DISK_RESERVE_DIR: ledger, DISK_FLOOR_FREE_MIB_FILE: path.join(root, 'none'), DISK_FLOOR_START_GB: '4' },
    })
    expect(r.status).toBe(0)
    expect((await readReservations(ledger)).map((l) => [l.pid, l.needBytes, l.label])).toEqual([[deploy, 3 * GiB, 'a deploy of abc']])
    expect(await reserve(3, 'a test server')).toMatchObject({ ok: false, reason: expect.stringMatching(/a deploy of abc holds 3\.0 GiB/) })
    await endWriters()
    expect((await reserve(3, 'a test server')).ok).toBe(true)
  })

  it('deploy-committed.sh holds its room before it builds, and never fails on it', () => {
    const text = fs.readFileSync(path.resolve(import.meta.dirname, '../../scripts/deploy-committed.sh'), 'utf8')
    const hold = text.split('\n').findIndex((l) => /disk-floor\.sh" --hold .*--pid \$\$/.test(l) && /\|\| true\s*$/.test(l))
    const build = text.split('\n').findIndex((l) => /^BUILD="\$\{TMPDIR/.test(l))
    expect(hold).toBeGreaterThan(-1)
    expect(hold).toBeLessThan(build)
  })
})

describe("a test server's expected writes", () => {
  it('are the indexes it builds again from the snapshot plus its run, and the copy itself where the volume cannot clone', () => {
    const MiB = 1024 * 1024
    const home = path.join(root, 'home')
    fs.mkdirSync(path.join(home, 'cache'), { recursive: true })
    fs.mkdirSync(path.join(home, 'notes'))
    fs.writeFileSync(path.join(home, 'search.sqlite'), Buffer.alloc(3 * MiB))
    fs.writeFileSync(path.join(home, 'search.sqlite-wal'), Buffer.alloc(MiB))
    fs.writeFileSync(path.join(home, 'notes-index.sqlite'), Buffer.alloc(2 * MiB))
    // A follower's search index: in cache/, which the snapshot leaves out, so rebuilt too.
    fs.writeFileSync(path.join(home, 'cache', 'search-replica.sqlite'), Buffer.alloc(4 * MiB))
    fs.writeFileSync(path.join(home, 'tasks.sqlite'), Buffer.alloc(5 * MiB))   // a store: cloned, or written whole
    fs.writeFileSync(path.join(home, 'notes', 'a.md'), Buffer.alloc(MiB))       // the tree: cloned, or copied
    expect(ephemeralNeedBytes(home, { clone: true })).toBe(10 * MiB + EPHEMERAL_RUN_BYTES)
    expect(ephemeralNeedBytes(home, { clone: false })).toBe(10 * MiB + EPHEMERAL_RUN_BYTES + MiB + 5 * MiB)
  })
})
