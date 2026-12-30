/**
 * A final answer about an id with no run (a job the host does not hold, a copy Walnut does not
 * hold) says it is final, counts the reads of it, and a repeat logs at info, not warn
 * (src/core/hosts/repeat-answers.ts). 2026-11-22: a host_exec call's answer was lost while the
 * Mac's disk was full, and a session's shell loop read that job id every 10 s for 40 minutes, a
 * 404 warn line each, until the log-spike alarm rang.
 *
 * The class guard: every place that answers such an id goes through noteFinalAnswer, and every
 * route that answers a host refusal marks its repeats, so a new member of either cannot log a warn
 * line per poll again.
 */
import { describe, it, expect, vi, afterEach } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import type { Request, Response } from 'express'
import { EventEmitter } from 'node:events'
import { noteFinalAnswer, resetFinalAnswersForTest } from '../../../src/core/hosts/repeat-answers.js'
import { requestLogger } from '../../../src/web/middleware/request-logger.js'
import { markRepeatAnswerIf, markHostRefusalRepeat } from '../../../src/web/middleware/handled-failure.js'
import { HOST_AWAY_CODES, SERVER_STOP_CODE } from '../../../src/web/middleware/host-unreachable-answer.js'
import { log } from '../../../src/logging/index.js'
import { callerRunId, lostRunLines, RUN_ID_OPS } from '../../../src/providers/host-exec-run-id.js'
import { daemonRuntimeText } from '../../helpers/daemon-runtime-text.js'

const ROOT = path.resolve(__dirname, '../../..')
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8')

afterEach(() => { vi.restoreAllMocks(); resetFinalAnswersForTest() })

describe('noteFinalAnswer', () => {
  it('counts the answers before this one for the same key, within an hour', () => {
    const t = 1_000_000
    expect(noteFinalAnswer('job\u0000t1\u0000mac\u0000hx-1', t)).toBe(0)
    expect(noteFinalAnswer('job\u0000t1\u0000mac\u0000hx-1', t + 10_000)).toBe(1)
    expect(noteFinalAnswer('job\u0000t1\u0000mac\u0000hx-1', t + 20_000)).toBe(2)
    // Another id, or the same one after an hour of quiet, starts again.
    expect(noteFinalAnswer('job\u0000t1\u0000mac\u0000hx-2', t + 20_000)).toBe(0)
    expect(noteFinalAnswer('job\u0000t1\u0000mac\u0000hx-1', t + 20_000 + 60 * 60_000)).toBe(0)
  })
})

describe('request log: a repeated final answer', () => {
  function fire(status: number, data: Record<string, unknown>): { warn: number; info: number } {
    const warn = vi.spyOn(log.web, 'warn')
    const info = vi.spyOn(log.web, 'info')
    const res = new EventEmitter() as unknown as Response & EventEmitter
    ;(res as unknown as { statusCode: number }).statusCode = status
    const sent: Record<string, string> = {}
    ;(res as unknown as Record<string, unknown>).setHeader = (name: string, value: string) => { sent[name.toLowerCase()] = value; return res }
    ;(res as unknown as Record<string, unknown>).getHeader = (name: string) => sent[name.toLowerCase()]
    const url = '/api/v1/hosts/__local__/exec/hx-d6914a0f?wait_ms=15000'
    const req = { method: 'GET', originalUrl: url, path: url.split('?')[0], query: {}, headers: {} } as unknown as Request
    requestLogger(req, res, () => {})
    markRepeatAnswerIf(res, data)
    res.emit('finish')
    const mine = (calls: unknown[][]) => calls.filter(([m]) => String(m).startsWith('GET /api/v1/hosts/__local__/exec/')).length
    return { warn: mine(warn.mock.calls), info: mine(info.mock.calls) }
  }

  it('the first 404 is a warn line, a repeat of it is info', () => {
    expect(fire(404, { final: true })).toEqual({ warn: 1, info: 0 })
    expect(fire(404, { final: true, repeats: 3 })).toEqual({ warn: 0, info: 1 })
  })

  it('a 5xx is never quieted by the mark', () => {
    expect(fire(503, { repeats: 3 })).toEqual({ warn: 1, info: 0 })
  })
})

