/**
 * The upkeep of what a person sent (src/core/kept-sent-files.ts): the bytes are in the kept dir,
 * the path a message names is a link to it, a reboot (the link and the scratch dir gone) loses
 * nothing, nothing is ever removed, and the same code keeps the pictures and the pastes. The repair
 * on a miss is in kept-sent-files-repair.test.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {
  checkSentLinksOnce, keepSentFolder, keepSentFolders, keptSentFilesUpkeepOnce, LINK_CHECK_EVERY_MS, resetSentFilesStateForTest, SENT_KINDS,
  startKeptSentFilesUpkeep, stopKeptSentFilesUpkeep,
} from '../../src/core/kept-sent-files.js'
import { log } from '../../src/logging/index.js'

const DAY = 24 * 60 * 60 * 1000
const P1 = '1797284033839-8bc79881ce34.jpg'
const P2 = '1797284033840-aaaaaaaaaaaa.png'

describe.each(SENT_KINDS)('the %s store', (kind) => {
  let root: string
  let scratch: string
  let kept: string
  const places = () => ({ scratch, kept })
  /** Every kind's places: the kind under test in the temp root, the others as one dir, so no real dir is touched. */
  const allPlaces = () => Object.fromEntries(SENT_KINDS.map((k) => {
    const own = path.join(root, 'other', k)
    return [k, k === kind ? places() : { scratch: own, kept: own }]
  }))
  const write = async (file: string, text: string, ageMs = 0) => {
    await fsp.mkdir(path.dirname(file), { recursive: true })
    await fsp.writeFile(file, text)
    if (ageMs) { const t = new Date(Date.now() - ageMs); await fsp.utimes(file, t, t) }
  }
  const text = (file: string) => fsp.readFile(file, 'utf8')
  const exists = (file: string) => fsp.lstat(file).then(() => true, () => false)

  beforeEach(async () => {
    root = await fsp.mkdtemp(path.join(os.tmpdir(), 'kept-sent-'))
    scratch = path.join(root, 'log-dir', kind)
    kept = path.join(root, 'state', 'open-walnut', kind)
    resetSentFilesStateForTest()
  })
  afterEach(async () => {
    stopKeptSentFilesUpkeep()
    await fsp.rm(root, { recursive: true, force: true })
  })

  it('moves what the scratch dir holds into the kept dir, caches included, and leaves the scratch path a link', async () => {
    await write(path.join(scratch, P1), 'one')
    await write(path.join(scratch, 'remote', 'sid1', 'abc-chart.png'), 'mirror')
    await write(path.join(scratch, 'mobile', '1-aa.png'), 'staged')

    expect(await keepSentFolder(kind, places())).toBe(scratch)

    expect((await fsp.lstat(scratch)).isSymbolicLink()).toBe(true)
    expect(await fsp.realpath(scratch)).toBe(await fsp.realpath(kept))
    expect(await text(path.join(kept, P1))).toBe('one')
    expect(await text(path.join(kept, 'remote', 'sid1', 'abc-chart.png'))).toBe('mirror')
    // every old absolute path still resolves
    expect(await text(path.join(scratch, P1))).toBe('one')
    expect(await text(path.join(scratch, 'mobile', '1-aa.png'))).toBe('staged')
    expect((await fsp.stat(kept)).mode & 0o077).toBe(0)
    // a second start changes nothing
    await keepSentFolder(kind, places())
    expect((await fsp.readdir(kept)).sort()).toEqual([P1, 'mobile', 'remote'])
  })

  it('a reboot (the scratch dir and its link gone) loses nothing, and the next start makes the link again', async () => {
    await write(path.join(scratch, P1), 'one')
    await keepSentFolder(kind, places())
    await fsp.rm(path.join(root, 'log-dir'), { recursive: true })
    await fsp.mkdir(path.join(root, 'log-dir'))
    expect(await exists(path.join(scratch, P1))).toBe(false)

    await keepSentFolder(kind, places())

    expect(await text(path.join(scratch, P1))).toBe('one')
    expect(await fsp.readlink(scratch)).toBe(kept)
  })

  it('merges a real dir the previous layout made again, and keeps every kept file as it was', async () => {
    await write(path.join(scratch, P1), 'one')
    await keepSentFolder(kind, places())
    // The previous release after a reboot: a real dir at the old place, a new file in it.
    await fsp.rm(scratch)
    await write(path.join(scratch, P2), 'two')
    await write(path.join(scratch, 'remote', 'sid2', 'h-x.png'), 'mirror2')

    await keepSentFolder(kind, places())

    expect(await fsp.readlink(scratch)).toBe(kept)
    expect(await text(path.join(kept, P1))).toBe('one')
    expect(await text(path.join(kept, P2))).toBe('two')
    expect(await text(path.join(scratch, 'remote', 'sid2', 'h-x.png'))).toBe('mirror2')
  })

  it('a kept dir that cannot be made keeps the scratch dir working: nothing thrown, nothing lost', async () => {
    await write(path.join(root, 'state'), 'a file where the kept dir would go')
    await write(path.join(scratch, P1), 'one')

    expect(await keepSentFolder(kind, places())).toBe(scratch)

    expect((await fsp.lstat(scratch)).isDirectory()).toBe(true)
    expect(await text(path.join(scratch, P1))).toBe('one')
    await write(path.join(scratch, P2), 'written meanwhile')
    expect(await text(path.join(scratch, P2))).toBe('written meanwhile')
  })

  it('a link that cannot be placed leaves the scratch dir real and working, with every file safe in the kept dir', async () => {
    await write(path.join(scratch, P1), 'one')
    // A leftover that is not a file or a folder keeps the scratch dir from being replaced by the link.
    await fsp.symlink('/nonexistent-target', path.join(scratch, 'stray-link'))

    expect(await keepSentFolder(kind, places())).toBe(scratch)

    expect((await fsp.lstat(scratch)).isDirectory()).toBe(true)
    expect(await text(path.join(kept, P1))).toBe('one')
    await write(path.join(scratch, P2), 'written meanwhile')
    // a later start with the leftover gone finishes it
    await fsp.rm(path.join(scratch, 'stray-link'))
    await keepSentFolder(kind, places())
    expect(await fsp.readlink(scratch)).toBe(kept)
    expect(await text(path.join(scratch, P1))).toBe('one')
    expect(await text(path.join(kept, P2))).toBe('written meanwhile')
  })

  it('makes the kept dir again under a link whose target is gone', async () => {
    await fsp.mkdir(path.dirname(scratch), { recursive: true })
    await fsp.symlink(kept, scratch)
    await keepSentFolder(kind, places())
    expect((await fsp.stat(kept)).isDirectory()).toBe(true)
    await write(path.join(scratch, P1), 'one')
    expect(await text(path.join(kept, P1))).toBe('one')
  })

  it('a link to a kept dir that is gone and cannot be made again gives way to a real scratch dir', async () => {
    await write(path.join(root, 'state'), 'a file where the kept dir would go')
    await fsp.mkdir(path.dirname(scratch), { recursive: true })
    await fsp.symlink(kept, scratch)
    expect(await keepSentFolder(kind, places())).toBe(scratch)
    expect((await fsp.lstat(scratch)).isDirectory()).toBe(true)
  })

  it('one dir for both places (an isolated server) is only made', async () => {
    await keepSentFolder(kind, { scratch, kept: scratch })
    expect((await fsp.lstat(scratch)).isDirectory()).toBe(true)
  })

  it('removes nothing, however old: not a picture, not a mirror, not a staged file, not a drawing', async () => {
    const old = [P1, 'remote/sid/h-old.png', 'mobile/1-old.png', 'drawings/abc-1.svg']
    for (const rel of old) await write(path.join(scratch, rel), rel, 400 * DAY)
    await keepSentFolder(kind, places())
    await keptSentFilesUpkeepOnce({ places: allPlaces(), exclude: async () => true })
    await keepSentFolder(kind, places())
    for (const rel of old) expect(await text(path.join(kept, rel)), rel).toBe(rel)
  })

  it('a second server whose home differs, on the same log dir, never strands the first server\'s files', async () => {
    const keptB = path.join(root, 'home-b', '.local', 'state', 'open-walnut', kind)
    await write(path.join(scratch, P1), 'first server')
    await keepSentFolder(kind, places()) // server A: the scratch path is a link to its kept dir
    await write(path.join(scratch, P2), 'written by A')

    expect(await keepSentFolder(kind, { scratch, kept: keptB })).toBe(scratch) // server B starts

    expect(await fsp.readlink(scratch)).toBe(kept)
    expect(await text(path.join(scratch, P1))).toBe('first server')
    expect(await text(path.join(scratch, P2))).toBe('written by A')
    // B writes through the path a message names: it lands where A's files are, in the store both read
    await write(path.join(scratch, 'from-b.txt'), 'written by B')
    expect(await text(path.join(kept, 'from-b.txt'))).toBe('written by B')
  })

  it('a link of an older start to a kept dir that is gone is replaced by the new server\'s own', async () => {
    const keptB = path.join(root, 'home-b', '.local', 'state', 'open-walnut', kind)
    await fsp.mkdir(path.dirname(scratch), { recursive: true })
    await fsp.symlink(path.join(root, 'home-gone', kind), scratch)
    await keepSentFolder(kind, { scratch, kept: keptB })
    expect(await fsp.readlink(scratch)).toBe(keptB)
  })

  it('makes the folders a writer needs (remote/ for the picture dir) once the link is healthy, under a link whose target was gone', async () => {
    await fsp.mkdir(path.dirname(scratch), { recursive: true })
    await fsp.symlink(kept, scratch) // a link to nothing: mkdir <link>/remote would fail with ENOENT
    await keepSentFolder(kind, places())
    expect(await fsp.readlink(scratch)).toBe(kept)
    expect((await fsp.stat(path.join(scratch, 'remote')).then((s) => s.isDirectory(), () => false))).toBe(kind === 'images')
  })

  it('the upkeep removes the partial copies of a crashed move older than a day and nothing else', async () => {
    const old = new Date(Date.now() - 2 * DAY)
    await write(path.join(kept, P1), 'a picture')
    await write(path.join(kept, '.x.png.part-77'), 'half a copy')
    await fsp.utimes(path.join(kept, '.x.png.part-77'), old, old)
    await write(path.join(kept, '.mine.png.part-77.keep'), 'a person\'s file with a similar name')
    await fsp.utimes(path.join(kept, '.mine.png.part-77.keep'), old, old)
    await fsp.mkdir(path.dirname(scratch), { recursive: true })

    await keptSentFilesUpkeepOnce({ places: allPlaces(), exclude: async () => true })

    expect(await exists(path.join(kept, '.x.png.part-77'))).toBe(false)
    expect(await text(path.join(kept, '.mine.png.part-77.keep'))).toBe('a person\'s file with a similar name')
    expect(await text(path.join(kept, P1))).toBe('a picture')
  })

  it('the upkeep keeps the folders again and keeps only the cache folders out of Time Machine', async () => {
    await write(path.join(kept, P1), 'one')
    await fsp.mkdir(path.dirname(scratch), { recursive: true })
    for (const sub of ['remote', 'mobile', 'drawings', 'not-a-cache']) await fsp.mkdir(path.join(kept, sub), { recursive: true })
    const excluded: string[] = []

    await keptSentFilesUpkeepOnce({ places: allPlaces(), exclude: async (dir) => { excluded.push(path.basename(dir)); return true } })

    expect(await fsp.readlink(scratch)).toBe(kept)
    expect(excluded.sort()).toEqual(kind === 'images' ? ['drawings', 'mobile', 'remote'] : [])
  })
})

