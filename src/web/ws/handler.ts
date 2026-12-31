/**
 * WebSocket connection manager.
 *
 * Tracks connected clients, broadcasts bus events, and routes
 * incoming RPC requests to registered method handlers.
 */

import { WebSocketServer, WebSocket } from '#ws'
import type { IncomingMessage } from 'node:http'
import type { Server as HttpServer } from 'node:http'
import type { WsFrame } from './protocol.js'
import { WS_SERVER_HANDOVER } from '../handover/protocol.js'
import { isCompanion, isHostReplica } from '../../core/server-role.js'
import { openSocketDoor } from '../../core/capabilities.js'
import { toDisposable, type Disposable } from '../../core/plugins/disposable.js'
import { OwnedRegistry } from '../../core/plugins/owned-registry.js'
import { log } from '../../logging/index.js'
import { DAEMON_TUNNEL_PATH } from '../../core/hosts/cloud-box-host.js'
import { configChangedForClients } from '../../core/config-broadcast.js'
import { selectWsProtocol } from '../../lib/ws-bearer-protocol.js'
import { upgradeCredential } from './upgrade-credential.js'
import { leanShaper, newLeanState, wantsLean, type LeanState } from './lean-frames.js'
import { SocketTraffic } from './traffic.js'
import { automatedClientIsAgent, automatedClientIsAgentNow, automatedClientOf, withAutomatedClient, type AutomatedClientKind } from '../../core/sessions/automated-client.js'
import { heldOffMessage, meansProduction, parseTestRunLabel, testRunMarkingEnabled, testRunsHeldOff, withTestRun } from '../../core/test-run.js'
import { sendClientOf, withSendClient, type SendClient } from '../../core/sessions/sent-from.js'
import { ownLoopback } from '../middleware/send-client.js'
import { asPersonCall } from '../../core/session-channel/person-call.js'
import { isPersonCaller } from '../routes/person-caller.js'
import { keptIndexFor, keptOut } from '../../core/org/thread-kept-read.js'
import { stampCredential, type Credential } from '../middleware/credential-class.js'
import { withRpcCaller } from './rpc-caller.js'
import { hostAnswerCode, hostAnswerHost, rpcErrorLevel } from './rpc-error-level.js'
import { authenticateFeatureNode, upgradeFeatureNode, startFeatureNodes, closeFeatureNodes } from './feature-node-runtime.js'
import { BRIDGE_SESSION_STREAM_PATH, closeAllBridgeSessionStreams, handleBridgeSessionStreamUpgrade } from './bridge-session-stream.js'
import { openWork } from '../../core/observability/work-memory.js'
import { trackInFlight } from '../../utils/in-flight.js'

export type RpcHandler = (payload: unknown, client: WebSocket) => unknown | Promise<unknown>

/**
 * Per-connection delivery mode.
 * - "global"      (default): receives EVERY broadcast event — the original firehose
 *                  behavior. The main app window relies on this.
 * - "lightweight": receives only events whose `data.sessionId` / `data.taskId` is in
 *                  this connection's `interest` set (plus entity-less essential events).
 *                  Used by pop-out windows that only care about a single entity.
 */
type ClientMode = 'global' | 'lightweight'

interface Client {
  ws: WebSocket
  seq: number
  alive: boolean
  /** Its close frame went out (closeClients): a message it still sends is dropped, never run. */
  closing?: boolean
  /** Delivery mode. Defaults to "global" so existing clients are unchanged. */
  mode: ClientMode
  /** Entity ids (sessionId / taskId) this connection cares about in lightweight mode. */
  interest: Set<string>
  /** The paired device the upgrade's token named, if any: its revoke closes this socket. */
  device?: string
  /** Set when the socket asked for lean frames (`/ws?lean=<signature>`): what it was sent (lean-frames.ts). */
  lean?: LeanState
  traffic: SocketTraffic
  socketId: string
  /** Set when a browser under automation opened the socket (core/sessions/automated-client.ts). */
  automated?: AutomatedClientKind
  /** The upgrade was a person's own (routes/person-caller.ts isPersonCaller), as an HTTP request is read. */
  person?: boolean
  /** The entry bundle a web window runs (`/ws?bundle=<id>`, web/src/utils/running-bundle.ts); unset for other clients. */
  bundle?: string
  /** The app that opened the socket (`/ws?client=web|mac`, core/sessions/sent-from.ts): a person's send says it. */
  sendClient?: SendClient
  /** What a web window said of itself (`window-state`, web/src/utils/window-report.ts); unset for a page older than the report. */
  windowState?: { hidden: boolean; behindSince: number | null; selfMoveOff: boolean | null }
}

/** Close code of a socket whose device was signed out (revoked) while it was open. */
export const WS_SIGNED_OUT = 4401
/**
 * Close code of a socket whose browser access token ran out: the page renews its
 * sign-in and connects again at once (core/browser-sign-in.ts). A socket lives no
 * longer than the token it was opened with.
 */
export const WS_RENEW_SIGN_IN = 4419
/** RFC 6455 "service restart": the server is going down to come back; the page retries fast. */
export const WS_SERVER_RESTART = 1012
/** RFC 6455 "going away": a stop with no restart after it (a quit, a leader switch); the page keeps its backoff. */
export const WS_SERVER_GOING_AWAY = 1001
/** How long a closed socket may take to flush its close frame before it is cut. */
const CLOSE_FLUSH_MS = 200

/** The device a primary upgrade's token named (verifyPrimaryUpgrade), carried to 'connection'. */
type DeviceUpgrade = IncomingMessage & { walnutDevice?: string; walnutAccessUntil?: number }

let wss: WebSocketServer | null = null
const clients = new Set<Client>()
const rpcMethods = new OwnedRegistry<RpcHandler>()
/**
 * Methods whose call from a person's own socket runs as a person's own call (person-call.ts
 * asPersonCall), as a person's `/api` request does (server.ts markPersonRequest): the in-app
 * terminal, which a revoked host still opens for its person (revoked-reach.ts). Only while the call
 * runs; a browser under automation's socket is never a person's.
 */
