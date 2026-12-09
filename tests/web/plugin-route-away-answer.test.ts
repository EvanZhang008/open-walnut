/**
 * A plugin route whose machine is away says so, and is never counted as the route's own server
 * error (2026-11-28: the link to the host of a plugin's serving job was down for a day; a status
 * route polled every few minutes answered 503 "not connected", 502 "the link closed" and 502 "send
 * leader.configure first", none with a code, and read as 190 server errors of that route).
 *
 * The answer is the one every route gives a host link failure (core/hosts/link-answer.ts): 503
 * `host_reconnecting`, or 504 `host_no_answer` for a write that went out. The request logger reads
 * the coded 503 as the machine unreachable (host-unreachable-answer.ts: what real use counts, and
 * `hostAway` on its log line), a browser client reads it as coming back (coming-back-codes.ts),
 * and a poll through an outage logs one warn line, then info.
 *
 * The class is read from the source, so a new member fails here until it says which it is:
 *  1. every reason the manager has no daemon to ask (serveTarget): the machine away, or the
 *     route's own state;
 *  2. every 5xx the door raises itself: a machine away goes through awayError (no status of its
 *     own), anything else is listed as the route's own with why;
 *  3. every daemon refusal the door answers with a 5xx: the job's own state;
 *  4. the dispatcher writes an error's own answer in one place, with its code; a replica's relay
 *     says its Mac is away with a host-away code;
 *  5. the plugin jobs routes answer a link failure before an error's own status.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import express from 'express'
import type { Server } from 'node:http'
import { IntegrationRegistry } from '../../src/core/integration-registry.js'
import { forwardJobRoute, JobRouteError } from '../../src/core/plugin-jobs/serve.js'
import type { JobsHost } from '../../src/core/plugin-jobs/manager.js'
import { resetFinalAnswersForTest } from '../../src/core/hosts/repeat-answers.js'
import { log } from '../../src/logging/index.js'
import { LINK_FAILURE_KINDS, markLinkFailure, type LinkFailureKind } from '../../src/providers/link-failure.js'
import { HOST_AWAY_CODES, isHostUnreachableAnswer } from '../../src/web/middleware/host-unreachable-answer.js'
import { requestLogger } from '../../src/web/middleware/request-logger.js'
import { createPluginBodyParser, createPluginRouteDispatcher, pluginRouteErrorAnswer } from '../../src/web/plugin-route-dispatcher.js'
import { PluginRuntimeRelayError, type PluginHttpRelayRequest } from '../../src/web/routes/plugin-runtime-bridge.js'
import { isComingBackAnswer } from '../../web/src/api/coming-back-codes'

const ROOT = path.resolve(__dirname, '../..')
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
/** The lines of a source file with comment lines blanked. */
const codeLines = (rel: string) => read(rel).split('\n').map((line) => (/^\s*(\/\/|\*|\/\*)/.test(line) ? '' : line))
/** A line with its string and template literals emptied, so a number in words is not read as a status. */
const noStrings = (line: string) => line.replace(/'(?:[^'\\]|\\.)*'/g, "''").replace(/`(?:[^`\\]|\\.)*`/g, '``')

// ── 1. The manager's reasons ──────────────────────────────────────────────────────────────────

/** A reason serveTarget has no daemon to ask that is the route's own state, with why it is not a machine away. */
const OWN_REASONS: Record<string, string> = {
  'the plugins are still loading': 'this server is still starting',
  'serves routes` }': 'the plugin has no serving job',
  'so its job serves no routes': 'the plugin is turned off or failed',
  'is older than jobs that serve routes': 'the host answers but runs an older daemon',
}

