/**
 * The compiled file's embedded archive and the runtime tree it unpacks into
 * (src/binary/asset-archive.ts, src/binary/runtime-tree.ts): a round trip keeps
 * every byte, path and mode; an unsafe path never lands outside the tree; a
 * build unpacks once, replaces a broken leftover, and pruning removes only old
 * trees this code made.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { checkArchivePath, packArchive, unpackArchive } from '../../src/binary/asset-archive.js'
import { RUNTIME_FILES, RUNTIME_MARKER, donorTrees, ensureRuntime, isComplete, pruneRuntimes, runtimeFileList, runtimeUnpackOf, unpackRuntime } from '../../src/binary/runtime-tree.js'

const entries = [
  { path: 'package.json', mode: 0o644, data: Buffer.from('{"name":"open-walnut"}\n') },
  { path: 'dist/web/static/index.html', mode: 0o644, data: Buffer.from('<div id="root"></div>') },
  // Test data: a non-ASCII file name and body (Latin and CJK).
  { path: 'dist/data/skills/caf\u00e9/SKILL.md', mode: 0o600, data: Buffer.from('\u65e5\u672c\n') },
  { path: 'dist/empty.txt', mode: 0o644, data: Buffer.alloc(0) },
  { path: 'dist/bin/tool', mode: 0o755, data: Buffer.from([0, 1, 2, 255]) },
]

let dir: string
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-runtime-tree-')) })
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }) })

describe('asset archive', () => {
  it('round-trips bytes, paths and modes', () => {
    const out = unpackArchive(packArchive(entries, 3))
    expect(out.map((e) => [e.path, e.mode, e.data.toString('hex')])).toEqual(entries.map((e) => [e.path, e.mode, e.data.toString('hex')]))
  })

  it.each(['/etc/passwd', '../escape', 'a/../../b', 'a//b', './a', 'a\\b', ''])('refuses the unsafe path %j', (p) => {
    expect(() => checkArchivePath(p)).toThrow(/unsafe path/)
    expect(() => packArchive([{ path: p, mode: 0o644, data: Buffer.from('x') }], 1)).toThrow(/unsafe path/)
  })

  it('refuses a truncated or foreign blob', () => {
    const packed = packArchive(entries, 3)
    expect(() => unpackArchive(Buffer.from('not an archive'))).toThrow()
    const raw = zlib.zstdDecompressSync(packed)
    expect(() => unpackArchive(zlib.zstdCompressSync(raw.subarray(0, raw.length - 2)))).toThrow(/truncated/)
  })
})

/**
 * A new build's tree takes the files an earlier tree holds unchanged (2026-12-11): each deploy of
 * the live server wrote the whole tree twice, 48 MB each, though two builds in a row share two
 * thirds of it and the two places all of it. Taken files are copies that share the earlier
 * tree's blocks where the file system can, checked byte for byte.
 */
