/**
 * The leader's forwards to a plugin backend that runs on the machine that led before (the
 * experiment plugin_backend_on_host): while that host's replica reports the plugin live, the leader
 * holds it (backend-runner.ts), and what a person or an agent asks of it here goes there:
 *
 *   browser ─► /api/plugins/<id>/* ─► dispatcher ─► backendRouteForward ─┐
 *   agent   ─► <plugin op> (a proxy op, backend-op-forward.ts) ──────────┤
 *                                h.openStream('follower', 'plugin-backend') ─► the replica's leader door
 *
 * Over the host-server link's own stream to that host's replica (never the door), one stream per
 * request, opened anew each time, so a host that updated or reconnected is reached on its new link.
 * Every forward has a deadline (requestOver's idle bound, and a whole-call backstop). The host not
 * connected, a stream refused, a cut or no answer in time is answered at once in words that name the
 * machine, as every route answers a host link failure (core/hosts/link-answer.ts): 503
 * `host_reconnecting` for a read and for a request that never went out, 504 `host_no_answer` for a
 * write that went out (it may have run there: never resent).
 */
import type { Duplex } from 'node:stream'
import { requestOver } from '../host-server/request-over.js'
import { withDeadline } from '../../lib/with-deadline.js'
import { linkFailureKind, type LinkFailureKind } from '../../providers/link-failure.js'
import { linkFailureAnswerOf } from '../hosts/link-answer.js'
import { JobRouteError } from '../plugin-jobs/serve.js'
import {
  isRelayablePluginPath, MAX_PLUGIN_HTTP_BODY_BYTES, PLUGIN_HTTP_METHODS, PluginHttpRuleError, relayedPluginHeaders,
} from './plugin-http-rules.js'
import { BACKEND_OP_PATH, BACKEND_OPS_PATH, PLUGIN_BACKEND_PURPOSE } from '../../lib/plugin-backend-names.js'
import { pluginBackendElsewhere, pluginBackendHeldOn } from './backend-elsewhere.js'
import type { PluginHttpRelayRequest, PluginHttpRelayResponse } from '../../web/routes/plugin-runtime-bridge.js'
import { refusalOfAnswer } from '../../ops/own-refusal.js'

/** How long a forward waits with nothing moving, as a plugin job's route does (plugin-jobs/serve.ts). */
export const BACKEND_FORWARD_TIMEOUT_MS = 10_000
/** A browser that got the 503 asks again after this. */
const RETRY_AFTER_S = 5

export interface BackendForwardDeps {
  /** The host `pluginId` runs on now, held here (backend-elsewhere.ts), or null. */
  heldOn(pluginId: string): string | null
  /**
   * Why `pluginId` is held here though no host runs it now (its boot hold, the record's hold), or
   * null: its routes answer 503 with these words, never the 404 of a plugin that does not exist.
   */
  elsewhere?(pluginId: string): string | null
  /** A stream to that host's replica, or null when the host is not connected. */
  open(hostKey: string): Promise<Duplex> | null
  /** The words' names: the plugin's own name, the host's label. */
  pluginName(pluginId: string): string
  hostLabel(hostKey: string): string
  timeoutMs?: number
}

/** The words of every answer that the machine did not answer. */
export function notAnswering(plugin: string, machine: string): string {
  return `${plugin} runs on ${machine}, which is not answering`
}

function awayError(deps: BackendForwardDeps, pluginId: string, host: string, kind: LinkFailureKind, method: string): JobRouteError {
  const link = linkFailureAnswerOf(kind, method)
  const words = notAnswering(deps.pluginName(pluginId), deps.hostLabel(host))
  return new JobRouteError(link.status === 504 ? `${words}; the change may have gone through there, so check before trying again` : words,
    link.status, link.status === 503 ? RETRY_AFTER_S : undefined, link.code)
}

