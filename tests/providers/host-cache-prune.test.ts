import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { bunInstallCacheDirs, bunInstallInPs, bunTranspilerCacheDirs, compileInPs, pruneCacheEntries, pruneHostCaches, pruneXcodeCaches, xcodeCacheDirs } from '../../src/providers/host-cache-prune.js'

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

  // 2026-12-22: the disk alarm's cleanup freed 0.0 GB on a Mac where 2.6 GiB of these sat unused.
  describe("Xcode's compile caches", () => {
    const HOUR = 3_600_000
    const quiet = { openPaths: async () => [] as string[], busy: async () => false }
    const age = (p: string, hours: number) => {
      const s = (Date.now() - hours * HOUR) / 1000
      if (fs.lstatSync(p).isDirectory()) for (const n of fs.readdirSync(p)) age(path.join(p, n), hours)
      fs.utimesSync(p, s, s)
    }
    const put = (...parts: string[]) => { const f = path.join(root, ...parts); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, 'x'.repeat(100)); return f }
    const has = (...parts: string[]) => fs.existsSync(path.join(root, ...parts))
    const DD = 'DerivedData'
    const project = (name: string) => {
      put(DD, name, 'info.plist')
      put(DD, name, 'Build', 'Intermediates.noindex', 'App.build', 'a.o')
      put(DD, name, 'Build', 'Products', 'Debug', 'App.app', 'App')
      put(DD, name, 'Index.noindex', 'DataStore', 'u')
      put(DD, name, 'Logs', 'Test', 'run.xcresult')
      put(DD, name, 'SourcePackages', 'checkouts', 'lib', 'lib.swift')
    }
    const start = () => { root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'xcode-prune-'))) }
    const run = (o: Partial<Parameters<typeof pruneXcodeCaches>[2]> = {}) => pruneXcodeCaches([path.join(root, DD), path.join(root, 'clang', 'ModuleCache')], 6 * HOUR, { ...quiet, ...o })

    it("names Xcode's default folder and clang's cache beside the account's temp folder, on macOS only", () => {
      const dd = '/h/Library/Developer/Xcode/DerivedData'
      expect(xcodeCacheDirs('/h', '/var/folders/ab/cd_9/T/', 'darwin')).toEqual([dd, '/var/folders/ab/cd_9/C/clang/ModuleCache'])
      expect(xcodeCacheDirs('/h', '/private/var/folders/ab/cd_9/T', 'darwin')).toEqual([dd, '/private/var/folders/ab/cd_9/C/clang/ModuleCache'])
      for (const t of ['/tmp', '/h/work/T', '/var/folders/ab/T']) expect(xcodeCacheDirs('/h', t, 'darwin')).toEqual([dd])
      expect(xcodeCacheDirs('/h', '/tmp', 'linux')).toEqual([])
    })

    it('tells a compile from the build service that idles after one', () => {
      for (const l of ['/Applications/Xcode.app/Contents/Developer/usr/bin/xcodebuild', '/Applications/Xcode.app/Contents/Developer/Toolchains/XcodeDefault.xctoolchain/usr/bin/clang', 'clang', '/x/swift-frontend', '/x/swift-build']) expect(compileInPs(`zsh\n${l}\n`), l).toBe(true)
      expect(compileInPs('/x/SWBBuildService\n/Applications/Xcode.app/Contents/MacOS/Xcode\nclangd\nnode\n')).toBe(false)
    })

    it('removes what a build makes again; an app, logs, packages and a folder that is no project stay', async () => {
      start()
      project('App-abc')
      put(DD, 'ModuleCache.noindex', 'H1', 'Foundation.pcm')
      put(DD, 'CompilationCache.noindex', 'generic', 'v1')
      put(DD, 'mine', 'Build', 'Intermediates.noindex', 'kept.o')
      put('clang', 'ModuleCache', 'H2', 'Darwin.pcm')
      put('clang', 'ModuleCache', 'modules.timestamp')
      age(root, 7)
      const r = await run()
      expect(r).toEqual({ removedFiles: 5, removedBytes: expect.any(Number), dirs: [path.join(root, DD), path.join(root, 'clang', 'ModuleCache')] })
      expect(r.removedBytes).toBeGreaterThan(0)
      for (const gone of [[DD, 'App-abc', 'Build', 'Intermediates.noindex'], [DD, 'App-abc', 'Index.noindex'], [DD, 'ModuleCache.noindex', 'H1'], [DD, 'CompilationCache.noindex'], ['clang', 'ModuleCache', 'H2']]) expect(has(...gone), gone.join('/')).toBe(false)
      expect(has(DD, 'App-abc', 'Build', 'Products', 'Debug', 'App.app', 'App')).toBe(true)
      expect(has(DD, 'App-abc', 'Logs', 'Test', 'run.xcresult')).toBe(true)
      expect(has(DD, 'App-abc', 'SourcePackages', 'checkouts', 'lib', 'lib.swift')).toBe(true)
      expect(has(DD, 'mine', 'Build', 'Intermediates.noindex', 'kept.o')).toBe(true)
      expect(has('clang', 'ModuleCache', 'modules.timestamp')).toBe(true)
    })

    it('keeps one written lately anywhere inside, one that holds a repo, a link, and a project a process has open', async () => {
      start()
      for (const p of ['fresh', 'repo', 'open', 'idle']) project(p)
      fs.mkdirSync(path.join(root, DD, 'repo', 'Build', 'Intermediates.noindex', 'src', '.git'), { recursive: true })
      put('elsewhere', 'H9', 'x.pcm')
      fs.mkdirSync(path.join(root, DD, 'ModuleCache.noindex'))
      age(root, 7)
      fs.symlinkSync(path.join(root, 'elsewhere', 'H9'), path.join(root, DD, 'ModuleCache.noindex', 'H9'))
      const f = path.join(root, DD, 'fresh', 'Build', 'Intermediates.noindex', 'App.build', 'a.o')
      fs.utimesSync(f, new Date(), new Date())
      const app = path.join(root, DD, 'open', 'Build', 'Products', 'Debug', 'App.app', 'App')
      await run({ openPaths: async () => [app] })
      expect(has(DD, 'fresh', 'Build', 'Intermediates.noindex')).toBe(true)
      expect(has(DD, 'repo', 'Build', 'Intermediates.noindex')).toBe(true)
      expect(has(DD, 'open', 'Build', 'Intermediates.noindex')).toBe(true)
      expect(has(DD, 'open', 'Index.noindex')).toBe(true)
      expect(has(DD, 'idle', 'Build', 'Intermediates.noindex')).toBe(false)
      expect(has('elsewhere', 'H9', 'x.pcm')).toBe(true)
    })

    it('removes nothing while a compile runs, when open files do not read, or once stopped; both are read again before each removal', async () => {
      start()
      project('App-abc')
      age(root, 7)
      expect(await run({ busy: async () => true })).toMatchObject({ removedFiles: 0, skipped: 'a compile runs', inUse: true })
      expect(await run({ busy: async () => null })).toEqual(expect.not.objectContaining({ inUse: true }))
      expect(await run({ busy: async () => null })).toMatchObject({ removedFiles: 0, skipped: 'running programs not readable' })
      expect(await run({ openPaths: async () => null })).toMatchObject({ removedFiles: 0, skipped: 'open files not readable' })
      expect((await run({ openPaths: async () => { throw new Error('lsof') } })).removedFiles).toBe(0)
      expect((await run({ stop: () => 'deadline' })).removedFiles).toBe(0)
      let asks = 0
      expect((await run({ busy: async () => ++asks > 1 })).removedFiles).toBe(1)
      project('App-abc')
      age(root, 7)
      let reads = 0
      expect((await run({ openPaths: async () => (++reads > 1 ? null : []) })).removedFiles).toBe(1)
    })

    it('a folder reached through a link stays, whatever its target holds open', async () => {
      start()
      put('elsewhere', 'Build', 'Intermediates.noindex', 'a.o')
      put(DD, 'App-abc', 'info.plist')
      age(root, 7)
      fs.symlinkSync(path.join(root, 'elsewhere', 'Build'), path.join(root, DD, 'App-abc', 'Build'))
      expect((await run()).removedFiles).toBe(0)
      expect(has('elsewhere', 'Build', 'Intermediates.noindex', 'a.o')).toBe(true)
    })

    it('a cache the projects share stays while a process has anything in the derived data open', async () => {
      start()
      project('App-abc')
      put(DD, 'ModuleCache.noindex', 'H1', 'Foundation.pcm')
      put(DD, 'CompilationCache.noindex', 'generic', 'v1')
      put('clang', 'ModuleCache', 'H2', 'Darwin.pcm')
      age(root, 7)
      const db = put(DD, 'Other-xyz', 'Build', 'build.db')
      const under = async (p: string) => [db].filter((o) => o.startsWith(p + path.sep))
      expect((await run({ openPaths: under })).removedFiles).toBe(2)
      for (const kept of [[DD, 'ModuleCache.noindex', 'H1'], [DD, 'CompilationCache.noindex'], ['clang', 'ModuleCache', 'H2']]) expect(has(...kept), kept.join('/')).toBe(true)
    })

    it('clears what a removal cut short moved aside, and leaves nothing of its own', async () => {
      start()
      project('App-abc')
      put(DD, '.walnut-removing-1-2-0', 'half.o')
      put('clang', 'ModuleCache', '.walnut-removing-1-2-0', 'half.pcm')
      expect((await run()).removedFiles).toBe(0)
      expect(fs.readdirSync(path.join(root, DD))).toEqual(['App-abc'])
      age(root, 7)
      expect((await run()).removedFiles).toBe(2)
      expect(fs.readdirSync(path.join(root, DD))).toEqual(['App-abc'])
      expect(fs.readdirSync(path.join(root, 'clang', 'ModuleCache'))).toEqual([])
    })

    it('counts the space on disk, not the length of a sparse file', async () => {
      start()
      project('App-abc')
      fs.truncateSync(path.join(root, DD, 'App-abc', 'Index.noindex', 'DataStore', 'u'), 1024 ** 3)
      age(root, 7)
      expect((await run()).removedBytes).toBeLessThan(1024 ** 2)
    })
  })
})
