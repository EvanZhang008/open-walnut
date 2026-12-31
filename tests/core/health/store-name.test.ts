/**
 * The Apple Health store's file says it is the user's personal data, and a store under the old name
 * (health/health.sqlite, which reads as the health monitor's) gets the new one with every row,
 * once, only while nobody else has it open. An older build finds a folder at the old name, never
 * room for an empty store. Rows are made up.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-health-store-name'))
let follower = false
vi.mock('../../../src/core/server-role.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../src/core/server-role.js')>(), isFollower: () => follower,
}))

import Database from '../../../src/lib/sqlite.js'
import { closeHealthDb, getHealthDb, getMeta, healthDbPath, healthDir, healthStoreExists, setMeta } from '../../../src/core/health/db.js'
import { ingestHealthSync } from '../../../src/core/health/ingest.js'
import { deleteHealthData, readHealthSettings, updateHealthSettings } from '../../../src/core/health/settings.js'
import { drainMaterializeQueue, resetMaterializeQueue } from '../../../src/core/health/materialize.js'
import { bucketBatch } from './fixtures.js'

const NEW = path.join(healthDir(), 'personal-apple-health.sqlite')
const OLD = path.join(healthDir(), 'health.sqlite')
/** Five made-up hours of 100 steps each. */
const STEPS = [0, 1, 2, 3, 4].map((h) => ({ start: `2030-01-01T0${h}:00:00Z`, intervalSec: 3600, sum: 100 }))
const sync = (storeId?: string) => ingestHealthSync(bucketBatch('steps', STEPS, storeId ? { storeId } : {}), { now: Date.parse('2030-01-01T12:00:00Z') })
const rows = (): number => (getHealthDb().prepare('SELECT COUNT(*) AS n FROM buckets').get() as { n: number }).n
const wipe = (): void => { resetMaterializeQueue(); closeHealthDb(); fs.rmSync(healthDir(), { recursive: true, force: true }) }

/** What an older build left: a synced store with settings, under the old name; its store id. */
async function oldStore(): Promise<string> {
  expect(sync().status).toBe(200)
  updateHealthSettings({ preferredUnits: { weight: 'kg' }, paused: false })
  setMeta('mark', 'kept')
  const id = getMeta('storeId')!
  // The recompute a sync queues would open the store again behind the test.
  await drainMaterializeQueue()
  closeHealthDb()
  fs.rmSync(OLD, { recursive: true, force: true })
  for (const s of ['', '-wal', '-shm']) if (fs.existsSync(NEW + s)) fs.renameSync(NEW + s, OLD + s)
  return id
}

let child: ChildProcess | null = null
const end = (c: ChildProcess, how: NodeJS.Signals): Promise<unknown> => new Promise((done) => { c.once('exit', done); c.kill(how) })
beforeEach(() => { follower = false; wipe() })
afterEach(async () => {
  const c = child
  child = null
  if (c && c.exitCode === null && c.signalCode === null) await end(c, 'SIGTERM')
})
afterAll(wipe)

/** Another process with the old store open: it commits one row to the WAL, says so, and closes it on SIGTERM. */
async function holdOpen(): Promise<void> {
  const script = path.join(healthDir(), 'holder.ts')
  fs.writeFileSync(script, `
import { Database } from 'bun:sqlite'
const db = new Database(${JSON.stringify(OLD)})
db.exec("PRAGMA journal_mode = WAL; INSERT INTO meta (key, value) VALUES ('late', 'in the wal')")
console.log('open')
setInterval(() => {}, 1000)
process.on('SIGTERM', () => { db.close(); process.exit(0) })
`)
  child = spawn(process.versions.bun ? process.execPath : 'bun', [script], { stdio: ['ignore', 'pipe', 'inherit'] })
  await new Promise<void>((ok, fail) => { child!.stdout!.once('data', () => ok()); child!.once('exit', (code, signal) => fail(new Error(`the holder ended: ${code} ${signal}`))) })
}