/** One request to the replica that runs `pluginId`, over a fresh stream, within the deadline. */
async function exchange(deps: BackendForwardDeps, pluginId: string, method: string, route: string, body: Buffer | null, failMethod = method, headers?: Record<string, string>): Promise<Response> {
  const host = deps.heldOn(pluginId)
  if (!host) {
    const why = deps.elsewhere?.(pluginId) ?? null
    throw new JobRouteError(why ? `${deps.pluginName(pluginId)} does not run on this machine now: ${why}` : `${deps.pluginName(pluginId)} does not run on another machine now`, 503, RETRY_AFTER_S)
  }
  const timeoutMs = deps.timeoutMs ?? BACKEND_FORWARD_TIMEOUT_MS
  let stream: Duplex
  try {
    const opening = deps.open(host)
    if (!opening) throw awayError(deps, pluginId, host, 'no-link', 'GET')
    stream = await withDeadline(opening, timeoutMs, () => { throw awayError(deps, pluginId, host, 'no-link', 'GET') })
  } catch (err) {
    if (err instanceof JobRouteError) throw err
    throw awayError(deps, pluginId, host, 'no-link', 'GET')
  }
  stream.on('error', () => { /* answered by the request's own error */ })
  try {
    // requestOver's own bounds, and a backstop past them in case neither fires.
    return await withDeadline(requestOver(stream, method, route, body, timeoutMs, headers), timeoutMs * 11, () => {
      throw awayError(deps, pluginId, host, 'no-answer', failMethod)
    })
  } catch (err) {
    if (err instanceof JobRouteError) throw err
    const kind = linkFailureKind(err)
    throw awayError(deps, pluginId, host, kind === 'lost' ? 'lost' : kind === 'no-link' ? 'no-link' : 'no-answer', failMethod)
  } finally {
    stream.destroy()
  }
}

/** Never from the other machine's answer: a cookie on Walnut's own origin. */
const UNRELAYED_ANSWER_HEADERS = new Set(['set-cookie', 'set-cookie2'])

function rules<T>(fn: () => T, prefix = ''): T {
  try { return fn() } catch (error) {
    if (error instanceof PluginHttpRuleError) throw new JobRouteError(`${prefix}${error.message}`, error.status)
    throw error
  }
}

/** A plugin route, as the dispatcher hands it over, answered by the replica that runs the plugin. */
export async function forwardBackendRoute(deps: BackendForwardDeps, request: PluginHttpRelayRequest): Promise<PluginHttpRelayResponse> {
  const method = request.method.toUpperCase()
  if (!PLUGIN_HTTP_METHODS.has(method)) throw new JobRouteError('Unsupported Plugin HTTP method', 405)
  if (!isRelayablePluginPath(request.path)) throw new JobRouteError('Invalid Plugin HTTP path', 400)
  if (request.body.byteLength > MAX_PLUGIN_HTTP_BODY_BYTES) throw new JobRouteError('the request body is too large for a plugin route on another machine', 413)
  if ((method === 'GET' || method === 'HEAD') && request.body.byteLength > 0) throw new JobRouteError(`${method} Plugin requests cannot have a body`, 400)
  const headers = rules(() => relayedPluginHeaders(request.headers, 'drop'))
  const res = await exchange(deps, request.pluginId, method, `/api/plugins/${encodeURIComponent(request.pluginId)}${request.path}`, request.body.byteLength ? request.body : null, method, headers)
  const answered = Object.fromEntries([...res.headers.entries()].filter(([name]) => !UNRELAYED_ANSWER_HEADERS.has(name.toLowerCase())))
  const body = Buffer.from(await res.arrayBuffer())
  if (body.byteLength > MAX_PLUGIN_HTTP_BODY_BYTES) throw new JobRouteError('the other machine\'s answer is too large', 502)
  return { status: res.status, headers: rules(() => relayedPluginHeaders(answered, 'drop'), 'the other machine\'s answer: '), body }
}

/** One op of a placed plugin, as its replica lists it (with its input as JSON Schema). */
export interface BackendOpEntry {
  name: string
  title: string
  description: string
  inputSchema: Record<string, unknown>
  readonly: boolean
  remote?: 'allow' | 'deny'
  destructive?: boolean
  timeoutMs?: number
}

async function postJson(deps: BackendForwardDeps, pluginId: string, route: string, body: unknown, failMethod: string): Promise<{ status: number; json: Record<string, unknown> }> {
  const res = await exchange(deps, pluginId, 'POST', route, Buffer.from(JSON.stringify(body)), failMethod)
  const json = await res.json().catch(() => null) as unknown
  return { status: res.status, json: json && typeof json === 'object' && !Array.isArray(json) ? json as Record<string, unknown> : {} }
}

/** The ops `pluginId` registered on the replica that runs it. */
export async function backendOpCatalogue(deps: BackendForwardDeps, pluginId: string): Promise<BackendOpEntry[]> {
  const { status, json } = await postJson(deps, pluginId, BACKEND_OPS_PATH, { pluginId }, 'GET')
  if (status !== 200 || !Array.isArray(json.ops)) throw new Error(typeof json.error === 'string' ? json.error : `the op list of ${pluginId} did not come (${status})`)
  return (json.ops as unknown[]).flatMap((o) => {
    if (!o || typeof o !== 'object') return []
    const e = o as Record<string, unknown>
    if (typeof e.name !== 'string' || typeof e.title !== 'string' || typeof e.description !== 'string' || !e.inputSchema || typeof e.inputSchema !== 'object') return []
    return [{
      name: e.name, title: e.title, description: e.description, inputSchema: e.inputSchema as Record<string, unknown>,
      readonly: e.readonly === true,
      ...(e.remote === 'allow' || e.remote === 'deny' ? { remote: e.remote } : {}),
      ...(typeof e.destructive === 'boolean' ? { destructive: e.destructive } : {}),
      ...(typeof e.timeoutMs === 'number' && Number.isFinite(e.timeoutMs) ? { timeoutMs: e.timeoutMs } : {}),
    }]
  })
}

