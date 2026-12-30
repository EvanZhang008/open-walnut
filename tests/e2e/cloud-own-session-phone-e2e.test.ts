/**
 * A session the cloud companion runs itself (host `__cloud__`), from the phone, with no Mac there:
 * started, answered, and then read and steered through the same `/api/v1` routes as any session.
 *
 *   phone (fetch, a paired phone's token) ──▶ companion (a real child process) ──▶ mock claude CLI
 *
 * 2026-12-30, on a real companion: such a session answered, and its detail, history and transcript
 * came back 404 or empty, since each route relayed to the Mac, which has no such session.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { startCloudBoxReplica, type CloudBoxReplica } from '../helpers/cloud-box-replica.js'
import { CLOUD_HOST_ALIAS } from '../../src/core/cloud-exec.js'

let replica: CloudBoxReplica
let sid = ''

async function phone(method: string, p: string, body?: unknown): Promise<{ status: number; json: any }> {
  const r = await fetch(`http://127.0.0.1:${replica.port}/api/v1${p}`, {
    method,
    headers: { Authorization: `Bearer ${replica.tokens.phone}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })
  const text = await r.text()
  return { status: r.status, json: text ? JSON.parse(text) : null }
}

async function waitFor<T>(fn: () => Promise<T | null | undefined | false>, ms: number, what: string): Promise<T> {
  const end = Date.now() + ms
  let last: unknown
  while (Date.now() < end) {
    try { const v = await fn(); if (v) return v as T } catch (e) { last = e }
    await new Promise((r) => setTimeout(r, 250))
  }
  throw new Error(`timed out waiting for ${what}${last ? `: ${String(last)}` : ''}\n${replica?.diagnostics() ?? ''}`)
}

const says = (json: any, text: string): boolean => JSON.stringify(json?.messages ?? []).includes(text)

beforeAll(async () => {
  replica = await startCloudBoxReplica(await fsp.mkdtemp(path.join(os.tmpdir(), 'walnut-cloud-own-')), undefined, { env: { WALNUT_IN_PROCESS_DAEMON: '1' } })
}, 240_000)

afterAll(async () => { await replica?.stop() }, 60_000)

describe('a session the companion runs itself, on the phone', () => {
  it('starts, and its answer is in the transcript: plain, fresh and rich', async () => {
    const made = await phone('POST', '/sessions', {
      cwd: path.join(replica.box.projects, 'alpha'), host: CLOUD_HOST_ALIAS, message: 'snapshot-clean-turn:rye bread', overrideReadiness: true,
    })
    expect([made.status, made.json?.error]).toEqual([201, undefined])
    sid = made.json.sessionId
    await waitFor(async () => says((await phone('GET', `/sessions/${sid}/transcript?fresh=1`)).json, 'rye bread'), 90_000, 'the answer in the fresh transcript')
    for (const q of ['', '?fresh=1&rich=1', '?rich=1', '?visible=20&ids=1']) {
      const t = await phone('GET', `/sessions/${sid}/transcript${q}`)
      expect([q, t.status, says(t.json, 'rye bread')]).toEqual([q, 200, true])
      expect(t.json.degraded).toBeUndefined()
    }
    const older = await phone('GET', `/sessions/${sid}/transcript?before=${encodeURIComponent(new Date(Date.now() + 60_000).toISOString())}`)
    expect([older.status, says(older.json, 'rye bread')]).toEqual([200, true])
  }, 150_000)

  it('its detail names the companion as its host, and its history has the turn', async () => {
    const detail = await phone('GET', `/sessions/${sid}`)
    expect(detail.status).toBe(200)
    expect(detail.json.session).toMatchObject({ claudeSessionId: sid, host: CLOUD_HOST_ALIAS })
    expect(detail.json.degraded).toBeUndefined()
    const history = await phone('GET', `/sessions/${sid}/history?tail=50`)
    expect([history.status, says(history.json, 'rye bread')]).toEqual([200, true])
  }, 60_000)

  it('the other reads of its page answer too', async () => {
    for (const p of ['controls', 'settings', 'cost', 'queue', 'side-questions', 'changes?light=1']) {
      const r = await phone('GET', `/sessions/${sid}/${p}`)
      expect([p, r.status, r.json?.error]).toEqual([p, 200, undefined])
    }
    expect((await phone('GET', `/sessions/${sid}/workflow`)).status).toBe(204)
    // The live stream opens with the session's own snapshot, not a bridge's state.
    const gone = new AbortController()
    const live = await fetch(`http://127.0.0.1:${replica.port}/api/v1/sessions/${sid}/stream`, {
      headers: { Authorization: `Bearer ${replica.tokens.phone}` }, signal: gone.signal,
    })
    const first = new TextDecoder().decode((await live.body!.getReader().read()).value)
    gone.abort()
    expect(first).not.toContain('bridge-')
    expect(live.status).toBe(200)
  }, 90_000)

  it('a rename is kept here at once, a second message is answered, and a stop ends its process', async () => {
    const renamed = await phone('PATCH', `/sessions/${sid}`, { title: 'Bakery count' })
    expect(renamed.status).toBe(200)
    expect(renamed.json.queued).toBeUndefined()
    expect((await phone('GET', `/sessions/${sid}`)).json.session.title).toBe('Bakery count')

    const sent = await phone('POST', `/sessions/${sid}/messages`, { text: 'snapshot-clean-turn:nine buns' })
    expect(sent.status).toBe(202)
    await waitFor(async () => says((await phone('GET', `/sessions/${sid}/transcript`)).json, 'nine buns'), 60_000, 'the second answer in the plain transcript')

    const stopped = await phone('POST', `/sessions/${sid}/terminate`, {})
    expect([stopped.status, stopped.json?.error]).toEqual([200, undefined])
    expect((await phone('GET', `/sessions/${sid}`)).json.session.process_status).toBe('stopped')
    // Stopped, it still reads.
    expect(says((await phone('GET', `/sessions/${sid}/transcript`)).json, 'nine buns')).toBe(true)
  }, 150_000)

  it('an unknown session is still unknown', async () => {
    const r = await phone('GET', '/sessions/00000000-0000-4000-8000-000000000000')
    expect(r.status).toBeGreaterThanOrEqual(400)
  }, 60_000)
})
