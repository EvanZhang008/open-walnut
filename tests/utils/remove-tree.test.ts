/**
 * removeTree and removeTreeSync: a folder is removed when it is gone, whatever writes beside the removal, and never more than
 * the folder that was at the path when the call began. Only made-up trees in the temp folder.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Worker } from 'node:worker_threads'
import { removeTree, removeTreeSync } from '../../src/utils/remove-tree.js'

let root: string
let dir: string
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'remove-tree-'))
  dir = path.join(root, 'tree')
  seed()
})
afterEach(() => {
  vi.restoreAllMocks()
  removeTreeSync(root)
})

function seed(): void {
  for (const d of ['a', 'b', 'c', 'd', 'e']) {
    fs.mkdirSync(path.join(dir, d), { recursive: true })
    for (let i = 0; i < 6; i++) fs.writeFileSync(path.join(dir, d, `f${i}`), 'x')
  }
}

const both: Array<[string, (p: string, o?: { mustExist?: boolean }) => Promise<void>]> = [
  ['removeTree', removeTree],
  ['removeTreeSync', async (p, o) => removeTreeSync(p, o)],
]

/** The next `times` removals do `instead` and resolve, as bun's rm does when a file is gone under it. */
function rmDoes(times: number, instead: () => void): { calls: () => number } {
  const real = fs.rmSync
  const realAsync = fs.promises.rm
  let n = 0
  vi.spyOn(fs, 'rmSync').mockImplementation((p, o) => { if (n++ < times) instead(); else real(p, o) })
  vi.spyOn(fs.promises, 'rm').mockImplementation(async (p, o) => { if (n++ < times) instead(); else await realAsync(p, o) })
  return { calls: () => n }
}

describe.each(both)('%s', (_name, remove) => {
  it('removes a folder with all it holds, and a single file', async () => {
    await remove(dir)
    expect(fs.existsSync(dir)).toBe(false)
    const file = path.join(root, 'one')
    fs.writeFileSync(file, 'x')
    await remove(file)
    expect(fs.readdirSync(root)).toEqual([])
  })

  it('goes on after a removal that stopped halfway and said it was done', async () => {
    const rm = rmDoes(3, () => fs.unlinkSync(path.join(dir, 'a', fs.readdirSync(path.join(dir, 'a'))[0])))
    await remove(dir)
    expect(fs.existsSync(dir)).toBe(false)
    expect(rm.calls()).toBe(4)
  })

  it('throws when the folder never goes, instead of saying it is gone', async () => {
    rmDoes(Infinity, () => {})
    await expect(remove(dir)).rejects.toMatchObject({ code: 'EBUSY', path: dir })
    expect(fs.readdirSync(dir)).toHaveLength(5)
  })

  it('leaves a folder somebody made at the same path meanwhile', async () => {
    const rm = rmDoes(1, () => {
      fs.renameSync(dir, path.join(root, 'old'))
      fs.mkdirSync(dir)
      fs.writeFileSync(path.join(dir, 'theirs'), 'x')
    })
    await remove(dir)
    expect(rm.calls()).toBe(1)
    expect(fs.readdirSync(dir)).toEqual(['theirs'])
  })

  it('leaves one that took its place while it waited for the next pass', async () => {
    let swapped = false
    const swap = (): void => {
      swapped = true
      fs.renameSync(dir, path.join(root, 'old'))
      fs.mkdirSync(dir)
      fs.writeFileSync(path.join(dir, 'theirs'), 'x')
    }
    let n = 0
    rmDoes(Infinity, () => { if (++n === 2) { if (_name === 'removeTree') setTimeout(swap, 1); else swap() } })
    await remove(dir)
    expect(swapped).toBe(true)
    expect(fs.readdirSync(dir)).toEqual(['theirs'])
  })

  // ext4 gives a new folder the inode just freed, in the same clock tick, unless the old one is still held open.
  it('holds the folder open until it is done, and closes it, also when it fails', async () => {
    const held = (): number => fs.readdirSync('/proc/self/fd').filter((n) => {
      try { return fs.readlinkSync(`/proc/self/fd/${n}`).startsWith(dir) } catch { return false }
    }).length
    if (process.platform !== 'linux') return
    let during = 0
    rmDoes(Infinity, () => { during = held() })
    await expect(remove(dir)).rejects.toMatchObject({ code: 'EBUSY' })
    expect(during).toBe(1)
    expect(held()).toBe(0)
  })

  it('removes a link, never what it points at', async () => {
    const link = path.join(root, 'link')
    fs.symlinkSync(dir, link)
    await remove(link)
    expect(fs.readdirSync(root)).toEqual(['tree'])
    const holder = path.join(root, 'holder')
    fs.mkdirSync(holder)
    fs.symlinkSync(dir, path.join(holder, 'inside'))
    await remove(holder)
    expect(fs.readdirSync(root)).toEqual(['tree'])
    expect(fs.readdirSync(path.join(dir, 'c'))).toHaveLength(6)
  })

  it('a missing path is done already, or ENOENT for a caller that named it', async () => {
    const none = path.join(root, 'none')
    await remove(none)
    await expect(remove(none, { mustExist: true })).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it.skipIf(process.getuid?.() === 0)('an error no retry can mend is thrown at once', async () => {
    const locked = path.join(dir, 'c')
    fs.chmodSync(locked, 0o555)
    try {
      const rm = rmDoes(0, () => {})
      await expect(remove(dir)).rejects.toMatchObject({ code: 'EACCES' })
      expect(rm.calls()).toBe(1)
    } finally { fs.chmodSync(locked, 0o755) }
  })

  // The real thing: another thread keeps making, renaming and removing files in the tree. Raw rm under bun left files in about
  // one removal of five here, on the same run that said they were gone.
  it('is done only when the tree is gone, beside a writer that never stops', async () => {
    const stop = new Int32Array(new SharedArrayBuffer(4))
    const writer = new Worker(`
      const { workerData: w } = require('node:worker_threads'); const fs = require('node:fs')
      for (let n = 0; !Atomics.load(w.stop, 0); n++) {
        try { const t = w.at + '/late' + n + '.tmp'; fs.writeFileSync(t, 'y'); n % 2 ? fs.renameSync(t, w.at + '/f0') : fs.unlinkSync(t) } catch {}
      }`, { eval: true, workerData: { stop, at: path.join(dir, 'b') } })
    await new Promise((r) => writer.once('online', r))
    try {
      for (let i = 0; i < 100; i++) {
        seed()
        await remove(dir)
        expect(fs.existsSync(dir), `removal ${i}`).toBe(false)
      }
    } finally {
      Atomics.store(stop, 0, 1)
      await writer.terminate()
    }
  })
})