/** One host call through the request logger and the refusal mark: its warn and info lines, and the `repeats` its answer carries. */
function fire(status: number, opId: string | undefined, url = '/api/v1/hosts/clouddev/exec', code = status === 429 ? 'busy' : 'exec_grant_required', body: unknown = { command: `echo ${opId ?? 'none'}` }, sid = '', data0: Record<string, unknown> = {}): { warn: number; info: number; repeats?: unknown } {
  const warn = vi.spyOn(log.web, 'warn')
  const info = vi.spyOn(log.web, 'info')
  const res = new EventEmitter() as unknown as Response & EventEmitter
  ;(res as unknown as { statusCode: number }).statusCode = status
  const sent: Record<string, string> = {}
  ;(res as unknown as Record<string, unknown>).setHeader = (name: string, value: string) => { sent[name.toLowerCase()] = value; return res }
  ;(res as unknown as Record<string, unknown>).getHeader = (name: string) => sent[name.toLowerCase()]
  const headers: Record<string, string> = { ...(opId ? { 'x-walnut-op-id': opId } : {}), ...(sid ? { 'x-walnut-caller-sid': sid } : {}) }
  const req = { method: 'POST', originalUrl: url, path: url, query: {}, headers, body } as unknown as Request
  requestLogger(req, res, () => {})
  const data: Record<string, unknown> = { ...data0 }
  markHostRefusalRepeat(req, res, { status, code, data })
  res.emit('finish')
  const mine = (calls: unknown[][]) => calls.filter(([m]) => String(m).startsWith(`POST ${url} `)).length
  const out = { warn: mine(warn.mock.calls), info: mine(info.mock.calls), ...('repeats' in data ? { repeats: data.repeats } : {}) }
  vi.restoreAllMocks()   // each call counts only its own lines
  return out
}

