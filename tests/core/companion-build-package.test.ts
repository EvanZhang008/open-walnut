/**
 * The package this Mac sends its cloud companion (src/core/companion-build/package.ts):
 * the compiled walnut file for the box plus the dist/cli.js shim every box starts
 * a build through (shim.ts). The walnut file source (host-file.ts) is a fake that
 * hands out a small sh script as "the file"; tar, gzip and the shim are real, and
 * the shim runs on this runtime the way a box runs it.
 *
 * Also the running dist's build id (host-server/package.ts), which the walnut file
 * source starts from on a Mac that runs a built checkout.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { execFile, spawn } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-companion-package'))

import { WALNUT_HOME } from '../../src/constants.js'
import {
  _setCompanionCloneForTesting, _setStoreBudgetForTesting, boxRunsPackage, buildCompanionPackage, cachedCompanionPackage, cachedCompanionPackages, commitOfBuildId, companionBuildId, companionTarget, EMPTY_DEPS_HASH, keepCompanionBuild,
} from '../../src/core/companion-build/package.js'
import { COMPANION_SHIM_JS } from '../../src/core/companion-build/shim.js'
import { buildIdOf, installRequestProblem } from '../../src/core/companion-build/wire.js'
import { readRunningBuild } from '../../src/core/host-server/package.js'
import type { HostFile, HostFileSource } from '../../src/core/host-server/host-file.js'
import type { HostFileTarget } from '../../src/core/host-server/host-target.js'

let root = ''
const cacheDir = () => path.join(WALNUT_HOME, 'cache', 'host-server')

/** A fake walnut file: prints its argv and the env a test asks about, exits as told. */
const FAKE_WALNUT = `#!/bin/sh
[ -n "\${FAKE_SLEEP:-}" ] && trap 'echo got-term; exit 0' TERM
printf 'argv:%s\\n' "$*"
printf 'be-bun:%s\\n' "\${BUN_BE_BUN:-unset}"
[ -n "\${FAKE_SLEEP:-}" ] && { while :; do sleep 0.05; done; }
exit "\${FAKE_EXIT:-0}"
`

function fakeSource(opts: { id?: string; version?: string; commit?: string; body?: string; fail?: string } = {}): HostFileSource & { asked: HostFileTarget[] } {
  const id = opts.id ?? '0.7.0-abc1234'
  const version = opts.version ?? '0.7.0'
  const commit = opts.commit ?? 'abc1234'
  const body = Buffer.from(opts.body ?? FAKE_WALNUT)
  const asked: HostFileTarget[] = []
  return {
    asked,
    async buildId() {
      if (opts.fail) throw new Error(opts.fail)
      return { id, version, commit }
    },
    async file(target, say) {
      asked.push(target)
      say?.(`Using the walnut file for ${target} built with this server.`)
      const gz = zlib.gzipSync(body)
      const f: HostFile = {
        id, version, commit, target, gz,
        sha256: crypto.createHash('sha256').update(body).digest('hex'),
        gzSha256: crypto.createHash('sha256').update(gz).digest('hex'),
      }
      return f
    },
  }
}

function untar(tgz: Buffer): Promise<string> {
  const dir = fs.mkdtempSync(path.join(root, 'untar-'))
  const file = path.join(dir, 'p.tgz')
  fs.writeFileSync(file, tgz)
  return new Promise((resolve, reject) => {
    // -p: the modes the package records, not this process's umask on them.
    execFile('tar', ['-xpzf', file, '-C', dir], (err) => { if (err) reject(err); else resolve(dir) })
  })
}

function listTgz(tgz: Buffer): Promise<string[]> {
  const file = path.join(root, `list-${Math.random().toString(36).slice(2)}.tgz`)
  fs.writeFileSync(file, tgz)
  return new Promise((resolve, reject) => {
    execFile('tar', ['-tzf', file], (err, out) => {
      fs.rmSync(file, { force: true })
      if (err) reject(err)
      else resolve(out.split('\n').map((l) => l.replace(/^\.\//, '')).filter((l) => l && !l.endsWith('/')).sort())
    })
  })
}

/** Run the shim the way a box does: `<runtime> dist/cli.js <args>`, on this runtime. */
function runShim(dir: string, args: string[], env: NodeJS.ProcessEnv = {}): Promise<{ code: number | null; out: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(dir, 'dist', 'cli.js'), ...args], {
      cwd: dir, env: { PATH: process.env.PATH, HOME: root, ...env }, stdio: ['ignore', 'pipe', 'pipe'],
    })
    let out = ''
    child.stdout.setEncoding('utf8').on('data', (s: string) => { out += s })
    child.stderr.setEncoding('utf8').on('data', (s: string) => { out += s })
    child.once('error', reject)
    child.once('close', (code) => resolve({ code, out }))
  })
}

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-companion-pkg-')))
})

