/**
 * The files of a split plugin bundle (src/core/plugins/plugin-bundle-files.ts): which
 * leftovers go and which stay. When the packages a bundle imports are evaluated is
 * plugin-bundle-warm.test.ts.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import {
  BUNDLE_STALE_MS,
  bundleStem,
  keepBundle,
  keptBundles,
  newBundleEntry,
  pruneDeadBundles,
  removeBundleFiles,
  removeKeptBundlesNow,
  resetBundleFilesForTesting,
  touchKeptBundles,
  trackBundle,
} from '../../src/core/plugins/plugin-bundle-files.js'

let dir: string

beforeEach(async () => {
  resetBundleFilesForTesting()
  dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'plugin-bundle-files-'))
})

afterEach(async () => {
  resetBundleFilesForTesting()
  await fsp.rm(dir, { recursive: true, force: true })
})

describe('pruneDeadBundles', () => {
  const touch = async (name: string, ageMs: number) => {
    const file = path.join(dir, name)
    await fsp.writeFile(file, '')
    const at = new Date(Date.now() - ageMs)
    await fsp.utimes(file, at, at)
    return file
  }
  /** A pid no process has: above the usual pid_max. */
  const GONE_PID = 4_194_399

  it('keeps its own bundles, a running process\'s and a fresh one; removes the rest', async () => {
    /** A bundle's folder with its entry in it, last touched `ageMs` ago. */
    const folder = async (name: string, ageMs: number) => {
      await fsp.mkdir(path.join(dir, name), { recursive: true })
      // Its files may be links to ones written long before: the folder's own time says it is kept.
      await touch(path.join(name, 'x-b1.mjs'), BUNDLE_STALE_MS * 9)
      const at = new Date(Date.now() - ageMs)
      await fsp.utimes(path.join(dir, name), at, at)
      return name
    }
    const mine = await folder(path.basename(path.dirname(newBundleEntry(dir, 'mine'))), BUNDLE_STALE_MS * 2)
    const liveDir = await folder(`live-p${process.ppid}-${randomUUID()}`, BUNDLE_STALE_MS * 2)
    const freshDir = await folder(`fresh-p${GONE_PID}-${randomUUID()}`, 60_000)
    await folder(`stale-p${GONE_PID}-${randomUUID()}`, BUNDLE_STALE_MS + 60_000)
    await folder(`reused-p${process.pid}-${randomUUID()}`, BUNDLE_STALE_MS + 60_000)
    // An older build's bundles, whose files lie beside each other.
    const live = `live-p${process.ppid}-${randomUUID()}`
    await touch(`${live}.mjs`, BUNDLE_STALE_MS * 2)
    const fresh = `fresh-p${GONE_PID}-${randomUUID()}`
    await touch(`${fresh}.mjs`, 60_000)
    await touch(`${fresh}-bbb222.mjs`, BUNDLE_STALE_MS * 2)
    const stale = `stale-p${GONE_PID}-${randomUUID()}`
    await touch(`${stale}.mjs`, BUNDLE_STALE_MS + 60_000)
    await touch(`${stale}-ccc333.mjs`, 0)
    await touch(`${stale}-warm.mjs`, 0)
    await touch(`${stale}-data-q1w2e3r4.bin`, 0)
    // Same pid as this process but not its bundle: a restarted container reuses pids.
    const reused = `reused-p${process.pid}-${randomUUID()}`
    await touch(`${reused}.mjs`, BUNDLE_STALE_MS + 60_000)
    const legacyOld = `old-${randomUUID()}.mjs`
    await touch(legacyOld, 11 * 60_000)
    const legacyNew = `inflight-${randomUUID()}.mjs`
    await touch(legacyNew, 0)
    await touch('notes.txt', BUNDLE_STALE_MS * 2)
    await fsp.mkdir(path.join(dir, 'node_modules'))

    expect(await pruneDeadBundles(dir)).toBe(8)

    expect((await fsp.readdir(dir)).sort()).toEqual([
      `${fresh}-bbb222.mjs`, `${fresh}.mjs`, legacyNew, `${live}.mjs`, 'node_modules', 'notes.txt', mine, liveDir, freshDir,
    ].sort())
    // Once per directory per process.
    await touch(`${stale}.mjs`, BUNDLE_STALE_MS + 60_000)
    expect(await pruneDeadBundles(dir)).toBe(0)
  })

  it('a kept bundle is touched while the process keeps it, and its files go at exit', async () => {
    const entry = newBundleEntry(dir, 'kept')
    const folder = path.dirname(entry)
    await fsp.mkdir(folder)
    const rel = path.relative(dir, entry)
    await touch(rel, BUNDLE_STALE_MS * 2)
    const chunk = await touch(rel.replace(/\.mjs$/, '-zz9.mjs'), BUNDLE_STALE_MS * 2)
    const old = new Date(Date.now() - BUNDLE_STALE_MS * 2)
    await fsp.utimes(folder, old, old)
    const other = await touch(`other-p${GONE_PID}-${randomUUID()}.mjs`, BUNDLE_STALE_MS * 2)
    keepBundle([entry, chunk])
    expect(keptBundles()).toEqual([entry])
    await touchKeptBundles()
    expect(Date.now() - (await fsp.stat(folder)).mtimeMs).toBeLessThan(60_000)
    expect(Date.now() - (await fsp.stat(other)).mtimeMs).toBeGreaterThan(BUNDLE_STALE_MS)
    // What process.on('exit') runs.
    removeKeptBundlesNow()
    expect(await fsp.readdir(dir)).toEqual([path.basename(other)])
    expect(keptBundles()).toEqual([])
  })
})

describe('trackBundle', () => {
  it('a bundle never imported goes at once; an imported one stays to the exit', async () => {
    const make = async (name: string) => {
      const entry = newBundleEntry(dir, name)
      await fsp.mkdir(path.dirname(entry))
      const files = [entry, entry.replace(/\.mjs$/, '-abc.mjs')]
      for (const f of files) await fsp.writeFile(f, '')
      return files
    }
    const never = await make('never')
    await trackBundle(never).release()
    expect(await fsp.readdir(dir)).toEqual([])
    expect(keptBundles()).toEqual([])

    const imported = await make('imported')
    const track = trackBundle(imported)
    track.evaluated()
    await track.release()
    for (const f of imported) expect((await fsp.stat(f)).isFile()).toBe(true)
    expect(keptBundles()).toEqual([imported[0]])
    removeKeptBundlesNow()
    expect(await fsp.readdir(dir)).toEqual([])
  })
})

describe('the names of a bundle\'s files', () => {
  it('are the same for every bundle of a plugin, in a folder of each bundle\'s own', () => {
    const [a, b] = [newBundleEntry(dir, 'demo'), newBundleEntry(dir, 'demo')]
    expect(path.basename(a)).toBe(`${bundleStem('demo')}.mjs`)
    expect(path.basename(b)).toBe(path.basename(a))
    expect(path.dirname(b)).not.toBe(path.dirname(a))
    expect(bundleStem('demo-two')).not.toContain(bundleStem('demo'))
  })
})
