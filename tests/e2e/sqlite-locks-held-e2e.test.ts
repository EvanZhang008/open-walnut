/**
 * A running server keeps SQLite's own lock on every WAL database it has open.
 *
 * POSIX drops every fcntl lock a process holds on a file when that process closes ANY descriptor of
 * it. A plain fs open and close of a database or its -shm in the server (a header read, a copy, a
 * hash) leaves SQLite there unlocked: the next process to open the database thinks it is alone,
 * truncates the -shm, and the server dies of SIGBUS. 2026-12-05: the WAL checkpointer read each
 * -shm's header that way every 10 s, and the Mac's server crashed three times in 13 hours.
 *
 * This asks from another process, as a second SQLite would, after boot and after the checkpointer's
 * rounds ran: any new code path that opens one of the server's databases with plain fs on the way
 * fails it, whatever file it lives in.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import type { Server as HttpServer } from 'node:http'
import { createMockConstants } from '../helpers/mock-constants.js'
import { dbLockHolder, lockProbeAvailable, shmLockHolder } from '../helpers/sqlite-lock-probe.js'

vi.mock('../../src/constants.js', () => createMockConstants())

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { addTask } from '../../src/core/task-manager.js'
import { checkpointRound } from '../../src/core/sqlite-wal-checkpoint.js'
import { sqliteHasOpen, walConnectionsNow } from '../../src/lib/sqlite.js'
import { isSqliteFile } from '../../src/core/standby/scan.js'
import { openPinWorker } from '../../src/core/standby/sqlite-pin.js'

let server: HttpServer
let port: number

beforeAll(async () => {
  fs.rmSync(WALNUT_HOME, { recursive: true, force: true })
  server = await startServer({ port: 0, dev: true })
  const addr = server.address()
  port = typeof addr === 'object' && addr ? addr.port : 0
}, 60_000)

afterAll(async () => {
  await stopServer()
  fs.rmSync(WALNUT_HOME, { recursive: true, force: true })
})

/** The WAL databases under the home this server has a writable connection to. */
function serverWalDatabases(): string[] {
  const home = path.resolve(WALNUT_HOME)
  const files = new Set<string>()
  for (const db of walConnectionsNow()) {
    const file = path.resolve(db.name)
    if (file.startsWith(home + path.sep) && fs.existsSync(`${file}-shm`)) files.add(file)
  }
  return [...files].sort()
}

/** The databases, or their -shm, whose lock this process no longer holds, as another process sees it. */
function unlockedOf(dbs: string[]): string[] {
  const out: string[] = []
  for (const f of dbs) {
    const rel = path.relative(WALNUT_HOME, f)
    if (dbLockHolder(f) !== process.pid) out.push(rel)
    if (shmLockHolder(f) !== process.pid) out.push(`${rel}-shm`)
  }
  return out
}

describe.runIf(lockProbeAvailable())('the server keeps SQLite\'s locks on its databases', () => {
  it('every WAL database it has open is still locked by it after boot, writes and the checkpointer\'s rounds', async () => {
    // Writes through the API and the stores: tasks and sessions are in WAL mode.
    const res = await fetch(`http://localhost:${port}/api/config`)
    expect(res.status).toBe(200)
    for (let i = 0; i < 5; i++) await addTask({ title: `Lock check ${i}`, project: 'Quick Start' })
    for (let i = 0; i < 3; i++) await checkpointRound()

    const dbs = serverWalDatabases()
    // The guard must look at something: the task database at least.
    expect(dbs.some((f) => f.endsWith(`${path.sep}tasks.sqlite`))).toBe(true)
    const unlocked = unlockedOf(dbs)
    expect(unlocked, 'databases this server has open whose -shm lock it lost (a plain fs open and close of the file?)').toEqual([])
  }, 60_000)

  it('the paths that read database files by hand leave the server\'s locks alone', async () => {
    const dbs = serverWalDatabases()
    const tasksDb = dbs.find((f) => f.endsWith(`${path.sep}tasks.sqlite`))!
    expect(sqliteHasOpen(tasksDb)).toBe(true)
    expect(sqliteHasOpen(`${tasksDb}-shm`)).toBe(true)
    // The standby's scan tells a database by its header.
    for (const f of dbs) expect(await isSqliteFile(f)).toBe(true)
    // The standby's pin worker opens each database read-only on a worker thread, then closes it.
    const pin = await openPinWorker([tasksDb])
    await pin.pin()
    await pin.close()
    // The file viewer refuses a database the server has open, and its -shm.
    for (const f of [tasksDb, `${tasksDb}-shm`]) {
      const res = await fetch(`http://localhost:${port}/api/file-content?path=${encodeURIComponent(f)}`)
      expect(res.status).toBe(409)
    }
    for (let i = 0; i < 3; i++) await checkpointRound()
    const unlocked = unlockedOf(dbs)
    expect(unlocked).toEqual([])
  }, 60_000)
})
