/**
 * A poll through one host outage is one warn line per caller and route, not one per poll
 * (src/web/middleware/away-repeat.ts).
 *
 * 2026-12-04: clouddev's tunnel dropped for five minutes; three open session panels polled
 * `GET /api/usage/sessions/:id` every 15 s, each poll logged two warn lines (sendLinkFailure's and
 * the request log's), 123 in all, and the log-spike alarm rang.
 *
 * The class: any route answering a host-away 503 (every code in HOST_AWAY_CODES, a link failure's
 * 503 or 504, a coded refusal saying the host is away), and every line a route writes itself for such
 * an answer. The last describe walks src/web for such lines, so a new one cannot warn per poll again.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import express, { type NextFunction, type Request, type Response } from 'express'
import request from 'supertest'

import { markLinkFailure, type LinkFailureKind } from '../../src/providers/link-failure.js'
import { errorHandler } from '../../src/web/middleware/error-handler.js'
import { requestLogger, _resetRouteHealthForTest } from '../../src/web/middleware/request-logger.js'
import { HOST_AWAY_CODES } from '../../src/web/middleware/host-unreachable-answer.js'
import { resetFinalAnswersForTest } from '../../src/core/hosts/repeat-answers.js'
import { resetRouteAwayForTest } from '../../src/web/middleware/away-repeat.js'
import { setErrorNotificationSink } from '../../src/logging/subsystem.js'
import { log } from '../../src/logging/index.js'

const ROOT = path.resolve(__dirname, '../..')
const SID_A = '5f99d2dc-3ee3-41c9-902b-f8955adcb256'
const SID_B = 'fe01eb83-f12f-4c4b-ad64-e58a6150fe63'

let up = false
/** Sessions whose host answers (a panel of a healthy host beside an away one). */
const upSids = new Set<string>()
let awayCode = 'host_reconnecting'
let kind: LinkFailureKind = 'no-link'

function app() {
  const server = express()
  server.use(requestLogger)
  // Like GET /api/usage/sessions/:sid: the host's link fails, the route answers it with sendLinkFailure.
  server.get('/api/usage/sessions/:sid', (_req: Request, res: Response, next: NextFunction) => {
    if (up || upSids.has(String(_req.params.sid))) { res.json({ ok: true }); return }
    next(markLinkFailure(new Error('Reconnecting to New big clouddev'), kind))
  })
  server.post('/api/usage/sessions/:sid/budget', (_req: Request, _res: Response, next: NextFunction) => {
    next(markLinkFailure(new Error('connection closed'), 'lost'))
  })
  // A route that answers its host-away 503 by itself (the history and files routes do).
  server.get('/api/sessions/:sid/history', (_req: Request, res: Response) => {
    if (up) { res.json({ ok: true }); return }
    res.status(503).json({ error: 'The host is not connected right now.', code: awayCode })
  })
  // A 503 that is the route's own: never quieted.
  server.get('/api/budget', (_req: Request, res: Response) => { res.status(503).json({ error: 'no', code: 'budget_unavailable' }) })
  server.use(errorHandler)
  return server
}

const server = app()

async function poll(url: string, opts: { caller?: string; method?: 'get' | 'post' } = {}): Promise<{ status: number; warn: number; info: number }> {
  const warn = vi.spyOn(log.web, 'warn')
  const info = vi.spyOn(log.web, 'info')
  const pathOnly = (m: unknown) => String(m).split(' ')[1]?.split('?')[0] ?? ''
  const route = url.split('?')[0]!.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, ':id')
  const mine = (calls: unknown[][]) => calls.filter(([m]) => pathOnly(m).replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, ':id') === route).length
  let req = (opts.method === 'post' ? request(server).post(url).send({ limitUsd: null, revision: 1 }) : request(server).get(url))
  if (opts.caller) req = req.set('x-walnut-caller-sid', opts.caller)
  const res = await req
  await new Promise((resolve) => setImmediate(resolve))
  const out = { status: res.status, warn: mine(warn.mock.calls), info: mine(info.mock.calls) }
  vi.restoreAllMocks()
  return out
}

beforeEach(() => {
  up = false; awayCode = 'host_reconnecting'; kind = 'no-link'; upSids.clear()
  resetFinalAnswersForTest()
  resetRouteAwayForTest()
  setErrorNotificationSink(() => {})
})
afterEach(() => {
  setErrorNotificationSink(null)
  _resetRouteHealthForTest()
  resetFinalAnswersForTest()
  vi.restoreAllMocks()
})

