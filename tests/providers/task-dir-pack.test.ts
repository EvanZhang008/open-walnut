/**
 * A task's own idle files kept compressed by the file system (src/providers/task-dir-pack.ts).
 * 2027-01-01: 15.7 GB of plain files stood in a Mac's task directories and no rule covered them while
 * their task was open. None may be deleted or changed.
 *
 * `ditto` exists on macOS only, so here a stand-in writes the "packed" copy: the same bytes with a
 * hole, which takes fewer blocks as a packed file does. The real one is exercised on a Mac.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { ensureTaskDir, packTaskFiles, type PackFilesResult } from '../../src/providers/task-dir-core.js'
import type { PackOptions } from '../../src/providers/task-dir-pack.js'

const DAY = 86_400_000
let tmp = ''
let root = ''
/** Two thirds zeros, so a copy can leave them out as a hole and still read the same. */
const loose = (tail = 'end\n') => Buffer.concat([Buffer.alloc(200 * 1024, 'log line\n'), Buffer.alloc(600 * 1024), Buffer.from(tail)])
async function holeCopy(from: string, to: string): Promise<void> {
  const data = fs.readFileSync(from)
  const st = fs.statSync(from)
  const fd = fs.openSync(to, 'w', st.mode)
  const head = data.indexOf(Buffer.alloc(4096))
  const at = head < 0 ? data.length : Math.ceil(head / 4096) * 4096
  let end = data.length
  while (end > at && data[end - 1] !== 0) end--
  fs.writeSync(fd, data, 0, at, 0)
  fs.writeSync(fd, data, end, data.length - end, end)
  fs.ftruncateSync(fd, data.length)
  fs.closeSync(fd)
  fs.utimesSync(to, st.atimeMs / 1000, st.mtimeMs / 1000)
}
/** A file as old as given; only its birth and change times are now, so tests look from a day ahead. */
function file(rel: string, data: string | Buffer = loose(), at = Date.now() - 9 * DAY): string {
  const p = path.join(root, 't', rel)
  fs.mkdirSync(path.dirname(p), { recursive: true })
  fs.writeFileSync(p, data)
  fs.utimesSync(p, Math.floor(at / 1000), Math.floor(at / 1000))
  return p
}
const later = () => Date.now() + DAY
const run = (over: Partial<PackOptions> = {}): Promise<PackFilesResult> =>
  packTaskFiles(root, ['t'], { idleBefore: later(), openPaths: async () => [], openInodes: async () => new Set(), platform: 'darwin', packTo: holeCopy, ...over })
const temps = () => fs.readdirSync(path.join(root, 't'), { recursive: true }).filter((n) => String(n).includes('.walnut-'))
  .filter((n) => String(n) !== '.walnut-task.json')
const blocks = (p: string) => fs.statSync(p).blocks

beforeEach(async () => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-task-dir-pack-')))
  root = path.join(tmp, 'state', 'tasks')
  await ensureTaskDir(root, 't')
})
afterEach(() => { fs.rmSync(tmp, { recursive: true, force: true }) })

