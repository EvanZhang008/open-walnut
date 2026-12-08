/**
 * An agent's op call tells a bound route the cap its answer is cut to (src/lib/answer-max.ts), and
 * host_exec_read from an offset then asks its host only for what that answer can show
 * (core/hosts/host-exec-jobs.ts shownReadBytes).
 *
 * 2026-12-06: a script on the Mac followed a 23 MB test log on clouddev through host_exec_read; each
 * read showed about 3.6 KB, yet the host sent its whole 256 KB window, and the Mac server parsed
 * 418 MB of exec.read replies in ten minutes (the memory ledger's wire meter, wire-text.ts).
 */
import http from 'node:http'
import { describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-answer-max-test'))

import { ANSWER_MAX_HEADER } from '../../src/lib/answer-max.js'
import { executeOp } from '../../src/ops/executor.js'
import '../../src/ops/index.js'
import { LOCAL_ORIGIN } from '../../src/lib/caller-origin.js'
import { SHOWN_AFTER_BYTES, shownReadBytes } from '../../src/core/hosts/host-exec-jobs.js'

describe('the answer cap header', () => {
  it('rides an agent\'s bound op call, and never a person\'s or a whole one', async () => {
    const seen: Array<string | undefined> = []
    const server = http.createServer((req, res) => {
      const v = req.headers[ANSWER_MAX_HEADER]
      seen.push(Array.isArray(v) ? v[0] : v)
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({ host: 'devbox', jobId: 'hx-1', running: false, exitCode: 0, ms: 1, output: 'ok\n', offset: 0, nextOffset: 3, outputBytes: 3 }))
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
    const port = (server.address() as { port: number }).port
    try {
      const base = { apiBase: `http://127.0.0.1:${port}`, origin: LOCAL_ORIGIN, callerSid: 'sid-1' }
      const args = { host: 'devbox', job_id: 'hx-1', offset: 0 }
      const first = await executeOp('host_exec_read', args, { ...base, forAgent: 'cli' })
      expect(first, JSON.stringify(first)).toMatchObject({ ok: true })
      expect((await executeOp('host_exec_read', args, { ...base, forAgent: 'mcp' })).ok).toBe(true)
      expect((await executeOp('host_exec_read', { ...args, _full: true }, { ...base, forAgent: 'cli' })).ok).toBe(true)
      expect((await executeOp('host_exec_read', args, { ...base, callerMode: 'human' })).ok).toBe(true)
      expect(Number(seen[0])).toBeGreaterThan(0)
      expect(Number(seen[1])).toBeGreaterThan(0)
      expect(seen[2]).toBeUndefined()
      expect(seen[3]).toBeUndefined()
    } finally {
      server.close()
    }
  })

  it('a read from an offset for a cut answer asks the host for its window, else for the host\'s own', () => {
    expect(shownReadBytes(6_000)).toEqual({ afterBytes: SHOWN_AFTER_BYTES })
    expect(shownReadBytes(undefined)).toEqual({})
    expect(shownReadBytes(0)).toEqual({})
  })

  it('the route reads the header into the read', () => {
    const fs = require('node:fs') as typeof import('node:fs')
    const path = require('node:path') as typeof import('node:path')
    const route = fs.readFileSync(path.join(__dirname, '../../src/web/routes/host-exec-v1.ts'), 'utf8')
    expect(route).toContain('...answerMaxOf(req),')
    const jobs = fs.readFileSync(path.join(__dirname, '../../src/core/hosts/host-exec-jobs.ts'), 'utf8')
    expect(jobs).toContain('...(fromOffset ? shownReadBytes(params.answer_max, params.limit) : {})')
  })
})
