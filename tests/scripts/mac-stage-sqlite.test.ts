/**
 * Run 6960f5 (2026-12-10): the Mac rehearsal's B ran on Apple's SQLite, because the stage (made on Linux) carried no
 * vendor/sqlite/darwin; production carries Walnut's own build. The stage now refuses to pack without the pinned build
 * (real/mac/stage-sqlite.ts sqliteStageRefusal), packs it beside dist, and prepare.sh fails when B would load another
 * (mac-load-check.ts, loadedSqliteRefusal). Libraries here are made-up bytes with a Mach-O header, never a real build.
 */
import { afterAll, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { distTarArgs, LOADED_OPTIONS, loadedSqliteRefusal, sqliteStageRefusal, STAGE_SQLITE_DIR, STAGE_SQLITE_FILES } from '../../scripts/leader-switch/real/mac/stage-sqlite.js'
import { SQLITE_VERSION, wantedStamp } from '../../scripts/build-sqlite-dylib.mjs'

const REPO = path.resolve(import.meta.dirname, '../..')
const STAGE = path.join(REPO, 'scripts/leader-switch/real/mac/make-mac-stage.ts')
const made: string[] = []
const tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'stage-sqlite-')); made.push(d); return d }
afterAll(() => { for (const d of made) fs.rmSync(d, { recursive: true, force: true }) })

/** A universal Mach-O header naming the given CPU types (arm64 0x0100000c, x86_64 0x01000007), then padding and the version string. */
function fat(cpus: number[], version = SQLITE_VERSION): Buffer {
  const b = Buffer.alloc(8 + cpus.length * 20 + 64)
  b.writeUInt32BE(0xcafebabe, 0)
  b.writeUInt32BE(cpus.length, 4)
  cpus.forEach((c, i) => b.writeUInt32BE(c, 8 + i * 20))
  // As clang lays it out: the last byte of the constant before the version array need not be NUL.
  return Buffer.concat([b, Buffer.from(`x${version}\0`)])
}
function libDir(over: { lib?: Buffer | null; stamp?: unknown } = {}): string {
  const d = tmp()
  if (over.lib !== null) fs.writeFileSync(path.join(d, 'libsqlite3.dylib'), over.lib ?? fat([0x01000007, 0x0100000c]))
  if (over.stamp !== null) fs.writeFileSync(path.join(d, 'stamp.json'), typeof over.stamp === 'string' ? over.stamp : JSON.stringify(over.stamp ?? wantedStamp(), null, 2))
  return d
}

