/**
 * A row read before its picture came gets the picture with no reopen, in every reader.
 *
 * A history read never waits for a session's host, and a row a browser reads keeps the words its
 * writer wrote, always: the end of a transcript, an older page, a fork's ancestors, a subagent's
 * view, a row with no id, a user's row. Until 2026-12-11 the read put a mirror slot in the text
 * once the file was here, and a row read before that showed its picture only after the
 * conversation was opened again (for the transcript's end a pushed update replaced the row, which
 * redrew the reply). Now the browser draws the picture from the words: it asks /api/local-image
 * for the path as written, on the session's host, and that request is answered from the plan the
 * read made (src/core/planned-pictures.ts): the file here, the fetch on its way, or a fetch it
 * starts with every host path the read guessed.
 *
 * And a path the host has no file for is never turned into a slot nothing can fill: the same
 * day, a peer's message quoted a path of its own machine, the row read a mirror slot, and the
 * chat drew a broken image over an address the row's writer never wrote.
 *
 * Through the real rewrite and the real route over real HTTP; only the host's link is a double.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import express from 'express'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-picture-request'))

const sendMock = vi.fn()
vi.mock('../../../src/providers/daemon-connection.js', () => ({
  getDaemonConnection: async () => ({ send: sendMock }),
}))
vi.mock('../../../src/core/config-manager.js', () => ({
  getConfig: async () => ({ hosts: { remotehost: { hostname: 'remote.example.com', user: 'admin' } } }),
}))
vi.mock('../../../src/core/session-tracker.js', () => ({
  getSessionByClaudeId: async () => ({ host: 'remotehost' }),
}))

import { WALNUT_HOME, REMOTE_IMAGES_DIR } from '../../../src/constants.js'
import { localImageRouter } from '../../../src/web/routes/local-image.js'
import { mediaV1Router } from '../../../src/web/routes/media-v1.js'
import { rewriteHistoryRemoteImages } from '../../../src/core/session-history.js'
import { localImageSrc } from '../../../web/src/utils/agent-text-source'
import type { SessionHistoryMessage } from '../../../src/core/session-history.js'
import { _dropPicturesMayLoadForTesting, _picturesMayLoadPendingForTesting, _resetPlannedPicturesForTesting, hostAnswersAgain, plannedPictureFor } from '../../../src/core/planned-pictures.js'
import { clearFailedFetches, fetchRecentlyMissing, sessionMirrorPath, mirrorLaneState } from '../../../src/core/remote-image-mirror.js'

const SID = 'a7c1d2e3-0000-4477-a79c-4ea1f636bbd8'
const CWD = '/home/dev/work'
const PNG = Buffer.from('89504e470d0a1a0a-a-picture')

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
})

/** No read of the host runs or waits any more when a test ends (the next one counts what the host heard). */
afterEach(() => vi.waitFor(() => expect(mirrorLaneState('remotehost')).toEqual({ running: 0, queued: 0 }), { timeout: 10_000 }))

/** A host that has exactly `files`: a read of one answers its bytes after `delayMs`, of anything else ENOENT. */
function hostWith(files: Record<string, Buffer>, delayMs = 0) {
  return async (cmd: string, params: { path: string }) => {
    const bytes = files[params.path]
    if (cmd === 'fs.read' && bytes && delayMs > 0) await new Promise((r) => setTimeout(r, delayMs))
    if (cmd === 'fs.read' && bytes) return { ok: true, data: bytes.toString('base64') }
    if (cmd === 'fs.stat' && bytes) return { ok: true, exists: true, mtimeMs: 1790705024295, size: bytes.length }
    if (cmd === 'fs.stat') return { ok: true, exists: false }
    if (cmd === 'fs.read') return { ok: false, error: `ENOENT: no such file or directory, open '${params.path}'` }
    return { ok: false, error: 'unknown command' }
  }
}
const linkDown = async () => ({ ok: false, error: 'link down' })
const readsOf = (p: string) =>
  sendMock.mock.calls.filter((c) => c[0] === 'fs.read' && (c[1] as { path: string }).path === p).length

/**
 * The request the chat makes for a path a row names as written: the address the web's own
 * builder gives a strip's picture of that session, on the machine the session runs on (`''`:
 * this one, where no session is named).
 */
