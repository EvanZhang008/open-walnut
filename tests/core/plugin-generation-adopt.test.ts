import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { preparePluginModule } from '../../src/core/plugins/plugin-module.js'
import {
  createPluginGeneration, disposePluginGeneration, pruneOrphanGenerations, resetGenerationStateForTesting,
  setCopyRetryDelayForTesting, setRacyWindowForTesting,
} from '../../src/core/plugins/plugin-module-snapshot.js'
import type { PluginManifest } from '../../src/core/integration-types.js'

// Every server start copied every plugin whole (2026-12-08: 2,321 files of one plugin at each
// deploy, every 20 to 40 minutes). A stopped process's copy of the same source is taken over.

let tmp: string
let cacheRoot: string
const STAMP = '.walnut-generation.json'

/** A pid no process holds now: a child that already exited. */
function deadPid(): number {
  const r = spawnSync(process.execPath, ['-e', '0'])
  return r.pid as number
}

/**
 * A racy window a minute in the future: no file counts as stamped "near the copy's start", so a
 * copy's signature vouches for it. A window of 0 was not enough: Date.now() is whole milliseconds,
 * and a file written in the same millisecond as the copy (a fast runner) still counted as recent,
 * left the copy without a source hash, and nothing was taken over (flaky on the deep test 2026-12-08).
 */
const SETTLED = -60_000_000_000n

beforeEach(async () => {
  tmp = await fsp.mkdtemp(path.join(await fsp.realpath(os.tmpdir()), 'plugin-adopt-'))
  cacheRoot = path.join(tmp, 'cache')
  resetGenerationStateForTesting()
  setCopyRetryDelayForTesting(1)
  // Files written a moment ago count as settled, as a plugin's files of days ago do on the Mac.
  setRacyWindowForTesting(SETTLED)
})

afterEach(async () => {
  resetGenerationStateForTesting()
  await fsp.rm(tmp, { recursive: true, force: true })
})

async function writePlugin(name: string, files: Record<string, string>): Promise<string> {
  const dir = path.join(tmp, 'plugins', name)
  for (const [relative, content] of Object.entries(files)) {
    const file = path.join(dir, relative)
    await fsp.mkdir(path.dirname(file), { recursive: true })
    await fsp.writeFile(file, content)
  }
  return dir
}

const PLUGIN = {
  'package.json': JSON.stringify({ name: 'p' }),
  'index.cjs': 'module.exports = { activate: () => require("./lib/v.cjs") }\n',
  'lib/v.cjs': 'module.exports = "v1"\n',
}

/** Make a generation look like a stopped process's: its stamp names a pid that is gone. */
async function orphan(root: string, pid = deadPid()): Promise<void> {
  const stamp = JSON.parse(await fsp.readFile(path.join(root, STAMP), 'utf8'))
  await fsp.writeFile(path.join(root, STAMP), JSON.stringify({ ...stamp, pid }))
  resetGenerationStateForTesting()
  setRacyWindowForTesting(SETTLED)
}

async function listed(id: string): Promise<string[]> {
  return (await fsp.readdir(path.join(cacheRoot, id)).catch(() => [] as string[])).sort()
}

