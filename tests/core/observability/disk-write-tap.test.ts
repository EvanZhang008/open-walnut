/**
 * The writes no helper noted, named at fs itself (src/core/observability/disk-write-tap.ts).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { diskRawNote, startDiskWriteTap } from '../../../src/core/observability/disk-write-tap.js'
import { _resetDiskWritesForTesting } from '../../../src/core/observability/disk-writes.js'
import { writeTextFile } from '../../../src/utils/fs.js'

const MB = 1024 * 1024
const real = { ...fs.promises, writeFileSync: fs.writeFileSync, openSync: fs.openSync }
let dir = ''
let stop = (): void => {}

beforeEach(() => {
  _resetDiskWritesForTesting()
  dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-write-tap-')), 'stuff')
  fs.mkdirSync(dir)
  stop = startDiskWriteTap()
})
afterEach(() => { stop(); fs.rmSync(path.dirname(dir), { recursive: true, force: true }) })

const big = 'x'.repeat(MB)
const at = (name: string): string => path.join(dir, name)

describe('the write tap', () => {
  it('names a file written past the helpers, whichever fs call wrote it', async () => {
    await fsp.writeFile(at('a.json'), big)
    fs.writeFileSync(at('b.json'), big)
    const h = await fsp.open(at('c.json'), 'w')
    await h.write(Buffer.from(big)); await h.writeFile(big); await h.close()
    const fd = fs.openSync(at('d.json'), 'w'); fs.writeSync(fd, big); fs.closeSync(fd)
    await new Promise<void>((done) => { fs.createWriteStream(at('e.json')).once('close', done).end(big) })
    const note = diskRawNote()
    expect(note).toContain('fs=6MB')
    expect(note).toContain('stuff/c.json=2MB/2')
    for (const n of ['a', 'b', 'd', 'e']) expect(note).toContain(`stuff/${n}.json=1MB/1`)
    expect(diskRawNote(), 'each line says what came since the last').toBe('fs=0MB')
  })

  it('a temp file counts for the file it was renamed to', async () => {
    await fsp.writeFile(at('.t1.tmp'), big); await fsp.rename(at('.t1.tmp'), at('a.json'))
    fs.writeFileSync(at('.t2.tmp'), big); fs.renameSync(at('.t2.tmp'), at('a.json'))
    expect(diskRawNote()).toBe('fs=2MB stuff/a.json=2MB/2')
  })

  it('says nothing of a write a helper noted', async () => {
    await writeTextFile(at('noted.json'), big)
    expect(diskRawNote()).toBe('fs=1MB')
  })

  it('leaves every call its answer and its error, and goes away whole', async () => {
    await expect(fsp.writeFile(path.join(dir, 'none', 'x'), 'x')).rejects.toMatchObject({ code: 'ENOENT' })
    expect(() => fs.writeFileSync(path.join(dir, 'none', 'x'), 'x')).toThrow(/ENOENT/)
    const h = await fsp.open(at('f'), 'w')
    expect(await h.write('abc')).toMatchObject({ bytesWritten: 3 })
    await h.close()
    expect(fs.readFileSync(at('f'), 'utf8')).toBe('abc')
    stop()
    expect(fs.promises.writeFile).toBe(real.writeFile)
    expect(fs.promises.open).toBe(real.open)
    expect(fs.writeFileSync).toBe(real.writeFileSync)
    expect(fs.openSync).toBe(real.openSync)
  })
})