const getHostImage = (p: string, session = SID, host = 'remotehost') =>
  fetch(`${baseUrl}${localImageSrc(p, { images: true, ...(host ? { host } : {}), session })}`)
const idle = () => vi.waitFor(() => expect(mirrorLaneState('remotehost')).toEqual({ running: 0, queued: 0 }), { timeout: 10_000 })

const read = (rows: SessionHistoryMessage[]) => rewriteHistoryRemoteImages(rows, 'remotehost', SID, CWD)

/**
 * Every kind of row, as any reader of a session's rows gets it (they all read through the one
 * rewrite; tests/web/routes/pictures-never-dropped.test.ts lists the readers). `asked` is the
 * path the browser asks for when it draws the row as written (an absolute path as it is, a bare
 * name under the session's cwd), `onHost` where the host really has the file.
 */
const ABS = '/home/dev/shots/result.png'
const ROWS: Array<{ name: string; rows: () => SessionHistoryMessage[]; asked: string; onHost: string }> = [
  {
    name: 'a reply naming a whole path',
    rows: () => [{ role: 'assistant', text: `Saved it to ${ABS} now`, timestamp: 'x', msgId: 'a1' } as SessionHistoryMessage],
    asked: ABS, onHost: ABS,
  },
  {
    name: 'a reply naming a bare name under the session\'s cwd',
    rows: () => [{ role: 'assistant', text: 'Saved it as chart.png now', timestamp: 'x', msgId: 'a1' } as SessionHistoryMessage],
    asked: `${CWD}/chart.png`, onHost: `${CWD}/chart.png`,
  },
  {
    // The browser can only guess the cwd; the read knows where a tool wrote the file.
    name: 'a bare name whose file is where a tool put it, not under the cwd',
    rows: () => [
      { role: 'assistant', text: '', timestamp: 'x', msgId: 'a0', tools: [{ name: 'Bash', toolUseId: 't1', input: { command: 'cp /home/dev/out/deep/trend.png /srv/share/' }, result: 'ok' }] } as unknown as SessionHistoryMessage,
      { role: 'assistant', text: 'The chart is trend.png', timestamp: 'x', msgId: 'a1' } as SessionHistoryMessage,
    ],
    asked: `${CWD}/trend.png`, onHost: '/home/dev/out/deep/trend.png',
  },
  {
    name: 'a bare name whose file is in the host\'s /tmp',
    rows: () => [{ role: 'assistant', text: 'See shot.png', timestamp: 'x', msgId: 'a1' } as SessionHistoryMessage],
    asked: `${CWD}/shot.png`, onHost: '/tmp/shot.png',
  },
  {
    name: 'a tool\'s output',
    rows: () => [{ role: 'assistant', text: '', timestamp: 'x', msgId: 'a1', tools: [{ name: 'Bash', toolUseId: 't1', input: { command: 'ls' }, result: `wrote ${ABS}` }] } as unknown as SessionHistoryMessage],
    asked: ABS, onHost: ABS,
  },
  {
    name: 'a row with no id',
    rows: () => [{ role: 'assistant', text: `Saved it to ${ABS} now`, timestamp: 'x' } as SessionHistoryMessage],
    asked: ABS, onHost: ABS,
  },
  {
    name: 'a user\'s row',
    rows: () => [{ role: 'user', text: `look at ${ABS} please`, timestamp: 'x', msgId: 'u1' } as SessionHistoryMessage],
    asked: ABS, onHost: ABS,
  },
]