describe('the Apple Health store and its name', () => {
  it('a new store is made under the name that says whose it is, beside a signpost to the monitor', () => {
    expect(healthStoreExists()).toBe(false)
    expect(fs.existsSync(healthDir())).toBe(false)
    getHealthDb()
    expect(healthDbPath()).toBe(NEW)
    expect(fs.readdirSync(healthDir()).filter((f) => !/-(wal|shm)$/.test(f)).sort()).toEqual(['health.sqlite', 'personal-apple-health.sqlite'])
    expect(fs.readFileSync(path.join(OLD, 'README.txt'), 'utf8')).toContain('local/health-monitor/')
  })

  it('the first look at an old store renames it: every row, setting and id kept, the phone goes on', async () => {
    const id = await oldStore()
    expect(healthStoreExists()).toBe(true)
    expect(fs.existsSync(NEW)).toBe(true)
    // Placed with the rename, not at the first open: an older build may start next.
    expect(fs.statSync(OLD).isDirectory()).toBe(true)
    expect(rows()).toBe(5)
    expect(getMeta('storeId')).toBe(id)
    expect(getMeta('mark')).toBe('kept')
    expect(readHealthSettings()).toMatchObject({ paused: false })
    expect(getHealthDb().pragma('journal_mode', { simple: true })).toBe('wal')
    expect(fs.statSync(NEW).mode & 0o777).toBe(0o600)
    // A phone that knows this store is not asked to send everything again.
    expect(sync(id).status).toBe(200)
    closeHealthDb()
    expect(rows()).toBe(5)
  })

  it('a sync that opens the store without a look first renames it too', async () => {
    const id = await oldStore()
    expect(sync(id).status).toBe(200)
    expect(fs.existsSync(NEW)).toBe(true)
  })

  it('open elsewhere: used under its old name with every commit, renamed at a later start', async () => {
    await oldStore()
    await holdOpen()
    expect(healthStoreExists()).toBe(true)
    expect(healthDbPath()).toBe(OLD)
    expect(rows()).toBe(5)
    setMeta('mine', 'written meanwhile')
    expect(fs.existsSync(NEW)).toBe(false)
    await end(child!, 'SIGTERM')
    closeHealthDb()
    expect(healthStoreExists()).toBe(true)
    expect(healthDbPath()).toBe(NEW)
    expect([getMeta('late'), getMeta('mine'), rows()]).toEqual(['in the wal', 'written meanwhile', 5])
  })

  it('rows still in the WAL of a process that ended without closing come along', async () => {
    await oldStore()
    await holdOpen()
    await end(child!, 'SIGKILL')
    expect(fs.statSync(`${OLD}-wal`).size).toBeGreaterThan(0)
    expect(healthStoreExists()).toBe(true)
    expect(getMeta('late')).toBe('in the wal')
    expect(fs.existsSync(`${OLD}-wal`)).toBe(false)
  })

  it('an older build on this layout refuses to open instead of starting an empty store', () => {
    getHealthDb()
    closeHealthDb()
    expect(() => new Database(OLD).exec('CREATE TABLE t (a)')).toThrow()
    expect(rows()).toBe(0)
  })

  it('an empty file a guess left at the old name is no store', () => {
    fs.mkdirSync(healthDir(), { recursive: true })
    fs.writeFileSync(OLD, '')
    expect(healthStoreExists()).toBe(false)
    getHealthDb()
    expect(fs.statSync(OLD).isDirectory()).toBe(true)
  })

  it('an empty file a guess left at the new name does not hide the store', async () => {
    await oldStore()
    fs.writeFileSync(NEW, '')
    expect(healthStoreExists()).toBe(true)
    expect(healthDbPath()).toBe(NEW)
    expect(rows()).toBe(5)
  })

  it('a log another store left at the new name is never played into this one', async () => {
    await oldStore()
    for (const side of ['-wal', '-journal']) {
      fs.writeFileSync(NEW + side, 'left over')
      expect(healthStoreExists()).toBe(true)
      expect(healthDbPath()).toBe(OLD)
      fs.rmSync(NEW + side)
    }
    expect(rows()).toBe(5)
    expect(healthDbPath()).toBe(NEW)
  })

  it('a start that stopped after leaving WAL mode, before the rename, is taken up by the next', async () => {
    await oldStore()
    const h = new Database(OLD)
    h.pragma('journal_mode = DELETE')
    h.close()
    expect(healthStoreExists()).toBe(true)
    expect([healthDbPath(), rows()]).toEqual([NEW, 5])
  })

  it('a folder this process may not read is no store and stops nothing', async () => {
    await oldStore()
    const denied = vi.spyOn(fs, 'statSync').mockImplementation(() => { throw Object.assign(new Error('denied'), { code: 'EACCES' }) })
    try { expect(healthStoreExists()).toBe(false) } finally { denied.mockRestore() }
    expect(rows()).toBe(5)
  })

  it('with a store under both names the new one is used and the old one is left as it is', async () => {
    await oldStore()
    fs.copyFileSync(OLD, NEW)
    const before = fs.readFileSync(OLD)
    expect(rows()).toBe(5)
    expect(healthDbPath()).toBe(NEW)
    expect(fs.readFileSync(OLD).equals(before)).toBe(true)
    // "Delete my health data" leaves neither.
    deleteHealthData({})
    expect(rows()).toBe(0)
    expect(fs.statSync(OLD).isDirectory()).toBe(true)
  })

  it('a replica renames nothing', async () => {
    await oldStore()
    follower = true
    healthStoreExists()
    expect(fs.existsSync(OLD)).toBe(true)
    expect(fs.existsSync(NEW)).toBe(false)
  })
})
