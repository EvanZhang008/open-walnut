/**
 * Voice mode through the companion while the Mac sleeps, talking to a session its host runs
 * (src/web/routes/voice-v1.ts, src/core/session-channel/companion-host-ops.ts): an answer beside the
 * running step comes from that host, and where a reading was cut is told with the next words, which no
 * Mac prepares. Until 2026-12-30 the companion looked for the session in itself: every such answer was
 * nothing, and the cut stayed on the companion.
 *
 * Real here: the forward, the routes, the listener's view of the host. Stand-ins: the bridge (a Mac that
 * answers a ping or not) and the host's end of the link. The host's own part: tests/core/sessions/voice-aside.test.ts;
 * every piece real: tests/e2e/voice-mac-asleep-e2e.test.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-voice-mac-asleep', { CLOUD_MODE: true }))

const k = vi.hoisted(() => ({ heardAt: 0, awake: false }))
vi.mock('../../../src/web/ws/bridge-registry.js', async (orig) => ({
  ...(await orig<object>()),
  bridgeRequest: async (host: string, cmd: string) => {
    if (cmd === 'ping' && host === '__local__' && k.awake) { k.heardAt = Date.now(); return { ok: true } }
    throw new Error('timed out')
  },
  bridgeForHost: () => ({ connected: true }), bridgeLastInbound: () => k.heardAt, bridgeHeardAt: () => k.heardAt,
}))
const SID = 'voice-asleep-1'
vi.mock('../../../src/core/session-projection.js', async (orig) => ({
  ...(await orig<object>()),
  readSessionProjection: async () => ({ version: 1, exportedAt: new Date().toISOString(), sessions: [{ id: SID, host: 'devbox', judge: 'host', process_status: 'running', started_at: '', last_active_at: '', message_count: 1, cwd: '/w' }] }),
}))
// Its heartbeat came seconds ago: only a ping tells that the Mac sleeps.
vi.mock('../../../src/core/leader/backup-leader.js', async (orig) => ({
  ...(await orig<object>()),
  getBackupLeader: async () => ({ status: () => ({ leading: [], primaryLastSeenAt: Date.now() - 2_000, takeoverMs: 60_000 }) }),
}))

import http from 'node:http'
import type { AddressInfo } from 'node:net'
import express from 'express'
import request from 'supertest'
import { voiceV1Router } from '../../../src/web/routes/voice-v1.js'
import { createV1Forward, type CallOutcome } from '../../../src/web/v1-forward/proxy.js'
import { sttV1Router } from '../../../src/web/routes/stt-v1.js'
import { macAnswersNow, _resetMacHeardForTesting } from '../../../src/core/leader/mac-heard.js'
import { asideViaHost, hostRoute, sendViaHost } from '../../../src/core/session-channel/companion-host-ops.js'
import { _resetCompanionListenerForTesting, attachHostListener } from '../../../src/core/session-channel/companion-listener.js'
import { _resetVoiceCutsForTesting, pendingVoiceCut } from '../../../src/core/sessions/voice-cut.js'
import { applyVoiceReply } from '../../../src/core/sessions/voice-reply.js'
import { hintKindsIn, parseHinted } from '../../../src/core/hints/hint-format.js'

const toMac: string[] = []
const forward = createV1Forward({
  now: () => Date.now(), enabled: () => true, answersNow: macAnswersNow,
  primary: async () => ({ bridge: true, heard: true, lastSeenAt: Date.now() - 2_000, leading: 0, backupAllowed: true, takeoverMs: 60_000 }),
  call: async (params): Promise<CallOutcome> => {
    toMac.push(String(params.url))
    const data = Buffer.from(JSON.stringify({ words: 'From the Mac.' }))
    return { ok: true, result: { status: 200, headers: { 'content-type': 'application/json' }, size: data.byteLength, data: data.toString('base64') } }
  },
})
const app = express()
app.use(express.json())
app.use('/api/v1', forward.middleware)
app.use('/api/v1', voiceV1Router)
app.use('/api/v1', sttV1Router)

type Call = { member?: string; args?: Array<Record<string, unknown>>; message?: string }
const calls: Call[] = []
/** What the host answers a call with; null: not yet. */
let answer: (c: Call) => { status: number; body: unknown } | null
async function linkHost(): Promise<void> {
  const h = attachHostListener('devbox', 'ab'.repeat(16), {
    send: (text: string) => {
      const f = JSON.parse(text) as { id?: string; path?: string; body?: Call }
      if (!f.path) return
      calls.push(f.body!)
      const r = answer(f.body!)
      if (r) setImmediate(() => h.onText(JSON.stringify({ ch: 'door', op: 'reply', id: f.id, ...r })))
    },
    close: () => {},
  })
  h.onText(JSON.stringify({ ch: 'sf', op: 'rows', rows: [{ claudeSessionId: SID, judge: 'host', host: 'devbox', process_status: 'running', startedAt: '', lastActiveAt: '' }], upTo: 1, rowsAt: 1, logId: 'L' }))
  await h.idle()
}
const said = (value: unknown) => ({ status: 200, body: { ok: true, value } })
const aside = (body: Record<string, unknown> = {}) => request(app).post(`/api/v1/sessions/${SID}/voice/aside`).send({ text: 'Where are you?', messageId: 'qm-mobile-v1', ...body })
const cut = (body: Record<string, unknown>) => request(app).post(`/api/v1/sessions/${SID}/voice/cut`).send(body)