describe('every kind of row: its picture comes by the request for the words as written', () => {
  it.each(ROWS)('$name', async ({ rows: make, asked, onHost }) => {
    sendMock.mockImplementation(hostWith({ [onHost]: PNG }, 120))
    const rows = make()
    // The read does not wait for the host: the rows come back as written (the same array).
    expect(await read(rows)).toBe(rows)
    const slot = plannedPictureFor('remotehost', asked, SID)!.slot
    expect(fs.existsSync(slot)).toBe(false)

    // The picture the browser then draws from those words: its request waits for the fetch the
    // read started, and has the bytes. The host was read once for it.
    const res = await getHostImage(asked)
    expect(res.status).toBe(200)
    expect(Buffer.from(await res.arrayBuffer()).equals(PNG)).toBe(true)
    expect(readsOf(onHost)).toBe(1)

    // The file is here now, and every later read of the row is the words still: a reply reads
    // the same on the read before its picture came and on the one after.
    expect(fs.existsSync(slot)).toBe(true)
    expect(await read(rows)).toBe(rows)
    const again = make()
    expect(await read(again)).toBe(again)
    expect(JSON.stringify(await read(make()))).not.toContain(REMOTE_IMAGES_DIR)
    expect(readsOf(onHost)).toBe(1)
  })

  it('the request starts the fetch itself when none is on its way (the read\'s fetch failed: the host was away)', async () => {
    sendMock.mockImplementation(linkDown)
    const rows = ROWS[2]!.rows()
    expect(await read(rows)).toBe(rows)
    await idle()
    // Asked while the host is away: "the host did not answer", which is not "no such file",
    // and nothing is remembered as missing.
    expect((await getHostImage(ROWS[2]!.asked)).status).toBe(503)
    expect(fetchRecentlyMissing('remotehost', ROWS[2]!.onHost)).toBe(false)

    // The host is back. The browser asks again (web/src/utils/missed-pictures.ts), and the
    // request fetches the file with every path the read guessed, the tool's own path included.
    sendMock.mockImplementation(hostWith({ [ROWS[2]!.onHost]: PNG }))
    const res = await getHostImage(ROWS[2]!.asked)
    expect(res.status).toBe(200)
    expect(Buffer.from(await res.arrayBuffer()).equals(PNG)).toBe(true)
  })

  it('a fork shows its ancestor\'s rows: its browser asks by the fork\'s id, on the fork\'s machine, and is answered from the ancestor\'s host', async () => {
    const FORK = 'f0000000-0000-4477-a79c-4ea1f636bbd8'
    sendMock.mockImplementation(hostWith({ [ABS]: PNG, [`${CWD}/chart.png`]: PNG }))
    // The fork on its ancestor's host (the usual one), on another host, and on this machine.
    for (const shownOn of ['remotehost', 'forkhost', '']) {
      _resetPlannedPicturesForTesting()
      await fsp.rm(REMOTE_IMAGES_DIR, { recursive: true, force: true })
      sendMock.mockClear()
      // (One row, one download at a time: see the note on concurrent downloads in local-image-pending-mirror.test.ts.)
      for (const text of [`Saved ${ABS} now`, 'and chart.png']) {
        const rows = [{ role: 'assistant', text, timestamp: 'x', msgId: 'a1' } as SessionHistoryMessage]
        // The ancestor's own panel read these rows first (the same row objects, from the parse
        // cache); the fork's read of them is answered from the rows' memo and still tells the
        // plans who else asks.
        expect(await read(rows)).toBe(rows)
        await idle()
        expect(await rewriteHistoryRemoteImages(rows, 'remotehost', SID, CWD, { shownBy: { sessionId: FORK, host: shownOn } })).toBe(rows)
      }
      // (A bare name on this machine is drawn under the fork's own folder here, and names no
      // session: only whole paths of an ancestor's host are found for such a fork.)
      for (const asked of shownOn ? [ABS, `${CWD}/chart.png`] : [ABS]) {
        const res = await getHostImage(asked, FORK, shownOn)
        expect(res.status, `${asked} on ${shownOn || 'this machine'}`).toBe(200)
        expect(Buffer.from(await res.arrayBuffer()).equals(PNG)).toBe(true)
      }
      // The ancestor's host was read once for each; the fork's machine was asked for nothing.
      expect(readsOf(ABS)).toBe(1)
      expect(readsOf(`${CWD}/chart.png`)).toBe(1)
    }
  })

  it('a plan that left (too many were kept) is made again by the next read of the same rows', async () => {
    sendMock.mockImplementation(hostWith({ [ROWS[2]!.onHost]: PNG }))
    const rows = ROWS[2]!.rows()
    expect(await read(rows)).toBe(rows)
    await idle()
    _resetPlannedPicturesForTesting()
    expect(plannedPictureFor('remotehost', ROWS[2]!.asked, SID)).toBeNull()
    // The rows are answered from their memo (no scan), and their pictures are planned again
    // with every guess the first read made.
    expect(await read(rows)).toBe(rows)
    expect(plannedPictureFor('remotehost', ROWS[2]!.asked, SID)?.candidates).toContain(ROWS[2]!.onHost)
    expect((await getHostImage(ROWS[2]!.asked)).status).toBe(200)
  })

  it('a host whose link is back: the sessions with a picture it never answered for are told, the others are not', async () => {
    sendMock.mockImplementation(linkDown)
    const rows = ROWS[0]!.rows()
    expect(await read(rows)).toBe(rows)
    await idle()
    // (What an earlier fetch's end told, or owes, is not what the next lines are about.)
    _dropPicturesMayLoadForTesting()

    // Another host coming back says nothing about this one's pictures.
    hostAnswersAgain('otherhost')
    expect(_picturesMayLoadPendingForTesting()).toEqual([])
    hostAnswersAgain('remotehost')
    expect(_picturesMayLoadPendingForTesting()).toEqual([SID])
    // The picture may be asked for from the start again.
    expect(plannedPictureFor('remotehost', ABS)!.retry).toEqual({ tries: 0, at: 0 })
  })

  it('a picture whose file came, and one the host said it has no file for, are news to nobody when the link is back', async () => {
    sendMock.mockImplementation(hostWith({ [ABS]: PNG }))
    await read(ROWS[0]!.rows())
    expect((await getHostImage(ABS)).status).toBe(200)
    const gone = [{ role: 'assistant', text: 'and /home/dev/shots/gone.png', timestamp: 'x', msgId: 'a2' } as SessionHistoryMessage]
    await read(gone)
    await vi.waitFor(() => expect(fetchRecentlyMissing('remotehost', '/home/dev/shots/gone.png')).toBe(true), { timeout: 10_000 })
    await idle()
    // (What an earlier fetch's end told, or owes, is not what the next lines are about.)
    _dropPicturesMayLoadForTesting()
    hostAnswersAgain('remotehost')
    expect(_picturesMayLoadPendingForTesting()).toEqual([])
  })
})

