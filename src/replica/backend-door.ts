/**
 * What a host replica that runs plugin backends for its leader (capability plugin-backends) answers
 * on its leader door (leader-door.ts) for the plugins it runs: the leader's forwards
 * (core/plugins/backend-forward.ts), over the stream the leader opened to this server.
 *
 *   /api/plugins/<id>/*          the plugin's own routes, through the same dispatcher the leader's
 *                                app uses (web/plugin-route-dispatcher.ts), in this process
 *   POST BACKEND_OPS_PATH        {pluginId}: its ops, each with its input as JSON Schema
 *   POST BACKEND_OP_PATH         {pluginId, opName, args, caller?, origin?, callId?}: one call of one of them
 *
 * The door is the credential: only the leader's streams reach it (the public app answers 404 for
 * `/host-api/*`, and `/api/plugins/*` there is the leader's route). Never through this server's
 * public port, which hands `/api/plugins/*` to the leader and so would send the request back.
 * Every request runs for the leader's caller under exactly the origin the leader forwarded (its
 * `x-walnut-origin` header for a route, `origin` in the body for an op): a session on another host
 * stays that host (so a nested `remote: 'deny'` op is refused here as the leader refuses it), the
 * person at the leader stays local, as when the leader runs the plugin itself. Never raised: no
 * origin (an older leader) runs as remote-http, as before; a value that is no origin runs as the
 * lowest class. An op the plugin calls from inside such a request (walnut.ops.call) acts for
 * someone off this machine, never with this machine's local powers (core/plugins/forwarded-call.ts).
 * A plugin this server does not run answers 404 `plugin_not_here`; an op is called only when the
 * plugin owns it. A write runs as the one action the leader named it by (an op call's `callId`, a
 * client write's `x-walnut-op-id`): the sends it makes are named by that id (outward-send.ts
 * withActionId), so a copy the leader forwards again is the same send, counted once.
 */
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { RequestListener } from 'node:http'
import type { IntegrationRegistry } from '../core/integration-registry.js'
import { BACKEND_OP_PATH, BACKEND_OPS_PATH } from '../lib/plugin-backend-names.js'
import { LOCAL_ORIGIN, ORIGIN_HEADER, REMOTE_HTTP_ORIGIN, UNKNOWN_ORIGIN } from '../lib/caller-origin.js'
import { asForwardedCall } from '../core/plugins/forwarded-call.js'
import { withActionId } from '../core/plugins/outward-send.js'
import { isCallId } from '../lib/op-call-id.js'

/** The largest JSON body an op call takes (plugin-control-relay.ts MAX_PLUGIN_OP_ARGS_BYTES and some). */
const MAX_OP_BODY = 512 * 1024

export interface BackendDoorDeps {
  registry: IntegrationRegistry
  /** Whether this server runs `pluginId` for its leader now (replica/plugin-backends.ts, live). */
  runs(pluginId: string): boolean
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body)
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', 'content-length': Buffer.byteLength(text) })
  res.end(text)
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const parts: Buffer[] = []
  let n = 0
  for await (const c of req) {
    n += (c as Buffer).length
    if (n > MAX_OP_BODY) throw Object.assign(new Error('the request is too large'), { status: 413 })
    parts.push(c as Buffer)
  }
  const v: unknown = n ? JSON.parse(Buffer.concat(parts).toString('utf8')) : {}
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw Object.assign(new Error('the request is not a JSON object'), { status: 400 })
  return v as Record<string, unknown>
}

/** A session on another host as caller-origin.ts hostOrigin writes it: printable, no comma, bounded. */
const HOST_ORIGIN = /^host:[\x21-\x2b\x2d-\x7e]{1,200}$/

/**
 * The origin the leader forwarded, exactly as it said it, never raised: none (an older leader) is
 * remote-http, as before; anything that is no origin (sent twice, a made-up class) is the lowest.
 */
export function forwardedOrigin(value: unknown): string {
  if (value === undefined) return REMOTE_HTTP_ORIGIN
  if (typeof value !== 'string') return UNKNOWN_ORIGIN
  const v = value.trim()
  if (v === LOCAL_ORIGIN || v === REMOTE_HTTP_ORIGIN || HOST_ORIGIN.test(v)) return v
  return UNKNOWN_ORIGIN
}

const routeOrigin = (req: { headers: IncomingMessage['headers'] }): string => forwardedOrigin(req.headers[ORIGIN_HEADER])

