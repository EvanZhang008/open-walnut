/**
 * A picture a person sent outlives a reboot, through the real server (2026-12-17: a reboot emptied
 * /tmp, and every picture sent before it was gone while the messages that carry them were kept).
 *
 * The server's picture dir is the path a message names (`<log dir>/images`), a link to the kept
 * dir that every start makes. A "reboot" here is what one does to /tmp: the server is stopped, the
 * whole log dir (the link and everything in it) is removed and made empty again, and the server is
 * started again. Three layouts are walked, each with its own start:
 *  1. a clean start: a picture is uploaded; after the reboot both addresses (`/api/images/<name>`
 *     and `/api/local-image?path=<the path a message names>`) answer with the same bytes;
 *  2. a real old dir an earlier release left, holding a picture and a mirror in `remote/`: the next
 *     start moves them in, and the old path still serves;
 *  3. the previous layout comes back (a real dir made again at the old place with a new picture in it,
 *     and a file of a name the kept dir has, with other bytes): the next start merges it and every
 *     kept file is as it was.
 * The boots are in a hook: a start is not a test's own clock.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { Server as HttpServer } from 'node:http'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => {
  const c = createMockConstants('walnut-kept-pictures')
  const images = path.join(c.LOG_DIR, 'images')
  return {
    ...c,
    IMAGES_DIR: images,
    REMOTE_IMAGES_DIR: path.join(images, 'remote'),
    MOBILE_STAGED_IMAGES_DIR: path.join(images, 'mobile'),
    KEPT_IMAGES_DIR: path.join(`${c.WALNUT_HOME}-kept`, 'open-walnut', 'images'),
  }
})

import { IMAGES_DIR, KEPT_IMAGES_DIR, LOG_DIR, WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8BQDwAEgAF/pooBPQAAAABJRU5ErkJggg==', 'base64')
const OLD_NAME = '1700000000001-aaaaaaaaaaaa.png'
const NEW_NAME = '1700000000002-bbbbbbbbbbbb.png'
const CLASH_BYTES = Buffer.concat([PNG, Buffer.from('x')]) // not the uploaded picture's bytes

interface Look { api: number; local: number; apiBytes: Buffer; localBytes: Buffer }
let port = 0
let uploaded = ''
let before: Buffer
const layouts: Record<string, { looks: Record<string, Look>; linkTo: string | null; keptFiles: string[]; extra?: Record<string, string> }> = {}

const url = (p: string) => `http://localhost:${port}${p}`

async function boot(): Promise<void> {
  const server: HttpServer = await startServer({ port: 0, dev: true })
  const addr = server.address()
  port = typeof addr === 'object' && addr ? addr.port : 0
}

async function look(name: string): Promise<Look> {
  const a = await fetch(url(`/api/images/${name}`))
  const b = await fetch(url(`/api/local-image?path=${encodeURIComponent(path.join(IMAGES_DIR, name))}`))
  return { api: a.status, local: b.status, apiBytes: Buffer.from(await a.arrayBuffer()), localBytes: Buffer.from(await b.arrayBuffer()) }
}

async function record(layout: string, names: string[], extra?: Record<string, string>): Promise<void> {
  const looks: Record<string, Look> = {}
  for (const n of names) looks[n] = await look(n)
  const st = await fs.lstat(IMAGES_DIR)
  layouts[layout] = {
    looks,
    linkTo: st.isSymbolicLink() ? await fs.readlink(IMAGES_DIR) : null,
    keptFiles: (await fs.readdir(KEPT_IMAGES_DIR)).sort(),
    ...(extra ? { extra } : {}),
  }
}

/** What a reboot does to the server's scratch: the log dir, its link to the pictures and all, is empty again. */
async function reboot(): Promise<void> {
  await stopServer()
  await fs.rm(LOG_DIR, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
  await fs.mkdir(LOG_DIR, { recursive: true })
}

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.mkdir(WALNUT_HOME, { recursive: true })

  // 1. A clean start, a picture sent, a reboot.
  await boot()
  const up = await fetch(url('/api/images/upload'), {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ data: PNG.toString('base64'), mediaType: 'image/png' }),
  })
  uploaded = ((await up.json()) as { filename: string }).filename
  before = Buffer.from(await (await fetch(url(`/api/images/${uploaded}`))).arrayBuffer())
  await reboot()
  await boot()
  await record('after-reboot', [uploaded])

  // 2. An older release's real dir, with a picture and a mirror in it, at the old place.
  await stopServer()
  await fs.rm(IMAGES_DIR, { recursive: true, force: true })
  await fs.mkdir(path.join(IMAGES_DIR, 'remote', 'sid1'), { recursive: true })
  await fs.writeFile(path.join(IMAGES_DIR, OLD_NAME), PNG)
  await fs.writeFile(path.join(IMAGES_DIR, 'remote', 'sid1', 'h-chart.png'), PNG)
  await boot()
  await record('older-release-dir', [uploaded, OLD_NAME], {
    mirror: await fs.readFile(path.join(KEPT_IMAGES_DIR, 'remote', 'sid1', 'h-chart.png')).then((b) => String(b.length), () => 'missing'),
  })

  // 3. The previous layout comes back after a reboot: a real dir again, a new picture, and a name the kept dir has with other bytes.
  await reboot()
  await fs.mkdir(IMAGES_DIR, { recursive: true })
  await fs.writeFile(path.join(IMAGES_DIR, NEW_NAME), PNG)
  await fs.writeFile(path.join(IMAGES_DIR, uploaded), CLASH_BYTES)
  await boot()
  await record('previous-layout-back', [uploaded, OLD_NAME, NEW_NAME])
}, 600_000)