describe('a whole path the host has no file for keeps the words written', () => {
  const GONE = '/Users/dev/perf/compare.png'
  const slot = sessionMirrorPath(SID, GONE)

  it('a reply: as written on every read, never the slot; its request is a plain 404 and the host is asked once', async () => {
    sendMock.mockImplementation(hostWith({}, 80))
    const rows = [{ role: 'assistant', text: `Before and after: ${GONE}`, timestamp: 'x', msgId: 'a1' } as SessionHistoryMessage]
    expect(await read(rows)).toBe(rows)
    // The browser's request for the path as written waits for the host's answer: no such file.
    expect((await getHostImage(GONE)).status).toBe(404)
    expect(await read(rows)).toBe(rows)
    expect(fs.existsSync(slot)).toBe(false)
    expect((await getHostImage(GONE)).status).toBe(404)
    expect(readsOf(GONE)).toBe(1)
    // Other rows that name it ask nothing while the host's answer is fresh, and read as written.
    const later = [{ role: 'assistant', text: `again ${GONE}`, timestamp: 'x', msgId: 'a2' } as SessionHistoryMessage]
    expect(await read(later)).toBe(later)
    expect(readsOf(GONE)).toBe(1)
  })

  it('a peer\'s message that quotes a path of its own machine (a user\'s row): as written from the first read on', async () => {
    sendMock.mockImplementation(hostWith({}))
    const rows = [{ role: 'user', text: `Numbers are in. The comparison: ${GONE}\n\nNot done: the rest`, timestamp: 'x', msgId: 'queue-1' } as SessionHistoryMessage]
    expect(await read(rows)).toBe(rows)
    await vi.waitFor(() => expect(fetchRecentlyMissing('remotehost', GONE)).toBe(true), { timeout: 10_000 })
    expect(await read(rows)).toBe(rows)
    // The same words read for the first time by another reader (the /api/v1 history route reads
    // through the same rewrite): as written too, and the host is not asked again.
    const again = [{ ...rows[0]! } as SessionHistoryMessage]
    expect(await read(again)).toBe(again)
    expect(JSON.stringify(again)).not.toContain(REMOTE_IMAGES_DIR)
    expect(readsOf(GONE)).toBe(1)
  })
})

