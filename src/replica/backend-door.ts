/**
 * What a host replica that runs plugin backends for its leader (capability plugin-backends) answers
 * on its leader door (leader-door.ts) for the plugins it runs: the leader's forwards
 * (core/plugins/backend-forward.ts), over the stream the leader opened to this server.
 *
 *   /api/plugins/<id>/*          the plugin's own routes, through the same dispatcher the leader's
 *                                app uses (web/plugin-route-dispatcher.ts), in this process
 *   POST BACKEND_OPS_PATH        {pluginId}: its ops, each with its input as JSON Schema
 *   POST BACKEND_OP_PATH         {pluginId, opName, args, caller?, origin?}: one call of one of them
 *
 * The door is the credential: only the leader's streams reach it (the public app answers 404 for
 * `/host-api/*`, and `/api/plugins/*` there is the leader's route). Never through this server's
 * public port, which hands `/api/plugins/*` to the leader and so would send the request back.
 * Every request runs for a caller off this machine: its origin is lowered to remote-http at most, as
 * the companion's relay does on the Mac (plugin-control-relay.ts). A plugin this server does not run
 * answers 404 `plugin_not_here`; an op is called only when the plugin owns it.
 */
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { RequestListener } from 'node:http'
import type { IntegrationRegistry } from '../core/integration-registry.js'
import { BACKEND_OP_PATH, BACKEND_OPS_PATH } from '../lib/plugin-backend-names.js'
import { lowerOrigin, ORIGIN_HEADER, REMOTE_HTTP_ORIGIN } from '../lib/caller-origin.js'
import { claimedOrigin } from '../web/middleware/request-origin.js'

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

/** The caller the leader forwarded, lowered: never this machine, never above remote-http. */
function forwardedOrigin(req: { headers: IncomingMessage['headers'] }): string {
  return lowerOrigin(REMOTE_HTTP_ORIGIN, claimedOrigin(req))
}

const PLUGIN_ROUTE = /^\/api\/plugins\/([^/?#]+)(?:[/?#]|$)/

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
    app.use('/api/plugins', createPluginRouteDispatcher(deps.registry, { originOf: (req) => ({ origin: forwardedOrigin(req), loopback: false }) }))
    app.use((_req, res) => { sendJson(res as unknown as ServerResponse, 404, { error: 'no such route of this plugin' }) })
    return app as unknown as RequestListener
  }

  return async (req, res, pathname) => {
    const route = PLUGIN_ROUTE.exec(pathname)
    if (route) {
      let pluginId = ''
      try { pluginId = decodeURIComponent(route[1] ?? '') } catch { /* not a plugin id */ }
      if (!deps.runs(pluginId)) { req.resume(); sendJson(res, 404, { error: `this machine does not run ${pluginId || 'that plugin'} now`, code: 'plugin_not_here' }); return }
      // The leader's own forward header is the caller's origin; set again lowered, before any route reads it.
      req.headers[ORIGIN_HEADER] = forwardedOrigin(req)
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
    const origin = lowerOrigin(REMOTE_HTTP_ORIGIN, typeof body.origin === 'string' ? body.origin : undefined)
    const r = await callPluginOp(pluginId, opName, args, origin, parsePluginOpCaller(body.caller))
    sendJson(res, 200, r)
  }
}
