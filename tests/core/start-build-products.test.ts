/**
 * A server start writes a build product (a plugin's job bundle, the web assets' mirror, the
 * companion's kept build, a runtime tree, a plugin's copied module tree) only when its bytes are
 * new: a product already there is kept, an unchanged file is a clone of the one beside the build
 * (APFS, btrfs, xfs: no data written), and a product nothing asked for yet waits for its ask.
 *
 * Why (2026-12-18): the Mac's server starts about 25 times a day (each land deploys), and its
 * first minute wrote 95 to 128 MB each time, mostly through no counted helper.
 *
 * The first block runs a start's job bundling twice over the same code: the second writes nothing.
 * The second block is the ratchet: every file that writes a build product at a start is listed
 * with its writes and why each is new bytes only, a copy there carries a clone flag, and a new
 * writer of a build-product place fails until it is listed.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import crypto from 'node:crypto'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createJobBundler } from '../../src/core/plugin-jobs/bundle.js'
import { cloneOrCopyFile } from '../../src/lib/clone-file.js'
import { _resetDiskWritesForTesting, diskWritesSkipped, diskWritesTotals } from '../../src/core/observability/disk-writes.js'

const ROOT = path.resolve(__dirname, '../..')

describe('a start bundles a plugin\'s jobs: the bytes it had already are not written again', () => {
  let dir = ''
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-start-bundles-')); _resetDiskWritesForTesting() })
  afterEach(() => { vi.restoreAllMocks(); fs.rmSync(dir, { recursive: true, force: true }) })

  /** One server start's bundler (a new process: nothing kept in memory), bundling `code`. */
  const start = (code: () => string, sources?: string) => createJobBundler({
    cacheDir: path.join(dir, 'cache', 'plugin-jobs'),
    bundle: async () => ({ code: code(), ...(sources ? { sources } : {}) }),
    now: () => Date.now(),
  })
  const src = { id: 'demo-jobs', dir: path.join(dir, 'plugin'), entry: path.join(dir, 'plugin', 'index.ts') }
  const CODE = 'export const jobs = { worker: async () => 1 }\n'.repeat(2000)
  const sha = (s: string) => crypto.createHash('sha256').update(s).digest('hex')
  const writes = (spy: { mock: { calls: unknown[][] } }) => spy.mock.calls.map((c) => path.basename(String(c[0])))

  it('the second start over the same code keeps the file the first wrote: no write, the same inode', async () => {
    const first = await start(() => CODE).bundle(src)
    expect(first).toMatchObject({ sha256: sha(CODE) })
    const file = path.join(dir, 'cache', 'plugin-jobs', `${sha(CODE)}.mjs`)
    expect(fs.readFileSync(file, 'utf8')).toBe(CODE)
    const before = fs.statSync(file)
    expect(diskWritesTotals().get('plugin-jobs/<id>.mjs')?.bytes).toBe(Buffer.byteLength(CODE))

    const write = vi.spyOn(fsp, 'writeFile')
    const again = await start(() => CODE).bundle(src)
    expect(again).toMatchObject({ sha256: sha(CODE), file })
    expect(writes(write)).toEqual([])
    expect(fs.statSync(file).ino).toBe(before.ino)
    expect(fs.statSync(file).size).toBe(before.size)
    expect(fs.readdirSync(path.dirname(file))).toEqual([`${sha(CODE)}.mjs`])
    // The write left out is counted as one, the bytes it held.
    expect(diskWritesSkipped()).toEqual({ bytes: Buffer.byteLength(CODE), writes: 1 })
    expect(diskWritesTotals().get('plugin-jobs/<id>.mjs')?.bytes).toBe(Buffer.byteLength(CODE))
  })

  it('new code is written once, under its own name; a file under the name that is not those bytes is replaced', async () => {
    await start(() => CODE).bundle(src)
    const next = `${CODE}// changed\n`
    const write = vi.spyOn(fsp, 'writeFile')
    const r = await start(() => next).bundle(src)
    expect(r).toMatchObject({ sha256: sha(next) })
    expect(writes(write)).toHaveLength(1)
    const file = path.join(dir, 'cache', 'plugin-jobs', `${sha(next)}.mjs`)
    expect(fs.readFileSync(file, 'utf8')).toBe(next)
    // A torn file under the name (a crash, a cleaner): written again whole.
    fs.writeFileSync(file, 'torn')
    await start(() => next).bundle(src)
    expect(fs.readFileSync(file, 'utf8')).toBe(next)
    expect(fs.readdirSync(path.dirname(file)).filter((n) => n.endsWith('.tmp'))).toEqual([])
  })

  // One source has more than one text (lib/bundle-sources.ts): five builds of a real job bundle gave three.
  it('another text of the same source keeps the first text\'s file; without that file, or with other source, the text is written', async () => {
    const first = await start(() => CODE, 'source-1').bundle(src)
    const cache = path.join(dir, 'cache', 'plugin-jobs')
    const other = `${CODE}init_util();\n`
    const write = vi.spyOn(fsp, 'writeFile')
    expect(await start(() => other, 'source-1').bundle(src)).toEqual(first)
    expect(writes(write)).toEqual([])
    expect(await start(() => other, 'source-2').bundle(src)).toMatchObject({ sha256: sha(other) })
    // The kept file is torn: it is not taken for the bundle.
    fs.writeFileSync(path.join(cache, `${sha(other)}.mjs`), 'torn')
    expect(await start(() => CODE, 'source-2').bundle(src)).toMatchObject({ sha256: sha(CODE) })
    fs.rmSync(path.join(cache, `${sha(CODE)}.mjs`))
    expect(await start(() => other, 'source-2').bundle(src)).toMatchObject({ sha256: sha(other) })
    expect(fs.readFileSync(path.join(cache, `${sha(other)}.mjs`), 'utf8')).toBe(other)
  })

  it('a bundle that fails writes nothing', async () => {
    const failing = createJobBundler({ cacheDir: path.join(dir, 'cache', 'plugin-jobs'), bundle: async () => ({ error: 'Could not resolve "x"' }), now: () => Date.now() })
    expect(await failing.bundle(src)).toEqual({ error: 'Could not resolve "x"' })
    expect(fs.existsSync(path.join(dir, 'cache', 'plugin-jobs'))).toBe(false)
  })
})

