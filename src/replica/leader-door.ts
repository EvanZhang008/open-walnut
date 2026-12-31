/**
 * The leader door of a host replica (docs/plan/walnut-replica-servers-impl.md,
 * section 1): a SECOND http server that listens on no port. It is fed only by
 * the streams the host daemon accepts from `primary` (the Mac's own link to
 * that daemon, stream-relay-core.ts); the follower link (WP2) hands each such
 * stream to `accept`.
 *
 * Everything the Mac sends a follower comes in here and only here: the copies
 * (`POST /bridge/replica`, every kind), `/host-api/*` and `/git/data`. The
 * linked replica router has no credential of its own (bridge-replica.ts): the
 * door is the credential. The public app answers 404 for `/bridge/*` and
 * `/git/data` (replicaPublicRefusal below), so a browser or anything else
 * reaching the tunnel port can never write a copy.
 *
 * The plugin backends its leader placed on this host (capability plugin-backends): the plugin's
 * `/api/plugins/<id>/*` routes and `/host-api/plugin-backend/*` (its ops), as the leader forwards
 * them (backend-door.ts); without the capability those paths answer 404 as before.
 *
 * The session routes of a host that runs its sessions (`/host-api/sessions/*` and the
 * `/host-api/session-channel` WebSocket, core/session-channel/host-routes.ts) live here too;
 * without them (the switch off at boot) each answers `host_runs_sessions_off`.
 */

import http, { type IncomingMessage, type ServerResponse } from 'node:http'
import type { Duplex } from 'node:stream'
import type { DeviceCopy } from '../host-server/device-copy.js'
import { answerHostSessionsOff, isHostSessionsPath, refuseChannelUpgrade, type HostSessionRoutes } from '../core/session-channel/host-routes.js'
import { allowDoorCallPrefix, type DoorPeer } from '../core/session-channel/door-calls.js'
import { isBackendDoorPath } from './backend-door.js'

export interface LeaderDoor {
  /** A stream the host daemon accepted from the Mac (`primary`): served here. */
  accept(stream: Duplex): void
  close(): Promise<void>
}

/** Where `/host-api/witness/*` is served (core/leader/switch/witness-route.ts). Tests pass their own; absent: this machine's. */
export interface WitnessDoorOptions {
  /** Whether the experiment `switchable_leader` is on here (a host's config is a copy of the leader's). */
  enabled(): Promise<boolean>
  /** The Walnut this service follows. */
  walnutId(): string | null
  /** Where this machine keeps witness records (default: beside this machine's id file). */
  root?(): string
}

/** The witness route's own prefix, spelled here so the door loads nothing of the switch to compare a path. */
const WITNESS_PATH_PREFIX = '/host-api/witness/'

export interface LeaderDoorOptions {
  devices: DeviceCopy
  /** `/host-api/witness/*`: a machine's witness of the write permission. */
  witness?: WitnessDoorOptions
  /** What `GET /host-api/status` answers (the replica's report). */
  status?: () => Record<string, unknown>
  /** The session routes of a host that runs its sessions, once installed (null: none). */
  sessions?: () => HostSessionRoutes | null
  /**
   * The plugin backends its leader placed here (capability plugin-backends, backend-door.ts): their
   * routes, ops and op calls as the leader forwards them. Absent: those paths answer 404 as before.
   */
  pluginBackends?: (req: IncomingMessage, res: ServerResponse, pathname: string) => Promise<void>
  log?: (level: 'info' | 'warn', msg: string, data?: Record<string, unknown>) => void
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body)
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', 'content-length': Buffer.byteLength(text) })
  res.end(text)
}

/**
 * How this machine answers a witness call now: `on`, the experiment `switchable_leader` is on here; `holder-only`, it
 * is off but this machine keeps a record of this Walnut, so it answers only what lets that record's machine stand down
 * (docs/reference/leader-switch.md, "A witness while the experiment is off": a witness that holds a machine's permission
 * and goes silent would lock that machine out); `off`, neither: the answer it always had, and nothing of the permit is
 * loaded to learn it (a file check under this machine's witness root).
 */
async function witnessMode(own: WitnessDoorOptions): Promise<{ mode: 'on' | 'holder-only'; root: string } | null> {
  // A config that cannot be read counts as the experiment off: never a 500.
  const on = await own.enabled().catch(() => false)
  // Off: the Walnut first, then a file under the witness root (src/core/machine-id.ts, not the switch's), and only
  // with a record file there anything of the switch.
  const walnutId = on ? null : own.walnutId()
  if (!on && !walnutId) return null
  const root = own.root?.() ?? (await import('../core/machine-id.js')).witnessRoot()
  if (on) return { mode: 'on', root }
  const { witnessRecordFilesHere } = await import('../lib/witness-record-files.js')
  return witnessRecordFilesHere(root, walnutId!).length ? { mode: 'holder-only', root } : null
}

/** A witness call, answered as witnessMode says. Off: the path falls through to the same 404 it has always had. */
async function witnessAnswered(req: IncomingMessage, res: ServerResponse, opts: LeaderDoorOptions): Promise<boolean> {
  const own = opts.witness ?? await defaultWitnessDoor()
  const m = await witnessMode(own)
  if (!m) return false
  const { handleWitnessHttp } = await import('../core/leader/switch/witness-route.js')
  await handleWitnessHttp(req, res, { walnutId: own.walnutId, root: m.root, log: opts.log }, { holderOnly: m.mode === 'holder-only' })
  return true
}

/**
 * The same witness as a call frame on the socket this host dialed into its leader's door
 * (core/session-channel/host-dialer.ts, door-calls.ts): the caller is the leader that proved this
 * machine's credential, so its Walnut is the credential's (`from`), never the body's claim. Off (and every call the
 * holder-only mode does not answer): the refusal a prefix nobody allowed gets (403 not_callable, door-calls.ts), so a
 * call frame is answered exactly as before the prefix was allowed. On, any method but POST: the 404 the HTTP route answers.
 */
