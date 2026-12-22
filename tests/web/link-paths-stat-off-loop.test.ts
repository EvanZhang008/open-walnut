/**
 * linkPathsStat (src/web/routes/files.ts), behind POST /api/files/exists and the task detail's
 * link pills, asks the disk only through fs/promises: no synchronous fs call holds the server's
 * event loop for each path a request lists. The live server's stall profiles (2026-12-22) caught
 * the old shape on top of its holds: the sandbox's open-database check (assertPathAllowed >
 * sqliteHasOpen > fs.statSync) ran once or twice per path, in the loop over the request's paths.
 *
 * And what it answers is what it answered before, input by input: a file, a missing one, a folder,
 * a Walnut database and its side files (never answered: the file routes refuse them), `..`, a
 * relative path, `~`, and a database this thread has open outside Walnut's home, by its own name,
 * by its side files' names and through a symbolic link to it.
 */
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import express from 'express'
import request from 'supertest'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import Database, { sqliteHasOpen } from '../../src/lib/sqlite.js'
import { WALNUT_HOME } from '../../src/constants.js'

const { filesRouter, linkPathsExist, linkPathsStat } = await import('../../src/web/routes/files.js')

const SYNC = Object.keys(fs).filter((k) => /Sync$/.test(k) && typeof (fs as unknown as Record<string, unknown>)[k] === 'function')

/**
 * Every fs.*Sync call Walnut's own code makes while `fn` runs: the frame that called the spied
 * function is under src/. The stack runs this mock, then the spy's own frame, then that caller.
 * A stack with no spy frame is recorded too, so a spy that stopped telling callers apart fails.
 * Last in the window a canary, sqliteHasOpen (its fileIdOf stats with fs.statSync), must be seen,
 * else the spy sees nothing and every count here would pass: it is checked and left out.
 */
async function syncFsCallsOf(fn: () => Promise<unknown>): Promise<string[]> {
  const calls: string[] = []
  for (const k of SYNC) {
    const orig = (fs as unknown as Record<string, (...a: unknown[]) => unknown>)[k]
    vi.spyOn(fs, k as never).mockImplementation(function (this: unknown, ...a: unknown[]) {
      const stack = (new Error().stack ?? '').split('\n')
      const spy = stack.findIndex((l) => l.includes('tinyspy'))
      const caller = spy < 0 ? '' : stack[spy + 1] ?? ''
      if (spy < 0) calls.push(`${k}(${JSON.stringify(a[0])}) with no spy frame in its stack`)
      else if (/[\\/]src[\\/]/.test(caller) && !/node_modules/.test(caller)) calls.push(`${k}(${JSON.stringify(a[0])}) ${caller.trim()}`)
      return orig.apply(this, a)
    } as never)
  }
  let seen = 0
  try {
    await fn()
    seen = calls.length
    sqliteHasOpen(path.join(tmp, 'canary.db'))
  } finally { vi.restoreAllMocks() }
  expect(calls.slice(seen).some((c) => / at fileIdOf /.test(c)), 'the spy saw the canary\'s fs.statSync (else it sees no call at all)').toBe(true)
  return calls.slice(0, seen)
}

let tmp: string
let walnutDb: string
let openDb: InstanceType<typeof Database>
let openDbFile: string
let openDbLink: string
let closedDbFile: string

beforeAll(async () => {
  tmp = await fsp.realpath(await fsp.mkdtemp(path.join(os.tmpdir(), 'link-stat-off-loop-')))
  await fsp.writeFile(path.join(tmp, 'here.md'), 'x'.repeat(42))
  await fsp.mkdir(path.join(tmp, 'folder'))
  // A database by its name in Walnut's home, and its side files: refused by name, whatever opens them.
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  walnutDb = path.join(WALNUT_HOME, 'link-stat-probe.sqlite')
  for (const f of [walnutDb, `${walnutDb}-wal`, `${walnutDb}-shm`]) await fsp.writeFile(f, 'x')
  // A database this thread has open, outside Walnut's home: refused by its path and by its inode.
  openDbFile = path.join(tmp, 'kept.db')
  openDb = new Database(openDbFile)
  openDb.pragma('journal_mode = WAL')
  openDb.exec('CREATE TABLE IF NOT EXISTS t (x)')
  openDb.prepare('INSERT INTO t VALUES (1)').run()
  openDbLink = path.join(tmp, 'kept-link.db')
  await fsp.symlink(openDbFile, openDbLink)
  // A database file nobody here has open: an ordinary file to this route.
  closedDbFile = path.join(tmp, 'closed.db')
  await fsp.writeFile(closedDbFile, 'x'.repeat(7))
})

afterAll(async () => {
  openDb?.close()
  await fsp.rm(tmp, { recursive: true, force: true })
  for (const f of [walnutDb, `${walnutDb}-wal`, `${walnutDb}-shm`]) await fsp.rm(f, { force: true })
})

afterEach(() => { vi.restoreAllMocks() })

describe('linkPathsStat makes no synchronous fs call', () => {
  it('eight local paths (there, gone, a folder, an open database) cost no fs.*Sync call', async () => {
    const paths = [
      path.join(tmp, 'here.md'), path.join(tmp, 'gone.md'), path.join(tmp, 'folder'), openDbFile,
      `${openDbFile}-wal`, openDbLink, closedDbFile, path.join(tmp, 'gone', 'deeper.md'),
    ]
    // Its modules load once (their load-time reads are not a request's).
    await linkPathsStat([path.join(tmp, 'here.md')], undefined)
    const calls = await syncFsCallsOf(() => linkPathsStat(paths, undefined))
    expect(calls, 'a sync fs call on the link-exists path holds the server loop once per path').toEqual([])
  })
})

