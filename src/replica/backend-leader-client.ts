/**
 * A host replica's calls to its leader for the plugin backends it runs there (capability
 * plugin-backends): one stream per call over this server's follower link, opened with the
 * plugin-backend purpose, so the leader takes it into its backend door (core/plugins/
 * backend-leader-door.ts) knowing which host it came from. One HTTP request on it, JSON both ways.
 *
 * The leader away (no link, a stream refused or cut, no answer within the deadline) throws
 * LeaderAway: the caller did nothing and says so. Its words never claim a write or a send happened.
 */
import type { Duplex } from 'node:stream'
import { requestOver } from '../core/host-server/request-over.js'
import { BACKEND_LEADER_PREFIX } from '../lib/plugin-backend-names.js'
import { asWalnut } from '../core/plugins/outward-send.js'

/** How long a call waits for the leader with nothing moving (requestOver's idle bound). */
export const BACKEND_LEADER_TIMEOUT_MS = 10_000

export class LeaderAway extends Error {
  readonly code = 'leader_away'
  constructor(readonly detail: string) {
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
      if (!o.linked()) throw new LeaderAway('this machine has no link to it')
      let stream: Duplex
      try { stream = await o.open() } catch (err) { throw new LeaderAway(err instanceof Error ? err.message : String(err)) }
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

let client: BackendLeaderClient | null = null

/** The replica's client, once its follower link is up (web/server.ts); null elsewhere. */
export function setBackendLeaderClient(c: BackendLeaderClient | null): void {
  client = c
}

export function backendLeaderClient(): BackendLeaderClient | null {
  return client
}