afterEach(() => {
  _setCompanionCloneForTesting(null)
  fs.rmSync(root, { recursive: true, force: true })
  fs.rmSync(cacheDir(), { recursive: true, force: true })
})

describe('the companion package', () => {
  it('is the walnut file for the box target and the shim, with no dependencies', async () => {
    const source = fakeSource()
    const said: string[] = []
    const pkg = await buildCompanionPackage({ platform: 'linux', arch: 'arm64' }, { source, say: (m) => said.push(m) })
    expect(source.asked).toEqual(['linux-arm64'])
    expect(said).toEqual(['Using the walnut file for linux-arm64 built with this server.'])
    expect(pkg).toMatchObject({ id: '0.7.0-abc1234', version: '0.7.0', commit: 'abc1234', dependencies: {}, optionalDependencies: {}, companionDepsHash: EMPTY_DEPS_HASH })
    expect(JSON.parse(pkg.appPackageJson)).toEqual({ name: 'open-walnut', version: '0.7.0', private: true, type: 'module' })
    expect(await listTgz(pkg.tgz)).toEqual(['package/dist/cli.js', 'package/walnut'])
    const dir = await untar(pkg.tgz)
    expect(fs.readFileSync(path.join(dir, 'package', 'walnut'), 'utf8')).toBe(FAKE_WALNUT)
    expect(fs.statSync(path.join(dir, 'package', 'walnut')).mode & 0o111).toBe(0o111)
    expect(fs.readFileSync(path.join(dir, 'package', 'dist', 'cli.js'), 'utf8')).toBe(COMPANION_SHIM_JS)
    expect(fs.existsSync(path.join(cacheDir(), '0.7.0-abc1234-companion-linux-arm64.tgz'))).toBe(true)
  })

  it('makes an install request any box takes, a box from before the compiled file included', async () => {
    const pkg = await buildCompanionPackage({ platform: 'linux', arch: 'x64' }, { source: fakeSource() })
    // The request mac.ts sends (wire.ts InstallRequest), checked as every box version checks it.
    const req = { id: pkg.id, depsHash: pkg.companionDepsHash, dependencies: pkg.dependencies, optionalDependencies: pkg.optionalDependencies, appPackageJson: pkg.appPackageJson }
    expect(installRequestProblem(req)).toBeNull()
  })

  it('is packed by the server itself, straight into the cache: no tar is run and no other copy reaches the disk', async () => {
    // 2026-12-10: every new build wrote the unpacked walnut file to a work dir, the archive beside
    // it and the archive again into the cache (325 MB for an 87 MB package, at each deploy). And a
    // Mac's own tar added an AppleDouble `._` member for a file with extended attributes.
    const bin = fs.mkdtempSync(path.join(root, 'bin-'))
    const seen = path.join(bin, 'seen')
    fs.writeFileSync(path.join(bin, 'tar'), `#!/bin/sh\nprintf 'run\\n' >> '${seen}'\nexit 1\n`, { mode: 0o755 })
    const saved = process.env.PATH
    process.env.PATH = `${bin}${path.delimiter}${saved ?? ''}`
    const written: string[] = []
    const writeFile = vi.spyOn(fs.promises, 'writeFile')
    const stream = vi.spyOn(fs, 'createWriteStream')
    const workDir = vi.spyOn(fs.promises, 'mkdtemp')
    const before = Math.floor(Date.now() / 1000)
    let pkg: Awaited<ReturnType<typeof buildCompanionPackage>>
    try {
      pkg = await buildCompanionPackage({ platform: 'linux', arch: 'arm64' }, { source: fakeSource({ id: '0.7.0-ccc0001', commit: 'ccc0001' }) })
      written.push(...writeFile.mock.calls.map((c) => path.basename(String(c[0]))), ...stream.mock.calls.map((c) => path.basename(String(c[0]))))
      expect(workDir).not.toHaveBeenCalled()
    } finally {
      process.env.PATH = saved
      writeFile.mockRestore(); stream.mockRestore(); workDir.mockRestore()
    }
    expect(fs.existsSync(seen)).toBe(false)
    const name = '0.7.0-ccc0001-companion-linux-arm64.tgz'
    // The archive once, and its facts: nothing else.
    expect(written.sort()).toEqual([`${name}.json.tmp`, `${name}.tmp`])
    expect(fs.readdirSync(cacheDir()).sort()).toEqual([name, `${name}.json`])
    expect(fs.readFileSync(path.join(cacheDir(), name)).equals(pkg.tgz)).toBe(true)
    expect(await listTgz(pkg.tgz)).toEqual(['package/dist/cli.js', 'package/walnut'])
    // Its entries carry the time it was packed: a box ages a build's directory by its mtime.
    const dir = await untar(pkg.tgz)
    for (const entry of ['package', 'package/walnut', 'package/dist', 'package/dist/cli.js']) {
      const at = Math.floor(fs.statSync(path.join(dir, entry)).mtimeMs / 1000)
      expect(at, entry).toBeGreaterThanOrEqual(before - 1)
      expect(at, entry).toBeLessThanOrEqual(Math.floor(Date.now() / 1000) + 1)
    }
    expect(fs.statSync(path.join(dir, 'package', 'dist', 'cli.js')).mode & 0o777).toBe(0o755)
    expect(fs.statSync(path.join(dir, 'package', 'walnut')).mode & 0o777).toBe(0o755)
  })

  it('a pack a stopped server left half written goes once it is an hour old, a fresh one stays', async () => {
    fs.mkdirSync(cacheDir(), { recursive: true })
    const old = path.join(cacheDir(), '0.6.9-aaa0001-companion-linux-arm64.tgz.tmp')
    const fresh = path.join(cacheDir(), '0.6.9-bbb0002-companion-linux-arm64.tgz.tmp')
    fs.writeFileSync(old, 'half a package')
    fs.writeFileSync(fresh, 'a pack still running')
    const twoHoursAgo = new Date(Date.now() - 2 * 3_600_000)
    fs.utimesSync(old, twoHoursAgo, twoHoursAgo)
    await buildCompanionPackage({ platform: 'linux', arch: 'arm64' }, { source: fakeSource({ id: '0.7.0-ddd0003', commit: 'ddd0003' }) })
    expect(fs.existsSync(old)).toBe(false)
    expect(fs.existsSync(fresh)).toBe(true)
  })

  it('names the target the box runs: glibc Linux or a Mac, x64 or arm64; refuses anything else', () => {
    expect(companionTarget('linux', 'arm64')).toBe('linux-arm64')
    expect(companionTarget('linux', 'x64')).toBe('linux-x64')
    expect(companionTarget('darwin', 'arm64')).toBe('darwin-arm64')
    expect(() => companionTarget('win32', 'x64')).toThrow(/linux and darwin only/)
    expect(() => companionTarget('linux', 'ia32')).toThrow(/x64 and arm64 only/)
  })

  it('goes only to a box that can run it: a system with a walnut file, and a runtime that starts the shim', () => {
    // Node 22 from scripts/cloud/setup.sh before bun; bun reports a current Node version.
    expect(boxRunsPackage({ platform: 'linux', arch: 'arm64', node: 'v22.23.4' })).toBeNull()
    expect(boxRunsPackage({ platform: 'linux', arch: 'x64', node: 'v24.3.0' })).toBeNull()
    expect(boxRunsPackage({ platform: 'linux', arch: 'x64', node: 'v14.21.3' })).toMatch(/runs Node v14\.21\.3, .*Node 16 or newer, or bun\. Run scripts\/cloud\/setup\.sh/)
    expect(boxRunsPackage({ platform: 'linux', arch: 'x64', node: '' })).toMatch(/did not say which Node it runs/)
    expect(boxRunsPackage({ platform: 'linux', arch: 'x64' })).toMatch(/did not say which Node it runs/)
    expect(boxRunsPackage({ platform: 'freebsd', arch: 'x64', node: 'v22.0.0' })).toMatch(/linux and darwin only/)
    expect(boxRunsPackage({ platform: 'linux', arch: 'ppc64', node: 'v22.0.0' })).toMatch(/x64 and arm64 only/)
  })

  it('answers the cached package for the same file, and packs again for another', async () => {
    const first = await buildCompanionPackage({ platform: 'linux', arch: 'arm64' }, { source: fakeSource() })
    const again = await buildCompanionPackage({ platform: 'linux', arch: 'arm64' }, { source: fakeSource() })
    expect(again.tgz.equals(first.tgz)).toBe(true)
    // Same id, another file (a rebuilt cache entry): the package follows the file.
    const other = await buildCompanionPackage({ platform: 'linux', arch: 'arm64' }, { source: fakeSource({ body: `${FAKE_WALNUT}# other\n` }) })
    expect(other.fileSha256).not.toBe(first.fileSha256)
    const dir = await untar(other.tgz)
    expect(fs.readFileSync(path.join(dir, 'package', 'walnut'), 'utf8')).toContain('# other')
  })

  // The cache orders packages by their file's time: give each build its own second, in order,
  // instead of waiting for the clock to move between builds.
  function stampBuilt(id: string, i: number): void {
    const t = new Date(Date.UTC(2026, 0, 1, 0, 0, i))
    const f = path.join(cacheDir(), `${id}-companion-linux-arm64.tgz`)
    if (fs.existsSync(f)) fs.utimesSync(f, t, t)
  }

  it('keeps the package in use and the one before it', async () => {
    for (const [i, commit] of ['aaa0001', 'aaa0002', 'aaa0003', 'aaa0004'].entries()) {
      await buildCompanionPackage({ platform: 'linux', arch: 'arm64' }, { source: fakeSource({ id: `0.7.0-${commit}`, commit }) })
      stampBuilt(`0.7.0-${commit}`, i)
    }
    const kept = fs.readdirSync(cacheDir()).filter((n) => n.endsWith('.tgz')).sort()
    expect(kept).toEqual(['0.7.0-aaa0003-companion-linux-arm64.tgz', '0.7.0-aaa0004-companion-linux-arm64.tgz'])
    expect(fs.readdirSync(cacheDir()).filter((n) => n.endsWith('.tgz.json')).sort()).toEqual(kept.map((n) => `${n}.json`))
  })

  it('keeps the builds it is asked to keep beside the newest two, and lists and reads them back', async () => {
    const box = { platform: 'linux', arch: 'arm64' }
    for (const [i, commit] of ['bbb0001', 'bbb0002', 'bbb0003', 'bbb0004'].entries()) {
      await buildCompanionPackage(box, { source: fakeSource({ id: `0.7.0-${commit}`, commit, body: `${FAKE_WALNUT}# ${commit}\n` }), keep: ['0.7.0-bbb0001'] })
      stampBuilt(`0.7.0-${commit}`, i)
    }
    expect((await cachedCompanionPackages(box)).map((c) => c.id)).toEqual(['0.7.0-bbb0004', '0.7.0-bbb0003', '0.7.0-bbb0001'])
    const back = await cachedCompanionPackage('0.7.0-bbb0001', box)
    expect(back).toMatchObject({ id: '0.7.0-bbb0001', version: '0.7.0', commit: 'bbb0001', dependencies: {}, companionDepsHash: EMPTY_DEPS_HASH })
    expect(fs.readFileSync(path.join(await untar(back!.tgz), 'package', 'walnut'), 'utf8')).toContain('# bbb0001')
    expect(await cachedCompanionPackage('0.7.0-bbb0002', box)).toBeNull()
    // A package kept by an older build (its facts file holds only the file's sha256) reads too.
    const meta = path.join(cacheDir(), '0.7.0-bbb0003-companion-linux-arm64.tgz.json')
    fs.writeFileSync(meta, JSON.stringify({ fileSha256: 'f'.repeat(64) }))
    expect(await cachedCompanionPackage('0.7.0-bbb0003', box)).toMatchObject({ version: '0.7.0', commit: 'bbb0003', fileSha256: 'f'.repeat(64) })
    // Another system's packages are not listed; a build of uncommitted changes names no commit.
    expect(await cachedCompanionPackages({ platform: 'linux', arch: 'x64' })).toEqual([])
    expect(commitOfBuildId('0.7.0-abc1234-d1a2b3c')).toBeNull()
    expect(commitOfBuildId('0.7.0-abc1234')).toBe('abc1234')
  })

  it('the build id is the walnut file source\'s, and its error says why there is none', async () => {
    expect(await companionBuildId(fakeSource())).toBe('0.7.0-abc1234')
    await expect(companionBuildId(fakeSource({ fail: 'This server runs from source, not from a build' }))).rejects.toThrow(/runs from source/)
  })
})

