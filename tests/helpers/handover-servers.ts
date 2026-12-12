/**
 * Real Walnut servers for the handover e2e test (tests/e2e/restart-handover-e2e.test.ts): processes of
 * scripts/leader-switch/rehearsal-server.ts (ephemeral semantics, a synthetic home, its stops as
 * `walnut web`'s), and the probes that watch one port while two servers hand it over.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import path from 'node:path'
import { WebSocket } from 'ws'
import type { Machine } from '../../scripts/leader-switch/world.js'

export interface Srv {
  child: ChildProcess
  pid: number
  log: string
  text(): string
  exit: Promise<{ code: number | null; signal: string | null }>
  alive(): boolean
}

export async function freePort(): Promise<number> {
  const s = net.createServer()
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', () => r()))
  const port = (s.address() as net.AddressInfo).port
  await new Promise<void>((r) => s.close(() => r()))
  return port
}

export function startSrv(m: Machine, label: string, env: Record<string, string> = {}): Srv {
  const log = path.join(m.dir, `${label}.log`)
  const fd = fs.openSync(log, 'a', 0o600)
  const child = spawn(m.start![0]!, m.start!.slice(1), {
    env: { ...process.env, ...m.env, OPEN_WALNUT_HOME: m.home, ...env },
    stdio: ['ignore', fd, fd],
  })
  fs.closeSync(fd)
  let done = false
  const exit = new Promise<{ code: number | null; signal: string | null }>((resolve) => {
    child.on('exit', (code, signal) => { done = true; resolve({ code, signal }) })
  })
  return {
    child, pid: child.pid!, log, exit,
    text: () => { try { return fs.readFileSync(log, 'utf8') } catch { return '' } },
    alive: () => !done,
  }
}

/** Resolves true once `test` holds, false when `ms` ran out first. */
export async function waitUntil(test: () => boolean, ms: number): Promise<boolean> {
  const end = Date.now() + ms
  while (!test()) {
    if (Date.now() > end) return false
    await new Promise((r) => setTimeout(r, 20))
  }
  return true
}

/** Resolves once the server printed its ready line; false when it exited first or the time ran out. */
export async function ready(s: Srv, timeoutMs = 120_000): Promise<boolean> {
  const until = Date.now() + timeoutMs
  while (Date.now() < until) {
    if (s.text().includes('REHEARSAL_SERVER_READY')) return true
    if (!s.alive()) return false
    await new Promise((r) => setTimeout(r, 100))
  }
  return false
}

export async function stopSrv(s: Srv): Promise<void> {
  if (!s.alive()) return
  try { process.kill(s.pid, 'SIGTERM') } catch { /* gone */ }
  const t = setTimeout(() => { try { process.kill(s.pid, 'SIGKILL') } catch { /* gone */ } }, 20_000)
  await s.exit
  clearTimeout(t)
}

export interface Answer { at: number; ms: number; status?: number; error?: string; handover?: boolean; retried?: { status?: number; error?: string }; reset?: boolean }

/** One request; `agent: false` opens a fresh connection. */
export function request(port: number, o: { method?: string; path: string; body?: unknown; agent?: http.Agent | false; opId?: string; headers?: Record<string, string> }): Promise<{ status: number; body: string; handover: boolean; reused: boolean; replayed: boolean }> {
  return new Promise((resolve, reject) => {
    const payload = o.body === undefined ? undefined : JSON.stringify(o.body)
    const req = http.request({
      host: '127.0.0.1', port, path: o.path, method: o.method ?? 'GET', agent: o.agent ?? false,
      headers: {
        ...(payload ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) } : {}),
        ...(o.agent ? {} : { connection: 'close' }),
        ...(o.opId ? { 'x-walnut-op-id': o.opId } : {}),
        ...o.headers,
      },
      timeout: 30_000,
    }, (res) => {
      let body = ''
      res.on('data', (d) => { body += d })
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body, handover: res.headers['x-walnut-handover'] === '1', reused: req.reusedSocket, replayed: res.headers['x-walnut-op-replayed'] === '1' }))
      res.on('error', reject)
    })
    req.on('timeout', () => req.destroy(new Error('timeout')))
    req.on('error', (err) => reject(Object.assign(err, { reused: req.reusedSocket })))
    if (payload) req.write(payload)
    req.end()
  })
}

/**
 * A request as the web client sends it (web/src/api/client.ts): a 503 a handover turned away is
 * asked once more at once. `keepAliveRetry`: a reused keep-alive socket the server closed as the
 * request went out is asked once more on a new one, as browsers do. A read, or a write with its op id,
 * whose fresh connection was reset is asked once more at once too, as the web client does (fetchOnce):
 * a connection still queued on the old server's listener when it closes is reset by the kernel (Linux,
 * and macOS on a wildcard bind, where the oldest listener takes every new connection until it closes).
 */