/**
 * One call of one of its ops, run on the replica for `caller`, with the leader's origin of the call
 * and its call id when it has one (a write op's: the replica names the sends the call makes by it,
 * outward-send.ts actionSendId, so a copy of the call forwarded again is never sent twice).
 */
export async function callBackendOp(
  deps: BackendForwardDeps, pluginId: string, opName: string, args: Record<string, unknown>,
  o: { caller?: { kind: 'person' | 'agent'; sid?: string }; origin?: string; readonly: boolean; callId?: string },
): Promise<unknown> {
  const { status, json } = await postJson(deps, pluginId, BACKEND_OP_PATH, { pluginId, opName, args, ...(o.caller ? { caller: o.caller } : {}), ...(o.origin ? { origin: o.origin } : {}), ...(o.callId ? { callId: o.callId } : {}) }, o.readonly ? 'GET' : 'POST')
  if (status === 200 && json.ok === true) return json.result
  // A refusal there is the same refusal here, under its status and code (own-refusal.ts refusalOfAnswer).
  // Its own sign-in (`__local__` there) is that machine's, not this one's.
  const signIn = json.signIn === '__local__' ? deps.heldOn(pluginId) ?? json.signIn : json.signIn
  throw refusalOfAnswer({ ...json, signIn, message: typeof json.message === 'string' ? json.message : typeof json.error === 'string' ? json.error : `${opName} failed on the other machine (${status})` })
}

/** The production deps: the runner's answer, the host-server link, the registry's names. */
export async function serverBackendForwardDeps(): Promise<BackendForwardDeps> {
  const [hosts, { registry }, { getPluginLifecycleRecords }, { getConfig }] = await Promise.all([
    import('../host-server/index.js'), import('../integration-registry.js'), import('../integration-loader.js'), import('../config-manager.js'),
  ])
  // The hosts' labels as the person named them (config.hosts), read again at most once a minute.
  const labels = new Map<string, string>()
  let readAt = 0
  const readLabels = (): void => {
    if (Date.now() - readAt < 60_000) return
    readAt = Date.now()
    void getConfig().then((c) => {
      labels.clear()
      for (const [key, h] of Object.entries((c as { hosts?: Record<string, { label?: unknown }> }).hosts ?? {})) if (typeof h?.label === 'string' && h.label.trim()) labels.set(key, h.label.trim())
    }).catch(() => { /* the key stands for it */ })
  }
  readLabels()
  return {
    heldOn: pluginBackendHeldOn,
    elsewhere: pluginBackendElsewhere,
    open: (hostKey) => hosts.hostServerLink(hostKey)?.openStream('follower', PLUGIN_BACKEND_PURPOSE) ?? null,
    pluginName: (id) => { readLabels(); return getPluginLifecycleRecords(registry).find((r) => r.id === id)?.name || id },
    hostLabel: (hostKey) => labels.get(hostKey) ?? hostKey,
  }
}

/**
 * The dispatcher's forward for placed backends (web/plugin-route-dispatcher.ts `forwards`): it
 * serves a plugin exactly while the runner holds it here for another machine, also before that
 * machine reports it (a boot hold) or with no machine running it (the record's hold): then a 503
 * that says why. 2026-11-29, the plugin backend rehearsal: a held relay's routes answered 404 for the
 * seconds after the leader restarted, until the old machine's first report.
 */
export function backendRouteForward(deps?: BackendForwardDeps): { serves(pluginId: string): boolean; forward(r: PluginHttpRelayRequest): Promise<PluginHttpRelayResponse> } {
  let ready: Promise<BackendForwardDeps> | null = deps ? Promise.resolve(deps) : null
  return {
    serves: (pluginId) => {
      const d = deps ?? { heldOn: pluginBackendHeldOn, elsewhere: pluginBackendElsewhere }
      return d.heldOn(pluginId) !== null || (d.elsewhere?.(pluginId) ?? null) !== null
    },
    forward: async (r) => forwardBackendRoute(await (ready ??= serverBackendForwardDeps()), r),
  }
}