describe('a build kept while the update gate holds it', () => {
  /** A source whose file lies beside the build on disk, as a compiled server's sibling does (host-file.ts plainFile). */
  function plainSource(id: string, commit: string, body = FAKE_WALNUT): HostFileSource & { asked: HostFileTarget[] } {
    const plain = path.join(root, `walnut-linux-arm64-${commit}`)
    fs.writeFileSync(plain, body, { mode: 0o755 })
    const inner = fakeSource({ id, commit, body })
    return { ...inner, async file(target, say) { return { ...(await inner.file(target, say)), plainFile: plain } } }
  }
  const box = { platform: 'linux', arch: 'arm64' }

  it('writes no package: the walnut file is cloned, and packed only when a send picks it', async () => {
    // 2026-12-15: while the gate held, each start of the Mac's server packed its new build (an 87 MB
    // archive, 22 starts a day, about 2 GB written) and none of them was sent in two days.
    const clones: Array<[string, string]> = []
    _setCompanionCloneForTesting(async (from, to) => { clones.push([from, to]); fs.copyFileSync(from, to) })
    // Each keep a second later than the one before: the cache orders kept builds by that time.
    let clock = Date.now() - 60_000
    const utimes = fs.promises.utimes.bind(fs.promises)
    const spaced = vi.spyOn(fs.promises, 'utimes').mockImplementation(async (f, a, m) => {
      clock += 1000
      return utimes(f, m instanceof Date ? new Date(clock) : m, m instanceof Date ? new Date(clock) : m)
    })
    const stream = vi.spyOn(fs, 'createWriteStream')
    try {
      for (let i = 1; i <= 5; i++) {
        expect(await keepCompanionBuild(box, { source: plainSource(`0.7.0-eee000${i}`, `eee000${i}`), keep: ['0.7.0-eee0001'] })).toBe('kept')
      }
      // No archive was written for any of them.
      expect(stream).not.toHaveBeenCalled()
    } finally { stream.mockRestore(); spaced.mockRestore() }
    expect(clones).toHaveLength(5)
    expect(fs.readdirSync(cacheDir()).filter((n) => n.endsWith('.tgz'))).toEqual([])
    // Listed as kept builds, newest first; the cache keeps the newest two and the ones `keep` names.
    expect((await cachedCompanionPackages(box)).map((c) => c.id)).toEqual(['0.7.0-eee0005', '0.7.0-eee0004', '0.7.0-eee0001'])
    // A second keep of a kept build clones nothing.
    expect(await keepCompanionBuild(box, { source: plainSource('0.7.0-eee0005', 'eee0005') })).toBe('kept')
    expect(clones).toHaveLength(5)

    // A send picks one: packed now, once, the same package buildCompanionPackage makes.
    const pkg = await cachedCompanionPackage('0.7.0-eee0004', box)
    expect(pkg).toMatchObject({ id: '0.7.0-eee0004', version: '0.7.0', commit: 'eee0004', fileSha256: crypto.createHash('sha256').update(FAKE_WALNUT).digest('hex') })
    expect(await listTgz(pkg!.tgz)).toEqual(['package/dist/cli.js', 'package/walnut'])
    const dir = await untar(pkg!.tgz)
    expect(fs.readFileSync(path.join(dir, 'package', 'walnut'), 'utf8')).toBe(FAKE_WALNUT)
    const names = fs.readdirSync(cacheDir())
    expect(names).toContain('0.7.0-eee0004-companion-linux-arm64.tgz')
    expect(names).not.toContain('0.7.0-eee0004-companion-linux-arm64.walnut')
    expect((await cachedCompanionPackages(box)).map((c) => c.id)).toContain('0.7.0-eee0004')
    expect((await cachedCompanionPackage('0.7.0-eee0004', box))!.tgz.equals(pkg!.tgz)).toBe(true)
  })

  it('over the byte budget the last of `keep` goes first: a candidate a keep line names outlives newer recent builds', async () => {
    // 2026-12-17: the 6 recent builds were listed before the keep-line candidates and the budget
    // dropped the oldest first, so every candidate went; green-builds named c33f091936 and the Mac
    // held no package of it.
    _setCompanionCloneForTesting(async (from, to) => { fs.copyFileSync(from, to) })
    const size = Buffer.byteLength(FAKE_WALNUT)
    _setStoreBudgetForTesting(3 * size + 10)
    let clock = Date.now() - 60_000
    const utimes = fs.promises.utimes.bind(fs.promises)
    const spaced = vi.spyOn(fs.promises, 'utimes').mockImplementation(async (f, a, m) => {
      clock += 1000
      return utimes(f, m instanceof Date ? new Date(clock) : m, m instanceof Date ? new Date(clock) : m)
    })
    const ids = Array.from({ length: 6 }, (_, i) => `0.7.0-fff000${i + 1}`)
    const candidate = ids[0]!
    try {
      for (let i = 0; i < ids.length; i++) {
        // keptWhileHeld's order: this build, the candidate, then the recent ones newest first.
        const keep = [...new Set([ids[i]!, candidate, ...ids.slice(1, i).reverse()])]
        expect(await keepCompanionBuild(box, { source: plainSource(ids[i]!, `fff000${i + 1}`), keep })).toBe('kept')
        const stored = fs.readdirSync(cacheDir()).filter((n) => /\.(walnut|tgz)$/.test(n))
        expect(stored.reduce((n, f) => n + fs.statSync(path.join(cacheDir(), f)).size, 0)).toBeLessThanOrEqual(3 * size + 10)
      }
    } finally { spaced.mockRestore(); _setStoreBudgetForTesting(null) }
    // The oldest build stays because a keep line names it; the newest two stay always; the recent ones went.
    expect((await cachedCompanionPackages(box)).map((c) => c.id)).toEqual(['0.7.0-fff0006', '0.7.0-fff0005', candidate])
  })

  it('stays under the byte budget, kept files and packages together, whatever `keep` names', async () => {
    // 2026-12-15: with 6 recent and 8 candidate builds kept as plain files, the Mac's cache held
    // 12 builds, 1.8 GB, on a disk under its free-space floor.
    _setCompanionCloneForTesting(async (from, to) => { fs.copyFileSync(from, to) })
    const size = Buffer.byteLength(FAKE_WALNUT)
    _setStoreBudgetForTesting(3 * size + 10)
    let clock = Date.now() - 60_000
    const utimes = fs.promises.utimes.bind(fs.promises)
    const spaced = vi.spyOn(fs.promises, 'utimes').mockImplementation(async (f, a, m) => {
      clock += 1000
      return utimes(f, m instanceof Date ? new Date(clock) : m, m instanceof Date ? new Date(clock) : m)
    })
    const ids = Array.from({ length: 8 }, (_, i) => `0.7.0-ddd000${i + 1}`)
    try {
      for (let i = 0; i < ids.length; i++) {
        // `keep` names this build first, then every earlier one (mac.ts keptWhileHeld's order).
        const keep = [ids[i]!, ...ids.slice(0, i).reverse()]
        expect(await keepCompanionBuild(box, { source: plainSource(ids[i]!, `ddd000${i + 1}`), keep })).toBe('kept')
        const stored = fs.readdirSync(cacheDir()).filter((n) => /\.(walnut|tgz)$/.test(n))
        const bytes = stored.reduce((n, f) => n + fs.statSync(path.join(cacheDir(), f)).size, 0)
        expect(bytes).toBeLessThanOrEqual(3 * size + 10)
        expect(stored).toContain(`${ids[i]}-companion-linux-arm64.walnut`)
      }
    } finally { spaced.mockRestore(); _setStoreBudgetForTesting(null) }
    // The newest builds stay; the oldest went first.
    expect((await cachedCompanionPackages(box)).map((c) => c.id)).toEqual(['0.7.0-ddd0008', '0.7.0-ddd0007', '0.7.0-ddd0006'])
  })

  it('is packed as before where no clone can be made', async () => {
    _setCompanionCloneForTesting(async () => { throw Object.assign(new Error('clones not supported'), { code: 'ENOTSUP' }) })
    expect(await keepCompanionBuild(box, { source: plainSource('0.7.0-fff0001', 'fff0001') })).toBe('packed')
    expect(fs.readdirSync(cacheDir()).sort()).toEqual(['0.7.0-fff0001-companion-linux-arm64.tgz', '0.7.0-fff0001-companion-linux-arm64.tgz.json'])
    // And a file beside the build written again since it was read: its clone is not the build's file.
    _setCompanionCloneForTesting(async (_from, to) => { fs.writeFileSync(to, '#!/bin/sh\necho another build\n') })
    expect(await keepCompanionBuild(box, { source: plainSource('0.7.0-fff0003', 'fff0003') })).toBe('packed')
    expect(fs.readdirSync(cacheDir()).filter((n) => n.includes('fff0003')).sort()).toEqual(['0.7.0-fff0003-companion-linux-arm64.tgz', '0.7.0-fff0003-companion-linux-arm64.tgz.json'])
    // And a file from the cache (no plain file beside the build) too.
    expect(await keepCompanionBuild(box, { source: fakeSource({ id: '0.7.0-fff0002', commit: 'fff0002' }) })).toBe('packed')
    expect((await cachedCompanionPackages(box)).map((c) => c.id).sort()).toEqual(['0.7.0-fff0002', '0.7.0-fff0003'])
  })

  it('the build just stored stays whatever times the other files carry, and one tick of the clock orders by id, not by which stat answered first', async () => {
    // 2026-12-18: three builds packed within one tick of the clock (a few ms on Linux) shared an
    // mtime, the order came from which stat answered first, and a guard run kept fff0001 over fff0003.
    _setCompanionCloneForTesting(async () => { throw Object.assign(new Error('clones not supported'), { code: 'ENOTSUP' }) })
    for (const n of [7, 6, 8]) expect(await keepCompanionBuild(box, { source: plainSource(`0.7.0-fff000${n}`, `fff000${n}`) })).toBe('packed')
    // The older builds all carry one time, and one later than the next build's own.
    const later = new Date(Date.now() + 3_600_000)
    for (const f of fs.readdirSync(cacheDir())) fs.utimesSync(path.join(cacheDir(), f), later, later)
    expect(await keepCompanionBuild(box, { source: plainSource('0.7.0-fff0001', 'fff0001') })).toBe('packed')
    expect((await cachedCompanionPackages(box)).map((c) => c.id).sort()).toEqual(['0.7.0-fff0001', '0.7.0-fff0008'])
  })

  it('clones for real on a file system that has clones, and leaves nothing behind where it has none', async () => {
    const source = plainSource('0.7.0-aab0001', 'aab0001')
    const how = await keepCompanionBuild(box, { source })
    const names = fs.readdirSync(cacheDir()).sort()
    if (how === 'kept') expect(names).toEqual(['0.7.0-aab0001-companion-linux-arm64.walnut', '0.7.0-aab0001-companion-linux-arm64.walnut.json'])
    else expect(names).toEqual(['0.7.0-aab0001-companion-linux-arm64.tgz', '0.7.0-aab0001-companion-linux-arm64.tgz.json'])
    expect(await listTgz((await cachedCompanionPackage('0.7.0-aab0001', box))!.tgz)).toEqual(['package/dist/cli.js', 'package/walnut'])
  })
})

