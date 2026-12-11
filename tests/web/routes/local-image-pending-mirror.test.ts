/**
 * A remote session's picture must show on its FIRST render, not after a remount.
 *
 * Reported shape (2026-09-29, an image pasted into a remote-host session): the
 * user bubble showed a broken-image icon above the path. The server log had it:
 *
 *   18:03:48.327  GET /history            (the rewrite mints the mirror slot and
 *                                          starts its download, fire-and-forget)
 *   18:03:48.453  GET /api/local-image    → 404, "remote-image not found on host"
 *   18:03:48.380  (mtime) mirror bytes land on disk
 *
 * The <img> asked ~40ms before the bytes landed. The route found no file, then
 * asked the remote host for the MIRROR path itself (a hash-keyed local slot that
 * never exists on the host), got ENOENT, and answered 404. A browser never retries
 * a failed <img>, so the picture stayed broken until the panel remounted.
 *
 * Scenarios pinned here, all through the real route over real HTTP:
 *  - history replay hands out a slot whose download is slow → the request waits
 *    and gets the bytes (the reported race);
 *  - the same through the live stream rewrite (RemoteSessionManager.processInbound);
 *  - several <img> requests at once for one pending slot → every one gets 200;
 *  - history replay AND the live stream both mint the same slot mid-download →
 *    one remote read, not two;
 *  - a download that ends in not-found → a prompt 404, and a later replay can
 *    start a fresh download (nothing stays stuck as "pending");
 *  - a slot already on disk → served straight from disk, no daemon read;
 *  - the phone's /api/v1/media reads the same slots → it waits the same way.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import express from 'express'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-local-image-pending'))

const sendMock = vi.fn()
vi.mock('../../../src/providers/daemon-connection.js', () => ({
  getDaemonConnection: async () => ({ send: sendMock }),
}))
vi.mock('../../../src/core/config-manager.js', () => ({
  getConfig: async () => ({ hosts: { remotehost: { hostname: 'remote.example.com', user: 'admin' } } }),
}))
// The route's "identical path on the remote host" fallback resolves a slot's
// session to its host. Answer like the real tracker does for a remote session.
vi.mock('../../../src/core/session-tracker.js', () => ({
  getSessionByClaudeId: async () => ({ host: 'remotehost' }),
}))

import { WALNUT_HOME, REMOTE_IMAGES_DIR, IMAGES_DIR } from '../../../src/constants.js'
import { localImageRouter } from '../../../src/web/routes/local-image.js'
import { mediaV1Router } from '../../../src/web/routes/media-v1.js'
import { rewriteHistoryRemoteImages } from '../../../src/core/session-history.js'
import type { SessionHistoryMessage } from '../../../src/core/session-history.js'
import { RemoteSessionManager } from '../../../src/providers/remote-session-manager.js'
import { clearFailedFetches, sessionMirrorPath, isThisMachinesPath, ownPictureNamed, ownPictureOfSlot, DOWNLOAD_TIMEOUT_MS } from '../../../src/core/remote-image-mirror.js'
import { withImagePaths } from '../../../src/core/sessions/cloud-images.js'
import { watchTimers } from '../../helpers/wall-clock-cures.js'
import type { SshTarget } from '../../../src/providers/session-io.js'

const SID = 'cf6046dc-0000-4477-a79c-4ea1f636bbd8'
/** Where prepareOutbound uploads a pasted image on the remote host. */
const UPLOADED = '/tmp/open-walnut-images/1790705022889-5699cb5ab1a0.png'
const PNG = Buffer.from('89504e470d0a1a0a-pasted-image-bytes')

let baseUrl = ''
let server: http.Server

beforeAll(async () => {
  const app = express()
  app.use('/api/local-image', localImageRouter)
  app.use('/api/v1', mediaV1Router)
  server = http.createServer(app)
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()))
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

beforeEach(async () => {
  await fsp.rm(REMOTE_IMAGES_DIR, { recursive: true, force: true })
  sendMock.mockReset()
  clearFailedFetches()
})