describe('a stopped process\'s plugin copy is taken over when the source is unchanged', () => {
  it('takes it over by rename: no file copied, a new path, the stamp is this process\'s', async () => {
    const dir = await writePlugin('p', PLUGIN)
    const first = await createPluginGeneration({ id: 'p', dir, entryRelative: 'index.cjs', cacheRoot })
    await orphan(first.root)
    const copy = vi.spyOn(fsp, 'copyFile')
    try {
      const second = await createPluginGeneration({ id: 'p', dir, entryRelative: 'index.cjs', cacheRoot })
      expect(copy).not.toHaveBeenCalled()
      expect(second.root).not.toBe(first.root)
      expect(await listed('p')).toEqual([path.basename(second.root)])
      expect(await fsp.readFile(path.join(second.root, 'lib/v.cjs'), 'utf8')).toBe('module.exports = "v1"\n')
      expect(JSON.parse(await fsp.readFile(path.join(second.root, STAMP), 'utf8')).pid).toBe(process.pid)
      // Its own process removes it, as a copy it made.
      await disposePluginGeneration(second)
      expect(await listed('p')).toEqual([])
    } finally { copy.mockRestore() }
  })

  it('copies anew when a source file changed since the copy, and the old copy is pruned', async () => {
    const dir = await writePlugin('p', PLUGIN)
    const first = await createPluginGeneration({ id: 'p', dir, entryRelative: 'index.cjs', cacheRoot })
    await orphan(first.root)
    // Another size too: a filesystem keeping whole seconds still sees it.
    await fsp.writeFile(path.join(dir, 'lib/v.cjs'), 'module.exports = "v2 rebuilt"\n')
    const loaded = await preparePluginModule({
      dir, builtin: false, manifest: { id: 'p', name: 'p', apiVersion: 1, server: 'index.cjs' } as PluginManifest,
      bundle: (async () => { throw new Error('no bundle') }) as never,
      deadline: async <T>(pending: Promise<T>) => pending, cacheRoot, replacement: false,
    })
    expect(await loaded.activate!({})).toBe('v2 rebuilt')
    expect(await listed('p')).toEqual([path.basename(loaded.sourceRoot!)])
  })

  it('leaves a live process\'s copy alone, and its own live copy too (a reload gets a fresh path)', async () => {
    const dir = await writePlugin('p', PLUGIN)
    const first = await createPluginGeneration({ id: 'p', dir, entryRelative: 'index.cjs', cacheRoot })
    const reload = await createPluginGeneration({ id: 'p', dir, entryRelative: 'index.cjs', cacheRoot })
    expect(reload.root).not.toBe(first.root)
    expect(await listed('p')).toHaveLength(2)
    // Another process that is alive (this test's parent) owns a copy: never taken.
    await orphan(first.root, process.ppid)
    await orphan(reload.root, process.ppid)
    const third = await createPluginGeneration({ id: 'p', dir, entryRelative: 'index.cjs', cacheRoot })
    expect(await listed('p')).toHaveLength(3)
    expect([first.root, reload.root]).not.toContain(third.root)
  })

  it('never takes a copy whose stamp cannot vouch for it: no source hash, another entry or another source', async () => {
    const dir = await writePlugin('p', PLUGIN)
    const other = await writePlugin('q', PLUGIN)
    const a = await createPluginGeneration({ id: 'p', dir, entryRelative: 'index.cjs', cacheRoot })
    const stamp = JSON.parse(await fsp.readFile(path.join(a.root, STAMP), 'utf8'))
    // An older build's stamp: pid, dir and time only.
    await fsp.writeFile(path.join(a.root, STAMP), JSON.stringify({ pid: deadPid(), dir, createdAt: stamp.createdAt }))
    resetGenerationStateForTesting(); setRacyWindowForTesting(SETTLED)
    const b = await createPluginGeneration({ id: 'p', dir, entryRelative: 'index.cjs', cacheRoot })
    expect(b.root).not.toBe(a.root)
    await orphan(b.root)
    // The same id loaded from another directory, or through another entry, copies.
    const c = await createPluginGeneration({ id: 'p', dir: other, entryRelative: 'index.cjs', cacheRoot })
    expect(await fsp.stat(b.root).then(() => true, () => false)).toBe(true)
    const d = await createPluginGeneration({ id: 'p', dir, entryRelative: 'lib/v.cjs', cacheRoot })
    expect(await fsp.stat(b.root).then(() => true, () => false)).toBe(true)
    expect(new Set([a.root, b.root, c.root, d.root]).size).toBe(4)
  })

  it('a copy made while a source file was inside the racy window carries no hash and is never taken', async () => {
    setRacyWindowForTesting(3_600_000_000_000n)
    const dir = await writePlugin('p', PLUGIN)
    const first = await createPluginGeneration({ id: 'p', dir, entryRelative: 'index.cjs', cacheRoot })
    expect(JSON.parse(await fsp.readFile(path.join(first.root, STAMP), 'utf8')).source).toBeUndefined()
    await orphan(first.root)
    const second = await createPluginGeneration({ id: 'p', dir, entryRelative: 'index.cjs', cacheRoot })
    expect(second.root).not.toBe(first.root)
  })

  it('never takes a copy another build made, or one changed or cut since it was made', async () => {
    const dir = await writePlugin('p', PLUGIN)
    const made = await createPluginGeneration({ id: 'p', dir, entryRelative: 'index.cjs', cacheRoot })
    // Another build's way of copying.
    const stamp = JSON.parse(await fsp.readFile(path.join(made.root, STAMP), 'utf8'))
    await fsp.writeFile(path.join(made.root, STAMP), JSON.stringify({ ...stamp, format: (stamp.format ?? 0) + 1 }))
    await orphan(made.root)
    const fresh = await createPluginGeneration({ id: 'p', dir, entryRelative: 'index.cjs', cacheRoot })
    expect(fresh.root).not.toBe(made.root)
    // A file in the copy edited by hand, or one a prune killed halfway left out.
    await orphan(fresh.root)
    await fsp.writeFile(path.join(fresh.root, 'lib/v.cjs'), 'module.exports = "edited in the copy"\n')
    const again = await createPluginGeneration({ id: 'p', dir, entryRelative: 'index.cjs', cacheRoot })
    expect(again.root).not.toBe(fresh.root)
    expect(await fsp.readFile(path.join(again.root, 'lib/v.cjs'), 'utf8')).toBe('module.exports = "v1"\n')
    await orphan(again.root)
    await fsp.rm(path.join(again.root, 'package.json'))
    const last = await createPluginGeneration({ id: 'p', dir, entryRelative: 'index.cjs', cacheRoot })
    expect(last.root).not.toBe(again.root)
  })

  it('takes over and prunes only under the plugin\'s lock: a live holder means copy and keep', async () => {
    const dir = await writePlugin('p', PLUGIN)
    const first = await createPluginGeneration({ id: 'p', dir, entryRelative: 'index.cjs', cacheRoot })
    await orphan(first.root)
    const lock = path.join(cacheRoot, 'p', '.walnut-generation.lock')
    await fsp.writeFile(lock, String(process.ppid))
    const second = await createPluginGeneration({ id: 'p', dir, entryRelative: 'index.cjs', cacheRoot })
    expect(second.root).not.toBe(first.root)
    await pruneOrphanGenerations('p', cacheRoot)
    expect(await fsp.stat(first.root).then(() => true, () => false)).toBe(true)
    // A holder that is gone: its lock is taken, the stopped copy pruned, and the lock let go.
    await fsp.writeFile(lock, String(deadPid()))
    await pruneOrphanGenerations('p', cacheRoot)
    expect(await listed('p')).toEqual([path.basename(second.root)])
  })

  it('a lock with no pid in it is left alone a minute, then taken', async () => {
    const dir = await writePlugin('p', PLUGIN)
    const first = await createPluginGeneration({ id: 'p', dir, entryRelative: 'index.cjs', cacheRoot })
    await orphan(first.root)
    const lock = path.join(cacheRoot, 'p', '.walnut-generation.lock')
    await fsp.writeFile(lock, '')
    expect((await createPluginGeneration({ id: 'p', dir, entryRelative: 'index.cjs', cacheRoot })).root).not.toBe(first.root)
    const old = new Date(Date.now() - 120_000)
    await fsp.utimes(lock, old, old)
    resetGenerationStateForTesting(); setRacyWindowForTesting(SETTLED)
    const taken = await createPluginGeneration({ id: 'p', dir, entryRelative: 'index.cjs', cacheRoot })
    expect(await fsp.stat(first.root).then(() => true, () => false)).toBe(false)
    expect(await fsp.readFile(path.join(taken.root, 'lib/v.cjs'), 'utf8')).toBe('module.exports = "v1"\n')
    expect(await fsp.stat(lock).then(() => true, () => false)).toBe(false)
  })
  it('a lock older than a holder ever keeps it is taken, even when its pid is alive again (reused)', async () => {
    const dir = await writePlugin('p', PLUGIN)
    const first = await createPluginGeneration({ id: 'p', dir, entryRelative: 'index.cjs', cacheRoot })
    await orphan(first.root)
    const lock = path.join(cacheRoot, 'p', '.walnut-generation.lock')
    await fsp.writeFile(lock, String(process.ppid))
    const old = new Date(Date.now() - 10 * 60_000)
    await fsp.utimes(lock, old, old)
    const taken = await createPluginGeneration({ id: 'p', dir, entryRelative: 'index.cjs', cacheRoot })
    expect(await fsp.stat(first.root).then(() => true, () => false)).toBe(false)
    expect(taken.root).not.toBe(first.root)
    expect(await fsp.stat(lock).then(() => true, () => false)).toBe(false)
  })
})
