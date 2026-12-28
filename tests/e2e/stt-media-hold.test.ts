/**
 * Voice input's media hold through a REAL server: the route, the setting in config.yaml,
 * and the `stt:media-hold` broadcast a page playing Walnut's own music listens to. Also who
 * has a microphone open for dictation (src/core/stt/open-mics.ts): the `stt:dictation-mics`
 * broadcast and the GET a voice conversation in a window stands aside by, whatever the setting says.
 * The player is a stub (no sound, no osascript): _setMediaControllerForTest.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest'
import type { Server as HttpServer } from 'node:http'
import fs from 'node:fs/promises'
import { WebSocket } from 'ws'

// The server's own recorder is ffmpeg on the machine's microphone: stood in for by one whose end the test decides.
const recorder = vi.hoisted(() => ({ exit: null as null | (() => void), recording: false }))
vi.mock('../../src/core/stt/mic-record.js', async (original) => ({
  ...(await original<typeof import('../../src/core/stt/mic-record.js')>()),
  isMicRecording: () => recorder.recording,
  startMicRecording: async () => {
    recorder.recording = true
    return { startedAt: Date.now(), exited: new Promise<void>((resolve) => { recorder.exit = resolve }) }
  },
}))

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { _setMediaControllerForTest, fakeMediaController } from '../../src/core/stt/media-hold-runtime.js'
import { getConfig, updateConfig } from '../../src/core/config-manager.js'
import { createDevice } from '../../src/core/device-auth.js'

let server: HttpServer
let port: number
let ws: WebSocket
const frames: Array<{ name?: string; data?: unknown }> = []
let fake = fakeMediaController()
/** A signed-in device that is not this machine: a paired phone, reaching the server through a proxy. */
let phone: Record<string, string>
const NOT_SIGNED_IN = { 'X-Forwarded-For': '203.0.113.9' }

async function post(body: unknown) {
  const r = await fetch(`http://localhost:${port}/api/stt/media-hold`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  })
  return { status: r.status, data: await r.json() as Record<string, unknown> }
}

async function waitFor<T>(probe: () => T | undefined, ms = 5_000): Promise<T> {
  const deadline = Date.now() + ms
  for (;;) {
    const hit = probe()
    if (hit !== undefined) return hit
    if (Date.now() > deadline) throw new Error('timed out')
    await new Promise((r) => setTimeout(r, 20))
  }
}

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  server = await startServer({ port: 0, dev: true })
  const addr = server.address()
  port = typeof addr === 'object' && addr ? addr.port : 0
  phone = { 'X-Forwarded-For': '203.0.113.9', Authorization: `Bearer ${(await createDevice('media-hold-test-phone')).token}` }
  ws = new WebSocket(`ws://localhost:${port}/ws`)
  ws.on('message', (raw) => { try { frames.push(JSON.parse(raw.toString())) } catch { /* ignore */ } })
  await new Promise<void>((resolve, reject) => { ws.once('open', () => resolve()); ws.once('error', reject) })
}, 60_000)

beforeEach(async () => {
  fake = fakeMediaController()
  _setMediaControllerForTest(fake.controller)
  frames.length = 0
  await updateConfig({ stt: { ...(await getConfig()).stt, pause_media: undefined } })
})

afterAll(async () => {
  _setMediaControllerForTest(undefined)
  ws?.close()
  await stopServer()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
})

