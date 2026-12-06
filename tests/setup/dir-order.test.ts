/**
 * Every directory listing a test reads comes back sorted by name and then reversed
 * (tests/setup/dir-order.ts), so a test that leans on the file system's own order fails where it is
 * written instead of on a runner whose file system happens to order a directory the other way
 * (2026-12-05: tests/web/thread-card-boxes-guard.test.ts). This file pins:
 *   1. every vitest config loads the setup file, directly or by inheriting the base's list;
 *   2. every way in to a listing returns that order (names, Dirents, recursive, callback, promise);
 *   3. what the order does and does not change.
 */
import fs, { readdirSync } from 'node:fs'
import * as fsNamespace from 'node:fs'
import fsLegacy from 'fs'
import fsp, { readdir as readdirPromise } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const ROOT = path.resolve(import.meta.dirname, '../..')
const OPTED_OUT = process.env.WALNUT_TEST_DIR_ORDER === 'native'
const NAMES = ['alpha', 'Bravo', 'charlie', 'delta', 'echo', 'foxtrot']
const FIXED = [...NAMES].sort().reverse()

let dir = ''
beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dir-order-'))
  for (const n of NAMES) fs.writeFileSync(path.join(dir, n), '')
  fs.mkdirSync(path.join(dir, 'sub'))
  fs.writeFileSync(path.join(dir, 'sub', 'inner'), '')
})
afterAll(() => { fs.rmSync(dir, { recursive: true, force: true }) })

describe('a listing has one fixed order in every test run', () => {
  it('every vitest config loads the setup file, directly or by inheriting the base list', () => {
    const configs = fs.readdirSync(ROOT).filter((f) => /^vitest(\..+)?\.config\.ts$/.test(f))
    expect(configs.length).toBeGreaterThan(5)
    const missing = configs.filter((rel) => {
      const src = fs.readFileSync(path.join(ROOT, rel), 'utf8')
      if (src.includes('tests/setup/dir-order.ts')) return false
      // mergeConfig(base, ...) inherits the base list unless the config declares its own.
      return !(src.includes('mergeConfig') && !/setupFiles\s*:/.test(src))
    })
    expect(missing, 'these vitest configs would let a listing come back in the host order').toEqual([])
  })

  it('dir-order.ts comes before tmp-reaper.ts, whose bun mock of fs copies the module as it is then', () => {
    const configs = fs.readdirSync(ROOT).filter((f) => /^vitest(\..+)?\.config\.ts$/.test(f))
    for (const rel of configs) {
      const src = fs.readFileSync(path.join(ROOT, rel), 'utf8')
      const a = src.indexOf('tests/setup/dir-order.ts')
      const b = src.indexOf('tests/setup/tmp-reaper.ts')
      if (a >= 0 && b >= 0) expect(a, `${rel} loads dir-order.ts after tmp-reaper.ts`).toBeLessThan(b)
    }
  })

  it.skipIf(OPTED_OUT)('every way in to a listing returns it by name, code-unit compare, reversed (an upper-case name sorts before lower-case)', async () => {
    expect(readdirSync(dir).filter((n) => n !== 'sub')).toEqual(FIXED)
    expect(fs.readdirSync(dir).filter((n) => n !== 'sub')).toEqual(FIXED)
    expect(fsNamespace.readdirSync(dir).filter((n) => n !== 'sub')).toEqual(FIXED)
    expect(fsLegacy.readdirSync(dir).filter((n) => n !== 'sub')).toEqual(FIXED)
    expect(fs.readdirSync(dir, { withFileTypes: true }).map((d) => d.name).filter((n) => n !== 'sub')).toEqual(FIXED)
    expect((await readdirPromise(dir)).filter((n) => n !== 'sub')).toEqual(FIXED)
    expect((await fsp.readdir(dir)).filter((n) => n !== 'sub')).toEqual(FIXED)
    expect((await fs.promises.readdir(dir)).filter((n) => n !== 'sub')).toEqual(FIXED)
    expect((await promisify(fs.readdir)(dir)).filter((n) => n !== 'sub')).toEqual(FIXED)
    const viaCallback = await new Promise<string[]>((resolve, reject) => fs.readdir(dir, (err, list) => (err ? reject(err) : resolve(list))))
    expect(viaCallback.filter((n) => n !== 'sub')).toEqual(FIXED)
  })

  it.skipIf(OPTED_OUT)('a recursive listing and a listing of Buffers come back in it too', () => {
    const all = fs.readdirSync(dir, { recursive: true }) as string[]
    expect(all).toEqual([...all].sort().reverse())
    const buffers = fs.readdirSync(dir, { encoding: 'buffer' }).map(String)
    expect(buffers).toEqual([...buffers].sort().reverse())
  })

  it.skipIf(OPTED_OUT)('the whole listing is sorted, so a test that needs a sorted list says so itself', () => {
    const all = fs.readdirSync(dir)
    expect(all).toEqual([...NAMES, 'sub'].sort().reverse())
    expect([...all].sort()).toEqual([...NAMES, 'sub'].sort())
  })

  it('a missing directory still throws the file system error', async () => {
    expect(() => fs.readdirSync(path.join(dir, 'missing'))).toThrow(/ENOENT/)
    await expect(fsp.readdir(path.join(dir, 'missing'))).rejects.toThrow(/ENOENT/)
  })
})