describe('a link failure polled through one outage', () => {
  it('the first poll warns (its route line and its request line), each repeat is info only', async () => {
    expect(await poll(`/api/usage/sessions/${SID_A}?absent=null`)).toEqual({ status: 503, warn: 2, info: 0 })
    for (let i = 0; i < 30; i++) expect(await poll(`/api/usage/sessions/${SID_A}?absent=null`)).toEqual({ status: 503, warn: 0, info: 2 })
  })

  it('each session\'s poll and each caller is its own signal', async () => {
    expect(await poll(`/api/usage/sessions/${SID_A}?absent=null`)).toMatchObject({ warn: 2 })
    expect(await poll(`/api/usage/sessions/${SID_B}?absent=null`)).toMatchObject({ warn: 2 })
    expect(await poll(`/api/usage/sessions/${SID_B}?absent=null`)).toMatchObject({ warn: 0, info: 2 })
    expect(await poll(`/api/usage/sessions/${SID_B}?absent=null`, { caller: 'session-b' })).toMatchObject({ warn: 2 })
  })

  it('a healthy host\'s panel on the same route does not reset an away host\'s count', async () => {
    upSids.add(SID_A)
    expect(await poll(`/api/usage/sessions/${SID_B}?absent=null`)).toMatchObject({ warn: 2 })
    for (let i = 0; i < 5; i++) {
      expect(await poll(`/api/usage/sessions/${SID_A}?absent=null`)).toMatchObject({ status: 200, warn: 0 })
      expect(await poll(`/api/usage/sessions/${SID_B}?absent=null`)).toEqual({ status: 503, warn: 0, info: 2 })
    }
  })

  it('the route answering again makes the next outage a new first', async () => {
    expect(await poll(`/api/usage/sessions/${SID_A}`)).toMatchObject({ warn: 2 })
    expect(await poll(`/api/usage/sessions/${SID_A}`)).toMatchObject({ warn: 0 })
    up = true
    expect(await poll(`/api/usage/sessions/${SID_A}`)).toMatchObject({ status: 200, warn: 0 })
    up = false
    expect(await poll(`/api/usage/sessions/${SID_A}`)).toMatchObject({ status: 503, warn: 2 })
  })

  it('a write that may have run (504) is quieted the same way', async () => {
    expect(await poll(`/api/usage/sessions/${SID_A}/budget`, { method: 'post' })).toEqual({ status: 504, warn: 2, info: 0 })
    expect(await poll(`/api/usage/sessions/${SID_A}/budget`, { method: 'post' })).toEqual({ status: 504, warn: 0, info: 2 })
  })
})

describe('every host-away 503 a route answers by itself', () => {
  it.each([...HOST_AWAY_CODES])('%s: the first is a warn line, its repeats are info', async (code) => {
    awayCode = code
    expect(await poll(`/api/sessions/${SID_A}/history`)).toEqual({ status: 503, warn: 1, info: 0 })
    expect(await poll(`/api/sessions/${SID_A}/history`)).toEqual({ status: 503, warn: 0, info: 1 })
  })

  it('a 503 that is the route\'s own failure warns every time', async () => {
    for (let i = 0; i < 3; i++) expect(await poll('/api/budget')).toEqual({ status: 503, warn: 1, info: 0 })
  })
})

describe('the class: a line a route writes itself for a host-away answer counts its repeats', () => {
  function tsFiles(dir: string): string[] {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
      const p = path.join(dir, e.name)
      return e.isDirectory() ? tsFiles(p) : p.endsWith('.ts') ? [p] : []
    })
  }
  /** A warn line a route writes for an answer that says its host is away, and why it may warn each time. */
  const EXEMPT: Record<string, string> = {
    'file-content.ts|file save not made': 'a save the user clicked, never a poll',
  }
  const AWAY_CODE = new RegExp(`HOST_RECONNECTING|${[...HOST_AWAY_CODES].map((c) => `'${c}'`).join('|')}`)
  const WARN = /log\.web\.warn\(/

  it('every warn line beside a host-away answer (or of a route line) asks noteRouteAway first', () => {
    const sites: string[] = []
    const offenders: string[] = []
    for (const f of tsFiles(path.join(ROOT, 'src/web'))) {
      const lines = fs.readFileSync(f, 'utf8').split('\n')
      lines.forEach((line, i) => {
        if (!WARN.test(line)) return
        const after = lines.slice(i, i + 4).join('\n')
        const routeLine = /log\.web\.warn\(routeLogMessage\(/.test(line)
        if (!routeLine && !(/status\(503\)/.test(after) && AWAY_CODE.test(after))) return
        const site = `${path.relative(ROOT, f)}:${i + 1}`
        sites.push(site)
        if (Object.keys(EXEMPT).some((k) => { const [file, words] = k.split('|'); return f.endsWith(`/${file}`) && line.includes(words!) })) return
        if (!lines.slice(Math.max(0, i - 6), i + 1).some((l) => /noteRouteAway\(/.test(l))) offenders.push(site)
      })
    }
    expect(sites.length).toBeGreaterThanOrEqual(3)
    expect(offenders, 'count the answer with noteRouteAway(req) (src/web/middleware/away-repeat.ts) and log a repeat at info, or list it in EXEMPT with why it is never a poll').toEqual([])
  })
})