const personMethods = new Set<string>()

const PING_INTERVAL_MS = 30_000

let pingTimer: ReturnType<typeof setInterval> | null = null
const inflightRpcs = new Set<Promise<unknown>>()
let socketCounter = 0

function logTraffic(client: Client, closing = false): void {
  const sample = client.traffic.sample(Date.now(), closing)
  if (sample) log.ws.info('socket traffic', { socketId: client.socketId, lean: !!client.lean, ...sample })
}

/** Count encoded bytes at the one send boundary, not rebuilt client payloads. */
function sendFrame(client: Client, json: string, plainBytes?: number, name?: string): void {
  client.ws.send(json)
  client.traffic.record(Buffer.byteLength(json), plainBytes, name)
}

/** Callbacks invoked when a client socket disconnects (close or error). */
const disconnectListeners = new Set<(ws: WebSocket) => void>()

/**
 * Subscribe to client-disconnect events. Used by the terminal manager to
 * detach terminals when their attached socket goes away. Registered via a
 * callback (not a direct import) to avoid a circular dependency.
 */
export function onClientDisconnect(listener: (ws: WebSocket) => void): Disposable {
  disconnectListeners.add(listener)
  return toDisposable(() => { disconnectListeners.delete(listener) })
}

/**
 * Register an RPC method handler.
 * When a client sends `{ type: "req", method: name, ... }`, the handler is called.
 */
export function registerMethod(name: string, handler: RpcHandler, opts: { personCall?: boolean } = {}): void {
  rpcMethods.replace('core', name, handler)
  if (opts.personCall) personMethods.add(name)
  else personMethods.delete(name)
}

export function registerOwnedMethod(owner: string, name: string, handler: RpcHandler): Disposable {
  return rpcMethods.register(owner, name, handler)
}

export function removeOwnedMethods(owner: string): number {
  return rpcMethods.removeOwner(owner)
}

/** Does a person's own socket's call of `name` run as a person's own call (registerMethod `personCall`)? */
export function rpcRunsAsPerson(name: string): boolean {
  return personMethods.has(name)
}

export function _getRpcMethodForTesting(name: string): RpcHandler | undefined {
  return rpcMethods.get(name)
}

/** Every RPC method registered now (the replica's route-table ratchet reads it). */
export function listRpcMethods(): string[] {
  return rpcMethods.entries().map((e) => e.key)
}

/**
 * A host replica's front (src/replica/front.ts) sees every upgrade first: it
 * splices `/ws` to the Mac while the Mac answers, and hands it back (`own`)
 * when the replica answers itself. Null everywhere else.
 */
type UpgradeInterceptor = (request: IncomingMessage, socket: import('node:stream').Duplex, head: Buffer, own: (request: IncomingMessage, socket: import('node:stream').Duplex, head: Buffer) => void) => boolean
let upgradeInterceptor: UpgradeInterceptor | null = null
export function setUpgradeInterceptor(fn: UpgradeInterceptor | null): void {
  upgradeInterceptor = fn
}

/** A host replica's RPC table (src/replica/ws-rpc-table.ts): a refusal string, or null to run the method. */
let rpcGate: ((method: string) => string | null) | null = null
export function setRpcGate(fn: ((method: string) => string | null) | null): void {
  rpcGate = fn
}

/**
 * A host replica's own answer to an RPC write it journals or relays while the Mac
 * is away (WP10: `session:send` to a session on this host): a promise of the
 * answer, or null for the usual path. Gets the frame's client op id. Null on
 * every other server.
 */
type RpcAnswer = (method: string, payload: unknown, opId: string | undefined) => Promise<unknown> | null
let rpcAnswer: RpcAnswer | null = null
export function setRpcAnswer(fn: RpcAnswer | null): void {
  rpcAnswer = fn
}

/**
 * A host replica's word to each new socket (its `replica:presence`, WP7): sent
 * right after the connection opens, so a console that just moved here learns at
 * once that the Mac is away and whose copy it reads. Null on every other server.
 */
let connectEvent: (() => { name: string; data: unknown } | null) | null = null
export function setConnectEvent(fn: (() => { name: string; data: unknown } | null) | null): void {
  connectEvent = fn
}

/** Close every browser socket with a code (a host replica's 4002 leader_back). */
export function closeAllClients(code: number, reason: string): number {
  let n = 0
  for (const client of clients) {
    try { client.ws.close(code, reason); n++ } catch { /* gone */ }
  }
  return n
}

/**
 * Broadcast a bus event to all connected WebSocket clients.
 *
 * A `config:changed` frame leaves in the client view (core/config-broadcast.ts)
 * whoever emitted it, a relay under a computed event name included.
 */
export function broadcastEvent(name: string, data: unknown): void {
  if (name === 'config:changed') data = configChangedForClients(data)
  // DUP-DEBUG (debug-level): for tool_use / tool_result include toolUseId so each
  // broadcast can be traced. If two `broadcast session:tool-use` lines share the
  // same toolUseId, the duplication is upstream of the WS layer. Kept at debug —
  // these fire on the streaming hot path; surface via WALNUT_LOG_LEVEL=debug.
  if (name === 'session:tool-use' || name === 'session:tool-result') {
    const d = data as { toolUseId?: string; sessionId?: string; toolName?: string }
    log.ws.debug(`broadcast ${name}`, {
      clientCount: clients.size,
      sessionId: d?.sessionId,
      toolUseId: d?.toolUseId,
      toolName: d?.toolName,
    })
  } else {
    log.ws.debug(`broadcast ${name}`, { clientCount: clients.size })
  }
  // A program's socket (a session, an API key, the leader's token; a person's phone and browser are not) gets the event
  // after it is cut by the threads kept from it, in order, never before; his own sockets get it now, as it is.
  const programs: Client[] = []
  const people: Client[] = []
  for (const client of clients) (client.person === true ? people : programs).push(client)
  sendEvent(people, name, data)
  if (programs.length) toPrograms(programs, name, data)
}

