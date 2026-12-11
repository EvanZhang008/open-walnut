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
 * Since 2026-12-11 a row a browser reads keeps the path its writer wrote, always (a slot put in
 * at once was a 404 for a path the host has no file for, and a read never waits for a host), and
 * the browser draws it by asking for that path on the session's host. The race is the same one,
 * a request ahead of its bytes, and so is the answer: the request waits for the fetch the read
 * started.
 *
 * Scenarios pinned here, all through the real route over real HTTP:
 *  - history replay starts a slow fetch → the request for the path as written waits
 *    and gets the bytes (the reported race);
 *  - the same through the live stream rewrite (RemoteSessionManager.processInbound);
 *  - several <img> requests at once for one picture on its way → every one gets 200;
 *  - history replay AND the live stream both plan the same slot mid-download →
 *    one remote read, not two;
 *  - a download that ends in not-found → a prompt 404, and a later replay can
 *    start a fresh download (nothing stays stuck as "pending");
 *  - a slot already on disk → served straight from disk, no daemon read;
 *  - the phone's snapshot read names the slot while it is on its way, and
 *    /api/v1/media waits for it the same way.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest'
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
import { _setPictureRetryForTesting, _resetPlannedPicturesForTesting, _picturesMayLoadPendingForTesting } from '../../../src/core/planned-pictures.js'
import { bus, EventNames } from '../../../src/core/event-bus.js'
import type { SessionHistoryMessage } from '../../../src/core/session-history.js'
import { RemoteSessionManager } from '../../../src/providers/remote-session-manager.js'
import { clearFailedFetches, fetchRecentlyMissing, sessionMirrorPath, isThisMachinesPath, ownPictureNamed, ownPictureOfSlot, mirrorLaneState, DOWNLOAD_TIMEOUT_MS } from '../../../src/core/remote-image-mirror.js'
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
  _resetPlannedPicturesForTesting()
  _setPictureRetryForTesting()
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