describe('the start and the timer', () => {
  beforeEach(() => resetSentFilesStateForTest())
  afterEach(() => stopKeptSentFilesUpkeep())

  it('starting the upkeep does not run the move again: only the cache exclusion is its first round', async () => {
    const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'kept-sent-start-'))
    try {
      const places = Object.fromEntries(SENT_KINDS.map((k) => [k, { scratch: path.join(root, 'log', k), kept: path.join(root, 'state', k) }]))
      await fsp.mkdir(path.join(root, 'state', 'images', 'remote'), { recursive: true })
      const keep = vi.fn(async () => '')
      const excluded: string[] = []
      const exclude = async (dir: string) => { excluded.push(dir); return true }
      startKeptSentFilesUpkeep({ keep, exclude, places })
      startKeptSentFilesUpkeep({ keep, exclude, places }) // idempotent
      await vi.waitFor(() => expect(excluded).toEqual([path.join(root, 'state', 'images', 'remote')]))
      expect(keep).not.toHaveBeenCalled()
    } finally {
      await fsp.rm(root, { recursive: true, force: true })
    }
  })

  it('the start waits for the move, for each folder, and for no longer than its deadline', async () => {
    let release!: () => void
    const held = new Promise<void>((r) => { release = r })
    let imagesFinished!: () => void
    const imagesDone = new Promise<void>((r) => { imagesFinished = r })
    const finished: string[] = []
    const keep = async (kind: string) => {
      if (kind === 'images') await held // a slow disk
      finished.push(kind)
      if (kind === 'images') imagesFinished()
      return ''
    }
    const warn = vi.spyOn(log.web, 'warn')
    const late = await keepSentFolders({ keep, deadlineMs: 25 })
    expect(late).toEqual(['images'])
    const said = warn.mock.calls.filter(([m]) => String(m).includes('did not wait'))
    expect(said).toHaveLength(1) // one warning, naming the late folder
    expect(said[0]![1]).toEqual({ folders: ['images'] })
    warn.mockRestore()
    expect(finished).toEqual(['pastes'])
    // the late move goes on in the background and finishes once its disk answers
    release()
    await imagesDone
    expect(finished).toEqual(['pastes', 'images'])
  })

  it('a move that finishes in time is not late, and one that throws is not a wait either', async () => {
    expect(await keepSentFolders({ keep: async () => '', deadlineMs: 5_000 })).toEqual([])
    expect(await keepSentFolders({ keep: async () => { throw new Error('disk') }, deadlineMs: 5_000 })).toEqual([])
  })

  it('the link check repairs a link that is gone and leaves a live one alone (one lstat and stat each)', async () => {
    const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'kept-sent-check-'))
    try {
      const places = Object.fromEntries(SENT_KINDS.map((k) => [k, { scratch: path.join(root, 'log', k), kept: path.join(root, 'state', k) }]))
      await fsp.mkdir(path.join(root, 'log'), { recursive: true })
      const keep = vi.fn(async (kind: string, p?: { scratch: string; kept: string }) => keepSentFolder(kind as 'images', p))

      await checkSentLinksOnce({ places, keep })
      expect(keep).toHaveBeenCalledTimes(SENT_KINDS.length) // both links were missing
      for (const k of SENT_KINDS) expect(await fsp.readlink(path.join(root, 'log', k))).toBe(path.join(root, 'state', k))

      keep.mockClear()
      await checkSentLinksOnce({ places, keep })
      expect(keep).not.toHaveBeenCalled() // live: nothing to do
    } finally {
      await fsp.rm(root, { recursive: true, force: true })
    }
  })

  it('the upkeep starts a 6 h round and a 5 min link check on its timer, and re-arms each after it runs', async () => {
    const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'kept-sent-timer-'))
    try {
      // One dir for both places of each kind: a round only makes it, whatever the process's own places are.
      const places = Object.fromEntries(SENT_KINDS.map((k) => [k, { scratch: path.join(root, k), kept: path.join(root, k) }]))
      const armed: Array<{ fn: () => void; ms: number; cancelled: boolean; fired: boolean }> = []
      const timer = (fn: () => void, ms: number) => { const t = { fn, ms, cancelled: false, fired: false }; armed.push(t); return () => { t.cancelled = true } }
      startKeptSentFilesUpkeep({ exclude: async () => true, timer, places })

      expect(armed.map((t) => t.ms).sort((a, b) => a - b)).toEqual([LINK_CHECK_EVERY_MS, 6 * 60 * 60 * 1000])
      expect(LINK_CHECK_EVERY_MS).toBe(5 * 60 * 1000)
      // The check's timer fires (no real waiting): it looks at the folders, then arms itself again.
      const check = armed.find((t) => t.ms === LINK_CHECK_EVERY_MS)!
      check.fired = true
      check.fn()
      await vi.waitFor(() => expect(armed.filter((t) => t.ms === LINK_CHECK_EVERY_MS)).toHaveLength(2))
      stopKeptSentFilesUpkeep()
      expect(armed.filter((t) => !t.cancelled && !t.fired)).toEqual([]) // stopping cancels every timer still armed
    } finally {
      await fsp.rm(root, { recursive: true, force: true })
    }
  })
})