/**
 * The sends to programs' sockets, one event after another: each is cut first (core/org/thread-kept-read.ts; its index is
 * kept until a private task's threads or the tasks change, so an event costs the cut alone). Each step settles whatever
 * it met: a step that threw would leave the line rejected, and no program's socket would get an event again. The event
 * is read when its turn comes, after his sockets got it: a sender must not change what it sent, or a program reads
 * other values than he did.
 */
let programLine: Promise<void> = Promise.resolve()
function toPrograms(programs: readonly Client[], name: string, data: unknown): void {
  programLine = programLine.then(async () => {
    try {
      // What is kept could not be read: the event is not sent to a program rather than sent whole.
      sendEvent(programs, name, keptOut(data, await keptIndexFor('')))
    } catch (err) {
      log.ws.warn('an event was not sent to programs\' sockets', { name, error: err instanceof Error ? err.message : String(err) })
    }
  })
}

/** Settled once every event handed to programs' sockets so far is sent (a test's wait). */
export const programSendsSettled = (): Promise<void> => programLine

/** One event to `to`, each socket's own way (lean or whole), its JSON made once for all of them. */
function sendEvent(to: readonly Client[], name: string, data: unknown): void {
  // Extract entity ids once (shared across all clients) for lightweight filtering.
  const entity = data as { sessionId?: string; taskId?: string } | null | undefined
  const sessionId = entity?.sessionId
  const taskId = entity?.taskId
  // Shared work for lean sockets, done once and only when one is connected.
  let shaper: ReturnType<typeof leanShaper> | undefined
  let fullJson: string | undefined
  let fullBytes = 0

  for (const client of to) {
    if (client.ws.readyState !== WebSocket.OPEN) continue
    // Lightweight clients (pop-out windows) only want events for entities they
    // opted into. Default "global" clients are never filtered — unchanged firehose.
    if (client.mode === 'lightweight' && !clientWantsEvent(client, sessionId, taskId)) continue
    client.seq++
    if (client.lean && shaper === undefined) shaper = leanShaper(name, data)
    const shaping = !!client.lean && !!shaper
    // Only old sockets or the first minute of a comparison need the full serialization.
    if (fullJson === undefined && (!shaping || client.traffic.compare)) {
      const json = JSON.stringify(data)
      const eventName = JSON.stringify(name)
      fullJson = `{"type":"event"${eventName === undefined ? '' : `,"name":${eventName}`}${json === undefined ? '' : `,"data":${json}`},"seq":`
      fullBytes = Buffer.byteLength(fullJson)
    }
    if (client.lean && shaper) {
      const frame: WsFrame = { type: 'event', name, data: shaper(client.lean), seq: client.seq }
      const plainBytes = client.traffic.compare ? fullBytes + String(client.seq).length + 1 : undefined
      sendFrame(client, JSON.stringify(frame), plainBytes, name)
    } else {
      const plainBytes = fullBytes + String(client.seq).length + 1
      sendFrame(client, `${fullJson}${client.seq}}`, plainBytes, name)
    }
  }
}

/**
 * Decide whether a lightweight client should receive an event.
 *
 * Rule (intentionally permissive — "when unsure, send"):
 * - If the event carries a sessionId/taskId in the client's interest set → send.
 * - If the event carries NO entity id at all (sessionId AND taskId both absent),
 *   it's an essential/lifecycle event (e.g. system:health, cron:*, _ws:*) → send.
 * - Otherwise the event is *about some other entity* the client didn't opt into → skip.
 */
function clientWantsEvent(client: Client, sessionId?: string, taskId?: string): boolean {
  if (sessionId && client.interest.has(sessionId)) return true
  if (taskId && client.interest.has(taskId)) return true
  // No entity id => not addressed to a specific entity => keep it (safe default).
  if (!sessionId && !taskId) return true
  return false
}

/**
 * Send a bus event to a single WebSocket client.
 */
export function sendToClient(ws: WebSocket, name: string, data: unknown): void {
  if (ws.readyState !== WebSocket.OPEN) return
  // Find the client to update its seq counter
  for (const client of clients) {
    if (client.ws === ws) {
      // A program's socket gets it as every event, cut and after those before it (toPrograms).
      if (client.person !== true) { toPrograms([client], name, data); return }
      client.seq++
      const shaper = client.lean ? leanShaper(name, data) : null
      const frame: WsFrame = { type: 'event', name, data: shaper && client.lean ? shaper(client.lean) : data, seq: client.seq }
      const plainBytes = shaper && client.traffic.compare ? Buffer.byteLength(JSON.stringify({ type: 'event', name, data, seq: client.seq })) : undefined
      sendFrame(client, JSON.stringify(frame), plainBytes, name)
      return
    }
  }
}

/**
 * Send a streaming event to all connected clients.
 * Clients filter by sessionId on the frontend side.
 */
export function sendStreamEvent(_sessionId: string, name: string, data: unknown): void {
  broadcastEvent(name, data)
}

/**
 * Send an RPC response back to a specific WebSocket client.
 */
function sendResponse(ws: WebSocket, id: string, ok: boolean, payload?: unknown, error?: string): void {
  if (ws.readyState !== WebSocket.OPEN) return
  const frame: WsFrame = ok
    ? { type: 'res', id, ok: true, payload }
    : { type: 'res', id, ok: false, error }
  const client = findClient(ws)
  const json = JSON.stringify(frame)
  if (client) sendFrame(client, json)
  else ws.send(json)
}

/** The socket calls that change nothing of the user's: all a test run may make on his own Walnut (core/test-run.ts). */
const SOCKET_READS: ReadonlySet<string> = new Set([
  'auth', 'browser:logs', 'set-interest', 'session:get-queue', 'session:stream-subscribe', 'session:team-info',
  'session:team-agent-subscribe', 'session:team-agent-unsubscribe', 'terminal:list', 'terminal:cwd',
])

/**
 * The test run a call says it belongs to: web/src/api/ws.ts puts the window's label on every request
 * frame, as its HTTP requests carry the header. A page loaded before 2026-12-25 and still open puts it
 * inside a send's payload, so that is read when the frame names none.
 */