/**
 * A daemon whose fs.read of UPLOADED answers after `delayMs` (with the bytes, or
 * with ENOENT when `uploadedExists` is false); every other path (the mirror path
 * included, which only exists on THIS machine) is ENOENT at once.
 */
function slowDaemon(delayMs: number, opts: { uploadedExists?: boolean } = {}) {
  const exists = opts.uploadedExists ?? true
  return async (cmd: string, params: { path: string }) => {
    if (cmd === 'fs.read') {
      if (params.path === UPLOADED) {
        await new Promise((r) => setTimeout(r, delayMs))
        if (exists) return { ok: true, data: PNG.toString('base64') }
      }
      return { ok: false, error: `ENOENT: no such file or directory, open '${params.path}'` }
    }
    if (cmd === 'fs.stat') {
      return params.path === UPLOADED && exists
        ? { ok: true, exists: true, mtimeMs: 1790705024295, size: PNG.length }
        : { ok: true, exists: false }
    }
    return { ok: false, error: 'unknown command' }
  }
}

const readsOf = (p: string) =>
  sendMock.mock.calls.filter((c) => c[0] === 'fs.read' && (c[1] as { path: string }).path === p).length

function userBubble(): SessionHistoryMessage[] {
  return [{
    role: 'user',
    text: `The user attached an image. Read this file for visual context:\n\n${UPLOADED}\n\nInvestigate this`,
    timestamp: '2026-09-29T18:03:43.000Z',
  } as SessionHistoryMessage]
}

/** Replay history the way GET /history does and return the slot the bubble names. */
async function replayHistory(): Promise<string> {
  const [msg] = await rewriteHistoryRemoteImages(userBubble(), 'remotehost', SID)
  const slot = sessionMirrorPath(SID, UPLOADED)
  expect(msg.text).toContain(slot)
  expect(msg.text).not.toContain(UPLOADED)
  return slot
}

const getImage = (p: string) => fetch(`${baseUrl}/api/local-image?path=${encodeURIComponent(p)}`)

function makeManager(): RemoteSessionManager {
  const target: SshTarget = { hostname: 'remote.example.com', user: 'admin', use_daemon: true }
  const mgr = new RemoteSessionManager(SID, 'remotehost', target)
  ;(mgr as unknown as { conn: unknown }).conn = { connected: true, send: sendMock }
  return mgr
}

describe('an explicit image source host', () => {
  it('reads the remote copy even when the same path exists locally; local aliases keep the local copy', async () => {
    const file = `${WALNUT_HOME}/same-path.png`
    await fsp.mkdir(WALNUT_HOME, { recursive: true })
    const local = Buffer.from('local image bytes')
    await fsp.writeFile(file, local)
    sendMock.mockImplementation(async (cmd: string, params: { path: string }) => {
      if (params.path !== file) return { ok: true, exists: false }
      if (cmd === 'fs.stat') return { ok: true, exists: true, size: PNG.length, mtimeMs: 1000 }
      return { ok: true, data: PNG.toString('base64') }
    })
    const remote = await fetch(`${baseUrl}/api/local-image?path=${encodeURIComponent(file)}&host=remotehost`)
    expect(remote.status).toBe(200)
    expect(Buffer.from(await remote.arrayBuffer()).equals(PNG)).toBe(true)
    expect(readsOf(file)).toBe(1)
    for (const host of ['', 'local', '__local__']) {
      const response = await fetch(`${baseUrl}/api/local-image?path=${encodeURIComponent(file)}&host=${host}`)
      expect(response.status).toBe(200)
      expect(Buffer.from(await response.arrayBuffer()).equals(local)).toBe(true)
    }
    expect(readsOf(file)).toBe(1)
  })

  it('never substitutes a local copy when the selected remote host has no file', async () => {
    const file = `${WALNUT_HOME}/missing-remotely.png`
    await fsp.mkdir(WALNUT_HOME, { recursive: true })
    await fsp.writeFile(file, 'local image bytes')
    sendMock.mockResolvedValue({ ok: false, exists: false, error: 'File not found' })
    const response = await fetch(`${baseUrl}/api/local-image?path=${encodeURIComponent(file)}&host=remotehost`)
    expect(response.status).toBe(404)
    expect(await response.json()).toEqual({ error: 'File not found' })
  })
})