describe('a request for a host\'s path that no read planned (the server started since the row was read)', () => {
  const SHOT = '/home/dev/shots/after-restart.png'

  it('a host that is away: "not said yet" (503 with the reconnecting code), never "no such file"; told when the link is back, and the picture comes', async () => {
    sendMock.mockImplementation(linkDown)
    expect(plannedPictureFor('remotehost', SHOT, SID)).toBeNull()
    const res = await getHostImage(SHOT)
    expect(res.status).toBe(503)
    expect((await res.json() as { code?: string }).code).toBe('host_reconnecting')
    // The request planned it: the browser that asked is who is told.
    expect(plannedPictureFor('remotehost', SHOT, SID)?.askers).toEqual([{ host: 'remotehost', sessionId: SID }])
    await idle()
    _dropPicturesMayLoadForTesting()
    hostAnswersAgain('remotehost')
    expect(_picturesMayLoadPendingForTesting()).toEqual([SID])

    sendMock.mockImplementation(hostWith({ [SHOT]: PNG }))
    const again = await getHostImage(SHOT)
    expect(again.status).toBe(200)
    expect(Buffer.from(await again.arrayBuffer()).equals(PNG)).toBe(true)
  })

  it('a request that names no session is planned and told the same way (a picture outside a session\'s panel)', async () => {
    sendMock.mockImplementation(linkDown)
    const res = await fetch(`${baseUrl}/api/local-image?path=${encodeURIComponent(SHOT)}&host=remotehost`)
    expect(res.status).toBe(503)
    await idle()
    _dropPicturesMayLoadForTesting()
    hostAnswersAgain('remotehost')
    expect(_picturesMayLoadPendingForTesting()).toEqual([''])
  })

  it('a host that answers it has no such file: a plain 404, and the host is asked once', async () => {
    sendMock.mockImplementation(hostWith({}))
    expect((await getHostImage(SHOT)).status).toBe(404)
    expect((await getHostImage(SHOT)).status).toBe(404)
    expect(readsOf(SHOT)).toBe(1)
    await idle()
    _dropPicturesMayLoadForTesting()
    hostAnswersAgain('remotehost')
    expect(_picturesMayLoadPendingForTesting()).toEqual([])
  })

  it('the row\'s read after it finds the same file: one read of the host for the picture', async () => {
    sendMock.mockImplementation(hostWith({ [SHOT]: PNG }))
    expect((await getHostImage(SHOT)).status).toBe(200)
    const rows = [{ role: 'assistant', text: `Saved ${SHOT} now`, timestamp: 'x', msgId: 'a1' } as SessionHistoryMessage]
    expect(await read(rows)).toBe(rows)
    await idle()
    expect((await getHostImage(SHOT)).status).toBe(200)
    // The request planned it at the slot the row's read gives it: the read asked for nothing more.
    expect(plannedPictureFor('remotehost', SHOT, SID)?.slot).toBe(sessionMirrorPath(SID, SHOT))
    expect(readsOf(SHOT)).toBe(1)
  })

  it('a session id that could not be a folder name plans at the host mirror\'s place, never under a path it names', async () => {
    sendMock.mockImplementation(hostWith({ [SHOT]: PNG }))
    const res = await fetch(`${baseUrl}/api/local-image?path=${encodeURIComponent(SHOT)}&host=remotehost&session=${encodeURIComponent('../../escape')}`)
    expect(res.status).toBe(200)
    const slot = plannedPictureFor('remotehost', SHOT)?.slot ?? ''
    expect(slot.startsWith(REMOTE_IMAGES_DIR + '/remotehost/')).toBe(true)
    expect(fs.existsSync(slot)).toBe(true)
  })
})