beforeEach(async () => {
  _resetCompanionListenerForTesting(); _resetMacHeardForTesting(50); _resetVoiceCutsForTesting()
  calls.length = 0; toMac.length = 0; k.awake = false; k.heardAt = Date.now() - 10_000
  answer = () => said({ words: 'The second part is running.' })
  await linkHost()
})
afterEach(() => { _resetCompanionListenerForTesting() })

describe('an answer beside the running step, the Mac asleep', () => {
  it('the host that runs the session answers beside its step', async () => {
    const r = await aside({ unsaid: 'qm-mobile-v0' })
    expect(r.body).toEqual({ words: 'The second part is running.' })
    expect(calls).toEqual([expect.objectContaining({ member: 'answerVoiceAside', sid: SID, args: [{ id: 'qm-mobile-v1', words: 'Where are you?', unsaid: 'qm-mobile-v0' }] })])
    expect(toMac).toEqual([])
  })

  it('an awake Mac answers it as before', async () => {
    k.awake = true
    expect((await aside()).body).toEqual({ words: 'From the Mac.' })
    expect(calls).toEqual([])
  })

  it('a host of an older Walnut, or one with nothing to say: no words, so the step\'s end answers', async () => {
    answer = () => ({ status: 403, body: { ok: false, error: 'not_callable' } })
    expect((await aside()).body).toEqual({ words: null, why: 'failed' })
    answer = () => said({ why: 'read' })
    expect((await aside()).body).toEqual({ words: null, why: 'read' })
  })

  it('the page gone: the host is told, and what nobody heard rides the next words', async () => {
    let first!: () => void
    const asked = new Promise<void>((r) => { first = r })
    let release!: (value: unknown) => void
    answer = (c) => { if (c.args?.[0]?.over === true) return said({ why: 'gone' }); first(); return null }
    _resetCompanionListenerForTesting()
    const h = attachHostListener('devbox', 'ab'.repeat(16), {
      send: (text: string) => {
        const f = JSON.parse(text) as { id?: string; path?: string; body?: Call }
        if (!f.path) return
        calls.push(f.body!)
        const reply = (r: { status: number; body: unknown }) => h.onText(JSON.stringify({ ch: 'door', op: 'reply', id: f.id, ...r }))
        const now = answer(f.body!)
        if (now) setImmediate(() => reply(now))
        else release = (value) => reply(said(value))
      },
      close: () => {},
    })
    h.onText(JSON.stringify({ ch: 'sf', op: 'rows', rows: [{ claudeSessionId: SID, judge: 'host', host: 'devbox', process_status: 'running', startedAt: '', lastActiveAt: '' }], upTo: 1, rowsAt: 1, logId: 'L' }))
    await h.idle()

    const server = http.createServer(app).listen(0)
    try {
      const data = JSON.stringify({ text: 'Where are you?', messageId: 'qm-mobile-v1' })
      const page = http.request({ port: (server.address() as AddressInfo).port, method: 'POST', path: `/api/v1/sessions/${SID}/voice/aside`, headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } })
      page.on('error', () => {})
      page.end(data)
      await asked
      page.destroy()
      await vi.waitFor(() => expect(calls.at(-1)?.args).toEqual([{ id: 'qm-mobile-v1', words: 'Where are you?', over: true }]))
      release({ why: 'gone', unheard: 'It is running.' })
      await vi.waitFor(() => expect(pendingVoiceCut(SID)).toMatchObject({ heard: '', unheard: 'It is running.' }))
    } finally { server.close() }
  })

  it('the host\'s answer lost on its way: the host is told, again until it is linked, and the words are noted as unheard', async () => {
    const route = await hostRoute(SID)
    if (route.kind !== 'operated') throw new Error(`not operated: ${route.kind}`)
    let tries = 0
    answer = (c) => {
      if (c.args?.[0]?.over !== true) return null
      return ++tries < 3 ? { status: 503, body: { ok: false, error: 'busy' } } : said({ why: 'gone', unheard: 'It is running.' })
    }
    const end = await asideViaHost(route.t, { id: 'qm-mobile-v3', words: 'Where are you?' }, new AbortController().signal, 30, 5)
    expect(end).toEqual({ why: 'failed' })
    await vi.waitFor(() => expect(pendingVoiceCut(SID)).toMatchObject({ heard: '', unheard: 'It is running.' }))
    expect(tries).toBe(3)
  })
})

