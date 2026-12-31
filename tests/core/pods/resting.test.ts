/**
 * A call to a pod that rests, and "it stays awake" to a caller that waits for it to rest, are answers:
 * info in the request log (src/core/pods/resting.ts, src/web/routes/pods-v1.ts). A pod recorded as up
 * that does not answer still warns. 2026-12-31: 64 and 67 warns of each kind, two log-spike alarms.
 */
import { readFileSync } from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import express from 'express'
import { afterEach, describe, expect, it, vi } from 'vitest'

const w = vi.hoisted(() => ({ test: [] as Array<{ name: string; state: string }>, task: {} as Record<string, string>, broken: false }))
vi.mock('../../../src/core/pods/test-pods.js', () => ({ testPods: async () => { if (w.broken) throw new Error('unreadable'); return { pods: w.test } } }))
vi.mock('../../../src/core/pods/manager.js', () => ({
  taskOfPod: async (n: string) => (w.task[n] ? { pod: { name: n, state: w.task[n] } } : null),
  sleepPod: async (n: string) => { throw Object.assign(new Error('It stays awake: its session is at work.'), { statusCode: 409, ...(n === 'pod-odd' ? {} : { code: 'pod_busy' }) }) },
}))

import { hostAwayError } from '../../../src/core/hosts/host-exec-target.js'
import { resetFinalAnswersForTest } from '../../../src/core/hosts/repeat-answers.js'
import { notePodAtRest, podRests } from '../../../src/core/pods/resting.js'
import { log } from '../../../src/logging/index.js'
import { markHostRefusalRepeat } from '../../../src/web/middleware/handled-failure.js'
import { requestLogger } from '../../../src/web/middleware/request-logger.js'
import { podsV1Router } from '../../../src/web/routes/pods-v1.js'

let server: http.Server | undefined
afterEach(async () => {
  vi.restoreAllMocks(); resetFinalAnswersForTest(); w.test = []; w.task = {}; w.broken = false
  await new Promise<void>((r) => { if (server) server.close(() => r()); else r() }); server = undefined
})

/** `calls` through the request log: each answer's status and whether its line warned. */
async function levels(calls: string[]): Promise<Array<[number, 'warn' | 'info']>> {
  const app = express()
  app.use(requestLogger)
  app.post('/api/v1/hosts/:host/exec', async (req, res) => {
    const err = hostAwayError(`Walnut cannot reach ${req.params.host} right now.`)
    await notePodAtRest(err, [req.params.host])
    markHostRefusalRepeat(req, res, err)
    res.status(err.status).json({ error: err.message, code: err.code })
  })
  app.use('/api/v1', podsV1Router)
  server = await new Promise<http.Server>((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)) })
  const warn = vi.spyOn(log.web, 'warn').mockImplementation(() => {})
  const info = vi.spyOn(log.web, 'info').mockImplementation(() => {})
  const out: Array<[number, 'warn' | 'info']> = []
  for (const path of calls) {
    warn.mockClear(); info.mockClear()
    const r = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, { method: 'POST' })
    await r.text()
    await vi.waitFor(() => expect(warn.mock.calls.length + info.mock.calls.length).toBeGreaterThan(0))
    out.push([r.status, warn.mock.calls.length ? 'warn' : 'info'])
  }
  return out
}
const exec = (h: string) => `/api/v1/hosts/${h}/exec`

describe('a call to a pod', () => {
  it('that sleeps or is on its way is no warn, on each of many pods; one recorded as up warns', async () => {
    w.test = [{ name: 'pod-test-1', state: 'waking' }, { name: 'pod-test-2', state: 'asleep' }, { name: 'pod-test-3', state: 'opening' }, { name: 'pod-test-4', state: 'ready' }, { name: 'pod-test-5', state: 'failed' }]
    w.task = { 'pod-a': 'asleep', 'pod-b': 'awake' }
    expect(await levels(['pod-test-1', 'pod-test-1', 'pod-test-2', 'pod-test-3', 'pod-a'].map(exec))).toEqual(Array(5).fill([503, 'info']))
    expect(await levels(['pod-test-4', 'pod-test-5', 'pod-b', 'box-two'].map(exec))).toEqual(Array(4).fill([503, 'warn']))
  })

  it('whose record cannot be read, or that has none, is judged as any host', async () => {
    expect(await podRests('pod-test-9')).toBe(false)
    expect(await podRests('pod-unknown')).toBe(false)
    w.test = [{ name: 'pod-test-1', state: 'asleep' }]
    expect(await podRests('pod-test-1')).toBe(true)
    w.broken = true
    expect(await podRests('pod-test-1')).toBe(false)
  })
})

describe('pod_sleep', () => {
  it('"it stays awake" is info however often a caller asks; another 409 warns', async () => {
    const asked = await levels(Array(12).fill('/api/v1/pods/pod-a/sleep'))
    expect(asked).toEqual(Array(12).fill([409, 'info']))
    expect(await levels(['/api/v1/pods/pod-odd/sleep'])).toEqual([[409, 'warn']])
    // The real refusal carries the code the route reads (the manager is mocked here).
    const src = readFileSync(join(__dirname, '../../../src/core/pods/manager.ts'), 'utf8')
    expect(src).toMatch(/It stays awake: [^\n]*statusCode: 409, code: 'pod_busy'/)
  })
})
