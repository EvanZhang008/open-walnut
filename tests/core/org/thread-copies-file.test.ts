/**
 * A kept copy of threads, packed or not (src/core/org/thread-copies-file.ts): what is written packed reads back to the
 * byte, an older unpacked one reads the same and is packed with nothing lost, a cut-short packing goes on, and nothing
 * else in the folder is touched. Invented bytes in a temp folder.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { copyHash, packCopies, packedOf, readCopy, writeCopy } from '../../../src/core/org/thread-copies-file.js'

let dir = ''
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'thread-copies-')) })
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }) })
const at = (name: string) => path.join(dir, name)
const sha = (s: string) => crypto.createHash('sha256').update(s).digest('hex')
const text = (n: number) => JSON.stringify({ threads: Array.from({ length: n }, (_, i) => ({ id: `th-${i}`, title: 'caf\u00e9 \u4e2d\u6587', n: i })) })
const names = () => fs.readdirSync(dir, { recursive: true }).map(String).sort()

describe('one copy', () => {
  it('is written packed and reads back to the byte, known by the hash of its text', async () => {
    const t = text(200)
    await writeCopy(at('made/bed-a.json'), t)
    expect(names()).toEqual(['made', 'made/bed-a.json.gz'])
    expect(fs.statSync(at('made/bed-a.json.gz')).size).toBeLessThan(Buffer.byteLength(t) / 4)
    expect((await readCopy(at('made/bed-a.json')))!.toString('utf8')).toBe(t)
    expect(await copyHash(at('made/bed-a.json'), Buffer.byteLength(t))).toBe(sha(t))
    expect(await copyHash(at('made/bed-a.json'), Buffer.byteLength(t) + 1)).toBeNull()
  })

  it('an older one that lies unpacked reads the same, and is written over as it lies', async () => {
    fs.writeFileSync(at('bed-a.json'), text(3))
    expect(await copyHash(at('bed-a.json'))).toBe(sha(text(3)))
    await writeCopy(at('bed-a.json'), text(4))
    expect(names()).toEqual(['bed-a.json'])
    expect((await readCopy(at('bed-a.json')))!.toString('utf8')).toBe(text(4))
  })

  it('one that lies both ways, its packing cut short, is written packed and leaves no second text; two texts are not written over', async () => {
    fs.writeFileSync(at('bed-a.json'), text(3))
    fs.writeFileSync(at('bed-a.json.gz'), zlib.gzipSync(text(3)))
    await writeCopy(at('bed-a.json'), text(4))
    expect(names()).toEqual(['bed-a.json.gz'])
    expect((await readCopy(at('bed-a.json')))!.toString('utf8')).toBe(text(4))
    fs.writeFileSync(at('bed-a.json'), text(5))
    await expect(writeCopy(at('bed-a.json'), text(6))).rejects.toThrow('two texts')
    expect(names()).toEqual(['bed-a.json', 'bed-a.json.gz'])
  })

  it('no copy is no copy; one that cannot be read, is cut short or has two texts is an error, never "none"', async () => {
    expect(await readCopy(at('none.json'))).toBeNull()
    expect(await copyHash(at('none.json'))).toBeUndefined()
    fs.mkdirSync(at('dir.json'))
    await expect(copyHash(at('dir.json'))).rejects.toThrow()
    fs.writeFileSync(at('cut.json.gz'), zlib.gzipSync(text(50)).subarray(0, 60))
    await expect(readCopy(at('cut.json'))).rejects.toThrow('cut.json.gz cannot be unpacked')
    fs.writeFileSync(at('two.json'), text(1))
    fs.writeFileSync(at('two.json.gz'), zlib.gzipSync(text(2)))
    await expect(readCopy(at('two.json'))).rejects.toThrow('two texts')
  })
})

describe('packing the older ones', () => {
  it('packs the copies and their ways back, keeps their times, and leaves the run\'s own files', async () => {
    const own = ['run.json', 'run.jsonl', 'under-way.json', 'merged-replies.2026-12-29T10-00-00-000Z.json']
    for (const n of own) fs.writeFileSync(at(n), '{}')
    fs.mkdirSync(at('made'))
    const copies = ['bed-a.json', 'bed-a.2.json', 'made/bed-a.json']
    copies.forEach((n, i) => { fs.writeFileSync(at(n), text(100 + i)); fs.utimesSync(at(n), 1000 + i, 1000 + i) })
    const did = await packCopies(dir, 1e9)
    expect(did).toMatchObject({ packed: 3, left: 0, failed: [] })
    expect(did.to_bytes).toBeLessThan(did.from_bytes / 4)
    expect(names()).toEqual([...own, 'made', ...copies.map((n) => `${n}.gz`)].sort())
    for (const [i, n] of copies.entries()) {
      expect((await readCopy(at(n)))!.toString('utf8')).toBe(text(100 + i))
      expect(fs.statSync(packedOf(at(n))).mtimeMs).toBe((1000 + i) * 1000)
    }
    expect(await packCopies(dir, 1e9)).toEqual({ packed: 0, from_bytes: 0, to_bytes: 0, left: 0, failed: [] })
  })

  it('what a write cut short left goes once it is old, and no other hidden file', async () => {
    for (const n of ['.open-walnut-0123456789abcdef.tmp', '.open-walnut-fedcba9876543210.tmp', '.other.tmp']) fs.writeFileSync(at(n), 'x')
    fs.utimesSync(at('.open-walnut-0123456789abcdef.tmp'), 1, 1)
    await packCopies(dir, 1e9)
    expect(names()).toEqual(['.open-walnut-fedcba9876543210.tmp', '.other.tmp'])
  })

  it('takes the oldest first, up to its bytes, and goes on the next time', async () => {
    for (const n of [3, 1, 2]) { fs.writeFileSync(at(`bed-${n}.json`), text(10)); fs.utimesSync(at(`bed-${n}.json`), n, n) }
    expect(await packCopies(dir, 1)).toMatchObject({ packed: 1, left: 2 })
    expect(names()).toEqual(['bed-1.json.gz', 'bed-2.json', 'bed-3.json'])
    expect(await packCopies(dir, 1e9)).toMatchObject({ packed: 2, left: 0 })
  })

  it('goes on after a packing cut short, and leaves a copy whose packed twin holds another text', async () => {
    fs.writeFileSync(at('same.json'), text(5))
    fs.writeFileSync(at('same.json.gz'), zlib.gzipSync(text(5)))
    fs.writeFileSync(at('other.json'), text(6))
    fs.writeFileSync(at('other.json.gz'), zlib.gzipSync(text(7)))
    expect(await packCopies(dir, 1e9)).toMatchObject({ packed: 1, left: 1, failed: ['other.json'] })
    expect(names()).toEqual(['other.json', 'other.json.gz', 'same.json.gz'])
    expect(fs.readFileSync(at('other.json'), 'utf8')).toBe(text(6))
  })
})
