/**
 * The name of the Walnut tool list a session is given: two sessions with the same key are given the
 * same list by one host's gateway (capability-router.ts `tools.list {schemas: true}`).
 *
 * What decides a session's list there: a router's own ops (router/gateway-policy.ts areaOpsForCaller),
 * else its role's listing with its task's plugin and the threads switch (tool-listing-role.ts), else
 * everything; and whether the session runs on the Walnut's own machine (a local-only op is refused
 * on any other). The key is made of all three, and of the Walnut that answers (its home and its release version): one host server serves several Walnuts (prod, an ephemeral
 * server, a sandbox, tests), and a new release may list other tools.
 *
 * The hub stamps each whole list with it, and the spawner hands it to the session's host MCP server
 * (WALNUT_MCP_LISTING_ENV), so a new session that the leader cannot answer yet (a cold start, a
 * restart, a deploy) starts with the host's last whole list OF ITS OWN KEY, never another session's
 * (walnut-mcp-stdio.ts fileToolListCache readHost). The host server treats the key as an opaque name.
 * The list is not the permission boundary: the hub refuses on call what a caller may not run.
 */
import { createHash } from 'node:crypto'
import { WALNUT_HOME } from '../../constants.js'
import { getVersion } from '../version.js'
import type { ToolListing } from '../../ops/op-groups.js'
import type { SessionProfile } from '../types.js'

export { WALNUT_MCP_LISTING_ENV } from '../../lib/tool-list-name.js'

/**
 * Where the list is answered: the Walnut's home and release version (getVersion; tests name their own), and whether the
 * session's host is that Walnut's own machine (`__local__`).
 */
export interface ListingWalnut { home: string; build: string; local?: boolean }

export function thisWalnut(local = false): ListingWalnut {
  return { home: WALNUT_HOME, build: getVersion(), local }
}

/** The key: 16 hex characters, the same for the same Walnut and the same router ops or listing. */
export function toolListingKey(areaOps: ReadonlySet<string> | undefined, listing: ToolListing | undefined, walnut: ListingWalnut = thisWalnut()): string {
  // Every field of a listing is part of its name, a field added later too (a set in any order is one).
  const named = areaOps ? { area: [...areaOps].sort() } : listing ? { listing: canonical(listing) } : { all: true }
  return createHash('sha256').update(JSON.stringify({ walnut: canonical({ ...walnut, local: walnut.local === true }), ...named })).digest('hex').slice(0, 16)
}

/** A value with its keys sorted and its arrays of strings sorted, so equal listings name one key. */
function canonical(v: unknown): unknown {
  if (Array.isArray(v)) return v.every((x) => typeof x === 'string') ? [...v].sort() : v.map(canonical)
  if (!v || typeof v !== 'object') return v
  return Object.fromEntries(Object.entries(v as Record<string, unknown>).filter(([, x]) => x !== undefined).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => [k, canonical(x)]))
}

/**
 * The key of a session its spawner starts, from what the spawner holds (its task and profile), read
 * as the gateway reads them for `listing: 'role'` (the experiment's switch, the task's role and
 * plugin, a router's marks). Null with no task, or when anything cannot be read: the session then
 * starts with no host list, as before.
 */
export async function toolListingKeyForSpawn(
  input: { sid: string; taskId: string | null | undefined; profile?: SessionProfile | null; host?: string | null },
  over: {
    policy?: Partial<import('../router/gateway-policy.js').GatewayPolicyDeps>
    listing?: Partial<import('./tool-listing-role.js').ToolListingDeps>
    walnut?: ListingWalnut
    /** The legacy task an older record of this session names (default: the tracker's record, when there is one). */
    legacyOf?: (sid: string) => Promise<string | undefined>
  } = {},
): Promise<string | null> {
  const { sid, taskId } = input
  if (!sid || !taskId) return null
  try {
    const [{ areaOpsForCaller, GATEWAY_POLICY_DEPS }, { listingRoleForCaller, TOOL_LISTING_DEPS }] = await Promise.all([
      import('../router/gateway-policy.js'), import('./tool-listing-role.js'),
    ])
    // The session's record as the gateway will read it once written: this spawn's task and profile,
    // and the legacy task an older record names (a router known only by it gets the hub's key).
    const legacyOf = over.legacyOf ?? (async (id: string) => (await (await import('../session-tracker.js')).getSessionByClaudeId(id))?.legacyTaskId)
    const legacyTaskId = await legacyOf(sid).catch(() => undefined)
    const record = { taskId, profile: input.profile ?? undefined, ...(legacyTaskId ? { legacyTaskId } : {}) }
    const areaOps = await areaOpsForCaller(sid, { ...GATEWAY_POLICY_DEPS, ...over.policy, session: async () => record })
    const listing = areaOps ? undefined : await listingRoleForCaller(sid, { ...TOOL_LISTING_DEPS, ...over.listing, session: async () => ({ taskId }) })
    return toolListingKey(areaOps, listing, over.walnut ?? thisWalnut(!input.host || input.host === '__local__'))
  } catch {
    return null
  }
}