describe('GET /api/local-image for a mirror slot that is still downloading', () => {
  it('waits for the history replay download instead of answering 404', async () => {
    sendMock.mockImplementation(slowDaemon(150))
    const slot = await replayHistory()
    expect(fs.existsSync(slot)).toBe(false) // the race: bytes are not here yet

    const res = await getImage(slot)
    expect(res.status).toBe(200)
    expect(Buffer.from(await res.arrayBuffer()).equals(PNG)).toBe(true)
    expect(res.headers.get('content-type')).toBe('image/png')
    // The route never asked the host for the mirror path: it only exists here.
    expect(readsOf(slot)).toBe(0)
  })

  it('waits for the live stream rewrite download too', async () => {
    sendMock.mockImplementation(slowDaemon(150))
    const mgr = makeManager()
    const text = mgr.processInbound(userBubble()[0].text!, SID)
    const slot = sessionMirrorPath(SID, UPLOADED)
    expect(text).toContain(slot)

    const res = await getImage(slot)
    expect(res.status).toBe(200)
    expect(Buffer.from(await res.arrayBuffer()).equals(PNG)).toBe(true)
  })

  it('answers every concurrent request for one pending slot', async () => {
    sendMock.mockImplementation(slowDaemon(150))
    const slot = await replayHistory()

    const all = await Promise.all([getImage(slot), getImage(slot), getImage(slot)])
    expect(all.map((r) => r.status)).toEqual([200, 200, 200])
    expect(readsOf(UPLOADED)).toBe(1)
  })

  it('shares one remote read between history replay and the live stream', async () => {
    sendMock.mockImplementation(slowDaemon(150))
    const slot = await replayHistory()
    makeManager().processInbound(userBubble()[0].text!, SID) // same slot, mid-download
    await replayHistory() // a second replay (refocus) while still downloading

    expect((await getImage(slot)).status).toBe(200)
    expect(readsOf(UPLOADED)).toBe(1)
  })

  it('answers 404 promptly when the download ends in not-found, and nothing stays pending', async () => {
    sendMock.mockImplementation(slowDaemon(150, { uploadedExists: false }))
    const slot = await replayHistory()
    expect(fs.existsSync(slot)).toBe(false)

    // Answered by the download's end, not by the wait's own deadline running out.
    const deadline = watchTimers(DOWNLOAD_TIMEOUT_MS)
    let res: Awaited<ReturnType<typeof getImage>>
    try { res = await getImage(slot) } finally { deadline.stop() }
    expect(res.status).toBe(404)
    expect(deadline.armed()).toBeGreaterThanOrEqual(1)
    expect(deadline.fired()).toBe(0)
    // Having waited on the slot's own download, the route did not go on to ask
    // the host for the local mirror path (it cannot exist there).
    expect(readsOf(slot)).toBe(0)

    // The file shows up on the host later; once the miss window is over, a
    // replay starts a NEW download (the failed one is not still "pending").
    clearFailedFetches()
    sendMock.mockImplementation(slowDaemon(50))
    await replayHistory()
    const again = await getImage(slot)
    expect(again.status).toBe(200)
  })

  it('serves a slot already on disk without touching the daemon', async () => {
    const slot = sessionMirrorPath(SID, UPLOADED)
    await fsp.mkdir(REMOTE_IMAGES_DIR + '/' + SID, { recursive: true })
    await fsp.writeFile(slot, PNG)
    sendMock.mockImplementation(slowDaemon(0))

    const res = await getImage(slot)
    expect(res.status).toBe(200)
    expect(readsOf(UPLOADED)).toBe(0)
  })

  it('makes the phone route wait the same way', async () => {
    sendMock.mockImplementation(slowDaemon(150))
    const slot = await replayHistory()

    const res = await fetch(`${baseUrl}/api/v1/media?path=${encodeURIComponent(slot)}&session=${SID}`)
    expect(res.status).toBe(200)
    expect(Buffer.from(await res.arrayBuffer()).equals(PNG)).toBe(true)
    expect(readsOf(slot)).toBe(0)
  })
})