describe('the stage packs Walnut\'s own SQLite or refuses', () => {
  it('passes a universal library with arm64 and the pinned build\'s stamp', () => {
    expect(sqliteStageRefusal(libDir())).toBeNull()
  })
  it.each([
    ['no library', { lib: null }, /no .*libsqlite3\.dylib: build it on a Mac/],
    ['no stamp', { stamp: null }, /no .*stamp\.json/],
    ['a stamp that is not JSON', { stamp: 'nope' }, /not JSON/],
    ['a stamp of another SQLite version', { stamp: { ...wantedStamp(), version: '3.0.0' } }, /not the pinned build's/],
    ['a stamp of other defines', { stamp: { ...wantedStamp(), defines: [] } }, /not the pinned build's/],
    ['a Linux library (ELF)', { lib: Buffer.concat([Buffer.from('\x7fELF'), Buffer.alloc(64)]) }, /not a universal Mach-O/],
    ['a thin x86_64-only build', { lib: fat([0x01000007]) }, /no arm64/],
    ['an empty file', { lib: Buffer.alloc(0) }, /not a universal Mach-O/],
    ['an older build with the pinned stamp copied beside it', { lib: fat([0x01000007, 0x0100000c], '3.45.1') }, /does not carry SQLite/],
    ['a build whose version only ends in the pinned one (13.53.4)', { lib: fat([0x01000007, 0x0100000c], `1${SQLITE_VERSION}`) }, /does not carry SQLite/],
  ])('refuses %s', (_n, over, re) => {
    expect(sqliteStageRefusal(libDir(over as never))).toMatch(re)
  })
  it('refuses a folder where the library is a directory', () => {
    const d = libDir({ lib: null })
    fs.mkdirSync(path.join(d, 'libsqlite3.dylib'))
    expect(sqliteStageRefusal(d)).toMatch(/no .*libsqlite3\.dylib/)
  })
  it('make-mac-stage.ts exits 2 before packing anything when --sqlite has no library', () => {
    const sd = tmp()
    fs.chmodSync(sd, 0o700)
    const empty = tmp()
    const r = spawnSync(process.execPath, [STAGE, sd, '--gate', path.join(sd, 'gate.txt'), '--cd', 'clouddev', '--evidence', path.join(os.tmpdir(), 'ev-x'), '--freeze-repo', '/Users/sam/w', '--task', 'b6fd2d93-10e7-5e05-a3cc-cdb59ec92da2', '--sqlite', empty], { encoding: 'utf8' })
    expect(r.status, r.stderr).toBe(2)
    expect(r.stderr).toMatch(/^--sqlite: no .*libsqlite3\.dylib/m)
    expect(fs.readdirSync(sd)).toEqual([])
  })
  it('red: make-mac-stage.ts refuses a raw gate output as --gate (the Mac\'s process list never leaves the Mac), before it reads the tree or packs anything', () => {
    const sd = tmp()
    fs.chmodSync(sd, 0o700)
    fs.writeFileSync(path.join(sd, 'gate.txt'), '@@ uname\nDarwin arm64\n@@ ps\n  1 0 Thu Dec  3 08:00:00 2026 0 ?? /sbin/launchd\n')
    const r = spawnSync(process.execPath, [STAGE, sd, '--gate', path.join(sd, 'gate.txt'), '--cd', 'clouddev', '--evidence', path.join(os.tmpdir(), 'ev-x'), '--freeze-repo', '/Users/sam/w', '--task', 'b6fd2d93-10e7-5e05-a3cc-cdb59ec92da2', '--sqlite', libDir()], { encoding: 'utf8' })
    expect(r.status, r.stderr).toBe(2)
    expect(r.stderr).toMatch(/^--gate: this is gate\.sh's raw output \(the Mac's whole process list\), which never leaves the Mac/m)
    expect(fs.readdirSync(sd)).toEqual(['gate.txt'])
  })
  it('dist.tgz\'s tar carries the library and its stamp under vendor/sqlite/darwin beside dist, without Linux daemons or maps', () => {
    const repo = tmp()
    fs.mkdirSync(path.join(repo, 'dist/daemon-binaries'), { recursive: true })
    for (const f of ['dist/web.js', 'dist/web.js.map', 'dist/daemon-binaries/daemon-darwin-arm64', 'dist/daemon-binaries/daemon-linux-x64']) fs.writeFileSync(path.join(repo, f), 'x')
    const lib = libDir()
    const stage = tmp()
    fs.mkdirSync(path.join(stage, STAGE_SQLITE_DIR), { recursive: true })
    for (const f of STAGE_SQLITE_FILES) fs.copyFileSync(path.join(lib, f), path.join(stage, STAGE_SQLITE_DIR, f))
    const out = path.join(tmp(), 'dist.tar')
    const c = spawnSync('tar', [...distTarArgs(repo, stage).map((a) => (a === '-c' ? '-cf' : a)).flatMap((a) => (a === '-cf' ? [a, out] : [a]))], { encoding: 'utf8' })
    expect(c.status, c.stderr).toBe(0)
    const names = spawnSync('tar', ['-tf', out], { encoding: 'utf8' }).stdout.split('\n').filter((n) => n && !n.endsWith('/')).sort()
    expect(names).toEqual(['dist/daemon-binaries/daemon-darwin-arm64', 'dist/web.js', 'vendor/sqlite/darwin/libsqlite3.dylib', 'vendor/sqlite/darwin/stamp.json'])
  })
  it('ratchet: the refusal runs before the first archive, the library is copied in, and dist.tgz is made by distTarArgs', () => {
    const src = fs.readFileSync(STAGE, 'utf8')
    expect(src.indexOf('sqliteStageRefusal(sqliteDir)')).toBeGreaterThan(0)
    expect(src.indexOf('sqliteStageRefusal(sqliteDir)')).toBeLessThan(src.indexOf("await tgz("))
    expect(src).toContain("for (const f of STAGE_SQLITE_FILES) fs.copyFileSync(path.join(sqliteDir, f), path.join(sqliteStage, STAGE_SQLITE_DIR, f))")
    expect(src).toContain("await tgz('dist.tgz', 'tar', distTarArgs(REPO, sqliteStage))")
    expect(STAGE_SQLITE_DIR).toBe(path.join('vendor', 'sqlite', 'darwin'))
    expect([...STAGE_SQLITE_FILES]).toEqual(['libsqlite3.dylib', 'stamp.json'])
    // Where src/lib/sqlite.ts builtSqliteLibrary() looks.
    expect(fs.readFileSync(path.join(REPO, 'src/lib/sqlite.ts'), 'utf8')).toContain("path.join('vendor', 'sqlite', 'darwin', 'libsqlite3.dylib')")
  })
})

describe('prepare.sh fails when B would not run on the packed library', () => {
  const want = '/private/tmp/wrb-ab12cd/code/vendor/sqlite/darwin/libsqlite3.dylib'
  const OPTS = ['COMPILER=clang-17.0.0', ...LOADED_OPTIONS, 'ENABLE_RTREE']
  it('the options checked are the pinned build\'s own defines', async () => {
    const { DEFINES } = await import('../../scripts/build-sqlite-dylib.mjs')
    for (const o of LOADED_OPTIONS) expect(DEFINES, o).toContain(`SQLITE_${o}`)
  })
  it('red: Apple\'s build on macOS (run 6960f5) is refused, with the reason src/lib/sqlite.ts gives', () => {
    expect(loadedSqliteRefusal('darwin', 'system', '3.51.0', [], 'the upstream SQLite is not built', want)).toBe(`SQLite is system, not Walnut's own ${want}: the upstream SQLite is not built`)
  })
  it('another library file on macOS is refused; the packed one passes; off macOS there is nothing to check', () => {
    expect(loadedSqliteRefusal('darwin', '/opt/homebrew/lib/libsqlite3.dylib', SQLITE_VERSION, OPTS, null, want)).toMatch(/not Walnut's own/)
    expect(loadedSqliteRefusal('darwin', want, '3.45.1', OPTS, null, want)).toMatch(/version 3\.45\.1, not the pinned/)
    expect(loadedSqliteRefusal('darwin', want, SQLITE_VERSION, OPTS.filter((o) => o !== 'THREADSAFE=2'), null, want)).toMatch(/lacks the pinned build's THREADSAFE=2/)
    expect(loadedSqliteRefusal('darwin', want, SQLITE_VERSION, OPTS, null, want)).toBeNull()
    expect(loadedSqliteRefusal('linux', 'bun', '3.50.0', [], null, want)).toBeNull()
  })
  it('the check is wired: mac-load-check.ts exits 1 on a refusal, and prepare.sh runs it', () => {
    const src = fs.readFileSync(path.join(REPO, 'scripts/leader-switch/mac-load-check.ts'), 'utf8')
    expect(src).toMatch(/loadedSqliteRefusal\(process\.platform, library, version, options, sqliteLibraryProblem\(\), /)
    expect(src).toContain("SELECT sqlite_version()")
    expect(src).toContain("PRAGMA compile_options")
    expect(src).toMatch(/^if \(refused\) \{ console\.error\(.*\); process\.exit\(1\) \}$/m)
    expect(fs.readFileSync(path.join(REPO, 'scripts/leader-switch/real/mac/prepare.sh'), 'utf8')).toContain("await import('./scripts/leader-switch/mac-load-check.ts')")
  })
})
