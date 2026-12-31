/**
 * src/lib/folder-limit.ts: one folder of scratch files kept to an age and a size, with made-up
 * files in a temp folder.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DAY_MS, limitFolder, noteUsed } from '../../src/lib/folder-limit.js'

const NOW = Date.parse('2026-06-01T00:00:00Z')
let root: string
let dir: string
beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'folder-limit-')))
  dir = path.join(root, 'store')
  fs.mkdirSync(dir)
})
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }) })

function put(name: string, ageDays: number, size = 10, at = dir): string {
  const file = path.join(at, name)
  fs.writeFileSync(file, Buffer.alloc(size, 97))
  const t = new Date(NOW - ageDays * DAY_MS)
  fs.utimesSync(file, t, t)
  return file
}
const names = () => fs.readdirSync(dir).sort()
const limit = (o: Partial<Parameters<typeof limitFolder>[0]> = {}) =>
  limitFolder({ dir, mine: (n) => n.endsWith('.json'), maxAgeMs: 30 * DAY_MS, maxBytes: 1_000, now: NOW, ...o })

describe('limitFolder', () => {
  it('removes what is past the age and keeps the young', async () => {
    put('old.json', 31)
    put('young.json', 29)
    expect(await limit()).toEqual({ files: 1, bytes: 10 })
    expect(names()).toEqual(['young.json'])
  })

  it('past the size, the oldest go first and only until the rest fits', async () => {
    put('a.json', 4, 400)
    put('b.json', 3, 400)
    put('c.json', 2, 400)
    put('d.json', 1, 400)
    expect(await limit()).toEqual({ files: 2, bytes: 800 })
    expect(names()).toEqual(['c.json', 'd.json'])
  })

  it('a file younger than the least age stays however much there is', async () => {
    put('a.json', 3, 900)
    put('b.json', 0.5, 900)
    put('c.json', 0.2, 900)
    await limit({ minAgeMs: DAY_MS })
    expect(names()).toEqual(['b.json', 'c.json'])
  })

  it('a file in use stays, and the next oldest goes for the size', async () => {
    const used = put('used.json', 90, 600)
    put('next.json', 5, 600)
    put('last.json', 1, 300)
    await limit({ inUse: (f) => f === used })
    expect(names()).toEqual(['last.json', 'used.json'])
  })

  it('never a foreign name, a folder or a link, and never through a linked folder', async () => {
    const outside = path.join(root, 'outside')
    fs.mkdirSync(outside)
    const target = put('target.json', 90, 10, outside)
    put('notes.txt', 90)
    fs.mkdirSync(path.join(dir, 'folder.json'))
    fs.symlinkSync(target, path.join(dir, 'link.json'))
    expect(await limit({ maxBytes: 0 })).toEqual({ files: 0, bytes: 0 })
    expect(names()).toEqual(['folder.json', 'link.json', 'notes.txt'])

    const linked = path.join(root, 'linked')
    fs.symlinkSync(outside, linked)
    expect(await limit({ dir: linked })).toEqual({ files: 0, bytes: 0 })
    expect(fs.existsSync(target)).toBe(true)
  })

  it('a missing folder is nothing to do', async () => {
    expect(await limit({ dir: path.join(root, 'none') })).toEqual({ files: 0, bytes: 0 })
  })
})

describe('noteUsed', () => {
  it('makes a file young again, writes at most once a day, and never throws', async () => {
    const file = put('a.json', 90)
    await noteUsed(file, NOW)
    expect(fs.statSync(file).mtimeMs).toBe(NOW)
    await noteUsed(file, NOW + DAY_MS / 2)
    expect(fs.statSync(file).mtimeMs).toBe(NOW)
    await expect(noteUsed(path.join(dir, 'none.json'), NOW)).resolves.toBeUndefined()
  })
})
