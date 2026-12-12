/**
 * On a cloud companion, the phone's picture request says "the host has not answered" beside its
 * 404 only when the host that may have the file did not answer, and the phones are told when
 * that host's bridge is back.
 *
 * The companion reads a session's picture over the bridge of the session's host, then of the
 * primary. A host whose bridge is down, or whose answer never came, has not said whether it has
 * the file: the 404 carries `X-Walnut-Retry: host-away` and the phone asks again. A host that
 * answered "no such file" is final, whatever the primary's bridge is doing.
 *
 * Through the real route over real HTTP; only the bridge and the session list are doubles.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-media-cloud-host-away', { CLOUD_MODE: true }))

const { bridgeRequestMock, emitSseMock, connected } = vi.hoisted(() => ({
  bridgeRequestMock: vi.fn(),
  emitSseMock: vi.fn(),
  connected: new Set<string>(),
}))
vi.mock('../../../src/web/ws/bridge-registry.js', () => ({
  bridgeRequest: bridgeRequestMock,
  bridgeForHost: (host: string) => ({ connected: connected.has(host) }),
  setMobileEventHandler: () => {},
  addBridgeConnectedHandler: () => () => {},
}))
vi.mock('../../../src/core/session-projection.js', () => ({
  readSessionProjection: async () => ({ sessions: [{ id: 'sess-on-devbox', host: 'devbox' }, { id: 'sess-on-primary', host: '' }] }),
}))
vi.mock('../../../src/web/sse-channels.js', async (original) => ({
  ...(await original<typeof import('../../../src/web/sse-channels.js')>()),
  emitSse: emitSseMock,
}))

import express from 'express'
import request from 'supertest'
import { mediaV1Router } from '../../../src/web/routes/media-v1.js'
import { tellPicturesMayLoadOnBridge } from '../../../src/web/routes/events-v1.js'

const app = express()
app.use('/api/v1', mediaV1Router)

const SHOT = '/home/dev/shots/chart.png'
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 7, 7, 7])
const get = (p: string, session?: string) =>
  request(app).get(`/api/v1/media?path=${encodeURIComponent(p)}${session ? `&session=${session}` : ''}`)
/** What each host's bridge answers to a read (a function may throw: the request ran out of time). */
function hosts(answers: Record<string, () => unknown>) {
  bridgeRequestMock.mockImplementation(async (host: string) => {
    const answer = answers[host]
    if (!answer) throw new Error(`No live bridge for host: ${host}`)
    return answer()
  })
}
const noSuchFile = () => ({ ok: false, error: `fs.readImage failed: ENOENT: no such file or directory, open '${SHOT}' (ENOENT)` })
const frames = () => emitSseMock.mock.calls.filter((c) => c[1] === 'pictures-may-load').map((c) => c[2])

beforeEach(() => {
  bridgeRequestMock.mockReset()
  emitSseMock.mockReset()
  connected.clear()
  // (What an earlier case left owed is told and forgotten.)
  for (const host of ['devbox', '__local__']) tellPicturesMayLoadOnBridge(host)
  emitSseMock.mockReset()
})

describe('the session\'s host has not answered', () => {
  it('its bridge is down: the 404 it always was, marked; the phones are told once when the bridge is back', async () => {
    connected.add('__local__')
    hosts({ __local__: noSuchFile })
    const res = await get(SHOT, 'sess-on-devbox')
    expect(res.status).toBe(404)
    expect(res.body).toEqual({ error: { code: 'not_found', message: 'Image not found' } })
    expect(res.headers['x-walnut-retry']).toBe('host-away')

    // Another host's bridge coming back says nothing about this one's pictures.
    tellPicturesMayLoadOnBridge('__local__')
    expect(frames()).toEqual([])
    tellPicturesMayLoadOnBridge('devbox')
    expect(frames()).toEqual([{ session_id: 'sess-on-devbox' }])
    tellPicturesMayLoadOnBridge('devbox')
    expect(frames()).toHaveLength(1)

    connected.add('devbox')
    hosts({ devbox: () => ({ ok: true, data: PNG.toString('base64') }) })
    const again = await get(SHOT, 'sess-on-devbox')
    expect(again.status).toBe(200)
    expect(again.headers['x-walnut-retry']).toBeUndefined()
  })

  it('its bridge is up and the read ran out of time: marked', async () => {
    connected.add('devbox').add('__local__')
    hosts({ devbox: () => { throw new Error('bridge request timed out after 20000ms') }, __local__: noSuchFile })
    const res = await get('/home/dev/shots/slow.png', 'sess-on-devbox')
    expect(res.status).toBe(404)
    expect(res.headers['x-walnut-retry']).toBe('host-away')
  })

  it('a session of the primary while the primary is off the bridge: marked, told when it is back', async () => {
    const res = await get('/Users/someone/shots/own.png', 'sess-on-primary')
    expect(res.status).toBe(404)
    expect(res.headers['x-walnut-retry']).toBe('host-away')
    tellPicturesMayLoadOnBridge('__local__')
    expect(frames()).toEqual([{ session_id: 'sess-on-primary' }])
  })
})

describe('the session\'s host answered that it has no such file', () => {
  it('a plain 404, whatever the primary\'s bridge is doing, and nobody is told later', async () => {
    connected.add('devbox')
    hosts({ devbox: noSuchFile })
    const res = await get('/home/dev/shots/gone.png', 'sess-on-devbox')
    expect(res.status).toBe(404)
    expect(res.headers['x-walnut-retry']).toBeUndefined()
    tellPicturesMayLoadOnBridge('devbox')
    tellPicturesMayLoadOnBridge('__local__')
    expect(frames()).toEqual([])
  })

  it('a file error by its code alone reads as the host\'s own no', async () => {
    connected.add('devbox').add('__local__')
    hosts({ devbox: () => ({ ok: false, error: 'not found (ENOENT)' }), __local__: noSuchFile })
    const res = await get('/home/dev/shots/gone-too.png', 'sess-on-devbox')
    expect(res.status).toBe(404)
    expect(res.headers['x-walnut-retry']).toBeUndefined()
  })
})