describe('packTaskFiles', { timeout: 60_000 }, () => {
  it('looks a directory of thousands of files through a few times a file, not once a file for each other one', async () => {
    const FILES = 3_000
    let reads = 0
    const entries = Array.from({ length: FILES }, (_, i) => Object.defineProperty(
      { isFile: () => true, isDirectory: () => false }, 'name', { get: () => { reads++; return `step-${i}.log` } }))
    const dir = path.join(root, 't')
    const real = fsp.readdir
    const spy = vi.spyOn(fsp, 'readdir').mockImplementation(((d: string, o: never) => (d === dir ? Promise.resolve(entries) : real(d, o))) as never)
    try { expect((await run()).packed).toEqual([]) } finally { spy.mockRestore() }
    expect(reads).toBeGreaterThanOrEqual(FILES)
    expect(reads).toBeLessThan(FILES * 20)
  })

  it('packs idle files of any kind: content, name, size, mode and time stay, and the directory reads no newer', async () => {
    const files = ['run.log', 'out/trace.json', 'noext', 'db.sqlite'].map((n) => file(n))
    fs.chmodSync(files[0], 0o640)
    const dir = path.join(root, 't')
    for (const d of [dir, path.join(dir, 'out')]) fs.utimesSync(d, 1_700_000_000, 1_700_000_000)
    const was = files.map((p) => ({ data: fs.readFileSync(p), st: fs.statSync(p) }))
    const res = await run()
    expect(res.packed).toEqual([{ taskId: 't', files: 4, fromBytes: expect.any(Number), toBytes: expect.any(Number) }])
    expect(res.packed[0].toBytes).toBeLessThan(res.packed[0].fromBytes / 2)
    files.forEach((p, i) => {
      const st = fs.statSync(p)
      expect(fs.readFileSync(p).equals(was[i].data)).toBe(true)
      expect([st.size, st.mode]).toEqual([was[i].st.size, was[i].st.mode])
      expect(st.mtimeMs).toBeCloseTo(was[i].st.mtimeMs, 0)
      expect(st.blocks).toBeLessThan(was[i].st.blocks)
    })
    expect(fs.statSync(dir).mtimeMs).toBe(1_700_000_000_000)
    expect(fs.statSync(path.join(dir, 'out')).mtimeMs).toBe(1_700_000_000_000)
    expect(temps()).toEqual([])
    // Packed once: the next round finds nothing.
    expect((await run({ idleBefore: later() + DAY })).packed).toEqual([])
  })

  it('leaves alone what is small, dense, fresh, linked twice, in a repository, or a database with its journal', async () => {
    const kept = [
      file('small.log', 'x'.repeat(1000)), file('shot.png'), file('repo/.git/big.pack'), file('repo/src/a.txt'),
      file('bare.git/objects/x.pack'), file('live.sqlite'), file('live.sqlite-wal'), file('twice.log'), file('node_modules/p/i.js'),
    ]
    for (const n of ['HEAD', 'refs/x']) file(`bare.git/${n}`, 'x')
    fs.linkSync(path.join(root, 't/twice.log'), path.join(root, 't/twice-2.log'))
    const was = kept.map(blocks)
    expect((await run()).packed).toEqual([])
    expect(kept.map(blocks)).toEqual(was)
    file('new.log')
    expect((await run({ idleBefore: Date.now() - DAY })).packed).toEqual([])
  })

  it('a file somebody has open, or wrote meanwhile, keeps its own inode; open files that do not read keep all', async () => {
    const open = file('open.log')
    const late = file('late.log')
    const inode = (p: string) => fs.statSync(p).ino
    const was = [inode(open), inode(late)]
    expect((await run({ openPaths: async () => null })).packed).toEqual([])
    expect([inode(open), inode(late)]).toEqual(was)
    const res = await run({ openPaths: async () => { fs.appendFileSync(late, 'more\n'); return [open] } })
    expect(res.packed).toEqual([])
    expect([inode(open), inode(late)]).toEqual(was)
    expect(fs.readFileSync(late, 'utf8').endsWith('more\n')).toBe(true)
    expect(temps()).toEqual([])
    // Neither was the last word: both are packed once they are free.
    expect((await run()).packed[0].files).toBe(2)
  })

  // 2027-01-01, found in review: a program that opened the file after the look at the open files wrote
  // into the one that had just lost its name, and its words were gone.
  it('what a program writes that opened the file a moment before the copy took its name is kept', async () => {
    const p = file('run.log')
    let fd = -1
    /** Opened after the look at what is open, written once the copy has the name. */
    const late = (close: boolean): Partial<PackOptions> => ({
      openPaths: async () => { fd = fs.openSync(p, 'a'); return [] },
      openInodes: async () => { fs.writeSync(fd, 'late\n'); const ino = String(fs.fstatSync(fd).ino); if (close) fs.closeSync(fd); return new Set(close ? [] : [ino]) },
    })
    expect((await run(late(true))).packed).toEqual([])
    expect(fs.readFileSync(p, 'utf8').endsWith('end\nlate\n')).toBe(true)
    expect((await run(late(false))).packed).toEqual([])
    fs.writeSync(fd, 'later\n')
    fs.closeSync(fd)
    expect(fs.readFileSync(p, 'utf8').endsWith('end\nlate\nlate\nlater\n')).toBe(true)
    expect(temps()).toEqual([])
  })

  it('an original that could not be settled is settled by the next pass', async () => {
    const p = file('run.log')
    expect((await run({ openInodes: async () => null })).packed).toEqual([])
    expect(temps()).toHaveLength(1)
    await run()
    expect(temps()).toEqual([])
    expect(fs.readFileSync(p).equals(loose())).toBe(true)
  })

  it('makes no copy when the disk has little room', async () => {
    const p = file('run.log')
    const was = blocks(p)
    expect(await run({ statfs: async () => ({ bavail: 1000, bsize: 4096 }) })).toMatchObject({ packed: [], unfinished: ['t'] })
    expect(blocks(p)).toBe(was)
  })

  it('a copy that is not the same never takes the name, and is removed', async () => {
    const p = file('run.log')
    const was = fs.readFileSync(p)
    const res = await run({ packTo: async (from, to) => { await holeCopy(from, to); const fd = fs.openSync(to, 'r+'); fs.writeSync(fd, 'X', 10); fs.closeSync(fd); const st = fs.statSync(from); fs.utimesSync(to, st.atime, st.mtime) } })
    expect(res).toMatchObject({ packed: [], failed: 1 })
    expect(fs.readFileSync(p).equals(was)).toBe(true)
    expect(temps()).toEqual([])
  })

  it('removes a copy an ended run left, stops at a checkpoint naming what is left, and does nothing off macOS', async () => {
    const left = file('.walnut-pack-0123456789ab.tmp')
    // Another pass's copy, minutes old, is not an ended run's.
    await run({ idleBefore: Date.now() - 3_600_000 })
    expect(fs.existsSync(left)).toBe(true)
    await run()
    expect(fs.existsSync(left)).toBe(false)
    file('run.log')
    expect(await run({ stop: () => 'deadline' })).toMatchObject({ packed: [], stopped: 'deadline', unfinished: ['t'] })
    expect(await run({ platform: 'linux' })).toEqual({ packed: [], missing: [], unsupported: true })
  })
})