function callTestRun(frame: WsFrame & { type: 'req' }): string | undefined {
  const { payload } = frame
  return parseTestRunLabel(frame.testRun)
    ?? (typeof payload === 'object' && payload !== null ? parseTestRunLabel((payload as Record<string, unknown>).testRun) : undefined)
}

/** Handle an incoming message from a client. */
async function handleMessage(client: Client, raw: string): Promise<void> {
  let frame: WsFrame
  try {
    frame = JSON.parse(raw) as WsFrame
  } catch {
    return // ignore malformed JSON
  }

  if (frame.type !== 'req') return // only handle RPC requests from clients
  if (frame.method === 'browser:logs') client.traffic.identify(frame.payload)

  // Every socket call, a replica's own answer (setRpcAnswer) included, runs in its caller's scopes, only
  // while it is open, as an HTTP request's: whether its socket is the person's (rpc-caller.ts), for a
  // handler that frames words as his; which app it is, for a person's send (core/sessions/sent-from.ts);
  // and whether it says itself that it is not him (core/sessions/stand-in-client.ts), a browser under
  // automation by its socket, a test run by its frame. No handler reads that label itself.
  const automated = client.automated && await automatedClientIsAgent() ? client.automated : undefined
  const said = callTestRun(frame)
  const heldOff = said ? await testRunsHeldOff() : false
  if (said && heldOff && !SOCKET_READS.has(frame.method) && !meansProduction(said)) {
    sendResponse(client.ws, frame.id, false, undefined, heldOffMessage(said))
    return
  }
  const testRun = said && (heldOff || await testRunMarkingEnabled()) ? said : undefined
  let open = true
  const live = (): boolean => open
  const inCallerScopes = <T>(fn: () => T): T => withSendClient(client.sendClient,
    () => withRpcCaller(client.person === true, () => withAutomatedClient(automated, () => withTestRun(testRun, fn, live), live)), live)

  const answerOwn = rpcAnswer
  const own = answerOwn
    ? inCallerScopes(() => answerOwn(frame.method, frame.payload, typeof frame.opId === 'string' ? frame.opId : undefined))
    : null
  if (own) {
    try {
      sendResponse(client.ws, frame.id, true, (await own) ?? undefined)
    } catch (err) {
      sendResponse(client.ws, frame.id, false, undefined, err instanceof Error ? err.message : String(err))
    } finally {
      open = false
    }
    return
  }

  const refusal = rpcGate?.(frame.method) ?? null
  if (refusal) {
    sendResponse(client.ws, frame.id, false, undefined, refusal)
    return
  }

  const handler = rpcMethods.get(frame.method)
  if (!handler) {
    sendResponse(client.ws, frame.id, false, undefined, `Unknown method: ${frame.method}`)
    return
  }

  // What the call and its answer's JSON grow is named by its method on a memory burst's line.
  const work = openWork(`ws ${frame.method}`)
  try {
    const run = () => work.run(() => handler(frame.payload, client.ws))
    const asPerson = client.person === true && !client.automated && personMethods.has(frame.method)
    const result = await inCallerScopes(asPerson ? () => asPersonCall(run) : run)
    work.run(() => sendResponse(client.ws, frame.id, true, result ?? undefined))
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    // A host that is away answers as such (rpc-error-level.ts): a warn, never Walnut's own error.
    const level = rpcErrorLevel(err)
    const host = hostAnswerHost(err)
    if (level === 'error') log.ws.error(`RPC handler error for "${frame.method}"`, { error: message })
    else log.ws[level](`RPC call answered degraded: its host is not reachable now ("${frame.method}")`, { error: message, code: hostAnswerCode(err), ...(host ? { host } : {}) })
    sendResponse(client.ws, frame.id, false, undefined, message)
  } finally {
    open = false
    work.end()
  }
}

/** Find the Client wrapper for a raw WebSocket (RPC handlers only get the socket). */
function findClient(ws: WebSocket): Client | undefined {
  for (const client of clients) {
    if (client.ws === ws) return client
  }
  return undefined
}

/**
 * Built-in "set-interest" RPC. Lets a client opt into lightweight delivery so it
 * only receives events for the entities it lists (used by pop-out windows to avoid
 * the full event firehose). Sending `{ mode: "global" }` (or omitting mode) restores
 * the default firehose. Idempotent — safe to call repeatedly (e.g. after reconnect).
 *
 * Payload: { mode?: "global" | "lightweight", ids?: string[] }
 *   - mode "lightweight" + ids [sessionId/taskId, ...] → filtered delivery
 *   - mode "global" (default) → full firehose, interest cleared
 * Returns: { mode, ids } reflecting the applied state.
 */
function registerSetInterest(): void {
  registerMethod('set-interest', (payload: unknown, ws: WebSocket) => {
    const client = findClient(ws)
    if (!client) throw new Error('set-interest: client not found')

    const p = (payload ?? {}) as { mode?: unknown; ids?: unknown }
    const mode: ClientMode = p.mode === 'lightweight' ? 'lightweight' : 'global'
    const ids = Array.isArray(p.ids) ? p.ids.filter((id): id is string => typeof id === 'string' && id.length > 0) : []

    client.mode = mode
    client.interest = new Set(mode === 'lightweight' ? ids : []) // clear interest when going global

    log.ws.info('set-interest', { mode, idCount: client.interest.size })
    return { mode, ids: [...client.interest] }
  })
}

/**
 * Register `window-state`: a web window says whether it is hidden and how long ago it found a newer
 * build than its own (null: none), so /api/version can tell which open window still runs old code.
 * An age, not a time: a phone's clock is not the server's. And whether its own move to a newer build
 * while hidden is turned off in its browser (web/src/utils/self-move.ts).
 *
 * Payload: { hidden: boolean, behindMs: number | null, selfMoveOff: boolean }. Returns { ok: true }.
 */
