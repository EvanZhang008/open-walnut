/**
 * One run of a plugin job (plugin-job-harness.ts) with a fake clock, a module given
 * in place of the bundle, and a real unix socket standing in for the daemon's agent
 * gateway. The real processes are tests/integration/plugin-jobs-twins.test.ts.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { jobFailureCode } from '../../src/providers/tool-call-output.js'
import { createPluginJobHarness, type PluginJobHarnessDeps } from '../../src/providers/plugin-job-harness.js'
import { createPluginJobDoor } from '../../src/providers/plugin-job-door.js'

let dir = ''
let now = 0
let timers: Array<{ at: number; fn: () => void; id: number }> = []
let nextTimer = 1
let lines: Array<Record<string, any>> = []
let exits: number[] = []
let fatal: ((err: unknown, kind: string) => void) | null = null

function advance(ms: number): void {
  const end = now + ms
  for (;;) {
    timers.sort((a, b) => a.at - b.at)
    const next = timers[0]
    if (!next || next.at > end) break
    timers.shift()
    now = next.at
    next.fn()
  }
  now = end
}

const SID = 'plugin-job:' + 'a'.repeat(64)

function info(over: Record<string, unknown> = {}): string {
  return JSON.stringify({ plugin: 'acme-jobs', version: '1.0.0', job: 'worker', kind: 'long-running', host: '__local__', config: { q: 1 }, stateDir: path.join(dir, 'run'), sid: SID, secretsFile: path.join(dir, 'secrets.json'), ...over })
}

function deps(mod: Record<string, unknown>, over: Partial<PluginJobHarnessDeps> = {}): PluginJobHarnessDeps {
  return {
    fs, path, net,
    env: { WALNUT_PLUGIN_JOB: info(), WALNUT_AGENT_SOCKET: path.join(dir, 'gw.sock') },
    importModule: async () => mod,
    now: () => now,
    setTimer: (fn, ms) => { const id = nextTimer++; timers.push({ at: now + ms, fn, id }); return id },
    clearTimer: (t) => { timers = timers.filter((x) => x.id !== t) },
    onSignal: () => {},
    write: (text) => { lines.push(JSON.parse(text)) },
    exit: (code) => { exits.push(code) },
    onFatal: (fn) => { fatal = fn },
    home: dir,
    ...over,
  }
}

/** The daemon's gateway: records each request line and answers with `answer(request)`. */
function gateway(answer: (req: Record<string, any>) => Record<string, unknown>): Promise<{ server: net.Server; seen: Array<Record<string, any>> }> {
  const seen: Array<Record<string, any>> = []
  const server = net.createServer((sock) => {
    let buf = ''
    sock.on('data', (d) => {
      buf += d.toString()
      const nl = buf.indexOf('\n')
      if (nl === -1) return
      const req = JSON.parse(buf.slice(0, nl))
      seen.push(req)
      sock.end(JSON.stringify(answer(req)) + '\n')
    })
  })
  return new Promise((resolve) => server.listen(path.join(dir, 'gw.sock'), () => resolve({ server, seen })))
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pjh-'))
  fs.mkdirSync(path.join(dir, 'run'))
  now = 5_000_000
  timers = []
  nextTimer = 1
  lines = []
  exits = []
  fatal = null
})

afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }) })

