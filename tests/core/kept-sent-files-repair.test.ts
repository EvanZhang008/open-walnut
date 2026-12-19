/**
 * The repair of a link the system's temp cleanup took (src/core/kept-sent-files.ts): a link that is
 * gone or points at nothing is made again on use, concurrent misses share one repair, the pause
 * starts only when a repair was really attempted, a writer retries once, and a route never waits
 * longer than its deadline.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {
  keepSentFolder, repairSentFolder, repairSentFolderWithin, resetSentFilesStateForTest, withRepairedFolder,
  REPAIR_PAUSE_MS, type SentPlaces,
} from '../../src/core/kept-sent-files.js'

const P1 = '1797284033839-8bc79881ce34.jpg'

describe('the repair of the link', () => {
  let root: string
  let at: SentPlaces
  const exists = (file: string) => fsp.lstat(file).then(() => true, () => false)
  const isLink = (file: string) => fsp.lstat(file).then((s) => s.isSymbolicLink(), () => false)
  /** A keep that counts its calls, and does the real move. */
  const counting = () => {
    const keep = vi.fn((kind: 'images' | 'pastes', places?: SentPlaces) => keepSentFolder(kind, places))
    return keep
  }

  beforeEach(async () => {
    root = await fsp.mkdtemp(path.join(os.tmpdir(), 'kept-repair-'))
    at = { scratch: path.join(root, 'log-dir', 'images'), kept: path.join(root, 'state', 'open-walnut', 'images') }
    await fsp.mkdir(path.dirname(at.scratch), { recursive: true })
    await fsp.mkdir(at.kept, { recursive: true })
    await fsp.writeFile(path.join(at.kept, P1), 'one')
    resetSentFilesStateForTest()
  })
  afterEach(async () => { await fsp.rm(root, { recursive: true, force: true }) })

  it('makes the link again when it is gone, and the file is there to read', async () => {
    await repairSentFolder('images', { at })
    expect(await fsp.readFile(path.join(at.scratch, P1), 'utf8')).toBe('one')
  })

  it('a link whose target does not exist counts as missing: the target is made again and the link lives', async () => {
    await fsp.symlink(at.kept, at.scratch)
    await fsp.rm(at.kept, { recursive: true })
    expect((await fsp.stat(at.scratch).catch(() => null))).toBeNull() // dangling

    await repairSentFolder('images', { at })

    expect((await fsp.stat(at.scratch)).isDirectory()).toBe(true)
    expect(await fsp.readlink(at.scratch)).toBe(at.kept)
  })

  it('a link that is there and works is left alone, and spends no pause: a break right after is repaired at once', async () => {
    await keepSentFolder('images', at)
    const keep = counting()
    await repairSentFolder('images', { at, keep })
    expect(keep).not.toHaveBeenCalled()

    await fsp.rm(at.scratch) // the temp cleanup takes it
    await repairSentFolder('images', { at, keep })
    expect(keep).toHaveBeenCalledTimes(1)
    expect(await isLink(at.scratch)).toBe(true)
  })

  it('the pause starts when a repair was attempted: a second miss within it does not try again, unless a writer forces it', async () => {
    const keep = vi.fn(async () => at.scratch) // an attempt that fixes nothing
    await repairSentFolder('images', { at, keep })
    await repairSentFolder('images', { at, keep })
    expect(keep).toHaveBeenCalledTimes(1)
    await repairSentFolder('images', { at, keep, force: true })
    expect(keep).toHaveBeenCalledTimes(2)
  })

  it('attempts that leave the folder as it was come further and further apart, and a repair that works brings the short pause back', async () => {
    let t = 1_000_000
    const now = () => t
    const keep = vi.fn(async () => at.scratch) // an attempt that fixes nothing: the scratch path stays missing
    const tryAt = async (ms: number) => { t += ms; await repairSentFolder('images', { at, keep, now }) }
    await tryAt(0)
    expect(keep).toHaveBeenCalledTimes(1)
    // The first attempt failed: the next one waits four pauses, not one.
    await tryAt(REPAIR_PAUSE_MS + 1)
    expect(keep).toHaveBeenCalledTimes(1)
    await tryAt(3 * REPAIR_PAUSE_MS)
    expect(keep).toHaveBeenCalledTimes(2)
    // And sixteen after the second.
    await tryAt(4 * REPAIR_PAUSE_MS + 1)
    expect(keep).toHaveBeenCalledTimes(2)
    await tryAt(12 * REPAIR_PAUSE_MS)
    expect(keep).toHaveBeenCalledTimes(3)
    // A repair that works: the link lives, and a break after it is repaired after the short pause again.
    const real = counting()
    t += 100 * 60 * 60 * 1000
    await repairSentFolder('images', { at, keep: real, now })
    expect(await isLink(at.scratch)).toBe(true)
    await fsp.unlink(at.scratch)
    t += REPAIR_PAUSE_MS + 1
    await repairSentFolder('images', { at, keep: real, now })
    expect(real).toHaveBeenCalledTimes(2)
    expect(await isLink(at.scratch)).toBe(true)
  })

  it('ten pictures missing at once share one repair, and each looks again after it', async () => {
    let release!: () => void
    const held = new Promise<void>((r) => { release = r })
    const keep = vi.fn(async (kind: 'images' | 'pastes', places?: SentPlaces) => { await held; return keepSentFolder(kind, places) })
    const found: boolean[] = []
    const askers = Array.from({ length: 10 }, async () => {
      const there = () => fsp.access(path.join(at.scratch, P1)).then(() => true, () => false)
      if (!(await there())) await repairSentFolder('images', { at, keep })
      found.push(await there())
    })
    await vi.waitFor(() => expect(keep).toHaveBeenCalledTimes(1)) // the first one started it, and it is held
    release()
    await Promise.all(askers)
    expect(keep).toHaveBeenCalledTimes(1)
    expect(found).toEqual(Array(10).fill(true))
  })

  it('a forced repair never joins a run that may have returned on the pause: it gets an attempt of its own, after that run', async () => {
    let release!: () => void
    const held = new Promise<void>((r) => { release = r })
    let entered!: () => void
    const inside = new Promise<void>((r) => { entered = r })
    const keep = vi.fn(async () => {
      if (keep.mock.calls.length === 1) { entered(); await held }
      return at.scratch // an attempt that fixes nothing, so a forced one has something to do
    })
    const first = repairSentFolder('images', { at, keep })
    await inside // the first run is in its attempt
    const sharing = repairSentFolder('images', { at, keep }) // an unforced caller shares it
    const forced = repairSentFolder('images', { at, keep, force: true })
    expect(keep).toHaveBeenCalledTimes(1)
    release()
    await Promise.all([first, sharing, forced])
    expect(keep).toHaveBeenCalledTimes(2) // the forced one was not skipped by the pause
  })

  it('a route waits for the repair for its deadline and no longer; the repair goes on and is done once its work is', async () => {
    let release!: () => void
    const held = new Promise<void>((r) => { release = r })
    let finished!: () => void
    const done = new Promise<void>((r) => { finished = r })
    const keep = async (kind: 'images' | 'pastes', places?: SentPlaces) => { await held; const r = await keepSentFolder(kind, places); finished(); return r }

    await repairSentFolderWithin('images', { at, keep, deadlineMs: 25 })

    expect(await exists(at.scratch)).toBe(false) // answered without the repair
    release()
    await done
    expect(await fsp.readFile(path.join(at.scratch, P1), 'utf8')).toBe('one')
  })

  it('a route\'s repair that is quick answers at once, with the link made', async () => {
    await repairSentFolderWithin('images', { at, deadlineMs: 60_000 })
    expect(await isLink(at.scratch)).toBe(true)
  })

  it('one dir for both places has nothing to repair', async () => {
    const keep = counting()
    await repairSentFolder('images', { at: { scratch: at.kept, kept: at.kept }, keep })
    expect(keep).not.toHaveBeenCalled()
  })
})