function registerWindowState(): void {
  registerMethod('window-state', (payload: unknown, ws: WebSocket) => {
    const client = findClient(ws)
    if (!client) throw new Error('window-state: client not found')
    const p = (payload ?? {}) as { hidden?: unknown; behindMs?: unknown; selfMoveOff?: unknown }
    const behind = typeof p.behindMs === 'number' && Number.isFinite(p.behindMs) && p.behindMs >= 0 ? p.behindMs : null
    client.windowState = { hidden: p.hidden === true, behindSince: behind === null ? null : Date.now() - behind, selfMoveOff: typeof p.selfMoveOff === 'boolean' ? p.selfMoveOff : null }
    return { ok: true }
  })
}

/**
 * Cloud-mode WS upgrade gate: accept a device token (or legacy API key) from
 * the SPA's `walnut.bearer.` subprotocol entry, an Authorization: Bearer
 * header, or the legacy `?token=` (upgrade-credential.ts). Failures count
 * toward the per-IP auth rate limit. Returns the validated credential (caller
 * enforces per-path kind rules) or null on failure.
 */
async function verifyCloudUpgrade(url: URL, request: IncomingMessage): Promise<(Credential & { stillValid: () => Promise<boolean> }) | null> {
  // Rate-limit key: behind the local reverse proxy every socket peer is
  // loopback, so the first X-Forwarded-For hop is used (one abusive client
  // can't exhaust the shared budget for everyone); only when the actual peer
  // IS loopback (local-trust.ts rateLimitClientIp).
  const { rateLimitClientIp } = await import('../middleware/local-trust.js')
  const ip = rateLimitClientIp(request)
  const { isAuthRateLimited, recordAuthFailure } = await import('../middleware/auth-rate-limit.js')
  if (isAuthRateLimited(ip)) {
    log.ws.warn('cloud ws upgrade: rate limited', { ip })
    return null
  }
  const presented = upgradeCredential(request, url)
  if (presented.kind === 'none') {
    // Token-absent upgrade = unpaired SPA booting, not a guess — don't feed the
    // limiter (mirrors the HTTP middleware + git-http; a missing token can't
    // brute-force anything).
    log.ws.warn('cloud ws upgrade: missing token', { ip })
    return null
  }
  if (presented.kind === 'malformed') {
    recordAuthFailure(ip, presented.raw)
    log.ws.warn('cloud ws upgrade: unreadable bearer subprotocol', { ip })
    return null
  }
  const token = presented.token
  const { validateBearerCredential } = await import('../middleware/auth.js')
  const cred = await validateBearerCredential(token)
  if (!cred) {
    recordAuthFailure(ip, token)
    log.ws.warn('cloud ws upgrade: invalid token', { ip })
    return null
  }
  log.ws.info('cloud ws upgrade authenticated', { name: cred.name, kind: cred.kind })
  return {
    ...cred,
    stillValid: async () => {
      const { verifyDeviceToken } = await import('../../core/device-auth.js')
      const current = await verifyDeviceToken(token, { touch: false })
      return current?.name === cred.name && current.kind === 'machine' && current.bridgeScope === cred.bridgeScope
    },
  }
}

function ignoreSocketError(): void { /* see the upgrade handler */ }

/**
 * Primary-mode (non-cloud) WS upgrade gate. /ws carries terminal:open and
 * session:start, so it gets the HTTP middleware's rule (local-trust.ts): this
 * machine's own pages connect freely; a WebSocket is never stopped by CORS, so
 * a page on another site is refused by its Origin; every other caller sends a
 * device token (the SPA in its `walnut.bearer.` subprotocol entry, else an
 * Authorization header or the legacy `?token=`, upgrade-credential.ts). So
 * does a loopback upgrade that says, in x-walnut-origin, it acts for a caller
 * off this Mac (request-origin.ts): the header only ever lowers trust.
 */
async function verifyPrimaryUpgrade(url: URL, request: IncomingMessage): Promise<'ok' | 401 | 403 | 429> {
  const { requestOrigin } = await import('../middleware/request-origin.js')
  const { isLocalOrigin } = await import('../../lib/caller-origin.js')
  if (isLocalOrigin(requestOrigin(request))) return 'ok'
  const { classifyLocalRequest, isCrossSiteRefusal } = await import('../middleware/local-trust.js')
  const trust = classifyLocalRequest(request)
  const presented = upgradeCredential(request, url)
  const ip = request.socket.remoteAddress ?? 'unknown'
  if (presented.kind === 'none') {
    log.ws.warn('ws upgrade refused: no credential', { ip, reason: trust.trusted ? 'on-behalf-of' : trust.reason, origin: request.headers.origin, host: request.headers.host })
    return isCrossSiteRefusal(trust) ? 403 : 401
  }
  // An unreadable bearer entry is a wrong credential: refused and counted like one.
  const token = presented.kind === 'token' ? presented.token : null
  // A host replica: every caller comes through the tunnel over loopback, so its
  // failures are not keyed by address, and a good token always passes (replica/auth.ts).
  if (isHostReplica()) return (await import('../../replica/auth.js')).verifyReplicaUpgrade(token)
  const { isAuthRateLimited, recordAuthFailure } = await import('../middleware/auth-rate-limit.js')
  if (isAuthRateLimited(ip)) {
    log.ws.warn('ws upgrade: rate limited', { ip })
    return 429
  }
  const { validateBearerCredential } = await import('../middleware/auth.js')
  const cred = token === null ? null : await validateBearerCredential(token)
  // Machine tokens are bridge-only: a daemon credential must not open the RPC surface.
  if (!cred || cred.kind === 'machine') {
    const { isExpiredAccessToken } = await import('../../core/device-auth.js')
    // A browser's access token that ran out is a real one: its page renews it and connects again.
    if (!cred && token && await isExpiredAccessToken(token)) {
      log.ws.info('ws upgrade refused: the sign-in needs renewing', { ip })
      return 401
    }
    recordAuthFailure(ip, presented.kind === 'token' ? presented.token : presented.raw)
    log.ws.warn('ws upgrade refused: invalid credential', { ip, machine: cred?.kind === 'machine', unreadable: token === null })
    return 401
  }
  stampCredential(request, cred)
  if (cred.kind === 'device') {
    (request as DeviceUpgrade).walnutDevice = cred.name
    const { accessTokenUntil } = await import('../../core/device-auth.js')
    const until = token ? await accessTokenUntil(token) : null
    if (until !== null) (request as DeviceUpgrade).walnutAccessUntil = until
  }
  return 'ok'
}