it('a take that begins warms this box\'s own engine, never a sleeping Mac\'s', async () => {
  const warm = () => request(app).post('/api/v1/stt/warmup').send({})
  expect((await warm()).headers['x-walnut-answered-by']).toBe('companion')
  expect(toMac).toEqual([])
  k.awake = true
  _resetMacHeardForTesting(50)
  await warm()
  expect(toMac).toEqual(['/api/v1/stt/warmup'])
})

describe('a cut reading, the Mac asleep', () => {
  const next = async (text: string, messageId = 'qm-mobile-v2') => {
    const route = await hostRoute(SID)
    if (route.kind !== 'operated') throw new Error(`not operated: ${route.kind}`)
    return sendViaHost(route.t, { text: applyVoiceReply(text), messageId, timeoutMs: 1_000, card: undefined })
  }

  it('is told once, with the next words the host takes, in front of voice mode\'s own block', async () => {
    expect((await cut({ heard: 'The harbour lights', unheard: 'were out' })).status).toBe(200)
    expect(toMac).toEqual([])
    // The host not there: the words did not go, so the cut is still to tell.
    answer = () => ({ status: 503, body: { ok: false, error: 'busy' } })
    expect((await next('Go on')).status).toBe(503)
    answer = () => ({ status: 200, body: { ok: true } })
    expect((await next('Go on')).status).toBe(202)
    const told = calls.at(-1)!.message!
    expect(hintKindsIn(told)).toEqual(['voice-interrupted', 'voice-reply'])
    expect(told).toContain('The harbour lights')
    expect(parseHinted(told).text.trim()).toBe('Go on')
    expect((await next('And then?', 'qm-mobile-v4')).status).toBe(202)
    expect(hintKindsIn(calls.at(-1)!.message!)).toEqual(['voice-reply'])
  })
})