describe('walnut.ops', () => {
  it('calls an op under the run\'s own caller id, and an error answer throws with its code', async () => {
    const gw = await gateway((req) => req.args.name === 'task_list'
      ? { ok: true, result: { tasks: [], asked: req.args.args } }
      : { ok: false, error: { code: 'not_found', message: 'no such op' } })
    let got: unknown
    let err: (Error & { code?: string }) | null = null
    const h = createPluginJobHarness(deps({
      jobs: {
        worker: async (walnut: any) => {
          got = await walnut.ops.call('task_list', { limit: 1 })
          try { await walnut.ops.call('nope', {}) } catch (e) { err = e as Error & { code?: string } }
        },
      },
    }))
    expect(await h.run(['/b.mjs', 'worker'])).toBe(0)
    gw.server.close()
    expect(got).toEqual({ tasks: [], asked: { limit: 1 } })
    expect(err!.code).toBe('not_found')
    expect(gw.seen.map((r) => r.sid)).toEqual([SID, SID])
    expect(gw.seen[0]).toMatchObject({ v: 1, op: 'tools.call', args: { name: 'task_list', args: { limit: 1 } } })
  })

  it('a refusal has the code Walnut gave it, never the catch-all while it knows more', async () => {
    const said: Record<string, Record<string, unknown>> = {
      task_create: { code: 'internal', message: 'Walnut API error (idempotency_conflict): another payload', api: { status: 409, code: 'idempotency_conflict' } },
      task_send: { code: 'internal', message: 'Walnut API error (503): busy', api: { status: 503, code: 'host_busy' } },
      task_start: { code: 'internal', message: 'Task t-1 was created, but it did not start', detail: { id: 't-1', execution: { state: 'not_started', code: 'needs_leader' }, next: 'call task_start' } },
      task_get: { code: 'internal', message: 'it broke' },
      task_list: { code: 'throttled', message: 'slow down' },
    }
    const gw = await gateway((req) => ({ ok: false, error: said[req.args.name] }))
    const codes: Record<string, unknown> = {}
    const h = createPluginJobHarness(deps({
      jobs: { worker: async (walnut: any) => { for (const op of Object.keys(said)) { try { await walnut.ops.call(op, {}) } catch (e) { codes[op] = (e as { code?: string }).code } } } },
    }, { failureCode: jobFailureCode }))
    expect(await h.run(['/b.mjs', 'worker'])).toBe(0)
    gw.server.close()
    expect(codes).toEqual({ task_create: 'idempotency_conflict', task_send: 'host_busy', task_start: 'needs_leader', task_get: 'internal', task_list: 'throttled' })
  })

  it('with a host call entry: its answer first, the socket (same line) when it did not take it, and a lost answer is never sent again', async () => {
    const gw = await gateway(() => ({ ok: true, result: { via: 'socket' } }))
    const posted: Array<Record<string, any>> = []
    const outcomes = [
      { kind: 'answer', resp: { ok: true, result: { via: 'entry' } } },
      { kind: 'not_taken', why: 'no entry listening' },
      { kind: 'lost', timeout: true, message: 'no answer' },
    ] as const
    const results: unknown[] = []
    let lost: (Error & { code?: string; callId?: string }) | null = null
    const h = createPluginJobHarness(deps({
      jobs: {
        worker: async (walnut: any) => {
          results.push(await walnut.ops.call('task_list', {}))
          results.push(await walnut.ops.call('task_list', {}))
          try { await walnut.ops.call('task_create', { title: 'x' }) } catch (e) { lost = e as Error & { code?: string } }
        },
      },
    }, { hostCall: { post: async (req) => { posted.push(req as Record<string, any>); return outcomes[posted.length - 1]! } } }))
    expect(await h.run(['/b.mjs', 'worker'])).toBe(0)
    gw.server.close()
    expect(results).toEqual([{ via: 'entry' }, { via: 'socket' }])
    // The socket got only the one the entry did not take, with the very call id the entry was sent.
    expect(gw.seen).toHaveLength(1)
    expect(gw.seen[0]!.args.callId).toBe(posted[1]!.args.callId)
    expect(posted.map((r) => r.sid)).toEqual([SID, SID, SID])
    expect(lost!.code).toBe('hub_timeout')
    expect(lost!.callId).toBe(posted[2]!.args.callId)
    expect(lost!.message).toContain('op_result')
  })
})

describe('walnut.http', () => {
  const realDoor = createPluginJobDoor({
    fs, net,
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (t) => clearTimeout(t as ReturnType<typeof setTimeout>),
  })
  const get = (sock: string, p: string) => realDoor.forward(sock, { method: 'GET', path: p, headers: {}, size: 0, data: '' })

  it('a serving job answers its routes on the socket the daemon named, 0600, until the run ends', async () => {
    const sock = path.join(dir, 'run', 'serve.sock')
    let release: () => void = () => {}
    const h = createPluginJobHarness(deps({
      jobs: {
        worker: async (walnut: any) => {
          expect(walnut.http.streams).toBe(false)
          walnut.http.route('GET', '/status', (r: { path: string }) => ({ json: { host: walnut.host, path: r.path } }))
          await new Promise<void>((r) => { release = r })
        },
      },
    }, { env: { WALNUT_PLUGIN_JOB: info({ serveSocket: sock }) }, door: realDoor }))
    const run = h.run(['/b.mjs', 'worker'])
    for (let i = 0; i < 200 && !lines.some((l) => l.msg === 'serving routes'); i++) await new Promise((r) => setTimeout(r, 10))
    expect(fs.statSync(sock).mode & 0o777).toBe(0o600)
    const a = await get(sock, '/status?x=1')
    expect(a.status).toBe(200)
    expect(JSON.parse(Buffer.from(a.data, 'base64').toString())).toEqual({ host: '__local__', path: '/api/plugins/acme-jobs/status?x=1' })
    release()
    expect(await run).toBe(0)
    // Its run is over: nothing listens there any more.
    await expect(get(sock, '/status')).rejects.toMatchObject({ code: 'not_ready' })
  })

  it('a job whose spec does not serve throws a clear error on http.route, and so does one on a daemon without the door', async () => {
    const tried: string[] = []
    const job = { jobs: { worker: async (walnut: any) => { try { walnut.http.route("GET", "/x", () => ({})) } catch (e) { tried.push((e as Error).message) } } } }
    expect(await createPluginJobHarness(deps(job, { door: realDoor })).run(['/b.mjs', 'worker'])).toBe(0)
    expect(await createPluginJobHarness(deps(job, { env: { WALNUT_PLUGIN_JOB: info({ serveSocket: path.join(dir, 'run', 's.sock') }) } })).run(['/b.mjs', 'worker'])).toBe(0)
    expect(tried).toEqual([
      'the job "worker" does not serve routes: give it "serves": true in manifest.json (a long-running job, at most one per plugin)',
      'the Walnut server on this machine cannot serve a job\'s routes yet; it updates on its next connect',
    ])
    expect(fs.existsSync(path.join(dir, 'run', 's.sock'))).toBe(false)
  })

  it('a socket path that is not absolute is not taken from the description', async () => {
    const tried: string[] = []
    const job = { jobs: { worker: async (walnut: any) => { try { walnut.http.route("GET", "/x", () => ({})) } catch (e) { tried.push((e as Error).message) } } } }
    expect(await createPluginJobHarness(deps(job, { env: { WALNUT_PLUGIN_JOB: info({ serveSocket: 'relative.sock' }) }, door: realDoor })).run(['/b.mjs', 'worker'])).toBe(0)
    expect(tried[0]).toMatch(/does not serve routes/)
  })
})