let revokeWatch: (() => void) | null = null

/** A device signed out (removed, or its sign-in replayed) loses its open sockets at once. */
async function closeRevokedDevices(): Promise<void> {
  if (revokeWatch) return
  const { onCredentialsRevoked } = await import('../../core/device-auth.js')
  revokeWatch ??= onCredentialsRevoked((names) => {
    for (const client of clients) {
      if (!client.device || !names.includes(client.device)) continue
      log.ws.info('closing the socket of a signed-out device', { device: client.device })
      try { client.ws.close(WS_SIGNED_OUT, 'signed_out') } catch { /* gone */ }
    }
  })
}

/**
 * Attach the WebSocket server to an existing HTTP server via upgrade.
 */
export function attachWss(server: HttpServer): WebSocketServer {
  startFeatureNodes()
  // maxPayload caps a single WS frame. The `ws` default is 100MB — any
  // authenticated /ws client or /bridge daemon could push that and force the
  // server to buffer it whole before JSON.parse (memory-exhaustion lever).
  //
  // 32MB, not smaller: `ws` enforces this cap by CLOSING the connection with
  // 1009 — the frame never reaches a handler, so there is no way to answer
  // with an error. At 4MB one pasted screenshot's base64 crossed the cap and
  // killed the socket plus every in-flight RPC ("WebSocket disconnected",
  // 2026-08-09). Big payloads are kept off the socket by design (images ride
  // HTTP as ImageRefs, oversized pastes spill via /api/pastes) and the client
  // refuses oversized frames locally (MAX_RPC_FRAME_BYTES in web ws.ts), so
  // this cap is a last-resort backstop — generous enough that a future bug
  // degrades to a slow frame instead of a dead connection.
  //
  // handleProtocols: the SPA offers `walnut.v1` plus its `walnut.bearer.` entry
  // (src/lib/ws-bearer-protocol.ts). A browser that offered subprotocols fails
  // the handshake unless the answer names one of them, and the `ws` default
  // answers the FIRST one offered, which could be the bearer entry: the token
  // echoed back in a response header. So the answer is `walnut.v1` or nothing.
  wss = new WebSocketServer({ noServer: true, maxPayload: 32 * 1024 * 1024, handleProtocols: (protocols) => selectWsProtocol(protocols) })
  registerSetInterest()
  registerWindowState()
  void closeRevokedDevices().catch(() => { /* a revoke still ends every request; the socket closes at its next reconnect */ })

  server.on('upgrade', (request: IncomingMessage, socket, head) => {
    // First, before any interceptor: Node drops its own error listener before
    // 'upgrade', and a host replica's front waits on a stream before it adds one
    // (see ownUpgrade below for the outage this gap once caused).
    socket.on('error', ignoreSocketError)
    if (upgradeInterceptor?.(request, socket, head, ownUpgrade)) return
    ownUpgrade(request, socket, head)
  })

  function ownUpgrade(request: IncomingMessage, socket: import('node:stream').Duplex, head: Buffer): void {
    // Node removes its own socket error listener before emitting 'upgrade', and
    // ws attaches one only inside handleUpgrade. Every gate below awaits first
    // (a token check reads auth.json), so a peer that resets the connection in
    // that gap raised an unhandled 'error' and took the whole server down.
    // Once ws owns the socket this no-op changes nothing.
    socket.on('error', ignoreSocketError)
    let url: URL
    try {
      url = new URL(request.url ?? '/', `http://${request.headers.host}`)
    } catch {
      socket.destroy() // a malformed Host or path; `new URL` throwing here was uncaught too
      return
    }

    // A socket door a capability opens (its manifest in core/capabilities/ names the
    // path and who may open it); null when no manifest declares it or this box lacks
    // that capability. Every other path is /ws or refused below.
    const door = openSocketDoor(url.pathname)?.path ?? null

    // /bridge (bridge-door): a remote daemon dialing in. Requires a machine token;
    // the connection goes to the bridge registry, NOT the browser client set (no
    // RPC surface, no broadcasts).
    if (door === '/bridge') {
      // Import BEFORE handleUpgrade: the daemon sends its hello immediately on
      // open, and message listeners must be attached synchronously in the
      // upgrade callback or the first frame is lost (first-connection race).
      const presented = upgradeCredential(request, url)
      if (presented.kind === 'token' && presented.token.startsWith('fn.')) {
        if (url.searchParams.has('token')) {
          socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n')
          socket.destroy()
          return
        }
        void (async () => {
          const { rateLimitClientIp } = await import('../middleware/local-trust.js')
          const { isAuthRateLimited, recordAuthFailure } = await import('../middleware/auth-rate-limit.js')
          const ip = rateLimitClientIp(request)
          if (isAuthRateLimited(ip)) {
            if (!socket.destroyed) socket.write('HTTP/1.1 429 Too Many Requests\r\nConnection: close\r\n\r\n')
            socket.destroy()
            return
          }
          const verified = await authenticateFeatureNode(presented.token)
          if (!verified.success || socket.destroyed) {
            if (!verified.success && verified.code === 'denied') recordAuthFailure(ip, presented.token)
            if (!socket.destroyed) socket.write(!verified.success && verified.code === 'unavailable'
              ? 'HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n'
              : 'HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n')
            socket.destroy()
            return
          }
          upgradeFeatureNode(request, socket, head, verified.identity)
        })().catch(() => socket.destroy())
        return
      }
      Promise.all([verifyCloudUpgrade(url, request), import('./bridge-registry.js'), import('./bridge-wire.js')]).then(([cred, { attachBridge }, { bridgeClientIp }]) => {
        if (!cred || cred.kind !== 'machine') {
          socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n')
          socket.destroy()
          return
        }
        // Resolved before the upgrade: the close log names the dialer (behind the
        // reverse proxy, the first X-Forwarded-For hop).
        const clientIp = bridgeClientIp(request.headers['x-forwarded-for'], request.socket.remoteAddress)
        wss!.handleUpgrade(request, socket, head, (ws) => {
          attachBridge(ws, cred.name, { clientIp, stillValid: cred.stillValid, scope: cred.bridgeScope })
        })
      }).catch(() => socket.destroy())
      return
    }

    // /daemon-tunnel and /bridge/session-stream (bridge-door): the paired Mac driving
    // its own daemon on this box, or reading one session. Only the primary's machine
    // token opens them (daemon-tunnel.ts, bridge-session-stream.ts).
    if (door === DAEMON_TUNNEL_PATH || door === BRIDGE_SESSION_STREAM_PATH) {
      if (door === BRIDGE_SESSION_STREAM_PATH) {
        void handleBridgeSessionStreamUpgrade(request, socket, head, { verify: () => verifyCloudUpgrade(url, request) })
      } else {
        import('./daemon-tunnel.js')
          .then(({ handleDaemonTunnelUpgrade }) => handleDaemonTunnelUpgrade(request, socket, head, { verify: () => verifyCloudUpgrade(url, request) }))
          .catch(() => socket.destroy())
      }
      return
    }

    // /host-listen (bridge-door): a host that judges its own sessions dialing in with its own machine
    // token, so this companion listens to its session channel (core/session-channel/listener-door.ts).
    if (door === '/host-listen') {
      import('../../core/session-channel/listener-door.js')
        .then(({ handleHostListenUpgrade }) => handleHostListenUpgrade(request, socket, head, { verify: () => verifyCloudUpgrade(url, request) }))
        .catch(() => socket.destroy())
      return
    }

    // /host-door (a leader door, core/leader-doors.ts; open only on the leader while the experiment
    // host_runs_sessions is on): a host of this leader dialing in. The upgrade carries no secret: a
    // rate-limited address gets 429, then both sides prove the key this leader issued the host in
    // frames before anything else is taken (core/session-channel/host-door.ts).
    if (door === '/host-door') {
      import('../../core/session-channel/host-door.js')
        .then(({ handleHostDoorUpgrade, verifyHostDoorUpgrade }) => handleHostDoorUpgrade(request, socket, head, { verify: () => verifyHostDoorUpgrade(url, request) }))
        .catch(() => socket.destroy())
      return
    }

    // Only upgrade requests to /ws (or all if no path check needed)
    if (url.pathname !== '/ws') {
      socket.destroy()
      return
    }

    // Cloud mode: WS upgrades must carry a valid device token. The browser
    // WebSocket API can't set an Authorization header, so the SPA sends the
    // token as a `walnut.bearer.` subprotocol entry, never in the URL, where
    // every proxy and tunnel in front of this server would log it
    // (upgrade-credential.ts; `?token=` stays accepted for older clients).
    // Primary mode: the same rule as the HTTP middleware, see verifyPrimaryUpgrade.
    if (isCompanion()) {
      verifyCloudUpgrade(url, request).then((cred) => {
        // Machine tokens are bridge-only — a daemon credential must not open
        // the browser RPC surface.
        if (!cred || cred.kind === 'machine') {
          // Minimal raw HTTP response — the socket isn't an Express res.
          socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n')
          socket.destroy()
          return
        }
        stampCredential(request, cred)
        wss!.handleUpgrade(request, socket, head, (ws) => {
          wss!.emit('connection', ws, request)
        })
      }).catch(() => socket.destroy())
      return
    }

    verifyPrimaryUpgrade(url, request).then((status) => {
      if (status !== 'ok') {
        socket.write(`HTTP/1.1 ${status === 403 ? '403 Forbidden' : status === 429 ? '429 Too Many Requests' : '401 Unauthorized'}\r\nConnection: close\r\n\r\n`)
        socket.destroy()
        return
      }
      wss!.handleUpgrade(request, socket, head, (ws) => {
        wss!.emit('connection', ws, request)
      })
    }).catch(() => socket.destroy())
  }

  wss.on('connection', (ws: WebSocket, request?: IncomingMessage) => {
    // New connections default to "global" mode (full firehose) — unchanged behavior.
    const device = (request as DeviceUpgrade | undefined)?.walnutDevice
    let lean = false
    let bundle: string | undefined
    try {
      const url = new URL(request?.url ?? '/', 'http://ws.local')
      lean = wantsLean(url)
      bundle = windowBundleOf(url)
    } catch { /* a bad URL asks for nothing */ }
    const socketId = `${process.pid}-${++socketCounter}`
    const automated = automatedClientOf(request?.headers, request?.url)
    const sendClient = request ? sendClientOf(request.headers, request.url, { loopback: ownLoopback(request) }) : undefined
    // A browser under automation's socket is never the person's, as its HTTP request is not
    // (routes/person-caller.ts): decided here once, so no reader of client.person has to add it.
    const person = !!request && !(automated && automatedClientIsAgentNow()) && isPersonCaller(request)
    const client: Client = { ws, seq: 0, alive: true, mode: 'global', interest: new Set(), socketId, traffic: new SocketTraffic(), ...(device ? { device } : {}), ...(lean ? { lean: newLeanState() } : {}), ...(automated ? { automated } : {}), ...(person ? { person } : {}), ...(bundle ? { bundle } : {}), ...(sendClient ? { sendClient } : {}) }
    clients.add(client)
    log.ws.info('client connected', { clientCount: clients.size, lean, socketId, ...(automated ? { automated } : {}) })
    // A browser's socket ends with its access token: the page renews and comes back (WS_RENEW_SIGN_IN).
    const accessUntil = (request as DeviceUpgrade | undefined)?.walnutAccessUntil
    const renewTimer = accessUntil === undefined ? null : setTimeout(() => {
      log.ws.info('closing a socket whose sign-in ran out', { device })
      try { ws.close(WS_RENEW_SIGN_IN, 'renew_sign_in') } catch { /* gone */ }
    }, Math.min(Math.max(accessUntil - Date.now(), 0), 2 ** 31 - 1))
    renewTimer?.unref?.()
    if (connectEvent) {
      try {
        const ev = connectEvent()
        if (ev) sendToClient(ws, ev.name, ev.data)
      } catch (err) {
        log.ws.warn('connect event failed', { error: err instanceof Error ? err.message : String(err) })
      }
    }

    ws.on('pong', () => {
      client.alive = true
    })

    ws.on('message', (data) => {
      // Between the close frame and the close, a call the page sent before it saw the frame would run
      // after the stop moved on (the instance lock let go), while the page reads it as failed.
      if (client.closing) return
      const handled = handleMessage(client, data.toString()).catch((err) => {
        log.ws.error('message handler error', {
          error: err instanceof Error ? err.message : String(err),
        })
      })
      // A handover answers the RPCs in flight before it closes the sockets (closeWssForHandover).
      trackInFlight(inflightRpcs, handled)
    })

    ws.on('close', () => {
      if (renewTimer) clearTimeout(renewTimer)
      logTraffic(client, true)
      clients.delete(client)
      for (const l of disconnectListeners) { try { l(ws) } catch { /* listener error ignored */ } }
      log.ws.info('client disconnected', { clientCount: clients.size })
    })

    ws.on('error', () => {
      if (renewTimer) clearTimeout(renewTimer)
      logTraffic(client, true)
      clients.delete(client)
      for (const l of disconnectListeners) { try { l(ws) } catch { /* listener error ignored */ } }
      log.ws.warn('client error, removing', { clientCount: clients.size })
    })
  })

  // Ping/pong heartbeat
  pingTimer = setInterval(() => {
    for (const client of clients) {
      logTraffic(client)
      if (!client.alive) {
        client.ws.terminate()
        clients.delete(client)
        continue
      }
      client.alive = false
      client.ws.ping()
    }
  }, PING_INTERVAL_MS)

  return wss
}