describe('POST /api/stt/media-hold', () => {
  it('default on: hold pauses, the page hears it, release plays the same player again', async () => {
    const held = await post({ id: 'web-e2e00001', action: 'hold', source: 'mic' })
    expect(held.data).toMatchObject({ enabled: true, active: true, paused: ['Fake Player'] })
    expect(fake.state.playing).toBe(false)
    await waitFor(() => frames.find((f) => f.name === 'stt:media-hold' && (f.data as { active?: boolean }).active === true))

    const released = await post({ id: 'web-e2e00001', action: 'release' })
    expect(released.data).toMatchObject({ active: false, paused: [] })
    expect(fake.calls).toEqual(['pause', 'resume'])
    expect(fake.state.playing).toBe(true)
    await waitFor(() => frames.find((f) => f.name === 'stt:media-hold' && (f.data as { active?: boolean }).active === false))
  })

  it('turned off in config: neither a pause nor a resume, and no broadcast', async () => {
    await updateConfig({ stt: { ...(await getConfig()).stt, pause_media: false } })
    const held = await post({ id: 'web-e2e00002', action: 'hold', source: 'mic' })
    expect(held.data).toMatchObject({ enabled: false, active: false })
    await post({ id: 'web-e2e00002', action: 'release' })
    expect(fake.calls).toEqual([])
    expect(fake.state.playing).toBe(true)
    await new Promise((r) => setTimeout(r, 200))
    expect(frames.some((f) => f.name === 'stt:media-hold')).toBe(false)
  })

  it('a page closing sends its release as text/plain (sendBeacon) and it still lands', async () => {
    await post({ id: 'web-e2e00003', action: 'hold', source: 'mic' })
    const r = await fetch(`http://localhost:${port}/api/stt/media-hold`, {
      method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify({ id: 'web-e2e00003', action: 'release' }),
    })
    expect(r.status).toBe(200)
    expect(fake.state.playing).toBe(true)
  })

  it('a signed-in device that is not this machine holds nothing', async () => {
    const r = await fetch(`http://localhost:${port}/api/stt/media-hold`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...phone },
      body: JSON.stringify({ id: 'web-e2e00004', action: 'hold' }),
    })
    expect(r.status).toBe(200)
    expect(await r.json()).toMatchObject({ otherDevice: true, active: false })
    expect(fake.calls).toEqual([])
  })

  it('a caller that is not this machine and not signed in is refused', async () => {
    const r = await fetch(`http://localhost:${port}/api/stt/media-hold`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...NOT_SIGNED_IN },
      body: JSON.stringify({ id: 'web-e2e00004', action: 'hold' }),
    })
    expect(r.status).toBe(401)
    expect(fake.calls).toEqual([])
  })

  it('a signed-in device that is not this machine cannot end a hold of this machine', async () => {
    await post({ id: 'mac-dictation-e2e0007', action: 'hold', source: 'mac-dictation' })
    const r = await fetch(`http://localhost:${port}/api/stt/media-hold`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...phone },
      body: JSON.stringify({ id: 'mac-dictation-e2e0007', action: 'release' }),
    })
    expect(r.status).toBe(200)
    expect(await r.json()).toMatchObject({ otherDevice: true, active: true })
    expect(await get()).toMatchObject({ active: true, dictating: [{ id: 'mac-dictation-e2e0007', source: 'mac-dictation' }] })
    expect(fake.state.playing).toBe(false)
    // Its owner, on this machine, still ends it.
    expect((await post({ id: 'mac-dictation-e2e0007', action: 'release' })).data).toMatchObject({ active: false })
    expect(await get()).toMatchObject({ dictating: [] })
  })

  it('refuses a bad id or action', async () => {
    expect((await post({ id: 'x', action: 'hold' })).status).toBe(400)
    expect((await post({ id: 'web-e2e00005', action: 'toggle' })).status).toBe(400)
  })

  it('the Settings switch round trip: PUT /api/config stt.pause_media false turns the hold off', async () => {
    const put = await fetch(`http://localhost:${port}/api/config`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json', Origin: `http://localhost:${port}` },
      body: JSON.stringify({ stt: { pause_media: false } }),
    })
    expect(put.status).toBe(200)
    const read = await (await fetch(`http://localhost:${port}/api/config`)).json() as { config: { stt?: { pause_media?: boolean } } }
    expect(read.config.stt?.pause_media).toBe(false)
    expect((await post({ id: 'web-e2e00006', action: 'hold' })).data).toMatchObject({ enabled: false, active: false })
    expect(fake.calls).toEqual([])
    await post({ id: 'web-e2e00006', action: 'release' })
  })
})

