/**
 * SQLite's WAL checkpoint runs on a worker thread, never inside a commit on the event loop
 * (src/core/sqlite-wal-checkpoint.ts). 2026-12-04, clouddev at load 213 with its disk 98% full: one
 * COMMIT of the sessions database held the server's loop 107.6 s, the automatic checkpoint inside it
 * waiting on the disk.
 */
import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Database, { setWalCheckpointsOffLoop, walCheckpointsOnLoopFor, walConnectionsNow, type Database as Db } from '../../src/lib/sqlite.js'
import { shmLockHolder, lockProbeAvailable } from '../helpers/sqlite-lock-probe.js'
import { _resetDiskWritesForTesting, diskWritesSince } from '../../src/core/observability/disk-writes.js'
import { checkpointRound, checkpointOffThread, FAILS_BEFORE_FALLBACK, HARD_CAP_FACTOR, startWalCheckpointer, stopWalCheckpointer, VM_PAGE_BYTES, walCheckpointsRunning, walCheckpointStats, walCopyGroups, walFramesPending, walLeftAtOpen, walShmReadersHeld, startWalOverOffLoop, _forgetWalStartOverForTesting } from '../../src/core/sqlite-wal-checkpoint.js'

const dirs: string[] = []
const open: Db[] = []
afterEach(() => {
  stopWalCheckpointer()
  for (const db of open.splice(0)) { try { db.close() } catch { /* closed */ } }
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
})

/** A database opened the way session-db.ts and task-db.ts open theirs. */
function openLikeTheStores(threshold = 100): { db: Db; file: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wal-ckpt-'))
  dirs.push(dir)
  const file = path.join(dir, 'store.sqlite')
  const db = new Database(file)
  open.push(db)
  db.pragma('journal_mode = WAL')
  db.pragma(`wal_autocheckpoint = ${threshold}`)
  db.pragma('synchronous = NORMAL')
  db.exec('CREATE TABLE t (id INTEGER PRIMARY KEY, body TEXT)')
  checkpointedAgo(file, 24 * 3_600_000)
  return { db, file }
}

/** The database file as a checkpoint `ms` ago left it (nothing else writes it in WAL mode). */
function checkpointedAgo(file: string, ms: number): void {
  const at = new Date(Date.now() - ms)
  fs.utimesSync(file, at, at)
}

/** About `pages` pages of rows, in commits of a few pages each. */
function write(db: Db, pages: number): void {
  const ins = db.prepare('INSERT INTO t (body) VALUES (?)')
  const body = 'x'.repeat(3500)
  for (let i = 0; i < pages; i += 4) db.transaction(() => { for (let j = 0; j < 4; j++) ins.run(body) })()
}

const walSize = (file: string) => fs.statSync(`${file}-wal`).size
const sqliteThreshold = (db: Db) => Number(db.pragma('wal_autocheckpoint', { simple: true }))