describe('request log: a full cap is one warn line per caller and host each clock hour', () => {
  // 2026-11-23: eight host_exec calls waited for a slot on clouddev, each asked again by the gateway
  // under its own op id about every 5 s: 92 warn lines in ten minutes. 2026-12-06: two calls under
  // their own run ids (no op id), 39 in three minutes. 2026-12-11: clouddev's eight places full at
  // load 90, and 33 calls from the Mac's CLI in an hour, each a NEW call under a new id that waited
  // 20 s: keyed on the call, each was a first again. A full cap is one condition, whichever call meets it.
  const inOneHour = (body: () => void) => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try { vi.setSystemTime(Date.UTC(2026, 11, 11, 12, 0, 30)); body() } finally { vi.useRealTimers() }
  }
  const job = (id: string) => ({ command: `echo ${id}`, background: true, job_id: id })

  it('the first busy refusal is a warn line; every later one from that caller on that host is info, whatever call it is', () => {
    inOneHour(() => {
      expect(fire(429, 'oc-a-0')).toEqual({ warn: 1, info: 0 })
      // The same call resent under its op id, under its run id, a new call under a new id, a call with no id at all.
      for (let i = 0; i < 5; i++) expect(fire(429, 'oc-a-0')).toMatchObject({ warn: 0, info: 1 })
      for (let i = 0; i < 5; i++) expect(fire(429, undefined, undefined, 'busy', job('hx-link-1'))).toMatchObject({ warn: 0, info: 1 })
      for (let i = 0; i < 30; i++) expect(fire(429, undefined, undefined, 'busy', job(`hx-link-new-${i}`))).toMatchObject({ warn: 0, info: 1 })
      expect(fire(429, 'oc-b-0')).toMatchObject({ warn: 0, info: 1 })
      expect(fire(429, undefined)).toMatchObject({ warn: 0, info: 1 })
    })
  })

  it('a repeat carries how many came before, so a loop reading it can tell the cap stays full', () => {
    inOneHour(() => {
      expect(fire(429, 'oc-a-0')).toEqual({ warn: 1, info: 0 })
      expect(fire(429, 'oc-b-0')).toEqual({ warn: 0, info: 1, repeats: 1 })
      expect(fire(429, 'oc-c-0')).toEqual({ warn: 0, info: 1, repeats: 2 })
    })
  })

  it('each cap is its own signal: a task at its own four does not hide a host full for everyone', () => {
    inOneHour(() => {
      const cap = (c: string, id: string) => fire(429, undefined, undefined, 'busy', job(id), '', { cap: c })
      expect(cap('task', 'hx-t-1')).toEqual({ warn: 1, info: 0 })
      expect(cap('task', 'hx-t-2')).toEqual({ warn: 0, info: 1, repeats: 1 })
      expect(cap('host', 'hx-h-1')).toEqual({ warn: 1, info: 0 })
      expect(cap('host', 'hx-h-2')).toEqual({ warn: 0, info: 1, repeats: 1 })
      expect(cap('host-waits', 'hx-w-1')).toEqual({ warn: 1, info: 0 })
    })
  })

  it('every busy refusal takeSlot throws names its cap in the answer (the key the count splits on)', () => {
    const text = read('src/core/hosts/host-exec.ts')
    const fn = text.slice(text.indexOf('async function takeSlot('), text.indexOf('\n}\n', text.indexOf('async function takeSlot(')))
    const throws = [...fn.matchAll(/new HostExecError\([^\n]*?429, 'busy', (\w+)\)/g)]
    expect(throws.length).toBe(4)
    for (const m of throws) expect(m[1]).toBe('data')
    expect(fn).toMatch(/const data: Record<string, unknown> = \{ cap: full,/)
  })

  it('another caller, another host or another route is its own first', () => {
    inOneHour(() => {
      expect(fire(429, 'oc-a-0')).toEqual({ warn: 1, info: 0 })
      expect(fire(429, 'oc-a-0', undefined, 'busy', undefined, 'sid-b')).toEqual({ warn: 1, info: 0 })
      expect(fire(429, 'oc-a-0', '/api/v1/hosts/olddev/exec')).toEqual({ warn: 1, info: 0 })
      expect(fire(429, 'oc-a-0', '/api/v1/hosts/clouddev/http')).toEqual({ warn: 1, info: 0 })
    })
  })

  it('a cap full all day says so once each clock hour per caller and host', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(Date.UTC(2026, 11, 11, 9, 0, 30))
      let warn = 0
      // A refusal of a new call every two minutes for three hours.
      for (let i = 0; i < 90; i++) {
        warn += fire(429, undefined, undefined, 'busy', job(`hx-day-${i}`)).warn
        vi.setSystemTime(Date.now() + 2 * 60_000)
      }
      expect(warn).toBe(3)
    } finally { vi.useRealTimers() }
  })

  it('a 429 of another kind is no full cap: a warn each', () => {
    expect(fire(429, 'oc-d-0', undefined, 'throttled')).toEqual({ warn: 1, info: 0 })
    expect(fire(429, 'oc-d-0', undefined, 'throttled')).toEqual({ warn: 1, info: 0 })
  })

  it('the cap refusal itself logs who held the places, at info (the request log line names neither)', () => {
    const text = read('src/core/hosts/host-exec.ts')
    const at = text.indexOf("log.session.info('host exec: cap full, nothing ran'")
    expect(at).toBeGreaterThan(0)
    const line = text.slice(at, text.indexOf('})', at))
    for (const k of ['taskId', 'host', 'cap', 'holders']) expect(line).toContain(k)
    // The kind of run asked for (quick, short, long, wait): a flag lost on the way shows here (2026-12-15).
    expect(line).toMatch(/\brun, background\b/)
    expect(text.slice(text.lastIndexOf('const run = ', at), at)).toContain("waitOnly ? 'wait' : short ? 'short' : quick ? 'quick' : 'long'")
  })

  it('every 429 a host call throws in src/core/hosts is a busy refusal (the kind a resend repeats)', () => {
    const dir = path.join(ROOT, 'src/core/hosts')
    const sites: string[] = []
    for (const f of fs.readdirSync(dir).filter((n) => n.endsWith('.ts'))) {
      const text = fs.readFileSync(path.join(dir, f), 'utf8')
      for (const m of text.matchAll(/new HostExecError\([^\n]*?,\s*429\s*,\s*'([a-z_]+)'/g)) { sites.push(f); expect(m[1], f).toBe('busy') }
      // A status table that maps a host's code to 429 maps only busy.
      for (const m of text.matchAll(/(\w+):\s*429\b/g)) expect(m[1], f).toBe('busy')
    }
    expect(new Set(sites)).toEqual(new Set(['host-copy.ts', 'host-exec.ts', 'host-http.ts', 'host-mcp.ts']))
  })
})