describe('every reason there is no daemon to ask says whether the machine is away', () => {
  const src = read('src/core/plugin-jobs/manager.ts')
  const start = src.indexOf('async function serveTarget(')
  const body = src.slice(start, src.indexOf('\n  }\n', start))
  const reasons = body.split('\n').filter((line) => /return \{ error:/.test(line))

  it('finds the reasons, and reads every way the function answers', () => {
    expect(start).toBeGreaterThan(0)
    expect(reasons.length).toBeGreaterThanOrEqual(5)
    expect(reasons.some((line) => line.includes('away: true'))).toBe(true)
    // Each `return` is a reason on one line (read below) or the daemon to ask: a reason built
    // another way (over several lines, in a variable) fails here until this test can read it.
    const returns = body.split('\n').filter((line) => /\breturn\b/.test(line) && !/^\s*(\/\/|\*)/.test(line))
    expect(returns.filter((line) => !/return \{ error:.*\}\s*$/.test(line) && !/return \{ handle: rec\.handle, where \}/.test(line))).toEqual([])
  })

  it.each(reasons.map((line) => [line.trim().slice(0, 110), line]))('%s', (_name, line) => {
    const away = line.includes('away: true')
    const own = Object.keys(OWN_REASONS).some((words) => line.includes(words))
    expect(away || own, `${line.trim()}: a machine that is not reachable answers \`away: true\`; the route's own state goes in OWN_REASONS with why`).toBe(true)
    expect(away && own, 'never both').toBe(false)
  })

  it('every listed reason is still there, and a link that is not up (awayWords) is away', () => {
    for (const words of Object.keys(OWN_REASONS)) expect(reasons.some((line) => line.includes(words)), words).toBe(true)
    const notUp = reasons.filter((l) => l.includes('awayWords(rec)'))
    expect(notUp.length).toBe(1)
    for (const line of notUp) expect(line).toContain('away: true')
  })
})

// ── 2. The door's own 5xx ─────────────────────────────────────────────────────────────────────

/** A 5xx the door raises with its own status, by file and words, with why it is not a machine away. */
const OWN_5XX: Record<string, string> = {
  'serve.ts|STATUS_OF[code] ?? 502': "a daemon refusal of a kind this door does not know: the job's side answered, so its machine is there",
  'serve.ts|could not be asked': "an error that is not the link's: the route's own",
  'serve.ts|new JobRouteError(target.error, 503': 'no daemon to ask for a reason that is not a machine away (each reason is checked above)',
  'serve.ts|not an HTTP response': 'the job answered badly',
  'serve.ts|not the size it says': 'the job answered badly',
  "serve.ts|the job's answer:": 'the job answered with headers no route may send',
  'index.ts|plugin jobs are still starting': 'plugin jobs are off on this server, or still starting after its boot',
}

/** A JobRouteError raised with a status that is not a number on its line, with where the status comes from. */
const VARIABLE_STATUS: Record<string, string> = {
  'serve.ts|new JobRouteError(words, link.status,': 'awayError: the shared link answer\'s status (checked below)',
  'serve.ts|new JobRouteError(error.message, error.status)': 'a plugin HTTP rule\'s own refusal (plugin-http-rules.ts), a 4xx',
}

describe('every 5xx the plugin job route door raises is the route\'s own, or goes through awayError', () => {
  const dir = 'src/core/plugin-jobs'
  const all: Array<{ key: string; file: string; line: string; statuses: string[] }> = []
  for (const name of fs.readdirSync(path.join(ROOT, dir)).filter((n) => n.endsWith('.ts'))) {
    codeLines(`${dir}/${name}`).forEach((line, i) => {
      if (!line.includes('new JobRouteError(')) return
      // A number compared against (`link.status === 503`) is not a status the call is given.
      all.push({ key: `${name}:${i + 1}`, file: name, line: line.trim(), statuses: noStrings(line).replace(/[!=]==?\s*\d+/g, '').match(/\b[1-5]\d\d\b/g) ?? [] })
    })
  }
  const sites = all.filter((s) => s.statuses.some((n) => n.startsWith('5')))
  const variable = all.filter((s) => s.statuses.length === 0)

  it('finds the sites', () => {
    expect(all.length).toBeGreaterThanOrEqual(12)
    expect(sites.length).toBeGreaterThanOrEqual(6)
  })

  it('every site is one whole call on its line, so its status is read here', () => {
    expect(all.filter((s) => !/new JobRouteError\(.*\)/.test(s.line)).map((s) => s.key)).toEqual([])
  })

  it('a status that is not a number on the line is one of the listed ones', () => {
    const listed = (s: { file: string; line: string }) => Object.keys(VARIABLE_STATUS).some((k) => { const [file, words] = k.split('|'); return file === s.file && s.line.includes(words!) })
    expect(variable.filter((s) => !listed(s)).map((s) => `${s.key}: ${s.line}`)).toEqual([])
    // awayError is the only one whose status may be a 5xx: the shared answer's.
    expect(variable.filter((s) => s.line.includes('link.status')).length).toBe(1)
  })

  it.each(sites.map((s) => [s.key, s]))('%s', (_key, site) => {
    const own = Object.keys(OWN_5XX).some((k) => { const [file, words] = k.split('|'); return file === site.file && site.line.includes(words!) })
    expect(own, `${site.line}: a 5xx with its own status. The job's machine away is awayError(words, kind, method), which answers the shared host_reconnecting; the route's own state goes in OWN_5XX with why`).toBe(true)
  })

  it('every listed exception still names a real site', () => {
    for (const key of Object.keys(OWN_5XX)) {
      const [file, words] = key.split('|')
      expect(sites.some((s) => s.file === file && s.line.includes(words!)), key).toBe(true)
    }
  })

  it('awayError takes its status and code from the shared link answer, never its own', () => {
    const src = read('src/core/plugin-jobs/serve.ts')
    const fn = src.slice(src.indexOf('function awayError('), src.indexOf('const notAnswered'))
    expect(fn).toContain('linkFailureAnswerOf(kind, method)')
    expect(/\b[45]\d\d\b/.test(noStrings(fn).replace(/[!=]==?\s*\d+/g, ''))).toBe(false)
  })
})

// ── 3. The daemon's refusals ──────────────────────────────────────────────────────────────────

/** A refusal of the job's daemon answered with a 5xx: the host answered, so it is the job's own state. */
const OWN_REFUSALS: Record<string, string> = {
  too_large: 'the job sent more than a route may answer',
  timeout: 'the job did not answer in time (its daemon did)',
  bad_answer: 'the job answered badly',
  no_answer: 'the job closed without an answer',
  not_serving: 'no job of the plugin serves routes there',
  not_running: 'the job is not running (it starts again by itself)',
  not_ready: 'the job runs but has not opened its routes yet',
  busy: 'the job answers as many requests as it may',
  unsupported: 'that daemon has no door for serving jobs',
}

describe('every daemon refusal the door answers with a 5xx is the job\'s own state', () => {
  const m = /const STATUS_OF[^=]*=\s*\{([^}]*)\}/.exec(read('src/core/plugin-jobs/serve.ts'))
  const map = Object.fromEntries([...(m?.[1] ?? '').matchAll(/(\w+):\s*(\d{3})/g)].map((x) => [x[1]!, Number(x[2])]))
  const fives = Object.entries(map).filter(([, status]) => status >= 500).map(([code]) => code)

  it('reads the map', () => {
    expect(Object.keys(map).length).toBeGreaterThanOrEqual(10)
  })

  it('lists each one, and nothing that is gone', () => {
    expect(fives.sort()).toEqual(Object.keys(OWN_REFUSALS).sort())
  })
})

