/**
 * The name of the Walnut tool list a session is given: two sessions with the same key are given the
 * same list by one host's gateway (capability-router.ts `tools.list {schemas: true}`).
 *
 * What decides a session's list there: a router's own ops (router/gateway-policy.ts areaOpsForCaller),
 * else its role's listing with its task's plugin and the threads switch (tool-listing-role.ts), else
 * everything; and whether the session runs on the Walnut's own machine (a local-only op is refused
 * on any other). The key is made of all three, and of the home of the Walnut that answers: one host
 * server serves several Walnuts (prod, an ephemeral server, a sandbox, tests). Never of its build: an
 * update changes a list by a few words or tools, the last build's list stands in until the new one
 * comes, and with the build in the key every host was cold for each role after each release.
 *
 * The hub stamps each whole list with its key, and the leader names a new session's list where it
 * starts: in the spawn's own args here, in the start's bundle for a host whose own server launches it
 * (host-start-bundle.ts). So a session the leader cannot answer yet (a cold start, a restart, a
 * deploy, a slow link) starts with the host's last whole list of its own key, else of the next name
 * the leader gave it (toolListingNames): a list of another role that covers its own, never one the
 * leader did not name (walnut-mcp-stdio.ts fileToolListCache readHost). The host treats a key as an
 * opaque name. The list is not the permission boundary: the hub refuses on call what a caller may not run.
 *
 * 2026-12-24: sessions had moved to being launched by their host's own server, which named no list,
 * so for a week no new session on any host read the kept one: two began on a dev box behind a slow
 * link and ran 15 requests with no Walnut tool, with the whole list on that host's disk.
 */
import { createHash } from 'node:crypto'
import { WALNUT_HOME } from '../../constants.js'
import type { ListingRole, ToolListing } from '../../ops/op-groups.js'
import type { SessionProfile } from '../types.js'

export { WALNUT_MCP_LISTING_ENV } from '../../lib/tool-list-name.js'

/** Where the list is answered: the Walnut's home, and whether the session's host is that Walnut's own machine (`__local__`). */
export interface ListingWalnut { home: string; local?: boolean }

export function thisWalnut(local = false): ListingWalnut {
  return { home: WALNUT_HOME, local }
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

/** The other roles whose list stands in for one's own, the nearest that covers it first (op-groups.ts ROLE_LISTINGS). */
const STAND_IN_ROLES: Readonly<Record<ListingRole, readonly ListingRole[]>> = {
  worker: ['thread_keeper', 'org'],
  thread_keeper: ['org', 'worker'],
  org: ['thread_keeper', 'worker'],
}

/**
 * The names of the lists a session may start with while its own cannot come, the best first: its
 * own, then one that covers it, then the nearest. A task's plugin is covered by an org list, which
 * holds every plugin's tools. A session listed everything (no task: a side thread, a fork; an unknown
 * task) takes the longest role's list first. A router's own ops have no stand-in: its list is short
 * on purpose.
 */
export function toolListingNames(areaOps: ReadonlySet<string> | undefined, listing: ToolListing | undefined, walnut: ListingWalnut = thisWalnut()): string[] {
  const own = toolListingKey(areaOps, listing, walnut)
  if (areaOps) return [own]
  const bare = (role: ListingRole): ToolListing => ({ role, ...(listing?.threads === false ? { threads: false as const } : {}) })
  const roles: ListingRole[] = listing
    ? [...(listing.plugins?.length ? ['org' as const] : []), listing.role, ...STAND_IN_ROLES[listing.role]]
    : ['org', ...STAND_IN_ROLES.org]
  return [...new Set([own, ...roles.map((role) => toolListingKey(undefined, bare(role), walnut))])]
}

/**
 * The list names of a session that starts, from what its spawner holds (its task and profile), read
 * as the gateway reads them for `listing: 'role'` (the experiment's switch, the task's role and
 * plugin, a router's marks). `sid`: null for a start whose session has no id yet. None when anything
 * cannot be read: the session then starts with no host list.
 *
 * 2026-12-25: a session with no task was named none, so three side threads on a dev box behind a slow
 * link sent their first request with no Walnut tool: the whole list (425 KB, 257 tools) came 2 s after
 * the 15 s they waited, with an earlier copy of it on that host's disk under this very name.
 */
export async function toolListingNamesForSpawn(
  input: { sid: string | null; taskId: string | null | undefined; profile?: SessionProfile | null; host?: string | null },
  over: {
    policy?: Partial<import('../router/gateway-policy.js').GatewayPolicyDeps>
    listing?: Partial<import('./tool-listing-role.js').ToolListingDeps>
    walnut?: ListingWalnut
    /** The legacy task an older record of this session names (default: the tracker's record, when there is one). */
    legacyOf?: (sid: string) => Promise<string | undefined>
  } = {},
): Promise<string[]> {
  const taskId = input.taskId ?? ''
  // A start with no id yet is read as the session it will be: every read below goes by its task and profile.
  const sid = input.sid || 'a-session-that-starts'
  try {
    const [{ areaOpsForCaller, GATEWAY_POLICY_DEPS }, { listingRoleForCaller, TOOL_LISTING_DEPS }] = await Promise.all([
      import('../router/gateway-policy.js'), import('./tool-listing-role.js'),
    ])
    // The session's record as the gateway will read it once written: this spawn's task and profile,
    // and the legacy task an older record names (a router known only by it gets the hub's key).
    const legacyOf = over.legacyOf ?? (async (id: string) => (await (await import('../session-tracker.js')).getSessionByClaudeId(id))?.legacyTaskId)
    const legacyTaskId = input.sid ? await legacyOf(input.sid).catch(() => undefined) : undefined
    const record = { taskId, profile: input.profile ?? undefined, ...(legacyTaskId ? { legacyTaskId } : {}) }
    const areaOps = await areaOpsForCaller(sid, { ...GATEWAY_POLICY_DEPS, ...over.policy, session: async () => record })
    const listing = areaOps || !taskId ? undefined : await listingRoleForCaller(sid, { ...TOOL_LISTING_DEPS, ...over.listing, session: async () => ({ taskId }) })
    return toolListingNames(areaOps, listing, over.walnut ?? thisWalnut(!input.host || input.host === '__local__'))
  } catch {
    return []
  }
}
