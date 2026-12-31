/**
 * Appends through a handle kept open (src/utils/held-append.ts): nothing is lost to a rename, and the disk
 * gets the bytes, not a page per line.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { heldAppender, type HeldAppender } from '../../src/utils/held-append.js'
import { processDiskBytesWritten } from '../../src/core/observability/disk-writes.js'

let dir = ''
let file = ''
let held: HeldAppender
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-held-append-')); file = path.join(dir, 'lines.jsonl'); held = heldAppender({ mode: 0o600 }) })
afterEach(async () => { vi.restoreAllMocks(); await held.close(); fs.rmSync(dir, { recursive: true, force: true }) })
const lines = (): string[] => fs.readFileSync(file, 'utf8').split('\n').filter(Boolean)

describe('a held append', () => {
  it('keeps the order of appends asked at once and opens the file once', async () => {
    const open = vi.spyOn(fsp, 'open')
    await Promise.all(Array.from({ length: 50 }, (_, i) => held.append(file, `line ${i}\n`)))
    expect(lines()).toEqual(Array.from({ length: 50 }, (_, i) => `line ${i}`))
    expect(open).toHaveBeenCalledTimes(1)
    expect(fs.statSync(file).mode & 0o777).toBe(0o600)
  })

  it('writes to the file the path names now: after a rename over it, and after it was removed', async () => {
    await held.append(file, 'old\n')
    fs.writeFileSync(`${file}.tmp`, 'new\n'); fs.renameSync(`${file}.tmp`, file)
    await held.append(file, 'a\n')
    expect(lines()).toEqual(['new', 'a'])
    fs.rmSync(file)
    await held.append(file, 'b\n')
    expect(lines()).toEqual(['b'])
  })

  it('no append crosses a rewrite asked before it', async () => {
    await held.append(file, 'old\n')
    const rewrite = held.between(async () => {
      const text = 'kept\n'
      await new Promise((r) => setImmediate(r))
      await fsp.writeFile(`${file}.tmp`, text); await fsp.rename(`${file}.tmp`, file)
    })
    await Promise.all([rewrite, held.append(file, 'after\n')])
    expect(lines()).toEqual(['kept', 'after'])
  })

  it('a failed append throws, and the next one works', async () => {
    const deep = path.join(dir, 'none', 'x')
    await expect(held.append(deep, 'x\n')).rejects.toMatchObject({ code: 'ENOENT' })
    await held.append(file, 'x\n')
    expect(lines()).toEqual(['x'])
  })

  // The kernel's count is the cost (macOS): an append that opened and closed the file cost 16 KB a line.
  it.runIf(process.platform === 'darwin' && !!(globalThis as { Bun?: unknown }).Bun)('costs the disk far less than a page a line', async () => {
    const before = await processDiskBytesWritten()
    if (before === null) return
    for (let i = 0; i < 300; i++) await held.append(file, `${'x'.repeat(300)}\n`)
    expect((await processDiskBytesWritten())! - before).toBeLessThan(300 * 4096)
  })
})