/**
 * Close all connections and stop the WebSocket server. `restart`: the stop is a restart (a deploy,
 * an update), so the pages get 1012 and retry fast; any other stop gets 1001 and their usual backoff.
 */
export function closeWss(o: { restart?: boolean } = {}): void {
  closeFeatureNodes()
  closeAllBridgeSessionStreams()
  if (pingTimer) {
    clearInterval(pingTimer)
    pingTimer = null
  }

  // A close frame instead of a bare cut (1006): the page tells a restart from a lost network
  // and retries at once (web/src/api/ws.ts); a stop that is no restart says so, and the page backs off.
  if (o.restart) closeClients(WS_SERVER_RESTART, 'server_restart')
  else closeClients(WS_SERVER_GOING_AWAY, 'server_stopping')

  if (wss) {
    wss.close()
    wss = null
  }
}

/** Every socket gets a close frame; one still open after the flush time is cut. Answers how many. */
function closeClients(code: number, reason: string): number {
  for (const c of clients) c.closing = true
  const closing = [...clients].map((c) => c.ws)
  for (const ws of closing) {
    try { ws.close(code, reason) } catch { ws.terminate() }
  }
  clients.clear()
  if (closing.length > 0) {
    setTimeout(() => {
      for (const ws of closing) if (ws.readyState !== WebSocket.CLOSED) ws.terminate()
    }, CLOSE_FLUSH_MS).unref()
  }
  return closing.length
}