describe('cloneOrCopyFile', () => {
  let dir = ''
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-clone-file-')) })
  afterEach(() => { vi.restoreAllMocks(); fs.rmSync(dir, { recursive: true, force: true }) })

  it('asks for a clone first; where the file system cannot clone it copies; over a file it replaces it', async () => {
    const from = path.join(dir, 'a.js')
    fs.writeFileSync(from, 'small asset\n')
    const to = path.join(dir, 'b.js')
    const copy = vi.spyOn(fsp, 'copyFile')
    const how = await cloneOrCopyFile(from, to)
    expect(copy.mock.calls[0]![2]).toBe(fs.constants.COPYFILE_FICLONE_FORCE)
    expect(['cloned', 'copied']).toContain(how)
    expect(fs.readFileSync(to, 'utf8')).toBe('small asset\n')
    // Over a file that is there (a clone is never made over one): replaced.
    fs.writeFileSync(from, 'next asset\n')
    await cloneOrCopyFile(from, to)
    expect(fs.readFileSync(to, 'utf8')).toBe('next asset\n')
  })

  it('a file system that cannot clone gets an ordinary copy; any other error is thrown', async () => {
    const from = path.join(dir, 'a.js')
    fs.writeFileSync(from, 'x')
    const real = fsp.copyFile.bind(fsp)
    vi.spyOn(fsp, 'copyFile').mockImplementation(async (a, b, mode) => {
      if (mode === fs.constants.COPYFILE_FICLONE_FORCE) throw Object.assign(new Error('not supported'), { code: 'ENOTSUP' })
      return real(a, b, mode)
    })
    expect(await cloneOrCopyFile(from, path.join(dir, 'b.js'))).toBe('copied')
    expect(fs.readFileSync(path.join(dir, 'b.js'), 'utf8')).toBe('x')
    vi.restoreAllMocks()
    await expect(cloneOrCopyFile(path.join(dir, 'missing.js'), path.join(dir, 'c.js'))).rejects.toMatchObject({ code: 'ENOENT' })
  })
})

/**
 * Every file that writes a build product at a server start: how many raw data writes it has
 * (writeFile, appendFile, createWriteStream, copyFile, cp, with their Sync forms), and why each
 * writes only new bytes. A write added to one of them fails until it is listed here with why.
 */
