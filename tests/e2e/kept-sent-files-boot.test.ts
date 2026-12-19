/**
 * A server starts when the path a message names for the pictures and the pastes is a link to a kept
 * dir that no longer exists (the kept dir was removed, or the state dir is on a disk that came back
 * empty). The start used to make `images/remote` before it repaired anything, and `mkdir <link to
 * nothing>/remote` fails with ENOENT, which stopped the boot. The keep step now makes the target,
 * the link and `remote/` in that order, and a save works after it.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => {
  const c = createMockConstants('walnut-kept-sent-boot')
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

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8BQDwAEgAF/pooBPQAAAABJRU5ErkJggg==', 'base64')
let port = 0
let started: Error | null = null

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.rm(`${WALNUT_HOME}-kept`, { recursive: true, force: true })
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  await fs.mkdir(LOG_DIR, { recursive: true })
  // Both paths a message names are links to kept dirs that do not exist.
  await fs.symlink(KEPT_IMAGES_DIR, IMAGES_DIR)
  await fs.symlink(KEPT_PASTES_DIR, PASTES_DIR)
  try {
    const addr = (await startServer({ port: 0, dev: true })).address()
    port = typeof addr === 'object' && addr ? addr.port : 0
  } catch (err) {
    started = err as Error
  }
}, 600_000)

afterAll(async () => {
  await stopServer().catch(() => {})
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
  await fs.rm(`${WALNUT_HOME}-kept`, { recursive: true, force: true }).catch(() => {})
}, 60_000)

describe('a start with a link to a kept dir that is gone', () => {
  it('starts, and the keep step makes the kept dirs, the links and remote/', async () => {
    expect(started, String(started)).toBeNull()
    expect(port).toBeGreaterThan(0)
    expect((await fs.stat(IMAGES_DIR)).isDirectory()).toBe(true)
    expect((await fs.stat(PASTES_DIR)).isDirectory()).toBe(true)
    expect(await fs.readlink(IMAGES_DIR)).toBe(KEPT_IMAGES_DIR)
    expect(await fs.readlink(PASTES_DIR)).toBe(KEPT_PASTES_DIR)
    expect((await fs.stat(path.join(KEPT_IMAGES_DIR, 'remote'))).isDirectory()).toBe(true)
  })

  it('a picture and a paste can be saved, and the picture is served', async () => {
    const post = (p: string, body: unknown) => fetch(`http://localhost:${port}${p}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    })
    const up = await post('/api/images/upload', { data: PNG.toString('base64'), mediaType: 'image/png' })
    expect(up.status).toBe(200)
    const filename = ((await up.json()) as { filename: string }).filename
    expect((await fs.readFile(path.join(KEPT_IMAGES_DIR, filename))).length).toBeGreaterThan(0)
    expect((await fetch(`http://localhost:${port}/api/images/${filename}`)).status).toBe(200)

    const paste = await post('/api/pastes', { text: 'pasted after a start with a dead link' })
    expect(paste.status).toBe(200)
    const pastePath = ((await paste.json()) as { path: string }).path
    expect(await fs.readFile(path.join(KEPT_PASTES_DIR, path.basename(pastePath)), 'utf8')).toBe('pasted after a start with a dead link')
  })
})
