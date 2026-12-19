/**
 * The move behind every kept folder (src/core/observability/kept-move.ts): what a name clash does,
 * that one bad file never stops the move, that a failed copy leaves nothing behind, that bytes are
 * compared in chunks, and that a live link of another server is never re-pointed.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { besideName, PART_FILE_RE, prepareKeptFolder, sameBytes, sweepPartFiles } from '../../../src/core/observability/kept-move.js'
import { log } from '../../../src/logging/index.js'

describe('the move into a kept folder', () => {
  let root: string
  let from: string
  let to: string
  const when = new Date('2026-12-01T10:00:00Z')
  const put = async (file: string, text: string, time: Date = when) => {
    await fsp.mkdir(path.dirname(file), { recursive: true })
    await fsp.writeFile(file, text)
    await fsp.utimes(file, time, time)
  }
  const text = (file: string) => fsp.readFile(file, 'utf8')
  const exists = (file: string) => fsp.lstat(file).then(() => true, () => false)

  beforeEach(async () => {
    root = await fsp.mkdtemp(path.join(os.tmpdir(), 'kept-move-'))
    from = path.join(root, 'scratch', 'images')
    to = path.join(root, 'state', 'open-walnut', 'images')
  })
  afterEach(async () => {
    vi.restoreAllMocks()
    await fsp.rm(root, { recursive: true, force: true })
  })

  it('a name with the same size AND the same time but other bytes is kept beside, never taken for the kept file', async () => {
    await put(path.join(to, 'a.png'), 'KEPT-BYTES')
    await put(path.join(from, 'a.png'), 'other-byte') // 10 bytes each, the same mtime
    const a = await fsp.stat(path.join(to, 'a.png'))
    const b = await fsp.stat(path.join(from, 'a.png'))
    expect([a.size, Math.floor(a.mtimeMs)]).toEqual([b.size, Math.floor(b.mtimeMs)])

    await prepareKeptFolder(from, to, 'pictures')

    expect(await text(path.join(to, 'a.png'))).toBe('KEPT-BYTES')
    expect(await text(path.join(to, besideName('a.png', b.mtimeMs, b.size)))).toBe('other-byte')
    expect(await fsp.readlink(from)).toBe(to)
  })

  it('a name with the same size, the same time and the same bytes is the same file: nothing is copied', async () => {
    await put(path.join(to, 'a.png'), 'same-bytes')
    await put(path.join(from, 'a.png'), 'same-bytes')
    await prepareKeptFolder(from, to, 'pictures')
    expect(await fsp.readdir(to)).toEqual(['a.png'])
    expect(await fsp.readlink(from)).toBe(to)
  })

  it('numbered names beside the beside name are used in turn, and a second run adds nothing', async () => {
    await put(path.join(from, 'a.png'), 'SRC-BYTES')
    const st = await fsp.stat(path.join(from, 'a.png'))
    const beside = besideName('a.png', st.mtimeMs, st.size)
    const numbered = (n: number) => beside.replace(/\.png$/, `.${n}.png`)
    await put(path.join(to, 'a.png'), 'kept-1')
    await put(path.join(to, beside), 'kept-2')
    await put(path.join(to, numbered(2)), 'kept-3')

    await prepareKeptFolder(from, to, 'pictures')

    expect(await text(path.join(to, numbered(3)))).toBe('SRC-BYTES')
    expect((await fsp.readdir(to)).sort()).toEqual(['a.png', beside, numbered(2), numbered(3)].sort())
    // Back again after a reboot, the same file: found as moved already, not copied a fourth time.
    await fsp.rm(from)
    await put(path.join(from, 'a.png'), 'SRC-BYTES', new Date(st.mtimeMs))
    await prepareKeptFolder(from, to, 'pictures')
    expect((await fsp.readdir(to)).length).toBe(4)
  })

  it('no free name: that file stays where it is, the next one still moves, and every round says which file and why', async () => {
    await put(path.join(from, 'stuck.png'), 'SRC-BYTES')
    await put(path.join(from, 'fine.png'), 'fine-bytes')
    const st = await fsp.stat(path.join(from, 'stuck.png'))
    const beside = besideName('stuck.png', st.mtimeMs, st.size)
    const names = ['stuck.png', beside, ...Array.from({ length: 8 }, (_, i) => beside.replace(/\.png$/, `.${i + 2}.png`))]
    for (const n of names) await put(path.join(to, n), `other-${n}`)
    const warn = vi.spyOn(log.web, 'warn')

    await prepareKeptFolder(from, to, 'pictures')

    expect(await text(path.join(from, 'stuck.png'))).toBe('SRC-BYTES')
    expect(await exists(path.join(from, 'fine.png'))).toBe(false)
    expect(await text(path.join(to, 'fine.png'))).toBe('fine-bytes')
    // the folder is still real (a file is left in it), so nothing is lost
    expect((await fsp.lstat(from)).isDirectory()).toBe(true)
    const named = () => warn.mock.calls.filter(([, extra]) => String((extra as { file?: string } | undefined)?.file).endsWith('stuck.png'))
    expect(named()).toHaveLength(1)
    expect(String((named()[0]![1] as { error: string }).error)).toContain('no free name')

    await prepareKeptFolder(from, to, 'pictures')
    expect(named()).toHaveLength(2) // said again on the next round
  })

  it('a copy that fails leaves no part file behind and the source in place', async () => {
    await put(path.join(from, 'a.png'), 'SRC-BYTES')
    vi.spyOn(fsp, 'link').mockRejectedValueOnce(Object.assign(new Error('cross-device'), { code: 'EXDEV' }))
    vi.spyOn(fsp, 'copyFile').mockImplementationOnce(async (_src, dest) => {
      await fsp.writeFile(dest as string, 'half') // what a full disk leaves
      throw Object.assign(new Error('no space'), { code: 'ENOSPC' })
    })

    await prepareKeptFolder(from, to, 'pictures')

    expect(await fsp.readdir(to)).toEqual([])
    expect(await text(path.join(from, 'a.png'))).toBe('SRC-BYTES')
  })

  it('a link of another server that reaches a folder that exists is left as it is, with its pictures', async () => {
    const other = path.join(root, 'other-home', 'open-walnut', 'images')
    await put(path.join(other, 'theirs.png'), 'first server')
    await fsp.mkdir(path.dirname(from), { recursive: true })
    await fsp.symlink(other, from)

    expect(await prepareKeptFolder(from, to, 'pictures', { keepLiveLink: true })).toBe(to)

    expect(await fsp.readlink(from)).toBe(other)
    expect(await text(path.join(from, 'theirs.png'))).toBe('first server')
  })

  it('a link to nothing is replaced, with or without the rule', async () => {
    for (const keepLiveLink of [true, false]) {
      await fsp.rm(from, { force: true })
      await fsp.mkdir(path.dirname(from), { recursive: true })
      await fsp.symlink(path.join(root, 'gone'), from)
      await prepareKeptFolder(from, to, 'pictures', { keepLiveLink })
      expect(await fsp.readlink(from), String(keepLiveLink)).toBe(to)
    }
  })

  it('the logs keep their older rule: a live link of ours to another place is pointed at the kept folder', async () => {
    const elsewhere = path.join(root, 'older-kept-place')
    await put(path.join(elsewhere, 'x.log'), 'x')
    await fsp.mkdir(path.dirname(from), { recursive: true })
    await fsp.symlink(elsewhere, from)
    await prepareKeptFolder(from, to)
    expect(await fsp.readlink(from)).toBe(to)
  })

  it('a file that lands in the scratch dir after the move read it is moved by a second pass, and the link is made', async () => {
    await put(path.join(from, 'a.png'), 'first')
    const hook = vi.fn(async (pass: number) => { if (pass === 0) await put(path.join(from, 'late.png'), 'landed meanwhile') })

    await prepareKeptFolder(from, to, 'pictures', { afterPass: hook })

    expect(hook).toHaveBeenCalledTimes(2) // the first pass, then the pass the late file asked for
    expect(await fsp.readlink(from)).toBe(to)
    expect(await text(path.join(to, 'late.png'))).toBe('landed meanwhile')
    expect(await text(path.join(to, 'a.png'))).toBe('first')
  })

  it('files that keep landing stop the move after two passes: no throw, nothing lost, the next try finishes it', async () => {
    await put(path.join(from, 'a.png'), 'first')
    let n = 0
    const hook = async () => { await put(path.join(from, `late-${n++}.png`), 'again') }

    await prepareKeptFolder(from, to, 'pictures', { afterPass: hook })

    expect(n).toBe(2)
    expect((await fsp.lstat(from)).isDirectory()).toBe(true) // still the real folder: no link over files
    expect(await text(path.join(to, 'late-0.png'))).toBe('again')
    expect(await text(path.join(from, 'late-1.png'))).toBe('again')
    await prepareKeptFolder(from, to, 'pictures')
    expect(await fsp.readlink(from)).toBe(to)
    expect(await text(path.join(to, 'late-1.png'))).toBe('again')
  })

  it('a dot file written in the last minute (a writer\'s own temp file) is left alone; an older one moves like any file', async () => {
    const now = Date.now()
    await put(path.join(from, '.a.png.123.beef.tmp'), 'in flight', new Date(now - 5_000))
    await put(path.join(from, '.old.png.123.beef.tmp'), 'left long ago', new Date(now - 10 * 60_000))
    await put(path.join(from, 'b.png'), 'plain')

    await prepareKeptFolder(from, to, 'pictures', { now: () => now })

    expect(await exists(path.join(from, '.a.png.123.beef.tmp'))).toBe(true)
    expect(await exists(path.join(to, '.a.png.123.beef.tmp'))).toBe(false)
    expect(await text(path.join(to, '.old.png.123.beef.tmp'))).toBe('left long ago')
    expect(await text(path.join(to, 'b.png'))).toBe('plain')
    expect((await fsp.lstat(from)).isDirectory()).toBe(true) // the young file keeps the folder from being a link for now
    // a minute and a bit later the writer is done with it: it moves, the link is made
    await prepareKeptFolder(from, to, 'pictures', { now: () => now + 61_000 })
    expect(await fsp.readlink(from)).toBe(to)
    expect(await text(path.join(to, '.a.png.123.beef.tmp'))).toBe('in flight')
  })
})

describe('sameBytes', () => {
  let dir: string
  beforeEach(async () => { dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'same-bytes-')) })
  afterEach(async () => {
    vi.restoreAllMocks()
    await fsp.rm(dir, { recursive: true, force: true })
  })

  it('compares files of several chunks, through file handles, and never reads either file whole', async () => {
    const big = Buffer.alloc(3 * 1024 * 1024 + 7, 0x61)
    const other = Buffer.from(big)
    other[other.length - 1] = 0x62 // differs in the very last byte of the last chunk
    const [a, b, c] = ['a', 'b', 'c'].map((n) => path.join(dir, n))
    await Promise.all([fsp.writeFile(a!, big), fsp.writeFile(b!, big), fsp.writeFile(c!, other)])
    const read = vi.spyOn(fsp, 'readFile')
    const st = (f: string) => fsp.stat(f)

    expect(await sameBytes(a!, await st(a!), b!, await st(b!))).toBe(true)
    expect(await sameBytes(a!, await st(a!), c!, await st(c!))).toBe(false)
    expect(read).not.toHaveBeenCalled()
  })

  it('files of another size differ without being opened, a hard link is the same file', async () => {
    const [a, b] = [path.join(dir, 'a'), path.join(dir, 'b')]
    await fsp.writeFile(a!, 'abc')
    await fsp.writeFile(b!, 'abcd')
    expect(await sameBytes(a!, await fsp.stat(a!), b!, await fsp.stat(b!))).toBe(false)
    const link = path.join(dir, 'link')
    await fsp.link(a!, link)
    expect(await sameBytes(a!, await fsp.stat(a!), link, await fsp.stat(link))).toBe(true)
  })
})

describe('sweepPartFiles', () => {
  let dir: string
  beforeEach(async () => { dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'sweep-parts-')) })
  afterEach(async () => { await fsp.rm(dir, { recursive: true, force: true }) })
  const DAY = 24 * 60 * 60 * 1000
  const put = async (rel: string, ageMs: number) => {
    const file = path.join(dir, rel)
    await fsp.mkdir(path.dirname(file), { recursive: true })
    await fsp.writeFile(file, rel)
    const t = new Date(Date.now() - ageMs)
    await fsp.utimes(file, t, t)
    return file
  }
  const exists = (file: string) => fsp.lstat(file).then(() => true, () => false)

  it('removes a partial copy named exactly as a move names it, once it is older than a day, here and in a folder below', async () => {
    const top = await put('.a.png.part-4242', 2 * DAY)
    const below = await put('remote/sid/.h-x.png.part-7', 3 * DAY)
    expect(await sweepPartFiles(dir)).toBe(2)
    expect(await exists(top)).toBe(false)
    expect(await exists(below)).toBe(false)
  })

  it('leaves a young part file (a copy still running) and every file that only looks alike', async () => {
    const keep = [
      await put('.young.png.part-1', DAY / 2), // a copy that may still run
      await put('mine.png.part-1', 5 * DAY), // no leading dot
      await put('.mine.png.part-x', 5 * DAY), // not a pid
      await put('.mine.png.part-1.bak', 5 * DAY), // something after the pid
      await put('.part-1', 5 * DAY), // nothing between the dots
      await put('.hidden', 5 * DAY),
      await put('1797284033839-8bc79881ce34.jpg', 5 * DAY), // a picture
    ]
    expect(await sweepPartFiles(dir)).toBe(0)
    for (const f of keep) expect(await exists(f), f).toBe(true)
  })

  it('never follows a link and never removes a folder', async () => {
    const outside = await fsp.mkdtemp(path.join(os.tmpdir(), 'sweep-outside-'))
    try {
      const target = path.join(outside, '.x.png.part-9')
      await fsp.writeFile(target, 'not ours')
      const old = new Date(Date.now() - 5 * DAY)
      await fsp.utimes(target, old, old)
      await fsp.symlink(outside, path.join(dir, 'linked'))
      await fsp.symlink(target, path.join(dir, '.link.png.part-3'))
      await fsp.mkdir(path.join(dir, '.dir.png.part-5'))
      expect(await sweepPartFiles(dir)).toBe(0)
      expect(await exists(target)).toBe(true)
      expect(await exists(path.join(dir, '.dir.png.part-5'))).toBe(true)
    } finally {
      await fsp.rm(outside, { recursive: true, force: true })
    }
  })

  it('the pattern is the name moveOne gives', () => {
    expect(PART_FILE_RE.test(`.a.png.part-${process.pid}`)).toBe(true)
  })
})