// ── 4. The dispatcher, and a replica's relay ──────────────────────────────────────────────────

describe('the dispatcher writes an error\'s own answer in one place, with its code', () => {
  it('answers a status that is not its own only through pluginRouteErrorAnswer', () => {
    const statuses = codeLines('src/web/plugin-route-dispatcher.ts').flatMap((line) => [...line.matchAll(/res\.status\(([^)]*)\)/g)].map((x) => x[1]!.trim()))
    expect(statuses.length).toBeGreaterThanOrEqual(3)
    // A literal, the forwarded answer's own status, or the error's answer (which carries its code).
    for (const s of statuses) expect(/^\d{3}$/.test(s) || s === 'response.status' || s === 'http.status', s).toBe(true)
    expect(read('src/web/plugin-route-dispatcher.ts')).toContain('res.status(http.status).json(http.body)')
  })

  it('carries the code of a job route\'s error and of a relay\'s, and none where there is none', () => {
    expect(pluginRouteErrorAnswer(new JobRouteError('Dev box is not connected', 503, 5, 'host_reconnecting')))
      .toEqual({ status: 503, body: { error: 'Dev box is not connected', code: 'host_reconnecting' }, retryAfterS: 5 })
    expect(pluginRouteErrorAnswer(new JobRouteError('the job is not running', 503, 4)))
      .toEqual({ status: 503, body: { error: 'the job is not running' }, retryAfterS: 4 })
    expect(pluginRouteErrorAnswer(new PluginRuntimeRelayError('Your Mac is not connected', 503, { code: 'bridge_offline' })))
      .toEqual({ status: 503, body: { error: 'Your Mac is not connected', code: 'bridge_offline' } })
    expect(pluginRouteErrorAnswer(new Error('boom'))).toBeNull()
  })

  it('a replica\'s relay says its Mac is away with a host-away code', () => {
    const line = codeLines('src/web/routes/plugin-runtime-bridge.ts').find((l) => l.includes("failure.kind === 'bridge_offline'"))
    expect(line).toBeDefined()
    const code = /code:\s*'([a-z_]+)'/.exec(line!)?.[1]
    expect(code && HOST_AWAY_CODES.has(code), line).toBe(true)
    // Only a request that never went: one that went out and failed may have run on the Mac.
    expect(line).toContain('failure.notSent ? { code:')
  })
})