/** A host that has exactly `files` (path → bytes): a read of one answers its bytes, of anything else ENOENT, each after `delayMs`. */
function hostWith(files: Record<string, Buffer>, delayMs = 0) {
  return async (cmd: string, params: { path: string }) => {
    const bytes = files[params.path]
    if (cmd === 'fs.read' && delayMs > 0) await new Promise((r) => setTimeout(r, delayMs))
    if (cmd === 'fs.read' && bytes) return { ok: true, data: bytes.toString('base64') }
    if (cmd === 'fs.stat' && bytes) return { ok: true, exists: true, mtimeMs: 1790705024295, size: bytes.length }
    if (cmd === 'fs.stat') return { ok: true, exists: false }
    if (cmd === 'fs.read') return { ok: false, error: `ENOENT: no such file or directory, open '${params.path}'` }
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

/**
 * Replay history the way GET /history does: the bubble keeps the path as written (the file is
 * not here yet), and the fetch into its slot is started behind the read. Returns that slot.
 */
async function replayHistory(): Promise<string> {
  const rows = userBubble()
  const [msg] = await rewriteHistoryRemoteImages(rows, 'remotehost', SID)
  const slot = sessionMirrorPath(SID, UPLOADED)
  expect(msg.text).toBe(rows[0].text)
  expect(msg.text).not.toContain(slot)
  return slot
}

const getImage = (p: string) => fetch(`${baseUrl}/api/local-image?path=${encodeURIComponent(p)}`)
/** The request the chat makes for a path a row names as written: on the session's host, and (a strip's bare name) by the session. */
const getHostImage = (p: string, session?: string) =>
  fetch(`${baseUrl}/api/local-image?path=${encodeURIComponent(p)}&host=remotehost${session ? `&session=${session}` : ''}`)
/** The phone's snapshot read of the same rows: it alone names a picture by its slot. */
const snapshotOf = (rows: SessionHistoryMessage[], cwd?: string) => rewriteHistoryRemoteImages(rows, 'remotehost', SID, cwd, { snapshotWaitMs: 15_000 })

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

describe('GET /api/local-image for a picture whose fetch is still on its way', () => {
  it('waits for the history replay download instead of answering 404', async () => {
    sendMock.mockImplementation(slowDaemon(150))
    const slot = await replayHistory()
    expect(fs.existsSync(slot)).toBe(false) // the race: bytes are not here yet

    const res = await getHostImage(UPLOADED)
    expect(res.status).toBe(200)
    expect(Buffer.from(await res.arrayBuffer()).equals(PNG)).toBe(true)
    expect(res.headers.get('content-type')).toBe('image/png')
    // One read of the host for the read and the request together, into the session's slot.
    expect(readsOf(UPLOADED)).toBe(1)
    expect(fs.existsSync(slot)).toBe(true)
    // The file is here now, and a browser's row still reads as written (a reply reads the same
    // on every read); the phone's snapshot names the slot.
    const rows = userBubble()
    expect(await rewriteHistoryRemoteImages(rows, 'remotehost', SID)).toBe(rows)
    expect((await snapshotOf(userBubble()))[0].text).toContain(slot)
  })

  it('waits for the live stream rewrite download too', async () => {
    sendMock.mockImplementation(slowDaemon(150))
    const mgr = makeManager()
    const said = userBubble()[0].text!
    expect(mgr.processInbound(said, SID)).toBe(said)

    const res = await getHostImage(UPLOADED)
    expect(res.status).toBe(200)
    expect(Buffer.from(await res.arrayBuffer()).equals(PNG)).toBe(true)
    expect(readsOf(UPLOADED)).toBe(1)
    // The stream says the words written, the file here or not: the same as the history will.
    expect(fs.existsSync(sessionMirrorPath(SID, UPLOADED))).toBe(true)
    expect(mgr.processInbound(said, SID)).toBe(said)
    expect(makeManager().processInbound(said, SID)).toBe(said)
  })

  it('answers every concurrent request for one picture on its way', async () => {
    sendMock.mockImplementation(slowDaemon(150))
    await replayHistory()

    const all = await Promise.all([getHostImage(UPLOADED), getHostImage(UPLOADED), getHostImage(UPLOADED)])
    expect(all.map((r) => r.status)).toEqual([200, 200, 200])
    expect(readsOf(UPLOADED)).toBe(1)
  })

  it('shares one remote read between history replay and the live stream', async () => {
    sendMock.mockImplementation(slowDaemon(150))
    await replayHistory()
    makeManager().processInbound(userBubble()[0].text!, SID) // same slot, mid-download
    await replayHistory() // a second replay (refocus) while still downloading

    expect((await getHostImage(UPLOADED)).status).toBe(200)
    expect(readsOf(UPLOADED)).toBe(1)
  })

  it('answers 404 promptly when the download ends in not-found, and nothing stays pending', async () => {
    sendMock.mockImplementation(slowDaemon(150, { uploadedExists: false }))
    const slot = await replayHistory()
    expect(fs.existsSync(slot)).toBe(false)

    // Answered by the download's end, not by the wait's own deadline running out.
    const deadline = watchTimers(DOWNLOAD_TIMEOUT_MS)
    let res: Awaited<ReturnType<typeof getImage>>
    try { res = await getHostImage(UPLOADED) } finally { deadline.stop() }
    expect(res.status).toBe(404)
    expect(deadline.armed()).toBeGreaterThanOrEqual(1)
    expect(deadline.fired()).toBe(0)
    // Having waited on the picture's own fetch, the route asked the host for nothing more.
    expect(readsOf(UPLOADED)).toBe(1)
    expect(readsOf(slot)).toBe(0)
    // The row never read a slot nothing can fill: the words stand, and the same rows come back.
    const rows = userBubble()
    expect(await rewriteHistoryRemoteImages(rows, 'remotehost', SID)).toBe(rows)

    // The file shows up on the host later; once the miss window is over, a
    // replay starts a NEW download (the failed one is not still "pending").
    clearFailedFetches()
    sendMock.mockImplementation(slowDaemon(50))
    await replayHistory()
    const again = await getHostImage(UPLOADED)
    expect(again.status).toBe(200)
  })

  it('a slot already on disk is served without touching the daemon; the row keeps its words', async () => {
    const slot = sessionMirrorPath(SID, UPLOADED)
    await fsp.mkdir(REMOTE_IMAGES_DIR + '/' + SID, { recursive: true })
    await fsp.writeFile(slot, PNG)
    sendMock.mockImplementation(slowDaemon(0))

    const res = await getImage(slot)
    expect(res.status).toBe(200)
    expect(readsOf(UPLOADED)).toBe(0)
    // A browser's row names the path as written; the phone's snapshot names the slot.
    const rows = userBubble()
    expect(await rewriteHistoryRemoteImages(rows, 'remotehost', SID)).toBe(rows)
    const [msg] = await snapshotOf(userBubble())
    expect(msg.text).toContain(slot)
    expect(msg.text).not.toContain(UPLOADED)
    expect(readsOf(UPLOADED)).toBe(0)
  })

  it('the phone\'s snapshot read names the slot while its file is on its way, and the phone route waits for it', async () => {
    sendMock.mockImplementation(slowDaemon(150))
    const [msg] = await rewriteHistoryRemoteImages(userBubble(), 'remotehost', SID, undefined, { snapshotWaitMs: 20 })
    const slot = sessionMirrorPath(SID, UPLOADED)
    expect(msg.text).toContain(slot)

    const res = await fetch(`${baseUrl}/api/v1/media?path=${encodeURIComponent(slot)}&session=${SID}`)
    expect(res.status).toBe(200)
    expect(Buffer.from(await res.arrayBuffer()).equals(PNG)).toBe(true)
    expect(readsOf(slot)).toBe(0)
    // The browser's route waits for a slot the same way (a row a snapshot or an older build named by it).
    expect((await getImage(slot)).status).toBe(200)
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

  it('a path in the same folder that is no file here is the host\'s own: the host is asked for it', async () => {
    // A host keeps its pictures under the same folder name; only a file that exists here is ours.
    const onHost = path.join(IMAGES_DIR, 'only-on-the-host.jpg')
    const rows = row(onHost)
    expect((await rewriteHistoryRemoteImages(rows, 'remotehost', SID))[0].text).toBe(rows[0].text)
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

    it('a name of that shape that is no file here is the host\'s to answer; any other name is never looked for in the store', async () => {
      const other = '1796951018836-0123456789ab.jpg'
      const row = toolRow(`saved ${other}`)
      // The host has no such file either: the words stay as written.
      expect(await rewriteHistoryRemoteImages(row, 'remotehost', SID, CWD)).toBe(row)
      await vi.waitFor(() => expect(fetchRecentlyMissing('remotehost', `${CWD}/${other}`)).toBe(true), { timeout: 10_000 })
      expect(await rewriteHistoryRemoteImages(row, 'remotehost', SID, CWD)).toBe(row)
      expect(readsOf(`${CWD}/${other}`)).toBe(1)
      // A file of the store called chart.png is not what `chart.png` means: it is the host's to
      // answer (asked under its cwd), never taken from the store.
      await fsp.writeFile(path.join(IMAGES_DIR, 'chart.png'), PNG)
      expect(makeManager().processInbound('see chart.png', SID, CWD)).toBe('see chart.png')
      // Its download is over before the next test counts what the host heard.
      await vi.waitFor(() => expect(fetchRecentlyMissing('remotehost', `${CWD}/chart.png`)).toBe(true))
      expect(readsOf(`${CWD}/chart.png`)).toBe(1)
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

/**
 * A relative name is a guess. 2026-12-11: `chart.png` in a listing of some other folder was joined
 * onto the host's cwd and put in the row as a mirror slot before anyone knew the host had it: the
 * tool's output read a slot path the agent never wrote, over a picture that could not load. A
 * browser's row keeps the name; the strip under it asks for the name under the session's cwd,
 * by the session, and that request is answered from every place the read guessed.
 */
describe('a relative image name: the row keeps its words, and its picture comes by its own request', () => {
  const CWD = '/home/dev/work'
  const HERE = `${CWD}/chart.png`
  const slot = sessionMirrorPath(SID, HERE)
  const reply = (text: string, over: Partial<SessionHistoryMessage> = {}): SessionHistoryMessage[] =>
    [{ role: 'assistant', text, timestamp: 'x', msgId: 'a1', ...over } as SessionHistoryMessage]
  const listing = (...names: string[]): SessionHistoryMessage[] => [{
    role: 'assistant', text: '', timestamp: 'x', msgId: 'a2',
    tools: [{ name: 'Bash', toolUseId: 'tu1', input: { command: 'ls -la shots' }, result: names.map((n) => `-rw-r--r-- 1 dev staff 9 Dec 9 ${n}`).join('\n') }],
  } as unknown as SessionHistoryMessage]
  const read = (rows: SessionHistoryMessage[], sid = SID) => rewriteHistoryRemoteImages(rows, 'remotehost', sid, CWD)
  const linkDown = async () => ({ ok: false, error: 'link down' })
  const idle = () => vi.waitFor(() => expect(mirrorLaneState('remotehost')).toEqual({ running: 0, queued: 0 }), { timeout: 10_000 })
  /** Reads a fake host holds back; answering them says "no such file". */
  const held: Array<() => void> = []
  const holdingHost = () => (_cmd: string, params: { path: string }) => new Promise((resolve) => {
    held.push(() => resolve({ ok: false, error: `ENOENT: no such file or directory, open '${params.path}'` }))
  })
  /** Every held read is answered and no read of this host runs or waits any more. */
  const letGo = () => vi.waitFor(() => {
    for (const answer of held.splice(0)) answer()
    expect(mirrorLaneState('remotehost')).toEqual({ running: 0, queued: 0 })
  }, { timeout: 10_000 })

  afterEach(letGo)

  /** Whether the browsers were told (or are about to be) that this session's missed pictures may load now. */
  let emitted: ReturnType<typeof vi.spyOn>
  beforeEach(() => { emitted = vi.spyOn(bus, 'emit') })
  afterEach(() => { emitted.mockRestore() })
  const told = () => _picturesMayLoadPendingForTesting().includes(SID)
    || emitted.mock.calls.some((c) => c[0] === EventNames.PICTURES_MAY_LOAD && (c[1] as { sessionId?: string }).sessionId === SID)

  // Each call here starts ONE download. Two at once would not reach the fake host in this file:
  // the runner hands concurrent dynamic imports of a mocked module different modules (the note
  // on loadPool in src/core/hosts/remote-read-bound.ts), so the second read meets the real link.
  it('a host that says nothing does not hold the read: the same rows come back, as written', async () => {
    sendMock.mockImplementation(holdingHost())
    const rows = [...reply('see `chart.png` here'), { role: 'user', text: 'look at chart.png', timestamp: 'x', msgId: 'u1' } as SessionHistoryMessage]
    expect(await read(rows)).toBe(rows)
    // The read is back, and the host, asked behind it, still holds its answer.
    await vi.waitFor(() => expect(held.length).toBeGreaterThan(0))
    // Read again while the host is still silent: the same answer, and the host is not asked twice.
    expect(await read(rows)).toBe(rows)
    expect(readsOf(HERE)).toBe(1)
  })

  it('a name the host has no file for: the words stand, its request is a plain 404, and nobody is told', async () => {
    sendMock.mockImplementation(hostWith({}))
    const rows = [...reply('see `chart.png` here'), ...listing('chart.png')]
    expect(await read(rows)).toBe(rows)
    await vi.waitFor(() => expect(fetchRecentlyMissing('remotehost', '/tmp/chart.png')).toBe(true), { timeout: 10_000 })
    await idle()
    // The host was asked (that is how it is known), each guess once.
    expect(readsOf(HERE)).toBe(1)
    expect(readsOf('/tmp/chart.png')).toBe(1)
    // The strip's request: no such file, said without asking the host again.
    expect((await getHostImage(HERE, SID)).status).toBe(404)
    expect(readsOf(HERE)).toBe(1)
    expect(told()).toBe(false)
    // Other rows that name the same file ask nothing: the host's answer is still fresh.
    sendMock.mockClear()
    const later = reply('again chart.png', { msgId: 'a3' })
    expect(await read(later)).toBe(later)
    expect(sendMock).not.toHaveBeenCalled()
  })

  it('a file the host has: the row keeps its words, the request waits for the bytes, and the browsers are told', async () => {
    sendMock.mockImplementation(hostWith({ [HERE]: PNG }, 100))
    const rows = [...reply('see `chart.png` now'), ...listing('chart.png')]
    expect(await read(rows)).toBe(rows)
    expect(fs.existsSync(slot)).toBe(false)
    const res = await getHostImage(HERE, SID)
    expect(res.status).toBe(200)
    expect(Buffer.from(await res.arrayBuffer()).equals(PNG)).toBe(true)
    expect(readsOf(HERE)).toBe(1)
    // A picture of the session came: a request for one that failed earlier is worth repeating.
    await vi.waitFor(() => expect(told()).toBe(true), { timeout: 10_000 })
    // The file is here, and a browser's rows read as written still, new rows too.
    expect(await read(rows)).toBe(rows)
    const later = reply('again chart.png', { msgId: 'a3' })
    expect(await read(later)).toBe(later)
    // Only the phone's snapshot names the slot, in the reply and in the tool's output.
    const [msg, tool] = await snapshotOf(rows, CWD)
    expect(msg.text).toBe(`see \`${slot}\` now`)
    expect(tool.tools![0].result).toBe(`-rw-r--r-- 1 dev staff 9 Dec 9 ${slot}`)
  })

  it('a name whose file is where a tool put it: the request for the cwd guess, by the session, has it', async () => {
    const DEEP = '/home/dev/out/deep/chart.png'
    sendMock.mockImplementation(hostWith({ [DEEP]: PNG }))
    const rows = [
      { role: 'assistant', text: '', timestamp: 'x', msgId: 'a0', tools: [{ name: 'Bash', toolUseId: 't1', input: { command: `cp ${DEEP} /srv/share/` }, result: 'ok' }] } as unknown as SessionHistoryMessage,
      ...reply('The chart is chart.png'),
    ]
    expect(await read(rows)).toBe(rows)
    const res = await getHostImage(HERE, SID)
    expect(res.status).toBe(200)
    expect(Buffer.from(await res.arrayBuffer()).equals(PNG)).toBe(true)
    expect(readsOf(DEEP)).toBe(1)
    // The cwd guess was never asked of the host: the tool's own path came first and had the file.
    expect(readsOf(HERE)).toBe(0)
  })

  it('two sessions in one folder mean two files by one name: each request finds its own', async () => {
    const OTHER = 'd0000000-0000-4477-a79c-4ea1f636bbd8'
    const DEEP = '/home/dev/out/deep/chart.png'
    const THEIRS = Buffer.from('89504e470d0a1a0a-the-other-sessions-chart')
    sendMock.mockImplementation(hostWith({ [DEEP]: PNG, [HERE]: THEIRS }))
    await read([
      { role: 'assistant', text: '', timestamp: 'x', msgId: 'a0', tools: [{ name: 'Bash', toolUseId: 't1', input: { command: `cp ${DEEP} /srv/share/` }, result: 'ok' }] } as unknown as SessionHistoryMessage,
      ...reply('The chart is chart.png'),
    ])
    await idle()
    await read(reply('Mine is chart.png', { msgId: 'b1' }), OTHER)
    await idle()
    const mine = await getHostImage(HERE, SID)
    const theirs = await getHostImage(HERE, OTHER)
    expect(Buffer.from(await mine.arrayBuffer()).equals(PNG)).toBe(true)
    expect(Buffer.from(await theirs.arrayBuffer()).equals(THEIRS)).toBe(true)
    // A request that names no session is the path as written on the host: the file under the cwd.
    const plain = await getHostImage(HERE)
    expect(Buffer.from(await plain.arrayBuffer()).equals(THEIRS)).toBe(true)
  })

  it('a host that did not answer: the request says so (503, not "no such file"), and has the picture once the host is back', async () => {
    sendMock.mockImplementation(linkDown)
    const rows = reply('see chart.png')
    expect(await read(rows)).toBe(rows)
    await vi.waitFor(() => expect(readsOf(HERE)).toBe(1), { timeout: 10_000 })
    await idle()
    // Someone is looking: the request asks the host itself, and nothing is remembered as missing.
    expect((await getHostImage(HERE, SID)).status).toBe(503)
    expect(readsOf(HERE)).toBe(2)
    expect(fetchRecentlyMissing('remotehost', HERE)).toBe(false)
    expect(await read(rows)).toBe(rows)
    sendMock.mockImplementation(hostWith({ [HERE]: PNG }))
    const res = await getHostImage(HERE, SID)
    expect(res.status).toBe(200)
    expect(Buffer.from(await res.arrayBuffer()).equals(PNG)).toBe(true)
  })

  it('a host that was away when the reply streamed: the stream\'s ask counts, so the picture is asked for again', async () => {
    sendMock.mockImplementation(linkDown)
    _setPictureRetryForTesting(0)
    makeManager().processInbound('see chart.png', SID, CWD)
    await vi.waitFor(() => expect(readsOf(HERE)).toBe(1), { timeout: 10_000 })
    await idle()
    // The host did not answer: the browsers are told when the next ask is due.
    await vi.waitFor(() => expect(told()).toBe(true))
    expect((await getHostImage(HERE, SID)).status).toBe(503)
  })

  it('a wait between two asks of a silent host: a read of other rows inside it asks nothing', async () => {
    // (The default wait: 30 s.)
    sendMock.mockImplementation(linkDown)
    await read(reply('see chart.png'))
    await vi.waitFor(() => expect(readsOf(HERE)).toBe(1), { timeout: 10_000 })
    await idle()
    const later = reply('again chart.png', { msgId: 'a3' })
    expect(await read(later)).toBe(later)
    expect(mirrorLaneState('remotehost')).toEqual({ running: 0, queued: 0 })
    expect(readsOf(HERE)).toBe(1)
  })

  it('the phone\'s snapshot read takes no later correction: it alone gives the host a moment, and has the picture in its answer', async () => {
    sendMock.mockImplementation(hostWith({ [HERE]: PNG }, 100))
    const [msg] = await snapshotOf(reply('see chart.png'), CWD)
    expect(msg.text).toBe(`see ${slot}`)
  })

  it('the snapshot read waits for a fetch a browser\'s read started before it, too', async () => {
    sendMock.mockImplementation(hostWith({ [HERE]: PNG }, 150))
    const rows = reply('see chart.png')
    // The browser's read: back at once, as written.
    expect(await read(rows)).toBe(rows)
    // The phone's read of the same rows a moment later: nothing left for it to start.
    const [msg] = await snapshotOf(rows, CWD)
    expect(msg.text).toBe(`see ${slot}`)
    expect(readsOf(HERE)).toBe(1)
    // Each kind of reader keeps its own answer for the same rows.
    expect(await read(rows)).toBe(rows)
  })

  it('a host slower than the snapshot\'s moment: the snapshot reads the slot, and its picture request waits for the bytes', async () => {
    sendMock.mockImplementation(hostWith({ [HERE]: PNG }, 400))
    const rows = reply('see chart.png')
    const [slow] = await rewriteHistoryRemoteImages(rows, 'remotehost', SID, CWD, { snapshotWaitMs: 20 })
    expect(slow.text).toBe(`see ${slot}`)
    const res = await getImage(slot)
    expect(res.status).toBe(200)
    expect(Buffer.from(await res.arrayBuffer()).equals(PNG)).toBe(true)
  })

  it('a slot named by a row an older build or a snapshot read, its file never fetched: the request gets it by the plan', async () => {
    sendMock.mockImplementation(linkDown)
    await read(reply('see chart.png'))
    await vi.waitFor(() => expect(readsOf(HERE)).toBe(1), { timeout: 10_000 })
    await idle()
    expect((await getImage(slot)).status).toBe(503)
    sendMock.mockImplementation(hostWith({ [HERE]: PNG }))
    const res = await getImage(slot)
    expect(res.status).toBe(200)
    expect(Buffer.from(await res.arrayBuffer()).equals(PNG)).toBe(true)
    // The slot's own path was never asked of the host.
    expect(readsOf(slot)).toBe(0)
  })

  it('the live stream says the name as the agent wrote it, before and after its file is here', async () => {
    sendMock.mockImplementation(hostWith({ [HERE]: PNG }))
    const first = makeManager()
    expect(first.processInbound('see chart.png', SID, CWD)).toBe('see chart.png')
    await vi.waitFor(() => expect(fs.existsSync(slot)).toBe(true))
    // The stream's fetch is the plan's: the browsers are told the picture came (a request that
    // ran out of time waiting for a slow host is repeated then).
    await vi.waitFor(() => expect(told()).toBe(true))
    expect(first.processInbound('see chart.png', SID, CWD)).toBe('see chart.png')
    expect(makeManager().processInbound('see chart.png', SID, CWD)).toBe('see chart.png')
    // The strip's request while the reply streams: answered from the slot the stream filled.
    expect((await getHostImage(HERE, SID)).status).toBe(200)
    // A name the host has no file for: as written, and not asked for again once the host said so.
    const gone = `${CWD}/missing.png`
    expect(makeManager().processInbound('and missing.png', SID, CWD)).toBe('and missing.png')
    await vi.waitFor(() => expect(fetchRecentlyMissing('remotehost', gone)).toBe(true))
    expect(makeManager().processInbound('and missing.png', SID, CWD)).toBe('and missing.png')
    expect(readsOf(gone)).toBe(1)
    expect(readsOf(HERE)).toBe(1)
  })
})