describe('request log: the same request refused the same way again', () => {
  // 2026-11-30: a session's wait loop on another Mac asked host_exec on this Mac every minute to look
  // at a file in ~/Downloads; each call (its own op id and run id) was refused 409 may_prompt, a warn
  // line each, until the log-spike alarm rang.
  const url = '/api/v1/hosts/__local__/exec'
  const poll = (jobId: string, command = 'ls -l ~/Downloads/Xcode.xip', sid = 'sid-a') =>
    fire(409, `oc-${jobId}-0`, url, 'may_prompt', { command, job_id: `hx-${jobId}`, wait_ms: 15000 }, sid)

  it('the first refusal is a warn line; each repeat of it is info and says how many came before', () => {
    expect(poll('1')).toEqual({ warn: 1, info: 0 })
    expect(poll('2')).toEqual({ warn: 0, info: 1, repeats: 1 })
    expect(poll('3')).toEqual({ warn: 0, info: 1, repeats: 2 })
  })

  it('another command, another caller, another route or another refusal is its own signal', () => {
    expect(poll('1')).toEqual({ warn: 1, info: 0 })
    expect(poll('2', 'ls -l ~/Documents')).toEqual({ warn: 1, info: 0 })
    expect(poll('3', undefined, 'sid-b')).toEqual({ warn: 1, info: 0 })
    const same = { command: 'ls -l ~/Downloads/Xcode.xip', wait_ms: 15000 }
    expect(fire(409, 'oc-4-0', '/api/v1/hosts/clouddev/exec', 'may_prompt', { ...same, job_id: 'hx-4' }, 'sid-a')).toEqual({ warn: 1, info: 0 })
    expect(fire(409, 'oc-5-0', url, 'makes_sound', { ...same, job_id: 'hx-5' }, 'sid-a')).toEqual({ warn: 1, info: 0 })
  })

  it('every refusal code a host call answers, other than a 429, is quieted on repeat (the class)', () => {
    // Every 4xx code thrown in src/core/hosts and every daemon code mapped to one: a new code joins by itself.
    const codes = new Set<string>()
    const dir = path.join(ROOT, 'src/core/hosts')
    for (const f of fs.readdirSync(dir).filter((n) => n.endsWith('.ts'))) {
      const text = fs.readFileSync(path.join(dir, f), 'utf8')
      for (const m of text.matchAll(/new HostExecError\([^\n]*?,\s*(4\d\d)\s*,\s*'([a-z_]+)'/g)) if (m[1] !== '429') codes.add(m[2]!)
    }
    const table = read('src/core/hosts/host-exec.ts').match(/const DAEMON_STATUS[^{]*\{([^}]*)\}/)?.[1] ?? ''
    for (const m of table.matchAll(/(\w+):\s*(4\d\d)\b/g)) if (m[2] !== '429') codes.add(m[1]!)
    expect(codes).toContain('may_prompt')
    expect(codes).toContain('cwd_missing')
    for (const code of codes) {
      const body = { command: `true # ${code}` }
      expect(fire(409, 'oc-x-0', url, code, { ...body, job_id: 'hx-x' }, 'sid-class'), code).toEqual({ warn: 1, info: 0 })
      expect(fire(409, 'oc-y-0', url, code, { ...body, job_id: 'hx-y' }, 'sid-class'), code).toEqual({ warn: 0, info: 1, repeats: 1 })
    }
  })

  it('a host_copy poll for a file not yet there is one warn line, though the CLI gives each call its own copy_id', () => {
    // 2026-12-15: a session's shell loop asked host_copy every 4 s for a .done file on clouddev before
    // it was written; each call (its own copy_id) answered 404 source_missing, a warn line each.
    const copy = (id: string) => fire(404, `oc-${id}-0`, '/api/v1/host-copy', 'source_missing',
      { from_host: 'clouddev', from: '/tmp/rl/cmd/s06.done', to_host: '__local__', to: '/tmp/s06.done', copy_id: `hc-${id}` }, 'sid-copy')
    expect(copy('1')).toEqual({ warn: 1, info: 0 })
    expect(copy('2')).toEqual({ warn: 0, info: 1, repeats: 1 })
  })

  it('every op whose calls carry a caller-picked run id has that id left out of the repeat count (the class)', () => {
    expect(RUN_ID_OPS).toEqual(expect.arrayContaining(['host_exec', 'host_copy']))
    for (const op of RUN_ID_OPS) {
      const call = (n: string) => {
        const args: Record<string, unknown> = { what: `same request of ${op}` }
        callerRunId(op, args, () => `run-${n}`)
        return fire(409, `oc-${op}-${n}-0`, `/api/v1/run-op/${op}`, 'some_refusal', args, 'sid-run-ops')
      }
      expect(call('a'), op).toEqual({ warn: 1, info: 0 })
      expect(call('b'), op).toEqual({ warn: 0, info: 1, repeats: 1 })
    }
  })
})

/** A host call answered 503 with `code` through the request logger, its body sent with res.json as a route does. */
function away(jobId: string, { host = 'clouddev', sid = 'sid-a', code = 'host_offline', late = false } = {}): { warn: number; info: number } {
  const warn = vi.spyOn(log.web, 'warn')
  const info = vi.spyOn(log.web, 'info')
  const url = `/api/v1/hosts/${host}/exec/${jobId}?offset=93&wait_ms=20000`
  const res = new EventEmitter() as unknown as Response & EventEmitter
  ;(res as unknown as { statusCode: number }).statusCode = 200
  const sent: Record<string, string> = {}
  ;(res as unknown as Record<string, unknown>).setHeader = (name: string, value: string) => { sent[name.toLowerCase()] = value; return res }
  ;(res as unknown as Record<string, unknown>).getHeader = (name: string) => sent[name.toLowerCase()]
  ;(res as unknown as Record<string, unknown>).status = (n: number) => { (res as unknown as { statusCode: number }).statusCode = n; return res }
  ;(res as unknown as Record<string, unknown>).json = () => res
  const req = { method: 'GET', originalUrl: url, path: url.split('?')[0], params: { host, jobId }, query: {}, headers: { 'x-walnut-caller-sid': sid } } as unknown as Request
  requestLogger(req, res, () => {})
  const data: Record<string, unknown> = late ? { answerLate: true } : {}
  markHostRefusalRepeat(req, res, { status: 503, code, data })
  res.status(503).json({ error: `Walnut cannot reach ${host} now.`, code, ...data })
  res.emit('finish')
  const mine = (calls: unknown[][]) => calls.filter(([m]) => String(m).startsWith(`GET ${url} `)).length
  const out = { warn: mine(warn.mock.calls), info: mine(info.mock.calls) }
  vi.restoreAllMocks()
  return out
}

describe('request log: a host that is away, polled through the outage', () => {
  // A host away or slow is that host's condition: one warn line each clock hour, whoever polls it and
  // whatever was answered in between. 2026-12-30: a link that went slow and back several times under
  // eleven callers was 36 warn lines in an hour while the count was kept per caller and forgotten at
  // each success, and the log-spike alarm rang.
  const inOneHour = (body: () => void) => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try { vi.setSystemTime(Date.UTC(2026, 11, 30, 4, 0, 30)); body() } finally { vi.useRealTimers() }
  }

  /** The same read answered 200 through the request logger: a success between two failures. */
  const answered = (jobId: string, sid: string) => {
    const url = `/api/v1/hosts/clouddev/exec/${jobId}?offset=93&wait_ms=20000`
    const res = Object.assign(new EventEmitter(), { statusCode: 200, setHeader: () => res, getHeader: () => undefined, json: () => res }) as unknown as Response & EventEmitter
    requestLogger({ method: 'GET', originalUrl: url, path: url.split('?')[0], params: { host: 'clouddev', jobId }, query: {}, headers: { 'x-walnut-caller-sid': sid } } as unknown as Request, res, () => {})
    res.emit('finish')
  }

  it('one host condition is one warn line for the hour, whichever caller, job or route meets it', () => {
    inOneHour(() => {
      for (const late of [false, true]) {
        let warn = 0
        for (let i = 0; i < 40; i++) {
          warn += away(`hx-${i}`, { sid: `sid-${i % 11}`, late }).warn
          answered(`hx-${i}`, `sid-${i % 11}`)
          vi.setSystemTime(Date.now() + 60_000)
        }
        expect(warn, late ? 'late' : 'away').toBe(1)
        vi.setSystemTime(Date.UTC(2026, 11, 30, 4, 0, 30))
      }
    })
  })

  it('another host, and a loss of the link beside late answers, is its own signal', () => {
    inOneHour(() => {
      expect(away('hx-1', { late: true })).toEqual({ warn: 1, info: 0 })
      expect(away('hx-1')).toEqual({ warn: 1, info: 0 })
      expect(away('hx-1', { host: 'olddev' })).toEqual({ warn: 1, info: 0 })
    })
  })

  it('no host route forgets a condition when a call succeeds: a link that comes and goes would warn each time', () => {
    for (const f of ['routes/host-exec-v1.ts', 'routes/host-copy-v1.ts', 'middleware/handled-failure.ts']) {
      expect(read(`src/web/${f}`), f).not.toMatch(/forgetFinalAnswer|noteHostAnswered/)
    }
  })

  it('copies between other hosts are their own signal; the same two hosts are one', () => {
    inOneHour(() => {
      const quiet = (from: string, to: string, sid: string) => {
        const set = vi.fn()
        markHostRefusalRepeat({ method: 'POST', path: '/host-copy', body: { from_host: from, to_host: to }, route: { path: '/host-copy' }, headers: { 'x-walnut-caller-sid': sid } } as unknown as Request,
          { setHeader: set } as unknown as Response, { status: 503, code: 'host_offline', data: {} })
        return set.mock.calls.length > 0
      }
      expect([quiet('a', 'b', 's1'), quiet('a', 'b', 's2'), quiet('a', 'c', 's2')]).toEqual([false, true, false])
    })
  })

  it('reads of different copies through one outage are one warn line: a copy names no host, so its route counts', () => {
    inOneHour(() => {
      const marked = ['hc-1', 'hc-2', 'hc-3'].map((id) => {
        const set = vi.fn()
        markHostRefusalRepeat({ method: 'GET', path: `/host-copy/${id}`, params: { copyId: id }, route: { path: '/host-copy/:copyId' }, headers: {} } as unknown as Request,
          { setHeader: set } as unknown as Response, { status: 503, code: 'host_offline', data: {} })
        return set.mock.calls.length
      })
      expect(marked).toEqual([0, 1, 1])
    })
  })

  it('a host slow all day says so once each clock hour, though its late answers never stop', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(Date.UTC(2026, 11, 10, 9, 0, 30))
      let warn = 0
      // A late answer every five minutes for three hours: the sliding repeat window alone would warn once.
      for (let i = 0; i < 36; i++) {
        warn += away(`hx-${i}`, { late: true }).warn
        vi.setSystemTime(Date.now() + 5 * 60_000)
      }
      expect(warn).toBe(3)
    } finally { vi.useRealTimers() }
  })

  it('every 503 code a host call throws in src/core/hosts that says its host is away is quieted on repeat (the class)', () => {
    const codes = new Set<string>()
    const dir = path.join(ROOT, 'src/core/hosts')
    for (const f of fs.readdirSync(dir).filter((n) => n.endsWith('.ts'))) {
      for (const m of fs.readFileSync(path.join(dir, f), 'utf8').matchAll(/\b503\s*,\s*'([a-z_]+)'/g)) if (HOST_AWAY_CODES.has(m[1]!)) codes.add(m[1]!)
    }
    expect(codes).toContain('host_offline')
    for (const code of codes) {
      expect(away('hx-x', { code, host: `host-${code}`, sid: 'sid-a' }), code).toEqual({ warn: 1, info: 0 })
      expect(away('hx-y', { code, host: `host-${code}`, sid: 'sid-b' }), code).toEqual({ warn: 0, info: 1 })
    }
  })

  it('a call this server\'s own stop cut short is info from the first: the stop is logged once (2026-12-01: nine warn lines a deploy)', () => {
    expect(away('hx-1', { code: SERVER_STOP_CODE })).toEqual({ warn: 0, info: 1 })
    expect(away('hx-2', { code: SERVER_STOP_CODE, host: 'olddev', sid: 'sid-b' })).toEqual({ warn: 0, info: 1 })
  })

  it('every answer of a stop-cut call in src carries that code with a 503 (the class)', () => {
    // Each constructor that names the stop's code passes 503 next to it, so the request log sees the 503 it quiets.
    const hits: string[] = []
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name)
        if (e.isDirectory()) walk(p)
        else if (e.name.endsWith('.ts')) {
          const text = fs.readFileSync(p, 'utf8')
          for (const m of text.matchAll(/^(?!\s*(?:\/\/|\*)).*'server_restarting'.*$/gm)) hits.push(`${path.relative(ROOT, p)}|${m[0].trim()}`)
        }
      }
    }
    walk(path.join(ROOT, 'src'))
    // A line that only compares a code with it makes no answer.
    const makers = hits.filter((h) => /Error\(/.test(h) && !/[!=]==\s*'server_restarting'/.test(h))
    expect(makers.length).toBeGreaterThanOrEqual(3)
    for (const h of makers) expect(h, h).toMatch(/\b503\s*,\s*'server_restarting'/)
    expect(read('src/core/server-stopping.ts')).toMatch(/readonly code = 'server_restarting'\s*\n\s*readonly status = 503/)
    expect(SERVER_STOP_CODE).toBe('server_restarting')
  })
})

