/**
 * The kept log dir (src/lib/kept-log-dir.ts) and its upkeep (src/core/observability/kept-logs.ts):
 * logs that must outlive a reboot are not in /tmp, what an older release left there is moved in
 * once, and every folder is bounded by age and size.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { chooseKeptLogDir } from '../../../src/lib/kept-log-dir.js'
import { accountKeptDir } from '../../../src/lib/kept-state-dir.js'
import { besideName, prepareKeptFolder, pruneKeptFolder } from '../../../src/core/observability/kept-logs.js'
import { KEPT_LOG_DIR, LOG_DIR, PHONE_LOG_DIR } from '../../../src/constants.js'

const DAY = 24 * 60 * 60 * 1000

describe('chooseKeptLogDir', () => {
  const shared = { dir: '/tmp/open-walnut', explicit: false, fallback: false }

  it('is the XDG state dir for a server with no overrides', () => {
    expect(chooseKeptLogDir({ HOME: '/home/u' }, shared)).toBe('/home/u/.local/state/open-walnut/logs')
    expect(chooseKeptLogDir({ HOME: '/home/u', XDG_STATE_HOME: '/srv/state' }, shared)).toBe('/srv/state/open-walnut/logs')
  })

  it('ignores a relative XDG_STATE_HOME, as the spec says', () => {
    expect(accountKeptDir({ HOME: '/home/u', XDG_STATE_HOME: 'rel/state' }, 'logs')).toBe('/home/u/.local/state/open-walnut/logs')
  })

  it('stays in the log dir of an isolated server, and without a home', () => {
    expect(chooseKeptLogDir({ HOME: '/home/u' }, { dir: '/tmp/iso-1', explicit: true, fallback: false })).toBe('/tmp/iso-1')
    expect(chooseKeptLogDir({}, shared)).toBe('/tmp/open-walnut')
    expect(chooseKeptLogDir({ HOME: 'relative' }, shared)).toBe('/tmp/open-walnut')
  })

  it('this test process is isolated: its phone logs stay in its own log dir', () => {
    expect(KEPT_LOG_DIR).toBe(LOG_DIR)
    expect(PHONE_LOG_DIR).toBe(path.join(LOG_DIR, 'ios-client'))
  })
})

describe('prepareKeptFolder', () => {
  let root: string
  let from: string
  let to: string
  beforeEach(async () => {
    root = await fsp.mkdtemp(path.join(os.tmpdir(), 'kept-logs-'))
    from = path.join(root, 'scratch', 'ios-client')
    to = path.join(root, 'state', 'open-walnut', 'logs', 'ios-client')
  })
  afterEach(async () => { await fsp.rm(root, { recursive: true, force: true }) })

  it('moves an older release\'s files in, keeps their day, and leaves a link in their place', async () => {
    await fsp.mkdir(from, { recursive: true })
    await fsp.writeFile(path.join(from, 'iphone-2026-12-09.log'), '{"a":1}\n')
    await fsp.writeFile(path.join(from, 'iphone-2026-12-10.log'), '{"b":2}\n')
    const old = new Date(Date.now() - 3 * DAY)
    await fsp.utimes(path.join(from, 'iphone-2026-12-09.log'), old, old)

    expect(await prepareKeptFolder(from, to)).toBe(to)

    expect((await fsp.readdir(to)).sort()).toEqual(['iphone-2026-12-09.log', 'iphone-2026-12-10.log'])
    expect(await fsp.readFile(path.join(to, 'iphone-2026-12-09.log'), 'utf8')).toBe('{"a":1}\n')
    expect(Math.abs((await fsp.stat(path.join(to, 'iphone-2026-12-09.log'))).mtimeMs - old.getTime())).toBeLessThan(1000)
    expect((await fsp.lstat(from)).isSymbolicLink()).toBe(true)
    expect(await fsp.readlink(from)).toBe(to)
    expect((await fsp.stat(to)).mode & 0o077).toBe(0)
  })

  it('keeps a day file the kept folder already has beside it, and a second run adds nothing', async () => {
    await fsp.mkdir(from, { recursive: true })
    await fsp.mkdir(to, { recursive: true })
    await fsp.writeFile(path.join(to, 'iphone-2026-12-10.log'), 'kept\n')
    await fsp.writeFile(path.join(from, 'iphone-2026-12-10.log'), 'scratch\n')
    const st = await fsp.stat(path.join(from, 'iphone-2026-12-10.log'))
    await prepareKeptFolder(from, to)
    const beside = besideName('iphone-2026-12-10.log', st.mtimeMs, st.size)
    expect(beside).toMatch(/^iphone-2026-12-10\.from-tmp-\d+-8\.log$/)
    expect(await fsp.readFile(path.join(to, 'iphone-2026-12-10.log'), 'utf8')).toBe('kept\n')
    expect(await fsp.readFile(path.join(to, beside), 'utf8')).toBe('scratch\n')
    expect((await fsp.readdir(to)).length).toBe(2)
  })

  it('a run that stopped after the copy and before the removal is finished without a second copy', async () => {
    // What a crash between the two steps leaves: the same file in both places, the old folder real.
    await fsp.mkdir(from, { recursive: true })
    await fsp.mkdir(to, { recursive: true })
    await fsp.writeFile(path.join(from, 'iphone-2026-12-09.log'), 'a\n')
    await fsp.copyFile(path.join(from, 'iphone-2026-12-09.log'), path.join(to, 'iphone-2026-12-09.log'))
    const st = await fsp.stat(path.join(from, 'iphone-2026-12-09.log'))
    await fsp.utimes(path.join(to, 'iphone-2026-12-09.log'), st.atime, st.mtime)
    await prepareKeptFolder(from, to)
    expect(await fsp.readdir(to)).toEqual(['iphone-2026-12-09.log'])
    expect(await fsp.readFile(path.join(to, 'iphone-2026-12-09.log'), 'utf8')).toBe('a\n')
    expect(await fsp.readlink(from)).toBe(to)
  })

  it('a crash after the beside copy is finished the same way', async () => {
    await fsp.mkdir(from, { recursive: true })
    await fsp.mkdir(to, { recursive: true })
    await fsp.writeFile(path.join(to, 'iphone-2026-12-10.log'), 'kept\n')
    await fsp.writeFile(path.join(from, 'iphone-2026-12-10.log'), 'scratch\n')
    const st = await fsp.stat(path.join(from, 'iphone-2026-12-10.log'))
    await fsp.writeFile(path.join(to, besideName('iphone-2026-12-10.log', st.mtimeMs, st.size)), 'scratch\n')
    await prepareKeptFolder(from, to)
    expect((await fsp.readdir(to)).length).toBe(2)
    expect(await fsp.readFile(path.join(to, 'iphone-2026-12-10.log'), 'utf8')).toBe('kept\n')
    // The old folder was emptied: it is the link now.
    expect(await fsp.readlink(from)).toBe(to)
  })

  it('points a link of ours at an older kept place to the current one', async () => {
    await fsp.mkdir(path.dirname(from), { recursive: true })
    await fsp.symlink(path.join(root, 'elsewhere'), from)
    await prepareKeptFolder(from, to)
    expect(await fsp.readlink(from)).toBe(to)
  })

  it('makes the link where the scratch folder is gone (after a reboot), and an older release writes through it', async () => {
    await fsp.mkdir(path.dirname(from), { recursive: true })
    await prepareKeptFolder(from, to)
    expect(await fsp.readlink(from)).toBe(to)
    // An older release (rollback) writes through the link: its mkdir and append land in the kept folder.
    await fsp.mkdir(from, { recursive: true })
    await fsp.appendFile(path.join(from, 'iphone-2026-12-11.log'), 'x\n')
    expect(await fsp.readFile(path.join(to, 'iphone-2026-12-11.log'), 'utf8')).toBe('x\n')
    // and the next start finds the link and leaves it alone
    expect(await prepareKeptFolder(from, to)).toBe(to)
    expect(await fsp.readlink(from)).toBe(to)
  })

  it('never makes the scratch dir only to hold a link', async () => {
    await prepareKeptFolder(from, to)
    expect(fs.existsSync(path.dirname(from))).toBe(false)
    expect(fs.existsSync(to)).toBe(true)
  })

  it('leaves a scratch folder with something other than files and folders in it as it is', async () => {
    await fsp.mkdir(from, { recursive: true })
    await fsp.symlink('/nowhere', path.join(from, 'a-link'))
    await fsp.writeFile(path.join(from, 'a.log'), 'a\n')
    await prepareKeptFolder(from, to)
    expect((await fsp.lstat(from)).isDirectory()).toBe(true)
    expect(fs.existsSync(path.join(from, 'a.log'))).toBe(false)
    expect(await fsp.readFile(path.join(to, 'a.log'), 'utf8')).toBe('a\n')
  })

  it('writes to the scratch folder when the kept one cannot be made', async () => {
    await fsp.mkdir(path.join(root, 'state'), { recursive: true })
    await fsp.writeFile(path.join(root, 'state', 'open-walnut'), 'a file, not a folder')
    expect(await prepareKeptFolder(from, to)).toBe(from)
    expect((await fsp.stat(from)).isDirectory()).toBe(true)
  })

  it('is a plain mkdir when both are the same folder (an isolated server)', async () => {
    expect(await prepareKeptFolder(to, to)).toBe(to)
    expect((await fsp.lstat(to)).isDirectory()).toBe(true)
  })
})

describe('pruneKeptFolder', () => {
  let dir: string
  const now = Date.parse('2026-12-11T12:00:00Z')
  beforeEach(async () => { dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'kept-prune-')) })
  afterEach(async () => { await fsp.rm(dir, { recursive: true, force: true }) })

  async function file(name: string, ageDays: number, bytes: number): Promise<void> {
    const p = path.join(dir, name)
    await fsp.writeFile(p, 'x'.repeat(bytes))
    const t = new Date(now - ageDays * DAY)
    await fsp.utimes(p, t, t)
  }

  it('removes files past the age, oldest first', async () => {
    await file('a.log', 40, 10)
    await file('b.log', 31, 10)
    await file('c.log', 5, 10)
    await file('d.log', 0, 10)
    const r = await pruneKeptFolder(dir, { now, maxAgeDays: 30, maxBytes: 1e9 })
    expect(r.removed.map((f) => path.basename(f))).toEqual(['a.log', 'b.log'])
    expect((await fsp.readdir(dir)).sort()).toEqual(['c.log', 'd.log'])
    expect(r.keptBytes).toBe(20)
  })

  it('then removes the oldest until the folder fits', async () => {
    await file('a.log', 3, 400)
    await file('b.log', 2, 400)
    await file('c.log', 1, 400)
    const r = await pruneKeptFolder(dir, { now, maxAgeDays: 30, maxBytes: 900 })
    expect(r.removed.map((f) => path.basename(f))).toEqual(['a.log'])
    expect(r.keptBytes).toBe(800)
  })

  it('never removes the newest file, even past both bounds', async () => {
    await file('only.log', 90, 5000)
    const r = await pruneKeptFolder(dir, { now, maxAgeDays: 30, maxBytes: 100 })
    expect(r.removed).toEqual([])
    expect(fs.existsSync(path.join(dir, 'only.log'))).toBe(true)
  })

  it('never follows a link or enters a folder', async () => {
    await fsp.mkdir(path.join(dir, 'sub'))
    await file('sub/old-inside.log', 90, 10)
    const outside = await fsp.mkdtemp(path.join(os.tmpdir(), 'kept-outside-'))
    try {
      const target = path.join(outside, 'very-old.log')
      await fsp.writeFile(target, 'x')
      const t = new Date(now - 90 * DAY)
      await fsp.utimes(target, t, t)
      await fsp.symlink(target, path.join(dir, 'link.log'))
      await file('new.log', 0, 1)
      const r = await pruneKeptFolder(dir, { now, maxAgeDays: 30, maxBytes: 1e9 })
      expect(r.removed).toEqual([])
      expect(fs.existsSync(target)).toBe(true)
      expect(fs.existsSync(path.join(dir, 'sub', 'old-inside.log'))).toBe(true)
    } finally {
      await fsp.rm(outside, { recursive: true, force: true })
    }
    expect(await pruneKeptFolder(path.join(dir, 'missing'))).toEqual({ removed: [], keptBytes: 0 })
  })
})