/** How many microphones the windows were last told are open for dictation. */
const toldOpen = () => {
  const last = [...frames].reverse().find((f) => f.name === 'stt:dictation-mics')
  return last ? (last.data as { open: number }).open : undefined
}
async function get(headers: Record<string, string> = {}) {
  return (await fetch(`http://localhost:${port}/api/stt/media-hold`, { headers })).json() as Promise<Record<string, unknown>>
}

describe('who has a microphone open for dictation', () => {
  it.each([['on', undefined], ['off', false]] as const)("the Mac's dictation key, the music setting %s: the windows are told when it goes down and when it is let go", async (_name, setting) => {
    await updateConfig({ stt: { ...(await getConfig()).stt, pause_media: setting } })
    const id = `mac-dictation-e2e${setting === false ? 'off' : 'on'}0001`
    // What the Mac app's helper sends (desktop/GlobalDictation.swift postMediaHold).
    await post({ id, action: 'hold', source: 'mac-dictation' })
    await waitFor(() => (toldOpen() === 1 ? true : undefined))
    expect(await get()).toMatchObject({ thisMachine: true, dictating: [{ id, source: 'mac-dictation' }] })

    await post({ id, action: 'release', source: 'mac-dictation' })
    await waitFor(() => (toldOpen() === 0 ? true : undefined))
    expect(await get()).toMatchObject({ thisMachine: true, dictating: [] })
    // Every window hears the event, on any machine: it names no hold.
    expect(JSON.stringify(frames.filter((f) => f.name === 'stt:dictation-mics'))).not.toContain(id)
  })

  it("a voice conversation's own microphone is not a dictation: the windows are told nothing", async () => {
    await post({ id: 'web-e2evoice001', action: 'hold', source: 'voice-conversation' })
    expect(await get()).toMatchObject({ thisMachine: true, dictating: [] })
    await post({ id: 'web-e2evoice001', action: 'release' })
    await new Promise((r) => setTimeout(r, 200))
    expect(frames.some((f) => f.name === 'stt:dictation-mics')).toBe(false)
  })

  it('a signed-in device that is not this machine is not told which microphones are open here', async () => {
    await post({ id: 'web-e2eother001', action: 'hold', source: 'mic' })
    const r = await fetch(`http://localhost:${port}/api/stt/media-hold`, { headers: phone })
    expect(r.status).toBe(200)
    const body = await r.json() as Record<string, unknown>
    expect(body.thisMachine).toBe(false)
    expect(body).not.toHaveProperty('dictating')
    expect(body).not.toHaveProperty('micsKnownMs')
    expect(JSON.stringify(body)).not.toContain('web-e2eother001')
    expect((await fetch(`http://localhost:${port}/api/stt/media-hold`, { headers: NOT_SIGNED_IN })).status).toBe(401)
    await post({ id: 'web-e2eother001', action: 'release' })
  })

  it('says how long it has listened, for a window that reconnects to a server that restarted', async () => {
    const before = (await get()).micsKnownMs as number
    expect(before).toBeGreaterThanOrEqual(0)
    await new Promise((r) => setTimeout(r, 120))
    expect((await get()).micsKnownMs as number).toBeGreaterThan(before)
  })

  it("the server's own recorder: its microphone counts while it records, and is let go when the recorder ends by itself", async () => {
    const started = await fetch(`http://localhost:${port}/api/stt/dictation/start`, { method: 'POST' })
    expect(started.status).toBe(200)
    await waitFor(() => (toldOpen() === 1 ? true : undefined))
    expect(await get()).toMatchObject({ dictating: [{ source: 'server-mic' }] })
    // ffmpeg dies, or the cap ends it: nobody calls the stop.
    recorder.exit!()
    await waitFor(() => (toldOpen() === 0 ? true : undefined))
    expect(await get()).toMatchObject({ active: false, dictating: [] })
    recorder.recording = false
  })
})
