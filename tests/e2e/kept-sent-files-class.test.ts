/**
 * What a person sent is never left as a real file in the scratch log dir, and a link the system's
 * temp cleanup took is repaired on use, through the real server.
 *
 *  - The class guard: every real entry point that stores what a person sent (the picture upload
 *    route, the inline pictures of a message, the pictures a companion's letter reply brings, the
 *    paste route) saves a file whose realpath is inside its kept dir, and no file holding what was
 *    sent sits in the scratch log dir as a real file. A new entry point that writes there itself
 *    joins this list (tests/core/kept-sent-files-guard.test.ts says which files may).
 *  - Ten pictures missing at once (the link taken) are all served after one repair, through both
 *    addresses.
 *  - A link to a kept dir that is gone: a save succeeds and leaves the link healthy.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => {
  const c = createMockConstants('walnut-kept-sent-class')
  const images = path.join(c.LOG_DIR, 'images')
  return {
    ...c,
    IMAGES_DIR: images,
    REMOTE_IMAGES_DIR: path.join(images, 'remote'),
    MOBILE_STAGED_IMAGES_DIR: path.join(images, 'mobile'),
    KEPT_IMAGES_DIR: path.join(`${c.WALNUT_HOME}-kept`, 'open-walnut', 'images'),
    PASTES_DIR: path.join(c.LOG_DIR, 'pastes'),
    KEPT_PASTES_DIR: path.join(`${c.WALNUT_HOME}-kept`, 'open-walnut', 'pastes'),
  }
})

import { IMAGES_DIR, KEPT_IMAGES_DIR, KEPT_PASTES_DIR, LOG_DIR, PASTES_DIR, WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { processAndSaveImages } from '../../src/web/routes/images.js'
import { placePictureNamed } from '../../src/core/answer-pictures.js'

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8BQDwAEgAF/pooBPQAAAABJRU5ErkJggg==', 'base64')
const SENTINEL = 'SENTINEL-what-a-person-sent-7f3a'
let port = 0
const url = (p: string) => `http://localhost:${port}${p}`
const json = (body: unknown) => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
const real = async (p: string) => fs.realpath(p)
const isInside = (file: string, dir: string) => file.startsWith(dir + path.sep)

/** Every real (not linked) file of `dir`, without following a link. */
async function realFiles(dir: string, out: string[] = []): Promise<string[]> {
  for (const e of await fs.readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) await realFiles(p, out)
    else if (e.isFile()) out.push(p)
  }
  return out
}

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  const addr = (await startServer({ port: 0, dev: true })).address()
  port = typeof addr === 'object' && addr ? addr.port : 0
}, 600_000)

afterAll(async () => {
  await stopServer().catch(() => {})
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
  await fs.rm(`${WALNUT_HOME}-kept`, { recursive: true, force: true }).catch(() => {})
}, 60_000)

