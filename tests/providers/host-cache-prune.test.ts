import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { bunInstallCacheDirs, bunInstallInPs, bunTranspilerCacheDirs, pruneCacheEntries, pruneHostCaches } from '../../src/providers/host-cache-prune.js'

let root = ''
afterEach(() => { if (root) fs.rmSync(root, { recursive: true, force: true }) })

describe('host cache prune', () => {
  it("names bun's transpiler cache where bun keeps it", () => {
    expect(bunTranspilerCacheDirs({}, '/h', 'darwin')).toEqual(['/h/.cache/bun/@t@', '/h/Library/Caches/bun/@t@'])
    expect(bunTranspilerCacheDirs({ XDG_CACHE_HOME: '/x' }, '/h', 'linux')).toEqual(['/x/bun/@t@', '/h/.cache/bun/@t@'])
    // A folder named in the env could be anything: never pruned.
    expect(bunTranspilerCacheDirs({ BUN_RUNTIME_TRANSPILER_CACHE_PATH: '/c' }, '/h', 'linux')).toEqual(['/h/.cache/bun/@t@'])
  })

  it('removes only regular files older than the cutoff, directly in the folder', async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'cache-prune-'))
    const dir = path.join(root, '@t@')
    fs.mkdirSync(path.join(dir, 'sub'), { recursive: true })
    const old = (Date.now() - 2 * 86_400_000) / 1000
    for (const n of ['a', 'b']) { fs.writeFileSync(path.join(dir, n), 'x'.repeat(100)); fs.utimesSync(path.join(dir, n), old, old) }
    fs.writeFileSync(path.join(dir, 'fresh'), 'y')
    fs.writeFileSync(path.join(dir, 'sub', 'deep'), 'z'); fs.utimesSync(path.join(dir, 'sub', 'deep'), old, old)
    fs.symlinkSync(path.join(root, 'elsewhere'), path.join(dir, 'link'))
    const r = await pruneHostCaches([dir, path.join(root, 'missing')], 86_400_000)
    expect(r).toEqual({ removedFiles: 2, removedBytes: 200, dirs: [dir] })
    expect(fs.readdirSync(dir).sort()).toEqual(['fresh', 'link', 'sub'])
    expect(fs.existsSync(path.join(dir, 'sub', 'deep'))).toBe(true)
  })

  it("names bun's package cache only where bun keeps it by default, in bun's order", () => {
    expect(bunInstallCacheDirs({}, '/h')).toEqual(['/h/.bun/install/cache'])
    expect(bunInstallCacheDirs({ BUN_INSTALL: '/opt/bun', XDG_CACHE_HOME: '/x' }, '/h')).toEqual(['/opt/bun/install/cache'])
    expect(bunInstallCacheDirs({ XDG_CACHE_HOME: '/x' }, '/h')).toEqual(['/x/.bun/install/cache'])
    expect(bunInstallCacheDirs({ BUN_INSTALL_CACHE_DIR: '/c' }, '/h')).toEqual([])
  })

  it('tells a running bun install or bunx from any other bun', () => {
    for (const l of ['/Users/u/.bun/bin/bun install', 'bun i --frozen-lockfile', 'bun --silent add left-pad', 'bunx tsc', '/opt/bun/bin/bun x vite build', 'node /x/bunx'])
      expect(bunInstallInPs(`other\n${l}\n`), l).toBe(true)
    for (const l of ['bun run dev:prod', '/Users/u/.bun/bin/bun /x/daemon.js', 'bun test tests/x.test.ts', 'node install.js', 'bun --bun vitest run', 'bun-install-helper'])
      expect(bunInstallInPs(l), l).toBe(false)
  })

  describe("bun's package cache", () => {
    const DAY = 86_400_000
    const old = (Date.now() - 20 * DAY) / 1000
    let dir = ''
    /** A package version folder with one file, dated 20 days ago unless fresh. */
    function pkg(rel: string, fresh = false) {
      fs.mkdirSync(path.join(dir, rel, 'lib'), { recursive: true })
      fs.writeFileSync(path.join(dir, rel, 'lib', 'index.js'), 'x'.repeat(50))
      if (!fresh) { fs.utimesSync(path.join(dir, rel, 'lib'), old, old); fs.utimesSync(path.join(dir, rel), old, old) }
    }
    function setup() {
      root = fs.mkdtempSync(path.join(os.tmpdir(), 'cache-entries-'))
      dir = path.join(root, 'cache')
      pkg('left-pad@1.0.0@@@1')
      pkg('tar@7.5.23@@@1')
      pkg('tar@7.6.0@@@1', true)
      pkg('@scope/thing@2.0.0@@@1')
      pkg('@scope/fresh@1.0.0@@@1', true)
      pkg('bun-darwin-aarch64-v1.3.10')
      // Bun's per-package version links, one dangling once its folder goes, and one pointing outside.
      fs.mkdirSync(path.join(dir, 'tar'))
      fs.symlinkSync(path.join(dir, 'tar@7.5.23@@@1'), path.join(dir, 'tar', '7.5.23@@@1'))
      fs.symlinkSync(path.join(dir, 'tar@7.6.0@@@1'), path.join(dir, 'tar', '7.6.0@@@1'))
      fs.symlinkSync(path.join(root, 'nowhere'), path.join(dir, 'tar', 'outside'))
      fs.writeFileSync(path.join(dir, 'left-pad.npm'), 'manifest'); fs.utimesSync(path.join(dir, 'left-pad.npm'), old, old)
      fs.mkdirSync(path.join(dir, '.tmp-123@1')); fs.utimesSync(path.join(dir, '.tmp-123@1'), old, old)
      const outside = path.join(root, 'outside'); pkg('../outside/keep@1.0.0@@@1')
      fs.symlinkSync(path.join(outside, 'keep@1.0.0@@@1'), path.join(dir, 'link@1.0.0@@@1'))
    }

    it('removes package folders unused past the cutoff and their dangling version links, nothing else', async () => {
      setup()
      const r = await pruneCacheEntries([dir, path.join(root, 'missing')], 14 * DAY)
      expect(r.removedFiles).toBe(3)
      expect(r.removedBytes).toBeGreaterThanOrEqual(150)
      expect(r.dirs).toEqual([dir])
      expect(fs.readdirSync(dir).sort()).toEqual(['.tmp-123@1', '@scope', 'bun-darwin-aarch64-v1.3.10', 'left-pad.npm', 'link@1.0.0@@@1', 'tar', 'tar@7.6.0@@@1'])
      expect(fs.readdirSync(path.join(dir, '@scope'))).toEqual(['fresh@1.0.0@@@1'])
      expect(fs.readdirSync(path.join(dir, 'tar')).sort()).toEqual(['7.6.0@@@1', 'outside'])
      expect(fs.existsSync(path.join(root, 'outside', 'keep@1.0.0@@@1', 'lib', 'index.js'))).toBe(true)
    })

    it('a folder read lately stays, and nothing goes while an install may run; at most the limit per call', async () => {
      setup()
      fs.utimesSync(path.join(dir, 'left-pad@1.0.0@@@1'), new Date(), new Date(old * 1000))
      expect((await pruneCacheEntries([dir], 14 * DAY, { busy: async () => true })).removedFiles).toBe(0)
      const r = await pruneCacheEntries([dir], 14 * DAY, { limit: 1 })
      expect(r.removedFiles).toBe(1)
      expect(fs.existsSync(path.join(dir, 'left-pad@1.0.0@@@1'))).toBe(true)
      expect((await pruneCacheEntries([dir], 14 * DAY)).removedFiles).toBe(1)
      expect(fs.existsSync(path.join(dir, 'left-pad@1.0.0@@@1'))).toBe(true)
    })
  })
})