describe('the class: answers about an id with no run', () => {
  it('every 404 a host call throws in src/core/hosts counts its repeats (noteFinalAnswer)', () => {
    const dir = path.join(ROOT, 'src/core/hosts')
    const sites: string[] = []
    for (const f of fs.readdirSync(dir).filter((n) => n.endsWith('.ts'))) {
      const text = fs.readFileSync(path.join(dir, f), 'utf8')
      const re = /new HostExecError\(/g
      let m: RegExpExecArray | null
      while ((m = re.exec(text))) {
        // The call's arguments, up to its closing paren at depth 0.
        let depth = 0, i = m.index + m[0].length - 1
        for (; i < text.length; i++) { if (text[i] === '(') depth++; else if (text[i] === ')' && --depth === 0) break }
        const call = text.slice(m.index, i + 1)
        if (!/,\s*404\s*,\s*'unknown_(job|copy)'/.test(call) && !/err\.status,\s*'unknown_job'/.test(call)) continue
        const before = text.slice(Math.max(0, m.index - 1200), m.index)
        sites.push(f)
        expect(before, `${f}: a 404 about an id with no run must count its repeats`).toMatch(/noteFinalAnswer\(/)
      }
    }
    // The known members: a job the host does not hold, a copy Walnut does not hold.
    expect(sites.sort()).toEqual(['host-copy.ts', 'host-exec-jobs.ts'])
  })

  it('a read and a stop of a job turn the host\'s unknown_job into the final answer', () => {
    const jobs = read('src/core/hosts/host-exec-jobs.ts')
    expect(jobs).toMatch(/return finalIfUnknown\(caller, host, String\(params\.job_id\), \(\) => readOnceKnown\(/)
    expect(jobs).toMatch(/err\.code === 'unknown_job' \? await unknownJob\(err, caller, host, String\(params\.job_id\), 'stop'\)/)
  })

  it('a daemon that stops ends the check runs it started (2026-11-23: orphaned runs got 403 session_only)', () => {
    // The whole runtime: the check runs are the trigger runs' (daemon-trigger-runs.ts).
    const text = daemonRuntimeText()
    const bodyOf = (name: string) => {
      const at = text.search(new RegExp(`\\nfunction ${name}\\(`))
      expect(at, name).toBeGreaterThan(0)
      return text.slice(at, text.indexOf('\n}\n', at))
    }
    // cleanup() stops the trigger runs, and that stop aborts the check runs' signal.
    expect(bodyOf('cleanup'), 'cleanup() must stop the trigger runs').toMatch(/triggerRuns\.stopTriggers\(\)/)
    expect(bodyOf('stopTriggers'), "cleanup() must abort the check runs' signal").toMatch(/demoTriggerChecks\.abort\(\)/)
    // The only signal every check run listens to is that one (checkRunFence): a new one would need its own abort here.
    expect(text.match(/signal: demoTriggerChecks\.signal|fence\.signal = demoTriggerChecks\.signal/g)?.length).toBe(1)
  })

  it('every route that answers a host refusal marks its repeats', () => {
    const dir = path.join(ROOT, 'src/web/routes')
    const routes = fs.readdirSync(dir).filter((n) => n.endsWith('.ts') && /instanceof HostExecError/.test(fs.readFileSync(path.join(dir, n), 'utf8')))
    expect(routes.length).toBeGreaterThan(0)
    // Marked before the answer goes out, and the answer carries err.data, so a repeat's `repeats` reaches the caller.
    for (const r of routes) expect(fs.readFileSync(path.join(dir, r), 'utf8'), r).toMatch(/markHostRefusalRepeat\(req, res, err\)\s*\n\s*res\.status\(err\.status\)\.json\(\{[^}]*\.\.\.err\.data/)
  })

  it('a lost answer\'s hint says unknown_job is final and names the call that converges', () => {
    const [, , last] = lostRunLines('host_exec', { host: 'mac' }, 'hx-1234')
    expect(last).toContain('no later read finds it: stop reading, and send this host_exec call again with "job_id":"hx-1234", which runs it at most once')
  })
})

describe('request log: one rule refusing one caller is a few warn lines each clock hour, whatever it asked', () => {
  // 2026-12-22: a session's script copied a new output file off the Mac every minute, each refused
  // user_data_copy. Each request was new (a new file name), so each was a warn line: 30 in an hour.
  const inOneHour = (body: () => void) => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try { vi.setSystemTime(Date.UTC(2026, 11, 22, 16, 0, 30)); body() } finally { vi.useRealTimers() }
  }
  const URL = '/api/v1/host-copy'
  const round = (n: number, code = 'user_data_copy', sid = 's1', toHost = 'clouddev') =>
    fire(403, undefined, URL, code, { from_host: '__local__', from: `/w/out/s1w${n}.out`, to_host: toHost, to: `/w/s1w${n}.txt` }, sid)

  it('a loop whose request changes each round stops warning after three', () => {
    inOneHour(() => {
      let warns = 0
      for (let n = 0; n < 40; n++) warns += round(n).warn
      expect(warns).toBe(3)
      expect(round(41)).toEqual({ warn: 0, info: 1, repeats: 40 })
    })
  })

  it('another rule, caller or pair of hosts still warns, and so does the next hour', () => {
    inOneHour(() => {
      for (let n = 0; n < 5; n++) round(n)
      expect(round(10, 'protected_path')).toMatchObject({ warn: 1, info: 0 })
      expect(round(11, 'user_data_copy', 's2')).toMatchObject({ warn: 1, info: 0 })
      expect(round(12, 'user_data_copy', 's1', 'newdev')).toMatchObject({ warn: 1, info: 0 })
      vi.setSystemTime(Date.UTC(2026, 11, 22, 17, 0, 30))
      expect(round(13)).toMatchObject({ warn: 1, info: 0 })
    })
  })
})
