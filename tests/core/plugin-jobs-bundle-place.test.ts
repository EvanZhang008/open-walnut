/**
 * A plugin job bundle put in this computer's process manager's bundle dir
 * (src/core/plugin-jobs/bundle.ts placeBundle): copied from the bundler's own file, so a file
 * system that clones writes the 32 MB once per build, not twice (2026-12-10).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import crypto from 'node:crypto'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { placeBundle } from '../../src/core/plugin-jobs/bundle.js'

const DATA = Buffer.from('export const jobs = {}\n'.repeat(500))
const SHA = crypto.createHash('sha256').update(DATA).digest('hex')
let dir = ''
let cached = ''
let file = ''

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-place-bundle-'))
  cached = path.join(dir, 'cache', `${SHA}.mjs`)
  file = path.join(dir, 'bundles', `${SHA}.mjs`)
  fs.mkdirSync(path.dirname(cached), { recursive: true })
  fs.writeFileSync(cached, DATA)
})

afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(dir, { recursive: true, force: true })
})

/** What placeBundle wrote as data, by file name (a copy of the cache file is not one). */
function dataWrites(): string[] {
  return vi.mocked(fsp.writeFile).mock.calls.map((c) => path.basename(String(c[0])))
}

describe('placeBundle', () => {
  it('copies the bundler\'s own file: the data is not written a second time', async () => {
    vi.spyOn(fsp, 'writeFile')
    const copy = vi.spyOn(fsp, 'copyFile')
    await placeBundle(file, DATA, SHA, cached)
    // A clone asked first (cloneOrCopyFile), and an ordinary copy only where the file system cannot clone.
    expect(copy.mock.calls.map((c) => c[0])).toEqual(copy.mock.calls.length === 1 ? [cached] : [cached, cached])
    expect(copy.mock.calls[0]![2]).toBe(fs.constants.COPYFILE_FICLONE_FORCE)
    expect(dataWrites()).toEqual([])
    expect(fs.readFileSync(file).equals(DATA)).toBe(true)
    expect(fs.statSync(file).mode & 0o777).toBe(0o600)
    expect(fs.readdirSync(path.dirname(file))).toEqual([`${SHA}.mjs`])
    // The bundler's file is still its own.
    expect(fs.readFileSync(cached).equals(DATA)).toBe(true)
  })

  it('a bundle already there is left as it is', async () => {
    await placeBundle(file, DATA, SHA, cached)
    const before = fs.statSync(file)
    vi.spyOn(fsp, 'writeFile')
    const copy = vi.spyOn(fsp, 'copyFile')
    await placeBundle(file, DATA, SHA, cached)
    expect(copy).not.toHaveBeenCalled()
    expect(dataWrites()).toEqual([])
    expect(fs.statSync(file).ino).toBe(before.ino)
    expect(fs.statSync(file).mtimeMs).toBe(before.mtimeMs)
  })

  it.each([
    ['is gone', () => fs.rmSync(cached)],
    ['holds other bytes', () => fs.writeFileSync(cached, 'not the bundle')],
  ])('the cache file %s: the data is written, as before', async (_what, breakIt) => {
    breakIt()
    await placeBundle(file, DATA, SHA, cached)
    expect(fs.readFileSync(file).equals(DATA)).toBe(true)
    expect(fs.statSync(file).mode & 0o777).toBe(0o600)
    expect(fs.readdirSync(path.dirname(file))).toEqual([`${SHA}.mjs`])
  })

  it('with no cache file named, and over a file that is not the bundle: the data is written', async () => {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, 'an older file under this name')
    await placeBundle(file, DATA, SHA)
    expect(fs.readFileSync(file).equals(DATA)).toBe(true)
  })
})