async function witnessCallAnswered(method: string, pathname: string, body: unknown, from: DoorPeer, opts: LeaderDoorOptions): Promise<{ status: number; body: unknown }> {
  const own = opts.witness ?? await defaultWitnessDoor()
  const notCallable = { status: 403, body: { ok: false, error: 'not_callable' } }
  const m = await witnessMode(own)
  if (!m) return notCallable
  if (m.mode === 'holder-only' && method !== 'POST') return notCallable
  if (method !== 'POST') return { status: 404, body: { ok: false, error: 'not_found' } }
  const { serveWitnessCall, serveWitnessCallHolderOnly } = await import('../core/leader/switch/witness-route.js')
  const caller = () => ({ via: 'host-door' as const, machineId: from.machineId, verifiedWalnutId: from.walnutId })
  const deps = { walnutId: own.walnutId, root: m.root, log: opts.log }
  if (m.mode === 'holder-only') return await serveWitnessCallHolderOnly(pathname, body, caller, deps) ?? notCallable
  return serveWitnessCall(pathname, body, caller, deps)
}

async function defaultWitnessDoor(): Promise<WitnessDoorOptions> {
  return {
    enabled: async () => {
      const [{ getConfig }, { experimentalEnabled }] = await Promise.all([import('../core/config-manager.js'), import('../core/experimental.js')])
      return experimentalEnabled((await getConfig({ view: true })).experimental, 'switchable_leader')
    },
    walnutId: () => (process.env.WALNUT_WALNUT_ID ?? '').trim() || null,
  }
}

export function createLeaderDoor(opts: LeaderDoorOptions): LeaderDoor {
  let replicaRouter: http.RequestListener | null = null
  // The witness also rides the socket this host dialed into its leader's door (way c for a door-only host).
  const undoWitnessCalls = allowDoorCallPrefix(WITNESS_PATH_PREFIX, (method, pathname, body, from) => witnessCallAnswered(method, pathname, body, from, opts))

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      const url = new URL(req.url ?? '/', 'http://leader-door')
      if (req.method === 'GET' && url.pathname === '/host-api/status') {
        return sendJson(res, 200, { ok: true, ...(opts.status?.() ?? {}) })
      }
      if (url.pathname.startsWith(WITNESS_PATH_PREFIX) && await witnessAnswered(req, res, opts)) return
      if (opts.pluginBackends && isBackendDoorPath(url.pathname)) return await opts.pluginBackends(req, res, url.pathname)
      if (url.pathname === '/bridge/replica') {
        if (!replicaRouter) {
          const [{ default: express }, { createLinkedReplicaRouter }] = await Promise.all([
            import('express'), import('../web/routes/bridge-replica.js'),
          ])
          const app = express()
          app.use('/bridge/replica', createLinkedReplicaRouter({ devices: (body) => opts.devices.put(body) }))
          replicaRouter = app
        }
        replicaRouter(req, res)
        return
      }
      if (isHostSessionsPath(url.pathname)) {
        const routes = opts.sessions?.() ?? null
        if (routes?.handle(req, res)) return
        req.resume()
        return answerHostSessionsOff(res)
      }
      // `/git/data` and the rest of `/bridge/*` belong here too; a host replica
      // keeps no data hub yet, so they answer 404 on this side as well.
      sendJson(res, 404, { ok: false, error: 'not_found' })
    } catch (err) {
      opts.log?.('warn', 'leader door: a request failed', { path: req.url, error: err instanceof Error ? err.message : String(err) })
      if (!res.headersSent) sendJson(res, 500, { ok: false, error: err instanceof Error ? err.message : String(err) })
    }
  }

  const server = http.createServer((req, res) => { void handle(req, res) })
  server.on('clientError', (_err, socket) => { try { socket.end('HTTP/1.1 400 Bad Request\r\n\r\n') } catch { /* gone */ } })
  // Only the session channel upgrades here; any other upgrade is refused.
  server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    socket.on('error', () => { /* a stream that went: nothing to answer */ })
    const routes = opts.sessions?.() ?? null
    if (routes?.upgrade(req, socket, head)) return
    const pathname = new URL(req.url ?? '/', 'http://leader-door').pathname
    if (isHostSessionsPath(pathname)) return refuseChannelUpgrade(socket)
    socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')
  })

  return {
    accept(stream) {
      server.emit('connection', stream)
    },
    async close() {
      undoWitnessCalls()
      server.closeAllConnections?.()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    },
  }
}

/** Paths the PUBLIC app of a host replica refuses with 404 (they live on the leader door only). */
export function isLeaderDoorPath(raw: string): boolean {
  // Express routes case-insensitively and a client may double a slash or encode one.
  let pathname = raw
  try { pathname = decodeURIComponent(raw) } catch { /* keep it as sent */ }
  pathname = pathname.toLowerCase().replace(/\/{2,}/g, '/')
  return pathname === '/bridge' || pathname.startsWith('/bridge/')
    || pathname === '/git/data' || pathname.startsWith('/git/data/')
    || pathname === '/host-api' || pathname.startsWith('/host-api/')
}

/** Express middleware for the public app of a host replica: the leader door's paths are 404 here. */
export function replicaPublicRefusal(req: IncomingMessage & { path?: string }, res: ServerResponse, next: () => void): void {
  const pathname = req.path ?? new URL(req.url ?? '/', 'http://public').pathname
  if (!isLeaderDoorPath(pathname)) { next(); return }
  sendJson(res, 404, { ok: false, error: 'not_found' })
}