describe('a writer of what a person sent', () => {
  let root: string
  let at: SentPlaces
  const isLink = (file: string) => fsp.lstat(file).then((s) => s.isSymbolicLink(), () => false)
  /** What saveImageToDisk and the paste route do: mkdir -p, then write. */
  const save = (name: string) => async () => {
    await fsp.mkdir(at.scratch, { recursive: true })
    await fsp.writeFile(path.join(at.scratch, name), 'bytes')
  }

  beforeEach(async () => {
    root = await fsp.mkdtemp(path.join(os.tmpdir(), 'kept-writer-'))
    at = { scratch: path.join(root, 'log-dir', 'images'), kept: path.join(root, 'state', 'open-walnut', 'images') }
    await fsp.mkdir(path.dirname(at.scratch), { recursive: true })
    resetSentFilesStateForTest()
  })
  afterEach(async () => { await fsp.rm(root, { recursive: true, force: true }) })

  it('saves into a link whose target is gone: the save succeeds and the link is healthy', async () => {
    await keepSentFolder('images', at)
    await fsp.rm(at.kept, { recursive: true }) // the kept dir is gone, the link dangles
    expect(await fsp.stat(at.scratch).catch(() => null)).toBeNull()

    await withRepairedFolder('images', save('a.png'), { at })

    expect(await fsp.readFile(path.join(at.kept, 'a.png'), 'utf8')).toBe('bytes')
    expect((await fsp.stat(at.scratch)).isDirectory()).toBe(true)
    expect(await isLink(at.scratch)).toBe(true)
  })

  it('saves when the link is gone: through a new link, never into a real scratch dir mkdir -p would make', async () => {
    await keepSentFolder('images', at)
    await fsp.rm(at.scratch) // the temp cleanup took the link

    await withRepairedFolder('images', save('a.png'), { at })

    expect(await isLink(at.scratch)).toBe(true)
    expect(await fsp.readFile(path.join(at.kept, 'a.png'), 'utf8')).toBe('bytes')
  })

  it('retries once after a repair when the write fails with EEXIST or ENOENT, and not for another error', async () => {
    await keepSentFolder('images', at)
    for (const code of ['EEXIST', 'ENOENT']) {
      let calls = 0
      const op = vi.fn(async () => { if (++calls === 1) throw Object.assign(new Error(code), { code }); return 'saved' })
      expect(await withRepairedFolder('images', op, { at }), code).toBe('saved')
      expect(op).toHaveBeenCalledTimes(2)
    }
    const full = vi.fn(async () => { throw Object.assign(new Error('no space'), { code: 'ENOSPC' }) })
    await expect(withRepairedFolder('images', full, { at })).rejects.toThrow('no space')
    expect(full).toHaveBeenCalledTimes(1)
    const twice = vi.fn(async () => { throw Object.assign(new Error('gone'), { code: 'ENOENT' }) })
    await expect(withRepairedFolder('images', twice, { at })).rejects.toThrow('gone')
    expect(twice).toHaveBeenCalledTimes(2) // once more, never again
  })

  it('a writer whose repair is slow is not held past the deadline: it tries its write as it is', async () => {
    const held = new Promise<string>(() => {}) // never answers
    const keep = () => held
    await fsp.mkdir(at.scratch, { recursive: true }) // a real scratch dir: the write works without the repair
    await withRepairedFolder('images', save('a.png'), { at, keep, deadlineMs: 25 })
    expect(await fsp.readFile(path.join(at.scratch, 'a.png'), 'utf8')).toBe('bytes')
  })
})