describe('runtime tree: files an earlier tree holds unchanged', () => {
  const A = '1.0.0-aaaaaaaaaaaa'
  const B = '1.0.0-bbbbbbbbbbbb'
  /** The next build: one file changed (same length), one new, one gone, the rest as they were. */
  const next = [
    ...entries.filter((e) => e.path !== 'package.json' && e.path !== 'dist/web/static/index.html'),
    { path: 'package.json', mode: 0o644, data: Buffer.from('{"name":"open-walnuT"}\n') },
    { path: 'dist/web/static/assets/main-NEW.js', mode: 0o644, data: Buffer.from('console.log(2)') },
  ]
  const read = (root: string, rel: string) => fs.readFileSync(path.join(root, rel))
  /** An ordinary copy: the taking is the same on a file system that shares no blocks (this test's may not). */
  const copy = (from: string, to: string) => fs.copyFileSync(from, to)
  const tree = (root: string) => Object.fromEntries(next.map((e) => [e.path, read(root, e.path)]))
  const expected = Object.fromEntries(next.map((e) => [e.path, e.data]))

  it('the next build writes only what changed, and its tree is the archive byte for byte', () => {
    const a = path.join(dir, 'runtime', A)
    const b = path.join(dir, 'runtime', B)
    expect(unpackRuntime(a, packArchive(entries, 3), A)).toEqual({ files: 5, taken: 0, takenBytes: 0 })
    const done = unpackRuntime(b, packArchive(next, 3), B, { copy })
    // The skill file and the tool are the earlier tree's; the empty file has nothing to take.
    expect(done).toEqual({ files: 5, taken: 2, takenBytes: Buffer.from('\u65e5\u672c\n').length + 4 })
    expect(tree(b)).toEqual(expected)
    expect(fs.existsSync(path.join(b, 'dist/web/static/index.html'))).toBe(false)
    expect(isComplete(b, B)).toBe(true)
    // A taken file keeps the mode a write would have given it.
    expect(fs.statSync(path.join(b, 'dist/bin/tool')).mode & 0o100).toBe(0o100)
    expect(fs.statSync(path.join(b, 'dist/data/skills/caf\u00e9/SKILL.md')).mode & 0o077).toBe(0)
    // The earlier tree is as it was, and a change to the new one does not reach it.
    fs.writeFileSync(path.join(b, 'dist/bin/tool'), 'changed')
    expect(read(a, 'dist/bin/tool')).toEqual(Buffer.from([0, 1, 2, 255]))
    expect(read(a, 'package.json').toString()).toBe('{"name":"open-walnut"}\n')
  })

  it('a file of the earlier tree that changed on disk (same length) is not taken', () => {
    const a = path.join(dir, 'runtime', A)
    unpackRuntime(a, packArchive(entries, 3), A)
    fs.writeFileSync(path.join(a, 'dist/bin/tool'), Buffer.from([9, 9, 9, 9]))
    fs.chmodSync(path.join(a, 'dist/data/skills/caf\u00e9/SKILL.md'), 0o644)
    const b = path.join(dir, 'runtime', B)
    const done = unpackRuntime(b, packArchive(next, 3), B, { copy })
    expect(done.taken).toBe(1)
    expect(tree(b)).toEqual(expected)
    // The mode is the archive's, not the earlier file's.
    expect(fs.statSync(path.join(b, 'dist/data/skills/caf\u00e9/SKILL.md')).mode & 0o077).toBe(0)
  })

  it('a file that became a link is not followed, and a tree with no marker or gone meanwhile gives nothing', () => {
    const a = path.join(dir, 'runtime', A)
    unpackRuntime(a, packArchive(entries, 3), A)
    // A link where the file was: never followed.
    fs.rmSync(path.join(a, 'dist/bin/tool'))
    fs.symlinkSync(path.join(a, 'package.json'), path.join(a, 'dist/bin/tool'))
    const b = path.join(dir, 'runtime', B)
    expect(unpackRuntime(b, packArchive(next, 3), B, { copy }).taken).toBe(1)
    expect(tree(b)).toEqual(expected)
    // No marker (an unpack that died): not a donor at all.
    fs.rmSync(path.join(a, RUNTIME_MARKER))
    expect(donorTrees(path.join(dir, 'runtime', '1.0.0-cccccccccccc'), '1.0.0-cccccccccccc', {})).toEqual([b])
    // A donor named but gone: every file is written.
    const c = path.join(dir, 'runtime', '1.0.0-cccccccccccc')
    expect(unpackRuntime(c, packArchive(next, 3), '1.0.0-cccccccccccc', { donors: [path.join(dir, 'gone')], copy })).toEqual({ files: 5, taken: 0, takenBytes: 0 })
    expect(tree(c)).toEqual(expected)
  })

  it('where the file system shares no blocks the first copy says so, and every file is written', () => {
    const a = path.join(dir, 'runtime', A)
    unpackRuntime(a, packArchive(entries, 3), A)
    let copies = 0
    const none = () => { copies += 1; throw Object.assign(new Error('ENOTSUP'), { code: 'ENOTSUP' }) }
    const b = path.join(dir, 'runtime', B)
    expect(unpackRuntime(b, packArchive(next, 3), B, { copy: none })).toEqual({ files: 5, taken: 0, takenBytes: 0 })
    expect(copies).toBe(1)
    expect(tree(b)).toEqual(expected)
    // A tree that goes while it is taken from (a prune): what was taken stays, the rest is written.
    let made = 0
    const once = (from: string, to: string) => { made += 1; if (made > 1) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); fs.copyFileSync(from, to) }
    const d = path.join(dir, 'runtime', '1.0.0-dddddddddddd')
    expect(unpackRuntime(d, packArchive(next, 3), '1.0.0-dddddddddddd', { donors: [a], copy: once }).taken).toBe(1)
    expect(made).toBe(2)
    expect(tree(d)).toEqual(expected)
    // The copy this build really uses: shared blocks or none, the tree is the archive either way.
    const c = path.join(dir, 'runtime', '1.0.0-cccccccccccc')
    const real = unpackRuntime(c, packArchive(next, 3), '1.0.0-cccccccccccc')
    // (All four files with bytes are in the tree beside it.)
    expect([0, 4]).toContain(real.taken)
    expect(tree(c)).toEqual(expected)
  })

  it('a deploy\'s stage dir takes from the data home\'s trees, this build\'s own first; a tree in the data home looks only beside itself', () => {
    const home = path.join(dir, 'home')
    const homeTrees = path.join(home, 'local', 'runtime')
    const stage = path.join(dir, 'stage', 'runtime')
    unpackRuntime(path.join(homeTrees, A), packArchive(entries, 3), A)
    unpackRuntime(path.join(homeTrees, B), packArchive(next, 3), B)
    // B's marker is the older one: its own build still comes first.
    const old = new Date(Date.now() - 3_600_000)
    fs.utimesSync(path.join(homeTrees, B, RUNTIME_MARKER), old, old)
    const env = { WALNUT_RUNTIME_DIR: stage, OPEN_WALNUT_HOME: home, HOME: path.join(dir, 'nobody') }
    expect(donorTrees(path.join(stage, B), B, env)).toEqual([path.join(homeTrees, B), path.join(homeTrees, A)])
    // The same build in another place: nothing is written but the two marker files.
    expect(unpackRuntime(path.join(stage, B), packArchive(next, 3), B, { donors: donorTrees(path.join(stage, B), B, env), copy })).toEqual({ files: 5, taken: 4, takenBytes: next.reduce((n, e) => n + e.data.length, 0) })
    expect(tree(path.join(stage, B))).toEqual(expected)
    // The tree keeps what its unpack took, for whichever process starts from it later.
    const archiveFile = path.join(dir, 'next.wna')
    fs.writeFileSync(archiveFile, packArchive(next, 3))
    const saved = { dir: process.env.WALNUT_RUNTIME_DIR, home: process.env.OPEN_WALNUT_HOME }
    process.env.WALNUT_RUNTIME_DIR = path.join(dir, 'stage-2', 'runtime')
    process.env.OPEN_WALNUT_HOME = home
    try {
      const made = ensureRuntime(archiveFile, B)
      const first = runtimeUnpackOf(made)
      expect(first?.files).toBe(5)
      expect([0, 4]).toContain(first?.taken)
      expect(ensureRuntime(archiveFile, B)).toBe(made)
      expect(runtimeUnpackOf(made)).toEqual(first)
      // A tree an older build made has no record, and a broken one reads as none.
      fs.writeFileSync(path.join(made, '.walnut-runtime-unpack'), '{"files":"5"')
      expect(runtimeUnpackOf(made)).toBeNull()
      fs.rmSync(path.join(made, '.walnut-runtime-unpack'))
      expect(runtimeUnpackOf(made)).toBeNull()
      expect(isComplete(made, B)).toBe(true)
    } finally {
      for (const [key, value] of [['WALNUT_RUNTIME_DIR', saved.dir], ['OPEN_WALNUT_HOME', saved.home]] as const) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
    }
    // A tree in the data home: the stage dir is not looked at.
    expect(donorTrees(path.join(homeTrees, '1.0.0-cccccccccccc'), '1.0.0-cccccccccccc', { OPEN_WALNUT_HOME: home })).toEqual([path.join(homeTrees, A), path.join(homeTrees, B)])
  })

  it('a tree in the data home takes every file from the tree its start names (the server\'s own, in its stage): it writes none', () => {
    // 2026-12-18: the session runs' tree in the data home took only from older builds beside it,
    // and wrote again the files the build changed, which the server's stage tree held byte for byte.
    const home = path.join(dir, 'home')
    const homeTrees = path.join(home, 'local', 'runtime')
    const stage = path.join(dir, 'stage', 'runtime')
    unpackRuntime(path.join(homeTrees, A), packArchive(entries, 3), A)
    unpackRuntime(path.join(stage, B), packArchive(next, 3), B)
    const env = { OPEN_WALNUT_HOME: home, WALNUT_RUNTIME_DONOR: path.join(stage, B) }
    expect(donorTrees(path.join(homeTrees, B), B, env)).toEqual([path.join(stage, B), path.join(homeTrees, A)])
    const nonEmpty = next.filter((e) => e.data.length > 0)
    expect(unpackRuntime(path.join(homeTrees, B), packArchive(next, 3), B, { donors: donorTrees(path.join(homeTrees, B), B, env), copy }))
      .toEqual({ files: 5, taken: nonEmpty.length, takenBytes: nonEmpty.reduce((n, e) => n + e.data.length, 0) })
    expect(tree(path.join(homeTrees, B))).toEqual(expected)
    // A named tree on another file system (a tmpfs stage: no shared blocks with it) costs only that
    // tree: the ones beside still give what they hold.
    const c = path.join(homeTrees, '1.0.0-cccccccccccc')
    const elsewhere = (from: string, to: string) => {
      if (from.startsWith(stage)) throw Object.assign(new Error('EXDEV'), { code: 'EXDEV' })
      copy(from, to)
    }
    const fromA = unpackRuntime(c, packArchive(next, 3), '1.0.0-cccccccccccc', { donors: [path.join(stage, B), path.join(homeTrees, A)], copy: elsewhere })
    expect(fromA.taken).toBe(2)
    expect(tree(c)).toEqual(expected)
    // A name that is no whole tree (no marker, or one naming another dir) gives nothing.
    fs.mkdirSync(path.join(dir, 'not-a-tree'))
    expect(donorTrees(path.join(homeTrees, B), B, { OPEN_WALNUT_HOME: home, WALNUT_RUNTIME_DONOR: path.join(dir, 'not-a-tree') }).sort()).toEqual([path.join(homeTrees, A), c].sort())
  })
})