describe('the run', () => {
  it('an uncaught error anywhere in the job ends the run as a failure, in its log', async () => {
    let release: () => void = () => {}
    const h = createPluginJobHarness(deps({ jobs: { worker: () => new Promise<void>((r) => { release = r }) } }))
    const run = h.run(['/b.mjs', 'worker'])
    await new Promise((r) => setImmediate(r))
    expect(fatal).not.toBeNull()
    fatal!(new Error('boom in a timer'), 'uncaughtException')
    expect(exits).toEqual([1])
    const line = lines.find((l) => l.msg === 'run failed (uncaughtException)')
    expect(line?.level).toBe('error')
    expect(String(line?.data?.error)).toContain('boom in a timer')
    release()
    await run
  })

  it('writes secrets under the lock the server takes on the same file', async () => {
    const file = path.join(dir, 'secrets.json')
    fs.writeFileSync(file, JSON.stringify({ old: 'x', keep: 'y' }))
    const locked: string[] = []
    let insideLock = false
    let wroteInside = 0
    const watchedFs = {
      ...fs,
      writeFileSync: ((...a: Parameters<typeof fs.writeFileSync>) => {
        if (String(a[0]).startsWith(file) && insideLock) wroteInside += 1
        return fs.writeFileSync(...a)
      }) as typeof fs.writeFileSync,
    } as typeof fs
    const h = createPluginJobHarness(deps(
      { jobs: { worker: async (walnut: any) => { await walnut.secrets.set('token', 'abc'); await walnut.secrets.delete('old') } } },
      {
        fs: watchedFs,
        lock: async <T,>(f: string, fn: () => Promise<T>): Promise<T> => {
          locked.push(f)
          insideLock = true
          try { return await fn() } finally { insideLock = false }
        },
      },
    ))
    expect(await h.run(['/b.mjs', 'worker'])).toBe(0)
    expect(locked).toEqual([file, file])
    expect(wroteInside).toBe(2)
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual({ keep: 'y', token: 'abc' })
  })

  it('a run no daemon looks after for 6 h, at two checks in a row, stops itself', async () => {
    const supervised = path.join(dir, 'run', 'supervised')
    fs.writeFileSync(supervised, String(now))
    let aborted = false
    const h = createPluginJobHarness(deps({
      jobs: { worker: async (_w: unknown, signal: AbortSignal) => { await new Promise((r) => signal.addEventListener('abort', r)); aborted = true } },
    }))
    const run = h.run(['/b.mjs', 'worker'])
    await new Promise((r) => setImmediate(r))
    // Fresh beats: nothing happens, however long.
    for (let i = 0; i < 20; i++) { fs.writeFileSync(supervised, String(now)); advance(30 * 60_000) }
    expect(aborted).toBe(false)
    // The daemon is gone: 6 h pass with no beat. One stale check is not enough...
    const last = now
    fs.writeFileSync(supervised, String(last))
    advance(6 * 60 * 60_000 + 30 * 60_000)
    await new Promise((r) => setImmediate(r))
    expect(lines.some((l) => String(l.msg).startsWith('stopping'))).toBe(false)
    // ...a beat in between starts the count again...
    fs.writeFileSync(supervised, String(now))
    advance(30 * 60_000)
    advance(6 * 60 * 60_000)
    await new Promise((r) => setImmediate(r))
    expect(aborted).toBe(false)
    // ...and two in a row stop it the way SIGTERM does.
    advance(30 * 60_000)
    await run
    expect(aborted).toBe(true)
    expect(lines.find((l) => String(l.msg).startsWith('stopping'))?.msg).toBe('stopping (no Walnut server has looked after it for 6 hours)')
    expect(exits).toEqual([])
  })

  it('refuses to run when the daemon did not describe the job', async () => {
    const h = createPluginJobHarness(deps({ jobs: { worker: async () => {} } }, { env: {} }))
    expect(await h.run(['/b.mjs', 'worker'])).toBe(2)
  })
})