describe('the shim a box starts the file through', () => {
  async function unpacked(body?: string): Promise<string> {
    const pkg = await buildCompanionPackage({ platform: 'linux', arch: 'arm64' }, { source: fakeSource(body ? { body } : {}) })
    return path.join(await untar(pkg.tgz), 'package')
  }

  it('starts ../walnut with the same arguments and ends with its exit code', async () => {
    const dir = await unpacked()
    const r = await runShim(dir, ['web', '--port', '3456'])
    expect(r).toEqual({ code: 0, out: 'argv:web --port 3456\nbe-bun:unset\n' })
    expect((await runShim(dir, ['--version'], { FAKE_EXIT: '7' })).code).toBe(7)
  })

  it('never passes BUN_BE_BUN on: a box running the compiled file starts the shim with its file told to be bun', async () => {
    const dir = await unpacked()
    expect((await runShim(dir, ['--version'], { BUN_BE_BUN: '1' })).out).toContain('be-bun:unset')
  })

  it('passes SIGTERM on and exits once the file has', async () => {
    const dir = await unpacked()
    const child = spawn(process.execPath, [path.join(dir, 'dist', 'cli.js'), 'web'], { env: { PATH: process.env.PATH, HOME: root, FAKE_SLEEP: '1' }, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    child.stdout.setEncoding('utf8').on('data', (s: string) => { out += s })
    for (const end = Date.now() + 10_000; !out.includes('argv:'); await new Promise((r) => setTimeout(r, 25))) {
      if (Date.now() > end) throw new Error(`the file did not start: ${out}`)
    }
    child.kill('SIGTERM')
    const code = await new Promise<number | null>((resolve) => child.once('close', (c) => resolve(c)))
    expect(out).toContain('got-term')
    expect(code).toBe(0)
  })

  it('under the launcher, stops a walnut file an earlier shim left running, and only that', async () => {
    const hostRoot = path.join(root, 'host')
    const appDir = path.join(hostRoot, 'app', '0.7.0-abc1234')
    const pkg = await buildCompanionPackage({ platform: 'linux', arch: 'arm64' }, { source: fakeSource() })
    fs.mkdirSync(appDir, { recursive: true })
    await new Promise<void>((resolve, reject) => {
      const file = path.join(root, 'p.tgz')
      fs.writeFileSync(file, pkg.tgz)
      execFile('tar', ['-xzf', file, '-C', appDir, '--strip-components=1'], (err) => { if (err) reject(err); else resolve() })
    })
    // An orphan: the walnut file's web, started under this root, whose shim is gone.
    const orphan = spawn(path.join(appDir, 'walnut'), ['web'], { env: { PATH: process.env.PATH, FAKE_SLEEP: '1' }, stdio: 'ignore' })
    // A process the pid file may name by mistake (a recycled pid): never touched.
    const bystander = spawn('/bin/sh', ['-c', 'while :; do sleep 0.05; done'], { stdio: 'ignore' })
    try {
      fs.mkdirSync(path.join(hostRoot, 'companion'), { recursive: true })
      const env = { WALNUT_COMPANION_ROOT: hostRoot, WALNUT_COMPANION_LAUNCHER: '1' }
      fs.writeFileSync(path.join(hostRoot, 'companion', 'file-server.pid'), `${bystander.pid}\n`)
      const first = await runShim(appDir, ['web'], env)
      expect(first.code).toBe(0)
      expect(bystander.exitCode).toBeNull()

      fs.writeFileSync(path.join(hostRoot, 'companion', 'file-server.pid'), `${orphan.pid}\n`)
      const second = await runShim(appDir, ['web'], env)
      expect(second.code).toBe(0)
      expect(second.out).toContain(`a walnut file from an earlier start (pid ${orphan.pid}) is still running; sending SIGTERM`)
      await new Promise<void>((resolve) => { if (orphan.exitCode !== null || orphan.signalCode !== null) resolve(); else orphan.once('exit', () => resolve()) })
      // The shim names its own file while it runs, and removes the note when the file ends.
      expect(fs.existsSync(path.join(hostRoot, 'companion', 'file-server.pid'))).toBe(false)
    } finally {
      for (const c of [orphan, bystander]) if (c.exitCode === null && c.signalCode === null) c.kill('SIGKILL')
    }
  })

  it('is plain JavaScript with node: builtins only, so a box from before the compiled file runs it on Node', () => {
    const imports = [...COMPANION_SHIM_JS.matchAll(/^import .* from '([^']+)'$/gm)].map((m) => m[1])
    expect(imports.length).toBeGreaterThan(0)
    expect(imports.filter((s) => !s.startsWith('node:'))).toEqual([])
    expect(COMPANION_SHIM_JS.split('\n')[0]).toBe('#!/usr/bin/env node')
  })
})

describe('the running dist', () => {
  function distWith(info: Record<string, unknown>): { distDir: string; root: string } {
    const dir = fs.mkdtempSync(path.join(root, 'dist-'))
    fs.mkdirSync(path.join(dir, 'dist'))
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'open-walnut', version: '0.6.14' }))
    fs.writeFileSync(path.join(dir, 'dist', 'build-info.json'), JSON.stringify(info))
    return { distDir: path.join(dir, 'dist'), root: dir }
  }

  it('keeps the id it always had (the host file and the companion package are named by it)', async () => {
    const info = { version: '0.6.14', commit: '5408d5875', branch: 'main', builtAt: '2026-10-20T10:00:00.000Z', dirty: false }
    const got = await readRunningBuild(distWith(info))
    expect(got).toEqual({ id: '0.6.14-5408d5875', info })
    expect(got.id).toBe(buildIdOf(info))
  })

  it('marks a dirty build with a hash of its build time', async () => {
    const got = await readRunningBuild(distWith({ version: '0.6.14', commit: 'abc1234', builtAt: '2026-10-20T10:00:00.000Z', dirty: true }))
    expect(got.id).toMatch(/^0\.6\.14-abc1234-d[a-f0-9]{6}$/)
  })
})