afterAll(async () => {
  await stopServer().catch(() => {})
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
  await fs.rm(`${WALNUT_HOME}-kept`, { recursive: true, force: true }).catch(() => {})
}, 60_000)

describe('a picture a person sent outlives a reboot', () => {
  it('the upload is saved under the path a message names, which is a link to the kept dir', () => {
    expect(uploaded).toMatch(/^\d{13}-[0-9a-f]{12}\.png$/)
    expect(before.length).toBeGreaterThan(0)
  })

  it('after the log dir is wiped and the server started again, both addresses answer 200 with the same bytes', () => {
    const l = layouts['after-reboot']!
    expect(l.looks[uploaded]!.api).toBe(200)
    expect(l.looks[uploaded]!.local).toBe(200)
    expect(l.looks[uploaded]!.apiBytes.equals(before)).toBe(true)
    expect(l.looks[uploaded]!.localBytes.equals(before)).toBe(true)
    expect(l.linkTo).toBe(KEPT_IMAGES_DIR)
  })

  it('a real old dir with a picture and a mirror is moved in at the next start, and the old path still serves', () => {
    const l = layouts['older-release-dir']!
    expect(l.linkTo).toBe(KEPT_IMAGES_DIR)
    expect(l.keptFiles).toContain(OLD_NAME)
    expect(l.keptFiles).toContain('remote')
    expect(l.extra?.mirror).toBe(String(PNG.length))
    expect(l.looks[OLD_NAME]!.api).toBe(200)
    expect(l.looks[OLD_NAME]!.local).toBe(200)
    expect(l.looks[OLD_NAME]!.apiBytes.equals(PNG)).toBe(true)
    expect(l.looks[uploaded]!.apiBytes.equals(before)).toBe(true)
  })

  it('the previous layout coming back is merged at the next start, every kept file as it was', async () => {
    const l = layouts['previous-layout-back']!
    expect(l.linkTo).toBe(KEPT_IMAGES_DIR)
    expect(l.looks[NEW_NAME]!.apiBytes.equals(PNG)).toBe(true)
    expect(l.looks[OLD_NAME]!.apiBytes.equals(PNG)).toBe(true)
    // the clashing name keeps the kept bytes; the other bytes sit beside it under a name that says so
    expect(l.looks[uploaded]!.apiBytes.equals(before)).toBe(true)
    expect(l.looks[uploaded]!.localBytes.equals(before)).toBe(true)
    const beside = l.keptFiles.filter((n) => n.includes('.from-tmp-'))
    expect(beside).toHaveLength(1)
    expect((await fs.readFile(path.join(KEPT_IMAGES_DIR, beside[0]!))).equals(CLASH_BYTES)).toBe(true)
  })
})
