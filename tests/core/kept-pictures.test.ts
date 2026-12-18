/**
 * The picture store's upkeep (src/core/kept-pictures.ts): the bytes of a picture a person sent are
 * in the kept dir, the path a message names is a link to it, a reboot (the link and the temp dir
 * gone) loses nothing, a name both places have keeps the kept file, and the cache folders are aged
 * without ever reaching a file directly in the dir.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {
  IMAGE_CACHE_MAX_AGE_MS, keepPictureStore, keptPicturesUpkeepOnce, pictureStoreRelinked, pruneImageCaches,
  resetRelinkThrottleForTest,
} from '../../src/core/kept-pictures.js'

const DAY = 24 * 60 * 60 * 1000
const P1 = '1797284033839-8bc79881ce34.jpg'
const P2 = '1797284033840-aaaaaaaaaaaa.png'

describe('the picture store', () => {
  let root: string
  let images: string
  let kept: string
  const places = () => ({ images, kept })
  const write = async (file: string, text: string, ageMs = 0) => {
    await fsp.mkdir(path.dirname(file), { recursive: true })
    await fsp.writeFile(file, text)
    if (ageMs) { const t = new Date(Date.now() - ageMs); await fsp.utimes(file, t, t) }
  }
  const text = (file: string) => fsp.readFile(file, 'utf8')
  const exists = (file: string) => fsp.lstat(file).then(() => true, () => false)

  beforeEach(async () => {
    root = await fsp.mkdtemp(path.join(os.tmpdir(), 'kept-pictures-'))
    images = path.join(root, 'scratch', 'images')
    kept = path.join(root, 'state', 'open-walnut', 'images')
    resetRelinkThrottleForTest()
  })
  afterEach(async () => { await fsp.rm(root, { recursive: true, force: true }) })

  it('moves what the temp dir holds into the kept dir, caches included, and leaves the temp path a link', async () => {
    await write(path.join(images, P1), 'one')
    await write(path.join(images, 'remote', 'sid1', 'abc-chart.png'), 'mirror')
    await write(path.join(images, 'mobile', '1-aa.png'), 'staged')

    expect(await keepPictureStore(places())).toBe(images)

    expect((await fsp.lstat(images)).isSymbolicLink()).toBe(true)
    expect(await fsp.realpath(images)).toBe(await fsp.realpath(kept))
    expect(await text(path.join(kept, P1))).toBe('one')
    expect(await text(path.join(kept, 'remote', 'sid1', 'abc-chart.png'))).toBe('mirror')
    // every old absolute path still resolves
    expect(await text(path.join(images, P1))).toBe('one')
    expect(await text(path.join(images, 'mobile', '1-aa.png'))).toBe('staged')
    expect((await fsp.stat(kept)).mode & 0o077).toBe(0)
    // a second start changes nothing
    await keepPictureStore(places())
    expect((await fsp.readdir(kept)).sort()).toEqual([P1, 'mobile', 'remote'])
  })

  it('a reboot (the temp dir and its link gone) loses nothing, and the next start makes the link again', async () => {
    await write(path.join(images, P1), 'one')
    await keepPictureStore(places())
    await fsp.rm(path.join(root, 'scratch'), { recursive: true })
    await fsp.mkdir(path.join(root, 'scratch'))
    expect(await exists(path.join(images, P1))).toBe(false)

    await keepPictureStore(places())

    expect(await text(path.join(images, P1))).toBe('one')
    expect(await fsp.readlink(images)).toBe(kept)
  })

  it('merges a real dir the previous layout made again, and keeps every kept file as it was', async () => {
    await write(path.join(images, P1), 'one')
    await keepPictureStore(places())
    // The previous release after a reboot: a real dir at the old place, a new picture in it.
    await fsp.rm(images)
    await write(path.join(images, P2), 'two')
    await write(path.join(images, 'remote', 'sid2', 'h-x.png'), 'mirror2')

    await keepPictureStore(places())

    expect(await fsp.readlink(images)).toBe(kept)
    expect(await text(path.join(kept, P1))).toBe('one')
    expect(await text(path.join(kept, P2))).toBe('two')
    expect(await text(path.join(images, 'remote', 'sid2', 'h-x.png'))).toBe('mirror2')
  })

  it('a name both places have keeps the kept file; the temp one stays beside it under a name that says so, whatever its size', async () => {
    await write(path.join(kept, P1), 'KEPT-BYTES')
    await write(path.join(images, P1), 'temp-bytes') // the same size, other bytes
    await write(path.join(kept, P2), 'same')
    await write(path.join(images, P2), 'same') // the same file twice: no copy is needed

    await keepPictureStore(places())

    expect(await text(path.join(kept, P1))).toBe('KEPT-BYTES')
    const beside = (await fsp.readdir(kept)).filter((n) => n.startsWith('1797284033839-8bc79881ce34.from-tmp-'))
    expect(beside).toHaveLength(1)
    expect(await text(path.join(kept, beside[0]!))).toBe('temp-bytes')
    expect((await fsp.readdir(kept)).filter((n) => n.includes('1797284033840'))).toEqual([P2])
    expect(await fsp.readlink(images)).toBe(kept)
  })

  it('a kept dir that cannot be made keeps the temp dir working: nothing thrown, nothing lost', async () => {
    await write(path.join(root, 'state'), 'a file where the kept dir would go')
    await write(path.join(images, P1), 'one')

    expect(await keepPictureStore(places())).toBe(images)

    expect((await fsp.lstat(images)).isDirectory()).toBe(true)
    expect(await text(path.join(images, P1))).toBe('one')
    await write(path.join(images, P2), 'written meanwhile')
    expect(await text(path.join(images, P2))).toBe('written meanwhile')
  })

  it('a link that cannot be placed leaves the temp dir real and working, with every picture safe in the kept dir', async () => {
    await write(path.join(images, P1), 'one')
    // A leftover that is not a file or a folder keeps the temp dir from being replaced by the link.
    await fsp.symlink('/nonexistent-target', path.join(images, 'stray-link'))

    expect(await keepPictureStore(places())).toBe(images)

    expect((await fsp.lstat(images)).isDirectory()).toBe(true)
    expect(await text(path.join(kept, P1))).toBe('one')
    await write(path.join(images, P2), 'written meanwhile')
    expect(await text(path.join(images, P2))).toBe('written meanwhile')
    // a later start with the leftover gone finishes it
    await fsp.rm(path.join(images, 'stray-link'))
    await keepPictureStore(places())
    expect(await fsp.readlink(images)).toBe(kept)
    expect(await text(path.join(images, P1))).toBe('one')
  })

  it('makes the kept dir again under a link whose target is gone', async () => {
    await fsp.mkdir(path.dirname(images), { recursive: true })
    await fsp.symlink(kept, images)
    await keepPictureStore(places())
    expect((await fsp.stat(kept)).isDirectory()).toBe(true)
    await write(path.join(images, P1), 'one')
    expect(await text(path.join(kept, P1))).toBe('one')
  })

  it('a link to a kept dir that is gone and cannot be made again gives way to a real temp dir', async () => {
    await write(path.join(root, 'state'), 'a file where the kept dir would go')
    await fsp.mkdir(path.dirname(images), { recursive: true })
    await fsp.symlink(kept, images)
    expect(await keepPictureStore(places())).toBe(images)
    expect((await fsp.lstat(images)).isDirectory()).toBe(true)
    await write(path.join(images, P1), 'one')
    expect(await text(path.join(images, P1))).toBe('one')
  })

  it('one dir for both places (an isolated server) is only made', async () => {
    await keepPictureStore({ images, kept: images })
    expect((await fsp.lstat(images)).isDirectory()).toBe(true)
  })
})

describe('pictureStoreRelinked', () => {
  let root: string
  let images: string
  let kept: string
  beforeEach(async () => {
    root = await fsp.mkdtemp(path.join(os.tmpdir(), 'kept-relink-'))
    images = path.join(root, 'scratch', 'images')
    kept = path.join(root, 'state', 'images')
    resetRelinkThrottleForTest()
  })
  afterEach(async () => { await fsp.rm(root, { recursive: true, force: true }) })

  it('makes the link again when the temp cleanup took it, once in a while, and not when it is there', async () => {
    await fsp.mkdir(kept, { recursive: true })
    await fsp.writeFile(path.join(kept, P1), 'one')
    await fsp.mkdir(path.dirname(images), { recursive: true })
    expect(await pictureStoreRelinked({ images, kept })).toBe(true)
    expect(await fsp.readFile(path.join(images, P1), 'utf8')).toBe('one')
    // there now: nothing to do
    resetRelinkThrottleForTest()
    expect(await pictureStoreRelinked({ images, kept })).toBe(false)
  })

  it('does not try again within its pause, and never for one dir', async () => {
    await fsp.mkdir(kept, { recursive: true })
    await fsp.mkdir(path.dirname(images), { recursive: true })
    expect(await pictureStoreRelinked({ images, kept })).toBe(true)
    await fsp.rm(images)
    expect(await pictureStoreRelinked({ images, kept })).toBe(false)
    expect(await pictureStoreRelinked({ images, kept: images })).toBe(false)
  })
})

describe('pruneImageCaches', () => {
  let images: string
  beforeEach(async () => { images = await fsp.mkdtemp(path.join(os.tmpdir(), 'kept-prune-')) })
  afterEach(async () => { await fsp.rm(images, { recursive: true, force: true }) })
  const put = async (rel: string, ageMs: number) => {
    const file = path.join(images, rel)
    await fsp.mkdir(path.dirname(file), { recursive: true })
    await fsp.writeFile(file, rel)
    const t = new Date(Date.now() - ageMs)
    await fsp.utimes(file, t, t)
    return file
  }
  const exists = (file: string) => fsp.lstat(file).then(() => true, () => false)
  const OLD = IMAGE_CACHE_MAX_AGE_MS + DAY

  it('ages the mirror and staging folders by file time, and removes the folders it empties', async () => {
    const oldMirror = await put('remote/sid1/h-old.png', OLD)
    const sidecar = await put('remote/sid1/h-old.png.src.json', OLD)
    const youngMirror = await put('remote/sid2/h-young.png', DAY)
    const oldStaged = await put('mobile/1-old.png', OLD)
    const emptied = path.join(images, 'remote', 'sid1')
    const t = new Date(Date.now() - OLD)
    await fsp.utimes(emptied, t, t)

    expect(await pruneImageCaches(images)).toBe(3)

    expect(await exists(oldMirror)).toBe(false)
    expect(await exists(sidecar)).toBe(false)
    expect(await exists(oldStaged)).toBe(false)
    expect(await exists(youngMirror)).toBe(true)
    // the folder of the old mirror was old and is empty now: it goes too, the cache folder itself stays
    expect(await exists(emptied)).toBe(false)
    expect(await exists(path.join(images, 'remote'))).toBe(true)
  })

  it('never reaches a picture directly in the dir, however old, nor the drawings folder, nor a link\'s target', async () => {
    const mine = await put(P1, 400 * DAY)
    const sentLater = await put(P2, OLD)
    const drawing = await put('drawings/abc-1.svg', 400 * DAY)
    const outside = path.join(await fsp.mkdtemp(path.join(os.tmpdir(), 'kept-outside-')), 'old.png')
    await fsp.writeFile(outside, 'not ours')
    const t = new Date(Date.now() - 400 * DAY)
    await fsp.utimes(outside, t, t)
    await fsp.mkdir(path.join(images, 'remote'), { recursive: true })
    await fsp.symlink(outside, path.join(images, 'remote', 'link.png'))
    await fsp.symlink(path.dirname(outside), path.join(images, 'mobile'))
    await put('remote/sid/h-old.png', OLD)

    await pruneImageCaches(images)

    expect(await exists(mine)).toBe(true)
    expect(await exists(sentLater)).toBe(true)
    expect(await exists(drawing)).toBe(true)
    expect(await exists(outside)).toBe(true)
    expect(await exists(path.join(images, 'remote', 'link.png'))).toBe(true)
    expect(await exists(path.join(images, 'remote', 'sid', 'h-old.png'))).toBe(false)
    await fsp.rm(path.dirname(outside), { recursive: true, force: true })
  })

  it('keeps a folder made a moment ago, which a download may be about to fill', async () => {
    const fresh = path.join(images, 'remote', 'sid-new')
    await fsp.mkdir(fresh, { recursive: true })
    await pruneImageCaches(images)
    expect(await exists(fresh)).toBe(true)
  })

  it('the upkeep round ages the kept dir\'s caches and leaves its pictures, and does nothing for one dir', async () => {
    const kept = images
    const mine = await put(P1, 400 * DAY)
    const oldMirror = await put('remote/sid/h-old.png', OLD)
    const scratch = await fsp.mkdtemp(path.join(os.tmpdir(), 'kept-scratch-'))
    await keptPicturesUpkeepOnce({ images: path.join(scratch, 'images'), kept })
    expect(await fsp.readlink(path.join(scratch, 'images'))).toBe(kept)
    await fsp.rm(scratch, { recursive: true, force: true })
    expect(await exists(mine)).toBe(true)
    expect(await exists(oldMirror)).toBe(false)
    const again = await put('remote/sid/h-old2.png', OLD)
    await keptPicturesUpkeepOnce({ images: kept, kept })
    expect(await exists(again)).toBe(true)
  })
})