describe('WAL checkpoints off the event loop', () => {
  it('SQLite\'s own checkpoint keeps the WAL near its threshold: the commits checkpoint on the calling thread', () => {
    const { db, file } = openLikeTheStores(100)
    expect(sqliteThreshold(db)).toBe(100)
    write(db, 600)
    // Reused from its start after each checkpoint inside a commit.
    expect(walSize(file)).toBeLessThan(200 * 4096)
  })

  it('once started, no commit checkpoints: SQLite is told 0, the owner\'s threshold is kept, and the worker checkpoints', async () => {
    const { db, file } = openLikeTheStores(100)
    startWalCheckpointer({ everyMs: 3_600_000 })
    // The connection opened before the start, and its owner's later setting too.
    expect(sqliteThreshold(db)).toBe(0)
    expect(db.walCheckpointPages).toBe(100)
    expect(db.pragma('wal_autocheckpoint = 100', { simple: true })).toBe(100)
    expect(sqliteThreshold(db)).toBe(0)
    write(db, 600)
    // No commit checkpointed: the WAL holds every page written.
    expect(walSize(file)).toBeGreaterThan(500 * 4096)
    const before = walCheckpointStats().runs
    await checkpointRound()
    await expect.poll(() => walCheckpointStats().runs, { timeout: 20_000 }).toBe(before + 1)
    // Every frame went into the database file: the next commits reuse the WAL from its start.
    const after = walSize(file)
    write(db, 200)
    expect(walSize(file)).toBe(after)
    expect((db.prepare('SELECT count(*) AS n FROM t').get() as { n: number }).n).toBe(800)
  })

  it('reads the frames not yet checkpointed from the -shm: a round after a full checkpoint starts no worker', async () => {
    const { db, file } = openLikeTheStores(100)
    startWalCheckpointer({ everyMs: 3_600_000 })
    write(db, 300)
    expect(await walFramesPending(file)).toBeGreaterThan(250)
    const before = walCheckpointStats().runs
    await checkpointRound()
    await expect.poll(() => walCheckpointStats().runs, { timeout: 20_000 }).toBe(before + 1)
    expect(await walFramesPending(file)).toBe(0)
    // The -wal kept its size; nothing is left to copy, so the rounds leave it alone.
    // A round starts its worker before it returns: none running after it means it started none.
    for (let i = 0; i < 5; i++) { await checkpointRound(); expect(walCheckpointsRunning()).toBe(0) }
    expect(walCheckpointStats().runs).toBe(before + 1)
  })

  // 2026-12-05: walFramesPending opened and closed the -shm every round, and POSIX drops every lock a
  // process holds on a file when it closes any descriptor of it. SQLite's lock was gone, the next
  // process to open the database truncated the -shm, and the server died of SIGBUS three times.
  it.runIf(lockProbeAvailable())('reading the -shm and checkpointing keep SQLite\'s own locks on it', async () => {
    const { db, file } = openLikeTheStores(100)
    startWalCheckpointer({ everyMs: 3_600_000 })
    write(db, 300)
    expect(shmLockHolder(file)).toBe(process.pid)
    expect(await walFramesPending(file)).toBeGreaterThan(250)
    expect(shmLockHolder(file)).toBe(process.pid)
    const before = walCheckpointStats().runs
    await checkpointRound()
    await expect.poll(() => walCheckpointStats().runs, { timeout: 20_000 }).toBe(before + 1)
    for (let i = 0; i < 3; i++) await checkpointRound()
    expect(shmLockHolder(file)).toBe(process.pid)
    write(db, 20)
    expect(shmLockHolder(file)).toBe(process.pid)
  })

  it.runIf(lockProbeAvailable())('a -shm made again is read anew, and one gone from disk is let go', async () => {
    const { db, file } = openLikeTheStores(100)
    startWalCheckpointer({ everyMs: 3_600_000 })
    write(db, 300)
    expect(await walFramesPending(file)).toBeGreaterThan(250)
    db.close()
    open.splice(open.indexOf(db), 1)
    // The last connection gone, SQLite removes the -shm; a -shm still there keeps its handle.
    await checkpointRound()
    expect(walShmReadersHeld().includes(file)).toBe(fs.existsSync(`${file}-shm`))
    const again = new Database(file)
    open.push(again)
    again.pragma('journal_mode = WAL')
    again.pragma('wal_autocheckpoint = 100')
    write(again, 40)
    const frames = await walFramesPending(file)
    expect(frames).toBeGreaterThan(30)
    expect(shmLockHolder(file)).toBe(process.pid)
  })

  it('a file whose checkpoints off the loop keep failing goes back to SQLite\'s own, a connection opened later too', async () => {
    const { db, file } = openLikeTheStores(100)
    startWalCheckpointer({ everyMs: 3_600_000 })
    write(db, 300)
    // The worker opens the file by its path (create: false): gone, every checkpoint there fails.
    fs.renameSync(file, `${file}.away`)
    const failures = walCheckpointStats().failures
    for (let i = 0; i < FAILS_BEFORE_FALLBACK; i++) {
      await checkpointRound()
      await expect.poll(() => walCheckpointStats().failures, { timeout: 20_000 }).toBe(failures + i + 1)
    }
    expect(sqliteThreshold(db)).toBe(100)
    expect(db.walCheckpointPages).toBeNull()
    fs.renameSync(`${file}.away`, file)
    const again = new Database(file)
    open.push(again)
    again.pragma('journal_mode = WAL')
    expect(sqliteThreshold(again)).toBe(1000)
    expect(again.walCheckpointPages).toBeNull()
  })

  it('a file put back on SQLite\'s own checkpoint stays there for a connection opened later', () => {
    startWalCheckpointer({ everyMs: 3_600_000 })
    const { db, file } = openLikeTheStores(100)
    walCheckpointsOnLoopFor(file)
    expect(sqliteThreshold(db)).toBe(100)
    const again = new Database(file)
    open.push(again)
    again.pragma('journal_mode = WAL')
    expect(again.walCheckpointPages).toBeNull()
  })

  it('a connection opened after the start checkpoints off the loop too, at the threshold its owner sets', () => {
    startWalCheckpointer({ everyMs: 3_600_000 })
    const { db } = openLikeTheStores(1000)
    expect(sqliteThreshold(db)).toBe(0)
    expect(db.walCheckpointPages).toBe(1000)
    expect(walConnectionsNow()).toContain(db)
  })

  it('each round notes what the database wrote since the round before, for the disk-write ledger', async () => {
    // 2026-12-09: 89 GiB written in a day and nothing said which database took how much.
    _resetDiskWritesForTesting()
    const { db } = openLikeTheStores(100_000)
    startWalCheckpointer({ everyMs: 3_600_000 })
    const mine = () => diskWritesSince().find((r) => r.kind.endsWith('store.sqlite'))
    // The first round only reads where the WAL stands.
    await checkpointRound()
    expect(mine()).toBeUndefined()
    write(db, 40)
    await checkpointRound()
    // About 40 pages of rows, each frame its page and a 24-byte header; a few more for the tree.
    expect(mine()!.bytes).toBeGreaterThanOrEqual(40 * (4096 + 24))
    expect(mine()!.bytes).toBeLessThan(80 * (4096 + 24))
    const after = mine()!.bytes
    // Nothing written since: nothing noted.
    await checkpointRound()
    expect(mine()!.bytes).toBe(after)
  })

  // 2026-12-11: one checkpoint per 1000 frames copied the sessions database's hot pages again every
  // few minutes (3880 frames in 15 minutes over 199 distinct 16 KB groups), and on Apple silicon each
  // 4 KB page copied costs a 16 KB memory page. Spaced, a page changed many times is copied once.
  it('a WAL past its threshold waits out the gap after a full checkpoint; one at its hard cap does not', async () => {
    const { db, file } = openLikeTheStores(100)
    startWalCheckpointer({ everyMs: 3_600_000, gapMs: 3_600_000 })
    write(db, 200)
    // Its last checkpoint was long ago: this one does not wait.
    const before = walCheckpointStats().runs
    await checkpointRound()
    await expect.poll(() => walCheckpointStats().runs, { timeout: 20_000 }).toBe(before + 1)
    expect(await walFramesPending(file)).toBe(0)
    // Past the threshold again, inside the gap: left alone, round after round.
    write(db, 200)
    expect(await walFramesPending(file)).toBeGreaterThan(100)
    for (let i = 0; i < 3; i++) { await checkpointRound(); expect(walCheckpointsRunning()).toBe(0) }
    expect(walCheckpointStats().runs).toBe(before + 1)
    // At the hard cap the gap gives way, so the WAL never grows without end.
    write(db, 100 * HARD_CAP_FACTOR)
    expect(await walFramesPending(file)).toBeGreaterThanOrEqual(100 * HARD_CAP_FACTOR)
    await checkpointRound()
    await expect.poll(() => walCheckpointStats().runs, { timeout: 20_000 }).toBe(before + 2)
    expect(await walFramesPending(file)).toBe(0)
  })

  it('the gap runs across a restart: a file the last server checkpointed a moment ago waits, one it left long ago does not', async () => {
    const { db, file } = openLikeTheStores(100)
    // The last server's checkpoint, ten minutes ago; this one starts with a WAL past its threshold.
    checkpointedAgo(file, 600_000)
    startWalCheckpointer({ everyMs: 3_600_000, gapMs: 3_600_000 })
    write(db, 200)
    expect(await walFramesPending(file)).toBeGreaterThan(100)
    const before = walCheckpointStats().runs
    for (let i = 0; i < 3; i++) { await checkpointRound(); expect(walCheckpointsRunning()).toBe(0) }
    expect(walCheckpointStats().runs).toBe(before)
    // A restart later, the file's time is over the gap: the first round checkpoints.
    stopWalCheckpointer()
    checkpointedAgo(file, 3_700_000)
    startWalCheckpointer({ everyMs: 3_600_000, gapMs: 3_600_000 })
    await checkpointRound()
    await expect.poll(() => walCheckpointStats().runs, { timeout: 20_000 }).toBe(before + 1)
    expect(await walFramesPending(file)).toBe(0)
  })

  it('a file whose time is ahead of the clock does not wait', async () => {
    const { db, file } = openLikeTheStores(100)
    checkpointedAgo(file, -3_600_000)
    startWalCheckpointer({ everyMs: 3_600_000, gapMs: 3_600_000 })
    write(db, 200)
    const before = walCheckpointStats().runs
    await checkpointRound()
    await expect.poll(() => walCheckpointStats().runs, { timeout: 20_000 }).toBe(before + 1)
  })

  it('the gap counts from the last full checkpoint: once it is up, the next round checkpoints', async () => {
    const { db, file } = openLikeTheStores(100)
    startWalCheckpointer({ everyMs: 3_600_000, gapMs: 50 })
    write(db, 200)
    const before = walCheckpointStats().runs
    await checkpointRound()
    await expect.poll(() => walCheckpointStats().runs, { timeout: 20_000 }).toBe(before + 1)
    write(db, 200)
    await expect.poll(async () => { await checkpointRound(); return walCheckpointStats().runs }, { timeout: 20_000 }).toBe(before + 2)
    expect(await walFramesPending(file)).toBe(0)
  })

  it('a checkpoint\'s copy is counted by the distinct memory pages it writes, never by its frames', async () => {
    // One row changed in 300 commits: 300 frames or more, all of them a few pages of the file.
    _resetDiskWritesForTesting()
    const { db, file } = openLikeTheStores(100)
    db.prepare('INSERT INTO t (id, body) VALUES (1, ?)').run('a')
    startWalCheckpointer({ everyMs: 3_600_000 })
    await checkpointRound()
    const framesAtFirst = (await walFramesPending(file))!
    const upd = db.prepare('UPDATE t SET body = ? WHERE id = 1')
    for (let i = 0; i < 300; i++) upd.run(`b${i}`)
    const frames = (await walFramesPending(file))!
    expect(frames).toBeGreaterThanOrEqual(300)
    const pageSize = Number(db.pragma('page_size', { simple: true }))
    const groups = await walCopyGroups(file, 0, frames, pageSize)
    expect(groups).toBeGreaterThan(0)
    expect(groups).toBeLessThanOrEqual(3)
    // The WAL's bytes and the copies are named apart; the two together are the file's.
    const mine = () => diskWritesSince().filter((r) => /store\.sqlite(-copy)?$/.test(r.kind)).reduce((n, r) => n + r.bytes, 0)
    const walOnly = mine()
    const before = walCheckpointStats().runs
    await checkpointRound()
    await expect.poll(() => walCheckpointStats().runs, { timeout: 20_000 }).toBe(before + 1)
    // The round notes the WAL's new frames 1:1, and the copy its groups at a memory page each:
    // a few memory pages, where counting its 300 frames would be over a megabyte.
    expect(await walFramesPending(file)).toBe(0)
    const walPart = (frames - framesAtFirst) * (pageSize + 24)
    const copy = mine() - walOnly - walPart
    expect(copy).toBeGreaterThan(0)
    expect(copy).toBeLessThanOrEqual((groups as number) * VM_PAGE_BYTES)
    expect(copy % VM_PAGE_BYTES).toBe(0)
    expect(diskWritesSince().find((r) => r.kind.endsWith('store.sqlite-copy'))?.bytes).toBe(copy)
  })

  it('the page numbers are read across the wal-index\'s blocks (4062 frames in the first, 4096 after)', async () => {
    const { db, file } = openLikeTheStores(100_000)
    db.prepare('INSERT INTO t (id, body) VALUES (1, ?)').run('a')
    const upd = db.prepare('UPDATE t SET body = ? WHERE id = 1')
    for (let i = 0; i < 4500; i++) upd.run(`b${i}`)
    // A fresh run of rows after it: new pages, one after another.
    write(db, 64)
    const frames = (await walFramesPending(file))!
    expect(frames).toBeGreaterThan(4062 + 64)
    const pageSize = Number(db.pragma('page_size', { simple: true }))
    const perGroup = Math.max(1, VM_PAGE_BYTES / pageSize)
    // The 4500 commits of one row: its few pages, in the first block and the second alike.
    expect(await walCopyGroups(file, 0, 4500, pageSize)).toBeLessThanOrEqual(3)
    expect(await walCopyGroups(file, 4062, 4500, pageSize)).toBeLessThanOrEqual(3)
    // The new rows' pages lie together: about one group per memory page of them.
    const fresh = (await walCopyGroups(file, frames - 64, frames, pageSize))!
    expect(fresh).toBeGreaterThanOrEqual(Math.floor(40 / perGroup))
    expect(fresh).toBeLessThanOrEqual(Math.ceil(64 / perGroup) + 4)
  })

  it('a round leaves a WAL under its threshold alone', async () => {
    const { db } = openLikeTheStores(1000)
    startWalCheckpointer({ everyMs: 3_600_000 })
    write(db, 40)
    const before = walCheckpointStats().runs
    await checkpointRound()
    expect(walCheckpointsRunning()).toBe(0)
    expect(walCheckpointStats().runs).toBe(before)
  })

  it('stopping gives SQLite its own checkpoint back at the owner\'s threshold', () => {
    const { db } = openLikeTheStores(250)
    startWalCheckpointer({ everyMs: 3_600_000 })
    expect(sqliteThreshold(db)).toBe(0)
    stopWalCheckpointer()
    expect(sqliteThreshold(db)).toBe(250)
    expect(db.walCheckpointPages).toBeNull()
  })

  it('a checkpoint of a file that is gone fails and says so, never makes the file', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wal-ckpt-'))
    dirs.push(dir)
    const r = await checkpointOffThread(path.join(dir, 'missing.sqlite'))
    expect(r.ok).toBe(false)
    expect(fs.existsSync(path.join(dir, 'missing.sqlite'))).toBe(false)
  })

  it('a read-only or in-memory connection is never registered', () => {
    setWalCheckpointsOffLoop(true)
    const mem = new Database(':memory:')
    open.push(mem)
    mem.pragma('journal_mode = WAL')
    expect(walConnectionsNow()).not.toContain(mem)
    const { file } = openLikeTheStores(100)
    const ro = new Database(file, { readonly: true })
    open.push(ro)
    ro.pragma('journal_mode = WAL')
    expect(walConnectionsNow()).not.toContain(ro)
  })

  it('a stopped server gives SQLite its own checkpoint back, unless its process ends', () => {
    const server = fs.readFileSync(path.join(import.meta.dirname, '..', '..', 'src', 'web', 'server.ts'), 'utf8')
    const stop = server.slice(server.indexOf('export async function stopServer('))
    expect(stop).toMatch(/stopWalCheckpointer\(\{ endsProcess: opts\.endsProcess === true \}\)/)
  })

  it('a WAL a restart left is left at the open too, unless copies are not spaced or it outgrew the rounds', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wal-ckpt-'))
    const file = path.join(dir, 'a.sqlite')
    try {
      expect(walLeftAtOpen(file, 1000, 60_000)).toBe(false)
      fs.writeFileSync(`${file}-wal`, '')
      fs.truncateSync(`${file}-wal`, HARD_CAP_FACTOR * 1000 * 4120)
      expect(walLeftAtOpen(file, 1000, 60_000)).toBe(true)
      expect(walLeftAtOpen(file, 1000, 0)).toBe(false)
      fs.truncateSync(`${file}-wal`, 2 * HARD_CAP_FACTOR * 1000 * 4120)
      expect(walLeftAtOpen(file, 1000, 60_000)).toBe(false)
    } finally { fs.rmSync(dir, { recursive: true, force: true }) }
  })

  it('the server starts the checkpointer at boot', () => {
    const server = fs.readFileSync(path.join(import.meta.dirname, '..', '..', 'src', 'web', 'server.ts'), 'utf8')
    expect(server).toMatch(/startWalCheckpointer\(\)/)
  })
})

