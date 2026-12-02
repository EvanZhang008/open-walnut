import express, { Router, type Request, type RequestHandler } from 'express'
import type { IntegrationRegistry } from '../core/integration-registry.js'
import { inActionUnlessOne, placedActionId, routeWriteActionId } from '../core/plugins/outward-send.js'
import { JobRouteError } from '../core/plugin-jobs/serve.js'
import { forgetFinalAnswer, noteFinalAnswer } from '../core/hosts/repeat-answers.js'
import { ORIGIN_HEADER, withCallerOrigin } from '../lib/caller-origin.js'
import { stampUnproven } from './routes/local-person-proof.js'
import { classifyLocalRequest } from './middleware/local-trust.js'
import { markRepeatAnswer } from './middleware/handled-failure.js'
import { HOST_AWAY_CODES } from './middleware/host-unreachable-answer.js'
import { requestOrigin } from './middleware/request-origin.js'
import {
  PluginRuntimeRelayError,
  type PluginHttpRelayRequest,
  type PluginHttpRelayResponse,
} from './routes/plugin-runtime-bridge.js'

export interface PluginRouteDispatcherOptions {
  /** A replica: a plugin with no route here is asked of the primary. */
  relay?(request: PluginHttpRelayRequest): Promise<PluginHttpRelayResponse>
  /**
   * The leader: a request no route of the plugin's server half answers goes to where the plugin's
   * routes are served on another machine, when they are: its job that serves routes
   * (core/plugin-jobs/serve.ts) or its backend placed on the machine that led before
   * (core/plugins/backend-forward.ts); several are joined with combineRouteForwards. Never with
   * `relay`: on a replica the primary decides.
   */
  forwards?: PluginRouteForward
  /**
   * The caller's origin and whether it is this machine's own request, when not read off the request
   * (requestOrigin): a host replica answering its leader's forward (replica/backend-door.ts) runs it
   * under exactly the origin the leader forwarded for its caller (never a higher one: backend-door.ts
   * forwardedOrigin), and never as this machine's own request.
   */
  originOf?(request: Request): { origin: string; loopback: boolean }
  /**
   * Whether a plugin with no routes right now is on its way up (the boot load, a reload): its name
   * when it is, so the answer can say who. Such a request is answered 503 `plugin_starting` with a
   * `Retry-After`, never the generic 404: a 404 told the Slack console "Not found: POST /reaction"
   * for the 10 s a server restart takes to load its plugins (2026-10-26), and the client could not
   * tell a plugin coming back from a route that does not exist.
   */
  starting?(pluginId: string): { name?: string } | undefined
}

/** Where a plugin's routes are served on another machine (the dispatcher's `forwards`). */
export interface PluginRouteForward {
  serves(pluginId: string): boolean
  forward(request: PluginHttpRelayRequest): Promise<PluginHttpRelayResponse>
}

/** One forward from several: the first that serves a plugin takes its requests. */
export function combineRouteForwards(...all: Array<PluginRouteForward | undefined>): PluginRouteForward | undefined {
  const list = all.filter((f): f is PluginRouteForward => f !== undefined)
  if (list.length <= 1) return list[0]
  return {
    serves: (pluginId) => list.some((f) => f.serves(pluginId)),
    forward: (request) => {
      const f = list.find((x) => x.serves(request.pluginId))
      if (!f) return Promise.reject(new JobRouteError(`no machine serves ${request.pluginId}'s routes now`, 503))
      return f.forward(request)
    },
  }
}

/** Seconds a client should wait before asking a starting plugin again. */
export const PLUGIN_STARTING_RETRY_AFTER_S = 2

function pluginBodyParser(
  registry: IntegrationRegistry,
  cloudMode: boolean,
  pluginIdOf: (request: Request) => string | undefined,
  servesFromJob?: (pluginId: string) => boolean,
): RequestHandler {
  const raw = express.raw({ type: '*/*', limit: '15mb' })
  return (request, response, next) => {
    const pluginId = pluginIdOf(request)
    // A plugin whose job serves routes gets raw bytes too, also while its server half is not loaded.
    if (cloudMode || (pluginId !== undefined && (registry.get(pluginId)?.apiVersion === 1 || servesFromJob?.(pluginId)))) {
      raw(request, response, next)
      return
    }
    next()
  }
}

export function createPluginBodyParser(
  registry: IntegrationRegistry,
  cloudMode: boolean,
  servesFromJob?: (pluginId: string) => boolean,
): RequestHandler {
  return pluginBodyParser(registry, cloudMode, (request) => {
    const rawPluginId = request.params.pluginId
    return Array.isArray(rawPluginId) ? rawPluginId[0] : rawPluginId
  }, servesFromJob)
}

/**
 * The same body parsing for a mount whose plugin id is fixed rather than a path parameter.
 *
 * A legacy alias route (`/api/calendar` → `/api/plugins/calendar`) needs this: the parser
 * above is mounted at `/api/plugins/:pluginId`, so an alias that only rewrites the URL and
 * hands off to the dispatcher would deliver an EMPTY body on every POST/PATCH/PUT.
 */
export function createPluginBodyParserFor(
  registry: IntegrationRegistry,
  cloudMode: boolean,
  pluginId: string,
): RequestHandler {
  return pluginBodyParser(registry, cloudMode, () => pluginId)
}

function requestHeaders(request: Request): Record<string, string> {
  return Object.fromEntries(
    Object.entries(request.headers).flatMap(([name, value]) => {
      if (value === undefined) return []
      return [[name, Array.isArray(value) ? value.join(', ') : String(value)]]
    }),
  )
}