const PLUGIN_ROUTE = /^\/api\/plugins\/([^/?#]+)(?:[/?#]|$)/

/** A client write's op id as the web client sends it (web/middleware/op-id.ts OP_ID_RE). */
const OP_ID = /^[A-Za-z0-9_-]{1,80}$/
const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

/** The action a forwarded route write is: its client op id, or none (a read, an older client). */
function routeActionId(req: IncomingMessage): string | undefined {
  const opId = req.headers['x-walnut-op-id']
  return WRITE_METHODS.has(req.method ?? '') && typeof opId === 'string' && OP_ID.test(opId) ? `op:${opId}` : undefined
}

/** True when the path is one this door answers for the plugin backends (the leader door asks first). */
export function isBackendDoorPath(pathname: string): boolean {
  return PLUGIN_ROUTE.test(pathname) || pathname === BACKEND_OPS_PATH || pathname === BACKEND_OP_PATH
}

export function createBackendDoor(deps: BackendDoorDeps): (req: IncomingMessage, res: ServerResponse, pathname: string) => Promise<void> {
  let routes: Promise<RequestListener> | null = null
  async function routeApp(): Promise<RequestListener> {
    const [{ default: express }, { createPluginBodyParser, createPluginRouteDispatcher }] = await Promise.all([
      import('express'), import('../web/plugin-route-dispatcher.js'),
    ])
    const app = express()
    app.use('/api/plugins/:pluginId', createPluginBodyParser(deps.registry, false))
    app.use(express.json({ limit: '15mb' }))
    // Set again once the body is read: a stream's events may run outside the scope the request began in.
    app.use((req, _res, next) => asForwardedCall(() => withActionId(routeActionId(req), () => next())))
    app.use('/api/plugins', createPluginRouteDispatcher(deps.registry, { originOf: (req) => ({ origin: routeOrigin(req), loopback: false }) }))
    app.use((_req, res) => { sendJson(res as unknown as ServerResponse, 404, { error: 'no such route of this plugin' }) })
    return app as unknown as RequestListener
  }

  return (req, res, pathname) => asForwardedCall(() => answer(req, res, pathname))

  async function answer(req: IncomingMessage, res: ServerResponse, pathname: string): Promise<void> {
    const route = PLUGIN_ROUTE.exec(pathname)
    if (route) {
      let pluginId = ''
      try { pluginId = decodeURIComponent(route[1] ?? '') } catch { /* not a plugin id */ }
      if (!deps.runs(pluginId)) { req.resume(); sendJson(res, 404, { error: `this machine does not run ${pluginId || 'that plugin'} now`, code: 'plugin_not_here' }); return }
      // The leader's own forward header is the caller's origin; set again as read, before any route reads it.
      req.headers[ORIGIN_HEADER] = routeOrigin(req)
      ;(await (routes ??= routeApp()))(req, res)
      return
    }
    if (req.method !== 'POST') { req.resume(); sendJson(res, 405, { error: 'POST only' }); return }
    let body: Record<string, unknown>
    try { body = await readJson(req) } catch (err) {
      sendJson(res, (err as { status?: number }).status ?? 400, { error: err instanceof Error ? err.message : String(err) }); return
    }
    const pluginId = typeof body.pluginId === 'string' ? body.pluginId : ''
    if (!deps.runs(pluginId)) { sendJson(res, 404, { error: `this machine does not run ${pluginId || 'that plugin'} now`, code: 'plugin_not_here' }); return }
    const { getOpOwner, listOpEntries, opInputJsonSchema } = await import('../ops/registry.js')
    if (pathname === BACKEND_OPS_PATH) {
      const ops = listOpEntries().filter((e) => e.owner === pluginId).map(({ op }) => ({
        name: op.name, title: op.title, description: op.description, inputSchema: opInputJsonSchema(op),
        readonly: op.tags.readonly, remote: op.tags.remote,
        ...(op.tags.destructive !== undefined ? { destructive: op.tags.destructive } : {}),
        ...(op.timeoutMs !== undefined ? { timeoutMs: op.timeoutMs } : {}),
      }))
      sendJson(res, 200, { ops })
      return
    }
    const opName = typeof body.opName === 'string' ? body.opName : ''
    if (getOpOwner(opName) !== pluginId) { sendJson(res, 404, { ok: false, message: `${pluginId} has no op ${opName || '(none named)'} on this machine` }); return }
    const args = body.args && typeof body.args === 'object' && !Array.isArray(body.args) ? body.args as Record<string, unknown> : {}
    const { callPluginOp, parsePluginOpCaller } = await import('../core/plugins/server-api.js')
    const callId = isCallId(body.callId) ? `call:${body.callId}` : undefined
    const r = await withActionId(callId, () => callPluginOp(pluginId, opName, args, forwardedOrigin(body.origin), parsePluginOpCaller(body.caller)))
    sendJson(res, 200, r)
  }
}