describe('the phone asks /api/v1/media for the path as written, with the session', () => {
  const SHOT = '/home/dev/shots/on-the-phone.png'
  const getMedia = (p: string, session = SID) => fetch(`${baseUrl}/api/v1/media?path=${encodeURIComponent(p)}&session=${session}`)

  it('a host that is away: the 404 it always was, marked "the host has not answered"; the session is told when the link is back, and the picture comes', async () => {
    sendMock.mockImplementation(linkDown)
    const res = await getMedia(SHOT)
    // What an app that knows nothing of the mark reads is unchanged: the status and the body.
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: { code: 'not_found', message: 'Image not found' } })
    expect(res.headers.get('x-walnut-retry')).toBe('host-away')
    // The request planned it, at the slot a read of the row gives it: the phone's session is who is told.
    const planned = plannedPictureFor('remotehost', SHOT, SID)
    expect(planned?.slot).toBe(sessionMirrorPath(SID, SHOT))
    expect(planned?.askers).toEqual([{ host: 'remotehost', sessionId: SID }])
    await idle()
    _dropPicturesMayLoadForTesting()
    hostAnswersAgain('remotehost')
    expect(_picturesMayLoadPendingForTesting()).toEqual([SID])

    sendMock.mockImplementation(hostWith({ [SHOT]: PNG }))
    const again = await getMedia(SHOT)
    expect(again.status).toBe(200)
    expect(again.headers.get('x-walnut-retry')).toBeNull()
    expect(Buffer.from(await again.arrayBuffer()).equals(PNG)).toBe(true)
  })

  it('a host that answers it has no such file: the 404 with no mark, the host asked once, and nobody told when the link is back', async () => {
    sendMock.mockImplementation(hostWith({}))
    const res = await getMedia(SHOT)
    expect(res.status).toBe(404)
    expect(res.headers.get('x-walnut-retry')).toBeNull()
    expect((await getMedia(SHOT)).headers.get('x-walnut-retry')).toBeNull()
    expect(readsOf(SHOT)).toBe(1)
    await idle()
    _dropPicturesMayLoadForTesting()
    hostAnswersAgain('remotehost')
    expect(_picturesMayLoadPendingForTesting()).toEqual([])
  })

  it('a picture the browser already has: the phone is answered from the same copy, the host is read once', async () => {
    sendMock.mockImplementation(hostWith({ [SHOT]: PNG }))
    const rows = [{ role: 'assistant', text: `Saved ${SHOT} now`, timestamp: 'x', msgId: 'a1' } as SessionHistoryMessage]
    expect(await read(rows)).toBe(rows)
    expect((await getHostImage(SHOT)).status).toBe(200)
    const res = await getMedia(SHOT)
    expect(res.status).toBe(200)
    expect(Buffer.from(await res.arrayBuffer()).equals(PNG)).toBe(true)
    expect(readsOf(SHOT)).toBe(1)
  })

  it('a copy this server has is served while the host is away, with no mark', async () => {
    sendMock.mockImplementation(hostWith({ [SHOT]: PNG }))
    expect((await getMedia(SHOT)).status).toBe(200)
    await idle()
    sendMock.mockImplementation(linkDown)
    const res = await getMedia(SHOT)
    expect(res.status).toBe(200)
    expect(res.headers.get('x-walnut-retry')).toBeNull()
  })

  it('a picture another session\'s read planned: the phone\'s session is told too when the link is back', async () => {
    sendMock.mockImplementation(linkDown)
    const rows = [{ role: 'assistant', text: `Saved ${SHOT} now`, timestamp: 'x', msgId: 'a1' } as SessionHistoryMessage]
    expect(await rewriteHistoryRemoteImages(rows, 'remotehost', 'b8d2e3f4-0000-4477-a79c-4ea1f636bbd9', CWD)).toBe(rows)
    expect((await getMedia(SHOT)).headers.get('x-walnut-retry')).toBe('host-away')
    await idle()
    _dropPicturesMayLoadForTesting()
    hostAnswersAgain('remotehost')
    expect(_picturesMayLoadPendingForTesting().sort()).toEqual([SID, 'b8d2e3f4-0000-4477-a79c-4ea1f636bbd9'].sort())
  })

  it('a path asked with no session: no host is asked and nothing is marked', async () => {
    sendMock.mockImplementation(linkDown)
    const res = await fetch(`${baseUrl}/api/v1/media?path=${encodeURIComponent(SHOT)}`)
    expect(res.status).toBe(404)
    expect(res.headers.get('x-walnut-retry')).toBeNull()
    expect(sendMock).not.toHaveBeenCalled()
  })
})