const WRITERS: Record<string, { writes: number; why: string }> = {
  'src/core/plugin-jobs/bundle.ts': {
    writes: 3,
    why: 'a job bundle, bundled in memory, is written under its sha256 only when no file there holds those bytes, and not at all when the plugin\'s last one was made from the same source (keepOrWrite and madeFrom; the first block above); a small file says what the last one was made from; placeBundle clones the cache file into the process manager\'s bundle dir, and writes the data only where that clone is not the bundle',
  },
  'src/lib/transpile.ts': {
    writes: 2,
    why: 'bundleEsmText writes nothing (the job bundler names and writes its file); bundleEsm writes a one-file bundle for tests and tools, and a split one only for a caller that gives no `write`: the server load gives the store\'s (plugin-bundle-store.ts)',
  },
  'src/core/plugins/plugin-bundle-store.ts': {
    writes: 1,
    why: 'a file of a plugin\'s server bundle is linked from the plugin\'s last bundle when that holds the same bytes, and written only when it does not (tests/core/plugin-bundle-store.test.ts: a second deploy of the same source writes nothing)',
  },
  'src/core/integration-loader.ts': {
    writes: 1,
    why: 'bundlePluginForJobs writes the file its caller names (tests and tools); a start goes through bundlePluginJobText, which writes nothing',
  },
  'src/web/static-mirror.ts': {
    writes: 0,
    why: 'a generation is copied only when the mirror lacks this build (tests/web/static-mirror-retention.test.ts: a second refresh copies nothing), each file through cloneOrCopyFile',
  },
  'src/lib/clone-file.ts': {
    writes: 3,
    why: 'cloneOrCopyFile: a clone (COPYFILE_FICLONE_FORCE), and the ordinary copy only where the file system cannot clone; the third match is its comment on why plain COPYFILE_FICLONE is not enough',
  },
  'src/core/companion-build/package.ts': {
    writes: 6,
    why: 'a kept build is a clone of the walnut file beside the build, made once per build id, with its small facts file; the package is packed only when a send picks it (tests/core/companion-build-package.test.ts: a second keep clones nothing)',
  },
  'src/binary/runtime-tree.ts': {
    writes: 6,
    why: 'a tree is unpacked once per build and place (a complete tree is reused); each file the tree beside it or the tree its start names holds unchanged is a clone (shareBlocks), and only the others are written, then its three small marker files; a service start names its build in one small file',
  },
  'src/core/plugins/plugin-module-snapshot.ts': {
    writes: 4,
    why: 'a plugin\'s module tree is copied once per change of its source, each file through cloneOrCopyFile; the writes are its small stamp and package.json',
  },
}

/** Files that name a build-product place and hand it to a writer above, writing nothing there themselves. */
const NAMES_ONLY: Record<string, string> = {
  'src/core/plugin-jobs/index.ts': 'hands the job bundler its cache dir and placeBundle its bundle dir',
  'src/core/host-server/index.ts': 'hands the host file source its cache dir (host-file.ts writes a gz only for a download or a build in a clone, never at a start on the Mac: its plain file is gzipped in memory)',
  'src/web/server.ts': 'names the mirror dir for refreshStaticMirror',
  'src/core/sessions/session-runtime-warm.ts': 'starts the session runs\' unpack in a child, naming the server\'s own tree as its donor (RUNTIME_DONOR_ENV)',
}

/** A build-product place or writer, as the source names it. */
const PLACE = /'cache', '(?:plugin-jobs|web-static|host-server|plugin-bundles|plugin-bundle-files|plugin-generations)'|'\.plugin-cache'|\bunpackRuntime\(|\bbundleEsm(?:Text)?\(|\bcopyTree\(|RUNTIME_DONOR_ENV|\bplaceBundle\(|\bcloneOrCopyFile\(/
const WRITE = /\b(?:writeFile|writeFileSync|appendFile|appendFileSync|createWriteStream|copyFile|copyFileSync|cp|cpSync)\(|\bBun\.write\(/g
const COPY = /\b(?:copyFile|copyFileSync|cp|cpSync)\(([^\n]*)/g

function sourceFiles(dir: string): string[] {
  const out: string[] = []
  for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = path.join(dir, e.name)
    if (e.isDirectory()) out.push(...sourceFiles(rel))
    else if (e.name.endsWith('.ts') && !e.name.endsWith('.d.ts')) out.push(rel)
  }
  return out
}

describe('the ratchet over the writers of build products at a start', () => {
  const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8')

  it('every source file that names a build-product place is listed: as a writer, or as naming it only', () => {
    const found = sourceFiles('src').filter((f) => PLACE.test(read(f))).sort()
    const listed = [...Object.keys(WRITERS), ...Object.keys(NAMES_ONLY)].sort()
    expect(found, 'a file now names a build-product place: list it in WRITERS (its writes and why each is new bytes only) or NAMES_ONLY').toEqual(listed)
  })

  it.each(Object.entries(WRITERS))('%s has the writes it is listed with', (file, { writes }) => {
    const n = [...read(file).matchAll(WRITE)].length
    expect(n, `${file} has ${n} raw writes, listed with ${writes}: a new one writes a build product again at a start unless it writes only new bytes; say why here`).toBe(writes)
  })

  // Only FORCE clones a small file (Bun copies one under about 1 MB even with COPYFILE_FICLONE, Node never
  // clones with it on macOS): every copy is cloneOrCopyFile, or a FORCE clone that falls back itself.
  it.each(Object.keys(WRITERS).filter((f) => f !== 'src/lib/clone-file.ts'))('every copy in %s is a clone where the file system can make one', (file) => {
    for (const m of read(file).matchAll(COPY)) {
      expect(m[1], `${file}: ${m[0]} copies the bytes where a clone shares them (cloneOrCopyFile)`).toMatch(/COPYFILE_FICLONE_FORCE/)
    }
  })
})
