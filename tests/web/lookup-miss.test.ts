/**
 * One agent's sweep of ids that do not exist is a few warn lines per route, not one per id
 * (src/web/middleware/lookup-miss.ts).
 *
 * 2026-12-08 (UTC): an agent on a dev host mapped 156 transcripts to Walnut sessions through the `api` op;
 * 34 were subagent or foreign sessions, and 47 `GET /api/sessions/<id> → 404` warn lines in 94 seconds
 * rang the log-spike alarm. 2026-11-16 one agent looked up 2998 transcript ids the same way.
 *
 * The class: any read by id an agent or a script makes, on any route, matched or not. The routes
 * below are stand-ins of the real ones and an unmatched path; the rule lives in the request logger,
 * so a new route is covered without joining a list.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import crypto from 'node:crypto'
import express, { type Request, type Response } from 'express'
import request from 'supertest'

import { requestLogger, _resetRouteHealthForTest } from '../../src/web/middleware/request-logger.js'
import { resetFinalAnswersForTest } from '../../src/core/hosts/repeat-answers.js'
import { markRepeatAnswer } from '../../src/web/middleware/handled-failure.js'
import { LOOKUP_MISS_WARN, noteLookupMiss, resetLookupMissesForTest } from '../../src/web/middleware/lookup-miss.js'
import { CALLER_KIND_HEADER } from '../../src/lib/cli-sender.js'
import { log } from '../../src/logging/index.js'

const AGENT_A = '5f99d2dc-3ee3-41c9-902b-f8955adcb256'
const AGENT_B = 'fe01eb83-f12f-4c4b-ad64-e58a6150fe63'
const HELD = '11111111-2222-4333-8444-555555555555'

function app() {
  const server = express()
  server.use(requestLogger)
  // Like GET /api/sessions/:id and GET /api/tasks/:id: a plain 404 for an id the store does not hold.
  for (const area of ['sessions', 'tasks']) {
    server.get(`/api/${area}/:id`, (req: Request, res: Response) => {
      if (req.params.id === HELD) { res.json({ ok: true }); return }
      res.status(404).json({ error: `${area.slice(0, -1)} not found` })
    })
  }
  // A poll of one gone job: its route marks the repeats (host-exec-jobs.ts unknownJob); other ids are plain misses.
  server.get('/api/jobs/:id', (req: Request, res: Response) => {
    if (req.params.id === 'hx-gone12345') markRepeatAnswer(res)
    res.status(404).json({ error: 'no such job' })
  })
  server.post('/api/sessions/:id/send', (_req: Request, res: Response) => { res.status(404).json({ error: 'session not found' }) })
  // No route for /api/notes/:id: the router's own 404.
  return server
}
const server = app()

interface Sweep { warn: number; info: number; lastInfoMeta?: Record<string, unknown> }

async function sweep(n: number, opts: { area?: string; caller?: string; kind?: string; post?: boolean } = {}): Promise<Sweep> {
  const warn = vi.spyOn(log.web, 'warn')
  const info = vi.spyOn(log.web, 'info')
  for (let i = 0; i < n; i++) {
    const url = `/api/${opts.area ?? 'sessions'}/${crypto.randomUUID()}${opts.post ? '/send' : ''}`
    let req = opts.post ? request(server).post(url).send({}) : request(server).get(url)
    if (opts.caller) req = req.set('x-walnut-caller-sid', opts.caller)
    if (opts.kind) req = req.set(CALLER_KIND_HEADER, opts.kind)
    await req
  }
  await new Promise((resolve) => setImmediate(resolve))
  const is404 = ([m]: unknown[]) => / → 404 /.test(String(m))
  const infos = info.mock.calls.filter(is404)
  const out = { warn: warn.mock.calls.filter(is404).length, info: infos.length, lastInfoMeta: infos.at(-1)?.[1] as Record<string, unknown> | undefined }
  vi.restoreAllMocks()
  return out
}

beforeEach(() => {
  resetFinalAnswersForTest()
  resetLookupMissesForTest()
  _resetRouteHealthForTest()
})

describe('an agent sweeping ids that do not exist', () => {
  it('warns for the first misses of a route, then logs info with the count', async () => {
    const r = await sweep(40, { caller: AGENT_A })
    expect(r.warn).toBe(LOOKUP_MISS_WARN)
    expect(r.info).toBe(40 - LOOKUP_MISS_WARN)
    expect(r.lastInfoMeta?.misses).toBe(39)
  })

  it('writes no count on the first miss', async () => {
    const warn = vi.spyOn(log.web, 'warn')
    await request(server).get(`/api/sessions/${crypto.randomUUID()}`).set('x-walnut-caller-sid', AGENT_A)
    await new Promise((resolve) => setImmediate(resolve))
    expect(warn.mock.calls[0]?.[1]).not.toHaveProperty('misses')
    vi.restoreAllMocks()
  })

  it('folds an all-digit id and keeps a route suffix apart', () => {
    const req = { method: 'GET', headers: { 'x-walnut-caller-sid': AGENT_A } }
    expect(noteLookupMiss(req, '/api/items/123')).toBe(0)
    expect(noteLookupMiss(req, '/api/items/456')).toBe(1)
    expect(noteLookupMiss(req, '/api/items/456/history')).toBe(0)
    expect(noteLookupMiss({ ...req, method: 'HEAD' }, '/api/items/789')).toBe(0)
  })

  it('starts again an hour after the first miss', () => {
    const req = { method: 'GET', headers: { 'x-walnut-caller-sid': AGENT_A } }
    const t = 1_000_000
    for (let i = 0; i < 9; i++) noteLookupMiss(req, '/api/sessions/:id', t + i * 5 * 60_000)
    expect(noteLookupMiss(req, '/api/sessions/:id', t + 60 * 60_000)).toBe(0)
  })

  it('a poll of one gone job spends none of the count', async () => {
    for (let i = 0; i < 8; i++) await request(server).get('/api/jobs/hx-gone12345').set('x-walnut-caller-sid', AGENT_A)
    expect((await sweep(LOOKUP_MISS_WARN, { caller: AGENT_A, area: 'jobs' })).warn).toBe(LOOKUP_MISS_WARN)
  })

  it('counts each route and each caller on its own', async () => {
    expect((await sweep(8, { caller: AGENT_A })).warn).toBe(LOOKUP_MISS_WARN)
    expect((await sweep(8, { caller: AGENT_A, area: 'tasks' })).warn).toBe(LOOKUP_MISS_WARN)
    expect((await sweep(8, { caller: AGENT_B })).warn).toBe(LOOKUP_MISS_WARN)
  })

  it('covers a path no route matches', async () => {
    expect((await sweep(12, { caller: AGENT_A, area: 'notes' })).warn).toBe(LOOKUP_MISS_WARN)
  })

  it('covers a script that names its caller kind instead of a session', async () => {
    expect((await sweep(12, { kind: 'cli' })).warn).toBe(LOOKUP_MISS_WARN)
  })
})

describe('what still warns every time', () => {
  it('a person: a panel asking for records that are gone is a bug of the panel', async () => {
    expect((await sweep(12)).warn).toBe(12)
  })

  it('a write that answers 404', async () => {
    expect((await sweep(8, { caller: AGENT_A, post: true })).warn).toBe(8)
  })

  it('a found record does not count as a miss', async () => {
    const info = vi.spyOn(log.web, 'info')
    await request(server).get(`/api/sessions/${HELD}`).set('x-walnut-caller-sid', AGENT_A)
    await new Promise((resolve) => setImmediate(resolve))
    expect(info.mock.calls.some(([m]) => / → 200 /.test(String(m)))).toBe(true)
    vi.restoreAllMocks()
    expect((await sweep(LOOKUP_MISS_WARN, { caller: AGENT_A })).warn).toBe(LOOKUP_MISS_WARN)
  })
})
