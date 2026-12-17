/**
 * The files of a split plugin bundle (src/core/plugins/plugin-bundle-files.ts): which
 * packages a bundle imports, that each is evaluated in a turn of its own before the
 * entry runs (2026-11-29: the Mac's last stall over 1 s, one turn that evaluated every
 * package a plugin's private copy of the core imports), and which leftovers go.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import {
  BUNDLE_STALE_MS,
  bundlePackageImports,
  bundleStem,
  keepBundle,
  keptBundles,
  pruneDeadBundles,
  removeBundleFiles,
  removeKeptBundlesNow,
  resetBundleFilesForTesting,
  touchKeptBundles,
  trackBundle,
  SLOW_PACKAGE_MS,
  warmBundlePackages,
} from '../../src/core/plugins/plugin-bundle-files.js'
import { SLOW_ENTRY_MS, noteSlowEvaluation } from '../../src/core/plugins/plugin-module.js'

let dir: string

beforeEach(async () => {
  resetBundleFilesForTesting()
  dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'plugin-bundle-files-'))
})

afterEach(async () => {
  resetBundleFilesForTesting()
  delete (globalThis as Record<string, unknown>).__bundleWarm
  await fsp.rm(dir, { recursive: true, force: true })
})

describe('bundlePackageImports', () => {
  it('reads the npm imports Bun writes, and only those', () => {
    const code = [
      '// @bun',
      'import { createRequire as __cr } from "node:module"; const require = __cr(import.meta.url);',
      'import express from "express";',
      'import {',
      '  load,',
      '  dump as dumpYaml',
      '} from "js-yaml";',
      'import * as zod from "zod";',
      'import "@scope/side-effect";',
      'import fs from "fs";',
      'import { a } from "./plugin-p1-x-abc.mjs";',
      'import express2 from "express";',
      'const s = `',
      'import nope from "not-at-line-start-of-code"`;',
      '  import indented from "indented";',
    ].join('\n')
    expect(bundlePackageImports(code)).toEqual(['express', 'js-yaml', 'zod', '@scope/side-effect'])
  })
})

describe('warmBundlePackages', () => {
  async function fakePackage(name: string): Promise<void> {
    const pkg = path.join(dir, 'node_modules', name)
    await fsp.mkdir(pkg, { recursive: true })
    await fsp.writeFile(path.join(pkg, 'package.json'), JSON.stringify({ name, main: 'index.js' }))
    await fsp.writeFile(path.join(pkg, 'index.js'), [
      'const w = globalThis.__bundleWarm;',
      `w.evaluated.push([${JSON.stringify(name)}, w.turn]);`,
      `module.exports = ${JSON.stringify(name)};`,
    ].join('\n'))
  }

  it('evaluates each package the files import in a turn of its own, before the entry, once', async () => {
    const warm = { turn: 0, evaluated: [] as Array<[string, number]> }
    ;(globalThis as Record<string, unknown>).__bundleWarm = warm
    for (const name of ['pkg-a', 'pkg-b', 'pkg-c']) await fakePackage(name)
    const stem = path.join(dir, `probe-p1-${randomUUID()}`)
    const entry = `${stem}.mjs`
    const chunk = `${stem}-abc123.mjs`
    await fsp.writeFile(entry, 'import a from "pkg-a";\nimport b from "pkg-b";\nexport const value = () => import("./' + path.basename(chunk) + '").then((m) => [a, b, m.c]);\n')
    await fsp.writeFile(chunk, 'import c from "pkg-c";\nimport a from "pkg-a";\nexport { c };\n')

    const packages = [entry, chunk].flatMap((f) => bundlePackageImports(readFileSync(f, 'utf8')))
    const result = await warmBundlePackages(entry, packages, { yieldTurn: async () => { warm.turn++ } })

    expect(result).toEqual({ packages: 3, failed: 0, skipped: 0 })
    expect(warm.evaluated.map(([name]) => name)).toEqual(['pkg-a', 'pkg-b', 'pkg-c'])
    expect(new Set(warm.evaluated.map(([, turn]) => turn)).size).toBe(3)
    // The entry's own imports land on the same module records: nothing is evaluated again.
    const mod = await import(entry)
    expect(await mod.value()).toEqual(['pkg-a', 'pkg-b', 'pkg-c'])
    expect(warm.evaluated).toHaveLength(3)
    // The helper file it imported from is gone.
    expect((await fsp.readdir(dir)).filter((name) => name.endsWith('-warm.mjs'))).toEqual([])
  })

  it('leaves a package that throws to the entry, which reports it as before', async () => {
    const warm = { turn: 0, evaluated: [] as Array<[string, number]> }
    ;(globalThis as Record<string, unknown>).__bundleWarm = warm
    await fakePackage('pkg-ok')
    const entry = path.join(dir, `probe-p1-${randomUUID()}.mjs`)
    await fsp.writeFile(entry, 'import ok from "pkg-ok";\nimport gone from "pkg-not-installed";\nexport default [ok, gone];\n')

    expect(await warmBundlePackages(entry, ['pkg-ok', 'pkg-not-installed'], { yieldTurn: async () => { warm.turn++ } })).toEqual({ packages: 2, failed: 1, skipped: 0 })
    expect(warm.evaluated.map(([name]) => name)).toEqual(['pkg-ok'])
    await expect(import(entry)).rejects.toThrow(/pkg-not-installed/)
  })

  it('stops at its time budget and leaves the rest to the entry', async () => {
    const warm = { turn: 0, evaluated: [] as Array<[string, number]> }
    ;(globalThis as Record<string, unknown>).__bundleWarm = warm
    for (const name of ['pkg-a', 'pkg-b', 'pkg-c']) await fakePackage(name)
    const entry = path.join(dir, `probe-p1-${randomUUID()}.mjs`)
    await fsp.writeFile(entry, 'import a from "pkg-a";\nimport b from "pkg-b";\nimport c from "pkg-c";\nexport default [a, b, c];\n')
    // Each turn the loop gives back takes 40 s of a 100 s budget, on the clock the warm-up reads. The
    // time left for a package is also a real timer (20 s for the second): with 400 ms of a 1 s budget
    // it was 200 ms, and on a loaded host the import itself took longer, so the package was counted
    // done before it was evaluated and the next line failed (2026-12-17).
    let clock = 0
    const result = await warmBundlePackages(entry, ['pkg-a', 'pkg-b', 'pkg-c'], { yieldTurn: async () => { warm.turn++; clock += 40_000 }, budgetMs: 100_000, now: () => clock })

    expect(result).toEqual({ packages: 3, failed: 0, skipped: 1 })
    expect(warm.evaluated.map(([name]) => name)).toEqual(['pkg-a', 'pkg-b'])
    expect((await import(entry)).default).toEqual(['pkg-a', 'pkg-b', 'pkg-c'])
  })
})

describe('warmBundlePackages: the packages slow to evaluate', () => {
  it('names each package that took 100 ms or longer, slowest first, and none when all were quick', async () => {
    // Each fake package spends what the test says on the clock the warm-up reads.
    const spent: Record<string, number> = { 'pkg-quick': 20, 'pkg-slow': 250, 'pkg-slower': 400, 'pkg-edge': 100, 'pkg-under': 99 }
    let clock = 0
    ;(globalThis as Record<string, unknown>).__bundleSpend = (name: string) => { clock += spent[name] ?? 0 }
    for (const name of Object.keys(spent)) {
      const pkg = path.join(dir, 'node_modules', name)
      await fsp.mkdir(pkg, { recursive: true })
      await fsp.writeFile(path.join(pkg, 'package.json'), JSON.stringify({ name, main: 'index.js' }))
      await fsp.writeFile(path.join(pkg, 'index.js'), `globalThis.__bundleSpend(${JSON.stringify(name)});\nmodule.exports = ${JSON.stringify(name)};\n`)
    }
    const entry = path.join(dir, `probe-p1-${randomUUID()}.mjs`)
    await fsp.writeFile(entry, 'export default 1;\n')

    const result = await warmBundlePackages(entry, Object.keys(spent), { now: () => clock, budgetMs: 60_000 })
    expect(result).toEqual({
      packages: 5, failed: 0, skipped: 0,
      slow: [{ package: 'pkg-slower', ms: 400 }, { package: 'pkg-slow', ms: 250 }, { package: 'pkg-edge', ms: 100 }],
    })
    expect(SLOW_PACKAGE_MS).toBe(100)

    // Evaluated once already: a second warm-up of the same packages spends nothing and names none.
    const again = await warmBundlePackages(entry, Object.keys(spent), { now: () => clock, budgetMs: 60_000 })
    expect(again).toEqual({ packages: 5, failed: 0, skipped: 0 })
  })

  it('a plugin entry is named in the log from 100 ms on', () => {
    const lines: Array<{ plugin: string; ms: number }> = []
    expect(noteSlowEvaluation('orchard', 99.9, (f) => lines.push(f))).toBe(false)
    expect(noteSlowEvaluation('orchard', SLOW_ENTRY_MS, (f) => lines.push(f))).toBe(true)
    expect(noteSlowEvaluation('harbour', 417.6, (f) => lines.push(f))).toBe(true)
    expect(lines).toEqual([{ plugin: 'orchard', ms: 100 }, { plugin: 'harbour', ms: 418 }])
  })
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
    const own = bundleStem('mine')
    await touch(`${own}.mjs`, BUNDLE_STALE_MS * 2)
    await touch(`${own}-aaa111.mjs`, BUNDLE_STALE_MS * 2)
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

    expect(await pruneDeadBundles(dir)).toBe(6)

    expect((await fsp.readdir(dir)).sort()).toEqual([
      `${fresh}-bbb222.mjs`, `${fresh}.mjs`, legacyNew, `${live}.mjs`, `${own}-aaa111.mjs`, `${own}.mjs`, 'node_modules', 'notes.txt',
    ].sort())
    // Once per directory per process.
    await touch(`${stale}.mjs`, BUNDLE_STALE_MS + 60_000)
    expect(await pruneDeadBundles(dir)).toBe(0)
  })

  it('a kept bundle is touched while the process keeps it, and its files go at exit', async () => {
    const stem = bundleStem('kept')
    const entry = await touch(`${stem}.mjs`, BUNDLE_STALE_MS * 2)
    const chunk = await touch(`${stem}-zz9.mjs`, BUNDLE_STALE_MS * 2)
    const other = await touch(`other-p${GONE_PID}-${randomUUID()}.mjs`, BUNDLE_STALE_MS * 2)
    keepBundle([entry, chunk])
    expect(keptBundles()).toEqual([entry])
    await touchKeptBundles()
    expect(Date.now() - (await fsp.stat(entry)).mtimeMs).toBeLessThan(60_000)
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
      const stem = bundleStem(name)
      const files = [path.join(dir, `${stem}.mjs`), path.join(dir, `${stem}-abc.mjs`)]
      for (const f of files) await fsp.writeFile(f, '')
      return files
    }
    const never = await make('never')
    await trackBundle(never).release()
    for (const f of never) await expect(fsp.stat(f)).rejects.toThrow()
    expect(keptBundles()).toEqual([])

    const imported = await make('imported')
    const track = trackBundle(imported)
    track.evaluated()
    await track.release()
    for (const f of imported) expect((await fsp.stat(f)).isFile()).toBe(true)
    expect(keptBundles()).toEqual([imported[0]])
    removeKeptBundlesNow()
    for (const f of imported) await expect(fsp.stat(f)).rejects.toThrow()
  })
})
