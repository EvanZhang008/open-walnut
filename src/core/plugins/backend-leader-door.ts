/**
 * The leader's door for the plugin backends it placed on another machine (the experiment
 * plugin_backend_on_host): what a stream that host's replica opened with the plugin-backend purpose
 * reaches (lib/plugin-backend-names.ts). The leader's DaemonConnection hands such a stream here with
 * who it came from, read off that very connection (its host key, and the machine id its daemon said
 * in its hello), never to its tunnel port. Nothing a request says about where it comes from counts.
 *
 * The one rule every route keeps: a call for plugin P is taken only from the host P runs on now, by
 * the leader's runner (backend-elsewhere.ts pluginBackendHeldOn: placed there, reported live, so held
 * here). Any other caller, a plugin held on no host, or the experiment off gets 403 and nothing runs.
 * An `ofHost` route is about no plugin and is answered to any linked host (registerBackendLeaderRoute).
 * One exception: a route that only settles what that host began (`settles`: a send's report, a
 * send's or a write's status) is also taken from the host the leader's record says P ran on
 * (backend-record.ts), after P moved back or the experiment was turned off (backend-runner.ts keeps
 * those routes while the record names a plugin), so an op it began there never stays open here. And a
 * route that only answers the calling host about itself (`asks`: the placement ask) is taken from any host link.
 * The routes themselves (the plugin's Walnut writes, its outward sends against the write permission)
 * register here (registerBackendLeaderRoute); one HTTP exchange per stream, JSON both ways.
 */
import http, { type IncomingMessage, type ServerResponse } from 'node:http'
import type { Duplex } from 'node:stream'
import { BACKEND_LEADER_PREFIX } from '../../lib/plugin-backend-names.js'
import { validatePluginId } from './ids.js'
import { pluginBackendHeldOn } from './backend-elsewhere.js'
import { backendRecordOf } from './backend-record.js'

/** Who opened the stream: this leader's key of that host, and its daemon's machine id. */
export interface BackendCaller { hostKey: string; machineId: string | null }

export interface BackendLeaderAnswer { status: number; json: unknown }

/** One route: the caller is the host the plugin runs on (checked before it is called). */
export type BackendLeaderRoute = (call: { from: BackendCaller; pluginId: string; body: Record<string, unknown> }) => Promise<BackendLeaderAnswer>

/** The largest request a route takes: a plugin's write (a task, a note) is far below it. */
export const BACKEND_LEADER_MAX_BODY = 1024 * 1024

interface RouteEntry { route: BackendLeaderRoute; settles: boolean; asks: boolean; ofHost: boolean }

const routes = new Map<string, RouteEntry>()

/**
 * Serve `name` at BACKEND_LEADER_PREFIX + name (POST). Returns its removal. `settles`: it only ends
 * or reads an op the caller began (it sends and writes nothing), so the host P ran on may still call it.
 * `asks`: it only tells the calling host something about itself (where P is placed for it now) and acts on
 * nothing, so any host link may call it (a machine whose lease stopped P runs nothing of P to be held on).
 * `ofHost`: it is about the calling host's own sessions and no plugin (`pluginId` is ''), so the route itself
 * checks what it answers against `from`.
 */
export function registerBackendLeaderRoute(name: string, route: BackendLeaderRoute, opts: { settles?: boolean; asks?: boolean; ofHost?: boolean } = {}): () => void {
  if (!/^[a-z][a-z0-9/-]*$/.test(name)) throw new Error(`bad plugin backend route name: ${name}`)
  const entry = { route, settles: opts.settles === true, asks: opts.asks === true, ofHost: opts.ofHost === true }
  routes.set(name, entry)
  return () => { if (routes.get(name) === entry) routes.delete(name) }
}

let server: http.Server | null = null
const fromOf = new WeakMap<object, BackendCaller>()

/** A stream from the host link `from` (DaemonConnection, purpose plugin-backend): one HTTP exchange on it. */
export function acceptBackendLeaderStream(from: BackendCaller, stream: Duplex): void {
  if (!server) {
    server = http.createServer((req, res) => { void handle(req, res) })
    server.on('clientError', (_err, socket) => { try { socket.end('HTTP/1.1 400 Bad Request\r\n\r\n') } catch { /* gone */ } })
  }
  stream.on('error', () => { /* the host went */ })
  fromOf.set(stream, { hostKey: from.hostKey, machineId: from.machineId })
  server.emit('connection', stream)
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body)
  res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(text), connection: 'close' })
  res.end(text)
}

async function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const parts: Buffer[] = []
  let n = 0
  for await (const c of req) {
    n += (c as Buffer).length
    if (n > BACKEND_LEADER_MAX_BODY) throw Object.assign(new Error('the request is too large'), { status: 413 })
    parts.push(c as Buffer)
  }
  const v: unknown = n ? JSON.parse(Buffer.concat(parts).toString('utf8')) : {}
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw Object.assign(new Error('the request is not a JSON object'), { status: 400 })
  return v as Record<string, unknown>
}

/** Why `from` may not call for `pluginId` now, or null. */
export function backendCallerRefusal(from: BackendCaller, pluginId: string): string | null {
  const host = pluginBackendHeldOn(pluginId)
  if (!host) return `${pluginId} does not run on another machine for this Walnut now`
  if (host !== from.hostKey) return `${pluginId} runs on ${host}, not on ${from.hostKey}`
  return null
}

/** Exported for the tests: the door's answer to one request, by its caller. */
export async function answerBackendLeader(from: BackendCaller | undefined, method: string, url: string, read: () => Promise<Record<string, unknown>>): Promise<BackendLeaderAnswer> {
  if (!from) return { status: 403, json: { error: 'this stream did not come over a host link' } }
  const pathname = url.split('?')[0] ?? ''
  const route = pathname.startsWith(BACKEND_LEADER_PREFIX) ? routes.get(pathname.slice(BACKEND_LEADER_PREFIX.length)) : undefined
  if (!route) return { status: 404, json: { error: `no such plugin backend route: ${pathname}` } }
  if (method !== 'POST') return { status: 405, json: { error: 'POST only' } }
  let body: Record<string, unknown>
  try { body = await read() } catch (err) {
    return { status: (err as { status?: number }).status ?? 400, json: { error: err instanceof Error ? err.message : String(err) } }
  }
  if (route.ofHost) return run(route, { from, pluginId: '', body })
  let pluginId: string
  try { pluginId = validatePluginId(typeof body.pluginId === 'string' ? body.pluginId : '') } catch (err) {
    return { status: 400, json: { error: err instanceof Error ? err.message : String(err) } }
  }
  const refused = backendCallerRefusal(from, pluginId)
  if (refused && !route.asks && !(route.settles && backendRecordOf(pluginId)?.host === from.hostKey)) return { status: 403, json: { error: refused, code: 'not_placed_here' } }
  return run(route, { from, pluginId, body })
}

async function run(route: RouteEntry, call: Parameters<BackendLeaderRoute>[0]): Promise<BackendLeaderAnswer> {
  try {
    return await route.route(call)
  } catch (err) {
    return { status: 500, json: { error: err instanceof Error ? err.message : String(err) } }
  }
}

async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const a = await answerBackendLeader(fromOf.get(req.socket), req.method ?? '', req.url ?? '', () => readBody(req))
  sendJson(res, a.status, a.json)
}
