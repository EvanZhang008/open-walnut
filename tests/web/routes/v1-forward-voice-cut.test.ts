/**
 * A voice cut that arrives at the cloud companion (POST /api/v1/sessions/:id/voice/cut,
 * src/web/routes/voice-v1.ts): the Mac answers it like any route the companion does not keep, and
 * the companion notes it too, under the id the Mac then takes, so whichever box prepares the
 * session's next message tells the cut, and both tell it as one (src/web/v1-forward/policy.ts
 * voiceCutCallOf, proxy.ts). The harness is the one of v1-forward-proxy.test.ts: a real Express
 * app, the middleware in front of a stand-in for the companion's own route, a stand-in for the Mac.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import express from 'express'
import request from 'supertest'
import { createV1Forward, type CallOutcome, type PrimarySnapshot } from '../../../src/web/v1-forward/proxy.js'
import { companionAnswers, voiceCutCallOf } from '../../../src/web/v1-forward/policy.js'
import { checkForwardCall } from '../../../src/web/v1-forward/target.js'
import { VOICE_CUT_ID, _resetVoiceCutsForTesting, pendingVoiceCut } from '../../../src/core/sessions/voice-cut.js'

const NOW = 1_800_000_000_000
const SID = 'voice-cut-forward-1'

const reply = (status: number, value: unknown): CallOutcome => {
  const buf = Buffer.from(JSON.stringify(value))
  return { ok: true, result: { status, headers: { 'content-type': 'application/json; charset=utf-8' }, size: buf.byteLength, data: buf.toString('base64') } }
}

function harness(primary: PrimarySnapshot | null) {
  const calls: Array<Record<string, unknown>> = []
  const here: unknown[] = []
  const fwd = createV1Forward({
    now: () => NOW,
    enabled: () => true,
    primary: async () => primary,
    call: async (params) => { calls.push(params); return reply(200, { ok: true }) },
  })
  const app = express()
  app.use(express.json())
  app.use('/api/v1', fwd.middleware)
  // The companion's own route, reached only when the Mac is not asked.
  app.all('/api/v1/*rest', (req, res) => { here.push(req.body); res.status(200).json({ ok: true, from: 'companion' }) })
  return { app, calls, here }
}
const macUp: PrimarySnapshot = { bridge: true, heard: true, lastSeenAt: NOW - 5_000, leading: 0, backupAllowed: true, takeoverMs: 60_000 }
const bodyOf = (params: Record<string, unknown>) => JSON.parse(Buffer.from(String(params.data), 'base64').toString('utf8')) as { heard: string; id?: string }

beforeEach(() => _resetVoiceCutsForTesting())

describe('the rule both boxes read', () => {
  it('a voice cut is the Mac\'s to answer: the companion does not keep it, and the Mac\'s door takes it', () => {
    expect(companionAnswers('POST', `/sessions/${SID}/voice/cut`)).toBeNull()
    expect(checkForwardCall('POST', `/api/v1/sessions/${SID}/voice/cut`)).toMatchObject({ ok: true })
  })

  it('names the session of a voice cut, and nothing else', () => {
    expect(voiceCutCallOf('POST', `/sessions/${SID}/voice/cut`)).toEqual({ sessionId: SID })
    expect(voiceCutCallOf('post', `/Sessions/${SID}/Voice/Cut`)).toEqual({ sessionId: SID })
    for (const [m, rel] of [
      ['GET', `/sessions/${SID}/voice/cut`], ['POST', `/sessions/${SID}/voice`], ['POST', `/sessions/${SID}/voice/cut/x`],
      ['POST', '/voice/cut'], ['POST', `/sessions/${SID}/messages`], ['POST', '/sessions/a%2Fb/voice/cut'], ['POST', '/sessions/%zz/voice/cut'],
    ]) expect([m, rel, voiceCutCallOf(m, rel)]).toEqual([m, rel, null])
  })
})

describe('a voice cut at the companion', () => {
  it('the Mac answers: carried there with the id it was noted under here', async () => {
    const { app, calls, here } = harness(macUp)
    const res = await request(app).post(`/api/v1/sessions/${SID}/voice/cut`).send({ heard: 'The build passed. Two tests' })
    expect(res.status).toBe(200)
    expect(res.headers['x-walnut-answered-by']).toBe('primary')
    expect(here).toEqual([])
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({ method: 'POST', url: `/api/v1/sessions/${SID}/voice/cut` })
    const noted = pendingVoiceCut(SID, NOW)
    expect(noted?.heard).toBe('The build passed. Two tests')
    expect(noted?.id).toMatch(VOICE_CUT_ID)
    expect(bodyOf(calls[0])).toEqual({ heard: 'The build passed. Two tests', id: noted!.id })
  })

  it('the Mac away: noted here, and this box\'s own route gets the same id', async () => {
    const { app, calls, here } = harness({ ...macUp, bridge: false })
    const res = await request(app).post(`/api/v1/sessions/${SID}/voice/cut`).send({ heard: '' })
    expect(res.status).toBe(200)
    expect(res.headers['x-walnut-answered-by']).toBe('companion')
    expect(calls).toEqual([])
    const noted = pendingVoiceCut(SID, NOW)
    expect(noted).toMatchObject({ heard: '' })
    expect(here).toEqual([{ heard: '', id: noted!.id }])
  })

  it('a body the route would refuse is noted nowhere here, and goes on as it came', async () => {
    const { app, calls } = harness(macUp)
    await request(app).post(`/api/v1/sessions/${SID}/voice/cut`).send({ heard: 7 })
    await request(app).post(`/api/v1/sessions/${SID}/voice/cut`).send({ heard: 'x'.repeat(4001) })
    await request(app).post(`/api/v1/sessions/${SID}/voice/cut`).send({})
    expect(pendingVoiceCut(SID, NOW)).toBeNull()
    expect(calls.map((c) => Object.keys(bodyOf(c)))).toEqual([['heard'], ['heard'], []])
  })

  it('another call of the session is carried untouched', async () => {
    const { app, calls } = harness(macUp)
    await request(app).post(`/api/v1/sessions/${SID}/interrupt`).send({ heard: 'not a cut' })
    expect(pendingVoiceCut(SID, NOW)).toBeNull()
    expect(bodyOf(calls[0])).toEqual({ heard: 'not a cut' })
  })
})
