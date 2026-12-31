/**
 * One held job read of many that ran out on a linked host is that host's ordinary tail, asked again
 * and answered: info in the request log. A host whose reads keep running out still warns, once an hour.
 * 2026-12-31: 50 test machines at full CPU, 1.6% of 36,000 held reads late, one warn per host and hour:
 * 62 an hour, and the log-spike alarm rang all day.
 */
import { EventEmitter } from 'node:events'
import type { Request, Response } from 'express'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../../src/core/hosts/host-exec-grant.js', async (orig) => ({
  ...await orig<object>(), assertMayRead: async () => {}, readStopWatch: async () => ({ stopped: new Promise<never>(() => {}), off: () => {} }),
}))

import { resetAnswerMarginsForTest } from '../../../src/core/hosts/host-answer-margin.js'
import { readJob, type HostLink } from '../../../src/core/hosts/host-exec.js'
import { resetFinalAnswersForTest } from '../../../src/core/hosts/repeat-answers.js'
import { log } from '../../../src/logging/index.js'
import { markLinkFailure } from '../../../src/providers/link-failure.js'
import { markHostRefusalRepeat } from '../../../src/web/middleware/handled-failure.js'
import { requestLogger } from '../../../src/web/middleware/request-logger.js'

afterEach(() => { vi.restoreAllMocks(); resetAnswerMarginsForTest(); resetFinalAnswersForTest() })

type Fate = 'ok' | 'late' | 'lost'
/** One held read through readJob and the request log: the level of its line, or 'ok'. */
async function read(host: string, fate: Fate): Promise<'ok' | 'warn' | 'info'> {
  let heard = 1
  const conn = { connected: true, get heardBytes() { return heard }, send: async () => {
    if (fate === 'ok') return { ok: true, running: true, nextOffset: 0 }
    heard++
    throw markLinkFailure(new Error('daemon command timeout: exec.read (12000ms)'), fate === 'late' ? 'no-answer' : 'lost')
  } } as unknown as HostLink
  const err = await readJob(conn, host, 't1', { jobId: 'hx-1', wait: 10_000, offset: 0 }, 12_000).then(() => null, (e: { status: number; code: string; data: Record<string, unknown> }) => e)
  if (!err) return 'ok'
  const warn = vi.spyOn(log.web, 'warn').mockImplementation(() => {})
  const info = vi.spyOn(log.web, 'info').mockImplementation(() => {})
  const url = `/api/v1/hosts/${host}/exec/hx-1?offset=0&wait_ms=55000`
  const sent: Record<string, string> = {}
  const res = Object.assign(new EventEmitter(), {
    statusCode: 200, setHeader: (n: string, v: string) => { sent[n.toLowerCase()] = v }, getHeader: (n: string) => sent[n.toLowerCase()],
    status(n: number) { this.statusCode = n; return this }, json() { return this },
  }) as unknown as Response & EventEmitter
  const req = { method: 'GET', originalUrl: url, path: url.split('?')[0], params: { host, jobId: 'hx-1' }, query: {}, headers: {} } as unknown as Request
  requestLogger(req, res, () => {})
  markHostRefusalRepeat(req, res, err)
  res.status(err.status).json({ code: err.code, ...err.data })
  res.emit('finish')
  const said = (calls: unknown[][]) => calls.some(([m]) => String(m).startsWith(`GET ${url} `))
  const level = said(warn.mock.calls) ? 'warn' : said(info.mock.calls) ? 'info' : 'ok'
  vi.restoreAllMocks()
  return level
}

describe('held reads that ran out', () => {
  it('one in twenty on each of fifty hosts: no warn at all', async () => {
    const levels: string[] = []
    for (let h = 0; h < 50; h++) for (let i = 0; i < 40; i++) levels.push(await read(`pod-${h}`, i % 20 === 7 ? 'late' : 'ok'))
    expect(levels.filter((l) => l === 'warn')).toEqual([])
    expect(levels.filter((l) => l === 'info')).toHaveLength(100)
  })

  it('a host that keeps running out warns, once for the hour', async () => {
    const levels: string[] = []
    for (let i = 0; i < 12; i++) levels.push(await read('box', i % 2 ? 'late' : 'ok'))
    expect(levels.filter((l) => l !== 'ok')).toEqual(['info', 'info', 'warn', 'info', 'info', 'info'])
  })

  it('a link lost under a read is no late answer: it warns from the first', async () => {
    expect(await read('box', 'lost')).toBe('warn')
  })
})