/**
 * 2026-12-11: a picture pasted into a session its host ran was never copied there, so the host's
 * transcript named THIS machine's file (`<images dir>/<file>`). The rewrite took that for a path
 * of the host, pointed the bubble at a mirror slot, the host answered ENOENT, and the chat drew a
 * broken image though the picture sat right here.
 */
describe('a picture of this machine named by a remote session\'s row', () => {
  const NAME = '1796951018835-993e0152bda6.jpg'
  const here = () => path.join(IMAGES_DIR, NAME)
  const row = (p: string): SessionHistoryMessage[] => [{
    role: 'user', text: withImagePaths('why is this red?', [p]), timestamp: '2026-12-11T01:03:38.000Z',
  } as SessionHistoryMessage]

  beforeEach(async () => {
    await fsp.mkdir(IMAGES_DIR, { recursive: true })
    await fsp.writeFile(here(), PNG)
    sendMock.mockImplementation(slowDaemon(0, { uploadedExists: false }))
  })

  it('history keeps its path, asks the host for nothing, and the picture is served', async () => {
    const [msg] = await rewriteHistoryRemoteImages(row(here()), 'remotehost', SID)
    expect(msg.text).toBe(withImagePaths('why is this red?', [here()]))
    const res = await getImage(here())
    expect(res.status).toBe(200)
    expect(Buffer.from(await res.arrayBuffer()).equals(PNG)).toBe(true)
    // No slot was minted, so no download could start; a request went by since, and the host heard nothing.
    expect(sendMock).not.toHaveBeenCalled()
  })

  it('the request the chat makes, WITH the session\'s host, is served from this disk and the host is not asked', async () => {
    // The bubble of a session on another host asks with `&host=<its host>` (web MessageAttachments
    // imageSrc). 2026-12-11: that sent the request to the host, which never had the file: 404.
    const res = await fetch(`${baseUrl}/api/local-image?path=${encodeURIComponent(here())}&host=remotehost`)
    expect(res.status).toBe(200)
    expect(Buffer.from(await res.arrayBuffer()).equals(PNG)).toBe(true)
    expect(sendMock).not.toHaveBeenCalled()
  })

  it('with the session\'s host, a path of the store that is no file here is still asked of the host', async () => {
    const onHost = path.join(IMAGES_DIR, 'staged-on-the-host.png')
    sendMock.mockImplementation(async (cmd: string, params: { path: string }) => {
      if (cmd === 'fs.read' && params.path === onHost) return { ok: true, data: PNG.toString('base64') }
      if (cmd === 'fs.stat' && params.path === onHost) return { ok: true, exists: true, mtimeMs: 1, size: PNG.length }
      return { ok: false, error: `ENOENT: no such file or directory, open '${params.path}'` }
    })
    const res = await fetch(`${baseUrl}/api/local-image?path=${encodeURIComponent(onHost)}&host=remotehost`)
    expect(res.status).toBe(200)
    expect(Buffer.from(await res.arrayBuffer()).equals(PNG)).toBe(true)
    expect(readsOf(onHost)).toBe(1)
  })

  it('a slot an older rewrite minted for it (a kept history view, an open page) serves the picture itself', async () => {
    // Before the fix the row was rewritten to a mirror slot nobody could fill: rows rewritten then
    // still ask for the slot, with the session's host or without.
    const slot = sessionMirrorPath(SID, here())
    for (const host of ['', '&host=remotehost']) {
      const res = await fetch(`${baseUrl}/api/local-image?path=${encodeURIComponent(slot)}${host}`)
      expect(res.status, host).toBe(200)
      expect(Buffer.from(await res.arrayBuffer()).equals(PNG), host).toBe(true)
    }
    expect(sendMock).not.toHaveBeenCalled()
    expect(ownPictureOfSlot(slot)).toBe(here())
    // A slot of a host's own file is nobody's picture here.
    expect(ownPictureOfSlot(sessionMirrorPath(SID, UPLOADED))).toBeNull()
    expect(ownPictureOfSlot(here())).toBeNull()
  })

  it('the live stream rewrite keeps it too', async () => {
    const text = withImagePaths('why is this red?', [here()])
    expect(makeManager().processInbound(text, SID)).toBe(text)
    // No slot was minted, so no download could start; a request goes by, and the host heard nothing.
    expect((await getImage(here())).status).toBe(200)
    expect(sendMock).not.toHaveBeenCalled()
  })

  it('a path in the same folder that is no file here is the host\'s own: mirrored as before', async () => {
    // A host keeps its pictures under the same folder name; only a file that exists here is ours.
    const onHost = path.join(IMAGES_DIR, 'only-on-the-host.jpg')
    const [msg] = await rewriteHistoryRemoteImages(row(onHost), 'remotehost', SID)
    expect(msg.text).toContain(sessionMirrorPath(SID, onHost))
    await vi.waitFor(() => expect(readsOf(onHost)).toBe(1))
  })

  /**
   * 2026-12-11, the same session: its agent copied two sent pictures on this machine and listed
   * the folder. The listing's bare names were joined onto the host's cwd, given mirror slots and
   * asked of the host (404); the tool's output read a slot path where it had printed a name.
   */
  describe('named by its bare name or a relative path (a listing, a copy elsewhere)', () => {
    const CWD = '/home/dev/work'
    const LISTING = `-rw-------@  1 dev  staff  214494 Dec  9 22:34 ${NAME}\n  pixelWidth: 1293`
    const listed = (): string => `-rw-------@  1 dev  staff  214494 Dec  9 22:34 ${here()}\n  pixelWidth: 1293`
    /** Every way a row's words name the picture without its store path: `write(what the row says)`. */
    const WAYS: Array<[string, (p: string) => string, string?]> = [
      ['a listing line', (p) => `total 1\n-rw-r--r-- 1 dev staff 9 Dec 9 ${p}`],
      ['backticks', (p) => `copied to \`${p}\` just now`],
      ['quotes', (p) => `{"file":"${p}"}`],
      ['after a colon', (p) => `file:${p}`],
      // The whole relative path is the name: all of it becomes the store's path.
      ['a relative path', (p) => `saved ${p}`, `scratch/rawline-1210/${NAME}`],
    ]
    const toolRow = (result: string): SessionHistoryMessage[] => [{
      role: 'assistant', text: '', timestamp: '2026-12-10T06:34:21.000Z',
      tools: [{ name: 'Bash', input: { command: `ls -la scratch` }, result }],
    } as unknown as SessionHistoryMessage]

    it('history reads a tool\'s listing as the picture here: no slot, nothing asked of the host', async () => {
      const [msg] = await rewriteHistoryRemoteImages(toolRow(LISTING), 'remotehost', SID, CWD)
      expect(msg.tools![0].result).toBe(listed())
      expect((await getImage(here())).status).toBe(200)
      expect(sendMock).not.toHaveBeenCalled()
    })

    it('every way of naming it, in a reply and in a tool\'s output, in history and in the live stream', async () => {
      for (const [way, write, said = NAME] of WAYS) {
        const [reply] = await rewriteHistoryRemoteImages([{ role: 'assistant', text: write(said), timestamp: 'x' } as SessionHistoryMessage], 'remotehost', SID, CWD)
        expect(reply.text, way).toBe(write(here()))
        const [tool] = await rewriteHistoryRemoteImages(toolRow(write(said)), 'remotehost', SID, CWD)
        expect(tool.tools![0].result, way).toBe(write(here()))
        expect(makeManager().processInbound(write(said), SID, CWD), way).toBe(write(here()))
      }
      // No slot was minted anywhere, so no download could start; a request goes by, and the host heard nothing.
      expect((await getImage(here())).status).toBe(200)
      expect(sendMock).not.toHaveBeenCalled()
    })

    it('a name of that shape that is no file here is the host\'s: guessed under its cwd, as before', async () => {
      const other = '1796951018836-0123456789ab.jpg'
      const [msg] = await rewriteHistoryRemoteImages(toolRow(`saved ${other}`), 'remotehost', SID, CWD)
      expect(msg.tools![0].result).toBe(`saved ${sessionMirrorPath(SID, `${CWD}/${other}`)}`)
      await vi.waitFor(() => expect(readsOf(`${CWD}/${other}`)).toBe(1))
      // Any other name is never looked for in the store: a file there called chart.png is not what `chart.png` means.
      await fsp.writeFile(path.join(IMAGES_DIR, 'chart.png'), PNG)
      expect(makeManager().processInbound('see chart.png', SID, CWD)).toBe(`see ${sessionMirrorPath(SID, `${CWD}/chart.png`)}`)
      // Its download is over before the next test counts what the host heard.
      await vi.waitFor(() => expect(readsOf(`${CWD}/chart.png`)).toBe(1))
    })

    it('a slot minted from another path of it (the cwd guess, the host\'s copy once gone) serves the picture', async () => {
      for (const from of [`${CWD}/${NAME}`, `/tmp/open-walnut-images/${NAME}`]) {
        const slot = sessionMirrorPath(SID, from)
        for (const host of ['', '&host=remotehost']) {
          const res = await fetch(`${baseUrl}/api/local-image?path=${encodeURIComponent(slot)}${host}`)
          expect(res.status, from + host).toBe(200)
          expect(Buffer.from(await res.arrayBuffer()).equals(PNG), from + host).toBe(true)
        }
        // The phone's route answers the same slot the same way.
        const phone = await fetch(`${baseUrl}/api/v1/media?path=${encodeURIComponent(slot)}&session=${SID}`)
        expect(phone.status, from).toBe(200)
        expect(Buffer.from(await phone.arrayBuffer()).equals(PNG), from).toBe(true)
      }
      expect(sendMock).not.toHaveBeenCalled()
    })

    it('ownPictureNamed: only the name of a sent picture, and only when that file is here', async () => {
      await fsp.writeFile(path.join(IMAGES_DIR, 'chart.png'), PNG)
      expect(ownPictureNamed(NAME)).toBe(here())
      expect(ownPictureNamed(`scratch/rawline-1210/${NAME}`)).toBe(here())
      expect(ownPictureNamed('1796951018836-0123456789ab.jpg')).toBeNull()
      expect(ownPictureNamed('chart.png')).toBeNull()
      expect(ownPictureNamed(`x${NAME}`)).toBeNull()
      expect(ownPictureNamed(NAME.replace('.jpg', '.svg'))).toBeNull()
    })
  })

  it('isThisMachinesPath: the home folder, a mirror slot, a file in the images folder; nothing else', async () => {
    await fsp.mkdir(path.join(IMAGES_DIR, 'a-folder.png'), { recursive: true })
    expect(isThisMachinesPath(path.join(os.homedir(), 'shots', 'a.png'))).toBe(true)
    expect(isThisMachinesPath(sessionMirrorPath(SID, UPLOADED))).toBe(true)
    expect(isThisMachinesPath(here())).toBe(true)
    expect(isThisMachinesPath(path.join(IMAGES_DIR, 'only-on-the-host.jpg'))).toBe(false)
    expect(isThisMachinesPath(path.join(IMAGES_DIR, 'a-folder.png'))).toBe(false)
    expect(isThisMachinesPath(UPLOADED)).toBe(false)
    expect(isThisMachinesPath(`${IMAGES_DIR}-other/${NAME}`)).toBe(false)
  })
})
