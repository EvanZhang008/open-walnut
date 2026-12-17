/**
 * The name of the Walnut tool list a session is given: two sessions with the same key are given the
 * same list by one host's gateway (capability-router.ts `tools.list {schemas: true}`).
 *
 * What decides a session's list there: a router's own ops (router/gateway-policy.ts areaOpsForCaller),
 * else its role's listing with its task's plugin and the threads switch (tool-listing-role.ts), else
 * everything; and the host (a local-only op is refused off this Mac), which is the same for every
 * session of one host server. So the key is made of the first two only.
 *
 * The hub stamps each whole list with it, and the spawner hands it to the session's host MCP server
 * (WALNUT_MCP_LISTING_ENV), so a new session that the leader cannot answer yet (a cold start, a
 * restart, a deploy) starts with the host's last whole list OF ITS OWN KEY, never another session's
 * (walnut-mcp-stdio.ts fileToolListCache readHost). Pure, and never read by the host server itself,
 * which treats the key as an opaque name.
 */
import { createHash } from 'node:crypto'
import type { ToolListing } from '../../ops/op-groups.js'

/** The env the host MCP server reads its session's listing key from (wn-cli.ts runMcpServer). */
export const WALNUT_MCP_LISTING_ENV = 'WALNUT_MCP_LISTING'

/** The key: 16 hex characters, the same for the same router ops or the same listing. */
export function toolListingKey(areaOps: ReadonlySet<string> | undefined, listing: ToolListing | undefined): string {
  // Every field of a listing is part of its name, a field added later too (a set in any order is one).
  const named = areaOps ? { area: [...areaOps].sort() } : listing ? { listing: canonical(listing) } : { all: true }
  return createHash('sha256').update(JSON.stringify(named)).digest('hex').slice(0, 16)
}

/** A value with its keys sorted and its arrays of strings sorted, so equal listings name one key. */
function canonical(v: unknown): unknown {
  if (Array.isArray(v)) return v.every((x) => typeof x === 'string') ? [...v].sort() : v.map(canonical)
  if (!v || typeof v !== 'object') return v
  return Object.fromEntries(Object.entries(v as Record<string, unknown>).filter(([, x]) => x !== undefined).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => [k, canonical(x)]))
}

/**
 * The key of a session the hub knows, read as the gateway reads it for `listing: 'role'` (the
 * experiment's switch included); null when it cannot be read: the session then starts with no
 * host list, as before.
 */
export async function toolListingKeyForSession(sid: string): Promise<string | null> {
  try {
    const [{ areaOpsForCaller }, { listingRoleForCaller }] = await Promise.all([
      import('../router/gateway-policy.js'), import('./tool-listing-role.js'),
    ])
    const areaOps = await areaOpsForCaller(sid)
    return toolListingKey(areaOps, areaOps ? undefined : await listingRoleForCaller(sid))
  } catch {
    return null
  }
}