/**
 * An error that says its own HTTP answer: a relay's refusal, or a job route's (with its
 * Retry-After). Its `code` goes in the body: an answer that the machine the route lives on is away
 * (the job's host: host_reconnecting, host_no_answer; a replica's Mac: bridge_offline) is read by
 * its code, by the request logger and by the browser, and never taken for this route's own server
 * error (web/middleware/host-unreachable-answer.ts; tests/web/plugin-route-away-answer.test.ts).
 */
export function pluginRouteErrorAnswer(error: unknown): { status: number; body: { error: string; code?: string }; retryAfterS?: number } | null {
  if (!(error instanceof JobRouteError) && !(error instanceof PluginRuntimeRelayError)) return null
  const retryAfterS = error instanceof JobRouteError ? error.retryAfterS : undefined
  return { status: error.status, body: { error: error.message, ...(error.code ? { code: error.code } : {}) }, ...(retryAfterS ? { retryAfterS } : {}) }
}

function requestBody(request: Request): Buffer {
  if (Buffer.isBuffer(request.body)) return request.body
  if (typeof request.body === 'string') return Buffer.from(request.body)
  if (request.body === undefined) return Buffer.alloc(0)
  return Buffer.from(JSON.stringify(request.body))
}

export function createPluginRouteDispatcher(
  registry: IntegrationRegistry,
  options: PluginRouteDispatcherOptions = {},
): Router {
  const dispatcher = Router()

  const routerFor = (pluginId: string): Router | undefined => {
    const routes = registry.get(pluginId)?.httpRoutes ?? []
    if (routes.length === 0) return undefined
    const router = Router()
    for (const route of routes) router.use(route.path, route.handler)
    return router
  }

  dispatcher.use('/:pluginId', (async (req, res, next) => {
    const rawPluginId = req.params.pluginId
    const pluginId = Array.isArray(rawPluginId) ? rawPluginId[0] : rawPluginId
    const router = routerFor(pluginId)
    // The route runs for its requester (src/lib/caller-origin.ts): an op it calls
    // or a request it sends back to this server cannot act as this Mac for a
    // paired phone, an API key or a relayed request. The header the route reads
    // says the same, over any value the client sent (a LAN device's spoofed
    // `__local__` reached a plugin as local), as the bridge relay does.
    const { origin, loopback } = options.originOf?.(req) ?? { origin: requestOrigin(req), loopback: classifyLocalRequest(req).trusted }
    req.headers[ORIGIN_HEADER] = origin
    // A request from this computer with no proof that it is one of the person's own clients reaches
    // the plugin marked as an automation (the /api middleware stamps it too; this mount may stand
    // alone), so every plugin's person-only check refuses it as the host's routes do.
    stampUnproven(req, origin, loopback)
    // One away answer per plugin is the signal; the ones a page or a check polls after it are repeats.
    const awayKey = `plugin-route-away\u0000${pluginId}`
    const forward = async (send: (request: PluginHttpRelayRequest) => Promise<PluginHttpRelayResponse>) => {
      // Whether the caller hung up before any answer was written ('close' also follows a normal end).
      let hungUp = false
      res.once('close', () => { hungUp = !res.writableEnded })
      try {
        const response = await send({
          pluginId,
          method: req.method,
          path: req.url.startsWith('/') ? req.url : `/${req.url}`,
          headers: requestHeaders(req),
          body: requestBody(req),
        })
        // The machine answered: its next away answer is a first one again.
        forgetFinalAnswer(awayKey)
        res.status(response.status)
        for (const [name, value] of Object.entries(response.headers)) res.setHeader(name, value)
        res.send(response.body)
      } catch (error) {
        const http = pluginRouteErrorAnswer(error)
        if (!http) { next(error); return }
        if (http.retryAfterS) res.set('Retry-After', String(http.retryAfterS))
        // A page or a check that polls a route whose machine stays away gets the same answer each
        // time: the first is the signal (warn), the next ones log at info until it answers again.
        // An answer nobody read is neither: a check that gives up before the door's own deadline
        // took the outage's one warn with it (2026-12-02), so the next answer read is the first.
        if (!hungUp && http.body.code && HOST_AWAY_CODES.has(http.body.code) && noteFinalAnswer(awayKey) > 0) markRepeatAnswer(res)
        res.status(http.status).json(http.body)
      }
    }
    // The leader: what the server half does not answer, another machine that serves its routes may.
    const jobsFor = () => (!options.relay && options.forwards?.serves(pluginId) ? options.forwards : undefined)
    if (router) {
      // A write runs as its client op id's action, as the machine a leader forwards it to runs it (outward-send.ts):
      // the same send ids on both, so a write asked again after a handover is counted once.
      const action = placedActionId(pluginId, routeWriteActionId(req.method, req.headers['x-walnut-op-id']))
      withCallerOrigin(origin, () => inActionUnlessOne(action, () => router(req, res, (error?: unknown) => {
        const jobs = error ? undefined : jobsFor()
        if (!jobs) { next(error); return }
        void forward((r) => jobs.forward(r))
      })))
      return
    }
    if (!options.relay) {
      // A server half on its way up comes first: one of its own routes may be what was asked.
      const starting = options.starting?.(pluginId)
      if (starting) {
        res.status(503).set('Retry-After', String(PLUGIN_STARTING_RETRY_AFTER_S)).json({
          error: 'plugin_starting',
          // `code`: what the page reads to keep what it shows and ask again (web/src/api/coming-back-codes.ts).
          code: 'plugin_starting',
          message: `${starting.name || pluginId} is starting. Try again in a moment.`,
        })
        return
      }
      const jobs = jobsFor()
      if (jobs) {
        await forward((r) => jobs.forward(r))
        return
      }
      next()
      return
    }
    const relay = options.relay
    await forward((r) => relay(r))
  }) as RequestHandler)

  return dispatcher
}