export async function clientRequest(port: number, o: Parameters<typeof request>[1], keepAliveRetry = false): Promise<Answer> {
  const t0 = Date.now()
  const out: Answer = { at: t0, ms: 0 }
  try {
    const r = await request(port, o)
    out.status = r.status
    out.handover = r.handover
    if (r.status === 503 && r.handover) {
      const again = await request(port, o).then((x) => ({ status: x.status }), (e: Error) => ({ error: (e as NodeJS.ErrnoException).code ?? e.message }))
      out.retried = again
    }
  } catch (err) {
    const e = err as NodeJS.ErrnoException & { reused?: boolean }
    if (keepAliveRetry && e.reused) {
      out.retried = await request(port, { ...o, agent: false }).then((x) => ({ status: x.status }), (e2: Error) => ({ error: (e2 as NodeJS.ErrnoException).code ?? e2.message }))
      out.error = `reused socket closed (${e.code ?? e.message})`
    } else if (((o.method ?? 'GET') === 'GET' || o.opId) && e.code === 'ECONNRESET') {
      out.reset = true
      out.retried = await request(port, { ...o, agent: false }).then((x) => ({ status: x.status }), (e2: Error) => ({ error: (e2 as NodeJS.ErrnoException).code ?? e2.message }))
      out.error = 'reset (ECONNRESET), asked again'
    } else out.error = e.code ?? e.message
  }
  out.ms = Date.now() - t0
  return out
}

/** Did this answer reach a server that answered it right, by the client's own rule? */
export function answered(a: Answer): boolean {
  const ok = (s?: number) => s !== undefined && s >= 200 && s < 300
  if (a.retried) return ok(a.retried.status)
  return ok(a.status)
}

/** A loop of `fn` every `everyMs` until stopped; its answers kept. */
export function loop(everyMs: number, fn: () => Promise<Answer>): { answers: Answer[]; stop(): Promise<void> } {
  const answers: Answer[] = []
  let on = true
  const done = (async () => {
    while (on) {
      answers.push(await fn())
      await new Promise((r) => setTimeout(r, everyMs))
    }
  })()
  return { answers, stop: async () => { on = false; await done } }
}

/** A page's socket, reconnecting as web/src/api/ws.ts does on 4003/1012: at once, then every 250 ms. */
export function pageSocket(port: number): { closes: Array<{ code: number; at: number; reopenedAt?: number }>; opens: number; stop(): void } {
  const closes: Array<{ code: number; at: number; reopenedAt?: number }> = []
  const state = { opens: 0, stopped: false }
  const connect = (delay: number) => setTimeout(() => {
    if (state.stopped) return
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`)
    let opened = false
    ws.on('open', () => {
      opened = true
      state.opens++
      const last = closes.at(-1)
      if (last && last.reopenedAt === undefined) last.reopenedAt = Date.now()
    })
    ws.on('error', () => {})
    ws.on('close', (code) => {
      if (state.stopped) return
      if (opened) closes.push({ code, at: Date.now() })
      connect(opened && (code === 4003 || code === 1012) ? 0 : 250)
    })
    stopper = () => ws.terminate()
  }, delay)
  let stopper: () => void = () => {}
  connect(0)
  return { closes, get opens() { return state.opens }, stop: () => { state.stopped = true; stopper() } }
}

/** Every file under `root` (path relative to it, size and mtime), for the pre-takeover write check. */
export function snapshotTree(root: string, skip: (rel: string) => boolean = () => false): Map<string, string> {
  const out = new Map<string, string>()
  const walk = (dir: string) => {
    let entries: fs.Dirent[] = []
    try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { return }
    for (const e of entries) {
      const full = path.join(dir, e.name)
      const rel = path.relative(root, full)
      if (skip(rel)) continue
      if (e.isDirectory()) walk(full)
      else {
        try { const st = fs.lstatSync(full); out.set(rel, `${st.size}:${st.mtimeMs}`) } catch { /* gone meanwhile */ }
      }
    }
  }
  walk(root)
  return out
}

export function treeChanges(before: Map<string, string>, after: Map<string, string>): string[] {
  const out: string[] = []
  for (const [k, v] of after) if (before.get(k) !== v) out.push(before.has(k) ? `changed ${k}` : `added ${k}`)
  for (const k of before.keys()) if (!after.has(k)) out.push(`removed ${k}`)
  return out.sort()
}