describe('a WAL begins again off the loop', () => {
  /** The wal's checkpoint sequence (its header, offset 12): one more each time the WAL begins again. */
  const starts = (file: string) => { const h = Buffer.alloc(16); const fd = fs.openSync(`${file}-wal`, 'r'); fs.readSync(fd, h, 0, 16, 0); fs.closeSync(fd); return h.readUInt32BE(12) }
  const version = (db: Db) => String(db.pragma('data_version', { simple: true }))
  async function fullRound(): Promise<void> {
    const before = walCheckpointStats().runs
    await checkpointRound()
    await expect.poll(() => walCheckpointStats().runs, { timeout: 20_000 }).toBe(before + 1)
    await expect.poll(() => walCheckpointsRunning(), { timeout: 20_000 }).toBe(0)
  }
  afterEach(() => { _forgetWalStartOverForTesting() })

  it('without it, the owner\'s next commit begins the WAL again, on its own thread', async () => {
    const { db, file } = openLikeTheStores(100)
    startWalCheckpointer({ everyMs: 3_600_000 })
    write(db, 300)
    const at = starts(file)
    await fullRound()
    expect(starts(file)).toBe(at)
    write(db, 4)
    expect(starts(file)).toBe(at + 1)
  })

  it('with it, the worker\'s empty commit did: the owner\'s next one finds it begun, and its cache is told no row changed', async () => {
    const { db, file } = openLikeTheStores(100)
    const told: string[][] = []
    startWalOverOffLoop(file, { version: () => version(db), sameRows: (from, to) => { told.push([from, to]) } })
    startWalCheckpointer({ everyMs: 3_600_000 })
    write(db, 300)
    const at = starts(file), from = version(db), before = walCheckpointStats()
    await fullRound()
    expect(starts(file)).toBe(at + 1)
    expect(await walFramesPending(file)).toBe(1)
    write(db, 4)
    expect(starts(file)).toBe(at + 1)
    expect(told).toEqual([[from, version(db)]])
    expect(version(db)).not.toBe(from)
    expect(walCheckpointStats()).toMatchObject({ startedOver: before.startedOver + 1, startedOverAlone: before.startedOverAlone + 1 })
    expect((db.prepare('SELECT count(*) AS n FROM t').get() as { n: number }).n).toBe(304)
    expect(db.pragma('application_id', { simple: true })).toBe(0)
  })

  for (const when of ['before', 'after'] as const) {
    it(`another connection's commit just ${when} the empty one is never taken for it`, async () => {
      const { db, file } = openLikeTheStores(100)
      const other = new Database(file)
      open.push(other)
      const told: string[][] = []
      let asked = 0
      startWalOverOffLoop(file, {
        // Asked once before the empty commit and once after it.
        version: () => {
          asked += 1
          const now = version(db)
          if (asked === (when === 'before' ? 1 : 2)) other.prepare('INSERT INTO t (body) VALUES (?)').run('theirs')
          return now
        },
        sameRows: (from, to) => { told.push([from, to]) },
      })
      startWalCheckpointer({ everyMs: 3_600_000 })
      write(db, 300)
      await fullRound()
      expect(asked).toBe(2)
      expect(told).toEqual([])
    })
  }

  it('a writer that holds the lock then is not waited for: the checkpoint counts, the empty commit does not', async () => {
    const { db, file } = openLikeTheStores(100)
    const told: string[][] = []
    let held = false
    startWalOverOffLoop(file, {
      version: () => { if (!held) { held = true; db.exec('BEGIN IMMEDIATE') } return '1' },
      sameRows: (from, to) => { told.push([from, to]) },
    })
    startWalCheckpointer({ everyMs: 3_600_000 })
    write(db, 300)
    const before = walCheckpointStats()
    await fullRound()
    db.exec('COMMIT')
    expect(told).toEqual([])
    expect(walCheckpointStats()).toMatchObject({ startOverFailed: before.startOverFailed + 1, failures: before.failures, fellBack: before.fellBack })
    write(db, 4)
    expect(await walFramesPending(file)).toBeGreaterThan(0)
  })

  it('a checkpoint a reader cut short is followed by no empty commit', async () => {
    const { db, file } = openLikeTheStores(100)
    let asked = 0
    startWalOverOffLoop(file, { version: () => { asked += 1; return '1' }, sameRows: () => {} })
    startWalCheckpointer({ everyMs: 3_600_000 })
    write(db, 200)
    const reader = new Database(file)
    open.push(reader)
    reader.exec('BEGIN')
    reader.prepare('SELECT count(*) AS n FROM t').get()
    write(db, 200)
    await fullRound()
    expect(asked).toBe(0)
    reader.exec('COMMIT')
  })

  it('a deadline during the empty commit leaves the checkpoint done, never a failure', async () => {
    const { db, file } = openLikeTheStores(100)
    startWalCheckpointer({ everyMs: 3_600_000 })
    write(db, 300)
    const r = await checkpointOffThread(file, 2_000, 'PASSIVE', () => new Promise(() => {}))
    expect(r).toMatchObject({ ok: true, busy: 0 })
    expect(await walFramesPending(file)).toBe(0)
  })

  it('a store closed, or rounds stopped, during the checkpoint are asked for no version: that would open the store again', async () => {
    for (const how of ['closed', 'stopped'] as const) {
      const { db, file } = openLikeTheStores(100)
      // Another process's connection: the file and its -shm stay once the store is closed.
      const other = new Database(file, { readonly: true })
      open.push(other)
      other.prepare('SELECT count(*) AS n FROM t').get()
      let asked = 0
      startWalOverOffLoop(file, { version: () => { asked += 1; return '1' }, sameRows: () => {} })
      startWalCheckpointer({ everyMs: 3_600_000 })
      write(db, 300)
      const before = walCheckpointStats().runs
      await checkpointRound()
      if (how === 'closed') { db.close(); open.splice(open.indexOf(db), 1) } else stopWalCheckpointer({ endsProcess: true })
      await expect.poll(() => walCheckpointStats().runs, { timeout: 20_000 }).toBe(before + 1)
      expect(asked, how).toBe(0)
      stopWalCheckpointer()
    }
  })
})