/**
 * A handover's close (web/handover/quiesce.ts): the RPCs in flight get up to `answerMs` to answer,
 * then every socket closes with 4003, and its page connects again at once, to the new server's
 * gate. The rest (feature nodes, the server itself) closes later with closeWss. Answers how many.
 */
export async function closeWssForHandover(answerMs: number): Promise<number> {
  if (inflightRpcs.size > 0) {
    let timer: ReturnType<typeof setTimeout> | undefined
    await Promise.race([Promise.allSettled([...inflightRpcs]), new Promise((r) => { timer = setTimeout(r, answerMs) })])
    clearTimeout(timer)
  }
  return closeClients(WS_SERVER_HANDOVER, 'server_handover')
}

/**
 * Number of currently connected clients (useful for tests/debugging).
 */
export function clientCount(): number {
  return clients.size
}

/** The bundle a web window names on its socket (`?bundle=`), when it reads like one. */
export function windowBundleOf(url: URL): string | undefined {
  const b = url.searchParams.get('bundle')
  return b && /^[A-Za-z0-9_-]{4,64}$/.test(b) ? b : undefined
}

/**
 * The web windows open now, by the entry bundle each runs: a person's windows only (a browser under
 * automation is a test). A window a page older than this report opened names no bundle and is not
 * counted.
 */
export function webWindowBundles(): Map<string, number> {
  const out = new Map<string, number>()
  for (const c of clients) if (c.bundle && !c.automated) out.set(c.bundle, (out.get(c.bundle) ?? 0) + 1)
  return out
}

/** One open web window of a person's, as it told the server. Nothing in it says what the window shows. */
export interface WebWindow {
  bundle: string
  client: 'browser' | 'mac-app'
  /** Null: a page older than the report (web/src/utils/window-report.ts), or one that has not said yet. */
  hidden: boolean | null
  /** How long ago it found a newer build than its own; null: none found, or not said. */
  behindMs: number | null
  /** It came back elsewhere after moving itself to a newer build, and no longer does (web/src/utils/self-move.ts); null: not said. */
  selfMoveOff: boolean | null
}

/** The windows webWindowBundles counts, one by one. */
export function webWindowList(now = Date.now()): WebWindow[] {
  const out: WebWindow[] = []
  for (const c of clients) {
    if (!c.bundle || c.automated) continue
    const since = c.windowState?.behindSince ?? null
    out.push({
      bundle: c.bundle,
      client: c.sendClient === 'mac' ? 'mac-app' : 'browser',
      hidden: c.windowState?.hidden ?? null,
      behindMs: since === null ? null : Math.max(0, now - since),
      selfMoveOff: c.windowState?.selfMoveOff ?? null,
    })
  }
  return out
}