describe('linkPathsStat answers what it answered before', () => {
  const home = os.homedir()
  const absentInHome = `~/.link-stat-off-loop-absent-${process.pid}`

  const inputs = () => ({
    here: path.join(tmp, 'here.md'),
    gone: path.join(tmp, 'gone.md'),
    folder: path.join(tmp, 'folder'),
    underFile: path.join(tmp, 'here.md', 'inside.md'),
    walnutDb, walnutWal: `${walnutDb}-wal`, walnutShm: `${walnutDb}-shm`,
    openDb: openDbFile, openWal: `${openDbFile}-wal`, openShm: `${openDbFile}-shm`,
    openLink: openDbLink, openLinkWal: `${openDbLink}-wal`,
    closedDb: closedDbFile,
    dotdot: `${tmp}/folder/../here.md`,
    relative: 'here.md',
    tilde: '~',
    tildeAbsent: absentInHome,
  })

  // Each input's answer, as the code before this change gave it (left out = not answered).
  const expected = () => {
    const i = inputs()
    return {
      exists: { [i.here]: true, [i.gone]: false, [i.folder]: true, [i.underFile]: false, [i.closedDb]: true, [i.tilde]: true, [i.tildeAbsent]: false },
      sizes: { [i.here]: 42, [i.closedDb]: 7 },
    }
  }

  it('each kind of input, eight at a time (the most a request asks)', async () => {
    expect(fs.existsSync(path.join(home, absentInHome.slice(2)))).toBe(false)
    const all = Object.values(inputs())
    const exists: Record<string, boolean> = {}
    const sizes: Record<string, number> = {}
    for (let at = 0; at < all.length; at += 8) {
      const r = await linkPathsStat(all.slice(at, at + 8), undefined)
      Object.assign(exists, r.exists)
      Object.assign(sizes, r.sizes)
    }
    expect({ exists, sizes }).toEqual(expected())
    // linkPathsExist (the task detail, the click's locate) is its `exists`.
    const out: Record<string, boolean> = {}
    for (let at = 0; at < all.length; at += 8) Object.assign(out, await linkPathsExist(all.slice(at, at + 8), undefined))
    expect(out).toEqual(expected().exists)
  })

  it('a Walnut Demo leaves out a path in the person\'s .ssh, by its name or through a link', async () => {
    const saved = { HOME: process.env.HOME, root: process.env.WALNUT_DEMO_ROOT, gen: process.env.WALNUT_DEMO_GENERATION }
    const demoHome = path.join(tmp, 'demo-home')
    await fsp.mkdir(path.join(demoHome, '.ssh'), { recursive: true })
    const key = path.join(demoHome, '.ssh', 'id_probe')
    await fsp.writeFile(key, 'k')
    const keyLink = path.join(tmp, 'key-link')
    await fsp.symlink(key, keyLink)
    const plain = path.join(tmp, 'here.md')
    try {
      process.env.HOME = demoHome
      process.env.WALNUT_DEMO_ROOT = path.join(tmp, 'demo-root')
      process.env.WALNUT_DEMO_GENERATION = '1'
      const paths = [key, keyLink, path.join(demoHome, '.ssh', 'gone'), plain]
      // Once before the count: the passwd entry sshDirs asks for is read once per process and kept.
      await linkPathsStat([plain], undefined)
      let answer: unknown
      const calls = await syncFsCallsOf(async () => { answer = await linkPathsStat(paths, undefined) })
      expect(answer).toEqual({ exists: { [plain]: true }, sizes: { [plain]: 42 } })
      // The Demo's .ssh check (its realpaths) is off the loop too.
      expect(calls, 'a sync fs call on the link-exists path of a Walnut Demo').toEqual([])
    } finally {
      for (const [k, v] of [['HOME', saved.HOME], ['WALNUT_DEMO_ROOT', saved.root], ['WALNUT_DEMO_GENERATION', saved.gen]] as const) {
        if (v === undefined) delete process.env[k]
        else process.env[k] = v
      }
    }
    // Not a Demo: the same key is an ordinary file to this route.
    expect((await linkPathsStat([key], undefined)).exists).toEqual({ [key]: true })
  })

  it('POST /api/files/exists answers the same', async () => {
    const app = express()
    app.use(express.json())
    app.use('/api/files', filesRouter)
    const all = Object.values(inputs())
    const exists: Record<string, boolean> = {}
    const sizes: Record<string, number> = {}
    for (let at = 0; at < all.length; at += 8) {
      const res = await request(app).post('/api/files/exists').send({ paths: all.slice(at, at + 8) })
      expect(res.status).toBe(200)
      Object.assign(exists, res.body.exists)
      Object.assign(sizes, res.body.sizes)
    }
    expect({ exists, sizes }).toEqual(expected())
    // `local` and `__local__` are this machine; past eight paths a request answers the first eight.
    const i = inputs()
    const local = await request(app).post('/api/files/exists').send({ paths: [i.here, i.gone], host: 'local' })
    expect(local.body).toEqual({ exists: { [i.here]: true, [i.gone]: false }, sizes: { [i.here]: 42 } })
    const many = Array.from({ length: 10 }, (_, n) => path.join(tmp, `none-${n}.md`))
    const capped = await request(app).post('/api/files/exists').send({ paths: many, host: '__local__' })
    expect(Object.keys(capped.body.exists).sort()).toEqual(many.slice(0, 8).sort())
  })
})
