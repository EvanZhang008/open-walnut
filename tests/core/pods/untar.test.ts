/** The reader of a pod's copy on the leader: real archives of GNU tar, and what one made to do harm gets. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { hashing, plainPath, untar } from '../../../src/core/pods/untar.js'

let root: string, from: string, to: string
beforeEach(() => { root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pod-untar-'))); from = path.join(root, 'from'); to = path.join(root, 'to'); fs.mkdirSync(from) })
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }) })
const write = (p: string, t: string | Buffer) => { fs.mkdirSync(path.dirname(path.join(from, p)), { recursive: true }); fs.writeFileSync(path.join(from, p), t) }
const tar = (...a: string[]) => { const f = path.join(root, 'a.tar'); execFileSync('tar', ['-C', from, '-cf', f, ...a]); return f }
const MAX = { read: 1e9, wrote: 1e9, files: 1000 }
const unpack = (f: string, chunk = 64 * 1024, max = MAX) => untar(fs.createReadStream(f, { highWaterMark: chunk }), to, max)

describe('untar', () => {
  it('writes every file as it was, long names and empty files too, however the bytes come in', async () => {
    const long = `${'deep down/'.repeat(25)}${'n'.repeat(120)}.jsonl`
    const big = Buffer.alloc(300_001, 'x')
    write(long, 'long'); write('empty', ''); write('a b/café.txt', 'words'); write('big.bin', big)
    const got = await unpack(tar('.'), 777)
    expect(Object.fromEntries(got)).toEqual({ [long]: 4, empty: 0, 'a b/café.txt': 5, 'big.bin': big.length })
    expect(fs.readFileSync(path.join(to, long), 'utf8')).toBe('long')
    expect(fs.readFileSync(path.join(to, 'big.bin'))).toEqual(big)
    expect(fs.statSync(path.join(to, 'big.bin')).mode & 0o777).toBe(0o600)
  })

  it('writes no link and nothing outside its folder', async () => {
    fs.writeFileSync(path.join(root, 'secret'), 'of this machine')
    fs.symlinkSync(path.join(root, 'secret'), path.join(from, 'chat.jsonl'))
    fs.symlinkSync(root, path.join(from, 'dir'))
    write('fine', 'ok')
    expect([...(await unpack(tar('.'))).keys()]).toEqual(['fine'])
    expect(fs.readdirSync(to)).toEqual(['fine'])
    const f = path.join(root, 'up.tar')
    execFileSync('tar', ['-C', from, '-P', '--transform=s,^fine,../up,', '-cf', f, 'fine'])
    expect((await unpack(f)).size).toBe(0)
    expect(fs.existsSync(path.join(root, 'up'))).toBe(false)
    for (const bad of ['', '/etc/x', '..', '../x', 'a/../../x', 'a/', 'a\0b', `${'a/'.repeat(40)}x`]) expect(plainPath(bad), bad).toBeNull()
  })

  it('stops at the most it may read, write or name', async () => {
    write('a', Buffer.alloc(5000, 'x')); write('b', 'y')
    const f = tar('.')
    for (const over of [{ read: 4000 }, { wrote: 4999 }, { files: 1 }]) await expect(unpack(f, 64 * 1024, { ...MAX, ...over }), JSON.stringify(over)).rejects.toThrow(/more than is taken here/)
    await expect(hashing(fs.createReadStream(f), 4000).bytes[Symbol.asyncIterator]().next()).rejects.toThrow(/more than is taken here/)
  })

  it('takes no size that is none', async () => {
    for (const size of ['x', '-5', '1e99']) {
      const rec = `${9 + size.length} size=${size}\n`.replace(/^\d+/, String(` size=${size}\n`.length + String(` size=${size}\n`.length + 1).length))
      const block = (name: string, type: string, bytes: number) => {
        const h = Buffer.alloc(512); h.write(name, 0); h.write('0000644\0', 100); h.write(`${bytes.toString(8).padStart(11, '0')}\0`, 124); h.write('        ', 148); h.write(type, 156); h.write('ustar\0' + '00', 257)
        h.write(`${h.reduce((a, b) => a + b, 0).toString(8).padStart(6, '0')}\0 `, 148)
        return h
      }
      const f = path.join(root, 'pax.tar')
      fs.writeFileSync(f, Buffer.concat([block('meta', 'x', rec.length), Buffer.concat([Buffer.from(rec), Buffer.alloc(512 - rec.length)]), block('a', '0', 1), Buffer.alloc(512, 'x'), Buffer.alloc(1024)]))
      await expect(unpack(f), size).rejects.toThrow(/not a tar/)
    }
  })

  it('takes none that is cut off or no tar', async () => {
    write('big.bin', Buffer.alloc(100_000, 'x'))
    const f = tar('big.bin')
    fs.truncateSync(f, 50_000)
    await expect(unpack(f)).rejects.toThrow(/middle of a file/)
    fs.writeFileSync(f, Buffer.alloc(2048, 'no tar'))
    await expect(unpack(f)).rejects.toThrow(/not a tar/)
    fs.writeFileSync(f, '')
    await expect(unpack(f)).rejects.toThrow(/end mark/)
  })
})
