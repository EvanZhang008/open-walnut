/**
 * A write Walnut's rules refused with words on what to change is logged at info, not warn, until the
 * same caller is refused the same way on the same path more than a few times
 * (src/web/middleware/rule-refusal.ts).
 *
 * 2026-12-18: about fifteen tasks handed in their cards within ten minutes, the card rules refused
 * 18% of them as on any day (a card that does not read whole, a design with no review, a merge the
 * other way), and 30 `PATCH /api/v1/tasks/<id>/threads/<id> → 409` warn lines in an hour rang the
 * log-spike alarm. The class: every rule error a route catches and answers at 409 or 422. The guard
 * below fails when a route catches one of the rule error classes without marking it.
 */
import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import express, { type Request } from 'express'
import request from 'supertest'

import { requestLogger, _resetRouteHealthForTest } from '../../src/web/middleware/request-logger.js'
import { RULE_REFUSAL_HEADER, RULE_REFUSAL_QUIET, resetRuleRefusalsForTest } from '../../src/web/middleware/rule-refusal.js'
import { route } from '../../src/web/routes/org-threads-v1.js'
import { RouteError } from '../../src/web/routes/board-v1.js'
import { ThreadError } from '../../src/core/org/threads-model.js'
import { log } from '../../src/logging/index.js'

const ROOT = path.resolve(__dirname, '../..')

describe('every route that catches a rule error marks it', () => {
  // How a route recognises each rule error class it answers with.
  const CATCHES = [/instanceof ThreadError\b/, /instanceof ReportChangeError\b/, /instanceof BriefWriteError\b/, /asLetterError\(err\)/]

  it('finds the known catch sites, and each of their files marks the refusal', () => {
    const dir = path.join(ROOT, 'src/web/routes')
    const catching: string[] = []
    for (const name of readdirSync(dir, { recursive: true }) as string[]) {
      if (!name.endsWith('.ts')) continue
      const text = readFileSync(path.join(dir, name), 'utf8')
      if (!CATCHES.some((re) => re.test(text))) continue
      catching.push(name)
      expect(text, `${name} answers a rule error without markRuleRefusal (src/web/middleware/rule-refusal.ts)`).toMatch(/markRuleRefusal\(res, /)
    }
    // A refactor that hides every site must not pass by finding none.
    expect(catching).toEqual(expect.arrayContaining(['org-threads-v1.ts', 'human-inbox-v1.ts', 'task-v1.ts', 'brief-v1.ts']))
  })
})

describe('the request log of a rule refusal', () => {
  const server = express()
  server.use(express.json())
  server.use(requestLogger)
  // The real Threads route wrapper, refusing as the card rules do.
  server.patch('/api/v1/tasks/:id/threads/:thread', route(async (req: Request) => {
    const how = (req.body as { how?: string }).how
    if (how === 'card') throw new ThreadError('not_on_card', 409, 'Not handed to the user: read alone, the card leaves unsaid what X is.')
    if (how === 'merge') throw new ThreadError('bad_input', 409, 'Thread th-a holds your own post, so th-b goes under it.')
    if (how === 'off') throw new RouteError(409, 'threads_off', 'Threads are off for this task.')
    if (how === 'shape') throw new ThreadError('bad_input', 400, '`state` must be a string')
    if (how === 'gone') throw new ThreadError('no_thread', 404, 'No thread th-x on this node.')
  }))

  beforeEach(() => { resetRuleRefusalsForTest(); _resetRouteHealthForTest() })
  afterEach(() => { vi.restoreAllMocks() })

  async function send(how: string, opts: { caller?: string; thread?: string } = {}) {
    const warn = vi.spyOn(log.web, 'warn')
    const info = vi.spyOn(log.web, 'info')
    const r = await request(server)
      .patch(`/api/v1/tasks/mug2hgcj-8252/threads/${opts.thread ?? 'th-85f09323c5c4'}`)
      .set('x-walnut-caller-sid', opts.caller ?? 'sess-a')
      .send({ how })
    await new Promise((resolve) => setImmediate(resolve))
    const line = ([m]: unknown[]) => / → \d{3} /.test(String(m))
    const level = warn.mock.calls.some(line) ? 'warn' : info.mock.calls.some(line) ? 'info' : 'none'
    vi.restoreAllMocks()
    return { level, status: r.status, marked: r.headers[RULE_REFUSAL_HEADER], code: (r.body as { error?: { code?: string } }).error?.code }
  }

  it('logs a card refusal, a merge-direction refusal and a route rule refusal at info, the answer unchanged', async () => {
    expect(await send('card')).toEqual({ level: 'info', status: 409, marked: 'not_on_card', code: 'not_on_card' })
    expect(await send('merge')).toEqual({ level: 'info', status: 409, marked: 'bad_input', code: 'bad_input' })
    expect(await send('off')).toEqual({ level: 'info', status: 409, marked: 'threads_off', code: 'threads_off' })
  })

  it('still warns for a malformed call and does not mark a missing thread', async () => {
    expect(await send('shape')).toMatchObject({ status: 400, marked: undefined, level: 'warn' })
    expect(await send('gone')).toMatchObject({ status: 404, marked: undefined })
  })

  it('many tasks each refused a few times stay at info (the 2026-12-18 burst)', async () => {
    const levels: string[] = []
    for (let task = 0; task < 15; task++) {
      for (let i = 0; i < 2; i++) levels.push((await send('card', { caller: `sess-${task}`, thread: `th-${task}0000000000` })).level)
    }
    expect(levels.filter((l) => l === 'warn')).toHaveLength(0)
  })

  it('warns once one caller is refused the same way on the same card past the quiet count', async () => {
    const levels: string[] = []
    for (let i = 0; i < RULE_REFUSAL_QUIET + 2; i++) levels.push((await send('card')).level)
    expect(levels.slice(0, RULE_REFUSAL_QUIET).every((l) => l === 'info')).toBe(true)
    expect(levels.slice(RULE_REFUSAL_QUIET)).toEqual(['warn', 'warn'])
    // Another caller, or another code on the same card, starts its own count.
    expect((await send('card', { caller: 'sess-b' })).level).toBe('info')
    expect((await send('merge')).level).toBe('info')
  })
})