describe('runtime tree', () => {
  const archive = (): Buffer => packArchive(entries, 3)

  it('a tree that lost a file it lists (a cleaner took node_modules) is not complete, and unpacks again', () => {
    // 2026-11-10: a build prune took a Demo's runtime node_modules; the marker stayed and the file died at boot.
    const withDeps = [...entries, { path: 'node_modules/tiktoken/tiktoken_bg.wasm', mode: 0o644, data: Buffer.from([0, 97, 115, 109]) },
      { path: 'node_modules/a/node_modules/b/i.js', mode: 0o644, data: Buffer.from('b') }]
    expect(runtimeFileList(withDeps.map((e) => e.path))).toEqual(['dist', 'node_modules', 'package.json'])
    const root = path.join(dir, 'runtime', '1.0.0-dddddddddddd')
    unpackRuntime(root, packArchive(withDeps, 3), '1.0.0-dddddddddddd')
    expect(isComplete(root, '1.0.0-dddddddddddd')).toBe(true)
    fs.rmSync(path.join(root, 'node_modules'), { recursive: true })
    expect(isComplete(root, '1.0.0-dddddddddddd')).toBe(false)
    unpackRuntime(root, packArchive(withDeps, 3), '1.0.0-dddddddddddd')
    expect(fs.readFileSync(path.join(root, 'node_modules/tiktoken/tiktoken_bg.wasm'))).toEqual(Buffer.from([0, 97, 115, 109]))
    expect(isComplete(root, '1.0.0-dddddddddddd')).toBe(true)
    // A tree an older build unpacked (no list) is trusted as before.
    fs.rmSync(path.join(root, RUNTIME_FILES))
    fs.rmSync(path.join(root, 'node_modules'), { recursive: true })
    expect(isComplete(root, '1.0.0-dddddddddddd')).toBe(true)
  })

  it('unpacks once, with the marker naming the build', () => {
    const root = path.join(dir, 'runtime', '1.0.0-aaaaaaaaaaaa')
    unpackRuntime(root, archive(), '1.0.0-aaaaaaaaaaaa')
    expect(fs.readFileSync(path.join(root, RUNTIME_MARKER), 'utf8').trim()).toBe('1.0.0-aaaaaaaaaaaa')
    expect(fs.readFileSync(path.join(root, 'dist/data/skills/caf\u00e9/SKILL.md'), 'utf8')).toBe('\u65e5\u672c\n')
    // Modes go through the umask, as with any extraction; the owner's exec bit survives.
    expect(fs.statSync(path.join(root, 'dist/bin/tool')).mode & 0o100).toBe(0o100)
    expect(fs.statSync(path.join(root, 'package.json')).mode & 0o100).toBe(0)
    // No staging dir is left beside it.
    expect(fs.readdirSync(path.dirname(root))).toEqual(['1.0.0-aaaaaaaaaaaa'])
  })

  it('ensureRuntime reuses a complete tree and replaces a broken leftover', () => {
    const archiveFile = path.join(dir, 'assets.wna')
    fs.writeFileSync(archiveFile, archive())
    const saved = process.env.WALNUT_RUNTIME_DIR
    // The variable names the parent; each build gets its own tree under it.
    const root = path.join(dir, 'override', 'id-1')
    process.env.WALNUT_RUNTIME_DIR = path.join(dir, 'override')
    try {
      // A leftover without the marker (a crashed unpack under the final name).
      fs.mkdirSync(path.join(root, 'dist'), { recursive: true })
      fs.writeFileSync(path.join(root, 'dist', 'stale.txt'), 'old')
      expect(ensureRuntime(archiveFile, 'id-1')).toBe(root)
      expect(fs.existsSync(path.join(root, 'dist', 'stale.txt'))).toBe(false)
      expect(fs.existsSync(path.join(root, 'dist/web/static/index.html'))).toBe(true)
      // Complete now: a second start does not touch it.
      fs.writeFileSync(path.join(root, 'dist', 'mine.txt'), 'kept')
      expect(ensureRuntime(archiveFile, 'id-1')).toBe(root)
      expect(fs.readFileSync(path.join(root, 'dist', 'mine.txt'), 'utf8')).toBe('kept')
    } finally {
      if (saved === undefined) delete process.env.WALNUT_RUNTIME_DIR
      else process.env.WALNUT_RUNTIME_DIR = saved
    }
  })

  it('another build under the same WALNUT_RUNTIME_DIR unpacks beside a tree, never over it, and prunes nothing', () => {
    // A deployed server's children inherit the variable. A different compiled file
    // started from one of them must leave the tree the server serves from alone.
    const archiveFile = path.join(dir, 'assets.wna')
    fs.writeFileSync(archiveFile, archive())
    const saved = process.env.WALNUT_RUNTIME_DIR
    const parent = path.join(dir, 'stage', 'runtime')
    process.env.WALNUT_RUNTIME_DIR = parent
    try {
      const serving = ensureRuntime(archiveFile, '1.0.0-aaaaaaaaaaaa')
      fs.writeFileSync(path.join(serving, 'dist', 'in-use.txt'), 'served')
      for (const id of ['1.0.0-bbbbbbbbbbbb', '1.0.0-cccccccccccc', '1.0.0-dddddddddddd']) {
        expect(ensureRuntime(archiveFile, id)).toBe(path.join(parent, id))
      }
      expect(fs.readFileSync(path.join(serving, 'dist', 'in-use.txt'), 'utf8')).toBe('served')
      expect(fs.readFileSync(path.join(serving, RUNTIME_MARKER), 'utf8').trim()).toBe('1.0.0-aaaaaaaaaaaa')
      expect(fs.readdirSync(parent).sort()).toEqual(['1.0.0-aaaaaaaaaaaa', '1.0.0-bbbbbbbbbbbb', '1.0.0-cccccccccccc', '1.0.0-dddddddddddd'])
    } finally {
      if (saved === undefined) delete process.env.WALNUT_RUNTIME_DIR
      else process.env.WALNUT_RUNTIME_DIR = saved
    }
  })

  it('prunes old trees past the newest two others, dead staging dirs, and nothing it did not make', () => {
    const parent = path.join(dir, 'runtime')
    const now = Date.now()
    const ids = ['0.1.0-000000000001', '0.1.0-000000000002', '0.1.0-000000000003', '0.1.0-000000000004']
    ids.forEach((id, i) => {
      unpackRuntime(path.join(parent, id), archive(), id)
      const t = new Date(now - (ids.length - i) * 60_000)
      fs.utimesSync(path.join(parent, id, RUNTIME_MARKER), t, t)
    })
    const current = '0.2.0-00000000000c'
    unpackRuntime(path.join(parent, current), archive(), current)
    fs.mkdirSync(path.join(parent, 'someone-elses-dir'))
    const deadStaging = path.join(parent, `${current}.partial-1-1`)
    const liveStaging = path.join(parent, `${current}.partial-2-2`)
    fs.mkdirSync(deadStaging)
    fs.mkdirSync(liveStaging)
    const old = new Date(now - 2 * 60 * 60_000)
    fs.utimesSync(deadStaging, old, old)

    pruneRuntimes(parent, current, now)
    expect(fs.readdirSync(parent).sort()).toEqual([current, `${current}.partial-2-2`, ids[2], ids[3], 'someone-elses-dir'].sort())
  })

  it('never throws when the parent is missing', () => {
    expect(() => pruneRuntimes(path.join(dir, 'absent'), 'x')).not.toThrow()
  })
})