// ── 5. The plugin jobs routes ─────────────────────────────────────────────────────────────────

describe('the plugin jobs routes answer a link failure before an error\'s own status', () => {
  const lines = codeLines('src/web/routes/plugin-jobs-routes.ts')
  const src = lines.join('\n')

  it('every catch answers through answerError, which asks for the link answer first', () => {
    const catches = lines.filter((l) => /\bcatch \(/.test(l)).length
    expect(catches).toBeGreaterThanOrEqual(3)
    expect(lines.filter((l) => l.includes('answerError(req, res, error)')).length).toBe(catches)
    const fn = src.slice(src.indexOf('function answerError('), src.indexOf('export function mountPluginJobsRoutes'))
    expect(fn.indexOf('linkFailureAnswer(error, req.method)')).toBeGreaterThan(0)
    expect(fn.indexOf('linkFailureAnswer(error, req.method)')).toBeLessThan(fn.indexOf('statusOf(error)'))
    // No other place answers an error's own status.
    expect(src.split('res.status(statusOf(error))').length - 1).toBe(1)
  })

  /** An error the manager throws with its own 5xx, with why it is not a machine away. */
  const OWN_MANAGER_5XX: Record<string, string> = {
    'the plugins are still loading': 'this server is still starting',
  }

  it('the manager raises a machine away as a link failure, and every 5xx it throws itself is listed', () => {
    const manager = codeLines('src/core/plugin-jobs/manager.ts')
    const own = manager.filter((l) => /status:\s*5\d\d/.test(noStrings(l)))
    expect(own.length).toBeGreaterThanOrEqual(1)
    for (const line of own) {
      expect(Object.keys(OWN_MANAGER_5XX).some((words) => line.includes(words)), `${line.trim()}: a machine away is thrown as markLinkFailure(err, 'no-link') with no status; its own state goes in OWN_MANAGER_5XX with why`).toBe(true)
    }
    for (const words of Object.keys(OWN_MANAGER_5XX)) expect(own.some((l) => l.includes(words)), words).toBe(true)
    // A link that is not up (awayWords: not connected, or still being set up).
    const away = manager.filter((l) => l.includes('awayWords(rec)') && /\bthrow\b/.test(l))
    expect(away.length).toBeGreaterThanOrEqual(1)
    for (const line of away) expect(line, line.trim()).toContain('markLinkFailure(')
  })

  it('answers the machine away in the error\'s own words with the shared status and code, and an error\'s own status as it is', async () => {
    const logs = vi.fn<(...args: unknown[]) => Promise<unknown>>()
    vi.doMock('../../src/core/plugin-jobs/index.js', () => ({ getPluginJobsManager: () => ({ logs, status: async () => null }), pluginJobsOffReason: () => undefined }))
    try {
      const { mountPluginJobsRoutes } = await import('../../src/web/routes/plugin-jobs-routes.js')
      const router = express.Router()
      mountPluginJobsRoutes(router, { cloudMode: false })
      const app = express()
      app.use('/api/plugin-runtime', router)
      const server = await new Promise<Server>((ok) => { const s = app.listen(0, () => ok(s)) })
      try {
        const get = async () => {
          const r = await fetch(`http://127.0.0.1:${(server.address() as { port: number }).port}/api/plugin-runtime/acme-door/jobs/worker/logs`)
          return { status: r.status, body: await r.json() }
        }
        logs.mockRejectedValueOnce(markLinkFailure(new Error('devbox is not connected'), 'no-link'))
        expect(await get()).toEqual({ status: 503, body: { error: 'devbox is not connected', code: 'host_reconnecting' } })
        logs.mockRejectedValueOnce(markLinkFailure(new Error('connection closed'), 'lost'))
        expect(await get()).toEqual({ status: 503, body: { error: 'connection closed', code: 'host_reconnecting' } })
        logs.mockRejectedValueOnce(Object.assign(new Error('the Walnut server there is older than plugin jobs'), { status: 409 }))
        expect(await get()).toEqual({ status: 409, body: { error: 'the Walnut server there is older than plugin jobs' } })
        logs.mockRejectedValueOnce(new Error('boom'))
        expect(await get()).toEqual({ status: 400, body: { error: 'boom' } })
      } finally { await new Promise((ok) => server.close(ok)) }
    } finally { vi.doUnmock('../../src/core/plugin-jobs/index.js') }
  })
})

// ── The whole path: the real door, dispatcher and request logger ──────────────────────────────

describe('through the real request logger: the job\'s machine away is unreachable, never the route\'s server error', () => {
  let server: Server | undefined
  /** Per plugin id: what the request logger's own reader said of each answer (what real use is handed). */
  let readAs: Record<string, boolean[]>

  afterEach(async () => {
    if (server) await new Promise((ok) => server!.close(ok))
    server = undefined
    resetFinalAnswersForTest()
    vi.restoreAllMocks()
  })

  /** One plugin per case, each with the real door over a host that fails that way. */
  type Case = { away: true } | { kind: LinkFailureKind } | { refusal: string } | { silent: true } | { flaps: true } | { held: true }
  /** The `flaps` case's host: away, or answering. */
  let flapsUp = false
  /** The `held` case's host: connected and holding each request until the test drops its link, or away. */
  let heldUp = false
  let held: Array<() => void> = []
  const cases: Record<string, Case> = {
    'not-connected': { away: true },
    flaps: { flaps: true },
    'hangs-up': { held: true },
    ...Object.fromEntries(LINK_FAILURE_KINDS.map((kind) => [`link-${kind}`, { kind }])),
    'never-answers': { silent: true },
    'job-down': { refusal: 'not_running' },
  }

  async function listen(): Promise<number> {
    const jobsOf = (c: Case) => {
      const handle: JobsHost = {
        hostKey: 'devbox', connected: true, hasCapability: () => true,
        send: async () => {
          if ('flaps' in c) return { ok: true, status: 200, headers: { 'content-type': 'application/json' }, size: 2, data: Buffer.from('{}').toString('base64') }
          if ('kind' in c) throw markLinkFailure(new Error(`link trouble ${c.kind}`), c.kind)
          if ('silent' in c) return new Promise<Record<string, unknown>>(() => {})
          if ('held' in c) return new Promise<Record<string, unknown>>((_ok, fail) => { held.push(() => fail(markLinkFailure(new Error('the link closed'), 'lost'))) })
          return { ok: false, error: 'the job "worker" is not running', errorKind: (c as { refusal: string }).refusal }
        },
        uploadFile: async () => ({}),
      }
      const away = () => 'away' in c || ('flaps' in c && !flapsUp) || ('held' in c && !heldUp)
      return (r: PluginHttpRelayRequest) => forwardJobRoute({
        // The held host fails only when the test drops its link, never on the door's own clock.
        home: '/home/tester/.open-walnut', timeoutMs: 'held' in c ? 60_000 : 100,
        serveTarget: async () => (away() ? { error: 'Dev box is not connected, so the job\'s routes cannot be reached', retryAfterS: 5, away: true as const } : { handle, where: 'Dev box' }),
      }, r)
    }
    const forwards = Object.fromEntries(Object.entries(cases).map(([id, c]) => [id, jobsOf(c)]))
    const jobs = { serves: (id: string) => id in forwards, forward: (r: PluginHttpRelayRequest) => forwards[r.pluginId]!(r) }
    const registry = new IntegrationRegistry()
    const app = express()
    readAs = {}
    heldUp = false
    held = []
    app.use(requestLogger)
    app.use((req, res, next) => {
      res.on('finish', () => { (readAs[req.originalUrl.split('/')[3]!] ??= []).push(isHostUnreachableAnswer(res)) })
      next()
    })
    app.use('/api/plugins/:pluginId', createPluginBodyParser(registry, false, jobs.serves))
    app.use('/api/plugins', createPluginRouteDispatcher(registry, { forwards: jobs }))
    server = await new Promise<Server>((ok) => { const s = app.listen(0, () => ok(s)) })
    return (server.address() as { port: number }).port
  }

  it('a read of a route whose machine is away: 503 host_reconnecting, read as unreachable by the logger and as coming back by a browser', async () => {
    const port = await listen()
    const warn = vi.spyOn(log.web, 'warn')
    flapsUp = false
    const away = Object.keys(cases).filter((id) => id !== 'job-down')
    for (const id of away) {
      const r = await fetch(`http://127.0.0.1:${port}/api/plugins/${id}/status`)
      const body = await r.json() as { error: string; code?: string }
      expect({ id, status: r.status, code: body.code }).toEqual({ id, status: 503, code: 'host_reconnecting' })
      expect(r.headers.get('retry-after'), id).toBe('5')
      // The door's own words stay in `error`: a plugin's page shows them.
      expect(typeof body.error === 'string' && body.error.includes('Dev box'), id).toBe(true)
      expect(isComingBackAnswer(r.status, body), id).toBe(true)
    }
    const down = await fetch(`http://127.0.0.1:${port}/api/plugins/job-down/status`)
    expect(down.status).toBe(503)
    expect((await down.json() as { code?: string }).code).toBeUndefined()
    const metaOf = (id: string) => warn.mock.calls.find(([m]) => String(m).startsWith(`GET /api/plugins/${id}/status `))?.[1] as { hostAway?: boolean } | undefined
    // The logger writes its line when the response has finished: wait for the lines themselves.
    await vi.waitFor(() => {
      for (const id of away) expect(readAs[id], id).toEqual([true])
      // A job that does not run is the plugin's own trouble: still its route's own answer.
      expect(readAs['job-down']).toEqual([false])
      // The log line says which it is, for whoever counts 5xx lines.
      for (const id of away) expect(metaOf(id)?.hostAway, id).toBe(true)
      expect(metaOf('job-down')).toBeDefined()
    })
    expect(metaOf('job-down')?.hostAway).toBeUndefined()
  })

  it('a write that went out and got no answer says it may have run: 504 host_no_answer; one that never went out is 503', async () => {
    const port = await listen()
    const post = async (id: string) => {
      const r = await fetch(`http://127.0.0.1:${port}/api/plugins/${id}/status`, { method: 'POST', body: 'x' })
      return { status: r.status, code: (await r.json() as { code?: string }).code }
    }
    expect(await post('not-connected')).toEqual({ status: 503, code: 'host_reconnecting' })
    expect(await post('link-no-link')).toEqual({ status: 503, code: 'host_reconnecting' })
    expect(await post('link-lost')).toEqual({ status: 504, code: 'host_no_answer' })
    expect(await post('link-no-answer')).toEqual({ status: 504, code: 'host_no_answer' })
    expect(await post('never-answers')).toEqual({ status: 504, code: 'host_no_answer' })
  })

  it('a poll through an outage logs one warn line, then info; a job that is down warns each time', async () => {
    const port = await listen()
    const warn = vi.spyOn(log.web, 'warn')
    const info = vi.spyOn(log.web, 'info')
    for (let i = 0; i < 4; i++) await fetch(`http://127.0.0.1:${port}/api/plugins/not-connected/status`)
    for (let i = 0; i < 3; i++) await fetch(`http://127.0.0.1:${port}/api/plugins/job-down/status`)
    const count = (calls: unknown[][], id: string) => calls.filter(([m]) => String(m).startsWith(`GET /api/plugins/${id}/status `)).length
    await vi.waitFor(() => {
      expect({ warn: count(warn.mock.calls, 'not-connected'), info: count(info.mock.calls, 'not-connected') }).toEqual({ warn: 1, info: 3 })
      expect({ warn: count(warn.mock.calls, 'job-down'), info: count(info.mock.calls, 'job-down') }).toEqual({ warn: 3, info: 0 })
    })
  })

  it('a host that came back and goes away again warns again: each outage is one warn', async () => {
    const port = await listen()
    const warn = vi.spyOn(log.web, 'warn')
    const info = vi.spyOn(log.web, 'info')
    const hit = async () => (await fetch(`http://127.0.0.1:${port}/api/plugins/flaps/status`)).status
    flapsUp = false
    expect([await hit(), await hit()]).toEqual([503, 503])
    flapsUp = true
    expect(await hit()).toBe(200)
    flapsUp = false
    expect([await hit(), await hit()]).toEqual([503, 503])
    const lines = (calls: unknown[][]) => calls.filter(([m]) => String(m).startsWith('GET /api/plugins/flaps/status ')).length
    // Five answers, five lines: two outages are two warns, their repeats and the 200 are info.
    await vi.waitFor(() => expect(lines(warn.mock.calls) + lines(info.mock.calls)).toBe(5))
    expect(lines(warn.mock.calls)).toBe(2)
  })

  it('an away answer nobody read (the caller hung up first) is not the outage\'s first: the next one read warns', async () => {
    const port = await listen()
    const warn = vi.spyOn(log.web, 'warn')
    const info = vi.spyOn(log.web, 'info')
    const url = `http://127.0.0.1:${port}/api/plugins/hangs-up/status`
    const lines = (calls: unknown[][]) => calls.filter(([m]) => String(m).startsWith('GET /api/plugins/hangs-up/status ')).length
    // A check asks while the host holds the request, and gives up before any answer.
    heldUp = true
    const gone = new AbortController()
    const first = fetch(url, { signal: gone.signal }).then(() => 'answered', () => 'hung up')
    await vi.waitFor(() => expect(held).toHaveLength(1))
    gone.abort()
    expect(await first).toBe('hung up')
    // The server has seen the caller go: the logger writes that request's line then.
    await vi.waitFor(() => expect(lines(info.mock.calls)).toBe(1))
    // Only now does the link drop: an away answer with nobody left to read it.
    heldUp = false
    held[0]!()
    expect([(await fetch(url)).status, (await fetch(url)).status]).toEqual([503, 503])
    // Three requests, three lines: the first answer anyone read is the outage's one warn.
    await vi.waitFor(() => expect(lines(warn.mock.calls) + lines(info.mock.calls)).toBe(3))
    expect(lines(warn.mock.calls)).toBe(1)
  })
})
