/**
 * A host replica's calls to its leader for the plugin backends it runs there (capability
 * plugin-backends): one stream per call over this server's follower link, opened with the
 * plugin-backend purpose, so the leader takes it into its backend door (core/plugins/
 * backend-leader-door.ts) knowing which host it came from. One HTTP request on it, JSON both ways.
 *
 * The leader away (no link, a stream refused or cut, no answer within the deadline) throws
 * LeaderAway. Its words never claim a write or a send happened; `reached` says whether the request
 * may have reached the leader (it was on its way when the answer failed), so a caller tells "surely
 * never left" from "not known" (plugin-write-forward.ts reads the op's status before a resend).
 */
import type { Duplex } from 'node:stream'
import { requestOver } from '../core/host-server/request-over.js'
import { BACKEND_LEADER_PREFIX, BACKEND_PLACEMENT_ASK } from '../lib/plugin-backend-names.js'
import { asWalnut } from '../core/plugins/outward-send.js'

/** How long a call waits for the leader with nothing moving (requestOver's idle bound). */
export const BACKEND_LEADER_TIMEOUT_MS = 10_000

export class LeaderAway extends Error {
  readonly code = 'leader_away'
  /** `reached`: false only when the request surely never left this machine (no link, no stream). */
  constructor(readonly detail: string, readonly reached: boolean = true) {
    super(`the leader is away (${detail})`)
    this.name = 'LeaderAway'
  }
}

export interface BackendLeaderClient {
  /** POST BACKEND_LEADER_PREFIX + route with `body`; the leader's status and JSON, or LeaderAway. */
  call(route: string, body: Record<string, unknown>, timeoutMs?: number): Promise<{ status: number; json: Record<string, unknown> }>
}

export function createBackendLeaderClient(o: {
  /** One stream to the leader (front.ts: link.openStream('primary', PLUGIN_BACKEND_PURPOSE)). */
  open(): Promise<Duplex>
  /** Whether the follower link follows a leader now. */
  linked(): boolean
}): BackendLeaderClient {
  return {
    async call(route, body, timeoutMs = BACKEND_LEADER_TIMEOUT_MS) {
      if (!o.linked()) throw new LeaderAway('this machine has no link to it', false)
      let stream: Duplex
      try { stream = await o.open() } catch (err) { throw new LeaderAway(err instanceof Error ? err.message : String(err), false) }
      stream.on('error', () => { /* answered by the request's own error */ })
      try {
        // Walnut's own request, though a plugin's code awaits it: the network guard never takes it for the plugin's write.
        const res = await asWalnut(() => requestOver(stream, 'POST', `${BACKEND_LEADER_PREFIX}${route}`, Buffer.from(JSON.stringify(body)), timeoutMs))
        const json = await res.json().catch(() => null) as unknown
        return { status: res.status, json: json && typeof json === 'object' && !Array.isArray(json) ? json as Record<string, unknown> : {} }
      } catch (err) {
        throw new LeaderAway(err instanceof Error ? err.message : String(err))
      } finally {
        stream.destroy()
      }
    },
  }
}

/**
 * Whether the leader places `pluginId` on this machine now (its placement ask, core/plugins/backend-placement-ask.ts):
 * true or false, null from a leader that has no such ask (an older build: its door answers 404). LeaderAway when there
 * is no answer, or one that says nothing.
 */
export async function askLeaderPlaces(c: BackendLeaderClient | null, pluginId: string): Promise<boolean | null> {
  if (!c) throw new LeaderAway('this machine has no link to it', false)
  const a = await c.call(BACKEND_PLACEMENT_ASK, { pluginId })
  if (a.status === 404) return null
  if (a.status !== 200 || typeof a.json.placed !== 'boolean') throw new LeaderAway(`the leader answered ${a.status}`)
  return a.json.placed
}

let client: BackendLeaderClient | null = null

/** The replica's client, once its follower link is up (web/server.ts); null elsewhere. */
export function setBackendLeaderClient(c: BackendLeaderClient | null): void {
  client = c
}

export function backendLeaderClient(): BackendLeaderClient | null {
  return client
}

let hostClient: BackendLeaderClient | null = null

/** The same way to the leader for what this host asks about its own sessions: on every host replica, plugins placed here or not. */
export function setHostLeaderClient(c: BackendLeaderClient | null): void {
  hostClient = c
}

export function hostLeaderClient(): BackendLeaderClient | null {
  return hostClient
}