describe('every entry point that stores what a person sent keeps it in the kept dir', () => {
  it('the upload route, the inline pictures, a letter reply\'s pictures and the paste route', async () => {
    const savedPictures: string[] = []
    const savedPastes: string[] = []

    const up = await fetch(url('/api/images/upload'), json({ data: PNG.toString('base64'), mediaType: 'image/png' }))
    savedPictures.push(path.join(IMAGES_DIR, ((await up.json()) as { filename: string }).filename))

    const inline = await processAndSaveImages([{ data: PNG.toString('base64'), mediaType: 'image/png' }])
    savedPictures.push(...inline!.savedImages.map((s) => s.filePath))

    const sentinelPng = Buffer.concat([PNG, Buffer.from(SENTINEL)]) // place() writes the bytes as they are
    const name = await placePictureNamed('1700000000099-cccccccccccc.png', sentinelPng)
    savedPictures.push(path.join(IMAGES_DIR, name))

    const paste = await fetch(url('/api/pastes'), json({ text: SENTINEL }))
    savedPastes.push(((await paste.json()) as { path: string }).path)

    expect(savedPictures).toHaveLength(3)
    const keptImages = await real(KEPT_IMAGES_DIR)
    const keptPastes = await real(KEPT_PASTES_DIR)
    for (const file of savedPictures) {
      expect(path.dirname(file), file).toBe(IMAGES_DIR) // the path a message names is unchanged
      expect(isInside(await real(file), keptImages), file).toBe(true)
    }
    for (const file of savedPastes) {
      expect(path.dirname(file), file).toBe(PASTES_DIR)
      expect(isInside(await real(file), keptPastes), file).toBe(true)
    }
    // the links themselves, not only the files behind them
    expect(await fs.readlink(IMAGES_DIR)).toBe(KEPT_IMAGES_DIR)
    expect(await fs.readlink(PASTES_DIR)).toBe(KEPT_PASTES_DIR)

    // nothing that was sent sits in the scratch log dir as a real file
    const names = new Set([...savedPictures, ...savedPastes].map((f) => path.basename(f)))
    const strays: string[] = []
    for (const file of await realFiles(LOG_DIR)) {
      const small = (await fs.stat(file)).size < 1_000_000
      if (names.has(path.basename(file)) || (small && (await fs.readFile(file, 'utf8')).includes(SENTINEL))) strays.push(file)
    }
    expect(strays).toEqual([])
  })
})

describe('a link the temp cleanup took', () => {
  it('ten pictures missing at once are all served, through both addresses, after one repair', async () => {
    const names = Array.from({ length: 10 }, (_, i) => `17000000001${String(i).padStart(2, '0')}-${String(i).repeat(12)}.png`)
    for (const n of names) await fs.writeFile(path.join(KEPT_IMAGES_DIR, n), PNG)
    await fs.rm(IMAGES_DIR) // only the link: the kept dir and its pictures stay
    expect(await fs.lstat(IMAGES_DIR).catch(() => null)).toBeNull()

    const answers = await Promise.all(names.flatMap((n) => [
      fetch(url(`/api/images/${n}`)),
      fetch(url(`/api/local-image?path=${encodeURIComponent(path.join(IMAGES_DIR, n))}`)),
    ]))

    expect(answers.map((r) => r.status)).toEqual(Array(20).fill(200))
    expect(await fs.readlink(IMAGES_DIR)).toBe(KEPT_IMAGES_DIR)
  })

  it('a link whose kept dir is gone: a picture and a paste are saved, and the links are healthy', async () => {
    await fs.rm(KEPT_IMAGES_DIR, { recursive: true })
    await fs.rm(KEPT_PASTES_DIR, { recursive: true })
    expect(await fs.stat(IMAGES_DIR).catch(() => null)).toBeNull() // dangling
    expect(await fs.stat(PASTES_DIR).catch(() => null)).toBeNull()

    const up = await fetch(url('/api/images/upload'), json({ data: PNG.toString('base64'), mediaType: 'image/png' }))
    const paste = await fetch(url('/api/pastes'), json({ text: SENTINEL }))

    expect(up.status).toBe(200)
    expect(paste.status).toBe(200)
    const filename = ((await up.json()) as { filename: string }).filename
    const pastePath = ((await paste.json()) as { path: string }).path
    expect((await fs.stat(IMAGES_DIR)).isDirectory()).toBe(true)
    expect(await fs.readlink(IMAGES_DIR)).toBe(KEPT_IMAGES_DIR)
    expect(await fs.readlink(PASTES_DIR)).toBe(KEPT_PASTES_DIR)
    expect((await fs.readFile(path.join(KEPT_IMAGES_DIR, filename))).length).toBeGreaterThan(0)
    expect(await fs.readFile(path.join(KEPT_PASTES_DIR, path.basename(pastePath)), 'utf8')).toBe(SENTINEL)
    expect((await fetch(url(`/api/images/${filename}`))).status).toBe(200)
  })
})
